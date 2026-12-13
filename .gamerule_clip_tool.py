#!/usr/bin/env python3
"""
影片片段擷取工具(原為《遊戲的法則》專用,現支援任意影片)

功能:給一段影片網址、一個命名、以及一段或多段時間範圍,
自動下載、依範圍切成多個短片、依命名+編號
(例如 <命名>_01.mp4...)命名,存進固定資料夾:
    /Users/victor/Downloads/AI Project01/遊戲的法則遊戲規則影片/

命名規則:
    輸入符合「S1E03」這種季集格式時,沿用既有慣例,自動在前面加上
    「遊戲的法則」字首(例如 遊戲的法則S1E03_01.mp4)。
    輸入其他任意文字時,直接依輸入內容命名,不會加「遊戲的法則」字首
    (例如輸入「XX大逃殺」→ XX大逃殺_01.mp4)。

下載透過 yt-dlp,理論上不限 Bilibili,只要是 yt-dlp 支援的網站都能試
(YouTube等)——沒實測過的網站如果抓不到,先當個案處理,不用整支工具改邏輯。

同一命名已經存在的片段不會被覆蓋,新片段會接著既有編號往後排。
影片會轉成 852x480 / 900kbps 規格,跟專案裡既有片段風格一致,
也順便避開 Cloudflare Workers 靜態資源 25MB 上限(1080p原始畫質常會超過)。

用法:
    雙擊根目錄的「遊戲的法則片段擷取.app」,依序跳出視窗輸入網址/命名/片段數/
    每段時間範圍,丟到背景執行,完成後跳系統通知。

    這支 .py 是內部實作,不用直接雙擊；也可以用下面指令手動跑:
    python3 .gamerule_clip_tool.py "<網址>" S1E03 "0:08:17~0:10:50" "0:12:05~0:12:34"
    python3 .gamerule_clip_tool.py "<網址>" XX大逃殺 "0:08:17~0:10:50"

首次使用需先安裝(僅需一次):
    brew install yt-dlp ffmpeg
"""
import sys
import re
import os
import glob
import shutil
import argparse
import tempfile
import subprocess

DEST_DIR = "/Users/victor/Downloads/AI Project01/遊戲的法則遊戲規則影片"
NOTIFY_TITLE = "遊戲的法則片段擷取"


class ClipError(Exception):
    """使用者輸入錯誤或下載/切片失敗，訊息本身就是要顯示給使用者看的錯誤說明"""


def notify_macos(message: str, title: str = NOTIFY_TITLE, sound: str = "Ping"):
    """不論從命令列或GUI跑、也不論視窗是不是被隱藏，結束時都靠系統通知讓使用者知道"""
    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace('"', '\\"')
    try:
        subprocess.run(
            ["osascript", "-e",
             f'display notification "{esc(message)}" with title "{esc(title)}" sound name "{sound}"'],
            check=False, capture_output=True,
        )
    except Exception:
        pass


def check_tool(name: str):
    if shutil.which(name) is None:
        raise ClipError(f"找不到 {name}，請先安裝：brew install {name}")


def parse_label(raw: str) -> str:
    """決定檔名開頭：符合 S1E03 這種季集格式時沿用既有命名慣例，
    自動正規化並加上「遊戲的法則」字首；其他任意文字則直接照輸入內容當檔名開頭，
    不加「遊戲的法則」字首（僅過濾掉會破壞檔名/路徑的字元）。"""
    raw = raw.strip()
    if not raw:
        raise ClipError("命名不能是空白")
    m = re.match(r"^[Ss](\d+)[Ee](\d+)$", raw)
    if m:
        season, episode = m.groups()
        return f"遊戲的法則S{int(season)}E{int(episode):02d}"
    return re.sub(r'[\/:*?"<>|]', "-", raw)


def to_seconds(ts: str) -> int:
    parts = ts.strip().split(":")
    if not parts or not all(p.isdigit() for p in parts):
        raise ClipError(f"時間格式錯誤：{ts}")
    parts = [int(p) for p in parts]
    while len(parts) < 3:
        parts.insert(0, 0)
    h, m, s = parts
    return h * 3600 + m * 60 + s


def parse_range(raw: str):
    m = re.match(r"^\s*([\d:]+)\s*~\s*([\d:]+)\s*$", raw)
    if not m:
        raise ClipError(f"時間範圍格式錯誤：{raw}（應為 開始~結束，例如 0:08:17~0:10:50）")
    start, end = m.group(1), m.group(2)
    if to_seconds(end) <= to_seconds(start):
        raise ClipError(f"結束時間必須晚於開始時間：{raw}")
    return start, end


