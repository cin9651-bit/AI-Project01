#!/usr/bin/env python3
"""
YouTube 影片轉 Markdown 工具(本機執行,不上傳雲端)

功能類似瀏覽器上的「小結」擴充套件:給一個 YouTube 網址,自動抓取影片
資訊、下載音軌、用本機 Whisper 轉錄逐字稿、再用本機 Ollama 生成重點摘要,
整理成一份 Markdown 檔案。全程不需要 YouTube API key,不需要字幕存在
(自動語音辨識,連沒有上字幕的影片也能處理)。

用法:
    雙擊根目錄的 youtube_to_markdown.app,跳出視窗貼上網址即可
    (這支 .py 是內部實作,不用直接執行；也可用 python3 .youtube_to_markdown.py "<網址>" [--no-summary] 手動跑)

首次使用需先安裝(僅需一次):
    brew install yt-dlp
    python3 -m venv .venv_whisper
    .venv_whisper/bin/pip install -q mlx-whisper

摘要功能需要本機跑著 Ollama(ollama serve),預設用 llama3.1:8b。
沒有 Ollama 或想跳過摘要,加 --no-summary 只留逐字稿。

輸出:
    輸出/<影片標題>.md
"""
import sys
import re
import json
import subprocess
import argparse
import urllib.request
from pathlib import Path


def notify_macos(message: str, title: str = "YouTube 轉 Markdown"):
    """背景執行時用系統通知取代終端機輸出,這樣一鍵丟到背景跑也知道何時完成"""
    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace('"', '\\"')
    try:
        subprocess.run(
            ["osascript", "-e",
             f'display notification "{esc(message)}" with title "{esc(title)}" sound name "Ping"'],
            check=False, capture_output=True,
        )
    except Exception:
        pass


def _add_venv_site_packages():
    """讓腳本用任何 python3 直接執行都找得到 .venv_whisper 裡裝的套件"""
    venv_lib = Path(__file__).resolve().parent / ".venv_whisper" / "lib"
    if not venv_lib.exists():
        return
    for py_dir in venv_lib.glob("python3.*"):
        site_packages = py_dir / "site-packages"
        if site_packages.exists() and str(site_packages) not in sys.path:
            sys.path.insert(0, str(site_packages))


_add_venv_site_packages()

KNOWN_HALLUCINATIONS = [
    "谢谢大家", "謝謝大家", "谢谢观看", "謝謝觀看",
    "请不吝点赞", "訂閱", "转发", "打赏支持明镜与点点栏目",
    "中文字幕志愿者", "字幕志愿者", "字幕由", "提供字幕",
    "ご視聴ありがとうございました", "ご視聴いただき",
    "法定人數不足",
]


