"""在 Windows 上把 資料夾自動整理.py 打包成單一 .exe（由 雙擊打包Windows版.bat 呼叫）。"""
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
env = here / "build_env"
py = env / "Scripts" / "python.exe"

if not py.exists():
    print("建立打包用環境…")
    subprocess.check_call([sys.executable, "-m", "venv", str(env)])
print("安裝打包工具（第一次需要幾分鐘）…")
subprocess.check_call([str(py), "-m", "pip", "install", "-q", "--upgrade", "pip", "pyinstaller", "openpyxl"])

print("打包中…")
subprocess.check_call([
    str(py), "-m", "PyInstaller", "--noconfirm", "--onefile", "--windowed",
    "--name", "資料夾自動整理",
    "--add-data", f"{here / 'rules.json'};.",
    "--distpath", str(here / "build" / "dist"),
    "--workpath", str(here / "build" / "work"),
    "--specpath", str(here / "build"),
    str(here / "資料夾自動整理.py"),
])
exe = here / "build" / "dist" / "資料夾自動整理.exe"
target = here / "資料夾自動整理.exe"
shutil.copy(exe, target)
print(f"\n完成！之後直接雙擊：{target}")
print("（這個 .exe 可以單獨複製到任何 Windows 電腦使用，不需要裝 Python）")
