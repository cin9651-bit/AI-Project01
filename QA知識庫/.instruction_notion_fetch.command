#!/bin/bash
# 雙擊這個檔案：跳出視窗輸入 Notion 頁面網址，抓好內容放進Instruction待處理資料夾。
# 免費版——不呼叫任何AI服務。抓完之後回 Claude Code 對話跟 Claude 說
# 「把這個轉成Instruction文件」，由 Claude 用你的訂閱額度判斷章節結構、產出Word，
# 不額外花錢。
cd "$(dirname "$0")"

URL=$(osascript -e 'text returned of (display dialog "貼上 Notion 頁面網址：" default answer "" with title "Notion 抓取 → Instruction文件待處理" buttons {"取消","開始"} default button "開始")' 2>/dev/null)

if [ -z "$URL" ]; then
    exit 0
fi

LOGFILE="/tmp/instruction_notion_fetch_$(date +%s).log"

osascript -e 'display notification "已開始抓取，完成後會再通知，這個視窗現在可以關閉" with title "Notion 抓取 → Instruction文件待處理" sound name "Ping"' 2>/dev/null

nohup "../Outlook信件彙整/.venv_mail_to_excel/bin/python3" "./.instruction_notion_fetch.py" "$URL" > "$LOGFILE" 2>&1 &
disown

echo "已在背景開始執行："
echo "$URL"
echo ""
echo "log 檔：$LOGFILE"
echo "完成後會跳系統通知，之後回 Claude Code 說「把這個轉成Instruction文件」即可。"
sleep 3
