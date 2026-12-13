"""
抓蝦皮限時特賣頁面的熱門/降價商品。
只讀取公開頁面（不需要登入），用瀏覽器渲染後解析畫面上看得到的資訊，
跟一般人瀏覽網頁時看到的內容一樣，沒有呼叫任何內部私有 API。
"""
import json
import re
from pathlib import Path

from playwright.sync_api import sync_playwright

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DATA_DIR.mkdir(exist_ok=True)
AUTH_FILE = DATA_DIR / "shopee_auth.json"

FLASH_SALE_URL = "https://shopee.tw/flash_sale"
ITEM_HREF_RE = re.compile(r"-i\.\d+\.\d+")
# 商品卡片的無障礙文字長這樣："{標題} promotion off 84% current price $22 已售出 335 ..."
DISCOUNT_RE = re.compile(r"promotion off (\d+(?:\.\d+)?)%")
PRICE_RE = re.compile(r"current price \$\s*([\d,]+)")
ORIG_PRICE_RE = re.compile(r"\$\s*([\d,]+)")
SOLD_RE = re.compile(r"已售出\s*([\d,]+)")


def parse_card_text(title: str, full_text: str):
    discount_match = DISCOUNT_RE.search(full_text)
    discount = float(discount_match.group(1)) if discount_match else None

    price_match = PRICE_RE.search(full_text)
    cur_price = int(price_match.group(1).replace(",", "")) if price_match else None

    # 原價：抓第一個出現的 $ 金額（通常在 current price 之前）
    all_prices = [int(p.replace(",", "")) for p in ORIG_PRICE_RE.findall(full_text)]
    orig_price = all_prices[0] if all_prices and all_prices[0] != cur_price else None

    sold_match = SOLD_RE.search(full_text)
    sold = int(sold_match.group(1).replace(",", "")) if sold_match else 0

    return {
        "title": title,
        "orig_price": orig_price,
        "price": cur_price,
        "discount_pct_off": discount,  # 折扣百分比，數字越大折越多（84 = 打84折的折扣 = 省84%）
        "sold": sold,
    }


def fetch_flash_sale_products(limit_scan=60):
    if not AUTH_FILE.exists():
        raise RuntimeError(f"找不到登入狀態檔 {AUTH_FILE}，請先執行 auth_login.py（此頁面需要登入才能瀏覽）")

    products = []
    seen_urls = set()

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(storage_state=str(AUTH_FILE), locale="zh-TW")
        page = context.new_page()
        page.goto(FLASH_SALE_URL, wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(2000)

        # 往下滾幾次讓更多商品卡片載入
        for _ in range(4):
            page.mouse.wheel(0, 2000)
            page.wait_for_timeout(800)

        anchors = page.query_selector_all("a")
        for a in anchors:
            href = a.get_attribute("href") or ""
            if not ITEM_HREF_RE.search(href):
                continue
            full_url = href if href.startswith("http") else f"https://shopee.tw{href}"
            if full_url in seen_urls:
                continue
            seen_urls.add(full_url)

            # 折扣/價格資訊主要來自無障礙標籤（aria-label），比畫面文字更穩定好解析
            aria_label = a.get_attribute("aria-label") or ""
            visible_text = a.inner_text()
            full_text = aria_label + " " + visible_text

            title = visible_text.split("\n")[0].strip() if visible_text else aria_label[:50]
            parsed = parse_card_text(title, full_text)
            if not parsed or not parsed["title"]:
                continue
            parsed["url"] = full_url
            products.append(parsed)

            if len(products) >= limit_scan:
                break

        browser.close()

    return products


def rank_products(products, top_n=6):
    """依降價幅度(折扣%越大越好) + 銷量 排序，挑出最值得推的商品"""
    def score(p):
        discount_score = (p["discount_pct_off"] or 0) / 10
        sold_score = min(p["sold"], 1000) / 1000
        return discount_score * 2 + sold_score

    ranked = sorted(products, key=score, reverse=True)
    return ranked[:top_n]


def main():
    products = fetch_flash_sale_products()
    print(f"抓到 {len(products)} 個商品")
    top = rank_products(products, top_n=6)

    out_file = DATA_DIR / "today_products.json"
    out_file.write_text(json.dumps(top, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"已挑出 {len(top)} 個商品，存到 {out_file}")
    for p in top:
        print(f"  - {p['title'][:30]}... 降{p['discount_pct_off']}% ${p['price']}")


if __name__ == "__main__":
    main()
