"""
mail_to_excel.py — Outlook 信件彙整（Excel 版）

給一段起訖日期，掃描 Outlook 收件匣／寄件備份／封存資料夾裡這段期間的所有信件，
把信件內文裡的「結構化表格」依表頭格式分頁彙整進一份 Excel；沒有表格的信件另外
記一筆到「無結構化資料」分頁，確保沒有信被漏掉。

跟同資料夾的 outlook_wo_digest.py（工單彙整）差在：
  - 不限主旨關鍵字，掃該日期區間內的「所有」信
  - 因此表格辨識邏輯拿掉「表頭要有 WO 欄位」這個限制，改成通用判斷
  - 執行方式比照 mail_to_markdown.py：每次針對一段日期區間重新匯出一份新檔案，
    不是持續累加的追蹤表，所以不需要逐格比對／變色標記那套邏輯

跟同資料夾的 mail_to_markdown.py 共用：
  - 資料夾掃描與日期篩選邏輯（Inbox/封存用 ReceivedTime，寄件備份用 SentOn，
    新到舊排序、遇到區間外的信就提早停止）
  - pythonw 背景執行、log 檔、Windows 通知的標準做法

用法：
  雙擊 run_mail_to_excel.bat → 輸入起始日期／結束日期（YYYY-MM-DD）→
  背景跑完後跳 Windows 通知，結果存在
  輸出\\Outlook信件彙整\\<起始日期>_<結束日期>.xlsx
"""

import sys
import os
import re
import logging
from datetime import datetime, timedelta

import win32com.client
from bs4 import BeautifulSoup
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, PatternFill
from openpyxl.utils import get_column_letter

# ---------------------------------------------------------------------------
# 路徑與 log 設定（跟同資料夾其他工具一致的慣例）
# ---------------------------------------------------------------------------

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(BASE_DIR, "mail_to_excel_log.txt")
OUTPUT_ROOT = os.path.join(BASE_DIR, "..", "..", "輸出", "Outlook信件彙整")

logging.basicConfig(
    filename=LOG_PATH,
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    encoding="utf-8",
)


def notify(title: str, message: str) -> None:
    """跳 Windows 通知；跟同資料夾工具共用的做法，沒有 win10toast 就退回 log-only。"""
    try:
        from win10toast import ToastNotifier

        ToastNotifier().show_toast(title, message, duration=8, threaded=True)
    except Exception as e:
        logging.warning("Windows 通知失敗（%s），改用純 log 記錄：%s - %s", e, title, message)


# ---------------------------------------------------------------------------
# Outlook 掃描（沿用 mail_to_markdown.py 已驗證的寫法）
# ---------------------------------------------------------------------------

def get_target_folders(namespace):
    """回傳 (資料夾物件, 顯示名稱, 日期欄位名稱) 的清單。"""
    targets = []

    inbox = namespace.GetDefaultFolder(6)  # olFolderInbox
    targets.append((inbox, "收件匣", "ReceivedTime"))

    sent = namespace.GetDefaultFolder(5)  # olFolderSentMail
    targets.append((sent, "寄件備份", "SentOn"))

    def walk(folder):
        for sub in folder.Folders:
            name = sub.Name
            if "封存" in name or "archive" in name.lower():
                targets.append((sub, name, "ReceivedTime"))
            walk(sub)

    for store_root in [namespace.GetDefaultFolder(6).Parent]:
        try:
            walk(store_root)
        except Exception as e:
            logging.warning("掃描資料夾樹時發生問題：%s", e)

    return targets


def iter_mails_in_range(folder, date_field, start_dt, end_dt):
    """依日期新到舊排序，逐筆往下看，早於 start_dt 就提早停止。"""
    items = folder.Items
    items.Sort(f"[{date_field}]", True)  # True = Descending

    for item in items:
        try:
            dt = getattr(item, date_field, None)
            if dt is None:
                continue
            dt = datetime(dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second)
        except Exception:
            continue

        if dt < start_dt:
            break  # 已經比起始日期早，這個資料夾後面的信都更早，直接停止
        if dt > end_dt:
            continue

        yield item, dt


# ---------------------------------------------------------------------------
# 表格辨識與拆解（比 outlook_wo_digest.py 更通用，拿掉 WO 欄位限制）
# ---------------------------------------------------------------------------

