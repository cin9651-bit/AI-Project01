"""
mail_to_excel_mac.py — Outlook 信件彙整（Excel 版・Mac 版・案件累積模式）

跟第一版（單次匯出某段日期）不同，這版是「持續累積的主檔案」：
  - 每封信用 Outlook 原生的 conversation id 分「案件」——同一串回覆/轉寄，不管在收件匣
    還是寄件備份，conversation id 都一樣，比自己拿主旨文字比對準確（實測過：同一句
    自動信主旨可能其實是好幾個不相關的 conversation id，主旨比對會誤判成同一案）。
  - 同一案件裡，新信件只記「跟上一封比起來新增的部分」（用 difflib 比對），
    不會把回覆信裡貼的整段舊內容再存一次。
  - 用 <輸出資料夾>/_案件狀態.json 記住「這封信處理過了沒」跟「這個案件目前累積到哪」，
    所以可以每次抓一小段日期、重複執行也不會重複記錄——最後永遠只有一份持續更新的
    主 Excel 檔案，不是每次產生新檔案。

【這一版刻意先不處理的部分】表格：信件裡的表格目前先整段轉成純文字（結構會被拉平），
還沒有像上一版那樣重建成保留原始樣式的獨立分頁——這是刻意的階段性簡化，等案件/差異
比對這套架構先確認堪用，再回頭把表格樣式重建接回來。

用法：
  雙擊「Outlook信件彙整.app」→ 對話框輸入起始/結束日期（YYYY-MM-DD，這段期間內
  沒處理過的信才會被記錄，重複範圍不會重複記）→ 背景執行，完成後跳系統通知，
  結果都在 Outlook信件彙整/Outlook信件彙整_主檔.xlsx
"""

import sys
import os
import re
import json
import shutil
import difflib
import subprocess
import tempfile
import logging
from datetime import datetime, timedelta

from bs4 import BeautifulSoup
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

# ---------------------------------------------------------------------------
# 路徑與 log 設定
# ---------------------------------------------------------------------------

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(BASE_DIR, "mail_to_excel_mac_log.txt")
OUTPUT_ROOT = BASE_DIR
STATE_PATH = os.path.join(OUTPUT_ROOT, "_案件狀態.json")
MASTER_XLSX_PATH = os.path.join(OUTPUT_ROOT, "Outlook信件彙整_主檔.xlsx")

logging.basicConfig(
    filename=LOG_PATH,
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    encoding="utf-8",
)


def notify(title: str, message: str) -> None:
    safe_title = title.replace('"', '\\"')
    safe_message = message.replace('"', '\\"')
    try:
        subprocess.run(
            ["osascript", "-e", f'display notification "{safe_message}" with title "{safe_title}" sound name "Ping"'],
            check=False,
        )
    except Exception as e:
        logging.warning("通知失敗：%s", e)


def run_applescript(script_text: str) -> str:
    with tempfile.NamedTemporaryFile(mode="w", suffix=".applescript", delete=False, encoding="utf-8") as f:
        f.write(script_text)
        path = f.name
    try:
        result = subprocess.run(["osascript", path], capture_output=True, text=True, encoding="utf-8")
        if result.returncode != 0:
            raise RuntimeError(f"AppleScript 執行失敗：{result.stderr.strip()}")
        return result.stdout.strip()
    finally:
        os.unlink(path)


# ---------------------------------------------------------------------------
# 找目標資料夾
# ---------------------------------------------------------------------------

def get_target_folders():
    targets = [
        ("inbox", "收件匣", "time received"),
        ("sent items", "寄件備份", "time sent"),
    ]
    script = """
tell application "Microsoft Outlook"
	set fs to every mail folder
	set out to ""
	repeat with f in fs
		try
			set nm to name of f
			if nm is not missing value then
				if nm contains "封存" or nm contains "archive" or nm contains "Archive" then
					set fid to id of f
					set out to out & fid & "|||" & nm & linefeed
				end if
			end if
		end try
	end repeat
	return out
end tell
"""
    out = run_applescript(script)
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        fid, nm = line.split("|||", 1)
        targets.append((f"mail folder id {fid}", nm, "time received"))
    return targets


