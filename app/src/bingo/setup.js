import { loadCatalog, mergedSong } from '../catalog.js'
import { getPlaylists } from '../state.js'
import {
  requiredSongCount,
  startBingoGame,
  getBingoGame,
  endBingoGame,
  getCalledCount,
} from './state.js'

const GRID_OPTIONS = [
  [4, '4 x 4（16首歌，無中心格）'],
  [5, '5 x 5（24首歌＋中心自由格）'],
]

function shuffle(arr) {
  return [...arr].sort(() => Math.random() - 0.5)
}

export async function renderBingoSetup(container, { navigate }) {
  container.innerHTML = '<p class="loading">載入歌曲庫中…</p>'

  let catalog
  try {
    catalog = await loadCatalog()
  } catch (err) {
    container.innerHTML = `<p class="error">${err.message}</p>`
    return
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-bingo-setup'
  container.appendChild(root)

  let gridSize = 5
  let sourceId = 'ALL' // 'ALL' or a playlist id
  let poolSongIds = []
  let teams = ['隊伍 1', '隊伍 2']
  let winCondition = 'line'
  let showTitles = false
  let startError = ''

  function mergedCatalog() {
    return catalog.map(mergedSong)
  }

  function sourcePool() {
    if (sourceId === 'ALL') return mergedCatalog().filter((s) => s.id)
    const playlist = getPlaylists().find((p) => p.id === sourceId)
    if (!playlist) return []
    return playlist.songIds.map((id) => mergedCatalog().find((s) => s.id === id)).filter(Boolean)
  }

  function redrawPool() {
    const needed = requiredSongCount(gridSize)
    const pool = sourcePool()
    poolSongIds = shuffle(pool)
      .slice(0, needed)
      .map((s) => s.id)
  }
  redrawPool()

  function renderAll() {
    root.innerHTML = ''

    const switchBtn = document.createElement('button')
    switchBtn.className = 'btn btn-secondary'
    switchBtn.textContent = '🔀 切換遊戲模式'
    switchBtn.addEventListener('click', () => navigate('home'))
    root.appendChild(switchBtn)

    const heading = document.createElement('h2')
    heading.textContent = '🎯 音樂賓果'
    root.appendChild(heading)

    const activeGame = getBingoGame()
    if (activeGame) {
      const resumeSection = document.createElement('section')
      resumeSection.innerHTML = '<h2>🎮 賓果局進行中</h2>'
      const status = document.createElement('p')
      status.className = 'hint'
      status.textContent = `已抽 ${getCalledCount()} 首`
      resumeSection.appendChild(status)

      const resumeBtn = document.createElement('button')
      resumeBtn.className = 'btn btn-primary btn-large'
      resumeBtn.textContent = '▶️ 回到目前賓果局'
      resumeBtn.addEventListener('click', () => navigate('bingoHost'))
      resumeSection.appendChild(resumeBtn)

      const endBtn = document.createElement('button')
      endBtn.className = 'btn btn-secondary'
      endBtn.textContent = '🆕 結束並開新局'
      endBtn.addEventListener('click', () => {
        endBingoGame()
        renderAll()
      })
      resumeSection.appendChild(endBtn)
      root.appendChild(resumeSection)
    }

    // ---- Grid size ----
    const gridSection = document.createElement('section')
    gridSection.innerHTML = '<h2>1. 賓果卡大小</h2>'
    const gridSelect = document.createElement('select')
    gridSelect.className = 'filter-select'
    GRID_OPTIONS.forEach(([value, label]) => {
      const opt = document.createElement('option')
      opt.value = String(value)
      opt.textContent = label
      if (value === gridSize) opt.selected = true
      gridSelect.appendChild(opt)
    })
    gridSelect.addEventListener('change', () => {
      gridSize = Number(gridSelect.value)
      redrawPool()
      renderAll()
    })
    gridSection.appendChild(gridSelect)
    root.appendChild(gridSection)

    // ---- Song pool ----
    const poolSection = document.createElement('section')
    poolSection.innerHTML = `<h2>2. 選歌池（需要 ${requiredSongCount(gridSize)} 首）</h2>`

    const sourceSelect = document.createElement('select')
    sourceSelect.className = 'playlist-select'
    const allOpt = document.createElement('option')
    allOpt.value = 'ALL'
    allOpt.textContent = `🎵 全曲庫（${catalog.length} 首）`
    if (sourceId === 'ALL') allOpt.selected = true
    sourceSelect.appendChild(allOpt)
    getPlaylists().forEach((p) => {
      const opt = document.createElement('option')
      opt.value = p.id
      opt.textContent = `${p.name}（${p.songIds.length} 首）`
      if (p.id === sourceId) opt.selected = true
      sourceSelect.appendChild(opt)
    })
    sourceSelect.addEventListener('change', () => {
      sourceId = sourceSelect.value
      redrawPool()
      renderAll()
    })
    poolSection.appendChild(sourceSelect)

    const poolSize = sourcePool().length
    const needed = requiredSongCount(gridSize)
    if (poolSize < needed) {
      const warn = document.createElement('p')
      warn.className = 'inline-error'
      warn.textContent = `這個來源只有 ${poolSize} 首歌，不夠 ${needed} 首，請換一個歌單或改用全曲庫`
      poolSection.appendChild(warn)
    }

    const redrawBtn = document.createElement('button')
    redrawBtn.className = 'btn btn-secondary'
    redrawBtn.textContent = '🎲 重新抽選這局要用的歌'
    redrawBtn.addEventListener('click', () => {
      redrawPool()
      renderAll()
    })
    poolSection.appendChild(redrawBtn)

    const revealLabel = document.createElement('label')
    revealLabel.className = 'song-checkbox'
    const revealCb = document.createElement('input')
    revealCb.type = 'checkbox'
    revealCb.checked = showTitles
    revealCb.addEventListener('change', () => {
      showTitles = revealCb.checked
      renderAll()
    })
    revealLabel.appendChild(revealCb)
    revealLabel.append(' 🔍 顯示歌名（僅供核對用，注意勿讓玩家看到）')
    poolSection.appendChild(revealLabel)

    const poolList = document.createElement('p')
    poolList.className = 'hint'
    const poolSongs = poolSongIds.map((id) => mergedCatalog().find((s) => s.id === id)).filter(Boolean)
    poolList.textContent = showTitles
      ? poolSongs.map((s) => s.title).join('、')
      : `已抽 ${poolSongs.length} / ${needed} 首（勾選「顯示歌名」核對內容）`
    poolSection.appendChild(poolList)

    root.appendChild(poolSection)

    // ---- Teams ----
    const teamsSection = document.createElement('section')
    teamsSection.innerHTML = '<h2>3. 隊伍</h2>'
    const teamsList = document.createElement('div')
    teamsList.className = 'players-list'
    function renderTeams() {
      teamsList.innerHTML = ''
      teams.forEach((name, idx) => {
        const row = document.createElement('div')
        row.className = 'player-row'
        const input = document.createElement('input')
        input.type = 'text'
        input.value = name
        input.className = 'text-input'
        input.addEventListener('input', () => {
          teams[idx] = input.value
        })
        row.appendChild(input)

        const removeBtn = document.createElement('button')
        removeBtn.className = 'btn btn-secondary btn-remove'
        removeBtn.textContent = '✕'
        removeBtn.addEventListener('click', () => {
          teams.splice(idx, 1)
          renderTeams()
        })
        row.appendChild(removeBtn)
        teamsList.appendChild(row)
      })
    }
    renderTeams()
    teamsSection.appendChild(teamsList)

    const addTeamBtn = document.createElement('button')
    addTeamBtn.className = 'btn btn-secondary'
    addTeamBtn.textContent = '＋ 新增隊伍'
    addTeamBtn.addEventListener('click', () => {
      teams.push(`隊伍 ${teams.length + 1}`)
      renderTeams()
    })
    teamsSection.appendChild(addTeamBtn)
    root.appendChild(teamsSection)

    // ---- Win condition ----
    const optionsSection = document.createElement('section')
    optionsSection.innerHTML = '<h2>4. 獲勝條件</h2>'
    const winSelect = document.createElement('select')
    winSelect.className = 'filter-select'
    ;[
      ['line', '一線（任一橫排／直排／對角線）'],
      ['blackout', '滿貫（整張卡都要連線）'],
    ].forEach(([value, label]) => {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = label
      if (value === winCondition) opt.selected = true
      winSelect.appendChild(opt)
    })
    winSelect.addEventListener('change', () => {
      winCondition = winSelect.value
    })
    optionsSection.appendChild(winSelect)
    const winHint = document.createElement('p')
    winHint.className = 'hint'
    winHint.textContent = '主持人依序抽歌播放並公布歌名，各隊在自己的卡片上點格子做記號；系統會自動判斷是否真的連成一線，達成後不會強制結束遊戲，主持人可自行決定何時收尾。'
    optionsSection.appendChild(winHint)
    root.appendChild(optionsSection)

    // ---- Start ----
    const startSection = document.createElement('section')
    if (startError) {
      const errEl = document.createElement('p')
      errEl.className = 'inline-error'
      errEl.textContent = startError
      startSection.appendChild(errEl)
    }
    const startBtn = document.createElement('button')
    startBtn.className = 'btn btn-primary btn-large'
    startBtn.textContent = '開始賓果！'
    startBtn.addEventListener('click', () => {
      const cleanTeams = teams.map((n) => n.trim()).filter(Boolean)
      if (cleanTeams.length === 0) {
        startError = '請至少輸入一支隊伍'
        renderAll()
        return
      }
      if (poolSongIds.length < requiredSongCount(gridSize)) {
        startError = `選歌池不夠 ${requiredSongCount(gridSize)} 首，請換來源或重新抽選`
        renderAll()
        return
      }
      startError = ''
      startBingoGame({ poolSongIds, gridSize, teamNames: cleanTeams, winCondition })
      navigate('bingoHost')
    })
    startSection.appendChild(startBtn)
    root.appendChild(startSection)
  }

  renderAll()
}
