@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

where py >nul 2>nul && (set "PY=py -3" & goto build)
where python >nul 2>nul && (python -c "import sys" >nul 2>nul) && (set "PY=python" & goto build)

echo Python not found. Installing Python 3.12 with winget...
winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
if errorlevel 1 (
  echo.
  echo Auto install failed. Please install Python from https://www.python.org/downloads/
  echo ^(check "Add python.exe to PATH"^), then double-click this file again.
  pause
  exit /b 1
)
echo.
echo Python installed. Please close this window and double-click this file again.
pause
exit /b 0

:build
%PY% build_windows.py
if errorlevel 1 (
  echo.
  echo Build failed. Please take a screenshot of this window.
)
pause
