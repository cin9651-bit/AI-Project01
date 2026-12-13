import './style.css'
import { registerSW } from 'virtual:pwa-register'
import { renderHome } from './screens/home.js'
import { renderSetup } from './screens/setup.js'
import { renderHost } from './screens/host.js'
import { renderEnd } from './screens/end.js'
import { renderBingoSetup } from './bingo/setup.js'
import { renderBingoHost } from './bingo/host.js'
import { renderBingoEnd } from './bingo/end.js'
import { renderLyricSetup } from './lyricblank/setup.js'
import { renderLyricHost } from './lyricblank/host.js'
import { renderLyricEnd } from './lyricblank/end.js'
import { getActiveGame } from './state.js'
import { getBingoGame } from './bingo/state.js'
import { getLyricGame } from './lyricblank/state.js'

// Browsers only re-check a registered service worker's script for changes
// about once every 24h by default, so `registerType: 'autoUpdate'` alone
// can leave a returning visitor stuck on a stale cached build for a full
// day. Forcing an explicit check whenever the app becomes visible again
// (the common "reopen from home screen" case) plus a periodic background
// check closes that gap without the user ever having to clear site data.
registerSW({
  immediate: true,
  onRegisteredSW(swUrl, registration) {
    if (!registration) return
    registration.update()
    setInterval(() => registration.update(), 15 * 60 * 1000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update()
    })
  },
})

// Reduces (but doesn't guarantee-eliminate) the chance the browser evicts
// cached song audio under disk pressure between game nights.
if (navigator.storage?.persist) {
  navigator.storage.persist()
}

const app = document.getElementById('app')

const header = document.createElement('h1')
header.className = 'app-title'
header.textContent = '🎤 歌神爭霸賽'
app.appendChild(header)

const screenRoot = document.createElement('div')
app.appendChild(screenRoot)

const screens = {
  home: renderHome,
  setup: renderSetup,
  host: renderHost,
  end: renderEnd,
  bingoSetup: renderBingoSetup,
  bingoHost: renderBingoHost,
  bingoEnd: renderBingoEnd,
  lyricSetup: renderLyricSetup,
  lyricHost: renderLyricHost,
  lyricEnd: renderLyricEnd,
}

function navigate(screen) {
  screenRoot.innerHTML = ''
  screens[screen](screenRoot, { navigate })
}

// A game already mid-play jumps straight back in (unchanged behaviour from
// before the game picker existed); otherwise land on the picker so the
// player chooses which game to start.
navigate(
  getActiveGame() ? 'host' : getBingoGame() ? 'bingoHost' : getLyricGame() ? 'lyricHost' : 'home',
)
