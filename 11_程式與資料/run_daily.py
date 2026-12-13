"""每天排程執行的入口：抓商品 -> 產生分潤連結 -> 發到Telegram，並寫log。"""
import sys
import traceback
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
LOG_DIR = BASE_DIR / "logs"
LOG_DIR.mkdir(exist_ok=True)

sys.path.insert(0, str(Path(__file__).resolve().parent))

import fetch_products
import generate_links
import post_telegram
import check_performance


def log(msg):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line)
    with open(LOG_DIR / "run.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def main():
    log("===== 開始每日任務 =====")
    try:
        log("步驟1：抓熱門/降價商品")
        fetch_products.main()

        log("步驟2：產生分潤連結")
        generate_links.main()

        log("步驟3：發布到 Telegram")
        post_telegram.main()

        # 每週檢查一次成效並視情況自動調整文案策略（用星期日跑，避免資料量太少判斷失準）
        if datetime.now().weekday() == 6:  # 0=Monday ... 6=Sunday
            log("步驟4：本週成效檢查與策略調整")
            try:
                check_performance.main()
            except Exception:
                log("成效檢查失敗，先跳過，不影響今天的發文：\n" + traceback.format_exc())

        log("===== 今日任務完成 =====")
    except Exception:
        log("發生錯誤：\n" + traceback.format_exc())
        raise


if __name__ == "__main__":
    main()