def next_index(label: str) -> int:
    existing = glob.glob(os.path.join(DEST_DIR, glob.escape(label) + "_*.mp4"))
    nums = [int(m.group(1)) for f in existing if (m := re.search(r"_(\d+)\.mp4$", f))]
    return max(nums) + 1 if nums else 1


def run_subprocess(cmd, log_path=None):
    """log_path給定時，把yt-dlp/ffmpeg的雜訊輸出丟進log檔而不是直接印出來——
    GUI模式沒有終端機可看，塞進小視窗的log區只放我們自己的進度訊息，比較乾淨"""
    if log_path:
        with open(log_path, "a") as f:
            return subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT)
    return subprocess.run(cmd)


def download_source(url: str, tmpdir: str, log_path=None) -> str:
    template = os.path.join(tmpdir, "source.%(ext)s")
    cmd = [
        "yt-dlp", "-f", "bv*+ba/b", "--merge-output-format", "mp4",
        # --http-chunk-size 避免長連線在大檔案中途被 CDN 斷線導致卡在同一個百分比重試不完
        "--http-chunk-size", "5M", "--retries", "20", "--fragment-retries", "20",
        "-o", template, url,
    ]
    result = run_subprocess(cmd, log_path)
    if result.returncode != 0:
        raise ClipError("下載失敗，請檢查網址或網路連線（透過 yt-dlp 下載，不限 Bilibili，但沒實測過的網站可能不支援）")
    matches = glob.glob(os.path.join(tmpdir, "source.*"))
    if not matches:
        raise ClipError("下載完成但找不到影片檔")
    return matches[0]


def cut_clip(source: str, start: str, end: str, out_path: str, log_path=None):
    cmd = [
        "ffmpeg", "-y", "-i", source, "-ss", start, "-to", end,
        "-vf", "scale=852:480", "-c:v", "libx264", "-b:v", "900k",
        "-c:a", "aac", "-b:a", "128k", "-preset", "fast",
        out_path, "-loglevel", "error",
    ]
    result = run_subprocess(cmd, log_path)
    if result.returncode != 0:
        raise ClipError(f"切片失敗：{start}~{end}")


def run_pipeline(url: str, label_raw: str, range_strs, log=print, log_path=None):
    """核心流程，CLI跟GUI共用；成功回傳(label, 存檔檔名列表)，失敗一律丟ClipError"""
    check_tool("yt-dlp")
    check_tool("ffmpeg")

    label = parse_label(label_raw)
    ranges = [parse_range(r) for r in range_strs]
    if not ranges:
        raise ClipError("至少要輸入一段時間範圍")

    os.makedirs(DEST_DIR, exist_ok=True)
    start_idx = next_index(label)

    tmpdir = tempfile.mkdtemp(prefix="gamerule_clip_")
    try:
        log(f"下載中：{url}")
        source = download_source(url, tmpdir, log_path=log_path)

        saved = []
        for i, (start, end) in enumerate(ranges):
            idx = start_idx + i
            filename = f"{label}_{idx:02d}.mp4"
            out_path = os.path.join(DEST_DIR, filename)
            log(f"切片段 {idx}：{start}~{end} → {filename}")
            cut_clip(source, start, end, out_path, log_path=log_path)
            saved.append(filename)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    return label, saved


def run_cli(argv):
    parser = argparse.ArgumentParser(description="影片片段擷取工具（命令列除錯用）")
    parser.add_argument("url", help="影片網址（yt-dlp 支援的網站，可含分P參數）")
    parser.add_argument("label", help="檔名命名。S1E03 這種格式會自動加「遊戲的法則」字首，其他文字直接照樣命名")
    parser.add_argument("ranges", nargs="+", help="時間範圍，格式 開始~結束，例如 0:08:17~0:10:50")
    args = parser.parse_args(argv)

    try:
        label, saved = run_pipeline(args.url, args.label, args.ranges, log=print)
    except ClipError as e:
        print(f"錯誤：{e}", file=sys.stderr)
        notify_macos(str(e), sound="Basso")
        sys.exit(1)

    summary = "、".join(saved)
    print(f"完成：{summary}")
    notify_macos(f"{label} 共{len(saved)}段已存入資料夾：{summary}")



if __name__ == "__main__":
    run_cli(sys.argv[1:])
