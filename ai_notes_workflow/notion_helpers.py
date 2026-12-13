"""Notion 公開 REST API 的最小封裝，只做這個工作流需要的事。

不透過 Notion 官方 MCP server（那是 Claude Code 內部工具，獨立腳本連不到），
改直接呼叫 https://api.notion.com 的公開 API。這代表：
- 「用 template_id 建頁 + 非同步套用」這件事，公開 API 也支援（2026年新增），
  所以還是能重現 CLAUDE.md 記憶裡描述的建頁流程。
- 但公開 API 沒有 MCP 工具那種「整頁 markdown 搜尋取代」功能，所以這裡改用
  「先定位錨點 block（💡 callout 與『延伸閱讀』標題），刪除兩者之間的舊內容，
  再插入新內容」的做法，效果等價但實作方式不同。
"""
import re
import time

import requests

import config

BASE_URL = "https://api.notion.com"


class NotionError(RuntimeError):
    pass


def notion_request(method, path, params=None, json_body=None, max_retries=5):
    if not config.NOTION_TOKEN:
        raise NotionError("未設定 NOTION_TOKEN 環境變數，請參考 README 設定 Notion 整合權杖")
    headers = {
        "Authorization": f"Bearer {config.NOTION_TOKEN}",
        "Notion-Version": config.NOTION_VERSION,
        "Content-Type": "application/json",
    }
    url = f"{BASE_URL}{path}"
    last_error = None
    for attempt in range(max_retries):
        resp = requests.request(method, url, headers=headers, params=params,
                                 json=json_body, timeout=30)
        if resp.status_code == 429:
            wait = float(resp.headers.get("Retry-After", "2"))
            time.sleep(wait)
            continue
        if resp.status_code >= 500:
            time.sleep(min(2 ** attempt, 20))
            last_error = f"{resp.status_code}: {resp.text}"
            continue
        if not resp.ok:
            raise NotionError(f"Notion API {method} {path} 失敗 [{resp.status_code}]: {resp.text}")
        return resp.json() if resp.text else {}
    raise NotionError(f"Notion API {method} {path} 重試 {max_retries} 次仍失敗：{last_error}")


# ---------------------------------------------------------------------------
# 查詢「每日待辦」找 AI筆記頁面
# ---------------------------------------------------------------------------

def _query_data_source_or_database(data_source_id, filter_body):
    results = []
    cursor = None
    use_db_fallback = False
    while True:
        body = dict(filter_body)
        if cursor:
            body["start_cursor"] = cursor
        path = (f"/v1/databases/{data_source_id}/query" if use_db_fallback
                else f"/v1/data_sources/{data_source_id}/query")
        try:
            data = notion_request("POST", path, json_body=body)
        except NotionError as e:
            if not use_db_fallback and "[404]" in str(e):
                use_db_fallback = True
                continue
            raise
        results.extend(data.get("results", []))
        if not data.get("has_more"):
            break
        cursor = data.get("next_cursor")
    return results


def find_ai_note_pages():
    """回傳每日待辦裡標題含「AI筆記」的頁面 [{id, url, title}, ...]"""
    filter_body = {"filter": {"property": "Name", "title": {"contains": "AI筆記"}}}
    pages = _query_data_source_or_database(config.DAILY_TODO_DATA_SOURCE_ID, filter_body)
    out = []
    for p in pages:
        title = ""
        for prop in p.get("properties", {}).values():
            if prop.get("type") == "title":
                title = "".join(t.get("plain_text", "") for t in prop["title"])
                break
        out.append({"id": p["id"], "url": p.get("url", ""), "title": title})
    return out


# ---------------------------------------------------------------------------
# 讀取頁面內容 / 找黃色標注詞
# ---------------------------------------------------------------------------

def get_block_children(block_id):
    children = []
    cursor = None
    while True:
        params = {"page_size": 100}
        if cursor:
            params["start_cursor"] = cursor
        data = notion_request("GET", f"/v1/blocks/{block_id}/children", params=params)
        children.extend(data.get("results", []))
        if not data.get("has_more"):
            break
        cursor = data.get("next_cursor")
    return children


def get_block_tree(block_id, max_depth=6, _depth=0):
    children = get_block_children(block_id)
    if _depth < max_depth:
        for b in children:
            if b.get("has_children"):
                b["children"] = get_block_tree(b["id"], max_depth, _depth + 1)
    return children


def _rich_text_field(block):
    t = block.get("type")
    obj = block.get(t, {})
    if isinstance(obj, dict) and "rich_text" in obj:
        return t, "rich_text"
    return None, None


def _plain_text(block):
    block_type, field_name = _rich_text_field(block)
    if not block_type:
        return ""
    return "".join(r.get("plain_text", "") for r in block[block_type][field_name])


