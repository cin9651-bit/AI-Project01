# AI 每日快報（被動收入實驗）

被動收入方案「B：影片/內容類」下選定的方向——不是重傳/剪輯他人 YouTube 影片
（版權+平台政策風險高），而是做**中文摘要電子報**：每天自動抓幾個國外指標性
AI YouTube 頻道的最新一支影片，本機轉錄+摘要+翻譯成繁體中文，整理成一份
電子報草稿。摘要評論屬於轉化性使用，風險比直接重傳低很多。

## 架構

跟 [[project_youtube_quick_summary]] 共用同一套引擎（`../.youtube_to_markdown.py`，
import 重用不是複製貼上），全程本機 Whisper（mlx-whisper）+ 本機 Ollama
（llama3.1:8b），零雲端費用。

```
sources.json      -- 追蹤的 YouTube 頻道清單
state.json        -- 記錄每個頻道上次處理到哪支影片(id)，避免重複處理
daily_digest.py   -- 主程式
輸出/YYYY-MM-DD.md -- 每天的電子報草稿(人工審核後才對外發布)
logs/run.log       -- launchd 背景執行的log
```

## 每日排程

用 macOS `launchd`（不是 Claude 內部的 CronCreate——那個只在對話 session
存活期間有效，session 結束就消失，不適合真正的每日排程）。

- plist：`~/Library/LaunchAgents/com.victor.ai-daily-digest.plist`
- 時間：每天 08:30（電腦當時沒開機的話，launchd 開機後會補跑）
- 管理指令：
  ```
  launchctl load ~/Library/LaunchAgents/com.victor.ai-daily-digest.plist    # 啟用
  launchctl unload ~/Library/LaunchAgents/com.victor.ai-daily-digest.plist  # 停用
  launchctl list | grep ai-daily-digest                                    # 確認狀態
  ```

## 目前狀態（2026-08-05）

- 引擎端到端測試成功（Matt Wolfe 頻道最新一支影片，約 14 分鐘音檔，
  下載+轉錄+摘要+轉繁體全程約 3-4 分鐘）
- launchd 每日排程已設定並啟用
- **草稿目前只寫到本機資料夾，沒有自動發布到任何地方**——發布通路
  （方格子/Substack/免費社群導流)還沒決定，這是刻意留給人工審核+
  之後才決定的部分，不做成黑盒全自動發布

## 待決定

1. 發布通路：方格子(vocus)訂閱電子報 / Substack / 先在 Threads 免費導流
   建受眾再談訂閱制
2. 品牌名稱、電子報封面/介紹頁
3. 品質穩定幾天後，要不要納入更多來源頻道

## 已知風險/限制

- yt-dlp 偶爾會遇到 YouTube 端 403（重跑通常就好，非系統性問題）
- 本機小模型(llama3.1:8b)摘要品質有限，發布前一定要人工複核，不能盲信
- 4 個來源全部有新影片時，單次執行約需 15-20 分鐘（可接受，反正是背景排程)
