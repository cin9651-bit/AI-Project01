"""
mail_to_excel_mac.py — Outlook 信件彙整（Excel 版・Mac 版）

跟 Windows 版（mail_to_excel.py，用 win32com）做同一件事，但 Mac 上沒有 win32com，
改用 AppleScript（透過 osascript）操作「Microsoft Outlook.app」讀信。

給一段起訖日期，掃描 Outlook 收件匣／寄件備份／封存資料夾裡這段期間的所有信件，
把信裡的結構化表格依表頭格式分頁彙整進一份 Excel；沒有表格的信另外記一筆，不漏掉任何一封。

設計重點（避免 AppleScript 操作 Outlook 大信箱時卡死）：
  1. 先「整個資料夾一次性」bulk 抓全部信件的收/寄件時間（只抓時間，很快，實測 4665 封約 6 秒），
     在 Python 端算出符合日期區間的信件編號。
  2. 只針對符合區間的信件編號，才逐封抓 subject/sender/content——這批通常量不大，
     逐封抓的成本才划算（實測單封 content 約 45ms）。
  3. AppleScript 沒辦法安全地把大量 HTML 內文直接印到 stdout（易受特殊字元/長度影響），
     所以改成讓 AppleScript 把每封信的內容寫成暫存檔案，Python 再讀檔——不用煩惱字元逃逸問題。

用法：
  雙擊「Outlook信件彙整.app」→ 對話框輸入起始/結束日期（YYYY-MM-DD）→
  背景執行，完成後跳系統通知，結果存在
  ~/Downloads/AI Project01/輸出/Outlook信件彙整/<起始日期>_<結束日期>.xlsx
"""

import sys
import os
import re
import shutil
import subprocess
import tempfile
import logging
from datetime import datetime, timedelta

from bs4 import BeautifulSoup
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

# ---------------------------------------------------------------------------
# 路徑與 log 設定
# ---------------------------------------------------------------------------

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(BASE_DIR, "mail_to_excel_mac_log.txt")
OUTPUT_ROOT = BASE_DIR

logging.basicConfig(
    filename=LOG_PATH,
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    encoding="utf-8",
)


def notify(title: str, message: str) -> None:
    """Mac 原生通知（跟同資料夾其他 .command 工具一致的做法）。"""
    safe_title = title.replace('"', '\\"')
    safe_message = message.replace('"', '\\"')
    try:
        subprocess.run(
            [
                "osascript",
                "-e",
                f'display notification "{safe_message}" with title "{safe_title}" sound name "Ping"',
            ],
            check=False,
        )
    except Exception as e:
        logging.warning("通知失敗：%s", e)


def run_applescript(script_text: str) -> str:
    """把 AppleScript 寫成暫存檔再執行，避免命令列引號/中文轉義問題。"""
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".applescript", delete=False, encoding="utf-8"
    ) as f:
        f.write(script_text)
        path = f.name
    try:
        result = subprocess.run(
            ["osascript", path], capture_output=True, text=True, encoding="utf-8"
        )
        if result.returncode != 0:
            raise RuntimeError(f"AppleScript 執行失敗：{result.stderr.strip()}")
        return result.stdout.strip()
    finally:
        os.unlink(path)


# ---------------------------------------------------------------------------
# 找目標資料夾（Inbox／Sent Items／名稱含「封存」或 archive 的資料夾）
# ---------------------------------------------------------------------------

def get_target_folders():
    """回傳 [(applescript參照字串, 顯示名稱, 日期欄位), ...]"""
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
# Phase 2：對符合區間的信件，逐封把 subject/sender/content 寫成暫存檔
# ---------------------------------------------------------------------------

def fetch_messages(folder_ref: str, indices: list, tmp_dir: str, tag: str):
    if not indices:
        return

    idx_list = ", ".join(str(i) for i in indices)
    script = f"""
set tmpFolder to POSIX file "{tmp_dir}"
set idxList to {{{idx_list}}}
tell application "Microsoft Outlook"
	repeat with i in idxList
		set m to message i of {folder_ref}
		set subj to subject of m
		set sndr to sender of m
		set sndrName to name of sndr
		set sndrAddr to address of sndr
		set bodyHtml to content of m

		set metaPath to (POSIX path of tmpFolder) & "/{tag}_" & i & ".meta.txt"
		set bodyPath to (POSIX path of tmpFolder) & "/{tag}_" & i & ".body.html"

		set metaFile to open for access (POSIX file metaPath) with write permission
		set eof of metaFile to 0
		write (subj & linefeed & sndrName & linefeed & sndrAddr) to metaFile as «class utf8»
		close access metaFile

		set bodyFile to open for access (POSIX file bodyPath) with write permission
		set eof of bodyFile to 0
		write bodyHtml to bodyFile as «class utf8»
		close access bodyFile
	end repeat
end tell
return "done"
"""
    run_applescript(script)


