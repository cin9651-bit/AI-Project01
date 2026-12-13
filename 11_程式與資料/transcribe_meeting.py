#!/usr/bin/env python3
"""
會議錄音轉逐字稿工具(本機執行,不上傳雲端)

用法:
    ./transcribe_meeting.py 輸入/檔名.m4a
    (或 python3 transcribe_meeting.py 輸入/檔名.m4a)

會在 未整理/ 資料夾產生:
    <檔名>_逐字稿_clean.txt  — 過濾掉幻覺/雜訊片段後的逐字稿(拿這份去整理會議記錄)
    <檔名>_逐字稿_full.txt   — 完整逐字稿,幻覺片段有標記,供覆核用

首次使用需先安裝(僅需一次):
    python3 -m venv .venv_whisper
    .venv_whisper/bin/pip install -q mlx-whisper
"""
import sys
import re
import json
from pathlib import Path

def _add_venv_site_packages():
    """讓腳本用任何 python3 直接執行都找得到 .venv_whisper 裡裝的套件,不用手動指定該 venv 的直譯器路徑"""
    venv_lib = Path(__file__).resolve().parent / ".venv_whisper" / "lib"
    if not venv_lib.exists():
        return
    for py_dir in venv_lib.glob("python3.*"):
        site_packages = py_dir / "site-packages"
        if site_packages.exists() and str(site_packages) not in sys.path:
            sys.path.insert(0, str(site_packages))

_add_venv_site_packages()

# Whisper 對靜音/雜訊常見的罐頭幻覺句(多語言,持續發現可持續擴充)
KNOWN_HALLUCINATIONS = [
    "谢谢大家", "謝謝大家", "谢谢观看", "謝謝觀看",
    "请不吝点赞", "訂閱", "转发", "打赏支持明镜与点点栏目",
    "中文字幕志愿者", "字幕志愿者", "字幕由", "提供字幕",
    "ご視聴ありがとうございました", "ご視聴いただき",
    "法定人數不足",
]

def is_repetition(text: str, min_repeat: int = 6) -> bool:
    """偵測『我是我是我是...』『這邊這邊這邊...』這類短片段瘋狂重複的幻覺"""
    stripped = text.strip()
    if len(stripped) < min_repeat:
        return False
    for unit_len in range(1, 9):
        if len(stripped) < unit_len * min_repeat:
            continue
        unit = stripped[:unit_len]
        pattern = unit * (len(stripped) // unit_len)
        if stripped.startswith(pattern) and len(pattern) >= unit_len * min_repeat:
            return True
    return False

def is_hallucination(text: str, no_speech_prob: float) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    if no_speech_prob is not None and no_speech_prob > 0.6:
        return True
    for phrase in KNOWN_HALLUCINATIONS:
        if phrase in stripped:
            return True
    if is_repetition(stripped):
        return True
    return False

def fmt_ts(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"

def main():
    if len(sys.argv) < 2:
        print("用法: ./transcribe_meeting.py <音檔路徑> [輸出資料夾]")
        sys.exit(1)

    audio_path = Path(sys.argv[1]).resolve()
    if not audio_path.exists():
        print(f"找不到檔案: {audio_path}")
        sys.exit(1)

    project_root = Path(__file__).resolve().parent
    out_dir = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else project_root / "未整理"
    out_dir.mkdir(parents=True, exist_ok=True)

    import mlx_whisper

    print(f"轉錄中: {audio_path.name} ...")
    result = mlx_whisper.transcribe(
        str(audio_path),
        path_or_hf_repo="mlx-community/whisper-large-v3-turbo",
        language="zh",
        condition_on_previous_text=False,
        hallucination_silence_threshold=2.0,
        verbose=False,
    )

    segments = result["segments"]
    stem = audio_path.stem
    full_path = out_dir / f"{stem}_逐字稿_full.txt"
    clean_path = out_dir / f"{stem}_逐字稿_clean.txt"

    excluded = 0
    with open(full_path, "w") as f_full, open(clean_path, "w") as f_clean:
        for seg in segments:
            ts = fmt_ts(seg["start"])
            text = seg["text"].strip()
            no_speech = seg.get("no_speech_prob", 0.0)
            hallucinated = is_hallucination(text, no_speech)
            tag = "[疑似幻覺] " if hallucinated else ""
            f_full.write(f"[{ts}] {tag}{text}\n")
            if not hallucinated:
                f_clean.write(f"[{ts}] {text}\n")
            else:
                excluded += 1

    total = len(segments)
    print(f"完成,共 {total} 個片段,排除疑似幻覺/雜訊 {excluded} 個。")
    print(f"完整逐字稿: {full_path}")
    print(f"過濾後逐字稿(用來整理會議記錄): {clean_path}")

if __name__ == "__main__":
    main()
