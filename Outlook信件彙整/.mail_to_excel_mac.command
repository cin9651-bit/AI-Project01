#!/bin/bash
# 雙擊這個檔案：跳出視窗輸入起始/結束日期，丟到背景執行，完成後用系統通知告知。
# 這個視窗跳出通知後就可以直接關閉，不用等著看。
cd "$(dirname "$0")"

START_DATE=$(osascript -e 'text returned of (display dialog "起始日期 (YYYY-MM-DD)：" default answer "" with title "Outlook 信件彙整" buttons {"取消","下一步"} default button "下一步")' 2>/dev/null)
if [ -z "$START_DATE" ]; then
    exit 0
fi

END_DATE=$(osascript -e 'text returned of (display dialog "結束日期 (YYYY-MM-DD)：" default answer "" with title "Outlook 信件彙整" buttons {"取消","開始"} default button "開始")' 2>/dev/null)
if [ -z "$END_DATE" ]; then
    exit 0
fi

LOGFILE="/tmp/mail_to_excel_mac_$(date +%s).log"

osascript -e 'display notification "已開始掃描 Outlook 信件，完成後會再通知，這個視窗現在可以關閉" with title "Outlook 信件彙整" sound name "Ping"' 2>/dev/null

nohup ".venv_mail_to_excel/bin/python3" "./.mail_to_excel_mac.py" "$START_DATE" "$END_DATE" > "$LOGFILE" 2>&1 &
disown

echo "已在背景開始執行："
echo "日期區間：$START_DATE ~ $END_DATE"
echo ""
echo "log 檔：$LOGFILE"
echo "完成後會跳系統通知，這個視窗現在可以直接關閉。"
sleep 3
