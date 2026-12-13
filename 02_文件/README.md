# 🎵 猜歌王

參考桌遊《猜歌王》做的派對猜歌遊戲，一台手機當主控播放歌曲片段，其他人搶答，主控手動記分。可以自己用 YouTube 連結建立歌單，設定完之後支援離線播放（適合派對現場網路不穩）。

因為這台電腦沒有 Android 開發環境，這是做成**網頁 App（PWA）**，手機瀏覽器開網址、加入主畫面後就跟一般 App 一樣使用。

---

## 一、前置安裝（只需做一次）

```bash
# 1. 安裝 ffmpeg（抓歌轉檔用）
brew install ffmpeg

# 2. 安裝 yt-dlp（抓 YouTube 音軌用）
pip3 install -r app/scripts/requirements.txt

# 3. 安裝網頁 App 的相依套件
cd app
npm install
```

## 二、加歌到歌曲庫

在專案根目錄執行（不是在 app/ 裡）：

```bash
python3 app/scripts/fetch_song.py "<YouTube 網址>" "顯示的歌名（可省略）"
```

例如：

```bash
python3 app/scripts/fetch_song.py "https://www.youtube.com/watch?v=xxxxxxxx" "告白氣球"
```

執行後會把 mp3 存到 `app/public/songs/`，並自動更新 `app/public/songs/catalog.json`。重複執行可以一直加歌。

也可以整個 YouTube 播放清單一次加入：

```bash
python3 app/scripts/fetch_playlist.py "<YouTube 播放清單網址>"
```

加歌時系統會**自動嘗試**從 YouTube 影片標題判斷歌名／歌手（例如把「Artist - Title (Official MV)」拆成歌名和歌手），存進歌曲庫。這只是猜測，不一定準，可以在 App 的設定畫面直接手動修改。如果想針對已經加過的舊歌重新跑一次判斷（例如程式改進後想重新套用），執行：

```bash
python3 app/scripts/retag_catalog.py
```

> 僅供自己／朋友小圈非公開使用，請勿散布下載到的音檔。

## 三、啟動網頁 App

```bash
cd app
npm run dev
```

終端機會印出類似：

```
Local:   https://localhost:5173/
Network: https://192.168.50.36:5173/
```

## 四、手機安裝成 App

1. 手機和這台電腦連**同一個 wifi**
2. 手機瀏覽器（Chrome）開啟終端機印出的 `Network` 網址，例如 `https://192.168.50.36:5173/`
   （這台電腦目前的區網 IP 是 `192.168.50.36`，如果換了網路要看終端機重新印出的網址）
3. 會跳出「不安全的連線」警告（因為是自簽憑證），點「進階」→「繼續前往」即可，這是自己家裡網路，安全無虞
4. 進入遊戲後，先選歌單、按「開始遊戲」讓它把歌曲快取完（有進度條），這一步務必在還有網路時做完
5. 瀏覽器選單點「加入主畫面」／「安裝應用程式」
6. 之後就能直接從手機主畫面圖示開啟，開飛航模式也能正常遊玩已快取的歌單

## 五、玩法

1. **設定畫面**：
   - 選一個既有歌單，或用「年代」「性別」篩選歌曲庫、勾選（可「全選」）建立新歌單
   - 每首歌旁邊可以直接修改歌名／歌手／年代／性別（系統加歌時會先自動猜一次，猜不準可以在這裡改）
   - 設定播放起始點（隨機開始 / 從頭開始）、輸入隊伍名稱
2. **開始遊戲**：播放整首歌（不會自動停），有暫停／繼續／重播，還有可拖曳的進度條
3. **猜歌**：三個欄位（歌名／歌手／年代）各自可以「顯示」「隱藏」，也可以打字猜答案按「確認答案」，系統會顯示每項猜對/猜錯，並公布正確答案
4. **計分**：隨時可以幫任一隊「＋1 分」或「－1 分」（修正誤按）
5. **下一首**，直到歌單播完，顯示最終排行榜，可以「同一批隊伍再玩一次」或「換歌單」

---

## 專案結構

```
app/              網頁 App（Vite + PWA）
  public/songs/   歌曲庫（mp3 + catalog.json，由 scripts/fetch_song.py 產生）
  scripts/        抓歌／整理歌曲庫的專屬工具（fetch_song.py、fetch_playlist.py、retag_catalog.py）
  src/
```