def find_data_tables(html_body: str):
    """
    從信件 HTML 內文找出「像資料表格」的 <table>：
      - 不包含巢狀子表格（排除純排版外框表格）
      - 至少 2 列（表頭 + 至少 1 列資料）
      - 至少 2 欄
    回傳 [(header_cells, [row_cells, ...]), ...]
    """
    if not html_body:
        return []

    soup = BeautifulSoup(html_body, "html.parser")
    results = []

    for table in soup.find_all("table"):
        if table.find("table") is not None:
            continue  # 有巢狀表格，視為排版外框，跳過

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
            # 欄數對不齊表頭的列，補空字串或截斷，避免寫入時錯位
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
# Excel 輸出
# ---------------------------------------------------------------------------

EXTRA_COLS = ["來源資料夾", "信件日期", "來源主旨"]
HEADER_FILL = PatternFill(start_color="E3EDF2", end_color="E3EDF2", fill_type="solid")
HEADER_FONT = Font(bold=True)


def sanitize_sheet_name(name: str) -> str:
    name = re.sub(r'[\\/*?:\[\]]', "_", name)
    return name[:31]


def build_workbook(table_groups: dict, fallback_rows: list, meta: dict):
    """
    table_groups: {header_signature: {"rows": [...], "order": int}}
    fallback_rows: [(來源資料夾, 信件日期, 寄件者, 主旨, 內文預覽), ...]
    """
    wb = Workbook()
    wb.remove(wb.active)

    # ---- 索引頁：每種表格格式對應到哪個分頁、有幾欄幾列、出現在幾封信 ----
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

    # ---- 無結構化資料頁：內文裡沒抓到表格的信，一封一列 ----
    fb_ws = wb.create_sheet("無結構化資料")
    fb_ws.append(["來源資料夾", "信件日期", "寄件者", "主旨", "內文預覽（前100字）"])
    for cell in fb_ws[1]:
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
    for row in fallback_rows:
        fb_ws.append(row)
    for col_idx, width in enumerate([12, 18, 22, 40, 60], start=1):
        fb_ws.column_dimensions[get_column_letter(col_idx)].width = width

    # ---- 摘要頁放最前面 ----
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
    # 透過 pythonw 背景執行時沒有主控台可以 input()，日期由 run_mail_to_excel.bat
    # 在有主控台的階段先問完，用命令列參數傳進來；直接用 python 執行、沒帶參數時
    # 才退回互動輸入，方便手動測試。
    if len(sys.argv) >= 3:
        start_str, end_str = sys.argv[1].strip(), sys.argv[2].strip()
    else:
        print("Outlook 信件彙整（Excel 版）")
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

    outlook = win32com.client.Dispatch("Outlook.Application")
    namespace = outlook.GetNamespace("MAPI")

    table_groups = {}  # signature -> {"rows": [...], "order": int}
    fallback_rows = []
    total_mails = 0
    total_table_rows = 0
    failed = 0

    for folder, folder_name, date_field in get_target_folders(namespace):
        try:
            for item, dt in iter_mails_in_range(folder, date_field, start_dt, end_dt):
                total_mails += 1
                try:
                    subject = getattr(item, "Subject", "") or "(無主旨)"
                    sender = getattr(item, "SenderName", "") or ""
                    html_body = getattr(item, "HTMLBody", "") or ""

                    tables = find_data_tables(html_body)

                    if not tables:
                        preview = html_to_preview_text(html_body)
                        fallback_rows.append(
                            [folder_name, dt.strftime("%Y-%m-%d %H:%M"), sender, subject, preview]
                        )
                        continue

                    for header, rows in tables:
                        if header not in table_groups:
                            table_groups[header] = {"rows": [], "order": len(table_groups)}
                        for row in rows:
                            table_groups[header]["rows"].append(
                                row + [folder_name, dt.strftime("%Y-%m-%d %H:%M"), subject]
                            )
                            total_table_rows += 1

                except Exception as e:
                    failed += 1
                    logging.error("處理信件失敗（%s / %s）：%s", folder_name, subject if 'subject' in dir() else '?', e)
        except Exception as e:
            logging.error("掃描資料夾失敗（%s）：%s", folder_name, e)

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

    notify(
        "Outlook 信件彙整完成",
        f"{start_str}~{end_str}：{total_mails} 封信，"
        f"{len(table_groups)} 種表格格式、{total_table_rows} 列資料，"
        f"{len(fallback_rows)} 封無表格，失敗 {failed} 筆。",
    )

    print(f"完成，輸出：{out_path}")


if __name__ == "__main__":
    main()
