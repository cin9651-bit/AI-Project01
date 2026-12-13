import { loadCatalog, songUrl, mergedSong } from '../catalog.js'
import {
  getBingoGame,
  drawNextBingoSong,
  hasMoreSongs,
  getCalledCount,
  toggleMark,
  getWinners,
  markFinished,
} from './state.js'
import * as player from '../components/audioPlayer.js'

export async function renderBingoHost(container, { navigate }) {
  const game = getBingoGame()
  if (!game) {
    navigate('bingoSetup')
    return
  }

  const catalog = await loadCatalog()
  const songById = (id) => (id ? mergedSong(catalog.find((s) => s.id === id)) : null)

  let isPlaying = false
  let loadError = false
  let activeTeamViewId = game.teams[0]?.id ?? null
  let markHint = ''

  // Guards every primary action button against a rapid double-tap firing
  // the handler twice before the first re-render has replaced the button.
  let busy = false
  function withGuard(handler) {
    return async (...args) => {
      if (busy) return
      busy = true
      try {
        await handler(...args)
      } finally {
        busy = false
      }
    }
  }

  player.onEnded(() => {
    isPlaying = false
    render()
  })

  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return '0:00'
    const m = Math.floor(seconds / 60)
    const s = Math.floor(seconds % 60)
    return `${m}:${String(s).padStart(2, '0')}`
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-bingo-host'
  container.appendChild(root)

  const goHome = withGuard(async () => {
    player.pause()
    isPlaying = false
    navigate('bingoSetup')
  })

  async function drawSong() {
    const songId = drawNextBingoSong()
    if (!songId) {
      markFinished()
      render()
      return
    }
    loadError = false
    isPlaying = true
    markHint = ''
    render()
    window.scrollTo({ top: 0 })
    const song = songById(songId)
    try {
      await player.play(songUrl(song), 0)
    } catch {
      loadError = true
      isPlaying = false
    }
    render()
  }

  function render() {
    root.innerHTML = ''

    const topBar = document.createElement('div')
    topBar.className = 'host-topbar'
    const homeBtn = document.createElement('button')
    homeBtn.className = 'btn btn-secondary'
    homeBtn.textContent = '🏠 回首頁'
    homeBtn.addEventListener('click', goHome)
    topBar.appendChild(homeBtn)
    root.appendChild(topBar)

    const progress = document.createElement('p')
    progress.className = 'progress-counter'
    progress.textContent = `已抽 ${getCalledCount()} / ${game.poolSongIds.length} 首`
    root.appendChild(progress)

    root.appendChild(renderWinnersBanner())
    root.appendChild(renderNowPlaying())
    root.appendChild(renderTeamTabs())
    root.appendChild(renderCard())
    root.appendChild(renderCalledHistory())

    const endSection = document.createElement('section')
    const endBtn = document.createElement('button')
    endBtn.className = 'btn btn-secondary btn-large'
    endBtn.textContent = '🏁 結束並查看名次'
    endBtn.addEventListener('click', () => {
      player.pause()
      navigate('bingoEnd')
    })
    endSection.appendChild(endBtn)
    root.appendChild(endSection)
  }

  function renderWinnersBanner() {
    const wrap = document.createElement('section')
    const winners = getWinners()
    const label = game.winCondition === 'blackout' ? '滿貫' : '連線'
    if (winners.length === 0) {
      wrap.innerHTML = `<p class="hint">目前還沒有隊伍${label}</p>`
      return wrap
    }
    const medal = ['🥇', '🥈', '🥉']
    wrap.innerHTML = `<h2>🎉 已${label}</h2>`
    winners.forEach((t, idx) => {
      const p = document.createElement('p')
      p.className = 'outcome-success'
      p.textContent = `${medal[idx] ?? '🎊'} ${t.name}`
      wrap.appendChild(p)
    })
    return wrap
  }

  function renderNowPlaying() {
    const wrap = document.createElement('section')
    wrap.className = 'stage'

    const current = songById(game.currentSongId)
    if (loadError) {
      const err = document.createElement('p')
      err.className = 'error'
      err.textContent = `⚠️「${current?.title ?? '這首歌'}」載入失敗（可能是離線或檔案遺失），可以按下方按鈕跳過`
      wrap.appendChild(err)
    } else if (current) {
      const status = document.createElement('p')
      status.className = 'now-playing'
      status.textContent = isPlaying ? '🎵 播放中' : '⏸ 已暫停'
      wrap.appendChild(status)

      const info = document.createElement('p')
      info.innerHTML = `<strong>${current.title}</strong>${current.artist ? '　' + current.artist : ''}`
      wrap.appendChild(info)

      const controls = document.createElement('div')
      controls.className = 'controls-row'

      if (isPlaying) {
        const pauseBtn = document.createElement('button')
        pauseBtn.className = 'btn btn-secondary'
        pauseBtn.textContent = '⏸ 暫停'
        pauseBtn.addEventListener('click', () => {
          player.pause()
          isPlaying = false
          render()
        })
        controls.appendChild(pauseBtn)
      } else {
        const resumeBtn = document.createElement('button')
        resumeBtn.className = 'btn btn-secondary'
        resumeBtn.textContent = '▶️ 繼續'
        resumeBtn.addEventListener('click', async () => {
          try {
            await player.resume()
            isPlaying = true
          } catch {
            loadError = true
          }
          render()
        })
        controls.appendChild(resumeBtn)
      }

      const replayBtn = document.createElement('button')
      replayBtn.className = 'btn btn-secondary'
      replayBtn.textContent = '🔁 重播'
      replayBtn.addEventListener('click', async () => {
        try {
          await player.replay(0)
          isPlaying = true
        } catch {
          loadError = true
        }
        render()
      })
      controls.appendChild(replayBtn)

      wrap.appendChild(controls)
    } else {
      const hint = document.createElement('p')
      hint.className = 'hint'
      hint.textContent = '按下方按鈕開始抽第一首歌'
      wrap.appendChild(hint)
    }

    const drawControls = document.createElement('div')
    if (game.finished || !hasMoreSongs()) {
      const doneMsg = document.createElement('p')
      doneMsg.className = 'hint'
      doneMsg.textContent = '🎵 歌單已經全部抽完'
      drawControls.appendChild(doneMsg)
    } else {
      const drawBtn = document.createElement('button')
      drawBtn.className = 'btn btn-primary btn-large'
      drawBtn.textContent = current ? '🎲 抽下一首' : '🎲 抽第一首歌'
      drawBtn.addEventListener('click', withGuard(() => drawSong()))
      drawControls.appendChild(drawBtn)
    }
    wrap.appendChild(drawControls)

    return wrap
  }

  function renderTeamTabs() {
    const wrap = document.createElement('div')
    wrap.className = 'controls-row'
    game.teams.forEach((team) => {
      const btn = document.createElement('button')
      const isActive = team.id === activeTeamViewId
      btn.className = isActive ? 'btn btn-primary' : 'btn btn-secondary'
      const marked = team.marks.filter(Boolean).length
      btn.textContent = `${team.name}（${marked}/${team.marks.length}）${team.lineAt !== null ? '🎉' : ''}`
      btn.addEventListener('click', () => {
        activeTeamViewId = team.id
        markHint = ''
        render()
      })
      wrap.appendChild(btn)
    })
    return wrap
  }

  function renderCard() {
    const wrap = document.createElement('section')
    const team = game.teams.find((t) => t.id === activeTeamViewId)
    if (!team) return wrap

    if (markHint) {
      const hint = document.createElement('p')
      hint.className = 'hint'
      hint.textContent = markHint
      wrap.appendChild(hint)
    }

    const grid = document.createElement('div')
    grid.className = 'bingo-grid'
    grid.style.gridTemplateColumns = `repeat(${game.gridSize}, 1fr)`

    team.cells.forEach((songId, idx) => {
      const cell = document.createElement('button')
      cell.className = 'bingo-cell'
      const marked = team.marks[idx]
      if (marked) cell.classList.add('bingo-cell-marked')

      if (songId === null) {
        cell.classList.add('bingo-cell-free')
        cell.textContent = '⭐ 自由格'
        cell.disabled = true
      } else {
        const song = songById(songId)
        const called = game.calledSongIds.includes(songId)
        if (!called) cell.classList.add('bingo-cell-uncalled')
        cell.textContent = song?.title ?? '（未知歌曲）'
        cell.addEventListener('click', () => {
          const ok = toggleMark(team.id, idx)
          markHint = ok ? '' : '這首還沒被抽到喔，抽到之後才能標記'
          render()
        })
      }
      grid.appendChild(cell)
    })
    wrap.appendChild(grid)
    return wrap
  }

  function renderCalledHistory() {
    const details = document.createElement('details')
    details.className = 'collapsible-section'
    const summary = document.createElement('summary')
    summary.textContent = `📜 已抽歌曲清單（${game.calledSongIds.length}）`
    details.appendChild(summary)
    const list = document.createElement('ol')
    game.calledSongIds.forEach((id) => {
      const song = songById(id)
      const li = document.createElement('li')
      li.textContent = `${song?.title ?? '（未知歌曲）'}${song?.artist ? '　' + song.artist : ''}`
      list.appendChild(li)
    })
    details.appendChild(list)
    return details
  }

  if (game.currentSongId) {
    isPlaying = false
    player
      .loadSong(songUrl(songById(game.currentSongId)))
      .then(() => render())
      .catch(() => {
        loadError = true
        render()
      })
  }

  render()
}
