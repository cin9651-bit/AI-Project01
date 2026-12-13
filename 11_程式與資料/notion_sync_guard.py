#!/usr/bin/env python3
"""
Notion 同步前的機敏內容過濾器

背景：把整理好的筆記同步進 Notion 前，內容裡如果混著真正的公司機敏資料
（帳密規則、身分證字號、薪資、組織架構、資安政策……），不該整份自動寫進
去，也不該整份卡住不動。這支工具先把內容依段落拆開、機械式標記可疑段落，
只把「明顯安全」的部分留給後續自動同步流程處理；「可疑」的部分一律落地
成另一個檔案，強制走人工複製貼上，程式本身完全不會去呼叫任何會把內容送
出去的 API。

這只是第一輪機械式篩檢，關鍵字/正則會有漏網跟誤判，不是最終判斷。
安全版輸出之後，人（跟負責同步的 AI）都還要再看過一次才實際送出去，
規則寫死在這裡只是為了先把明顯地雷擋掉、減少要覆核的份量。

用法:
    python3 notion_sync_guard.py 輸入/筆記.md

輸出（都在 未整理/）：
    <檔名>_安全.md          可疑段落已移除，可以繼續走自動同步流程
    <檔名>_待人工確認.md     被標記的段落 + 觸發原因，只能人工看過後手動貼，
                            這支程式本身不會呼叫任何網路 API
"""
import sys
import re
from pathlib import Path

# 每一類規則都要能講出「為什麼可疑」，方便人工複核時一眼看懂
RULES = [
    ("帳密/憑證", re.compile(
        r"密碼|帳密|預設密碼|API\s*Key|API金鑰|Token|VPN\s*帳|存取金鑰|access\s*key",
        re.IGNORECASE
    )),
    ("台灣身分證字號格式", re.compile(
        r"\b[A-Za-z][12]\d{8}\b"
    )),
    ("薪資/組織機敏", re.compile(
        r"底薪|月薪|年薪|薪資|獎金|加給|主管層級|組織圖|通訊錄|職等"
    )),
    ("資安政策/弱點", re.compile(
        r"資安政策|弱點|漏洞|防火牆規則|內網位址|IP\s*位址|VPN設定"
    )),
    ("聯絡方式(email/分機)", re.compile(
        r"[\w.+-]+@[\w-]+\.[\w.-]+|分機\s*\d{3,5}"
    )),
]

def scan_paragraph(text: str):
    """回傳這段文字命中的規則名稱清單，空清單代表沒被標記"""
    hits = []
    for name, pattern in RULES:
        if pattern.search(text):
            hits.append(name)
    return hits

def split_paragraphs(content: str):
    """依空行拆段落，保留原始段落文字（含前後 markdown 語法）"""
    return [p for p in re.split(r"\n\s*\n", content) if p.strip()]

def main():
    if len(sys.argv) < 2:
        print("用法: python3 notion_sync_guard.py <筆記檔路徑>")
        sys.exit(1)

    src_path = Path(sys.argv[1]).resolve()
    if not src_path.exists():
        print(f"找不到檔案: {src_path}")
        sys.exit(1)

    project_root = Path(__file__).resolve().parent
    out_dir = project_root / "未整理"
    out_dir.mkdir(parents=True, exist_ok=True)

    content = src_path.read_text(encoding="utf-8")
    paragraphs = split_paragraphs(content)

    safe_parts = []
    flagged_parts = []

    for p in paragraphs:
        hits = scan_paragraph(p)
        if hits:
            flagged_parts.append((p, hits))
        else:
            safe_parts.append(p)

    stem = src_path.stem
    safe_path = out_dir / f"{stem}_安全.md"
    flagged_path = out_dir / f"{stem}_待人工確認.md"

    safe_path.write_text("\n\n".join(safe_parts), encoding="utf-8")

    with open(flagged_path, "w", encoding="utf-8") as f:
        f.write(f"# {stem} — 待人工確認段落\n\n")
        f.write("以下段落含可疑內容，一律不進入自動同步流程。\n")
        f.write("確認可以公開/可以放進 Notion 後，自己手動複製貼上，不要重新跑自動化。\n\n")
        for p, hits in flagged_parts:
            f.write(f"---\n**觸發規則：{'、'.join(hits)}**\n\n{p}\n\n")

    print(f"共 {len(paragraphs)} 段，{len(flagged_parts)} 段被標記可疑，{len(safe_parts)} 段判定安全。")
    print(f"安全版（可繼續走自動同步）：{safe_path}")
    print(f"待人工確認（只能手動貼，不會被程式送出去）：{flagged_path}")
    if flagged_parts:
        print("\n提醒：安全版在真的送進 Notion 之前，人跟負責同步的 AI 都應該再看過一次，")
        print("關鍵字比對一定有漏網，不是最終判斷。")

if __name__ == "__main__":
    main()
