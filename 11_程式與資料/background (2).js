// YouTube's skip-ad button only responds to a *trusted* user gesture --
// a plain DOM `el.click()` from a content script is provably not enough
// (verified empirically: repeated synthetic clicks across multiple real
// ads never shortened the ad, while one genuine OS-level click did).
// chrome.debugger's Input.dispatchMouseEvent is the one API that can
// produce a click Chrome treats as real, so the click itself happens
// here in the background service worker, not in content.js. The
// trade-off (unavoidable, not a bug): Chrome shows a permanent "is
// debugging this browser" bar on any tab this is attached to.

const attachedTabs = new Set()
const pendingAttach = new Map()

function attach(tabId) {
  if (attachedTabs.has(tabId)) return Promise.resolve()
  if (pendingAttach.has(tabId)) return pendingAttach.get(tabId)

  const promise = new Promise((resolve) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      // lastError fires if e.g. DevTools is already open on this tab --
      // nothing useful to do but skip this round, poll will retry later.
      if (!chrome.runtime.lastError) attachedTabs.add(tabId)
      pendingAttach.delete(tabId)
      resolve()
    })
  })
  pendingAttach.set(tabId, promise)
  return promise
}

function dispatchClick(tabId, x, y) {
  const params = { x, y, button: 'left', clickCount: 1 }
  chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { ...params, type: 'mousePressed' })
  chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { ...params, type: 'mouseReleased' })
}

chrome.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id
  if (!tabId) return

  if (message.type === 'ensureAttached') {
    attach(tabId)
  } else if (message.type === 'clickAt') {
    attach(tabId).then(() => {
      if (attachedTabs.has(tabId)) dispatchClick(tabId, message.x, message.y)
    })
  }
})

// The banner's own "Cancel" button force-detaches -- without this the
// extension would keep believing it's attached and silently stop working
// until the tab is reloaded.
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId) attachedTabs.delete(source.tabId)
})

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId)
  pendingAttach.delete(tabId)
})

// 曾經在這裡加過 onStartup 呼叫 native host、自動用
// --silent-debugger-extension-api 重開 Chrome 的邏輯 -- 拿掉了,因為這個
// 旗標從 Chrome 77 左右就已經過期失效,現代 Chrome 不會真的隱藏偵錯提示列,
// 留著只會平白無故把使用者的 Chrome 關掉重開,沒有任何好處。
