"""
一次性登入小工具（自動偵測版）。
會打開一個真的 Chromium 視窗，導到蝦皮登入頁，
你在那個視窗裡用自己的帳號登入（含簡訊驗證都在那邊完成）。
腳本會每隔幾秒自動檢查你是否登入成功，成功後自動存檔、自動關閉瀏覽器，
不需要你回終端機按任何按鍵。
"""
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DATA_DIR.mkdir(exist_ok=True)
AUTH_FILE = DATA_DIR / "shopee_auth.json"

LOGIN_URL = "https://shopee.tw/buyer/login?next=https%3A%2F%2Fseller-affiliate.shopee.tw%2Fdashboard"
SUCCESS_URL_FRAGMENT = "seller-affiliate.shopee.tw"
TIMEOUT_SECONDS = 600  # 最多等10分鐘


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        context = browser.new_context()
        page = context.new_page()
        page.goto(LOGIN_URL)

        print("瀏覽器視窗已打開，請在裡面用你的蝦皮帳號登入...")
        print(f"（最多等待 {TIMEOUT_SECONDS//60} 分鐘，登入成功會自動偵測並存檔）")

        waited = 0
        interval = 3
        while waited < TIMEOUT_SECONDS:
            if SUCCESS_URL_FRAGMENT in page.url and "login" not in page.url:
                break
            time.sleep(interval)
            waited += interval
        else:
            print("等待逾時，尚未偵測到登入成功，請重新執行。")
            browser.close()
            return

        # 多等一下讓 session cookie 完全寫入
        time.sleep(3)
        context.storage_state(path=str(AUTH_FILE))
        print(f"登入成功！登入狀態已儲存到 {AUTH_FILE}")
        browser.close()


if __name__ == "__main__":
    main()
