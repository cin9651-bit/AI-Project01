#!/usr/bin/env python3
"""
Notion → Markdown 匯出工具(Mac 版,本機執行)

給一個 Notion 頁面網址,把整頁(含巢狀子區塊、圖片)轉存成本機 Markdown 檔。
圖片會下載下來,因為 Notion 的圖片網址是有時效的 S3 連結,過幾小時就打不開。

用法:
    單頁:雙擊根目錄的 notion_to_markdown.app,跳出視窗貼上網址即可
    (這支 .py 是內部實作,不用直接執行；也可用
     python3 .notion_to_markdown.py "<Notion 頁面網址>" [-o 輸出資料夾] 手動跑)

    批次:python3 .notion_to_markdown.py --batch "<清單.md>" [-o 輸出資料夾]
    清單檔是一份 markdown,裡面任何 [標題](Notion網址) 格式的連結都會被抓出來逐頁轉檔。
    會在輸出資料夾寫 .batch_state.json 記錄已轉過的 page id,中斷後重跑會自動跳過
    已完成的,單頁失敗(例如頁面沒連接 Integration)不會中斷整批,結尾只跳一次系統通知。

前置需求:
    .notion_token 檔案要有 Notion Integration Token(純文字一行)。
    該頁面(或其上層頁面/資料庫)要先在網頁上「...」→ Connections → 加入這個
    Integration,這步驟 API 做不到,只能手動加一次,之後就能無限次讀取。

行為:
    1. 從網址解析出 page id,呼叫 Notion API 抓整頁的 blocks(含巢狀子區塊,遞迴抓)。
    2. 依 block 類型轉成對應的 Markdown 語法:標題、清單、待辦、引言、callout、
       程式碼、表格、分隔線、公式、toggle 用 <details> 折疊、圖片等。
    3. 圖片下載到本機,存成 <頁面標題>_assets/ 資料夾,md 檔用相對路徑引用。
    4. 子頁面/子資料庫只會轉成連結,不會遞迴展開整個 workspace。
    5. 輸出檔名 = 頁面標題(清掉檔名不能用的字元).md,預設存到 輸出/Notion匯出/,
       可指定其他資料夾。

跟 Windows 版(AI Project02: tools/Notion/notion_to_markdown.py)是同一支工具
的 Mac 對應版本,行為一致,方向也相反於 notion_sync_guard.py(那支是把筆記
「送進」Notion,這支是把 Notion「匯出」成本機檔案)。
"""
import sys
import re
import json
import argparse
import subprocess
import urllib.request
import urllib.error
from pathlib import Path

NOTION_VERSION = "2022-06-28"
API_BASE = "https://api.notion.com/v1"


def notify_macos(message: str, title: str = "Notion 轉 Markdown"):
    """背景執行時用系統通知取代終端機輸出,這樣一鍵丟到背景跑也知道何時完成"""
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


def load_token() -> str:
    token_path = Path(__file__).resolve().parent / ".notion_token"
    if not token_path.exists():
        raise SystemExit(
            f"找不到 {token_path.name},請在專案根目錄建立這個檔案,"
            "內容是 Notion Integration Token(純文字一行)。"
        )
    token = token_path.read_text(encoding="utf-8").strip()
    if not token:
        raise SystemExit(f"{token_path.name} 是空的,請填入 Notion Integration Token。")
    return token


def notion_api(path: str, token: str, params: dict | None = None) -> dict:
    url = f"{API_BASE}{path}"
    if params:
        query = "&".join(f"{k}={v}" for k, v in params.items())
        url = f"{url}?{query}"
    req = urllib.request.Request(url)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Notion-Version", NOTION_VERSION)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        if e.code == 404:
            raise SystemExit(
                "Notion API 回傳 404 找不到頁面。最常見原因:這個頁面(或其上層頁面/"
                "資料庫)還沒在網頁上「...」→ Connections 加入這個 Integration。"
            )
        raise SystemExit(f"Notion API 錯誤 {e.code}: {body}")


def extract_page_id(url_or_id: str) -> str:
    """從 Notion 網址或裸 id 解析出 32 碼 hex page id(不含破折號)"""
    candidate = url_or_id.strip()
    # 網址結尾常是 ...-<32 hex>,或直接就是 32 hex,或已經是含破折號的 uuid
    m = re.search(r"([0-9a-fA-F]{32})(?:\?|$)", candidate.replace("-", ""))
    if not m:
        raise SystemExit(f"無法從輸入解析出 Notion page id: {url_or_id}")
    return m.group(1)


