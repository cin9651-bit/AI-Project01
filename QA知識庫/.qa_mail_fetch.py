#!/usr/bin/env python3
"""
Outlook Mail → Q&A知識庫待處理暫存 一鍵抓取工具（免費版）

用法：
    雙擊根目錄的「QA知識庫_Mail擷取.app」，跳出視窗輸入日期(YYYY-MM-DD)即可。
    (這支.py是內部實作，也可手動跑：python3 .qa_mail_fetch.py "<YYYY-MM-DD>")

這支只負責「抓資料」，不呼叫任何AI服務、不花錢：
    1. 用AppleScript操作Outlook，抓當天收件匣＋寄件備份的所有信件（沿用
       .mail_to_excel_mac.py 驗證過的手法：bulk抓日期再篩選、逐封抓內文並包
       try/except避免單封壞資料拖垮整批、優先用conversation id而非主旨文字分組）。
    2. 依conversation id把信件分組成一個個「主旨串」，每組存成一個待處理檔案，
       檔名＝正規化後的主旨。純自動回覆(自動回覆:/自动答复:/Out of Office)會被
       濾掉。同一對話串裡的每封信，只留「跟上一封比起來新增的部分」（用difflib
       比對，做法跟已暫停的 .mail_to_excel_mac.py 一樣），不會把回覆信裡貼的
       整段舊內容重複記錄——這個diff狀態存在 _mail狀態.json，跨天/跨次執行都會
       接續比對，因為同一對話串常常橫跨好幾天。判斷內容有沒有Q&A價值是後續
       「處理」那一步的事，這支只負責忠實、精簡地抓資料。
    3. 存到 未整理/ 資料夾。

抓完之後，回到 Claude Code 對話裡跟 Claude 說一聲「處理待處理資料夾」，流程
跟Notion版完全一樣，共用同一支 .qa_merge_apply.py 寫進主檔Excel。

注意：一整天信件量可能上百封，逐封抓內文需要時間，抓215封信實測約13分鐘，
這支設計成丟到背景執行、完成後跳系統通知，不用一直盯著看。
"""
import sys
import os
import re
import json
import shutil
import difflib
import subprocess
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

from bs4 import BeautifulSoup

PROJECT_ROOT = Path(__file__).resolve().parent
PENDING_DIR = PROJECT_ROOT / "未整理"
STATE_PATH = PROJECT_ROOT / "_mail狀態.json"

AUTO_REPLY_RE = re.compile(
    r"^(自動回覆|自动答复|自動答覆|out of office|automatic reply)[:：]",
    re.IGNORECASE,
)


def notify_macos(message: str, title: str = "Mail 抓取完成"):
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


# ---------------- 沿用 .mail_to_excel_mac.py 驗證過的抓取邏輯 ----------------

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


def fetch_messages(folder_ref: str, indices: list, tmp_dir: str, tag: str):
    """每封信寫 meta.txt(8行) + body.html，每封信/每個收件者都包try，
    避免單一壞資料(常見是會議室/設備資源信箱)拖垮整批。"""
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


def html_to_text(html_body: str) -> str:
    if not html_body:
        return ""
    soup = BeautifulSoup(html_body, "html.parser")
    return soup.get_text(separator="\n", strip=True)


SUBJECT_PREFIX_RE = re.compile(r"^\s*(re|fw|fwd|回覆|轉寄|答覆)\s*[:：]\s*", re.IGNORECASE)


def normalize_subject(subject: str) -> str:
    s = (subject or "").strip()
    while True:
        new_s = SUBJECT_PREFIX_RE.sub("", s).strip()
        if new_s == s:
            break
        s = new_s
    return s or "(無主旨)"


def safe_filename(s: str) -> str:
    s = re.sub(r'[\\/:*?"<>|]', "_", s).strip()
    return s[:80] or "無主旨"


# ---------------- Diff機制：同一對話串只留「這次新增的部分」 ----------------
# 沿用 .mail_to_excel_mac.py 驗證過的做法：回覆信通常把整串舊信貼在下面，用
# difflib 找「這封信」跟「上一次記錄的這個對話串內容」重疊的位置，只留重疊點
# 之前(=這次新增)的部分。狀態要跨天持續保存(_mail狀態.json)，因為同一對話串
# 常常橫跨好幾天(E7142那批就是實例)，只有當天內部比對是不夠的。

MIN_MATCH_SIZE = 40  # 重疊區塊要多長才算「真的是引用舊信」，避免抓到幾個字的巧合


def extract_incremental(new_text: str, old_text: str) -> str:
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


def load_state() -> dict:
    if STATE_PATH.exists():
        try:
            return json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except Exception as e:
            print(f"讀取狀態檔失敗，視為全新狀態：{e}")
    return {"conversations": {}}


def save_state(state: dict) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


# ---------------- 主流程：抓一天、依conversation id分組、存成待處理檔 ----------------