# ---------------------------------------------------------------------------
# 表格辨識與拆解（跟 Windows 版共用同一套邏輯，直接照搬）
# ---------------------------------------------------------------------------

def find_data_tables(html_body: str):
    if not html_body:
        return []

    soup = BeautifulSoup(html_body, "html.parser")
    results = []

    for table in soup.find_all("table"):
        if table.find("table") is not None:
            continue

        rows = table.find_all("tr")
        if len(rows) < 2:
            continue

        def cell_texts(tr):
            return [c.get_text(strip=True) for c in tr.find_all(["td", "th"])]

        header = cell_texts(rows[0])
        if len(header) < 2:
            continue

        data_rows = []
        for tr in rows[1:]:
            cells = cell_texts(tr)
            if not cells:
                continue
            if len(cells) < len(header):
                cells = cells + [""] * (len(header) - len(cells))
            elif len(cells) > len(header):
                cells = cells[: len(header)]
            data_rows.append(cells)

        if data_rows:
            results.append((tuple(header), data_rows))

    return results


def html_to_preview_text(html_body: str, length: int = 100) -> str:
    if not html_body:
        return ""
    soup = BeautifulSoup(html_body, "html.parser")
    text = soup.get_text(separator=" ", strip=True)
    return text[:length]


# ---------------------------------------------------------------------------
# Excel 輸出（跟 Windows 版共用同一套邏輯）
# ---------------------------------------------------------------------------

EXTRA_COLS = ["來源資料夾", "信件日期", "來源主旨"]
HEADER_FILL = PatternFill(start_color="E3EDF2", end_color="E3EDF2", fill_type="solid")
HEADER_FONT = Font(bold=True)


def sanitize_sheet_name(name: str) -> str:
    name = re.sub(r'[\\/*?:\[\]]', "_", name)
    return name[:31]


