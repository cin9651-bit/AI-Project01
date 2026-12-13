#!/bin/bash
# 雙擊這個檔案：跳出視窗輸入日期，抓一整天Outlook信件、依主旨串分組放進待處理資料夾。
# 免費版——不呼叫任何AI服務。一整天信件量可能上百封，逐封抓內文需要時間(實測215封約
# 13分鐘)，會丟到背景執行，完成後跳系統通知，這個視窗現在可以直接關閉。
# 抓完之後回 Claude Code 對話跟 Claude 說「處理待處理資料夾」，由 Claude 用你的訂閱
# 額度做Q&A轉換，不額外花錢。
cd "$(dirname "$0")"

DATE=$(osascript -e 'text returned of (display dialog "輸入日期 (YYYY-MM-DD)：" default answer "" with title "Mail 抓取 → Q&A 待處理" buttons {"取消","開始"} default button "開始")' 2>/dev/null)

if [ -z "$DATE" ]; then
    exit 0
fi

LOGFILE="/tmp/qa_mail_fetch_$(date +%s).log"

osascript -e 'display notification "已開始抓取，這一步可能要幾分鐘，完成後會再通知，這個視窗現在可以關閉" with title "Mail 抓取 → Q&A 待處理" sound name "Ping"' 2>/dev/null

nohup "../Outlook信件彙整/.venv_mail_to_excel/bin/python3" "./.qa_mail_fetch.py" "$DATE" > "$LOGFILE" 2>&1 &
disown

echo "已在背景開始執行："
echo "$DATE"
echo ""
echo "log 檔：$LOGFILE"
echo "完成後會跳系統通知，之後回 Claude Code 說「處理待處理資料夾」即可。"
sleep 3
