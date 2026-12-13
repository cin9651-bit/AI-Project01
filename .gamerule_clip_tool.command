#!/bin/bash
# 雙擊這個檔案：依序跳出視窗輸入網址/集數/片段數/每段時間範圍，丟到背景執行，完成後用系統通知告知。
# 這個視窗跳出通知後就可以直接關閉，不用等著看。
cd "$(dirname "$0")"

TITLE="遊戲的法則片段擷取"

ask() {
    osascript -e "text returned of (display dialog \"$1\" default answer \"$2\" with title \"$TITLE\" buttons {\"取消\",\"下一步\"} default button \"下一步\")" 2>/dev/null
}

URL=$(ask "貼上影片網址（透過 yt-dlp 下載，不限 Bilibili，可含分P參數）：" "")
if [ -z "$URL" ]; then exit 0; fi

LABEL=$(ask "要用什麼命名？（例如 S1E03 會自動加「遊戲的法則」字首；其他文字則直接照輸入命名，不加字首）：" "")
if [ -z "$LABEL" ]; then exit 0; fi

COUNT=$(ask "要擷取幾段片段？（輸入數字）：" "1")
if [ -z "$COUNT" ]; then exit 0; fi
if ! [[ "$COUNT" =~ ^[0-9]+$ ]] || [ "$COUNT" -lt 1 ]; then
    osascript -e "display alert \"$TITLE\" message \"片段數必須是正整數\"" 2>/dev/null
    exit 1
fi

RANGES=()
for ((i = 1; i <= COUNT; i++)); do
    R=$(ask "第 $i 段時間範圍（格式 開始~結束，例如 0:08:17~0:10:50）：" "")
    if [ -z "$R" ]; then exit 0; fi
    RANGES+=("$R")
done

LOGFILE="/tmp/gamerule_clip_$(date +%s).log"

osascript -e "display notification \"已開始下載與切片，完成後會再通知，這個視窗現在可以關閉\" with title \"$TITLE\" sound name \"Ping\"" 2>/dev/null

nohup "./.gamerule_clip_tool.py" "$URL" "$LABEL" "${RANGES[@]}" > "$LOGFILE" 2>&1 &
disown

echo "已在背景開始執行："
echo "網址：$URL"
echo "命名：$LABEL"
echo "片段數：$COUNT"
echo ""
echo "log 檔：$LOGFILE"
echo "完成後會跳系統通知，這個視窗現在可以直接關閉。"
sleep 3
