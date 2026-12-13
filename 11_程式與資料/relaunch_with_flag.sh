#!/bin/bash
# 「完整關閉 Chrome → 用 --silent-debugger-extension-api 旗標重開」的共用邏輯。
# 兩個地方會呼叫這支:
#   1. .啟動Chrome_隱藏偵錯提示.command (使用者手動點擊的路徑)
#   2. native_host.py (擴充功能在 Chrome 冷啟動時自動偵測到沒帶旗標，
#      自己觸發的路徑)
# 只寫一份是為了讓兩條路徑的行為保證一致，不會之後改一邊忘了改另一邊。

FLAG="--silent-debugger-extension-api"

osascript -e 'quit app "Google Chrome"' 2>/dev/null

# 等 Chrome 行程真的結束，最多等 10 秒，避免舊行程還沒退乾淨就重開
for i in $(seq 1 20); do
  if ! pgrep -x "Google Chrome" > /dev/null; then
    break
  fi
  sleep 0.5
done

open -n -a "Google Chrome" --args "$FLAG"