def _normalize_term(raw):
    s = raw.strip()
    if s.lower() in config.AI_NOTE_LABELS:
        return None
    prefix = "待AI筆記"
    if s.startswith(prefix):
        s = s[len(prefix):].strip()
    if not s or s.lower() in config.AI_NOTE_LABELS:
        return None
    return s


def _collect_children_text(block, max_depth=6):
    """遞迴收集一個 block 底下所有子孫的純文字，接成多行字串。
    使用者的慣例是把黃色標注詞做成一個 toggle，toggle 標題就是詞本身，
    toggle 裡面通常已經有先前 AI 對話留下的既有備註/前後文——這是判斷詞義
    最重要的依據，一定要抓出來，不能只看詞本身就瞎猜。"""
    lines = []

    def walk(b, depth):
        if depth > max_depth:
            return
        txt = _plain_text(b)
        if txt.strip():
            lines.append(txt.strip())
        for child in b.get("children", []):
            walk(child, depth + 1)

    for child in block.get("children", []):
        walk(child, 0)
    return "\n".join(lines)


def extract_yellow_terms(tree, include_done=False):
    """在 block 樹（get_block_tree 的回傳值）裡找黃色標注詞。
    回傳 (hits, skipped)：
    - hits：要處理的詞 [{term, block_id, block_type, field_name, run_index,
      existing_context, already_linked}, ...]
    - skipped：already_linked 為 True、且 include_done=False 時被排除的詞
      （已經回填過連結，代表這個詞之前已經完整處理過一輪）

    existing_context：如果詞所在的 block 是 toggle（使用者的慣例），把 toggle
    底下的既有備註/前後文一併抓出來；不是 toggle 的話就是空字串。

    already_linked：這個黃色標注的 rich_text run 本身有沒有連結（href）——
    backfill_link 處理完的詞會有。用這個天然存在於 Notion 裡的標記判斷「這個
    詞是不是已經做過」，不用另外維護一份狀態檔案；重跑整個流程時預設會跳過
    這些詞，不會浪費時間/額度重新生成已經做好的內容。想強制重新處理某個詞，
    傳 include_done=True 拿到完整清單，或直接照 CFG/GOTHIC 的做法手動指定該詞。"""
    hits = []
    skipped = []

    def walk(blocks):
        for b in blocks:
            block_type, field_name = _rich_text_field(b)
            if block_type:
                rich_text = b[block_type][field_name]
                for idx, run in enumerate(rich_text):
                    color = run.get("annotations", {}).get("color", "default")
                    if color == "yellow_background":
                        term = _normalize_term(run.get("plain_text", ""))
                        if term:
                            existing_context = (
                                _collect_children_text(b) if b.get("type") == "toggle" else ""
                            )
                            hit = {
                                "term": term,
                                "block_id": b["id"],
                                "block_type": block_type,
                                "field_name": field_name,
                                "run_index": idx,
                                "existing_context": existing_context,
                                "already_linked": bool(run.get("href")),
                            }
                            if hit["already_linked"] and not include_done:
                                skipped.append(hit)
                            else:
                                hits.append(hit)
            if b.get("children"):
                walk(b["children"])

    walk(tree)
    return hits, skipped


def search_workspace(query, exclude_page_ids=None, max_results=5):
    """全域搜尋這個 integration 看得到的頁面，找 workspace 裡其他地方有沒有
    提到這個詞（AI筆記工作流步驟二：交叉確認）。只搜得到已經分享給這個
    integration 的頁面（每日待辦/知識庫/神雲科技PM 底下），不是整個 workspace。
    回傳 [{title, url, snippet}, ...]。"""
    exclude_page_ids = set(exclude_page_ids or [])
    body = {"query": query, "filter": {"value": "page", "property": "object"},
            "page_size": max_results + len(exclude_page_ids) + 5}
    try:
        data = notion_request("POST", "/v1/search", json_body=body)
    except NotionError:
        return []

    results = []
    for r in data.get("results", []):
        if r["id"] in exclude_page_ids or r.get("object") != "page":
            continue
        title = ""
        for prop in r.get("properties", {}).values():
            if prop.get("type") == "title":
                title = "".join(t.get("plain_text", "") for t in prop["title"])
                break
        if not title:
            continue
        try:
            children = get_block_children(r["id"])
        except NotionError:
            continue
        snippet_lines = []
        total_len = 0
        for b in children[:10]:
            t = _plain_text(b)
            if t.strip():
                snippet_lines.append(t.strip())
                total_len += len(t)
            if total_len > 400:
                break
        if not snippet_lines:
            continue
        results.append({
            "title": title,
            "url": r.get("url", ""),
            "snippet": "\n".join(snippet_lines)[:500],
        })
        if len(results) >= max_results:
            break
    return results


