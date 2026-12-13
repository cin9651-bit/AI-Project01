#!/usr/bin/env python3
"""資料夾自動整理：只動使用者指定的資料夾，依 rules.json 歸類成「項次_分類/分頁/檔案」。

用法：
  .organize.py plan <資料夾> --mode top|all --preview <輸出.xlsx>   只預覽，不動任何檔案
  .organize.py run  <資料夾> --mode top|all                         實際搬移，寫紀錄與 整理目錄.xlsx
  .organize.py undo <資料夾>                                        復原最近一次整理
輸出最後一行是 JSON 摘要，給 .app 顯示用。
"""
import argparse
import json
import os
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
RULES = json.loads((HERE / "rules.json").read_text(encoding="utf-8"))
LOG_DIR = ".整理紀錄"
INDEX_NAME = "整理目錄.xlsx"
BUNDLE_SUFFIXES = {".app", ".photoslibrary", ".bundle", ".framework", ".pages", ".numbers",
                   ".key", ".rtfd", ".xcodeproj", ".xcworkspace", ".fcpbundle", ".imovielibrary",
                   ".musiclibrary", ".logicx", ".band", ".plugin", ".kext", ".lpdf"}

HOME = Path.home()
FORBIDDEN_ROOTS = {Path("/"), Path("/System"), Path("/Library"), Path("/Applications"), Path("/Users"),
                   Path("/usr"), Path("/bin"), Path("/sbin"), Path("/private"), Path("/Volumes"),
                   Path("/opt"), HOME}
FORBIDDEN_TREES = [HOME / "Library", Path("/System"), Path("/Library"), Path("/Applications"),
                   Path("/usr"), Path("/private"), Path("/opt")]


def category_dirs():
    fmt = RULES.get("項次格式", "{項次:02d}_{名稱}")
    cats = [c["名稱"] for c in RULES["分類"]] + [RULES.get("其他分類名稱", "其他")]
    return [fmt.format(項次=i + 1, 名稱=n) for i, n in enumerate(cats)]


CAT_DIRS = category_dirs()


def classify(p: Path) -> str:
    name = p.name.lower()
    ext = p.suffix.lower().lstrip(".")
    for i, c in enumerate(RULES["分類"]):
        if any(k.lower() in name for k in c.get("關鍵字", [])):
            return CAT_DIRS[i]
    for i, c in enumerate(RULES["分類"]):
        if ext and ext in [e.lower() for e in c.get("副檔名", [])]:
            return CAT_DIRS[i]
    return CAT_DIRS[-1]


def page_of(p: Path) -> str:
    mode = RULES.get("分頁", "年份")
    if mode == "無":
        return ""
    t = datetime.fromtimestamp(p.stat().st_mtime)
    return t.strftime("%Y-%m") if mode == "年月" else t.strftime("%Y")


def check_root(root: Path):
    if not root.is_dir():
        sys.exit(f"找不到資料夾：{root}")
    if root in FORBIDDEN_ROOTS:
        sys.exit(f"為了安全，不能整理這個位置：{root}")
    in_tmp = Path("/private/tmp") in root.parents
    for t in FORBIDDEN_TREES:
        if not in_tmp and (root == t or t in root.parents):
            sys.exit(f"為了安全，不能整理系統或程式資料夾裡的東西：{root}")
    if root.suffix.lower() in BUNDLE_SUFFIXES or any(a.suffix.lower() in BUNDLE_SUFFIXES for a in root.parents):
        sys.exit(f"這是 App 或套件內部，不能整理：{root}")
    if is_project_dir(root):
        sys.exit(f"這個資料夾看起來是程式專案（有 {is_project_dir(root)}），整理會弄壞它，已停止。")


def is_project_dir(d: Path):
    for m in RULES.get("整個略過的資料夾特徵", []):
        if (d / m).exists():
            return m
        if m.startswith(".") and any(x.name.endswith(m) for x in d.iterdir() if x.is_dir()):
            return m
    return None


def is_bundle(d: Path) -> bool:
    return d.suffix.lower() in BUNDLE_SUFFIXES or (d / "Contents" / "Info.plist").exists()


def skip_file(p: Path) -> bool:
    return p.name.startswith(".") or p.name in RULES.get("略過檔名", []) or p.is_symlink()


def collect(root: Path, mode: str):
    files, skipped = [], []
    if mode == "top":
        for p in sorted(root.iterdir()):
            if p.is_file() and not skip_file(p):
                files.append(p)
        return files, skipped

    def walk(d: Path):
        for p in sorted(d.iterdir()):
            if p.is_symlink():
                continue
            if p.is_dir():
                if p.name.startswith(".") or (d == root and p.name in CAT_DIRS):
                    continue
                if is_bundle(p):
                    skipped.append((p, "App／套件，整包保留"))
                    continue
                marker = is_project_dir(p)
                if marker:
                    skipped.append((p, f"程式專案（有 {marker}），整包保留"))
                    continue
                walk(p)
            elif p.is_file() and not skip_file(p):
                files.append(p)
    walk(root)
    return files, skipped