def to_uuid(page_id_32: str) -> str:
    p = page_id_32
    return f"{p[0:8]}-{p[8:12]}-{p[12:16]}-{p[16:20]}-{p[20:32]}"


def fetch_page_title(page_id: str, token: str) -> str:
    data = notion_api(f"/pages/{page_id}", token)
    props = data.get("properties", {})
    for prop in props.values():
        if prop.get("type") == "title":
            texts = prop.get("title", [])
            title = "".join(t.get("plain_text", "") for t in texts).strip()
            if title:
                return title
    return "未命名頁面"


def fetch_children(block_id: str, token: str) -> list:
    results = []
    cursor = None
    while True:
        params = {"page_size": "100"}
        if cursor:
            params["start_cursor"] = cursor
        data = notion_api(f"/blocks/{block_id}/children", token, params)
        results.extend(data.get("results", []))
        if not data.get("has_more"):
            break
        cursor = data.get("next_cursor")
    return results


def fetch_blocks_recursive(block_id: str, token: str) -> list:
    """抓一層 children,對每個有子區塊的 block 遞迴抓下去,掛在 block['children']"""
    blocks = fetch_children(block_id, token)
    for block in blocks:
        if block.get("has_children") and block.get("type") not in ("child_page", "child_database"):
            block["children"] = fetch_blocks_recursive(block["id"], token)
    return blocks


def rich_text_to_md(rich_text: list) -> str:
    parts = []
    for t in rich_text:
        text = t.get("plain_text", "")
        ann = t.get("annotations", {})
        href = t.get("href")
        if ann.get("code"):
            text = f"`{text}`"
        else:
            if ann.get("bold"):
                text = f"**{text}**"
            if ann.get("italic"):
                text = f"*{text}*"
            if ann.get("strikethrough"):
                text = f"~~{text}~~"
        if href:
            text = f"[{text}]({href})"
        parts.append(text)
    return "".join(parts)


def sanitize_filename(name: str) -> str:
    # 清掉檔名不能用的字元(相容 Windows 版的規則,方便兩邊互通)
    name = re.sub(r'[\\/:*?"<>|]', "_", name).strip()
    return name or "未命名頁面"


class ImageDownloader:
    def __init__(self, assets_dir: Path):
        self.assets_dir = assets_dir
        self.count = 0

    def download(self, url: str, ext_hint: str = ".png") -> str:
        self.count += 1
        m = re.search(r"\.(png|jpe?g|gif|webp|svg)(?:\?|$)", url, re.IGNORECASE)
        ext = f".{m.group(1).lower()}" if m else ext_hint
        filename = f"image_{self.count:02d}{ext}"
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        dest = self.assets_dir / filename
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as f:
                f.write(resp.read())
        except Exception as e:
            print(f"  ⚠️ 圖片下載失敗: {e}")
            return url  # 下載失敗就退回原始網址,至少連結還能點
        return f"{self.assets_dir.name}/{filename}"


