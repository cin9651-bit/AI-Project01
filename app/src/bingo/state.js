// State for 音樂賓果 (Music Bingo). Deliberately kept separate from
// ../state.js (歌神爭霸賽's timeline/turn/token model) rather than bolted
// onto it — the two games share nothing structurally (no turns, no tokens,
// no per-round placement), and keeping them apart means a bug in one game's
// state machine can't corrupt the other's saved game mid-party.
//
// Unlike 歌神爭霸賽 (draw → guess → reveal as separate steps), real Music
// Bingo announces the song the moment it plays — there's no suspense phase
// to model, so "draw" and "call" are the same action here.

const ACTIVE_KEY = 'gtw:bingoActiveGame'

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
      typeof loaded.gridSize === 'number' &&
      loaded.teams.every((t) => Array.isArray(t.cells) && Array.isArray(t.marks))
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

export function getBingoGame() {
  return activeGame
}

export function endBingoGame() {
  activeGame = null
  persist()
}

// ---- Card geometry ----

// Odd grid sizes get a free center space (classic bingo convention); even
// sizes (e.g. 4x4) have no center cell, so every slot needs a song.
function freeIndexFor(gridSize) {
  return gridSize % 2 === 1 ? Math.floor((gridSize * gridSize) / 2) : -1
}

export function requiredSongCount(gridSize) {
  const total = gridSize * gridSize
  return freeIndexFor(gridSize) >= 0 ? total - 1 : total
}

function buildCard(poolSongIds, gridSize) {
  const total = gridSize * gridSize
  const freeIndex = freeIndexFor(gridSize)
  const shuffled = shuffle(poolSongIds)
  const cells = []
  let si = 0
  for (let i = 0; i < total; i++) {
    cells.push(i === freeIndex ? null : shuffled[si++])
  }
  const marks = cells.map((c) => c === null) // free space starts pre-marked
  return { cells, marks }
}

function lineIndices(gridSize) {
  const lines = []
  for (let r = 0; r < gridSize; r++) {
    lines.push(Array.from({ length: gridSize }, (_, c) => r * gridSize + c))
  }
  for (let c = 0; c < gridSize; c++) {
    lines.push(Array.from({ length: gridSize }, (_, r) => r * gridSize + c))
  }
  lines.push(Array.from({ length: gridSize }, (_, i) => i * gridSize + i))
  lines.push(Array.from({ length: gridSize }, (_, i) => i * gridSize + (gridSize - 1 - i)))
  return lines
}

function hasLine(marks, gridSize) {
  return lineIndices(gridSize).some((line) => line.every((idx) => marks[idx]))
}

function hasBlackout(marks) {
  return marks.every(Boolean)
}

// ---- Game lifecycle ----

export function startBingoGame({ poolSongIds, gridSize, teamNames, winCondition }) {
  activeGame = {
    poolSongIds,
    gridSize,
    winCondition, // 'line' | 'blackout'
    teams: teamNames.map((name) => {
      const { cells, marks } = buildCard(poolSongIds, gridSize)
      return { id: uid(), name, cells, marks, lineAt: null, blackoutAt: null }
    }),
    drawQueue: shuffle(poolSongIds),
    calledSongIds: [], // songs already drawn+played, in call order — what's markable
    currentSongId: null,
    finished: false,
  }
  persist()
  return activeGame
}

// Draws (and immediately "calls") the next song. Returns the drawn song id,
// or null once the pool is exhausted.
export function drawNextBingoSong() {
  if (!activeGame || activeGame.drawQueue.length === 0) return null
  const [songId, ...rest] = activeGame.drawQueue
  activeGame.drawQueue = rest
  activeGame.calledSongIds.push(songId)
  activeGame.currentSongId = songId
  persist()
  return songId
}

export function hasMoreSongs() {
  return !!activeGame && activeGame.drawQueue.length > 0
}

export function getCalledCount() {
  return activeGame?.calledSongIds.length ?? 0
}

// Only lets a cell be marked once its song has actually been drawn — closes
// off "marking ahead" on a card whose song hasn't played yet.
export function toggleMark(teamId, cellIndex) {
  if (!activeGame) return false
  const team = activeGame.teams.find((t) => t.id === teamId)
  if (!team) return false
  const songId = team.cells[cellIndex]
  if (songId !== null && !activeGame.calledSongIds.includes(songId)) return false
  team.marks[cellIndex] = !team.marks[cellIndex]
  recomputeWinState(team)
  persist()
  return true
}

function recomputeWinState(team) {
  const calledCount = activeGame.calledSongIds.length
  if (team.lineAt === null && hasLine(team.marks, activeGame.gridSize)) {
    team.lineAt = calledCount
  }
  if (team.blackoutAt === null && hasBlackout(team.marks)) {
    team.blackoutAt = calledCount
  }
}

// Teams that have hit the configured win condition, in the order they got
// there — the host decides when (or whether) to actually end the game on
// this, so reaching it doesn't auto-finish anything.
export function getWinners() {
  if (!activeGame) return []
  const field = activeGame.winCondition === 'blackout' ? 'blackoutAt' : 'lineAt'
  return activeGame.teams
    .filter((t) => t[field] !== null)
    .sort((a, b) => a[field] - b[field])
}

export function markFinished() {
  if (!activeGame) return
  activeGame.finished = true
  persist()
}
