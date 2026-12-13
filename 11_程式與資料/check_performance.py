"""
每週檢查一次成效（Clicks / Orders / Est. Commission），
跟預期目標比較，沒達標就自動輪替文案風格，全程不需要人工介入。

預期目標（第一版，零基期起跳，之後可依實際數據再調整）：
- 每週 Clicks >= 10，或
- 每週 Orders >= 1
只要滿足其中一項就算「有起色」，維持目前文案風格；
兩項都沒達到，就换下一種文案風格，並記錄連續未達標週數。
"""
import json
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
LOG_DIR = BASE_DIR / "logs"
LOG_DIR.mkdir(exist_ok=True)

AUTH_FILE = DATA_DIR / "shopee_auth.json"
STRATEGY_FILE = DATA_DIR / "strategy.json"
DASHBOARD_URL = "https://seller-affiliate.shopee.tw/dashboard"

TARGET_CLICKS_PER_WEEK = 10
TARGET_ORDERS_PER_WEEK = 1


def log(msg):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line)
    with open(LOG_DIR / "performance.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def load_strategy():
    return json.loads(STRATEGY_FILE.read_text(encoding="utf-8"))


def save_strategy(strategy):
    STRATEGY_FILE.write_text(json.dumps(strategy, ensure_ascii=False, indent=2), encoding="utf-8")


def read_key_metrics():
    """讀蝦皮分潤後台 Dashboard 的 Key Metrics 卡片數字（近7天，用預設區間）"""
    if not AUTH_FILE.exists():
        raise RuntimeError(f"找不到登入狀態檔 {AUTH_FILE}，請先執行 auth_login.py")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(storage_state=str(AUTH_FILE), locale="zh-TW")
        page = context.new_page()
        page.goto(DASHBOARD_URL, wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(2000)

        def read_metric(label):
            try:
                card = page.get_by_text(label, exact=False).first
                container = card.locator("xpath=..")
                text = container.inner_text()
                digits = "".join(c for c in text.split("\n")[-1] if c.isdigit())
                return int(digits) if digits else 0
            except Exception:
                return None

        clicks = read_metric("Clicks")
        orders = read_metric("Orders")

        browser.close()

    return {"clicks": clicks, "orders": orders}


def rotate_style(strategy):
    order = strategy.get("style_rotation_order", ["social_proof", "pain_point", "curiosity"])
    idx = strategy.get("style_rotation_index", 0)
    idx = (idx + 1) % len(order)
    strategy["style_rotation_index"] = idx
    strategy["caption_style"] = order[idx]
    return strategy


def main():
    strategy = load_strategy()
    metrics = read_key_metrics()

    log(f"本週成效：Clicks={metrics.get('clicks')}, Orders={metrics.get('orders')}")

    clicks = metrics.get("clicks") or 0
    orders = metrics.get("orders") or 0
    hit_target = clicks >= TARGET_CLICKS_PER_WEEK or orders >= TARGET_ORDERS_PER_WEEK

    if hit_target:
        log(f"達標（目標：Clicks>={TARGET_CLICKS_PER_WEEK} 或 Orders>={TARGET_ORDERS_PER_WEEK}），維持目前文案風格：{strategy['caption_style']}")
        strategy["weeks_below_target"] = 0
    else:
        strategy["weeks_below_target"] = strategy.get("weeks_below_target", 0) + 1
        old_style = strategy["caption_style"]
        strategy = rotate_style(strategy)
        log(f"未達標（連續第 {strategy['weeks_below_target']} 週），文案風格由「{old_style}」切換為「{strategy['caption_style']}」")

    save_strategy(strategy)


if __name__ == "__main__":
    main()