# ---------------------------------------------------------------------------
# Phase 1：bulk 抓日期，算出符合區間的信件編號
# ---------------------------------------------------------------------------

def get_matching_indices(folder_ref: str, date_field: str, start_dt: datetime, end_dt: datetime):
    count_script = f"""
tell application "Microsoft Outlook"
	return count of messages of {folder_ref}
end tell
"""
    total = int(run_applescript(count_script) or "0")
    if total == 0:
        return [], 0

    dates_script = f"""
tell application "Microsoft Outlook"
	set allTimes to {date_field} of every message of {folder_ref}
end tell
set out to {{}}
repeat with d in allTimes
	set end of out to ((year of d as string) & "-" & (month of d as integer as string) & "-" & (day of d as string) & " " & (hours of d as string) & ":" & (minutes of d as string) & ":" & (seconds of d as string))
end repeat
set AppleScript's text item delimiters to "|"
set joined to out as string
set AppleScript's text item delimiters to ""
return joined
"""
    raw = run_applescript(dates_script)
    parts = raw.split("|")

    matched = []
    for idx, part in enumerate(parts, start=1):
        part = part.strip()
        if not part:
            continue
        try:
            dt = datetime.strptime(part, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
        if start_dt <= dt <= end_dt:
            matched.append((idx, dt))
    return matched, total


# ---------------------------------------------------------------------------
# Phase 2：對符合區間的信件，逐封把細節寫成暫存檔
# ---------------------------------------------------------------------------

def fetch_messages(folder_ref: str, indices: list, tmp_dir: str, tag: str):
    """
    每封信寫兩個檔案：
      <tag>_<i>.meta.txt  — 8 行：主旨／寄件者名稱／寄件者地址／收件者(To)／CC／
                            附件檔名／訊息ID／conversation ID
      <tag>_<i>.body.html — 完整 HTML 內文
    每一封信都包在自己的 try 裡：某一封信裡有奇怪的收件者(常見是會議室/設備資源信箱，
    屬性型別跟一般聯絡人不同)導致「address of ea」這類指令出錯時，只跳過那一小段
    或那一封信，不能讓一封信的怪資料拖垮同一批次裡其他兩百封正常的信。
    """
    if not indices:
        return

    idx_list = ", ".join(str(i) for i in indices)
    script = f"""
set tmpFolder to POSIX file "{tmp_dir}"
set idxList to {{{idx_list}}}
tell application "Microsoft Outlook"
	repeat with i in idxList
		try
			set m to message i of {folder_ref}
			set subj to subject of m
			set sndr to sender of m
			set sndrName to name of sndr
			try
				set sndrAddr to address of sndr
			on error
				set sndrAddr to ""
			end try

			set toOut to ""
			repeat with r in (to recipients of m)
				try
					set ea to email address of r
					set toOut to toOut & (name of ea) & " <" & (address of ea) & ">; "
				on error
					try
						set toOut to toOut & (name of r) & "; "
					on error
						set toOut to toOut & "(無法解析); "
					end try
				end try
			end repeat

			set ccOut to ""
			repeat with r in (cc recipients of m)
				try
					set ea to email address of r
					set ccOut to ccOut & (name of ea) & " <" & (address of ea) & ">; "
				on error
					try
						set ccOut to ccOut & (name of r) & "; "
					on error
						set ccOut to ccOut & "(無法解析); "
					end try
				end try
			end repeat

			set attOut to ""
			repeat with a in (attachments of m)
				try
					set attOut to attOut & (name of a) & "; "
				on error
					set attOut to attOut & "(無法解析); "
				end try
			end repeat

			set msgId to (id of m) as string
			set convId to (conversation id of m) as string
			set bodyHtml to content of m

			set metaPath to (POSIX path of tmpFolder) & "/{tag}_" & i & ".meta.txt"
			set bodyPath to (POSIX path of tmpFolder) & "/{tag}_" & i & ".body.html"

			set metaFile to open for access (POSIX file metaPath) with write permission
			set eof of metaFile to 0
			write (subj & linefeed & sndrName & linefeed & sndrAddr & linefeed & toOut & linefeed & ccOut & linefeed & attOut & linefeed & msgId & linefeed & convId) to metaFile as «class utf8»
			close access metaFile

			set bodyFile to open for access (POSIX file bodyPath) with write permission
			set eof of bodyFile to 0
			write bodyHtml to bodyFile as «class utf8»
			close access bodyFile
		on error errMsg
			try
				set metaPath to (POSIX path of tmpFolder) & "/{tag}_" & i & ".meta.txt"
				set metaFile to open for access (POSIX file metaPath) with write permission
				set eof of metaFile to 0
				write ("(讀取失敗：" & errMsg & ")" & linefeed & linefeed & linefeed & linefeed & linefeed & linefeed & linefeed) to metaFile as «class utf8»
				close access metaFile
			end try
		end try
	end repeat
end tell
return "done"
"""
    run_applescript(script)


# ---------------------------------------------------------------------------
# HTML → 純文字（這版表格先攤平，不重建樣式，見檔頭說明）
# ---------------------------------------------------------------------------

def html_to_text(html_body: str) -> str:
    if not html_body:
        return ""
    soup = BeautifulSoup(html_body, "html.parser")
    return soup.get_text(separator="\n", strip=True)


EXCEL_CELL_SAFE_LIMIT = 30000


def safe_truncate(text: str) -> str:
    if len(text) > EXCEL_CELL_SAFE_LIMIT:
        return text[:EXCEL_CELL_SAFE_LIMIT] + "\n…（內容過長，已截斷）"
    return text


# ---------------------------------------------------------------------------
# 主旨正規化（拿掉 RE:/FW:/回覆:/轉寄: 前綴，當案件標籤用）
# ---------------------------------------------------------------------------

SUBJECT_PREFIX_RE = re.compile(r"^\s*(re|fw|fwd|回覆|轉寄|答覆)\s*[:：]\s*", re.IGNORECASE)


def normalize_subject(subject: str) -> str:
    s = (subject or "").strip()
    while True:
        new_s = SUBJECT_PREFIX_RE.sub("", s).strip()
        if new_s == s:
            break
        s = new_s
    return s or "(無主旨)"


# ---------------------------------------------------------------------------
# 差異比對：只留這封信比「同一案件、上一次記錄」多出來的部分
# ---------------------------------------------------------------------------

MIN_MATCH_SIZE = 40  # 重疊區塊要多長才算「真的是引用舊信」，避免抓到幾個字的巧合


def extract_incremental(new_text: str, old_text: str) -> str:
    """
    回覆信通常是「新內容在最上面，底下整段貼著舊信」。用 SequenceMatcher 在 new_text
    裡找「明顯跟 old_text 重疊」的最早位置，取重疊點之前的部分當作這次新增的內容。
    找不到明顯重疊（比對失敗、內容被大幅改寫）時，保守地整段都當新內容保留，
    不擅自省略——這是刻意的安全邊界：寧可多記，不要漏記。
    """
    if not old_text:
        return new_text
    if not new_text:
        return ""
    sm = difflib.SequenceMatcher(None, new_text, old_text, autojunk=False)
    for block in sm.get_matching_blocks():
        if block.size >= MIN_MATCH_SIZE:
            incremental = new_text[: block.a].rstrip()
            return incremental if incremental else "（沒有偵測到新增文字，可能只是轉寄/純引用）"
    return new_text


# ---------------------------------------------------------------------------
# 持久化狀態（哪些信處理過了、每個案件目前累積到哪）
# ---------------------------------------------------------------------------

def load_state() -> dict:
    if os.path.exists(STATE_PATH):
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            logging.error("讀取狀態檔失敗，視為全新狀態：%s", e)
    return {"processed_message_ids": [], "cases": {}}


def save_state(state: dict) -> None:
    os.makedirs(OUTPUT_ROOT, exist_ok=True)
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------------------
# 從狀態重建主 Excel（案件摘要列 + 可摺疊的更新列）
# ---------------------------------------------------------------------------

HEADER_FILL = PatternFill(start_color="E3EDF2", end_color="E3EDF2", fill_type="solid")
HEADER_FONT = Font(bold=True)
CASE_FILL = PatternFill(start_color="DCE6F1", end_color="DCE6F1", fill_type="solid")
CASE_FONT = Font(bold=True)

MASTER_HEADER = ["案件 / 更新日期", "資料夾", "寄件者", "收件者(To)", "CC", "內容（僅本次新增）", "附件"]
COL_WIDTHS = [46, 12, 24, 26, 22, 70, 26]


def build_master_workbook(state: dict) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = "案件記錄"
    ws.append(MASTER_HEADER)
    for cell in ws[1]:
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
    ws.freeze_panes = "A2"
    ws.sheet_properties.outlinePr.summaryBelow = False

    cases = state.get("cases", {})
    ordered_case_ids = sorted(cases.keys(), key=lambda cid: cases[cid]["last_updated"], reverse=True)

    row = 2
    for cid in ordered_case_ids:
        case = cases[cid]
        updates = sorted(case["updates"], key=lambda u: u["date"])
        summary = (
            f"{case['label']}　(conversation {cid})　"
            f"共 {len(updates)} 次更新　{case['first_seen']} ～ {case['last_updated']}"
        )
        ws.cell(row=row, column=1, value=summary)
        for c in range(1, len(MASTER_HEADER) + 1):
            cell = ws.cell(row=row, column=c)
            cell.font = CASE_FONT
            cell.fill = CASE_FILL
        row += 1

        for upd in updates:
            ws.cell(row=row, column=1, value=upd["date"])
            ws.cell(row=row, column=2, value=upd["folder"])
            ws.cell(row=row, column=3, value=upd["sender"])
            ws.cell(row=row, column=4, value=upd["to"])
            ws.cell(row=row, column=5, value=upd["cc"])
            ws.cell(row=row, column=6, value=upd["new_content"])
            ws.cell(row=row, column=7, value=upd["attachments"])
            ws.row_dimensions[row].outlineLevel = 1
            for c in range(1, len(MASTER_HEADER) + 1):
                ws.cell(row=row, column=c).alignment = Alignment(wrap_text=True, vertical="top")
            row += 1

    for col_idx, width in enumerate(COL_WIDTHS, start=1):
        ws.column_dimensions[get_column_letter(col_idx)].width = width

    return wb


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main():
    if len(sys.argv) >= 3:
        start_str, end_str = sys.argv[1].strip(), sys.argv[2].strip()
    else:
        print("Outlook 信件彙整（Excel 版・Mac 版・案件累積模式）")
        start_str = input("起始日期 (YYYY-MM-DD): ").strip()
        end_str = input("結束日期 (YYYY-MM-DD): ").strip()

    try:
        start_dt = datetime.strptime(start_str, "%Y-%m-%d")
        end_dt = datetime.strptime(end_str, "%Y-%m-%d") + timedelta(hours=23, minutes=59, seconds=59)
    except ValueError:
        print("日期格式錯誤，請用 YYYY-MM-DD")
        sys.exit(1)

    logging.info("開始執行，區間 %s ~ %s", start_str, end_str)

    state = load_state()
    processed_ids = set(state["processed_message_ids"])

    tmp_dir = tempfile.mkdtemp(prefix="mail_to_excel_mac_")
    new_messages = 0
    new_cases = 0
    updated_cases = 0
    skipped_already_processed = 0
    failed = 0

    all_pending = []  # (dt, folder_name, meta_lines, msg_key) — 先蒐集齊全部資料夾，最後統一照時間排序

    try:
        folders = get_target_folders()
        logging.info("找到 %d 個目標資料夾：%s", len(folders), [f[1] for f in folders])

        for folder_ref, folder_name, date_field in folders:
            try:
                matched, total = get_matching_indices(folder_ref, date_field, start_dt, end_dt)
                logging.info("資料夾「%s」共 %d 封，符合區間 %d 封", folder_name, total, len(matched))
                if not matched:
                    continue

                tag = re.sub(r"[^A-Za-z0-9]", "_", folder_name)
                indices = [i for i, _ in matched]
                fetch_messages(folder_ref, indices, tmp_dir, tag)

                for i, dt in matched:
                    meta_path = os.path.join(tmp_dir, f"{tag}_{i}.meta.txt")
                    body_path = os.path.join(tmp_dir, f"{tag}_{i}.body.html")
                    try:
                        with open(meta_path, "r", encoding="utf-8") as f:
                            meta_lines = f.read().split("\n")
                        msg_id_raw = meta_lines[6] if len(meta_lines) > 6 else ""
                        msg_key = f"{folder_name}:{msg_id_raw}" if msg_id_raw else None
                        if msg_key and msg_key in processed_ids:
                            skipped_already_processed += 1
                            continue
                        if not os.path.exists(body_path):
                            failed += 1
                            logging.error("信件讀取失敗、沒有內文檔（%s / index=%s）", folder_name, i)
                            continue
                        with open(body_path, "r", encoding="utf-8") as f:
                            html_body = f.read()
                        all_pending.append((dt, folder_name, meta_lines, msg_key, html_body))
                    except Exception as e:
                        failed += 1
                        logging.error("讀取meta失敗（%s / index=%s）：%s", folder_name, i, e)

            except Exception as e:
                logging.error("掃描資料夾失敗（%s）：%s", folder_name, e)

    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    # 全部資料夾蒐集完才排序——同一案件可能橫跨收件匣/寄件備份，一定要照時間先後
    # 統一排序才能正確累積差異比對，不能按資料夾分開處理。
    all_pending.sort(key=lambda x: x[0])

    for dt, folder_name, meta_lines, msg_key, html_body in all_pending:
        try:
            subject = meta_lines[0] if len(meta_lines) > 0 else "(無主旨)"
            sender_name = meta_lines[1] if len(meta_lines) > 1 else ""
            sender_addr = meta_lines[2] if len(meta_lines) > 2 else ""
            to_field = meta_lines[3].rstrip("; ") if len(meta_lines) > 3 else ""
            cc_field = meta_lines[4].rstrip("; ") if len(meta_lines) > 4 else ""
            att_field = meta_lines[5].rstrip("; ") if len(meta_lines) > 5 else ""
            conv_id = meta_lines[7] if len(meta_lines) > 7 else ""
            sender = f"{sender_name} <{sender_addr}>" if sender_addr else sender_name

            if not conv_id:
                raise ValueError("沒有 conversation id，可能是讀取失敗的信")

            dt_str = dt.strftime("%Y-%m-%d %H:%M")
            full_text = html_to_text(html_body)

            case = state["cases"].get(conv_id)
            if case is None:
                case = {
                    "label": normalize_subject(subject),
                    "first_seen": dt_str,
                    "last_updated": dt_str,
                    "last_full_text": full_text,
                    "updates": [],
                }
                state["cases"][conv_id] = case
                new_content = safe_truncate(full_text)
                new_cases += 1
            else:
                new_content = safe_truncate(extract_incremental(full_text, case["last_full_text"]))
                case["last_full_text"] = full_text
                case["last_updated"] = dt_str
                if dt_str < case["first_seen"]:
                    case["first_seen"] = dt_str
                updated_cases += 1

            case["updates"].append(
                {
                    "date": dt_str,
                    "folder": folder_name,
                    "sender": sender,
                    "to": to_field,
                    "cc": cc_field,
                    "new_content": new_content,
                    "attachments": att_field,
                }
            )

            if msg_key:
                processed_ids.add(msg_key)
            new_messages += 1
        except Exception as e:
            failed += 1
            logging.error("處理信件失敗（%s / %s）：%s", folder_name, meta_lines[0] if meta_lines else "?", e)

    state["processed_message_ids"] = sorted(processed_ids)
    save_state(state)

    wb = build_master_workbook(state)
    os.makedirs(OUTPUT_ROOT, exist_ok=True)
    wb.save(MASTER_XLSX_PATH)

    total_cases = len(state["cases"])
    logging.info(
        "完成：新處理 %d 封（新案件 %d／既有案件更新 %d），跳過已處理 %d 封，失敗 %d 筆，累計案件數 %d",
        new_messages, new_cases, updated_cases, skipped_already_processed, failed, total_cases,
    )

    notify(
        "Outlook 信件彙整完成",
        f"{start_str}~{end_str}：新處理 {new_messages} 封（{new_cases} 個新案件、"
        f"{updated_cases} 次既有案件更新），跳過 {skipped_already_processed} 封已記錄過的信，"
        f"失敗 {failed} 筆。主檔案累計 {total_cases} 個案件。",
    )

    print(f"完成，主檔案：{MASTER_XLSX_PATH}")


if __name__ == "__main__":
    main()
