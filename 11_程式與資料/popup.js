// popup 是唯一的 UI 入口——只有點擴充功能圖示才會出現,不會有懸浮在頁面上的
// 東西。整理工作實際跑在本機伺服器的背景子行程裡,所以就算把這個 popup 關掉
// (Chrome 的 popup 本來就很容易因為點到別的地方而自動關閉),工作還是會繼續跑;
// 下次重新點圖示打開時,會用 chrome.storage 記住的 job_id 去問伺服器目前進度,
// 接續顯示,不會遺失。

const SERVER = "http://127.0.0.1:8765";
const POLL_INTERVAL_MS = 800;

const STAGE_LABELS = {
  queued: "準備中",
  metadata: "讀取影片資訊",
  download: "下載音軌",
  transcribe: "本機語音辨識",
  summarize: "AI 生成重點摘要",
  chapters: "AI 尋找重點時間點",
  done: "完成",
};

let currentVideoId = null;
let currentVideoUrl = null;
let currentTabId = null;
let pollTimer = null;

const el = (id) => document.getElementById(id);

function fmtTime(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function connectErrorMessage(err) {
  const msg = String(err && err.message ? err.message : err);
  if (msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
    return "連不到本機摘要伺服器，請確認已雙擊「啟動摘要伺服器.app」";
  }
  return msg;
}

function setRunningUI(running) {
  el("start-btn").style.display = running ? "none" : "block";
  el("cancel-btn").style.display = running ? "block" : "none";
  el("hint").style.display = running ? "block" : "none";
}

function setProgress(stage, percent, message) {
  el("progress-area").style.display = "block";
  el("progress-stage").textContent = STAGE_LABELS[stage] || "處理中";
  el("progress-bar-fill").style.width = Math.max(0, Math.min(100, percent || 0)) + "%";
  el("progress-text").textContent = message || "";
}

function hideProgress() {
  el("progress-area").style.display = "none";
}

function showError(message) {
  el("error-area").style.display = "block";
  el("error-area").textContent = "⚠️ " + message;
}

function hideError() {
  el("error-area").style.display = "none";
  el("error-area").textContent = "";
}

function seekActiveTab(seconds) {
  if (!currentTabId) return;
  chrome.tabs.sendMessage(currentTabId, { type: "SEEK", seconds }, () => {
    // 找不到 content script(例如分頁已經跳走或重新整理過)就算了,不用特別處理
    void chrome.runtime.lastError;
  });
}

function showResult(data) {
  el("result-area").style.display = "block";
  if (data.title) el("video-title").textContent = data.title;

  const list = el("chapters-list");
  list.innerHTML = "";
  if (Array.isArray(data.chapters) && data.chapters.length) {
    data.chapters.forEach((ch) => {
      const row = document.createElement("div");
      row.className = "chapter-row";
      const time = document.createElement("span");
      time.className = "chapter-time";
      time.textContent = fmtTime(ch.time);
      row.appendChild(time);
      row.appendChild(document.createTextNode(ch.label));
      row.addEventListener("click", () => seekActiveTab(ch.time));
      list.appendChild(row);
    });
  } else {
    const empty = document.createElement("div");
    empty.style.opacity = "0.6";
    empty.textContent = "(沒有偵測到明顯的章節轉折點)";
    list.appendChild(empty);
  }

  el("summary-text").textContent = data.summary || "(沒有生成摘要)";
}

async function startJob() {
  hideError();
  el("result-area").style.display = "none";
  setRunningUI(true);
  setProgress("queued", 0, "送出工作中…");

  try {
    const resp = await fetch(`${SERVER}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: currentVideoUrl }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `伺服器回應 ${resp.status}`);

    await chrome.storage.local.set({ [currentVideoId]: { jobId: data.job_id } });
    pollJob(data.job_id);
  } catch (err) {
    setRunningUI(false);
    hideProgress();
    showError(connectErrorMessage(err));
  }
}

function pollJob(jobId) {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const resp = await fetch(`${SERVER}/jobs/${jobId}`);
      const data = await resp.json();

      if (resp.status === 404) {
        clearInterval(pollTimer);
        setRunningUI(false);
        hideProgress();
        chrome.storage.local.remove(currentVideoId);
        showError("找不到這個工作了(伺服器可能重啟過)，請重新整理一次");
        return;
      }

      if (data.status === "running") {
        setProgress(data.stage, data.percent, data.message);
        return;
      }

      clearInterval(pollTimer);
      setRunningUI(false);

      if (data.status === "done") {
        // 故意不清 storage 裡的 jobId 對應——這樣關掉 popup 再打開時,
        // resumeIfJobInProgress() 才能找到同一支影片已經整理好的結果直接顯示,
        // 不用重新跑一次本機轉錄。
        setProgress("done", 100, "完成");
        showResult(data.result);
      } else if (data.status === "cancelled") {
        chrome.storage.local.remove(currentVideoId);
        hideProgress();
        showError("已取消整理");
      } else {
        chrome.storage.local.remove(currentVideoId);
        hideProgress();
        showError(data.error || "整理失敗");
      }
    } catch (err) {
      clearInterval(pollTimer);
      setRunningUI(false);
      hideProgress();
      showError(connectErrorMessage(err));
    }
  }, POLL_INTERVAL_MS);
}

async function cancelJob() {
  const stored = await chrome.storage.local.get(currentVideoId);
  const jobId = stored[currentVideoId]?.jobId;
  if (!jobId) return;
  el("cancel-btn").disabled = true;
  try {
    await fetch(`${SERVER}/jobs/${jobId}/cancel`, { method: "POST" });
  } catch (err) {
    // 取消請求本身連不上就算了,下一次輪詢會看到目前狀態
  }
  el("cancel-btn").disabled = false;
}

function saveDraft() {
  const btn = el("save-btn");
  btn.textContent = "存檔中…";
  btn.disabled = true;
  fetch(`${SERVER}/save-draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: currentVideoUrl }),
  })
    .then((r) => r.json().then((data) => ({ ok: r.ok, data })))
    .then(({ ok, data }) => {
      if (ok) {
        btn.textContent = "✅ 已存草稿：" + data.path.split("/").pop();
      } else {
        btn.textContent = "存檔失敗，再按一次重試";
        btn.disabled = false;
      }
    })
    .catch(() => {
      btn.textContent = "存檔失敗，再按一次重試";
      btn.disabled = false;
    });
}

