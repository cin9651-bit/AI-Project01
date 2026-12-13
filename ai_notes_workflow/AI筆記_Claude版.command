#!/bin/bash
# 雙擊這個檔案就會在 Terminal 裡執行 ai_notes_claude.py（Claude API 版）
cd "$(dirname "$0")"

echo "=== AI筆記工作流（Claude API 版）==="
echo ""

if [ ! -f ".env" ]; then
    echo "⚠️ 找不到 .env，請先照 README.md「二、安裝」步驟建立 .env 並填入 NOTION_TOKEN"
    echo ""
    read -n 1 -s -r -p "按任意鍵關閉視窗..."
    exit 1
fi

if [ ! -x ".venv/bin/python3" ]; then
    echo "第一次執行，建立虛擬環境並安裝相依套件中..."
    python3 -m venv .venv
    ".venv/bin/pip" install --quiet -r requirements.txt
    echo ""
fi

".venv/bin/python3" ai_notes_claude.py
exit_code=$?

# 保底通知：萬一連 Python 都啟動不了（例如虛擬環境壞掉），Python 自己的
# 通知程式碼根本沒機會執行，這裡在 shell 層再補一道，確保不管怎麼掛都會通知。
if [ $exit_code -ne 0 ]; then
    osascript -e 'display notification "程式異常結束（結束碼 '"$exit_code"'），請查看視窗內容" with title "AI筆記工作流（Claude）" sound name "Ping"' 2>/dev/null
fi

echo ""
read -n 1 -s -r -p "執行完畢，按任意鍵關閉視窗..."
