#!/bin/bash
# 手動備用入口。正式的自動化路徑已經改成:擴充功能在 chrome.runtime.onStartup
# 透過 native_host.py 自己偵測有沒有帶旗標、沒有就自己觸發重開(見
# background.js + native_host.py + relaunch_with_flag.sh),不再需要點這支。
#
# 留著這支是給「native host 沒裝好/壞掉」時的手動救援用,行為維持原本邏輯:
# 先檢查 Chrome 是不是已經帶著旗標在跑,是的話只是把它帶到前景(不打斷),
# 不是的話才呼叫共用的 relaunch_with_flag.sh 付一次性的關閉重開代價。

FLAG="--silent-debugger-extension-api"
MAIN_PID=$(pgrep -x "Google Chrome" | head -1)

if [ -n "$MAIN_PID" ] && ps -ww -p "$MAIN_PID" -o command= | grep -q -- "$FLAG"; then
  open -a "Google Chrome"
  exit 0
fi

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$DIR/relaunch_with_flag.sh"
