#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
班表轉Excel · 核心邏輯
從標準輸入讀入班表 JSON，轉存成直式 Excel（.xlsx）。

輸入 JSON 支援兩種欄位命名（相容舊版 AI Project02 Windows 版本 + 新版）：
  姓名欄位: "employee" 或 "person"
  班表陣列: "schedule" 或 "entries"
  每筆項目: {"date": "YYYY-MM-DD", "shift": "..."}

不是由使用者雙擊執行——由同資料夾的「班表轉Excel.app」呼叫。
"""
import json
import re
import sys
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

HERE = Path(__file__).resolve().parent
OUTPUT_DIR = HERE / "output"


def load_schedule(raw_text: str) -> tuple[str, list[dict]]:
    data = json.loads(raw_text)

    name = data.get("employee") or data.get("person") or "未命名"
    entries = data.get("schedule") or data.get("entries") or []

    if not entries:
        raise ValueError("JSON 裡沒有找到班表資料（schedule / entries 都是空的）")

    cleaned = []
    for i, item in enumerate(entries):
        date_str = item.get("date")
        shift = item.get("shift")
        if not date_str or shift is None:
            raise ValueError(f"第 {i + 1} 筆資料缺少 date 或 shift 欄位：{item}")
        try:
            date_obj = datetime.strptime(date_str, "%Y-%m-%d").date()
        except ValueError:
            raise ValueError(f"第 {i + 1} 筆日期格式錯誤（要 YYYY-MM-DD）：{date_str}")
        cleaned.append({"date": date_obj, "shift": str(shift)})

    cleaned.sort(key=lambda x: x["date"])
    return name, cleaned


def next_version(stem_prefix: str) -> int:
    """掃 output/ 資料夾裡符合 <stem_prefix>V\\d+.xlsx 的檔案，回傳下一個版號（找不到就是 1）。"""
    pattern = re.compile(re.escape(stem_prefix) + r"V(\d+)\.xlsx$")
    max_v = 0
    if OUTPUT_DIR.exists():
        for f in OUTPUT_DIR.iterdir():
            m = pattern.match(f.name)
            if m:
                max_v = max(max_v, int(m.group(1)))
    return max_v + 1


def build_excel(name: str, entries: list[dict]) -> Path:
    wb = Workbook()
    ws = wb.active
    ws.title = "班表"

    header_fill = PatternFill(start_color="3E6B8A", end_color="3E6B8A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True)
    center = Alignment(horizontal="center", vertical="center")

    ws["A1"] = "班別"
    ws["B1"] = "日期"
    for cell in ("A1", "B1"):
        ws[cell].fill = header_fill
        ws[cell].font = header_font
        ws[cell].alignment = center

    for row, item in enumerate(entries, start=2):
        shift_cell = ws.cell(row=row, column=1, value=item["shift"])
        shift_cell.alignment = center
        date_cell = ws.cell(row=row, column=2, value=item["date"])
        date_cell.number_format = "yyyy/mm/dd"
        date_cell.alignment = center

    ws.column_dimensions[get_column_letter(1)].width = 16
    ws.column_dimensions[get_column_letter(2)].width = 14
    ws.freeze_panes = "A2"

    OUTPUT_DIR.mkdir(exist_ok=True)
    today = datetime.now().strftime("%Y%m%d")
    stem_prefix = f"{name}班表_{today}_"  # 項目名稱 + 當天日期 + _
    version = next_version(stem_prefix)   # 同一天已有幾份，版號就接著往下編
    out_path = OUTPUT_DIR / f"{stem_prefix}V{version:02d}.xlsx"
    wb.save(out_path)
    return out_path


def main():
    raw_text = sys.stdin.read()
    if not raw_text.strip():
        print("錯誤：沒有讀到任何 JSON 內容。", file=sys.stderr)
        sys.exit(1)

    try:
        name, entries = load_schedule(raw_text)
        out_path = build_excel(name, entries)
    except json.JSONDecodeError as e:
        print(f"錯誤：JSON 格式有問題 - {e}", file=sys.stderr)
        sys.exit(1)
    except ValueError as e:
        print(f"錯誤：{e}", file=sys.stderr)
        sys.exit(1)

    print(f"OK|{name}|{len(entries)}|{out_path}")


if __name__ == "__main__":
    main()