def _strip_none(d: dict) -> dict:
    """GET 回來的 block JSON 常帶著不適用該 block type 的 null 欄位（例如
    paragraph 也會有 icon: null）；原封不動送進 PATCH 會被 400 拒絕，所以更新
    前一律先把值是 None 的 key 拿掉。"""
    return {k: v for k, v in d.items() if v is not None}


_PATCH_REJECTED_FIELD_RE = re.compile(
    r"body\.\w+\.(\w+) should be not present"
)


def _patch_block_type_obj(block_id, block_type, type_obj, max_strip_attempts=5):
    """PATCH 一個 block 的 type 物件（例如整個 paragraph/numbered_list_item 物件）。
    Notion GET 回來的欄位裡，除了值是 None 的（見 _strip_none），有些是非 None
    但唯讀/計算出來的欄位，PATCH 送回去一樣會被拒絕（例如 numbered_list_item
    的 list_format）。與其每次踩到才手動加規則，直接從錯誤訊息解析出是哪個
    欄位被拒絕，拿掉後自動重試——這樣以後遇到同類新欄位不用再改程式。"""
    body = dict(type_obj)
    for _ in range(max_strip_attempts):
        try:
            return notion_request("PATCH", f"/v1/blocks/{block_id}", json_body={block_type: body})
        except NotionError as e:
            m = _PATCH_REJECTED_FIELD_RE.search(str(e))
            if not m or m.group(1) not in body:
                raise
            body.pop(m.group(1))
    raise NotionError(f"block {block_id} 更新時反覆被拒絕欄位，已達重試上限")


def backfill_link(hit, article_url):
    """把原本黃色標注詞那個 rich_text run 加上連結，其餘 run 與 block 屬性維持不變。"""
    block_id = hit["block_id"]
    block = notion_request("GET", f"/v1/blocks/{block_id}")
    block_type = hit["block_type"]
    field_name = hit["field_name"]
    type_obj = _strip_none(block[block_type])
    rich_text = type_obj[field_name]
    if hit["run_index"] >= len(rich_text):
        raise NotionError(f"block {block_id} 的 rich_text 結構已變動，無法回填連結")
    run = rich_text[hit["run_index"]]
    run.setdefault("text", {})["link"] = {"url": article_url}
    type_obj[field_name] = rich_text
    _patch_block_type_obj(block_id, block_type, type_obj)


# ---------------------------------------------------------------------------
# 建立知識庫文章頁面
# ---------------------------------------------------------------------------

def find_existing_article_page(term):
    """查『內容』data source 裡標題完全等於 term 的頁面，避免重複建立
    （例如重新處理同一個詞時）。找到就回傳該頁面物件，沒有就回傳 None。"""
    body = {"filter": {"property": "Name", "title": {"equals": term}}}
    pages = _query_data_source_or_database(config.CONTENT_DATA_SOURCE_ID, body)
    return pages[0] if pages else None


def create_article_page(term):
    existing = find_existing_article_page(term)
    if existing:
        return existing

    body = {
        "parent": {"type": "data_source_id", "data_source_id": config.CONTENT_DATA_SOURCE_ID},
        "properties": {
            "Name": {"title": [{"text": {"content": term}, "annotations": {"bold": True}}]},
            "類型": {"multi_select": [{"name": "讀書筆記"}]},
            "領域": {"multi_select": [{"name": "科技業"}]},
            "專案list": {"relation": [{"id": config.MCT_PM_PAGE_ID}]},
        },
        "template": {"type": "template_id", "template_id": config.ARTICLE_TEMPLATE_ID},
    }
    return notion_request("POST", "/v1/pages", json_body=body)


def _content_area(page_id, top_blocks):
    """範本用 column_list 分兩欄：左欄是文章內容，右欄是近期文章/文章分類的
    synced block。回傳 (content_parent_id, content_blocks)——如果找不到
    column_list（範本改版了），退回直接用頁面本身當內容區。"""
    for b in top_blocks:
        if b.get("type") == "column_list":
            columns = get_block_children(b["id"])
            if columns:
                left_id = columns[0]["id"]
                return left_id, get_block_children(left_id)
    return page_id, top_blocks


