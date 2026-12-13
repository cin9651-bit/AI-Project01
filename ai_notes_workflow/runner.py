"""AI筆記工作流的共用執行邏輯，被 ai_notes_claude.py / ai_notes_ollama.py 呼叫。

流程（對應 CLAUDE.md 記憶 project_ai_notes_workflow 的四個步驟）：
1. 查 Notion「每日待辦」找出所有 (AI筆記) 頁面
2. 抓每個頁面的黃色標注詞
3. 對每個詞，用指定的 writer 生內容、建知識庫文章頁面、填內文
4. 回填連結到原本的黃色標注詞
"""
import subprocess

import notion_helpers as nh


def notify(title, message):
    try:
        subprocess.run(
            ["osascript", "-e",
             f'display notification "{message}" with title "{title}" sound name "Ping"'],
            check=False,
        )
    except FileNotFoundError:
        pass


def _friendly_notion_error(e):
    msg = str(e)
    if "[401]" in msg:
        return ("Notion API token 無效或已過期。請確認 .env 裡的 NOTION_TOKEN 是不是"
                "剛從 https://www.notion.so/my-integrations 複製的 Internal Integration Secret。")
    if "[403]" in msg:
        return ("Notion 拒絕存取（權限不足）。請確認「每日待辦」「內容」資料庫、範本頁、"
                "神雲科技PM頁都已經在 Connections 裡加入這個 integration。")
    if "[404]" in msg:
        return ("找不到指定的 Notion 資料源/頁面。可能是 config.py 裡的 ID 已經失效，"
                "或 integration 沒有被分享到該頁面。")
    return msg


def collect_terms(include_done=False):
    try:
        pages = nh.find_ai_note_pages()
    except nh.NotionError as e:
        raise nh.NotionError(_friendly_notion_error(e)) from None
    if not pages:
        return [], [], []

    all_hits = []
    all_skipped = []
    for p in pages:
        tree = nh.get_block_tree(p["id"])
        hits, skipped = nh.extract_yellow_terms(tree, include_done=include_done)
        for h in hits + skipped:
            h["page_title"] = p["title"]
            h["source_page_id"] = p["id"]
        all_hits.extend(hits)
        all_skipped.extend(skipped)
    return pages, all_hits, all_skipped


def process_term(writer, hit, ai_note_page_ids=None):
    """步驟一（既有備註）已經在 collect_terms 抓進 hit['existing_context']；
    這裡先做步驟二（查 workspace 其他頁面），再叫 writer 做步驟三（網路查證）+ 寫作。"""
    term = hit["term"]
    exclude_ids = set(ai_note_page_ids or [])
    exclude_ids.add(hit.get("source_page_id"))
    workspace_context = nh.search_workspace(term, exclude_page_ids=exclude_ids)

    article = writer.generate(term, existing_context=hit.get("existing_context", ""),
                               workspace_context=workspace_context)
    page = nh.create_article_page(term)
    page_id = page["id"]
    page_url = page.get("url", "")
    nh.replace_article_content(page_id, article)
    nh.backfill_link(hit, page_url)
    return page_url


def run(writer, label, skip_confirm=False, dry_run=False, include_done=False):
    """對外入口：包一層確保不管程式是正常跑完、中途出錯、還是被使用者按
    Ctrl+C 中斷，都一定會跳系統通知——不用擔心跑到一半當掉卻沒人發現。"""
    try:
        _run_body(writer, label, skip_confirm=skip_confirm, dry_run=dry_run,
                   include_done=include_done)
    except KeyboardInterrupt:
        notify(f"AI筆記工作流（{label}）已中斷", "使用者手動中斷執行（Ctrl+C）")
        raise
    except SystemExit:
        raise
    except Exception as e:
        notify(f"AI筆記工作流（{label}）發生錯誤而停止", str(e)[:200])
        raise


def _run_body(writer, label, skip_confirm=False, dry_run=False, include_done=False):
    try:
        pages, all_hits, skipped = collect_terms(include_done=include_done)
    except nh.NotionError as e:
        print(f"⚠️ 無法讀取 Notion：{e}")
        notify(f"AI筆記工作流（{label}）停止", f"無法讀取 Notion：{e}"[:200])
        return
    if not pages:
        print("沒有找到任何 (AI筆記) 頁面。")
        notify(f"AI筆記工作流（{label}）停止", "沒有找到任何 (AI筆記) 頁面")
        return

    print(f"找到 {len(pages)} 個 AI筆記頁面：")
    for p in pages:
        print(f"  - {p['title']}  {p['url']}")

    if skipped:
        print(f"\n跳過 {len(skipped)} 個已經做過的詞（黃色標注已經有連結）：")
        for h in skipped:
            print(f"  - {h['term']}（來自：{h['page_title']}）")

    if not all_hits:
        msg = "沒有新的黃色標注詞要處理。" if skipped else "沒有找到任何黃色標注詞。"
        print(f"\n{msg}")
        notify(f"AI筆記工作流（{label}）完成", msg)
        return

    print(f"\n共 {len(all_hits)} 個待處理詞：")
    for h in all_hits:
        print(f"  - {h['term']}（來自：{h['page_title']}）")

    if dry_run:
        print("\n--dry-run：未實際寫入 Notion。")
        return

    if not skip_confirm:
        confirm = input(
            f"\n即將用「{label}」建立 {len(all_hits)} 篇文章並回填連結到真實 Notion 工作區，"
            "確定要繼續嗎？[y/N] "
        )
        if confirm.strip().lower() != "y":
            print("已取消。")
            return

    ai_note_page_ids = {p["id"] for p in pages}
    created, failed = [], []
    for h in all_hits:
        term = h["term"]
        print(f"\n[處理中] {term}")
        try:
            url = process_term(writer, h, ai_note_page_ids=ai_note_page_ids)
            created.append((term, url))
            print(f"  完成：{url}")
        except Exception as e:
            failed.append((term, str(e)))
            print(f"  失敗：{e}")

    summary = f"完成 {len(created)} 篇，失敗 {len(failed)} 篇"
    print(f"\n=== {summary} ===")
    for term, url in created:
        print(f"  ✓ {term} -> {url}")
    for term, err in failed:
        print(f"  ✗ {term}: {err}")

    notify(f"AI筆記工作流（{label}）完成", summary)
