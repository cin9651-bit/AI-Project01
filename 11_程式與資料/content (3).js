// 不再自動注入任何懸浮按鈕/面板——所有 UI 都在點擊擴充功能圖示才跳出的
// popup 視窗裡(popup.html/popup.js)。這支 content script 只負責一件事:
// 收到 popup 傳來的「跳到某個時間點」訊息時,操控這個分頁裡的 <video> 元素。

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "SEEK") {
    const video = document.querySelector("video");
    if (video) {
      video.currentTime = msg.seconds;
      video.play().catch(() => {});
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, error: "在這個分頁上找不到播放器" });
    }
    return true;
  }
});