def wait_for_template_applied(page_id, timeout=90, interval=3):
    """輪詢直到範本套用完成。套用範本是非同步的，光看外層 block 出現不代表
    巢狀的欄位內容也已經展開，之前踩過這個地雷（見 CLAUDE.md 記憶）。
    判斷依據：內容區（見 _content_area）裡出現 Abstract 佔位字就是最快的訊號
    （全新建立的頁面一定有）；如果沒看到（例如是重新處理已經寫過內容的舊
    頁面），退回看連續兩次輪詢快照穩定不變，一樣視為就緒。"""
    start = time.time()
    last_snapshot = None
    stable_count = 0
    while time.time() - start < timeout:
        top_blocks = get_block_children(page_id)
        if top_blocks:
            content_parent_id, content_blocks = _content_area(page_id, top_blocks)
            if any(_plain_text(b) == "Abstract" for b in content_blocks):
                return content_parent_id, content_blocks
            snapshot = tuple(b["id"] for b in content_blocks)
            if snapshot == last_snapshot:
                stable_count += 1
                if stable_count >= 2:
                    return content_parent_id, content_blocks
            else:
                stable_count = 0
            last_snapshot = snapshot
        time.sleep(interval)
    raise TimeoutError(f"頁面 {page_id} 範本套用逾時（{timeout}s），可能是範本頁存取權限或 template_id 有誤")


def find_one_liner_block(blocks):
    """找『一句話說明：』標籤後面那一格內容（不管現在放的是 Abstract 佔位字
    還是之前寫過的舊內容，都靠標籤的相對位置定位，這樣重新處理同一頁時
    才能正確覆蓋掉舊值，不會被 Abstract 專屬比對卡住）。"""
    for i, b in enumerate(blocks):
        if _plain_text(b) == "一句話說明：" and i + 1 < len(blocks):
            return blocks[i + 1]
    return None


def update_block_rich_text(block, rich_text):
    """改一個 block 的 rich_text，保留同一個 type 物件底下的其他屬性（例如 color）。"""
    block_type, field_name = _rich_text_field(block)
    if not block_type:
        raise NotionError(f"block {block['id']} 沒有 rich_text 欄位，無法更新內容")
    type_obj = _strip_none(block[block_type])
    type_obj[field_name] = rich_text
    _patch_block_type_obj(block["id"], block_type, type_obj)


def find_anchor_range(blocks):
    """回傳 callout_idx：💡 callout 所在位置。Notion 公開 API 在 column 底下的
    append 不接受 `after`（實測會 400），沒辦法「插在中間」，所以策略是把
    callout 後面到區塊結尾整段都刪掉、重建（章節內容 + 固定的『延伸閱讀』
    分隔線 + 空白『資料來源』toggle，見 replace_article_content）。這裡先檢查
    callout 後面真的看得到『延伸閱讀』字樣跟『資料來源』toggle，確認範本結構
    符合預期才動手，不符合就停下來，不要誤刪不認識的內容。"""
    callout_idx = None
    for i, b in enumerate(blocks):
        if b.get("type") == "callout":
            callout_idx = i
            break
    if callout_idx is None:
        raise NotionError(
            "在範本內容區裡找不到 💡 callout 錨點，為避免誤刪內容已停止處理，"
            "請確認 ARTICLE_TEMPLATE_ID 對應的範本結構是否改變"
        )
    tail = blocks[callout_idx + 1:]
    has_extended_reading = any("延伸閱讀" in _plain_text(b) for b in tail)
    has_sources_toggle = any(
        b.get("type") == "toggle" and "資料來源" in _plain_text(b) for b in tail
    )
    if not (has_extended_reading and has_sources_toggle):
        raise NotionError(
            "callout 後面找不到『延伸閱讀』或『資料來源』區塊，為避免誤刪內容已停止處理，"
            "請確認 ARTICLE_TEMPLATE_ID 對應的範本結構是否改變"
        )
    return callout_idx


def delete_block(block_id):
    notion_request("DELETE", f"/v1/blocks/{block_id}")


def append_children(parent_id, children):
    if not children:
        return {}
    return notion_request("PATCH", f"/v1/blocks/{parent_id}/children", json_body={"children": children})


def replace_article_content(page_id, article):
    """套用範本後，把左欄內文換成產生好的文章，並把資料來源填進『資料來源』toggle。"""
    import content_builder

    content_parent_id, blocks = wait_for_template_applied(page_id)

    one_liner_block = find_one_liner_block(blocks)
    if one_liner_block:
        one_liner = article.get("one_liner", "")
        update_block_rich_text(one_liner_block, content_builder.parse_inline(f"**{one_liner}**"))

    callout_idx = find_anchor_range(blocks)
    to_delete = blocks[callout_idx + 1:]
    for b in to_delete:
        delete_block(b["id"])

    section_blocks = content_builder.build_section_blocks(article)
    footer_blocks = content_builder.build_footer_blocks()
    response = append_children(content_parent_id, section_blocks + footer_blocks)
    created = response.get("results", [])
    if not created:
        raise NotionError(f"頁面 {page_id} 插入章節內容後 Notion 沒有回傳建立的 block")

    toggle_block = created[-1]
    source_blocks = content_builder.build_source_blocks(article.get("sources", []))
    if source_blocks:
        append_children(toggle_block["id"], source_blocks)
