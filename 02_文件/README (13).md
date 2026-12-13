# YouTube 重點摘要與跳轉

Chrome 擴充功能（Manifest V3）。點擊瀏覽器工具列的擴充功能圖示，跳出一個小視窗：按「整理重點」，用**本機** Whisper 轉錄逐字稿、**本機** Ollama 生成重點摘要，即時顯示進度條，隨時可以取消；整理完會把每個重點對應回真實的時間戳，做成可點擊的章節列表——點哪一條，YouTube 播放器就跳到那個時間點，不用聽完前面的鋪陳廢話才聽到重點。

跟 Chrome Web Store 上的「小結」是同一種體驗（一鍵摘要 + 章節跳轉），差別是這支全程跑在本機、不上傳雲端、不用付費 API，引擎沿用專案根目錄 `.youtube_to_markdown.py` 已經除錯過的下載/轉錄/摘要邏輯。整理完可以按「💾 存成知識庫草稿」把結果存成 Markdown 到 `輸出/` 資料夾（跟雙擊 `youtube_to_markdown.app` 輸出的格式一樣），之後再跟 Claude 一起判斷要不要收進 Notion 知識庫、怎麼分類——這一步刻意留給人工，不自動送進 Notion。

## 介面設計：只有點圖示才會出現

**不會有任何懸浮在 YouTube 頁面上的按鈕或面板**——所有操作都在點擊工具列擴充功能圖示才跳出的小視窗（popup）裡完成，平常滑影片時畫面上完全看不到這個擴充功能的痕跡。

**關掉 popup 不會中斷整理**：Chrome 的 popup 視窗只要點到別的地方就會自動關閉，這是瀏覽器本身的行為，改不掉。所以整理工作實際上跑在本機伺服器的背景子行程裡，跟 popup 開不開沒有關係——關掉 popup 之後工作照樣繼續跑，下次重新點圖示打開時,會自動接續顯示目前進度或已完成的結果，不會遺失。

## 架構

瀏覽器擴充功能本身沒辦法直接跑 yt-dlp/Whisper 這種本機程式（沙盒限制），所以拆成兩塊：

- **本機摘要伺服器**（`.local_server.py`，監聽 `127.0.0.1:8765`）：管理「工作」(job)——收到請求後用 `.job_worker.py` 開一個獨立子行程執行單支影片的整理，回傳 `job_id`；popup 之後用這個 id 輪詢進度、或要求取消。開成獨立子行程（而不是同一行程裡的執行緒）是因為 Python 的執行緒沒辦法從外部強制中斷，但整個子行程可以直接被砍掉——這樣「取消」才會真的生效，不管當下卡在下載、語音辨識、還是等 Ollama 回應。
- **`.job_worker.py`**：實際執行下載音軌、本機 Whisper 轉錄、Ollama 生成摘要、把重點對應回時間戳這幾個步驟，動態載入 `.youtube_to_markdown.py` 的既有函式（不是複製貼上）。下載階段即時解析 yt-dlp 輸出算真實百分比；語音辨識/摘要/找章節這幾個沒有逐步進度可回報的階段，改成每秒回報一次「已執行 N 秒」，讓使用者知道還在跑、不是卡住。
- **Chrome 擴充功能 popup**（`popup.html` / `popup.js`）：整理重點按鈕、進度條、取消按鈕、結果面板都在這裡；直接呼叫本機伺服器的 API（不用透過 background service worker 轉發，MV3 的 popup 頁面本身就有 `host_permissions` 授權的 fetch 權限）。
- **`content.js`**：現在只剩一個功能——收到 popup 傳來的「跳到某個時間點」訊息時，操控該分頁的 `<video>` 元素跳轉，不會自動在頁面上顯示任何東西。

## 安裝方式

**1. 啟動本機摘要伺服器**（每次要用之前，或開機後）：
雙擊這個資料夾裡的「啟動摘要伺服器.app」，跳出通知「本機摘要伺服器已啟動」就代表成功，之後可以一直開著（常駐背景，不用每支影片都重開）。

**2. 載入 Chrome 擴充功能**（只需要做一次）：
1. Chrome 網址列輸入 `chrome://extensions`
2. 右上角打開「開發人員模式」
3. 點「載入未封裝項目」→ 選取這個資料夾（`youtube_quick_summary`）
4. 完成，之後瀏覽器工具列會出現這個擴充功能的圖示（如果沒立刻看到，點工具列的拼圖圖示「擴充功能」清單，把它釘選出來）

**如果改了 `manifest.json`/`content.js`/`popup.html`/`popup.js`**：要回到 `chrome://extensions` 點這個擴充功能卡片上的「重新載入」，光重新整理 YouTube 分頁沒用。

