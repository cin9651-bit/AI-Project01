// State for 消音挑戰 (lyric fill-in-the-blank). Independent from ../state.js
// and ../bingo/state.js for the same reason those two are independent of
// each other — no shared turn/token/card model to accidentally corrupt.
//
// Unlike a real synced-lyrics game, this doesn't need the mp3 to be
// time-aligned with the displayed line at all: the song just plays from the
// beginning for atmosphere while a random line from lyrics.json is shown
// with a chunk of characters masked out. See [[reference_geshen_deployment]]
// equivalent note in memory — the masking is char-run based (no Chinese
// word segmentation needed) rather than picking a "keyword".

const ACTIVE_KEY = 'gtw:lyricBlankActiveGame'

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

let activeGame = loadActiveGame()

function loadActiveGame() {
  try {
    const loaded = JSON.parse(sessionStorage.getItem(ACTIVE_KEY)) ?? null
    const schemaOk =
      loaded &&
      Array.isArray(loaded.poolSongIds) &&
      Array.isArray(loaded.teams) &&
      Array.isArray(loaded.queue) &&
      typeof loaded.targetScore === 'number'
    if (loaded && !schemaOk) {
      sessionStorage.removeItem(ACTIVE_KEY)
      return null
    }
    return loaded
  } catch {
    return null
  }
}

function persist() {
  if (activeGame) {
    sessionStorage.setItem(ACTIVE_KEY, JSON.stringify(activeGame))
  } else {
    sessionStorage.removeItem(ACTIVE_KEY)
  }
}

export function getLyricGame() {
  return activeGame
}

export function endLyricGame() {
  activeGame = null
  persist()
}

// Masks a contiguous run of ~45% of the line's characters (min 2, capped so
// at least one character stays visible on each side when the line is long
// enough) -- a whole-word/keyword mask would need Chinese segmentation,
// which this deliberately avoids.
export function maskLine(line) {
  const chars = [...line]
  const len = chars.length
  const maskLen = Math.max(2, Math.min(len - 1, Math.round(len * 0.45)))
  const maxStart = Math.max(0, len - maskLen)
  const start = Math.floor(Math.random() * (maxStart + 1))
  const masked = chars
    .map((c, i) => (i >= start && i < start + maskLen ? '▢' : c))
    .join('')
  return { masked, start, length: maskLen }
}

export function startLyricGame({ poolSongIds, teamNames, targetScore }) {
  // Queue holds every (songId, lineIndex) pair up front, shuffled once --
  // this guarantees no repeats within a game and an even spread across the
  // whole pool rather than re-rolling a fresh random pick each draw (which
  // could repeat the same song/line back-to-back).
  activeGame = {
    poolSongIds,
    teams: teamNames.map((name) => ({ id: uid(), name, score: 0 })),
    targetScore: targetScore || 5,
    queue: [], // filled by caller via setQueue() once lyrics.json is loaded
    current: null, // { songId, lineIndex, line, masked, revealed }
    winnerId: null,
    finished: false,
  }
  persist()
  return activeGame
}

// Split out from startLyricGame because building the queue needs each
// song's line count from lyrics.json, which lives in a separate fetched
// file the state module itself doesn't load (kept consistent with how
// catalog.js / state.js divide that responsibility for the other games).
export function setQueue(pairs) {
  if (!activeGame) return
  activeGame.queue = shuffle(pairs)
  persist()
}

export function hasMoreRounds() {
  return !!activeGame && activeGame.queue.length > 0
}

export function drawNext(lyricsBySongId) {
  if (!activeGame || activeGame.queue.length === 0) return null
  const [pair, ...rest] = activeGame.queue
  activeGame.queue = rest
  const song = lyricsBySongId[pair.songId]
  const line = song.lines[pair.lineIndex]
  const { masked } = maskLine(line)
  activeGame.current = {
    songId: pair.songId,
    lineIndex: pair.lineIndex,
    line,
    masked,
    revealed: false,
  }
  persist()
  return activeGame.current
}

export function revealCurrent() {
  if (!activeGame?.current) return
  activeGame.current.revealed = true
  persist()
}

export function awardPoint(teamId) {
  if (!activeGame) return
  const team = activeGame.teams.find((t) => t.id === teamId)
  if (!team) return
  team.score += 1
  if (team.score >= activeGame.targetScore) {
    activeGame.winnerId = team.id
  }
  persist()
}

export function adjustScore(teamId, delta) {
  if (!activeGame) return
  const team = activeGame.teams.find((t) => t.id === teamId)
  if (team) {
    team.score = Math.max(0, team.score + delta)
    persist()
  }
}

export function markFinished() {
  if (!activeGame) return
  activeGame.finished = true
  persist()
}
