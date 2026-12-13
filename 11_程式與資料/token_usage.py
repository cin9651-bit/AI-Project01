#!/usr/bin/env python3
"""
本機 token 用量追蹤工具

原理:Claude Code 每個 session 的對話記錄存在
~/.claude/projects/<專案>/<session_id>.jsonl,每一輪 assistant 回覆
都帶有 usage 欄位(input_tokens / cache_creation_input_tokens /
cache_read_input_tokens / output_tokens)。這支工具讀取目前 session
的 jsonl,加總算出「有效 token 數」,再用一個校準點(某個時間點使用者
回報的剩餘 %)換算回推 5 小時額度上限,之後就能自己算出每次任務消耗
掉多少 %,不用每次都問使用者。

注意:這是本機估算,並非 Anthropic 官方數字。5 小時額度重置的確切
時間點無法得知,如果 session 跨越重置點,估算會失準——這時候請使用者
重新告知一次目前實際 % ,執行 calibrate 校正。

用法:
    # 校正基準點(使用者從 /cost 或用量畫面回報「目前剩餘 82%」時執行)
    python3 token_usage.py calibrate 82

    # 任務開始前,記錄快照
    python3 token_usage.py snapshot > /tmp/before.txt

    # 任務結束後,計算這次任務消耗多少 %,並寫入記錄檔
    python3 token_usage.py log --before $(cat /tmp/before.txt) --label "260713_sup 轉錄工作流"
"""
import sys
import json
import argparse
from pathlib import Path
from datetime import datetime

CLAUDE_PROJECTS_DIR = Path.home() / ".claude" / "projects"
CALIBRATION_FILE = Path(__file__).resolve().parent / ".token_calibration.json"
LOG_FILE = Path(__file__).resolve().parent / "輸出" / "token使用記錄.md"

# cache_read 依 Anthropic 定價約是新輸入 token 的 1/10,用這個權重換算
# 「有效 token」,讓估算的 % 比較貼近實際計費/額度消耗。
CACHE_READ_WEIGHT = 0.1

def find_current_session_jsonl() -> Path:
    """找目前這個專案資料夾底下,最近修改的 session jsonl"""
    candidates = []
    for proj_dir in CLAUDE_PROJECTS_DIR.iterdir():
        if not proj_dir.is_dir():
            continue
        candidates.extend(proj_dir.glob("*.jsonl"))
    if not candidates:
        raise FileNotFoundError("找不到任何 session jsonl")
    return max(candidates, key=lambda p: p.stat().st_mtime)

def cumulative_effective_tokens(jsonl_path: Path) -> float:
    total = 0.0
    with open(jsonl_path, "r") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            usage = obj.get("message", {}).get("usage")
            if not usage:
                continue
            total += usage.get("input_tokens", 0)
            total += usage.get("cache_creation_input_tokens", 0)
            total += usage.get("output_tokens", 0)
            total += usage.get("cache_read_input_tokens", 0) * CACHE_READ_WEIGHT
    return total

def cmd_calibrate(pct_remaining: float):
    jsonl_path = find_current_session_jsonl()
    tokens = cumulative_effective_tokens(jsonl_path)
    used_fraction = 1 - (pct_remaining / 100)
    if used_fraction <= 0:
        print("剩餘 % 不能是 100,無法換算額度上限(除以零)")
        sys.exit(1)
    total_quota = tokens / used_fraction
    data = {
        "calibrated_at": datetime.now().isoformat(),
        "session_jsonl": str(jsonl_path),
        "cumulative_effective_tokens_at_calibration": tokens,
        "pct_remaining_at_calibration": pct_remaining,
        "implied_total_quota_effective_tokens": total_quota,
    }
    CALIBRATION_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    print(f"校正完成。目前累積有效 token: {tokens:.0f}")
    print(f"回推 5 小時額度上限(估算): {total_quota:.0f} 有效 token")

def cmd_snapshot():
    jsonl_path = find_current_session_jsonl()
    tokens = cumulative_effective_tokens(jsonl_path)
    print(f"{tokens:.0f}")

def cmd_log(before: float, label: str):
    if not CALIBRATION_FILE.exists():
        print("尚未校正,請先執行: python3 token_usage.py calibrate <目前剩餘%>")
        sys.exit(1)
    calib = json.loads(CALIBRATION_FILE.read_text())
    total_quota = calib["implied_total_quota_effective_tokens"]

    jsonl_path = find_current_session_jsonl()
    after = cumulative_effective_tokens(jsonl_path)
    delta = after - before
    delta_pct = delta / total_quota * 100

    # 從校正基準點推算「現在」剩餘 %(僅供參考,可能因額度重置而失準)
    calib_tokens = calib["cumulative_effective_tokens_at_calibration"]
    calib_pct_remaining = calib["pct_remaining_at_calibration"]
    used_since_calib = after - calib_tokens
    pct_used_since_calib = used_since_calib / total_quota * 100
    est_pct_remaining_now = calib_pct_remaining - pct_used_since_calib

    LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
    is_new = not LOG_FILE.exists()
    with open(LOG_FILE, "a") as f:
        if is_new:
            f.write("# Token 用量記錄(本機估算,非官方數字)\n\n")
            f.write(f"> 校正基準:{calib['calibrated_at']},當時回報剩餘 {calib_pct_remaining}%,回推額度上限約 {total_quota:.0f} 有效 token。\n")
            f.write("> cache_read token 以 0.1 權重折算,盡量貼近實際計費。若額度中途重置,數字會失準,需要重新 calibrate。\n\n")
            f.write("| 時間 | 項目 | 消耗 token(估) | 消耗 %(估) | 執行後剩餘 %(估) |\n")
            f.write("|---|---|---|---|---|\n")
        f.write(
            f"| {datetime.now().strftime('%Y-%m-%d %H:%M')} | {label} | "
            f"{delta:.0f} | {delta_pct:.2f}% | {est_pct_remaining_now:.1f}% |\n"
        )

    print(f"本次消耗約 {delta:.0f} 有效 token,約佔 5 小時額度的 {delta_pct:.2f}%")
    print(f"推算目前剩餘約 {est_pct_remaining_now:.1f}%")
    print(f"已寫入 {LOG_FILE}")

def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_cal = sub.add_parser("calibrate")
    p_cal.add_argument("pct_remaining", type=float)

    sub.add_parser("snapshot")

    p_log = sub.add_parser("log")
    p_log.add_argument("--before", type=float, required=True)
    p_log.add_argument("--label", type=str, required=True)

    args = parser.parse_args()
    if args.cmd == "calibrate":
        cmd_calibrate(args.pct_remaining)
    elif args.cmd == "snapshot":
        cmd_snapshot()
    elif args.cmd == "log":
        cmd_log(args.before, args.label)

if __name__ == "__main__":
    main()
