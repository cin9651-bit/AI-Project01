// Playlists are small, infrequently-changed JSON -> localStorage is sufficient,
// no need for IndexedDB's async/versioning overhead at this scale.
const PLAYLISTS_KEY = 'gtw:playlists'
// Active game state is mirrored to sessionStorage on every change so an
// accidental reload / screen lock mid-party doesn't wipe the scoreboard.
const ACTIVE_GAME_KEY = 'gtw:activeGame'
// Per-song metadata (title / artist / year / genders) that the host fills in
// from the app, overlaid on top of catalog.json at read time. catalog.json
// is a static build asset the browser can't write back to, so anything
// edited in-app has to live here instead.
const SONG_TAGS_KEY = 'gtw:songTags'

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

// ---- Playlists ----

export function getPlaylists() {
  try {
    return JSON.parse(localStorage.getItem(PLAYLISTS_KEY)) ?? []
  } catch {
    return []
  }
}

export function savePlaylist({ id, name, songIds }) {
  const playlists = getPlaylists()
  if (id) {
    const idx = playlists.findIndex((p) => p.id === id)
    if (idx !== -1) {
      playlists[idx] = { ...playlists[idx], name, songIds }
      localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists))
      return playlists[idx]
    }
  }
  const playlist = { id: uid(), name, songIds, createdAt: Date.now() }
  playlists.push(playlist)
  localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists))
  return playlist
}

export function deletePlaylist(id) {
  const playlists = getPlaylists().filter((p) => p.id !== id)
  localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists))
}

// ---- Song tags (artist / era / gender overrides) ----

function getAllSongTags() {
  try {
    return JSON.parse(localStorage.getItem(SONG_TAGS_KEY)) ?? {}
  } catch {
    return {}
  }
}

export function getSongTag(songId) {
  return getAllSongTags()[songId] ?? {}
}

export function setSongTag(songId, patch) {
  const all = getAllSongTags()
  all[songId] = { ...all[songId], ...patch }
  localStorage.setItem(SONG_TAGS_KEY, JSON.stringify(all))
  return all[songId]
}

// ---- Active game ----

export const TOKENS_START = 2
export const WIN_TARGET_DEFAULT = 7

let activeGame = loadActiveGame()

function loadActiveGame() {
  try {
    const loaded = JSON.parse(sessionStorage.getItem(ACTIVE_GAME_KEY)) ?? null
    // Guards against a stale sessionStorage entry from a previous version of
    // the game-state schema (e.g. the old free-form-score model, or before
    // history/historyIndex existed) — without this, every function below
    // would crash trying to read properties that just aren't there, rather
    // than starting fresh.
    const schemaOk =
      loaded &&
      Array.isArray(loaded.history) &&
      typeof loaded.historyIndex === 'number' &&
      typeof loaded.turnIndex === 'number' &&
      Array.isArray(loaded.players) &&
      loaded.players.every((p) => Array.isArray(p.timeline) && typeof p.tokens === 'number')
    if (loaded && !schemaOk) {
      sessionStorage.removeItem(ACTIVE_GAME_KEY)
      return null
    }
    return loaded
  } catch {
    return null
  }
}

function persistActiveGame() {
  if (activeGame) {
    sessionStorage.setItem(ACTIVE_GAME_KEY, JSON.stringify(activeGame))
  } else {
    sessionStorage.removeItem(ACTIVE_GAME_KEY)
  }
}

export function getActiveGame() {
  return activeGame
}

function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function startGame({ playlistId, songIds, startMode, playerNames, winTarget }) {
  activeGame = {
    playlistId,
    songIds, // original full set, kept so "play again" can re-shuffle after the queue drains
    startMode, // 'beginning' | 'random'
    winTarget: winTarget || WIN_TARGET_DEFAULT,
    // timeline holds only song ids -- year/title are resolved by the caller
    // via catalog.js's mergedSong() at render time, so this module never
    // needs to import catalog.js (which itself imports this module for
    // getSongTag -- importing back would be a circular dependency).
    players: playerNames.map((name) => ({ id: uid(), name, tokens: TOKENS_START, timeline: [] })),
    turnIndex: 0,
    winnerId: null,
    finished: false,
    queue: shuffle(songIds), // ids not yet drawn
    history: [], // ids drawn so far, in play order — lets 上一題/下一題 revisit without re-drawing
    historyIndex: -1, // -1 = nothing drawn/shown yet
    totalCount: songIds.length,
    // Per-song round progress, keyed by song id. Persisted (not just kept in
    // host.js's local state) so leaving via 回首頁 and coming back with
    // 回到目前題目 doesn't wipe out an in-progress placement/challenge.
    roundStates: {},
  }
  persistActiveGame()
  return activeGame
}

// Moves forward: re-shows the next already-drawn song if 上一題 had moved
// back earlier, otherwise draws a fresh one from the queue. Returns null
// once there's nothing left in either direction.
export function goToNextSong() {
  if (!activeGame) return null
  if (activeGame.historyIndex < activeGame.history.length - 1) {
    activeGame.historyIndex += 1
  } else {
    if (activeGame.queue.length === 0) return null
    const [songId, ...rest] = activeGame.queue
    activeGame.queue = rest
    activeGame.history.push(songId)
    activeGame.historyIndex = activeGame.history.length - 1
  }
  persistActiveGame()
  return activeGame.history[activeGame.historyIndex]
}

