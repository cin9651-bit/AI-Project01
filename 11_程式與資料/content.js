// Auto-installed on every youtube.com page load (content script matches),
// no manual toggle needed -- this is the "automatically turns on whenever
// I'm watching YouTube" requirement. YouTube is a single-page app, so once
// injected this script stays alive across in-app navigation; it just keeps
// watching the DOM.
//
// IMPORTANT: this script only *detects* the skip button and reports its
// coordinates -- it does NOT call el.click() itself anymore. Verified
// empirically against multiple real ads that a plain synthetic click here
// never actually skips anything (the ad just runs its normal length
// regardless of how many times or how it's clicked); YouTube appears to
// require a genuinely trusted user gesture. The actual click is dispatched
// by background.js via chrome.debugger, which Chrome does treat as real.
;(() => {
  // Multiple selectors because YouTube has shipped several skip-button
  // markups over the years (desktop, "modern" redesign, overlay banner
  // close) and silently swaps them per A/B test cohort.
  const SKIP_SELECTORS = [
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-skip-ad-button',
    '.videoAdUiSkipButton',
    '.ytp-ad-skip-button-container button',
    'button.ytp-ad-skip-button-slot',
    '.ytp-ad-overlay-close-button',
    '.ytp-ad-overlay-close-icon',
  ]

  // Class names are the first line of defense but YouTube reshuffles them
  // often enough that a label-text fallback is worth having too -- scoped
  // to inside the player only, so it can't ever match the page's unrelated
  // accessibility "skip to content" link.
  const LABEL_PATTERN = /skip|略過|跳過/i

  function isVisible(el) {
    if (!el) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  function findTarget() {
    for (const selector of SKIP_SELECTORS) {
      const el = document.querySelector(selector)
      if (el && isVisible(el)) return el
    }
    const player = document.querySelector('.html5-video-player, #movie_player')
    if (!player) return null
    for (const el of player.querySelectorAll('button, [role="button"]')) {
      const label = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`
      if (LABEL_PATTERN.test(label) && isVisible(el)) return el
    }
    return null
  }

  // Re-sent every tick while the *same* button is still on screen (a
  // single dispatched click can be swallowed by timing/animation), but
  // only until it's gone -- avoids piling up redundant debugger commands
  // once the ad has actually been skipped.
  let lastKey = null
  let lastSentAt = 0

  function tick() {
    const el = findTarget()
    if (!el) {
      lastKey = null
      return
    }
    const key = el.id || el.className || el.textContent
    const now = Date.now()
    if (key === lastKey && now - lastSentAt < 600) return
    lastKey = key
    lastSentAt = now
    const rect = el.getBoundingClientRect()
    chrome.runtime.sendMessage({
      type: 'clickAt',
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    })
  }

  chrome.runtime.sendMessage({ type: 'ensureAttached' })

  // MutationObserver catches most DOM-node add/remove cases; the 400ms
  // poll is what actually catches the countdown-to-skippable transition,
  // since that's usually just a class/attribute flip on a node that was
  // already there -- so it's the reliable path, not just a fallback.
  const observer = new MutationObserver(tick)
  observer.observe(document.documentElement, { childList: true, subtree: true })
  setInterval(tick, 400)
  tick()
})()