def main():
    if len(sys.argv) < 2:
        print("用法：python3 .qa_mail_fetch.py \"<YYYY-MM-DD>\"")
        sys.exit(1)
    date_str = sys.argv[1].strip()

    try:
        start_dt = datetime.strptime(date_str, "%Y-%m-%d")
        end_dt = start_dt + timedelta(hours=23, minutes=59, seconds=59)
    except ValueError:
        print("日期格式錯誤，請用 YYYY-MM-DD")
        notify_macos(f"日期格式錯誤：{date_str}", title="Mail 抓取失敗")
        sys.exit(1)

    PENDING_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = tempfile.mkdtemp(prefix="qa_mail_fetch_")
    all_messages = []  # (dt, folder_name, meta_lines, html_body)

    try:
        print(f"掃描 {date_str} 的信件...")
        folders = get_target_folders()
        for folder_ref, folder_name, date_field in folders:
            try:
                matched, total = get_matching_indices(folder_ref, date_field, start_dt, end_dt)
                print(f"資料夾「{folder_name}」共 {total} 封，符合當天 {len(matched)} 封")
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
                        if not os.path.exists(body_path):
                            continue
                        with open(body_path, "r", encoding="utf-8") as f:
                            html_body = f.read()
                        all_messages.append((dt, folder_name, meta_lines, html_body))
                    except Exception as e:
                        print(f"讀取失敗（{folder_name} / index={i}）：{e}")
            except Exception as e:
                print(f"掃描資料夾失敗（{folder_name}）：{e}")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    all_messages.sort(key=lambda x: x[0])
    print(f"共抓到 {len(all_messages)} 封信，開始依conversation id分組...")

    # 依 conversation id 分組
    groups = {}  # conv_id -> {"label":..., "msgs":[...]}
    skipped_autoreply = 0
    for dt, folder_name, meta_lines, html_body in all_messages:
        subject = meta_lines[0] if len(meta_lines) > 0 else "(無主旨)"
        if AUTO_REPLY_RE.match(subject.strip()):
            skipped_autoreply += 1
            continue
        sender_name = meta_lines[1] if len(meta_lines) > 1 else ""
        sender_addr = meta_lines[2] if len(meta_lines) > 2 else ""
        to_field = meta_lines[3].rstrip("; ") if len(meta_lines) > 3 else ""
        cc_field = meta_lines[4].rstrip("; ") if len(meta_lines) > 4 else ""
        att_field = meta_lines[5].rstrip("; ") if len(meta_lines) > 5 else ""
        conv_id = meta_lines[7] if len(meta_lines) > 7 else ""
        if not conv_id:
            conv_id = f"nomatch_{subject}"  # 沒抓到conversation id時退化成用主旨自己分組，不遺漏

        sender = f"{sender_name} <{sender_addr}>" if sender_addr else sender_name
        text = html_to_text(html_body)

        g = groups.setdefault(conv_id, {"label": normalize_subject(subject), "msgs": []})
        g["msgs"].append({
            "dt": dt, "folder": folder_name, "sender": sender,
            "to": to_field, "cc": cc_field, "att": att_field, "text": text,
        })

    # 每組存一個待處理檔案；同一對話串內、跟跨天，都只留「這次新增的部分」
    state = load_state()
    conversations = state.setdefault("conversations", {})
    written = 0
    for conv_id, g in groups.items():
        msgs = sorted(g["msgs"], key=lambda m: m["dt"])
        lines = [f"# {g['label']}", f"(conversation id: {conv_id}，共 {len(msgs)} 封，{date_str}，內容為增量差異)", ""]
        last_full_text = conversations.get(conv_id, "")
        for m in msgs:
            new_content = extract_incremental(m["text"], last_full_text)
            last_full_text = m["text"]  # 累積到下一封（含跨天，state會存起來）

            lines.append(f"## {m['dt'].strftime('%Y-%m-%d %H:%M')}｜{m['folder']}")
            lines.append(f"寄件者：{m['sender']}")
            if m["to"]:
                lines.append(f"收件者：{m['to']}")
            if m["cc"]:
                lines.append(f"CC：{m['cc']}")
            if m["att"]:
                lines.append(f"附件：{m['att']}")
            lines.append("")
            lines.append(new_content)
            lines.append("")
            lines.append("---")
            lines.append("")
        conversations[conv_id] = last_full_text  # 存回state，下次(含跨天)接著比對

        fname = f"{date_str}_{safe_filename(g['label'])}.md"
        out_path = PENDING_DIR / fname
        # 同名保險：加conversation id前8碼避免撞名覆蓋
        if out_path.exists():
            out_path = PENDING_DIR / f"{date_str}_{safe_filename(g['label'])}_{conv_id[:8]}.md"
        out_path.write_text("\n".join(lines), encoding="utf-8")
        written += 1

    save_state(state)

    msg = (f"{date_str}：共{len(all_messages)}封信，分成{len(groups)}組主旨串存進待處理資料夾"
           f"（略過{skipped_autoreply}封純自動回覆，內容已做增量比對去除重複引用）。"
           "回Claude Code說「處理待處理資料夾」即可轉Q&A。")
    print(msg)
    notify_macos(msg, title="Mail 抓取完成")


if __name__ == "__main__":
    main()
