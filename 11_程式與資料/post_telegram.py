"""
把今天產生好連結的商品，做成文案，發到 Telegram 頻道。
文案採多種風格輪替（模板化但不死板），依據 strategy.json 的權重決定今天用哪種風格。
不呼叫付費 LLM API（省錢，模板品質也夠用）。

文案設計原則（參考電商文案/導購頻道慣用手法）：
- 痛點/好奇心開頭，不要用制式的「今日優惠」開場
- 價格換算成具體生活感受，比單純顯示折扣數字更有感
- 善用銷量數字做社會證明
- 短句斷行，手機閱讀優先
- CTA 明確、有行動感
"""
import json
import os
import random
from pathlib import Path

import requests
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
IN_FILE = DATA_DIR / "today_products_with_links.json"
STRATEGY_FILE = DATA_DIR / "strategy.json"

load_dotenv(BASE_DIR / ".env")
BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
CHANNEL = os.getenv("TELEGRAM_CHANNEL")  # e.g. @yourname_shopee_deals

DEFAULT_STRATEGY = {
    "caption_style": "social_proof",  # 目前主打風格，會被 check_performance.py 依成效調整
    "min_discount_pct": 40,
    "products_per_day": 5,
}


def load_strategy():
    if STRATEGY_FILE.exists():
        return {**DEFAULT_STRATEGY, **json.loads(STRATEGY_FILE.read_text(encoding="utf-8"))}
    return dict(DEFAULT_STRATEGY)


def format_price(n):
    if n is None:
        return "?"
    return f"{n:,}"


def savings_equivalent(saved):
    """把省下的金額換算成有感的生活對照組"""
    if saved is None or saved <= 0:
        return None
    if saved < 60:
        return f"差不多是省一杯超商咖啡的錢"
    if saved < 150:
        return f"大概是省一杯手搖飲的錢"
    if saved < 500:
        return f"約等於省一頓平價晚餐的錢"
    if saved < 2000:
        return f"接近省一件外套的錢"
    return f"這個折扣幅度直接省下 ${saved:,}，很有感"


# ---------- 各種文案風格 ----------

def style_pain_point(item, price, orig, discount, saved_line, link):
    """痛點型：先丟一個情境問句，再給解方"""
    hooks = [
        "東西一直放購物車猶豫要不要買？",
        "在想要不要囤貨的時候，價格突然降了",
        "如果你也在等這類商品降價⋯⋯",
        "滑到這個的時候差點以為看錯價格",
    ]
    lines = [
        random.choice(hooks),
        "",
        f"📦 {item['title']}",
        f"~~${orig}~~ → **${price}**" + (f"（降 {discount}%）" if discount else ""),
    ]
    if saved_line:
        lines.append(f"💡 {saved_line}")
    lines += [
        "",
        "連結在下面，猶豫就先收藏 👇",
        link or "",
    ]
    return lines


def style_social_proof(item, price, orig, discount, saved_line, link):
    """社會證明型：用銷量數字＋急迫感開頭"""
    sold = item.get("sold") or 0
    if sold >= 100:
        opener = f"🔥 已經 {sold:,} 人買單的款"
    elif sold > 0:
        opener = f"👀 已售出 {sold} 件，慢慢在動了"
    else:
        opener = "⚡ 剛上架的降價款，先卡位"

    lines = [
        opener,
        f"{item['title']}",
        f"~~${orig}~~ → **${price}**" + (f"（降 {discount}%）" if discount else ""),
    ]
    if saved_line:
        lines.append(f"💡 {saved_line}")
    lines += [
        "",
        "手刀衝一波，限時不補貨 👇",
        link or "",
    ]
    return lines


def style_curiosity(item, price, orig, discount, saved_line, link):
    """好奇心型：先不講品項細節，吊胃口"""
    lines = [
        "今天的口袋名單裡，這個折扣幅度最誇張",
        "",
        f"👉 {item['title']}",
        f"~~${orig}~~ → **${price}**" + (f"（降 {discount}%）" if discount else ""),
    ]
    if saved_line:
        lines.append(f"（{saved_line}）")
    lines += [
        "",
        "有需要的別猶豫，價格說變就變 👇",
        link or "",
    ]
    return lines


STYLES = {
    "pain_point": style_pain_point,
    "social_proof": style_social_proof,
    "curiosity": style_curiosity,
}


def build_caption(item, style_name):
    price = format_price(item.get("price"))
    orig_val = item.get("orig_price")
    orig = format_price(orig_val)
    discount = item.get("discount_pct_off")
    link = item.get("affiliate_link")

    saved = None
    if orig_val and item.get("price"):
        saved = orig_val - item["price"]
    saved_line = savings_equivalent(saved)

    builder = STYLES.get(style_name, style_social_proof)
    body_lines = builder(item, price, orig, discount, saved_line, link)

    lines = body_lines + [
        "",
        "＊本則含蝦皮分潤連結，透過連結購買我會獲得少許回饋，價格不會因此變貴＊",
    ]
    return "\n".join(l for l in lines if l is not None)


def send_message(text):
    if not BOT_TOKEN or not CHANNEL:
        raise RuntimeError("請先在 .env 設定 TELEGRAM_BOT_TOKEN 和 TELEGRAM_CHANNEL")

    url = f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage"
    resp = requests.post(url, data={
        "chat_id": CHANNEL,
        "text": text,
        "parse_mode": "Markdown",
        "disable_web_page_preview": False,
    }, timeout=15)
    resp.raise_for_status()
    return resp.json()


def main():
    if not IN_FILE.exists():
        print(f"找不到 {IN_FILE}，請先跑 generate_links.py")
        return

    strategy = load_strategy()
    style_name = strategy["caption_style"]
    print(f"今天使用文案風格：{style_name}")

    products = json.loads(IN_FILE.read_text(encoding="utf-8"))
    posted = 0

    for item in products:
        if not item.get("affiliate_link"):
            print(f"跳過（沒有連結）：{item['title'][:20]}")
            continue

        caption = build_caption(item, style_name)
        try:
            send_message(caption)
            posted += 1
            print(f"已發布：{item['title'][:30]}")
        except Exception as e:
            print(f"發布失敗：{item['title'][:20]} -> {e}")

    print(f"完成，共發布 {posted}/{len(products)} 則")


if __name__ == "__main__":
    main()
