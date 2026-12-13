"""
KM Q&A知識庫共用工具庫——Notion工具跟Mail工具都會import這支。

免費版設計：這支只負責「檔案面」的事——版本管理、讀既有Q&A、把合併結果寫成新版本
Excel。「把原始內容拆成Q&A、判斷跟既有問題是否重複」這個語意判斷的部分，不是這支
腳本做的（也做不到），是由使用者拿抓好的原始資料回來 Claude Code 對話裡，讓 Claude
本身用推理去做，做完再呼叫 .qa_merge_apply.py 把結果寫進Excel。這樣不用另外申請/
儲值 Anthropic API，用的是使用者原本就在付的 Claude Code 訂閱額度。

純stdlib以外只依賴openpyxl（這個資料夾其他工具已經裝在 .venv_mail_to_excel 裡）。
"""
import re
import subprocess
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

PROJECT_ROOT = Path(__file__).resolve().parent
QA_DIR = PROJECT_ROOT
QA_DIR.mkdir(parents=True, exist_ok=True)
BASE_NAME = "PM工作Q&A知識庫"
LEGACY_PATH = QA_DIR / f"{BASE_NAME}.xlsx"  # 第一版沒有版號的舊檔

HEADERS = [
    "Q 問題", "A 答案", "情境／階段", "對接單位", "Case-by-case", "根本延伸", "出現次數", "備註（來源專案）",
    "人工確認狀態", "確認人", "確認日期", "Chatbot測試狀態", "Chatbot測試日期", "Chatbot實際回答摘要", "負責人",
]
COL_WIDTHS = [42, 52, 16, 14, 13, 40, 10, 20, 14, 10, 12, 15, 12, 40, 10]

VERIFY_STATUSES = ["未確認", "已確認正確", "已確認需修正"]
BOT_STATUSES = ["未測試", "正確", "部分正確", "錯誤"]


def notify_macos(message: str, title: str = "KM Q&A知識庫"):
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


# ---------------- 版本檔案管理 ----------------

def find_latest_version():
    """回傳 (目前最新的Excel路徑或None, 下一個版號字串如'01')"""
    versioned = sorted(QA_DIR.glob(f"{BASE_NAME}_v*.xlsx"))
    max_n = 0
    for p in versioned:
        m = re.search(r"_v(\d+)\.xlsx$", p.name)
        if m:
            max_n = max(max_n, int(m.group(1)))
    if max_n > 0:
        latest = QA_DIR / f"{BASE_NAME}_v{max_n:02d}.xlsx"
        return latest, f"{max_n + 1:02d}"
    if LEGACY_PATH.exists():
        return LEGACY_PATH, "01"
    return None, "01"


def load_existing_rows():
    """讀最新版本Excel，回傳 list of dict，索引就是list的位置（給merge plan當target_index用）。
    舊版檔案(v05以前)沒有追蹤欄位(第9欄以後)，讀到時會自動補預設值(未確認/未測試)，
    不會因為欄位數對不上而出錯。"""
    latest, _ = find_latest_version()
    if latest is None:
        return []
    wb = load_workbook(latest)
    ws = wb.active
    rows = []
    for r in range(2, ws.max_row + 1):
        vals = [ws.cell(row=r, column=c).value for c in range(1, len(HEADERS) + 1)]
        if vals[0] is None:
            continue
        rows.append({
            "q": vals[0] or "", "a": vals[1] or "", "phase": vals[2] or "",
            "unit": vals[3] or "", "cbc": vals[4] or "", "root_note": vals[5] or "",
            "count": vals[6] or 1, "proj": vals[7] or "",
            "verify_status": vals[8] or "未確認", "verify_by": vals[9] or "",
            "verify_date": vals[10] or "",
            "bot_status": vals[11] or "未測試", "bot_date": vals[12] or "",
            "bot_answer": vals[13] or "", "owner": vals[14] or "",
        })
    return rows


