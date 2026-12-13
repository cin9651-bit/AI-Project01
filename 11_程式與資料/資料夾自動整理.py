#!/usr/bin/env python3
"""資料夾自動整理（Mac / Windows 共用）

雙擊打包好的 App 會開視窗介面；開發測試時也能用命令列：
  python 資料夾自動整理.py plan <資料夾> --mode top|all
  python 資料夾自動整理.py run  <資料夾> --mode top|all
  python 資料夾自動整理.py undo <資料夾>
只會動選定資料夾裡面的東西；不刪檔；每次整理都留紀錄可復原。
"""
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

APP_NAME = "資料夾自動整理"
LOG_DIR = ".整理紀錄"
INDEX_NAME = "整理目錄.xlsx"
TREE_NAME = "00_資料夾架構.html"
IS_WIN = sys.platform.startswith("win")
BUNDLE_SUFFIXES = {".app", ".photoslibrary", ".bundle", ".framework", ".pages", ".numbers",
                   ".key", ".rtfd", ".xcodeproj", ".xcworkspace", ".fcpbundle", ".imovielibrary",
                   ".musiclibrary", ".logicx", ".band", ".plugin", ".kext"}


# ---------- 規則檔 ----------

def bundled_dir() -> Path:
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))


def user_rules_path() -> Path:
    if IS_WIN:
        base = Path(os.environ.get("APPDATA", Path.home()))
    else:
        base = Path.home() / "Library" / "Application Support"
    return base / APP_NAME / "rules.json"


def load_rules():
    """使用者可改的規則放在系統的應用程式設定資料夾；第一次執行時從內建預設複製過去。"""
    up = user_rules_path()
    if not up.exists():
        up.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(bundled_dir() / "rules.json", up)
    try:
        return json.loads(up.read_text(encoding="utf-8"))
    except Exception:
        return json.loads((bundled_dir() / "rules.json").read_text(encoding="utf-8"))


RULES = load_rules()


def category_dirs():
    fmt = RULES.get("項次格式", "{項次:02d}_{名稱}")
    cats = [c["名稱"] for c in RULES["分類"]] + [RULES.get("其他分類名稱", "其他")]
    return [fmt.format(項次=i + 1, 名稱=n) for i, n in enumerate(cats)]


CAT_DIRS = category_dirs()
SKIP_NAMES = set(RULES.get("略過檔名", [])) | {INDEX_NAME, TREE_NAME, "desktop.ini", "Thumbs.db"}


# ---------- 安全檢查 ----------

