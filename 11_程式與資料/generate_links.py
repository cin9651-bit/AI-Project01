"""
把 fetch_products.py 挑出的商品，逐批（每批最多5個，跟正常人手動貼連結的用法一樣）
貼進蝦皮 Seller Affiliate 後台的 Custom Link 表單，取得分潤短連結。

刻意模擬真人操作節奏：
- 每批之間隨機停頓
- 一天只處理一份清單（6個商品 = 2批），不做高頻請求
- 用瀏覽器實際點擊表單，而不是直接打內部API
"""
import json
import random
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
AUTH_FILE = DATA_DIR / "shopee_auth.json"
IN_FILE = DATA_DIR / "today_products.json"
OUT_FILE = DATA_DIR / "today_products_with_links.json"

CUSTOM_LINK_URL = "https://seller-affiliate.shopee.tw/custom_link"
CHUNK_SIZE = 5


def human_pause(a=2.0, b=5.0):
    time.sleep(random.uniform(a, b))


def generate_links_for_chunk(page, urls):
    page.goto(CUSTOM_LINK_URL, wait_until="networkidle", timeout=30000)
    human_pause(1.5, 3.0)

    textarea = page.locator("textarea").first
    textarea.click()
    human_pause(0.3, 0.8)
    textarea.fill("\n".join(urls))
    human_pause(0.8, 2.0)

    page.get_by_role("button", name="Get Link").click()

    dialog = page.locator('[role="dialog"]')
    dialog.wait_for(state="visible", timeout=15000)
    human_pause(0.5, 1.2)

    result_box = dialog.locator("textarea").first
    raw = result_box.input_value()
    links = [l.strip() for l in raw.split("\n") if l.strip()]

    close_btn = dialog.get_by_role("button", name="Close")
    if close_btn.count() > 0:
        close_btn.first.click()

    return links


def main():
    if not AUTH_FILE.exists():
        print(f"找不到登入狀態檔 {AUTH_FILE}，請先執行 auth_login.py")
        return

    products = json.loads(IN_FILE.read_text(encoding="utf-8"))
    if not products:
        print("today_products.json 沒有商品，先跑 fetch_products.py")
        return

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(storage_state=str(AUTH_FILE), locale="zh-TW")
        page = context.new_page()

        for i in range(0, len(products), CHUNK_SIZE):
            chunk = products[i:i + CHUNK_SIZE]
            urls = [item["url"] for item in chunk]
            print(f"處理第 {i // CHUNK_SIZE + 1} 批，共 {len(urls)} 個連結...")

            try:
                links = generate_links_for_chunk(page, urls)
            except Exception as e:
                print(f"這批失敗：{e}")
                continue

            if len(links) != len(chunk):
                print(f"警告：回傳連結數({len(links)}) 跟商品數({len(chunk)}) 對不上，這批用逐一比對用手動核對")

            for item, link in zip(chunk, links):
                item["affiliate_link"] = link

            if i + CHUNK_SIZE < len(products):
                human_pause(6, 15)  # 批次之間模擬真人休息

        browser.close()

    OUT_FILE.write_text(json.dumps(products, ensure_ascii=False, indent=2), encoding="utf-8")
    ok = sum(1 for p in products if p.get("affiliate_link"))
    print(f"完成，{ok}/{len(products)} 個商品成功產生分潤連結，存到 {OUT_FILE}")


if __name__ == "__main__":
    main()