def blocks_to_markdown(blocks: list, downloader: ImageDownloader, depth: int = 0) -> str:
    lines = []
    indent = "  " * depth
    numbered_counter = 0

    for block in blocks:
        btype = block.get("type")
        data = block.get(btype, {})
        is_numbered = btype == "numbered_list_item"
        if is_numbered:
            numbered_counter += 1
        else:
            numbered_counter = 0

        if btype == "paragraph":
            text = rich_text_to_md(data.get("rich_text", []))
            lines.append(f"{indent}{text}" if text else "")
        elif btype in ("heading_1", "heading_2", "heading_3"):
            level = int(btype[-1])
            text = rich_text_to_md(data.get("rich_text", []))
            lines.append(f"{indent}{'#' * level} {text}")
        elif btype == "bulleted_list_item":
            text = rich_text_to_md(data.get("rich_text", []))
            lines.append(f"{indent}- {text}")
        elif btype == "numbered_list_item":
            text = rich_text_to_md(data.get("rich_text", []))
            lines.append(f"{indent}{numbered_counter}. {text}")
        elif btype == "to_do":
            text = rich_text_to_md(data.get("rich_text", []))
            box = "x" if data.get("checked") else " "
            lines.append(f"{indent}- [{box}] {text}")
        elif btype == "quote":
            text = rich_text_to_md(data.get("rich_text", []))
            lines.append(f"{indent}> {text}")
        elif btype == "callout":
            text = rich_text_to_md(data.get("rich_text", []))
            icon = data.get("icon", {}) or {}
            emoji = icon.get("emoji", "💡")
            lines.append(f"{indent}> {emoji} {text}")
        elif btype == "code":
            text = "".join(t.get("plain_text", "") for t in data.get("rich_text", []))
            lang = data.get("language", "") or ""
            lines.append(f"{indent}```{lang}\n{text}\n{indent}```")
        elif btype == "divider":
            lines.append(f"{indent}---")
        elif btype == "equation":
            lines.append(f"{indent}$$\n{data.get('expression', '')}\n{indent}$$")
        elif btype == "image":
            src = data.get("file", {}).get("url") or data.get("external", {}).get("url", "")
            caption = rich_text_to_md(data.get("caption", []))
            local_path = downloader.download(src) if src else ""
            alt = caption or "image"
            lines.append(f"{indent}![{alt}]({local_path})")
            if caption:
                lines.append(f"{indent}*{caption}*")
        elif btype == "bookmark" or btype == "embed":
            url = data.get("url", "")
            caption = rich_text_to_md(data.get("caption", [])) or url
            lines.append(f"{indent}[{caption}]({url})")
        elif btype in ("video", "file", "pdf"):
            src = data.get("file", {}).get("url") or data.get("external", {}).get("url", "")
            lines.append(f"{indent}[{btype} 附件]({src})")
        elif btype == "table":
            children = block.get("children", [])
            has_header = data.get("has_column_header", False)
            rows = []
            for row in children:
                if row.get("type") != "table_row":
                    continue
                cells = row.get("table_row", {}).get("cells", [])
                rows.append([rich_text_to_md(c) for c in cells])
            if rows:
                if has_header:
                    header, body_rows = rows[0], rows[1:]
                else:
                    header = [f"欄{i+1}" for i in range(len(rows[0]))]
                    body_rows = rows
                lines.append(f"{indent}| " + " | ".join(header) + " |")
                lines.append(f"{indent}| " + " | ".join(["---"] * len(header)) + " |")
                for r in body_rows:
                    lines.append(f"{indent}| " + " | ".join(r) + " |")
        elif btype == "toggle":
            summary = rich_text_to_md(data.get("rich_text", []))
            inner = blocks_to_markdown(block.get("children", []), downloader, depth + 1)
            lines.append(f"{indent}<details>\n{indent}<summary>{summary}</summary>\n\n{inner}\n\n{indent}</details>")
        elif btype == "child_page":
            title = data.get("title", "未命名子頁面")
            page_url = f"https://www.notion.so/{block['id'].replace('-', '')}"
            lines.append(f"{indent}📄 [{title}]({page_url})  _(子頁面,未展開)_")
        elif btype == "child_database":
            title = data.get("title", "未命名子資料庫")
            db_url = f"https://www.notion.so/{block['id'].replace('-', '')}"
            lines.append(f"{indent}🗂️ [{title}]({db_url})  _(子資料庫,未展開)_")
        else:
            # 未知/不支援的 block 類型,留個標記方便日後補
            lines.append(f"{indent}<!-- 未支援的 block 類型: {btype} -->")

        # 有子區塊但不是上面已經自己處理子區塊的類型(toggle/table),就接續遞迴輸出
        if block.get("children") and btype not in ("toggle", "table", "child_page", "child_database"):
            lines.append(blocks_to_markdown(block["children"], downloader, depth + 1))

    return "\n\n".join(l for l in lines if l is not None)


