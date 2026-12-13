#!/usr/bin/env python3
"""
AI 每日快報 —— 每天自動抓「sources.json」裡幾個國外指標性 AI YouTube 頻道
的最新一支影片，本機 Whisper 轉錄、本機 Ollama 摘要、opencc 強制轉繁體，
整理成一份中文電子報草稿。全程零雲端費用，跟 [[project_youtube_quick_summary]]
共用同一套引擎（重用 ../.youtube_to_markdown.py 的函式，不是複製貼上）。

輸出草稿到 輸出/YYYY-MM-DD.md，不會自動發布到任何平台——發布前一定要
人工看過（避免翻譯/摘要出錯或誤踩版權，這是內容產品，出錯是公開的）。

用法：
    python3 daily_digest.py            # 正常執行，只處理跟上次不同的新影片
    python3 daily_digest.py --force    # 忽略 state.json，全部重新處理（測試用）
    python3 daily_digest.py --limit 1  # 只處理前 N 個來源（測試用，避免每次都跑全部）
"""
import sys
import json
import argparse
import subprocess
import importlib.util
import datetime
from pathlib import Path

import opencc

PROJECT_ROOT = Path(__file__).resolve().parent
ENGINE_PATH = PROJECT_ROOT.parent / ".youtube_to_markdown.py"
SOURCES_PATH = PROJECT_ROOT / "sources.json"
STATE_PATH = PROJECT_ROOT / "state.json"
OUT_DIR = PROJECT_ROOT / "輸出"

_S2T = opencc.OpenCC("s2twp")


def to_traditional(text: str) -> str:
    return _S2T.convert(text) if text else text


def _load_engine():
    spec = importlib.util.spec_from_file_location("ytmd", ENGINE_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load_json(path: Path, default):
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def save_json(path: Path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def get_latest_video(channel_url: str):
    """用 yt-dlp flat-playlist 抓頻道最新一支影片的 id/標題，不下載任何東西。"""
    result = subprocess.run(
        ["yt-dlp", "--flat-playlist", "--playlist-end", "1",
         "--print", "%(id)s|||%(title)s", channel_url],
        capture_output=True, text=True, check=True,
    )
    line = result.stdout.strip().splitlines()[-1] if result.stdout.strip() else ""
    if "|||" not in line:
        return None
    vid, title = line.split("|||", 1)
    return {"id": vid.strip(), "title": title.strip(), "url": f"https://www.youtube.com/watch?v={vid.strip()}"}


def process_video(ytmd, url: str, ollama_model: str):
    """重用 .youtube_to_markdown.py 的下載/轉錄/摘要邏輯，回傳 (meta, summary)。"""
    meta = ytmd.fetch_metadata(url)
    title = meta.get("title", "youtube_video")
    safe_title = ytmd.sanitize_filename(title)
    tmp_audio_base = OUT_DIR / f".tmp_{safe_title}"

    audio_path = ytmd.download_audio(url, tmp_audio_base)
    if not audio_path.exists():
        raise RuntimeError(f"找不到下載後的音檔: {audio_path}")

    segments = ytmd.transcribe(audio_path)
    audio_path.unlink(missing_ok=True)

    full_text = "".join(text for _, text in segments)
    summary = ytmd.summarize_with_ollama(full_text, title, ollama_model)
    return meta, to_traditional(summary) if summary else None


def build_digest_markdown(date_str: str, entries: list) -> str:
    lines = [
        f"# 🤖 AI 每日快報 — {date_str}",
        "",
        "> 每日精選幾個國外指標性 AI YouTube 頻道的最新一支影片，本機語音辨識＋摘要，"
        "全繁體中文，幾分鐘讀完當天 AI 圈大事。（本機引擎產生的草稿，發布前請人工複核。）",
        "",
        "---",
        "",
    ]
    for i, e in enumerate(entries, start=1):
        lines.append(f"## {i}. {e['title']}")
        lines.append("")
        lines.append(f"**來源頻道**：{e['source_name']} ｜ **原片連結**：[{e['url']}]({e['url']})")
        lines.append("")
        if e["summary"]:
            lines.append(e["summary"])
        else:
            lines.append("*（本機模型這次沒能生成摘要，建議人工看過原片後補寫，或改用 `--force` 重跑。）*")
        lines.append("")
        lines.append("---")
        lines.append("")
    lines.append("*本文摘要由本機 AI（Whisper + Ollama）生成，可能有誤植或誤解原意，"
                  "發布前請對照原片確認重點無誤，並保留原片連結供讀者查證。*")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="AI 每日快報產生器")
    parser.add_argument("--force", action="store_true", help="忽略 state.json，全部重新處理")
    parser.add_argument("--limit", type=int, default=None, help="只處理前 N 個來源（測試用）")
    parser.add_argument("--ollama-model", default="llama3.1:8b")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    ytmd = _load_engine()

    sources = load_json(SOURCES_PATH, [])
    if args.limit:
        sources = sources[: args.limit]
    state = load_json(STATE_PATH, {})

    entries = []
    for src in sources:
        name, channel_url = src["name"], src["channel_url"]
        print(f"檢查頻道：{name} ...")
        try:
            latest = get_latest_video(channel_url)
        except Exception as e:
            print(f"  抓取失敗，略過：{e}")
            continue
        if latest is None:
            print("  找不到影片，略過")
            continue

        if not args.force and state.get(channel_url) == latest["id"]:
            print(f"  沒有新影片（跟上次一樣：{latest['title']}），略過")
            continue

        print(f"  發現新影片：{latest['title']}，開始處理...")
        try:
            meta, summary = process_video(ytmd, latest["url"], args.ollama_model)
        except Exception as e:
            print(f"  處理失敗，略過：{e}")
            continue

        entries.append({
            "source_name": name,
            "title": to_traditional(meta.get("title", latest["title"])),
            "url": latest["url"],
            "summary": summary,
        })
        state[channel_url] = latest["id"]
        save_json(STATE_PATH, state)  # 每處理完一支就存檔，中途失敗也不會漏記已完成的

    if not entries:
        print("今天沒有新影片可整理，不產生草稿。")
        ytmd.notify_macos("今天沒有新影片，未產生草稿", "AI 每日快報")
        return

    date_str = datetime.date.today().isoformat()
    digest_md = build_digest_markdown(date_str, entries)
    out_path = OUT_DIR / f"{date_str}.md"
    out_path.write_text(digest_md, encoding="utf-8")

    print(f"\n完成：{out_path}（共 {len(entries)} 篇）")
    ytmd.notify_macos(f"共 {len(entries)} 篇新影片摘要，草稿待審核", "AI 每日快報產生完成")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