def build_workbook(table_groups: dict, fallback_rows: list, meta: dict):
    wb = Workbook()
    wb.remove(wb.active)

    index_ws = wb.create_sheet("索引")
    index_ws.append(["分頁名稱", "欄位（依原始表頭順序）", "資料列數"])
    for cell in index_ws[1]:
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL

    ordered_groups = sorted(table_groups.items(), key=lambda kv: kv[1]["order"])
    for idx, (signature, info) in enumerate(ordered_groups, start=1):
        sheet_name = sanitize_sheet_name(f"表格格式{idx}")
        index_ws.append([sheet_name, "、".join(signature), len(info["rows"])])

        ws = wb.create_sheet(sheet_name)
        header = list(signature) + EXTRA_COLS
        ws.append(header)
        for cell in ws[1]:
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
        for row in info["rows"]:
            ws.append(row)
        for col_idx in range(1, len(header) + 1):
            ws.column_dimensions[get_column_letter(col_idx)].width = 18

    fb_ws = wb.create_sheet("無結構化資料")
    fb_ws.append(["來源資料夾", "信件日期", "寄件者", "主旨", "內文預覽（前100字）"])
    for cell in fb_ws[1]:
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
    for row in fallback_rows:
        fb_ws.append(row)
    for col_idx, width in enumerate([12, 18, 22, 40, 60], start=1):
        fb_ws.column_dimensions[get_column_letter(col_idx)].width = width

    summary_ws = wb.create_sheet("摘要", 0)
    summary_ws.append(["項目", "數值"])
    for cell in summary_ws[1]:
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
    for k, v in meta.items():
        summary_ws.append([k, v])
    summary_ws.column_dimensions["A"].width = 22
    summary_ws.column_dimensions["B"].width = 40

    return wb


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main():
    if len(sys.argv) >= 3:
        start_str, end_str = sys.argv[1].strip(), sys.argv[2].strip()
    else:
        print("Outlook 信件彙整（Excel 版・Mac 版）")
        start_str = input("起始日期 (YYYY-MM-DD): ").strip()
        end_str = input("結束日期 (YYYY-MM-DD): ").strip()

    try:
        start_dt = datetime.strptime(start_str, "%Y-%m-%d")
        end_dt = datetime.strptime(end_str, "%Y-%m-%d") + timedelta(
            hours=23, minutes=59, seconds=59
        )
    except ValueError:
        print("日期格式錯誤，請用 YYYY-MM-DD")
        sys.exit(1)

    logging.info("開始執行，區間 %s ~ %s", start_str, end_str)

    tmp_dir = tempfile.mkdtemp(prefix="mail_to_excel_mac_")

    table_groups = {}
    fallback_rows = []
    total_mails = 0
    total_table_rows = 0
    failed = 0

    try:
        folders = get_target_folders()
        logging.info("找到 %d 個目標資料夾：%s", len(folders), [f[1] for f in folders])

        for folder_ref, folder_name, date_field in folders:
            try:
                matched, total = get_matching_indices(folder_ref, date_field, start_dt, end_dt)
                logging.info(
                    "資料夾「%s」共 %d 封，符合區間 %d 封", folder_name, total, len(matched)
                )
                if not matched:
                    continue

                tag = re.sub(r"[^A-Za-z0-9]", "_", folder_name)
                indices = [i for i, _ in matched]
                fetch_messages(folder_ref, indices, tmp_dir, tag)

                for i, dt in matched:
                    total_mails += 1
                    meta_path = os.path.join(tmp_dir, f"{tag}_{i}.meta.txt")
                    body_path = os.path.join(tmp_dir, f"{tag}_{i}.body.html")
                    try:
                        with open(meta_path, "r", encoding="utf-8") as f:
                            meta_lines = f.read().split("\n")
                        subject = meta_lines[0] if len(meta_lines) > 0 else "(無主旨)"
                        sender_name = meta_lines[1] if len(meta_lines) > 1 else ""
                        sender_addr = meta_lines[2] if len(meta_lines) > 2 else ""
                        sender = f"{sender_name} ({sender_addr})" if sender_addr else sender_name

                        with open(body_path, "r", encoding="utf-8") as f:
                            html_body = f.read()

                        tables = find_data_tables(html_body)
                        dt_str = dt.strftime("%Y-%m-%d %H:%M")

                        if not tables:
                            preview = html_to_preview_text(html_body)
                            fallback_rows.append([folder_name, dt_str, sender, subject, preview])
                            continue

                        for header, rows in tables:
                            if header not in table_groups:
                                table_groups[header] = {"rows": [], "order": len(table_groups)}
                            for row in rows:
                                table_groups[header]["rows"].append(
                                    row + [folder_name, dt_str, subject]
                                )
                                total_table_rows += 1
                    except Exception as e:
                        failed += 1
                        logging.error("處理信件失敗（%s / index=%s）：%s", folder_name, i, e)

            except Exception as e:
                logging.error("掃描資料夾失敗（%s）：%s", folder_name, e)

    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    os.makedirs(OUTPUT_ROOT, exist_ok=True)
    out_name = f"{start_str}_{end_str}.xlsx"
    out_path = os.path.join(OUTPUT_ROOT, out_name)

    meta = {
        "日期區間": f"{start_str} ~ {end_str}",
        "掃描信件總數": total_mails,
        "有抓到表格的信": total_mails - len(fallback_rows),
        "無結構化資料的信": len(fallback_rows),
        "表格資料總列數": total_table_rows,
        "表格格式種類數": len(table_groups),
        "失敗筆數": failed,
        "產生時間": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }

    wb = build_workbook(table_groups, fallback_rows, meta)
    wb.save(out_path)

    logging.info("完成，輸出 %s，%s", out_path, meta)

    if total_mails == 0:
        notify(
            "Outlook 信件彙整：這段期間沒有信",
            f"{start_str}~{end_str} 掃描不到任何信件，Excel 仍會產生（空白摘要），"
            f"可能是 Outlook 本機快取沒同步到這段期間，建議先在 Outlook 手動收信再重試。",
        )
    else:
        notify(
            "Outlook 信件彙整完成",
            f"{start_str}~{end_str}：{total_mails} 封信，"
            f"{len(table_groups)} 種表格格式、{total_table_rows} 列資料，"
            f"{len(fallback_rows)} 封無表格，失敗 {failed} 筆。",
        )

    print(f"完成，輸出：{out_path}")


if __name__ == "__main__":
    main()
