#!/usr/bin/env python3
"""
背景執行單一支影片的整理工作(讀取資訊/下載音軌/語音辨識/摘要/找章節)。

獨立成一支行程執行(而不是在 .local_server.py 裡面用執行緒跑),是為了讓
「取消」這個功能能真正生效——Python 的執行緒沒辦法從外部強制中斷,但整個
子行程可以直接被砍掉,不管當下卡在下載、語音辨識、還是等 Ollama 回應。

進度透過寫入一個小 JSON 檔案回報(.local_server.py 輪詢這個檔案),結果
完成後寫入另一個 JSON 檔案。這支腳本不會被使用者直接執行,由伺服器
用 subprocess 呼叫。

用法:
    python3 .job_worker.py <YouTube網址> <進度檔路徑> <結果檔路徑>
"""
import sys
import json
import re
import time
import threading
import subprocess
import importlib.util
from pathlib import Path

import opencc

# 本機小模型(llama3.1:8b)雖然 prompt 有要求繁體中文,實測還是偶爾會吐出簡體字
# (尤其是章節標題這種短句)。與其靠 prompt 賭運氣,加這層保證一定轉成繁體。
_S2T = opencc.OpenCC("s2twp")


def to_traditional(text: str) -> str:
    return _S2T.convert(text) if text else text

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = PROJECT_ROOT / ".youtube_to_markdown.py"
OUT_DIR = PROJECT_ROOT / "輸出"


