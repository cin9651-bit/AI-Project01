#!/usr/bin/env python3
"""
YouTube 重點摘要 本機伺服器(給同資料夾的 Chrome 擴充功能 popup 呼叫)

每支影片的整理工作交給 .job_worker.py 用獨立子行程執行(見該檔案開頭說明,
獨立成行程是為了讓「取消」能真的砍掉正在跑的工作),這支伺服器負責:
- 收 popup 的請求、開新工作、回傳 job_id
- 輪詢工作進度(讀 job_worker 寫的進度檔)給 popup 顯示進度條
- 取消工作(直接把子行程整個行程群組砍掉)
- 工作完成後快取結果,供「存成知識庫草稿」使用

用法:
    雙擊上一層資料夾的「啟動摘要伺服器.app」啟動(常駐背景)
    (這支 .py 是內部實作,不用直接執行；也可用 python3 .local_server.py 手動跑,
    預設監聽 127.0.0.1:8765)
"""
import os
import re
import json
import signal
import tempfile
import threading
import subprocess
import importlib.util
import uuid
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = 8765
PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = PROJECT_ROOT / ".youtube_to_markdown.py"
WORKER_PATH = Path(__file__).resolve().parent / ".job_worker.py"
OUT_DIR = PROJECT_ROOT / "輸出"
TMP_DIR = Path(tempfile.gettempdir())


def _load_ytmd_module():
    spec = importlib.util.spec_from_file_location("ytmd", SCRIPT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ytmd = _load_ytmd_module()

_jobs_lock = threading.Lock()
_jobs = {}  # job_id -> {"process", "progress_path", "result_path", "url", "cancelled"}

_cache_lock = threading.Lock()
_cache = {}  # url -> {"meta", "segments", "summary", "chapters"}


def notify(message: str):
    ytmd.notify_macos(message, "YouTube 重點摘要")


def start_job(url: str) -> str:
    job_id = uuid.uuid4().hex[:12]
    progress_path = TMP_DIR / f"yqs_progress_{job_id}.json"
    result_path = TMP_DIR / f"yqs_result_{job_id}.json"
    progress_path.write_text(json.dumps({"stage": "queued", "percent": 0, "message": "準備中"}), encoding="utf-8")

    process = subprocess.Popen(
        ["python3", str(WORKER_PATH), url, str(progress_path), str(result_path)],
        cwd=str(WORKER_PATH.parent),
        start_new_session=True,  # 獨立行程群組,取消時才能連同它衍生的 yt-dlp 一起砍
    )
    with _jobs_lock:
        _jobs[job_id] = {
            "process": process,
            "progress_path": progress_path,
            "result_path": result_path,
            "url": url,
            "cancelled": False,
        }
    return job_id


def get_job_status(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        return None

    progress = {}
    if job["progress_path"].exists():
        try:
            progress = json.loads(job["progress_path"].read_text(encoding="utf-8"))
        except Exception:
            progress = {}

    returncode = job["process"].poll()

    if returncode is None:
        return {"status": "running", **progress}

    if job["cancelled"]:
        return {"status": "cancelled"}

    if returncode == 0 and job["result_path"].exists():
        result = json.loads(job["result_path"].read_text(encoding="utf-8"))
        with _cache_lock:
            _cache[job["url"]] = result
        meta = result["meta"]
        notify(f"{str(meta.get('title', ''))[:40]}\n已整理完成,回到擴充功能看結果")
        return {
            "status": "done",
            "result": {
                "title": meta.get("title"),
                "channel": meta.get("uploader") or meta.get("channel"),
                "duration": meta.get("duration"),
                "chapters": result["chapters"],
                "summary": result["summary"],
            },
        }

    error_message = progress.get("message") or "整理失敗(未知錯誤)"
    notify(f"整理失敗:{error_message}")
    return {"status": "error", "error": error_message}


def cancel_job(job_id: str) -> bool:
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        return False
    job["cancelled"] = True
    process = job["process"]
    if process.poll() is None:
        try:
            os.killpg(os.getpgid(process.pid), signal.SIGTERM)
        except ProcessLookupError:
            pass

        def _force_kill():
            if process.poll() is None:
                try:
                    os.killpg(os.getpgid(process.pid), signal.SIGKILL)
                except ProcessLookupError:
                    pass

        threading.Timer(2.0, _force_kill).start()
    notify("已取消整理")
    return True


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        # 較新版 Chrome 的 Private Network Access 限制:從擴充功能打到 127.0.0.1
        # 這種私有位址,preflight 回應要多帶這個 header 才會放行,不然 fetch 會在
        # popup/background 端直接失敗(頁面上完全看不出原因)。
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path

        if path == "/health":
            self._send_json(200, {"ok": True})
            return

        m = re.fullmatch(r"/jobs/([a-f0-9]+)", path)
        if m:
            status = get_job_status(m.group(1))
            if status is None:
                self._send_json(404, {"error": "找不到這個工作(可能伺服器重啟過)"})
            else:
                self._send_json(200, status)
            return

        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path

        if path == "/jobs":
            try:
                data = self._read_json_body()
            except Exception:
                self._send_json(400, {"error": "invalid json"})
                return
            url = data.get("url")
            if not url:
                self._send_json(400, {"error": "缺少 url"})
                return
            job_id = start_job(url)
            notify(f"開始處理:{url}")
            self._send_json(200, {"job_id": job_id})
            return

        m = re.fullmatch(r"/jobs/([a-f0-9]+)/cancel", path)
        if m:
            ok = cancel_job(m.group(1))
            if ok:
                self._send_json(200, {"ok": True})
            else:
                self._send_json(404, {"error": "找不到這個工作"})
            return

        if path == "/save-draft":
            try:
                data = self._read_json_body()
            except Exception:
                self._send_json(400, {"error": "invalid json"})
                return
            url = data.get("url")
            with _cache_lock:
                cached = _cache.get(url)
            if not cached:
                self._send_json(400, {"error": "尚未整理過這支影片,請先按「整理重點」"})
                return
            markdown = ytmd.build_markdown(cached["meta"], cached["segments"], cached["summary"], url)
            safe_title = ytmd.sanitize_filename(cached["meta"].get("title", "youtube_video"))
            out_path = OUT_DIR / f"{safe_title}.md"
            out_path.write_text(markdown, encoding="utf-8")
            self._send_json(200, {"path": str(out_path)})
            notify(f"已存草稿:{out_path.name}")
            return

        self._send_json(404, {"error": "not found"})

    def log_message(self, fmt, *args):
        print("[server]", fmt % args)


def main():
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError as e:
        print(f"啟動失敗(port {PORT} 可能已被使用,伺服器可能已經在跑了): {e}")
        return
    print(f"YouTube 重點摘要伺服器啟動於 http://127.0.0.1:{PORT}")
    notify(f"本機摘要伺服器已啟動(port {PORT})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