def unique_dest(dest: Path, taken: set) -> Path:
    cand, n = dest, 2
    while cand.exists() or cand in taken:
        cand = dest.with_name(f"{dest.stem} ({n}){dest.suffix}")
        n += 1
    return cand


def build_plan(root: Path, mode: str):
    files, skipped = collect(root, mode)
    taken, moves = set(), []
    for f in files:
        target_dir = root / classify(f)
        pg = page_of(f)
        if pg:
            target_dir = target_dir / pg
        dest = target_dir / f.name
        if dest == f:
            continue
        dest = unique_dest(dest, taken)
        taken.add(dest)
        moves.append((f, dest))
    return moves, skipped


def human(n):
    for u in ["B", "KB", "MB", "GB"]:
        if n < 1024:
            return f"{n:.0f} {u}" if u == "B" else f"{n:.1f} {u}"
        n /= 1024
    return f"{n:.1f} TB"


def style_sheet(ws, widths):
    from openpyxl.styles import Font, PatternFill, Alignment
    head = PatternFill("solid", fgColor="4B3F8F")
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = head
        c.alignment = Alignment(vertical="center")
    for i, w in enumerate(widths):
        ws.column_dimensions[chr(65 + i)].width = w
    ws.freeze_panes = "A2"


def write_preview(root, moves, skipped, out: Path):
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "預覽"
    ws.append(["分類", "分頁", "檔名", "原位置", "新位置"])
    for src, dst in moves:
        rel = dst.relative_to(root)
        ws.append([rel.parts[0], rel.parts[1] if len(rel.parts) > 2 else "", dst.name,
                   str(src.parent.relative_to(root)) or ".", str(rel.parent)])
    style_sheet(ws, [18, 10, 50, 40, 30])
    ws2 = wb.create_sheet("不動的資料夾")
    ws2.append(["資料夾", "原因"])
    for p, why in skipped:
        ws2.append([str(p.relative_to(root)), why])
    style_sheet(ws2, [60, 40])
    wb.save(out)


def safe_sheet_name(s):
    return re.sub(r'[\[\]\:\*\?\/\\]', "_", s)[:31]


def write_index(root: Path, origin: dict):
    """依目前資料夾實際內容產生 整理目錄.xlsx：總覽 + 每個分類一個分頁。"""
    from openpyxl import Workbook
    wb = Workbook()
    ov = wb.active
    ov.title = "總覽"
    ov.append(["項次", "分類", "檔案數", "總大小", "最後更新"])
    for d in CAT_DIRS:
        cdir = root / d
        if not cdir.is_dir():
            continue
        rows = []
        for p in sorted(cdir.rglob("*")):
            if p.is_file() and not p.name.startswith("."):
                st = p.stat()
                rel = p.relative_to(cdir)
                rows.append((rel.parts[0] if len(rel.parts) > 1 else "", p, st))
        rows.sort(key=lambda r: (r[0], r[1].name.lower()))
        num = d.split("_", 1)[0]
        ws = wb.create_sheet(safe_sheet_name(d))
        ws.append(["項次", "分頁", "檔名", "大小", "修改日期", "整理前位置", "開啟"])
        total = 0
        for i, (pg, p, st) in enumerate(rows, 1):
            total += st.st_size
            ws.append([f"{num}-{i:04d}", pg, p.name, human(st.st_size),
                       datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d"),
                       origin.get(str(p), ""), "開啟"])
            cell = ws.cell(row=i + 1, column=7)
            cell.hyperlink = p.as_uri()
            cell.style = "Hyperlink"
        style_sheet(ws, [11, 10, 50, 11, 12, 40, 8])
        ov.append([num, d.split("_", 1)[1], len(rows), human(total), datetime.now().strftime("%Y-%m-%d %H:%M")])
        link = ov.cell(row=ov.max_row, column=2)
        link.hyperlink = f"#'{safe_sheet_name(d)}'!A1"
        link.style = "Hyperlink"
    style_sheet(ov, [8, 18, 10, 12, 18])
    wb.save(root / INDEX_NAME)


def remove_empty_dirs(dirs, root):
    removed = []
    for d in sorted(set(dirs), key=lambda p: len(p.parts), reverse=True):
        cur = d
        while cur != root and root in cur.parents:
            try:
                left = [x for x in cur.iterdir() if x.name != ".DS_Store"]
            except FileNotFoundError:
                break
            if left:
                break
            ds = cur / ".DS_Store"
            if ds.exists():
                ds.unlink()
            cur.rmdir()
            removed.append(str(cur))
            cur = cur.parent
    return removed


def cmd_plan(root, mode, preview):
    moves, skipped = build_plan(root, mode)
    write_preview(root, moves, skipped, Path(preview))
    cats = {}
    for _, d in moves:
        k = d.relative_to(root).parts[0]
        cats[k] = cats.get(k, 0) + 1
    return {"files": len(moves), "skipped_dirs": len(skipped),
            "categories": dict(sorted(cats.items()))}