def convert_one(url: str, token: str, out_dir: Path, unique_suffix: bool = False) -> Path:
    """轉換單一 Notion 頁面,回傳輸出的 md 檔路徑。unique_suffix=True 時檔名會加
    page id 前 8 碼,避免批次模式下不同頁面撞同一個標題互相覆蓋。"""
    page_id_32 = extract_page_id(url)
    page_id = to_uuid(page_id_32)

    print(f"抓取頁面資訊... ({page_id})")
    title = fetch_page_title(page_id, token)
    print(f"頁面標題: {title}")

    print("抓取內容區塊(含巢狀子區塊)...")
    blocks = fetch_blocks_recursive(page_id, token)
    print(f"共 {len(blocks)} 個頂層區塊")

    safe_title = sanitize_filename(title)
    if unique_suffix:
        safe_title = f"{safe_title}_{page_id_32[:8]}"
    assets_dir = out_dir / f"{safe_title}_assets"
    downloader = ImageDownloader(assets_dir)

    print("轉換成 Markdown...")
    body = blocks_to_markdown(blocks, downloader)

    md_path = out_dir / f"{safe_title}.md"
    md_path.write_text(f"# {title}\n\n{body}\n", encoding="utf-8")

    img_note = f"，下載了 {downloader.count} 張圖片" if downloader.count else ""
    print(f"已存到 {md_path.name}{img_note}")
    return md_path


def extract_urls_from_markdown(md_path: Path) -> list[str]:
    """從一份 markdown 清單檔裡撈出所有 Notion 頁面網址(含重複的清單連結格式)"""
    text = md_path.read_text(encoding="utf-8")
    urls = re.findall(r"https://(?:www\.)?notion\.so/\S+|https://app\.notion\.com/\S+", text)
    # 去掉 markdown 連結結尾可能黏到的 ) 或標點
    cleaned = [u.rstrip(")>,、。 ") for u in urls]
    # 保序去重
    seen = set()
    out = []
    for u in cleaned:
        pid = extract_page_id(u)
        if pid not in seen:
            seen.add(pid)
            out.append(u)
    return out


def run_batch(list_file: Path, out_dir: Path, token: str):
    """批次模式:讀一份 markdown 清單檔,逐頁轉換,單頁失敗不中斷整批,
    已經轉過的(用 page id 記錄在 state 檔)自動跳過,方便中斷後重跑。"""
    import time

    urls = extract_urls_from_markdown(list_file)
    print(f"清單共 {len(urls)} 個網址")

    state_path = out_dir / ".batch_state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    done = set(state.get("done", []))
    failed = {}

    total = len(urls)
    ok_count = 0
    skip_count = 0
    for i, url in enumerate(urls, 1):
        pid = extract_page_id(url)
        if pid in done:
            skip_count += 1
            continue
        print(f"\n[{i}/{total}] {url}")
        try:
            convert_one(url, token, out_dir, unique_suffix=True)
            done.add(pid)
            ok_count += 1
        except SystemExit as e:
            failed[pid] = str(e)
            print(f"  ⚠️ 略過(SystemExit): {e}")
        except Exception as e:
            failed[pid] = str(e)
            print(f"  ⚠️ 略過(錯誤): {e}")
        # 邊跑邊存 state,中斷也不會白轉
        state["done"] = sorted(done)
        state["failed"] = failed
        state_path.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
        time.sleep(0.3)  # 避免打太快撞 Notion API rate limit

    msg = f"批次完成：成功 {ok_count}，跳過(已轉過) {skip_count}，失敗 {len(failed)}"
    print(f"\n{msg}")
    if failed:
        print("失敗清單(page id -> 原因):")
        for pid, reason in failed.items():
            print(f"  {pid}: {reason}")
    notify_macos(msg, title="Notion 批次轉 Markdown 完成")


def main():
    parser = argparse.ArgumentParser(description="Notion 頁面匯出成本機 Markdown")
    parser.add_argument("url", nargs="?", help="Notion 頁面網址(單頁模式)")
    parser.add_argument("-o", "--output-dir", default=None, help="輸出資料夾(預設 未整理/)")
    parser.add_argument("--batch", metavar="清單檔.md", help="批次模式:傳入一份列了多個 Notion 網址的 markdown 檔")
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parent
    out_dir = Path(args.output_dir) if args.output_dir else project_root / "未整理"
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        token = load_token()

        if args.batch:
            run_batch(Path(args.batch).resolve(), out_dir, token)
            return

        if not args.url:
            raise SystemExit("請提供 Notion 頁面網址,或用 --batch 清單檔.md 跑批次模式")

        md_path = convert_one(args.url, token, out_dir)
        notify_macos(f"已存到 {md_path.name}", title="Notion 轉 Markdown 完成")

    except SystemExit as e:
        notify_macos(str(e), title="Notion 轉 Markdown 失敗")
        raise
    except Exception as e:
        notify_macos(f"發生錯誤: {e}", title="Notion 轉 Markdown 失敗")
        raise


if __name__ == "__main__":
    main()