## 使用方式

1. 打開任何一支 YouTube 影片，點工具列的擴充功能圖示
2. 按「整理重點」，看進度條跑（讀取資訊 → 下載音軌 → 本機語音辨識 → AI 生成摘要 → AI 找重點時間點），本機轉錄大約需要 1-2 分鐘（影片越長越久）；想中途放棄可以按「🛑 取消整理」
3. 完成後 popup 裡會顯示：上半段是可點擊跳轉的重點時間點清單，下半段是完整摘要文字
4. 覺得這支影片值得留存，按「💾 存成知識庫草稿」，會把逐字稿+摘要存成 Markdown 到 `輸出/` 資料夾（檔名＝影片標題），之後再跟 Claude 一起決定要不要收進 Notion 主題總覽

## 已知限制

- 章節時間點跟摘要文字都是 Ollama（`llama3.1:8b`）本機小模型生成，強制過一層「繁體中文」轉換（用 OpenCC `s2twp`）保證不會混雜簡體字或殘留英文原文，但畢竟是小模型，偶爾章節標題抓得不夠精準（已加一層寬容解析+失敗重試一次，容錯比一開始版本好很多，但無法保證每次都完美）。
- 沒有官方字幕的影片一樣能處理（跟 `.youtube_to_markdown.py` 一樣用本機 Whisper 語音辨識，不依賴 YouTube 官方字幕），但代表每次都要重新下載音軌+轉錄，无法像小結那樣直接讀 YouTube 現成字幕、秒出結果。
- 影片標題/頻道名稱是 YouTube 原始 metadata，不會被翻譯（翻譯的是摘要跟章節標題這種 AI 生成的內容，標題保留原文才對得上實際影片）。
- 目前只支援一般 YouTube 影片頁面（`youtube.com/watch?v=...`），不含 Shorts 頁面（`/shorts/...`）、不含其他網站。
- 本機伺服器一次只處理一支影片；同時整理第二支要等第一支跑完。
- 伺服器重啟後，正在跑或剛跑完但還沒存草稿的工作記錄會消失（`job_id` 失效），popup 會顯示「找不到這個工作了」，重新按「整理重點」即可。

## 檔案

- `manifest.json` — 擴充功能設定；`action.default_popup` 指向 `popup.html`，`content_scripts` 套用到 `youtube.com`，`host_permissions` 開放呼叫 `127.0.0.1:8765`
- `popup.html` / `popup.js` — 點擴充功能圖示跳出的視窗，整理重點按鈕、進度條、取消、結果面板、存草稿都在這裡；用 `chrome.storage.local` 記住目前這支影片的 `job_id`，popup 關掉重開能接續顯示進度
- `content.js` — 只負責收到 popup 訊息時操控 `<video>` 元素跳轉時間點
- `.local_server.py` — 隱藏檔，本機 HTTP 伺服器：管理工作生命週期(開始/查進度/取消)、快取完成結果、處理存草稿請求
- `.job_worker.py` — 隱藏檔，實際執行單支影片整理的獨立子行程；動態載入專案根目錄的 `.youtube_to_markdown.py` 重用其函式，另外新增「即時進度回報」「章節對應時間戳」「繁體中文強制轉換」邏輯
- `.local_server.command` — 隱藏檔，被 `.app` 呼叫：背景啟動伺服器 + 系統通知
- `啟動摘要伺服器.app` — 雙擊入口，唯一應該點的檔案

## 如何在新電腦上重建

1. 把 `manifest.json`、`popup.html`、`popup.js`、`content.js`、`.local_server.py`、`.job_worker.py`、`.local_server.command` 這幾個檔案內容複製到新電腦同一個資料夾（檔名含開頭的 `.` 要一致），同時確保：
   - 專案根目錄的 `.youtube_to_markdown.py` 也在（含它依賴的 `.venv_whisper`、`yt-dlp`、本機 Ollama）
   - 已安裝 `opencc-python-reimplemented`（`pip3 install opencc-python-reimplemented`），用來保證輸出一定是繁體中文
2. `chmod +x .local_server.py .job_worker.py .local_server.command`
3. 重建 `啟動摘要伺服器.app`：新建 `launcher.applescript`，內容如下，然後執行 `osacompile -o "啟動摘要伺服器.app" launcher.applescript`
   ```applescript
   set appPath to POSIX path of (path to me)
   set appParent to do shell script "dirname " & quoted form of appPath
   do shell script quoted form of (appParent & "/.local_server.command")
   ```
4. 雙擊 `啟動摘要伺服器.app` 啟動伺服器 → `chrome://extensions` 載入未封裝項目選這個資料夾，完成
