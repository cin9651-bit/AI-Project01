# YouTube 自動略過廣告

Chrome 擴充功能（Manifest V3）。安裝後不需要手動點開，只要在瀏覽 `youtube.com` 的任何頁面，就會自動開始監看：一旦畫面上出現「略過廣告」按鈕（或廣告橫幅的關閉按鈕），就自動幫你點掉。不能略過的廣告（例如強制的短秒數前導廣告）不會處理，會照樣播完。

## ⚠️ 會有一條常駐的「正在偵錯」提示列

v2 改用 `chrome.debugger` API 送出點擊（原因見下方「為什麼要用這麼重的做法」）。Chrome 的安全機制規定：只要擴充功能用了這個 API，該分頁最上方就會**強制常駐顯示**一條「"YouTube 自動略過廣告" 已開始偵錯這個瀏覽器」的通知列，沒辦法用擴充功能程式碼關掉或隱藏，只要那個分頁還開著就會一直在。這是 Chrome 刻意設計、防止擴充功能偷偷操控分頁的安全機制，不是 bug。

**目前的因應方式**：資料夾裡的 `啟動Chrome(隱藏偵錯提示).app`（雙擊開啟）會用 `--silent-debugger-extension-api` 這個啟動旗標開 Chrome——這旗標本來是給自動化測試用的，理論上能讓 Chrome 不顯示這條提示列。**已知這個方法效果不穩定**：曾經一次手動測試提示列真的消失了，但後續測試（包含直接用 `ps` 確認 Chrome 行程確實帶著這個旗標在跑）提示列依然出現。這旗標本身從 Chrome 77 左右就已經在官方文件上標記過期，現代 Chrome 底層可能已經拿掉了對應的實作，所以不保證每次都有效。如果點了這個 `.app` 提示列還是在，目前沒有更好的解法——只能接受它存在，略過廣告的核心功能不受影響。

## 安裝方式（本機未封裝擴充功能）

1. Chrome 網址列輸入 `chrome://extensions`
2. 右上角打開「開發人員模式」
3. 點「載入未封裝項目」→ 選取這個資料夾（`youtube_auto_skip_ads`）
4. 完成，之後開 YouTube 就會自動生效

**如果是升級舊版本**（之前已經裝過）：改了 `manifest.json` 就要回到 `chrome://extensions` 點這個擴充功能卡片上的「重新載入」圖示，光是重新整理 YouTube 分頁沒用。

**日常開 Chrome 建議用 `啟動Chrome(隱藏偵錯提示).app`**（見上一節），而不是 Dock 上原本的 Chrome 圖示——即使提示列隱藏效果不保證，用這個至少不會比較差。

## 為什麼要用這麼重的做法

v1 單純用 `el.click()` 模擬點擊，實測完全沒用：在真實廣告上連續點擊「略過」按鈕 7、8 次（試過純 `click()`、也試過完整模擬 `pointerdown → mousedown → pointerup → mouseup → click` 整套滑鼠事件），廣告該播多久還是多久，跟完全不點沒有差別。但改成透過 Chrome 的自動化協定（跟瀏覽器自動化工具走同一條底層路徑）送出的滑鼠點擊，同一顆按鈕幾乎立刻生效。結論：YouTube 的略過按鈕會檢查這個點擊是不是「可信任的使用者操作」，網頁 JavaScript 模擬出來的點擊不算數，只有透過 `chrome.debugger` 這種底層 API 才能發出算數的點擊——這是平台本身的限制，不是選錯 class name 或邏輯寫錯的問題。

## 檔案

- `manifest.json` — 擴充功能設定；`content_scripts` 自動套用到 `youtube.com`，`background.service_worker` 指到 `background.js`，`permissions` 含 `debugger`
- `content.js` — 只負責偵測「略過廣告」按鈕的位置（多組 class 選取器 + aria-label/文字備援），偵測到後把座標訊息傳給 background，不自己呼叫 `.click()`
- `background.js` — 收到座標後透過 `chrome.debugger` 的 `Input.dispatchMouseEvent` 送出真正算數的點擊；管理每個分頁的 debugger 連線生命週期（附加/中斷）
- `.啟動Chrome_隱藏偵錯提示.command` — 隱藏檔（檔名開頭 `.`），實際邏輯所在：檢查 Chrome 有沒有已經帶著 `--silent-debugger-extension-api` 在跑，有的話只是把它帶到前景（不打斷），沒有的話呼叫 `relaunch_with_flag.sh` 付一次性的「完整關閉 Chrome → 帶旗標重開」代價
- `relaunch_with_flag.sh` — 「完整關閉 Chrome → 帶旗標重開」的邏輯，被 `.command` 呼叫
- `啟動Chrome(隱藏偵錯提示).app` — 雙擊入口，內部只是找到同資料夾的 `.command` 並執行它（用 AppleScript／`osacompile` 包成的 app，見下方「如何在新電腦上重建」）

## 已知狀況

- 這台電腦的 Chrome 已經裝了另一個會攔截 YouTube 廣告的擴充功能（連廣告的網路請求都完全沒發出），所以大部分測試影片根本看不到廣告；後來改搜尋新聞直播/預告片才成功撈到幾次真實廣告來測試。
- 如果同一個分頁上還開著 Chrome DevTools，`chrome.debugger.attach` 會失敗（一個分頁同時間只能被一個偵錯工具附加），這種情況下這次的略過會跳過，下次輪詢會自動重試。
- 隱藏提示列的旗標法效果不穩定，見上方說明。曾經走過另一條路（native messaging host 讓擴充功能在 Chrome 啟動時自我偵測、自動觸發關閉重開）——已經拿掉，因為旗標本身效果就不保證，自動化再多也沒用；如果之後真的要徹底解決提示列，唯一剩下的方向是放棄 `chrome.debugger`，改用 native messaging host + macOS 真正的 OS 層級滑鼠事件在螢幕座標上點擊，工程量大很多（要換算視窗位置/Retina 縮放、申請 Accessibility 權限），目前沒有做。

## 如何在新電腦上重建

1. 把 `manifest.json`、`content.js`、`background.js`、`.啟動Chrome_隱藏偵錯提示.command`、`relaunch_with_flag.sh` 五個檔案的內容複製到新電腦同一個資料夾裡（檔名、副檔名都要一致，`.command` 開頭的 `.` 不能漏）。
2. `chmod +x` 兩個腳本：
   ```bash
   chmod +x ".啟動Chrome_隱藏偵錯提示.command" "relaunch_with_flag.sh"
   ```
3. 重建 `啟動Chrome(隱藏偵錯提示).app`（雙擊入口）：新建一個純文字檔 `launcher.applescript`，內容如下，然後執行 `osacompile -o "啟動Chrome(隱藏偵錯提示).app" launcher.applescript`：
   ```applescript
   set appPath to POSIX path of (path to me)
   set appParent to do shell script "dirname " & quoted form of appPath
   do shell script quoted form of (appParent & "/.啟動Chrome_隱藏偵錯提示.command")
   ```
4. Chrome 裡 `chrome://extensions` → 開發人員模式 → 載入未封裝項目 → 選這個資料夾，完成。
