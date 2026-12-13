# YouTube 自動略過廣告

Chrome 擴充功能（Manifest V3）。安裝後不需要手動點開，只要在瀏覽 `youtube.com` 的任何頁面，就會自動開始監看：一旦畫面上出現「略過廣告」按鈕（或廣告橫幅的關閉按鈕），就自動幫你點掉。不能略過的廣告（例如強制的短秒數前導廣告）不會處理，會照樣播完。

## ⚠️ 會有一條常駐的「正在偵錯」提示列

v2 改用 `chrome.debugger` API 送出點擊（原因見下方「為什麼要用這麼重的做法」）。Chrome 的安全機制規定：只要擴充功能用了這個 API，該分頁最上方就會**強制常駐顯示**一條「"YouTube 自動略過廣告" 已開始偵錯這個瀏覽器」的通知列，沒辦法關掉或隱藏，只要那個分頁還開著就會一直在。這是刻意接受的取捨，不是 bug。

## 安裝方式（本機未封裝擴充功能）

1. Chrome 網址列輸入 `chrome://extensions`
2. 右上角打開「開發人員模式」
3. 點「載入未封裝項目」→ 選取這個資料夾（`youtube_auto_skip_ads`）
4. 完成，之後開 YouTube 就會自動生效

**如果是從 v1 升級**（之前已經裝過）：改了 `manifest.json` 的權限，光是重新整理 YouTube 分頁沒用，要回到 `chrome://extensions` 點這個擴充功能卡片上的「重新載入」圖示，再重新整理 YouTube 分頁。

## 為什麼要用這麼重的做法

v1 單純用 `el.click()` 模擬點擊，實測完全沒用：在真實廣告上用 DevTools 連續點擊「略過」按鈕 7、8 次（試過純 `click()`、也試過完整模擬 `pointerdown → mousedown → pointerup → mouseup → click` 整套滑鼠事件），廣告該播多久還是多久，跟完全不點沒有差別。但改成透過 Chrome 的自動化協定（跟 `computer` 這類瀏覽器自動化工具走同一條底層路徑）送出的滑鼠點擊，同一顆按鈕幾乎立刻生效。結論：YouTube 的略過按鈕會檢查這個點擊是不是「可信任的使用者操作」，網頁 JavaScript 模擬出來的點擊不算數，只有透過 `chrome.debugger` 這種底層 API 才能發出算數的點擊——這是平台本身的限制，不是選錯 class name 或邏輯寫錯的問題。

## 檔案

- `manifest.json` — 擴充功能設定；`content_scripts` 自動套用到 `youtube.com`，`background.service_worker` 指到 `background.js`，`permissions` 含 `debugger`
- `content.js` — 只負責偵測「略過廣告」按鈕的位置（多組 class 選取器 + aria-label/文字備援），偵測到後把座標訊息傳給 background，不再自己呼叫 `.click()`
- `background.js` — 收到座標後透過 `chrome.debugger` 的 `Input.dispatchMouseEvent` 送出真正算數的點擊；管理每個分頁的 debugger 連線生命週期（附加/中斷）

## 已知狀況

- 這台電腦的 Chrome 已經裝了另一個會攔截 YouTube 廣告的擴充功能（連廣告的網路請求都完全沒發出），所以大部分測試影片根本看不到廣告；後來改搜尋新聞直播/預告片才成功撈到幾次真實廣告來測試。
- 如果同一個分頁上還開著 Chrome DevTools，`chrome.debugger.attach` 會失敗（一個分頁同時間只能被一個偵錯工具附加），這種情況下這次的略過會跳過，下次輪詢會自動重試。