def cmd_run(root, mode):
    moves, skipped = build_plan(root, mode)
    if not moves:
        return {"moved": 0, "errors": [], "error_count": 0, "removed_dirs": 0, "skipped_dirs": len(skipped)}
    log_dir = root / LOG_DIR
    log_dir.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")  # 帶微秒：不會撞名，字串排序即時間順序
    log = {"root": str(root), "mode": mode, "time": stamp, "moves": [], "removed_dirs": []}
    log_path = log_dir / f"{stamp}.json"
    errors = []
    for src, dst in moves:
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            if dst.exists():
                dst = unique_dest(dst, set())
            shutil.move(str(src), str(dst))
            log["moves"].append([str(src), str(dst)])
        except Exception as e:  # 單一檔案失敗不中斷整批
            errors.append(f"{src.name}: {e}")
        log_path.write_text(json.dumps(log, ensure_ascii=False, indent=1), encoding="utf-8")
    if mode == "all":
        log["removed_dirs"] = remove_empty_dirs([Path(s).parent for s, _ in log["moves"]], root)
        log_path.write_text(json.dumps(log, ensure_ascii=False, indent=1), encoding="utf-8")
    origin = {}
    for old in sorted(log_dir.glob("*.json")):
        try:
            for s, d in json.loads(old.read_text(encoding="utf-8"))["moves"]:
                rel = str(Path(s).parent.relative_to(root))
                origin[d] = "（最上層）" if rel == "." else rel
        except Exception:
            pass
    write_index(root, origin)
    return {"moved": len(log["moves"]), "errors": errors[:10], "error_count": len(errors),
            "removed_dirs": len(log["removed_dirs"]), "skipped_dirs": len(skipped)}


def cmd_undo(root):
    log_dir = root / LOG_DIR
    logs = sorted(p for p in log_dir.glob("*.json") if not p.name.endswith(".undone.json")) if log_dir.is_dir() else []
    if not logs:
        return {"undone": 0, "message": "這個資料夾沒有可以復原的整理紀錄"}
    last = logs[-1]
    log = json.loads(last.read_text(encoding="utf-8"))
    for d in log.get("removed_dirs", []):
        Path(d).mkdir(parents=True, exist_ok=True)
    back, missing = 0, []
    touched = set()
    for src, dst in reversed(log["moves"]):
        s, d = Path(src), Path(dst)
        if not d.exists():
            missing.append(d.name)
            continue
        s.parent.mkdir(parents=True, exist_ok=True)
        if s.exists():
            s = s.with_name(f"{s.stem} (復原){s.suffix}")
        shutil.move(str(d), str(s))
        touched.add(d.parent)
        back += 1
    remove_empty_dirs(touched, root)
    last.rename(last.with_name(last.stem + ".undone.json"))
    idx = root / INDEX_NAME
    if any((root / c).is_dir() for c in CAT_DIRS):
        write_index(root, {})
    elif idx.exists():
        idx.rename(log_dir / f"{log['time']}-整理目錄.xlsx")
    return {"undone": back, "missing": missing[:10], "time": log["time"]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["plan", "run", "undo"])
    ap.add_argument("root")
    ap.add_argument("--mode", choices=["top", "all"], default="top")
    ap.add_argument("--preview", default="/tmp/整理預覽.xlsx")
    ap.add_argument("--text", action="store_true", help="輸出中文摘要而非 JSON")
    a = ap.parse_args()
    root = Path(a.root).expanduser().resolve()
    check_root(root)
    if a.action == "plan":
        out = cmd_plan(root, a.mode, a.preview)
    elif a.action == "run":
        out = cmd_run(root, a.mode)
    else:
        out = cmd_undo(root)
    print(to_text(a.action, out) if a.text else json.dumps(out, ensure_ascii=False))


def to_text(action, o):
    if action == "plan":
        if not o["files"]:
            return "沒有需要整理的檔案，全部都已經在正確位置。"
        lines = [f"預計搬移 {o['files']} 個檔案："]
        lines += [f"　{k}：{v} 個" for k, v in o["categories"].items()]
        if o["skipped_dirs"]:
            lines.append(f"另有 {o['skipped_dirs']} 個資料夾（App 或程式專案）整包保留不動。")
        return "\n".join(lines)
    if action == "run":
        if not o["moved"] and not o["error_count"]:
            return "沒有需要整理的檔案。"
        s = f"已整理 {o['moved']} 個檔案，目錄寫在「{INDEX_NAME}」。"
        if o["removed_dirs"]:
            s += f"\n清掉 {o['removed_dirs']} 個搬空的舊資料夾。"
        if o["error_count"]:
            s += f"\n有 {o['error_count']} 個檔案沒搬成功：\n" + "\n".join(o["errors"])
        return s + "\n\n不滿意可以再開一次工具選「復原」。"
    if "message" in o:
        return o["message"]
    s = f"已把 {o['time'][:8]} 那次整理的 {o['undone']} 個檔案搬回原位。"
    if o["missing"]:
        s += "\n這些檔案已經不在整理後的位置（可能被你移走了），沒有搬回：\n" + "\n".join(o["missing"])
    return s


if __name__ == "__main__":
    main()