def is_repetition(text: str, min_repeat: int = 6) -> bool:
    stripped = text.strip()
    if len(stripped) < min_repeat:
        return False
    for unit_len in range(1, 9):
        if len(stripped) < unit_len * min_repeat:
            continue
        unit = stripped[:unit_len]
        pattern = unit * (len(stripped) // unit_len)
        if stripped.startswith(pattern) and len(pattern) >= unit_len * min_repeat:
            return True
    return False


def is_hallucination(text: str, no_speech_prob) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    if no_speech_prob is not None and no_speech_prob > 0.6:
        return True
    for phrase in KNOWN_HALLUCINATIONS:
        if phrase in stripped:
            return True
    return is_repetition(stripped)


def fmt_ts(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def sanitize_filename(name: str) -> str:
    name = re.sub(r'[/\\:*?"<>|]', "_", name).strip()
    return name[:80] if len(name) > 80 else name


def fetch_metadata(url: str) -> dict:
    print("讀取影片資訊中...")
    result = subprocess.run(
        ["yt-dlp", "--dump-json", "--no-download", url],
        capture_output=True, text=True, check=True,
    )
    return json.loads(result.stdout)


def download_audio(url: str, out_path: Path) -> Path:
    print("下載音軌中...")
    subprocess.run(
        ["yt-dlp", "-f", "bestaudio/best", "-x", "--audio-format", "wav",
         "-o", str(out_path.with_suffix("")) + ".%(ext)s", url],
        check=True,
    )
    wav_path = out_path.with_suffix(".wav")
    if not wav_path.exists():
        candidates = list(out_path.parent.glob(out_path.stem + ".*"))
        if candidates:
            wav_path = candidates[0]
    return wav_path


def transcribe(audio_path: Path):
    import mlx_whisper
    print(f"轉錄中: {audio_path.name} ...(本機 Whisper,不上傳雲端)")
    result = mlx_whisper.transcribe(
        str(audio_path),
        path_or_hf_repo="mlx-community/whisper-large-v3-turbo",
        condition_on_previous_text=False,
        hallucination_silence_threshold=2.0,
        verbose=False,
    )
    segments = []
    for seg in result["segments"]:
        text = seg["text"].strip()
        no_speech = seg.get("no_speech_prob", 0.0)
        if not is_hallucination(text, no_speech):
            segments.append((seg["start"], text))
    return segments


REFUSAL_PATTERNS = [
    "不能", "不可以", "無法", "无法", "拒絕", "拒绝",
    "i cannot", "i can't", "i'm not able", "cannot provide", "won't provide",
]


def _looks_like_refusal(text: str) -> bool:
    """真正的條列摘要至少有好幾行、上百字;拒答通常是一兩句短話,
    只要短文字裡出現這些否定詞,幾乎可以確定是拒答而不是巧合。"""
    stripped = text.strip()
    lowered = stripped.lower()
    is_short = len(stripped) < 60
    has_bullet_lines = stripped.count("\n") >= 3
    return is_short and not has_bullet_lines and any(p.lower() in lowered for p in REFUSAL_PATTERNS)


def _call_ollama(prompt: str, model: str) -> str:
    payload = json.dumps({
        "model": model,
        "prompt": prompt,
        "stream": False,
    }).encode("utf-8")
    req = urllib.request.Request(
        "http://localhost:11434/api/generate",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data.get("response", "").strip()


def _strip_preamble(text: str) -> str:
    """有些回應會先加一段「我無法提供完整摘要,但以下是重點:」之類的鋪陳,
    再接真正的條列內容。抓到第一個條列符號(*/-/數字.)就從那裡開始留,
    去掉前面模型自己加的免責聲明,避免寫進最終 Markdown 看起來很怪。"""
    lines = text.split("\n")
    for i, line in enumerate(lines):
        if re.match(r"^\s*([*\-•]|\d+[.)、])\s+\S", line):
            return "\n".join(lines[i:]).strip()
    return text.strip()


def summarize_with_ollama(full_text: str, title: str, model: str = "llama3.1:8b"):
    """本機小模型偶爾會把新聞/科普類逐字稿(含刑案、傷害等真實事件描述)
    誤判成需要拒答的內容,即使原始素材只是客觀報導。這裡先用一般提示詞,
    被拒答的話换一個「客觀新聞編輯」的框架重試一次,兩次都失敗就放棄摘要、
    不影響逐字稿本身。"""
    print(f"用本機 Ollama({model})生成摘要中...")
    translate_rule = (
        "全部使用繁體中文書寫,不要保留任何英文單字、片語或原文引用,"
        "專有名詞、人名、術語也要翻譯或音譯成中文(第一次出現可在中文後面加註英文原名的括號,"
        "例如「深度學習(Deep Learning)」,但正文其餘部分一律用中文稱呼)。"
    )
    prompts = [
        (
            f"以下是一部影片《{title}》的逐字稿。請條列出 5 到 8 條重點摘要,"
            f"每條一句話,不要加編號以外的說明文字,只輸出條列重點。{translate_rule}\n\n{full_text[:8000]}"
        ),
        (
            "你是一名新聞編輯,任務是客觀摘要以下報導文字的事實重點,不做價值判斷、"
            f"不加警語。請條列 5 到 8 條重點,只輸出條列重點。{translate_rule}\n\n{full_text[:8000]}"
        ),
    ]
    for attempt, prompt in enumerate(prompts, start=1):
        try:
            response = _call_ollama(prompt, model)
        except Exception as e:
            print(f"摘要生成失敗(略過,不影響逐字稿): {e}")
            return None
        if response and not _looks_like_refusal(response):
            return _strip_preamble(response)
        print(f"第 {attempt} 次嘗試被模型拒答或回應異常,{'重試中...' if attempt < len(prompts) else '放棄摘要。'}")
    return None


def build_markdown(meta: dict, segments, summary, url: str) -> str:
    title = meta.get("title", "未知標題")
    channel = meta.get("uploader") or meta.get("channel") or "未知頻道"
    upload_date = meta.get("upload_date", "")
    if upload_date and len(upload_date) == 8:
        upload_date = f"{upload_date[:4]}-{upload_date[4:6]}-{upload_date[6:]}"
    duration = meta.get("duration")
    duration_str = fmt_ts(duration) if duration else "未知"
    view_count = meta.get("view_count")

    lines = [f"# {title}", ""]
    lines.append("| 項目 | 內容 |")
    lines.append("|---|---|")
    lines.append(f"| 頻道 | {channel} |")
    lines.append(f"| 發布日期 | {upload_date or '未知'} |")
    lines.append(f"| 時長 | {duration_str} |")
    if view_count:
        lines.append(f"| 觀看次數 | {view_count:,} |")
    lines.append(f"| 網址 | {url} |")
    lines.append("")

    if summary:
        lines.append("## 重點摘要")
        lines.append("")
        lines.append(summary)
        lines.append("")

    lines.append("## 逐字稿")
    lines.append("")
    for start, text in segments:
        lines.append(f"**[{fmt_ts(start)}]** {text}")
        lines.append("")

    lines.append("---")
    lines.append("*本機語音辨識產生,可能有誤植,涉及專有名詞/數字建議對照原片確認。*")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="YouTube 影片轉 Markdown(本機執行)")
    parser.add_argument("url", help="YouTube 影片網址")
    parser.add_argument("--no-summary", action="store_true", help="跳過 AI 摘要,只輸出逐字稿")
    parser.add_argument("--ollama-model", default="llama3.1:8b", help="摘要用的 Ollama 模型(預設 llama3.1:8b)")
    parser.add_argument("-o", "--output-dir", default=None, help="輸出資料夾(預設專案的 輸出/)")
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parent
    out_dir = Path(args.output_dir) if args.output_dir else project_root / "輸出"
    out_dir.mkdir(parents=True, exist_ok=True)

    meta = fetch_metadata(args.url)
    title = meta.get("title", "youtube_video")
    safe_title = sanitize_filename(title)

    tmp_audio_base = out_dir / f".tmp_{safe_title}"
    audio_path = download_audio(args.url, tmp_audio_base)
    if not audio_path.exists():
        msg = f"找不到下載後的音檔: {audio_path}"
        print(msg)
        notify_macos(f"失敗:{msg}")
        sys.exit(1)

    segments = transcribe(audio_path)
    audio_path.unlink(missing_ok=True)

    full_text = "".join(text for _, text in segments)
    summary = None
    if not args.no_summary:
        summary = summarize_with_ollama(full_text, title, args.ollama_model)

    markdown = build_markdown(meta, segments, summary, args.url)
    out_path = out_dir / f"{safe_title}.md"
    out_path.write_text(markdown, encoding="utf-8")

    print(f"\n完成:{out_path}")
    print(f"共 {len(segments)} 段逐字稿" + ("" if summary else "(未生成摘要)"))
    notify_macos(f"{title[:40]}\n已轉成 Markdown,共 {len(segments)} 段逐字稿")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
    except SystemExit:
        raise
    except Exception as e:
        notify_macos(f"執行失敗:{e}")
        raise