def save_new_version(rows):
    """把rows(list of dict)寫成新版本檔案，回傳新檔案路徑。"""
    _, next_ver = find_latest_version()
    out_path = QA_DIR / f"{BASE_NAME}_v{next_ver}.xlsx"

    wb = Workbook()
    ws = wb.active
    ws.title = "Q&A知識庫"

    HEADER_FILL = PatternFill("solid", fgColor="17181A")
    HEADER_FONT = Font(bold=True, size=11, color="FFFFFF")
    CBC_Y_FILL = PatternFill("solid", fgColor="F1E3C9")
    CBC_N_FILL = PatternFill("solid", fgColor="DFEBDF")
    VERIFY_UNCONFIRMED_FILL = PatternFill("solid", fgColor="F1E3C9")   # 未確認：黃
    VERIFY_OK_FILL = PatternFill("solid", fgColor="DFEBDF")            # 已確認正確：綠
    VERIFY_FIX_FILL = PatternFill("solid", fgColor="F1D9D9")           # 已確認需修正：紅
    BOT_UNTESTED_FILL = PatternFill("solid", fgColor="E6E6E6")         # 未測試：灰
    BOT_OK_FILL = PatternFill("solid", fgColor="DFEBDF")               # 正確：綠
    BOT_PARTIAL_FILL = PatternFill("solid", fgColor="F1E3C9")          # 部分正確：黃
    BOT_WRONG_FILL = PatternFill("solid", fgColor="F1D9D9")            # 錯誤：紅
    THIN = Side(style="thin", color="D0D2CB")
    BORDER = Border(bottom=THIN)

    for c, (h, w) in enumerate(zip(HEADERS, COL_WIDTHS), start=1):
        cell = ws.cell(row=1, column=c, value=h)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(c)].width = w
    ws.row_dimensions[1].height = 22
    ws.freeze_panes = "A2"

    for r_idx, row in enumerate(rows, start=2):
        verify_status = row.get("verify_status") or "未確認"
        bot_status = row.get("bot_status") or "未測試"
        values = [
            row["q"], row["a"], row["phase"], row["unit"], row["cbc"],
            row["root_note"], row["count"], row["proj"],
            verify_status, row.get("verify_by", ""), row.get("verify_date", ""),
            bot_status, row.get("bot_date", ""), row.get("bot_answer", ""), row.get("owner", ""),
        ]
        for c_idx, val in enumerate(values, start=1):
            cell = ws.cell(row=r_idx, column=c_idx, value=val if val not in ("", None) else None)
            cell.border = BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            if c_idx == 5:
                cell.fill = CBC_Y_FILL if val == "是" else (CBC_N_FILL if val == "否" else PatternFill())
            elif c_idx == 9:
                cell.fill = {"未確認": VERIFY_UNCONFIRMED_FILL, "已確認正確": VERIFY_OK_FILL,
                             "已確認需修正": VERIFY_FIX_FILL}.get(val, PatternFill())
            elif c_idx == 12:
                cell.fill = {"未測試": BOT_UNTESTED_FILL, "正確": BOT_OK_FILL,
                             "部分正確": BOT_PARTIAL_FILL, "錯誤": BOT_WRONG_FILL}.get(val, PatternFill())
        ws.row_dimensions[r_idx].height = 32

    if len(rows) > 0:
        last_row = len(rows) + 1
        last_col = get_column_letter(len(HEADERS))
        tab = Table(displayName=f"QAKnowledgeBase{next_ver}", ref=f"A1:{last_col}{last_row}")
        tab.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True, showFirstColumn=False)
        ws.add_table(tab)

    wb.save(out_path)
    return out_path


def apply_merge_plan(existing_rows, plan_items):
    """把一份merge plan(list of dict，格式見.qa_merge_apply.py說明)套用到existing_rows，
    回傳新的rows列表。existing_rows不會被原地修改。

    plan_items每個元素：
      {"action":"merge","target_index":整數,"merged_a":"...","root_note":"選填",
       "proj":"來源專案標籤"}
      {"action":"new","q":"...","a":"...","phase":"...","unit":"...","cbc":"是/否",
       "root_note":"...","proj":"來源專案標籤"}
    """
    rows = [dict(r) for r in existing_rows]
    for item in plan_items:
        action = item.get("action")
        if action == "merge" and item.get("target_index") is not None:
            idx = int(item["target_index"])
            if 0 <= idx < len(rows):
                r = rows[idx]
                r["count"] = int(r.get("count", 1)) + 1
                proj = item.get("proj", "")
                existing_projs = [p.strip() for p in (r.get("proj") or "").split(",") if p.strip()]
                if proj and proj not in existing_projs:
                    r["proj"] = (r["proj"] + ", " + proj) if r.get("proj") else proj
                if item.get("merged_a"):
                    r["a"] = item["merged_a"]
                if item.get("root_note") and item["root_note"] not in (r.get("root_note") or ""):
                    r["root_note"] = (r["root_note"] + " ／ " + item["root_note"]) if r.get("root_note") else item["root_note"]
                continue
        # action == "new"，或merge目標索引無效時降級為新增，避免資料遺失
        # 新列的追蹤欄位一律從預設值開始(未確認/未測試)，merge進既有列時則刻意保留
        # 原本的確認/測試狀態不動——答案內容變了不代表自動失去驗證資格，要不要重新
        # 驗證由使用者自己判斷，這支不擅自重置。
        rows.append({
            "q": item.get("q", ""), "a": item.get("a", ""), "phase": item.get("phase", ""),
            "unit": item.get("unit", ""), "cbc": item.get("cbc", ""),
            "root_note": item.get("root_note", ""), "count": 1, "proj": item.get("proj", ""),
            "verify_status": "未確認", "verify_by": "", "verify_date": "",
            "bot_status": "未測試", "bot_date": "", "bot_answer": "", "owner": "",
        })
    return rows