def forbidden_reason(root: Path):
    home = Path.home()
    if root == home or root == home.parent or root.parent == root or len(root.parts) <= (1 if IS_WIN else 2):
        return "為了安全，不能整理家目錄、磁碟根目錄或太上層的位置"
    low = str(root).lower()
    if IS_WIN:
        bad = [os.environ.get(k, "").lower() for k in ("WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "APPDATA", "LOCALAPPDATA")]
        if any(b and (low == b or low.startswith(b + "\\")) for b in bad):
            return "為了安全，不能整理系統或程式資料夾"
    else:
        tmp_ok = low.startswith("/private/tmp/")
        bad = [str(home / "Library"), "/System", "/Library", "/Applications", "/usr", "/private", "/opt", "/bin", "/sbin"]
        if not tmp_ok and any(low == b.lower() or low.startswith(b.lower() + "/") for b in bad):
            return "為了安全，不能整理系統或程式資料夾"
    if any(p.suffix.lower() in BUNDLE_SUFFIXES for p in [root, *root.parents]):
        return "這是 App 或套件的內部，不能整理"
    m = project_marker(root)
    if m:
        return f"這個資料夾看起來是程式專案（有 {m}），整理會弄壞它"
    return None


def project_marker(d: Path):
    try:
        names = {x.name for x in d.iterdir()}
    except OSError:
        return None
    for m in RULES.get("整個略過的資料夾特徵", []):
        if m in names or (m.startswith(".") and any(n.endswith(m) for n in names if n != m)):
            return m
    return None


def is_bundle(d: Path) -> bool:
    return d.suffix.lower() in BUNDLE_SUFFIXES or (d / "Contents" / "Info.plist").exists()


def is_hidden(p: Path) -> bool:
    if p.name.startswith("."):
        return True
    if IS_WIN:
        try:
            return bool(p.stat().st_file_attributes & 0x2)
        except (AttributeError, OSError):
            return False
    return False


# ---------- 分類規劃 ----------

def classify(p: Path) -> str:
    name, ext = p.name.lower(), p.suffix.lower().lstrip(".")
    for i, c in enumerate(RULES["分類"]):
        if any(k.lower() in name for k in c.get("關鍵字", [])):
            return CAT_DIRS[i]
    for i, c in enumerate(RULES["分類"]):
        if ext and ext in [e.lower() for e in c.get("副檔名", [])]:
            return CAT_DIRS[i]
    return CAT_DIRS[-1]


def page_of(p: Path) -> str:
    mode = RULES.get("分頁", "無")
    if mode not in ("年份", "年月"):
        return ""
    t = datetime.fromtimestamp(p.stat().st_mtime)
    return t.strftime("%Y-%m") if mode == "年月" else t.strftime("%Y")


def collect(root: Path, mode: str):
    files, skipped = [], []

    def ok_file(p):
        return p.is_file() and not p.is_symlink() and not is_hidden(p) and p.name not in SKIP_NAMES

    if mode == "top":
        return [p for p in sorted(root.iterdir()) if ok_file(p)], skipped

    def walk(d: Path):
        for p in sorted(d.iterdir()):
            if p.is_symlink() or is_hidden(p):
                continue
            if p.is_dir():
                if d == root and p.name in CAT_DIRS:
                    continue
                if is_bundle(p):
                    skipped.append((p, "App／套件，整包保留"))
                    continue
                m = project_marker(p)
                if m:
                    skipped.append((p, f"程式專案（有 {m}），整包保留"))
                    continue
                walk(p)
            elif ok_file(p):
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
        target = root / classify(f)
        pg = page_of(f)
        if pg:
            target = target / pg
        dest = target / f.name
        if dest == f:
            continue
        dest = unique_dest(dest, taken)
        taken.add(dest)
        moves.append((f, dest))
    return moves, skipped


# ---------- 輸出：整理目錄.xlsx ----------

def human(n):
    for u in ["B", "KB", "MB", "GB"]:
        if n < 1024:
            return f"{n:.0f} {u}" if u == "B" else f"{n:.1f} {u}"
        n /= 1024
    return f"{n:.1f} TB"


def style_sheet(ws, widths):
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="4B3F8F")
        c.alignment = Alignment(vertical="center")
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "A2"


def write_index(root: Path, origin: dict):
    from openpyxl import Workbook
    wb = Workbook()
    ov = wb.active
    ov.title = "總覽"
    ov.append(["項次", "分類", "檔案數", "總大小", "最後更新"])
    for d in CAT_DIRS:
        cdir = root / d
        if not cdir.is_dir():
            continue
        rows = sorted((p for p in cdir.rglob("*") if p.is_file() and not is_hidden(p)),
                      key=lambda p: str(p.relative_to(cdir)).lower())
        num = d.split("_", 1)[0]
        sheet = re.sub(r'[\[\]\:\*\?\/\\]', "_", d)[:31]
        ws = wb.create_sheet(sheet)
        ws.append(["項次", "檔名", "所在子資料夾", "大小", "修改日期", "整理前位置", "開啟"])
        total = 0
        for i, p in enumerate(rows, 1):
            st = p.stat()
            total += st.st_size
            sub = str(p.parent.relative_to(cdir))
            ws.append([f"{num}-{i:04d}", p.name, "" if sub == "." else sub, human(st.st_size),
                       datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d"), origin.get(str(p), ""), "開啟"])
            cell = ws.cell(row=i + 1, column=7)
            cell.hyperlink = str(p.relative_to(root)).replace("\\", "/")
            cell.style = "Hyperlink"
        style_sheet(ws, [11, 50, 16, 11, 12, 36, 8])
        ov.append([num, d.split("_", 1)[1], len(rows), human(total), datetime.now().strftime("%Y-%m-%d %H:%M")])
        link = ov.cell(row=ov.max_row, column=2)
        link.hyperlink = f"#'{sheet}'!A1"
        link.style = "Hyperlink"
    style_sheet(ov, [8, 18, 10, 12, 18])
    wb.save(root / INDEX_NAME)


# ---------- 輸出：00_資料夾架構.html ----------

def scan_tree(root: Path, limit=6000):
    """把整個資料夾掃成巢狀結構；App／程式專案只統計不展開。"""
    count = [0]

    def node(d: Path, depth: int):
        n = {"n": d.name, "d": 1, "c": [], "f": 0, "s": 0}
        try:
            items = sorted(d.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            return n
        for p in items:
            if is_hidden(p) or p.is_symlink() or p.name in (TREE_NAME,):
                continue
            if p.is_dir():
                opaque = is_bundle(p) or (depth > 0 or p.name not in CAT_DIRS) and project_marker(p)
                if opaque:
                    f = s = 0
                    for q in p.rglob("*"):
                        if q.is_file():
                            f += 1
                            try:
                                s += q.stat().st_size
                            except OSError:
                                pass
                    kind = "App／套件" if is_bundle(p) else "程式專案"
                    n["c"].append({"n": p.name, "d": 1, "c": [], "f": f, "s": s, "o": kind})
                else:
                    sub = node(p, depth + 1)
                    n["c"].append(sub)
                n["f"] += n["c"][-1]["f"]
                n["s"] += n["c"][-1]["s"]
            elif p.is_file():
                st = p.stat()
                n["f"] += 1
                n["s"] += st.st_size
                count[0] += 1
                if count[0] <= limit:
                    n["c"].append({"n": p.name, "s": st.st_size,
                                   "t": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d")})
        return n
    tree = node(root, 0)
    return tree, count[0] > limit


def write_tree_html(root: Path):
    tree, truncated = scan_tree(root)
    data = json.dumps({"root": root.name, "path": str(root), "time": datetime.now().strftime("%Y-%m-%d %H:%M"),
                       "tree": tree, "truncated": truncated}, ensure_ascii=False)
    html = TREE_TEMPLATE.replace("/*DATA*/null", data.replace("</", "<\\/"))
    (root / TREE_NAME).write_text(html, encoding="utf-8")


TREE_TEMPLATE = r"""<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>資料夾架構</title>
<style>
:root{--bg:#f6f5fb;--card:#fff;--ink:#1d1b26;--mute:#6b6880;--line:#e6e3f0;--accent:#5b4bc4;--accent-soft:#ece9fb;--hover:#f3f1fb}
@media (prefers-color-scheme:dark){:root{--bg:#15141b;--card:#1f1d28;--ink:#ecebf3;--mute:#9a97ad;--line:#2f2c3b;--accent:#a99cff;--accent-soft:#2c2745;--hover:#262333}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,"PingFang TC","Microsoft JhengHei","Noto Sans TC",sans-serif}
.wrap{max-width:1040px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:26px;margin:0 0 4px}
.sub{color:var(--mute);font-size:13px;word-break:break-all}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:24px 0}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.stat b{display:block;font-size:24px;font-variant-numeric:tabular-nums}
.stat span{color:var(--mute);font-size:13px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin-bottom:16px}
.panel h2{font-size:15px;margin:0 0 12px}
.bar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--line)}
.bar i{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:12px;font-size:13px}
.legend a{color:var(--ink);text-decoration:none;display:flex;align-items:center;gap:6px;cursor:pointer}
.legend a:hover{color:var(--accent)}
.dot{width:10px;height:10px;border-radius:3px;flex:none}
.tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.tools input{flex:1;min-width:200px;padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:inherit}
.tools button{padding:8px 14px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font:inherit;cursor:pointer}
.tools button:hover{border-color:var(--accent);color:var(--accent)}
ul{list-style:none;margin:0;padding-left:18px}
#tree>ul{padding-left:0}
.row{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:8px;min-width:0}
.row:hover{background:var(--hover)}
.dir>.row{cursor:pointer;font-weight:600}
.caret{width:14px;color:var(--mute);flex:none;transition:transform .15s;font-size:11px}
.dir.open>.row .caret{transform:rotate(90deg)}
.dir>ul{display:none}.dir.open>ul{display:block}
.ico{flex:none;width:20px;text-align:center}
.name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.name a{color:inherit;text-decoration:none}.name a:hover{color:var(--accent);text-decoration:underline}
.meta{color:var(--mute);font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
.tag{font-size:11px;padding:1px 8px;border-radius:99px;background:var(--accent-soft);color:var(--accent);white-space:nowrap;font-weight:500}
.hit{background:#ffe58a;color:#1d1b26;border-radius:3px}
.note{color:var(--mute);font-size:13px;margin-top:10px}
@media (max-width:600px){.meta.t{display:none}}
</style></head><body><div class="wrap">
<h1 id="title"></h1><div class="sub" id="path"></div>
<div class="stats" id="stats"></div>
<div class="panel"><h2>各資料夾檔案占比</h2><div class="bar" id="bar"></div><div class="legend" id="legend"></div></div>
<div class="panel"><div class="tools"><input id="q" placeholder="搜尋檔名或資料夾…"><button id="ex">全部展開</button><button id="co">全部收合</button></div>
<div id="tree"></div><div class="note" id="note"></div></div>
</div>
<script>
const D=/*DATA*/null;
const C=["#5b4bc4","#e0679b","#2f9e8f","#e8a33d","#4a90d9","#9b6bd6","#d9634a","#6aa84f","#c27c0e","#3d7ea6","#b5527a","#7a8b99","#8e7cc3","#45818e","#a64d79"];
const fmt=n=>{const u=["B","KB","MB","GB","TB"];let i=0;while(n>=1024&&i<4){n/=1024;i++}return (i?n.toFixed(1):n)+" "+u[i]};
const ext=n=>(n.split(".").length>1?n.split(".").pop().toLowerCase():"");
const ICON={pdf:"📕",doc:"📄",docx:"📄",pages:"📄",txt:"📝",md:"📝",xls:"📊",xlsx:"📊",csv:"📊",numbers:"📊",ppt:"📽️",pptx:"📽️",key:"📽️",jpg:"🖼️",jpeg:"🖼️",png:"🖼️",gif:"🖼️",heic:"🖼️",webp:"🖼️",svg:"🖼️",mp4:"🎬",mov:"🎬",mkv:"🎬",avi:"🎬",mp3:"🎵",m4a:"🎵",wav:"🎵",flac:"🎵",zip:"🗜️",rar:"🗜️","7z":"🗜️",gz:"🗜️",dmg:"💿",pkg:"💿",exe:"💿",msi:"💿",py:"🧩",js:"🧩",html:"🧩",json:"🧩",psd:"🎨",ai:"🎨",fig:"🎨",ttf:"🔤",otf:"🔤"};
const esc=s=>s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const enc=p=>p.split("/").map(encodeURIComponent).join("/");
document.title=D.root+"｜資料夾架構";
title.textContent="🗂️ "+D.root;
path.textContent=D.path+"　·　更新於 "+D.time;
const T=D.tree,dirs=T.c.filter(x=>x.d);let nd=0;(function w(n){n.c.forEach(x=>{if(x.d){nd++;w(x)}})})(T);
stats.innerHTML=[["檔案總數",T.f.toLocaleString()],["總大小",fmt(T.s)],["第一層資料夾",dirs.length],["所有子資料夾",nd]].map(([k,v])=>`<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");
const loose=T.c.filter(x=>!x.d).length,parts=dirs.map((x,i)=>({n:x.n,f:x.f,c:C[i%C.length]}));if(loose)parts.push({n:"（最上層散檔）",f:loose,c:"#9a97ad"});
bar.innerHTML=parts.filter(p=>p.f).map(p=>`<i style="width:${p.f/Math.max(T.f,1)*100}%;background:${p.c}" title="${esc(p.n)}：${p.f}"></i>`).join("");
legend.innerHTML=parts.map((p,i)=>`<a data-i="${i}"><span class="dot" style="background:${p.c}"></span>${esc(p.n)} <span class="meta">${p.f}</span></a>`).join("");
function render(n,rel,depth){let h="<ul>";for(const x of n.c){const r=rel?rel+"/"+x.n:x.n;
 if(x.d){const o=x.o?`<span class="tag">${x.o}・未整理</span>`:"";
  h+=`<li class="dir${depth===0&&!x.o?"":""}" data-n="${esc(x.n.toLowerCase())}"><div class="row"><span class="caret">▶</span><span class="ico">${x.o?"📦":"📁"}</span><span class="name">${esc(x.n)}</span>${o}<span class="meta">${x.f} 個・${fmt(x.s)}</span></div>${x.o?"<ul></ul>":render(x,r,depth+1)}</li>`;}
 else h+=`<li class="file" data-n="${esc(x.n.toLowerCase())}"><div class="row"><span class="caret"></span><span class="ico">${ICON[ext(x.n)]||"📄"}</span><span class="name"><a href="${enc(r)}" target="_blank">${esc(x.n)}</a></span><span class="meta t">${x.t}</span><span class="meta">${fmt(x.s)}</span></div></li>`;}
 return h+"</ul>";}
tree.innerHTML=render(T,"",0);
if(D.truncated)note.textContent="檔案太多，只列出前 6000 個；數量與大小統計仍是完整的。";
tree.addEventListener("click",e=>{const r=e.target.closest(".dir>.row");if(r&&!e.target.closest("a"))r.parentElement.classList.toggle("open")});
const all=()=>tree.querySelectorAll(".dir");
ex.onclick=()=>all().forEach(d=>d.classList.add("open"));co.onclick=()=>all().forEach(d=>d.classList.remove("open"));
legend.addEventListener("click",e=>{const a=e.target.closest("a");if(!a)return;const li=tree.querySelectorAll(":scope>ul>li.dir")[+a.dataset.i];if(li){li.classList.add("open");li.scrollIntoView({behavior:"smooth",block:"start"})}});
q.addEventListener("input",()=>{const v=q.value.trim().toLowerCase();
 tree.querySelectorAll("li").forEach(li=>{li.style.display="";const nm=li.querySelector(":scope>.row .name");const a=nm.querySelector("a")||nm;a.innerHTML=esc(a.textContent)});
 if(!v){all().forEach(d=>d.classList.remove("open"));return}
 const walk=li=>{const self=li.dataset.n.includes(v);let kid=false;li.querySelectorAll(":scope>ul>li").forEach(c=>{if(walk(c))kid=true});
  const show=self||kid;li.style.display=show?"":"none";if(kid)li.classList.add("open");
  if(self){const nm=li.querySelector(":scope>.row .name");const a=nm.querySelector("a")||nm;const t=a.textContent,i=t.toLowerCase().indexOf(v);a.innerHTML=esc(t.slice(0,i))+'<span class="hit">'+esc(t.slice(i,i+v.length))+"</span>"+esc(t.slice(i+v.length))}
  return show};
 tree.querySelectorAll(":scope>ul>li").forEach(walk)});
</script></body></html>"""


# ---------- 動作 ----------

def remove_empty_dirs(dirs, root):
    removed = []
    for d in sorted(set(dirs), key=lambda p: len(p.parts), reverse=True):
        cur = d
        while cur != root and root in cur.parents:
            try:
                left = [x for x in cur.iterdir() if x.name not in (".DS_Store", "desktop.ini", "Thumbs.db")]
            except FileNotFoundError:
                break
            if left:
                break
            for junk in cur.iterdir():
                junk.unlink()
            cur.rmdir()
            removed.append(str(cur))
            cur = cur.parent
    return removed


def do_plan(root, mode):
    moves, skipped = build_plan(root, mode)
    return moves, skipped


def do_run(root, mode):
    moves, skipped = build_plan(root, mode)
    log_dir = root / LOG_DIR
    errors = []
    if moves:
        log_dir.mkdir(exist_ok=True)
        if IS_WIN:
            subprocess.run(["attrib", "+h", str(log_dir)], capture_output=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        log = {"root": str(root), "mode": mode, "time": stamp, "moves": [], "removed_dirs": []}
        log_path = log_dir / f"{stamp}.json"
        for src, dst in moves:
            try:
                dst.parent.mkdir(parents=True, exist_ok=True)
                if dst.exists():
                    dst = unique_dest(dst, set())
                shutil.move(str(src), str(dst))
                log["moves"].append([str(src), str(dst)])
            except Exception as e:
                errors.append(f"{src.name}：{e}")
            log_path.write_text(json.dumps(log, ensure_ascii=False, indent=1), encoding="utf-8")
        if mode == "all":
            log["removed_dirs"] = remove_empty_dirs([Path(s).parent for s, _ in log["moves"]], root)
            log_path.write_text(json.dumps(log, ensure_ascii=False, indent=1), encoding="utf-8")
        moved, removed = len(log["moves"]), len(log["removed_dirs"])
    else:
        moved = removed = 0
    origin = {}
    if log_dir.is_dir():
        for old in sorted(log_dir.glob("*.json")):
            if old.name.endswith(".undone.json"):
                continue
            try:
                for s, d in json.loads(old.read_text(encoding="utf-8"))["moves"]:
                    rel = str(Path(s).parent.relative_to(root))
                    origin[d] = "（最上層）" if rel == "." else rel
            except Exception:
                pass
    write_index(root, origin)
    write_tree_html(root)
    return {"moved": moved, "errors": errors, "removed_dirs": removed, "skipped_dirs": len(skipped)}


def do_undo(root):
    log_dir = root / LOG_DIR
    logs = sorted(p for p in log_dir.glob("*.json") if not p.name.endswith(".undone.json")) if log_dir.is_dir() else []
    if not logs:
        return None
    last = logs[-1]
    log = json.loads(last.read_text(encoding="utf-8"))
    for d in log.get("removed_dirs", []):
        Path(d).mkdir(parents=True, exist_ok=True)
    back, missing, touched = 0, [], set()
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
    if any((root / c).is_dir() for c in CAT_DIRS):
        write_index(root, {})
        write_tree_html(root)
    else:
        for name in (INDEX_NAME, TREE_NAME):
            if (root / name).exists():
                (root / name).rename(log_dir / f"{log['time']}-{name}")
    return {"undone": back, "missing": missing, "time": log["time"]}


def open_path(p):
    if IS_WIN:
        os.startfile(str(p))
    else:
        subprocess.run(["open", str(p)])


# ---------- 視窗介面 ----------

def gui():
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    win = tk.Tk()
    win.title(APP_NAME)
    win.geometry("760x560")
    win.minsize(640, 460)
    state = {"root": None, "planned": None}

    top = ttk.Frame(win, padding=16)
    top.pack(fill="both", expand=True)
    ttk.Label(top, text="資料夾自動整理", font=("", 18, "bold")).pack(anchor="w")
    ttk.Label(top, text="只會動你選的資料夾裡面的東西；先預覽，按「開始整理」才會搬；隨時可以復原。",
              foreground="#6b6880").pack(anchor="w", pady=(2, 12))

    row = ttk.Frame(top)
    row.pack(fill="x")
    path_var = tk.StringVar(value="（還沒選資料夾）")
    ttk.Label(row, textvariable=path_var, relief="groove", padding=6).pack(side="left", fill="x", expand=True)

    mode_var = tk.StringVar(value="top")
    modes = ttk.Frame(top)
    modes.pack(fill="x", pady=10)
    ttk.Radiobutton(modes, text="只整理這一層的散落檔案（子資料夾不動）", variable=mode_var, value="top",
                    command=lambda: preview()).pack(anchor="w")
    ttk.Radiobutton(modes, text="連同所有子資料夾裡的檔案一起歸類", variable=mode_var, value="all",
                    command=lambda: preview()).pack(anchor="w")

    btns = ttk.Frame(top)
    btns.pack(fill="x", pady=(0, 10))

    cols = ("cat", "name", "from")
    tv = ttk.Treeview(top, columns=cols, show="headings", height=12)
    for c, t, w in zip(cols, ("放到", "檔名", "原本位置"), (150, 340, 200)):
        tv.heading(c, text=t)
        tv.column(c, width=w, anchor="w")
    sb = ttk.Scrollbar(top, orient="vertical", command=tv.yview)
    tv.configure(yscrollcommand=sb.set)
    tv.pack(side="left", fill="both", expand=True)
    sb.pack(side="left", fill="y")

    status = tk.StringVar(value="第一步：選一個要整理的資料夾。")
    ttk.Label(win, textvariable=status, padding=(16, 6), foreground="#5b4bc4").pack(fill="x", side="bottom")

    def pick():
        start = state["root"] or (Path.home() / "Downloads")
        d = filedialog.askdirectory(title="選擇要從哪個資料夾開始整理", initialdir=str(start))
        if not d:
            return
        root = Path(d).resolve()
        why = forbidden_reason(root)
        if why:
            messagebox.showwarning(APP_NAME, f"{why}：\n{root}")
            return
        state["root"] = root
        path_var.set(str(root))
        preview()

    def preview():
        root = state["root"]
        if not root:
            return
        tv.delete(*tv.get_children())
        moves, skipped = do_plan(root, mode_var.get())
        state["planned"] = moves
        for src, dst in moves:
            rel = dst.relative_to(root)
            frm = str(src.parent.relative_to(root))
            tv.insert("", "end", values=(str(rel.parent), src.name, "（最上層）" if frm == "." else frm))
        for p, why in skipped:
            tv.insert("", "end", values=("（不動）", p.name + "/", why))
        cats = {}
        for _, d in moves:
            k = d.relative_to(root).parts[0]
            cats[k] = cats.get(k, 0) + 1
        if moves:
            status.set(f"預覽：{len(moves)} 個檔案 → " + "、".join(f"{k} {v}" for k, v in sorted(cats.items()))
                       + "。還沒搬動任何東西。")
        else:
            status.set("沒有需要整理的檔案，全部都已經在正確位置。")
        run_btn.state(["!disabled"] if moves else ["disabled"])

    def run():
        root = state["root"]
        if not root or not state["planned"]:
            return
        if not messagebox.askokcancel(APP_NAME, f"要把 {len(state['planned'])} 個檔案搬到分類資料夾嗎？\n（之後可以復原）"):
            return
        r = do_run(root, mode_var.get())
        msg = f"已整理 {r['moved']} 個檔案。\n\n資料夾最上面多了「{TREE_NAME}」，打開就能看整個資料夾架構。"
        if r["removed_dirs"]:
            msg += f"\n清掉 {r['removed_dirs']} 個搬空的舊資料夾。"
        if r["errors"]:
            msg += f"\n\n有 {len(r['errors'])} 個檔案沒搬成功：\n" + "\n".join(r["errors"][:8])
        preview()
        if messagebox.askyesno(APP_NAME, msg + "\n\n現在打開資料夾架構嗎？"):
            open_path(root / TREE_NAME)

    def undo():
        root = state["root"]
        if not root:
            messagebox.showinfo(APP_NAME, "先選要復原的資料夾。")
            return
        if not messagebox.askokcancel(APP_NAME, f"把「{root.name}」上一次整理搬動的檔案全部搬回原位？"):
            return
        r = do_undo(root)
        if r is None:
            messagebox.showinfo(APP_NAME, "這個資料夾沒有可以復原的整理紀錄。")
            return
        msg = f"已把 {r['undone']} 個檔案搬回原位。"
        if r["missing"]:
            msg += "\n\n這些檔案已經不在整理後的位置，沒有搬回：\n" + "\n".join(r["missing"][:8])
        messagebox.showinfo(APP_NAME, msg)
        preview()

    ttk.Button(row, text="選擇資料夾…", command=pick).pack(side="left", padx=(8, 0))
    run_btn = ttk.Button(btns, text="開始整理", command=run)
    run_btn.pack(side="left")
    run_btn.state(["disabled"])
    ttk.Button(btns, text="復原上次整理", command=undo).pack(side="left", padx=8)
    ttk.Button(btns, text="打開資料夾", command=lambda: state["root"] and open_path(state["root"])).pack(side="left")
    ttk.Button(btns, text="編輯分類規則", command=lambda: open_path(user_rules_path())).pack(side="right")

    win.after(200, pick)
    win.mainloop()


# ---------- 命令列（開發測試用） ----------

def cli(argv):
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["plan", "run", "undo"])
    ap.add_argument("root")
    ap.add_argument("--mode", choices=["top", "all"], default="top")
    a = ap.parse_args(argv)
    root = Path(a.root).expanduser().resolve()
    why = forbidden_reason(root)
    if why:
        sys.exit(f"{why}：{root}")
    if a.action == "plan":
        moves, skipped = do_plan(root, a.mode)
        out = {"files": len(moves), "skipped": [str(p.relative_to(root)) for p, _ in skipped],
               "moves": [[str(s.relative_to(root)), str(d.relative_to(root))] for s, d in moves]}
    elif a.action == "run":
        out = do_run(root, a.mode)
    else:
        out = do_undo(root)
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("plan", "run", "undo"):
        cli(sys.argv[1:])
    else:
        gui()
