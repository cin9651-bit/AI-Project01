#!/bin/bash
# 雙擊這個檔案：跳出視窗輸入 Notion 頁面網址，丟到背景執行，完成後用系統通知告知。
# 這個視窗跳出通知後就可以直接關閉，不用等著看。
cd "$(dirname "$0")"

URL=$(osascript -e 'text returned of (display dialog "貼上 Notion 頁面網址：" default answer "" with title "Notion 轉 Markdown" buttons {"取消","開始"} default button "開始")' 2>/dev/null)

if [ -z "$URL" ]; then
    exit 0
fi

LOGFILE="/tmp/notion_to_markdown_$(date +%s).log"

osascript -e 'display notification "已開始抓取與轉換，完成後會再通知，這個視窗現在可以關閉" with title "Notion 轉 Markdown" sound name "Ping"' 2>/dev/null

nohup python3 "./.notion_to_markdown.py" "$URL" > "$LOGFILE" 2>&1 &
disown

echo "已在背景開始執行："
echo "$URL"
echo ""
echo "log 檔：$LOGFILE"
echo "完成後會跳系統通知，這個視窗現在可以直接關閉。"
sleep 3
