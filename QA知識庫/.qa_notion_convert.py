#!/usr/bin/env python3
"""
Notion → Q&A知識庫待處理暫存 一鍵抓取工具（免費版）

用法：
    雙擊根目錄的「QA知識庫_Notion轉換.app」，跳出視窗貼上Notion頁面網址即可。
    (這支.py是內部實作，也可手動跑：python3 .qa_notion_convert.py "<Notion網址>")

這支只負責「抓資料」，不呼叫任何AI服務、不花錢：
    1. 呼叫既有的 .notion_to_markdown.py 把該頁面抓成本機Markdown（沿用同一套Notion
       API存取邏輯跟.notion_token，不重複開發）。
    2. 存到 未整理/ 資料夾。

抓完之後，回到 Claude Code 對話裡跟 Claude 說一聲「處理待處理資料夾」，由 Claude
本身（用你的Claude Code訂閱額度，不額外花錢）讀取內容、做Q&A拆解跟跟既有知識庫比對
去重，再呼叫 .qa_merge_apply.py 寫進主檔Excel。處理完的原始檔會被搬到
已整理/已處理/ 底下，避免重複處理。
"""
import sys
import subprocess
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
NOTION_TO_MD = PROJECT_ROOT.parent / "Notion轉Markdown" / ".notion_to_markdown.py"
PENDING_DIR = PROJECT_ROOT / "未整理"


def fetch_notion_markdown(url: str) -> Path:
    """呼叫既有的notion_to_markdown.py抓頁面內容，存進待處理資料夾，回傳存檔路徑。"""
    PENDING_DIR.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [sys.executable, str(NOTION_TO_MD), url, "-o", str(PENDING_DIR)],
        capture_output=True, text=True, timeout=180,
    )
    if result.returncode != 0:
        raise RuntimeError(f"抓取Notion頁面失敗：\n{result.stdout}\n{result.stderr}")

    md_files = sorted(PENDING_DIR.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not md_files:
        raise RuntimeError(f"沒有找到轉出的Markdown檔，notion_to_markdown.py輸出：\n{result.stdout}")
    return md_files[0]


def notify_macos(message: str, title: str = "Notion 抓取完成"):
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


def main():
    if len(sys.argv) < 2:
        print("用法：python3 .qa_notion_convert.py \"<Notion頁面網址>\"")
        sys.exit(1)
    url = sys.argv[1].strip()

    try:
        print(f"抓取Notion頁面：{url}")
        md_path = fetch_notion_markdown(url)
        print(f"已存到待處理資料夾：{md_path}")
        notify_macos(
            f"已抓好「{md_path.stem}」，放進待處理資料夾。"
            "回Claude Code跟我說「處理待處理資料夾」就會轉成Q&A併入知識庫。",
        )
    except Exception as e:
        print(f"發生錯誤：{e}")
        notify_macos(f"抓取失敗：{e}", title="Notion 抓取失敗")
        sys.exit(1)


if __name__ == "__main__":
    main()
