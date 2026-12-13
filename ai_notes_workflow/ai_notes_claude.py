#!/usr/bin/env python3
"""
AI筆記工作流 —— Claude 版（走 Claude Code 訂閱額度，不用 Anthropic API 帳單）

掃描 Notion「每日待辦」裡的 (AI筆記) 頁面，抓出黃色標注詞，用本機 `claude` CLI
（含 WebSearch 查證）研究並寫成知識庫文章，建立到「內容」data source，
再回填連結到原本的黃色標注詞。品質等同一般跟 Claude 對話，但吃的是你
Claude Code/Claude.ai 訂閱方案的用量額度，不需要另外開 Anthropic API 帳單。

用法：
    python3 ai_notes_claude.py             # 先列出會處理的詞，確認後才動手
    python3 ai_notes_claude.py --yes       # 全自動不暫停（適合排程執行）
    python3 ai_notes_claude.py --dry-run   # 只列出會處理的詞，不寫入 Notion
    python3 ai_notes_claude.py --redo      # 連已經做過的詞（黃色標注已有連結）也重新處理一次

預設會跳過黃色標注已經有連結的詞（代表之前已經處理過），不用擔心重跑會
浪費時間/額度重新生成已經做好的內容；想強制全部重來才加 --redo。
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import runner
from writers.claude_cli_writer import ClaudeCliArticleWriter


def main():
    parser = argparse.ArgumentParser(description="AI筆記工作流（Claude 版）")
    parser.add_argument("--dry-run", action="store_true", help="只列出會處理的詞，不寫入 Notion")
    parser.add_argument("--yes", action="store_true", help="略過確認提示，全自動執行")
    parser.add_argument("--redo", action="store_true", help="連已經做過（有連結）的詞也重新處理")
    args = parser.parse_args()

    try:
        writer = ClaudeCliArticleWriter()
    except Exception as e:
        runner.notify("AI筆記工作流（Claude）啟動失敗", str(e)[:200])
        raise

    runner.run(writer, label="Claude", skip_confirm=args.yes, dry_run=args.dry_run,
               include_done=args.redo)


if __name__ == "__main__":
    main()