async function resumeIfJobInProgress() {
  const stored = await chrome.storage.local.get(currentVideoId);
  const jobId = stored[currentVideoId]?.jobId;
  if (!jobId) return;

  try {
    const resp = await fetch(`${SERVER}/jobs/${jobId}`);
    const data = await resp.json();

    if (resp.status === 404) {
      chrome.storage.local.remove(currentVideoId);
      return;
    }
    if (data.status === "running") {
      setRunningUI(true);
      setProgress(data.stage, data.percent, data.message);
      pollJob(jobId);
    } else if (data.status === "done") {
      // 保留 storage 裡的 jobId,下次再打開 popup 還能繼續找到這份結果
      setProgress("done", 100, "完成");
      showResult(data.result);
    } else {
      chrome.storage.local.remove(currentVideoId);
    }
  } catch (err) {
    // 伺服器目前連不上,不用特別顯示錯誤,使用者按「整理重點」時自然會看到
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isWatchPage = tab && tab.url && tab.url.includes("youtube.com/watch");

  if (!isWatchPage) {
    el("not-youtube").style.display = "block";
    return;
  }

  el("not-youtube").style.display = "none";
  el("start-btn").style.display = "block";

  currentTabId = tab.id;
  const url = new URL(tab.url);
  currentVideoId = url.searchParams.get("v");
  currentVideoUrl = `https://www.youtube.com/watch?v=${currentVideoId}`;
  el("video-title").textContent = (tab.title || "").replace(/ - YouTube$/, "");

  el("start-btn").addEventListener("click", startJob);
  el("cancel-btn").addEventListener("click", cancelJob);
  el("save-btn").addEventListener("click", saveDraft);

  await resumeIfJobInProgress();
}

// init() 出任何未預期的錯誤(例如權限不足導致 tab.url 讀不到)都要顯示出來,
// 不能讓畫面卡在初始的「請先開啟 YouTube 影片」文字,誤導使用者以為是自己
// 操作錯誤,其實是擴充功能本身出了問題。
init().catch((err) => {
  el("not-youtube").style.display = "none";
  showError("擴充功能初始化失敗：" + (err && err.message ? err.message : err));
});