export function goToPreviousSong() {
  if (!activeGame || activeGame.historyIndex <= 0) return null
  activeGame.historyIndex -= 1
  persistActiveGame()
  return activeGame.history[activeGame.historyIndex]
}

export function getCurrentSongId() {
  if (!activeGame || activeGame.historyIndex < 0) return null
  return activeGame.history[activeGame.historyIndex]
}

export function hasNextSong() {
  if (!activeGame) return false
  return activeGame.historyIndex < activeGame.history.length - 1 || activeGame.queue.length > 0
}

export function hasPreviousSong() {
  return !!activeGame && activeGame.historyIndex > 0
}

export function getPosition() {
  if (!activeGame) return { current: 0, total: 0 }
  return { current: activeGame.historyIndex + 1, total: activeGame.totalCount }
}

function defaultRound(activeTeamId) {
  return {
    activeTeamId,
    skipped: false,
    placement: null, // { teamId, index }
    challenge: null, // { teamId, index }
    resolved: false,
    outcome: null, // { wonBy: teamId|null, index }
    bonus: {
      title: { guess: '', revealed: false },
      artist: { guess: '', revealed: false },
      year: { guess: '', revealed: false },
    },
  }
}

// Merges onto fresh defaults rather than trusting a saved round verbatim: a
// round saved under an older/partial shape would otherwise leave newer
// fields `undefined`, which can render as the literal text "undefined" in
// the UI (bit us once already with the title/artist/era -> year rename).
// `bonus` is merged two levels deep (round -> field -> {guess,revealed}) so
// a round saved before a new guessable field -- or a new property on an
// existing field -- existed doesn't lose defaults wholesale.
export function getRound(songId) {
  if (!activeGame) return defaultRound(null)
  const saved = activeGame.roundStates[songId]
  const base = defaultRound(getCurrentTeam()?.id ?? null)
  const bonus = {}
  for (const key of Object.keys(base.bonus)) {
    bonus[key] = { ...base.bonus[key], ...saved?.bonus?.[key] }
  }
  return { ...base, ...saved, bonus }
}

export function setRound(songId, patch) {
  if (!activeGame) return
  activeGame.roundStates[songId] = { ...getRound(songId), ...patch }
  persistActiveGame()
}

export function getCurrentTeam() {
  return activeGame?.players[activeGame.turnIndex] ?? null
}

export function advanceTurn() {
  if (!activeGame) return
  activeGame.turnIndex = (activeGame.turnIndex + 1) % activeGame.players.length
  persistActiveGame()
}

export function spendSkipToken(teamId) {
  if (!activeGame) return false
  const team = activeGame.players.find((p) => p.id === teamId)
  if (!team || team.tokens <= 0) return false
  team.tokens -= 1
  const songId = getCurrentSongId()
  if (songId) setRound(songId, { skipped: true })
  else persistActiveGame()
  return true
}

export function setPlacement(index) {
  const songId = getCurrentSongId()
  if (!songId) return
  setRound(songId, { placement: { teamId: getCurrentTeam()?.id, index } })
}

export function spendChallengeToken(teamId, index) {
  if (!activeGame) return false
  const songId = getCurrentSongId()
  if (!songId) return false
  const round = getRound(songId)
  if (round.challenge !== null || teamId === round.activeTeamId) return false
  const team = activeGame.players.find((p) => p.id === teamId)
  if (!team || team.tokens <= 0) return false
  team.tokens -= 1
  setRound(songId, { challenge: { teamId, index } })
  return true
}

export function adjustTokens(teamId, delta) {
  if (!activeGame) return
  const team = activeGame.players.find((p) => p.id === teamId)
  if (team) {
    team.tokens = Math.max(0, team.tokens + delta)
    persistActiveGame()
  }
}

// Ties are treated as a correct placement on either side of the tied card
// (matches the real board game's house-rule handling of same-year cards).
export function isCorrectPlacement(years, newYear, index) {
  const before = years[index - 1]
  const after = years[index]
  if (before != null && newYear < before) return false
  if (after != null && newYear > after) return false
  return true
}

// The index a challenge/placement gap was *tapped* at is only meaningful
// relative to whichever timeline was on screen at the time (always the
// active team's, per renderPlacing) -- when a challenger steals the card,
// it lands in the *challenger's own* timeline instead, which can be a
// completely different length/order. Reusing the tapped index there would
// splice into the wrong slot (this is what caused years to come out of
// order, e.g. 2011 landing after 2024). Always recompute the correct
// sorted slot for whichever timeline the card actually ends up in.
export function sortedInsertIndex(years, year) {
  let i = 0
  while (i < years.length && years[i] < year) i++
  return i
}

// `wonBy` is the team id whose timeline the card should be inserted into, or
// null to discard it (both teams guessed wrong, or nobody attempted).
export function resolveRound(wonBy, index) {
  if (!activeGame) return
  const songId = getCurrentSongId()
  if (!songId) return
  if (wonBy) {
    const team = activeGame.players.find((p) => p.id === wonBy)
    if (team) {
      team.timeline.splice(index, 0, songId)
      if (team.timeline.length >= activeGame.winTarget) activeGame.winnerId = wonBy
    }
  }
  setRound(songId, { resolved: true, outcome: { wonBy, index } })
}

export function markFinished() {
  if (!activeGame) return
  activeGame.finished = true
  persistActiveGame()
}

export function endGame() {
  activeGame = null
  persistActiveGame()
}
