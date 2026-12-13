#!/usr/bin/env python3
"""
AI筆記工作流 —— 本機 Ollama 版

掃描 Notion「每日待辦」裡的 (AI筆記) 頁面，抓出黃色標注詞，用本機 Ollama
寫成知識庫文章，建立到「內容」data source，再回填連結到原本的黃色標注詞。
免費、電腦已裝好 Ollama 就能跑，但沒有網路查證能力，品質明顯不如 Claude 版
——寫完的文章請務必人工複核，尤其是資料來源。

用法：
    python3 ai_notes_ollama.py             # 先列出會處理的詞，確認後才動手
    python3 ai_notes_ollama.py --yes       # 全自動不暫停（適合排程執行）
    python3 ai_notes_ollama.py --dry-run   # 只列出會處理的詞，不寫入 Notion
    python3 ai_notes_ollama.py --redo      # 連已經做過的詞（黃色標注已有連結）也重新處理一次

預設會跳過黃色標注已經有連結的詞（代表之前已經處理過），不用擔心重跑會
浪費時間重新生成已經做好的內容；想強制全部重來才加 --redo。
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import runner
from writers.ollama_writer import OllamaArticleWriter


def main():
    parser = argparse.ArgumentParser(description="AI筆記工作流（本機 Ollama 版）")
    parser.add_argument("--dry-run", action="store_true", help="只列出會處理的詞，不寫入 Notion")
    parser.add_argument("--yes", action="store_true", help="略過確認提示，全自動執行")
    parser.add_argument("--redo", action="store_true", help="連已經做過（有連結）的詞也重新處理")
    args = parser.parse_args()

    try:
        writer = OllamaArticleWriter()
    except Exception as e:
        runner.notify("AI筆記工作流（Ollama）啟動失敗", str(e)[:200])
        raise

    runner.run(writer, label="Ollama", skip_confirm=args.yes, dry_run=args.dry_run,
               include_done=args.redo)


if __name__ == "__main__":
    main()
