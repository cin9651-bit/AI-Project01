#!/bin/bash
# 雙擊「啟動摘要伺服器.app」會執行這支：把本機摘要伺服器丟到背景常駐執行。
# 伺服器要一直開著，瀏覽 YouTube 時擴充功能才叫得到它；這個視窗跳出通知後可以直接關閉。
cd "$(dirname "$0")"

LOGFILE="/tmp/youtube_quick_summary_server.log"

# 不寫 __pycache__:這個資料夾同時是 Chrome 擴充功能的根目錄,Chrome 會拒絕載入
# 含有 "_" 開頭檔案/資料夾的擴充功能(視為系統保留名稱),__pycache__ 產生就會炸掉。
export PYTHONDONTWRITEBYTECODE=1

nohup python3 "./.local_server.py" >> "$LOGFILE" 2>&1 &
disown

sleep 1.5

if curl -s -o /dev/null -w "" http://127.0.0.1:8765/health 2>/dev/null; then
    osascript -e 'display notification "本機摘要伺服器已啟動(port 8765)，現在可以到 YouTube 影片頁面用「🧩 整理重點」按鈕了" with title "YouTube 重點摘要" sound name "Ping"' 2>/dev/null
    echo "伺服器已啟動：http://127.0.0.1:8765"
else
    osascript -e 'display notification "伺服器啟動失敗，請查看 /tmp/youtube_quick_summary_server.log" with title "YouTube 重點摘要"' 2>/dev/null
    echo "啟動失敗，log 檔：$LOGFILE"
fi

echo "這個視窗現在可以直接關閉，伺服器會繼續在背景跑。"
sleep 3