def _load_ytmd_module():
    spec = importlib.util.spec_from_file_location("ytmd", SCRIPT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ytmd = _load_ytmd_module()


class ProgressWriter:
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def write(self, stage, percent, message):
        with self._lock:
            self.path.write_text(
                json.dumps({"stage": stage, "percent": round(percent, 1), "message": message}, ensure_ascii=False),
                encoding="utf-8",
            )


class Heartbeat:
    """本機 Whisper/Ollama 這幾個階段沒有逐步進度可回報,跑的時候另外開一個
    背景執行緒,每秒更新一次「已執行 N 秒」文字,讓使用者知道還在跑、不是卡住。"""

    def __init__(self, progress: ProgressWriter, stage: str, percent: float, base_message: str):
        self.progress = progress
        self.stage = stage
        self.percent = percent
        self.base_message = base_message
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        start = time.time()
        while not self._stop.is_set():
            elapsed = int(time.time() - start)
            self.progress.write(self.stage, self.percent, f"{self.base_message}(已執行 {elapsed} 秒)")
            self._stop.wait(1)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join(timeout=2)


DOWNLOAD_PCT_RE = re.compile(r"\[download\]\s+(\d+(?:\.\d+)?)%")


def download_audio_with_progress(url: str, out_path: Path, progress: ProgressWriter) -> Path:
    """跟 ytmd.download_audio 邏輯一樣,但改用 Popen 即時讀取 yt-dlp 輸出,
    邊讀邊解析百分比即時回報進度(用 subprocess.run 要等全部結束才拿得到輸出)。"""
    cmd = [
        "yt-dlp", "-f", "bestaudio/best", "-x", "--audio-format", "wav",
        "-o", str(out_path.with_suffix("")) + ".%(ext)s", url,
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    for line in proc.stdout:
        m = DOWNLOAD_PCT_RE.search(line)
        if m:
            pct = float(m.group(1))
            progress.write("download", 5 + pct * 0.40, f"下載音軌中 {pct:.0f}%")
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError(f"下載音軌失敗(yt-dlp 結束代碼 {proc.returncode})")

    wav_path = out_path.with_suffix(".wav")
    if not wav_path.exists():
        candidates = list(out_path.parent.glob(out_path.stem + ".*"))
        if candidates:
            wav_path = candidates[0]
    return wav_path


CHAPTER_PAIR_RE = re.compile(r'"index"\s*:\s*(\d+)\s*,\s*"label"\s*:\s*"+(.*?)"+\s*[},]', re.DOTALL)


def _parse_chapters_response(response: str, segments) -> list:
    """用寬容的正則表達式抓 index/label 配對,不強求整段是合法 JSON——
    llama3.1:8b 這種小模型偶爾會產生多包一層陣列、標籤裡多打引號之類的
    格式錯誤,嚴格 json.loads 會直接整批放棄,但其實資料本身還在,值得撈出來。"""
    chapters = []
    for idx_str, label in CHAPTER_PAIR_RE.findall(response):
        idx = int(idx_str)
        label = label.strip()
        if not (0 <= idx < len(segments)) or not label:
            continue
        chapters.append({"time": segments[idx][0], "label": label})
    chapters.sort(key=lambda c: c["time"])
    return chapters


def build_chapters_with_ollama(segments, title, model="llama3.1:8b"):
    """把逐字稿切成帶編號的片段丟給 Ollama,請它指出每個重點開始的片段編號,
    再對回真實時間戳——不讓模型自己編時間,避免幻覺時間點跟影片對不上。"""
    if not segments:
        return []
    numbered = "\n".join(f"[{i}] {text}" for i, (_, text) in enumerate(segments))
    prompt = (
        f"以下是影片《{title}》的逐字稿,每行開頭的[數字]是片段編號。"
        "請找出 5 到 8 個「重點正式開始」的片段編號(通常是內容從開場鋪陳轉入"
        "正式講重點的轉折點,例如「第一點」「首先」「第一個建議」這種語句),"
        "用繁體中文替每個重點下一句簡短標題(10 個字以內,不要保留任何英文,"
        "專有名詞也要翻譯或音譯成中文)。"
        "只輸出 JSON 陣列,格式為 [{\"index\": 片段編號, \"label\": \"重點標題\"}],"
        "每個物件只能有一層陣列包住,label 的值裡面不要出現多餘的雙引號,"
        "不要輸出其他文字或說明:\n\n"
        f"{numbered[:8000]}"
    )
    for attempt in range(2):
        try:
            response = ytmd._call_ollama(prompt, model)
        except Exception as e:
            print(f"章節生成失敗(略過,不影響摘要): {e}")
            return []
        chapters = _parse_chapters_response(response, segments)
        if chapters:
            return chapters
        print(f"第 {attempt + 1} 次章節解析沒抓到任何結果,原始回應:\n{response}")
    return []


def main():
    url, progress_path, result_path = sys.argv[1], sys.argv[2], sys.argv[3]
    progress = ProgressWriter(progress_path)

    try:
        progress.write("metadata", 2, "讀取影片資訊中")
        meta = ytmd.fetch_metadata(url)
        title = meta.get("title", "youtube_video")
        safe_title = ytmd.sanitize_filename(title)

        OUT_DIR.mkdir(parents=True, exist_ok=True)
        tmp_audio_base = OUT_DIR / f".tmp_{safe_title}"

        progress.write("download", 5, "下載音軌中")
        audio_path = download_audio_with_progress(url, tmp_audio_base, progress)
        if not audio_path.exists():
            raise RuntimeError(f"找不到下載後的音檔: {audio_path}")

        with Heartbeat(progress, "transcribe", 45, "本機語音辨識中"):
            segments = ytmd.transcribe(audio_path)
        audio_path.unlink(missing_ok=True)
        progress.write("transcribe", 80, "語音辨識完成")

        full_text = "".join(text for _, text in segments)

        with Heartbeat(progress, "summarize", 82, "AI 生成重點摘要中"):
            summary = ytmd.summarize_with_ollama(full_text, title)
        summary = to_traditional(summary)
        progress.write("summarize", 92, "摘要完成")

        with Heartbeat(progress, "chapters", 94, "AI 尋找重點時間點中"):
            chapters = build_chapters_with_ollama(segments, title)
        for ch in chapters:
            ch["label"] = to_traditional(ch["label"])
        progress.write("chapters", 99, "章節分析完成")

        result = {"meta": meta, "segments": segments, "summary": summary, "chapters": chapters, "url": url}
        Path(result_path).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        progress.write("done", 100, "完成")

    except Exception as e:
        progress.write("error", 0, str(e))
        sys.exit(1)


if __name__ == "__main__":
    main()
