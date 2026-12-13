#!/usr/bin/env python3
"""
把一份 Q&A merge plan(JSON檔) 套用進知識庫主檔，存成新版本。

這支不是給使用者雙擊用的，是 Claude Code 在對話裡幫使用者「處理」暫存資料夾裡的
待處理內容時呼叫的——Claude讀完暫存的Notion/Mail原始資料、自己做完Q&A拆解跟去重
判斷之後，把結果寫成一份plan json，丟給這支腳本負責可靠地寫進Excel、管理版本號，
不用每次都手動兜openpyxl的格式化細節。

用法：
    python3 .qa_merge_apply.py <plan.json>

plan.json 格式：一個JSON陣列，每個元素是：
    {"action":"merge","target_index":整數,"merged_a":"...","root_note":"選填",
     "proj":"來源專案標籤"}
    {"action":"new","q":"...","a":"...","phase":"...","unit":"...","cbc":"是/否",
     "root_note":"...","proj":"來源專案標籤"}
target_index 對應目前最新版本Excel裡的列順序(從0開始，第0筆=Excel第2列)。
"""
import json
import sys
import importlib.util
from pathlib import Path

# 檔名開頭是點(.qa_master_lib.py)，一般 import 語法認不得，用 importlib 指定路徑載入
_lib_path = Path(__file__).resolve().parent / ".qa_master_lib.py"
_spec = importlib.util.spec_from_file_location("qa_master_lib", _lib_path)
_qa_master_lib = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_qa_master_lib)
load_existing_rows = _qa_master_lib.load_existing_rows
apply_merge_plan = _qa_master_lib.apply_merge_plan
save_new_version = _qa_master_lib.save_new_version
notify_macos = _qa_master_lib.notify_macos


def main():
    if len(sys.argv) < 2:
        print("用法：python3 .qa_merge_apply.py <plan.json>")
        sys.exit(1)

    plan_path = Path(sys.argv[1])
    plan_items = json.loads(plan_path.read_text(encoding="utf-8"))

    existing_rows = load_existing_rows()
    new_count = sum(1 for i in plan_items if i.get("action") == "new")
    merge_count = sum(1 for i in plan_items if i.get("action") == "merge")

    merged_rows = apply_merge_plan(existing_rows, plan_items)
    out_path = save_new_version(merged_rows)

    msg = f"新增{new_count}則、合併{merge_count}則，存成 {out_path.name}，共{len(merged_rows)}列"
    print(msg)
    notify_macos(msg, title="Q&A知識庫已更新")


if __name__ == "__main__":
    main()
