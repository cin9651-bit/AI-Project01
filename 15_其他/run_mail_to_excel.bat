@echo off
setlocal
cd /d "%~dp0"

set /p START_DATE=起始日期 (YYYY-MM-DD):
set /p END_DATE=結束日期 (YYYY-MM-DD):

echo.
echo 背景匯出中，完成後會跳出 Windows 通知，這個視窗可以直接關掉。
start "" pythonw mail_to_excel.py %START_DATE% %END_DATE%

exit
