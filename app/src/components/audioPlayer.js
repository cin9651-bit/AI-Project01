// Thin wrapper around a single shared <audio> element.
//
// Gotchas this exists to handle:
// - Setting `currentTime` before the `loadedmetadata` event fires is a
//   silent no-op in most browsers (duration is NaN until then), so any
//   seek must wait for that event.
// - loadSong() (re)loads if needed rather than assuming a prior call already
//   primed the shared <audio> element. That assumption breaks after a page
//   reload — sessionStorage remembers which round we're on, but the
//   in-memory <audio> element doesn't survive a reload.
// - Without an 'error' listener, a missing/corrupt song file would leave
//   callers awaiting an event that never fires, hanging forever.

const audio = new Audio()
audio.preload = 'auto'

let currentSrc = null

function waitForMetadata() {
  if (!Number.isNaN(audio.duration) && audio.duration > 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const onLoaded = () => {
      audio.removeEventListener('error', onError)
      resolve()
    }
    const onError = () => {
      audio.removeEventListener('loadedmetadata', onLoaded)
      reject(new Error(`歌曲載入失敗: ${audio.src}`))
    }
    audio.addEventListener('loadedmetadata', onLoaded, { once: true })
    audio.addEventListener('error', onError, { once: true })
  })
}

export async function loadSong(url) {
  audio.pause()
  if (currentSrc !== url) {
    audio.src = url
    audio.load()
    currentSrc = url
  }
  await waitForMetadata()
  return audio.duration
}

// Loads (if needed) and starts playing the whole rest of the song from
// startSeconds — no auto-stop. The host controls pausing/stopping manually.
export async function play(url, startSeconds = 0) {
  await loadSong(url)
  audio.currentTime = Math.max(0, startSeconds)
  await audio.play()
  return { startSeconds }
}

export function pause() {
  audio.pause()
}

export function resume() {
  return audio.play()
}

// Restarts from the same start point used for the current song's play().
export async function replay(startSeconds) {
  audio.currentTime = Math.max(0, startSeconds)
  await audio.play()
}

export function stop() {
  audio.pause()
}

export function getCurrentTime() {
  return audio.currentTime
}

export function getDuration() {
  return Number.isNaN(audio.duration) ? 0 : audio.duration
}

// Used by the host screen's scrubber. Doesn't await metadata since it's
// only ever called after play()/loadSong() already resolved.
export function seek(seconds) {
  audio.currentTime = Math.max(0, seconds)
}

// Lets host.js react when a song finishes naturally (host didn't pause it
// in time) rather than leaving the UI stuck showing a "pause" control for
// audio that already stopped.
//
// Only one callback is kept per event (not a real event-listener list):
// renderHost() re-runs on every navigation back to the host screen, and
// each run would otherwise register another listener on this same shared
// <audio> element, stacking up duplicate callbacks across a page session.
let endedCallback = null
audio.addEventListener('ended', () => endedCallback?.())

export function onEnded(callback) {
  endedCallback = callback
}

let timeUpdateCallback = null
audio.addEventListener('timeupdate', () => timeUpdateCallback?.(audio.currentTime, audio.duration))

export function onTimeUpdate(callback) {
  timeUpdateCallback = callback
}
