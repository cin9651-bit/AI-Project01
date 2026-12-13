import { loadCatalog, songUrl } from '../catalog.js'
import { loadLyrics } from '../lyrics.js'
import {
  getLyricGame,
  drawNext,
  hasMoreRounds,
  revealCurrent,
  awardPoint,
  adjustScore,
  markFinished,
} from './state.js'
import * as player from '../components/audioPlayer.js'

export async function renderLyricHost(container, { navigate }) {
  const game = getLyricGame()
  if (!game) {
    navigate('lyricSetup')
    return
  }

  const catalog = await loadCatalog()
  const lyricsBySongId = await loadLyrics()
  const catalogById = (id) => catalog.find((s) => s.id === id)

  let isPlaying = false
  let loadError = false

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

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-lyricblank-host'
  container.appendChild(root)

  const goHome = withGuard(async () => {
    player.pause()
    isPlaying = false
    navigate('lyricSetup')
  })

  async function drawRound() {
    const round = drawNext(lyricsBySongId)
    if (!round) {
      markFinished()
      render()
      return
    }
    loadError = false
    isPlaying = true
    render()
    window.scrollTo({ top: 0 })
    const song = catalogById(round.songId)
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

    root.appendChild(renderTeamScores())

    if (game.winnerId) {
      root.appendChild(renderWon())
    } else {
      root.appendChild(renderRound())
    }

    const endSection = document.createElement('section')
    const endBtn = document.createElement('button')
    endBtn.className = 'btn btn-secondary btn-large'
    endBtn.textContent = '🏁 結束並查看名次'
    endBtn.addEventListener('click', () => {
      player.pause()
      navigate('lyricEnd')
    })
    endSection.appendChild(endBtn)
    root.appendChild(endSection)
  }

  function renderTeamScores() {
    const section = document.createElement('section')
    game.teams.forEach((team) => {
      const row = document.createElement('div')
      row.className = 'scoreboard-row'
      const name = document.createElement('span')
      name.className = 'scoreboard-name'
      name.textContent = team.name
      row.appendChild(name)
      const score = document.createElement('span')
      score.className = 'scoreboard-score'
      score.textContent = `${team.score} / ${game.targetScore}`
      row.appendChild(score)

      const minusBtn = document.createElement('button')
      minusBtn.className = 'btn btn-undo btn-token-adjust'
      minusBtn.textContent = '－'
      minusBtn.addEventListener('click', () => {
        adjustScore(team.id, -1)
        render()
      })
      row.appendChild(minusBtn)

      const plusBtn = document.createElement('button')
      plusBtn.className = 'btn btn-score btn-token-adjust'
      plusBtn.textContent = `${team.name} +1`
      plusBtn.disabled = !game.current || !game.current.revealed
      plusBtn.addEventListener(
        'click',
        withGuard(() => {
          awardPoint(team.id)
          render()
        }),
      )
      row.appendChild(plusBtn)

      section.appendChild(row)
    })
    return section
  }

  function renderWon() {
    const wrap = document.createElement('div')
    wrap.className = 'win-banner'
    const winner = game.teams.find((t) => t.id === game.winnerId)
    wrap.innerHTML = `<h2>🏆 ${winner?.name} 獲勝！</h2>`
    return wrap
  }

  function renderRound() {
    const wrap = document.createElement('div')
    wrap.className = 'stage'
    const current = game.current

    if (loadError) {
      const err = document.createElement('p')
      err.className = 'error'
      err.textContent = '⚠️ 歌曲載入失敗（可能是離線或檔案遺失），可以直接抽下一題'
      wrap.appendChild(err)
    }

    if (!current) {
      const hint = document.createElement('p')
      hint.className = 'hint'
      hint.textContent = game.finished || !hasMoreRounds() ? '🎵 題目已經抽完了' : '按下方按鈕開始第一題'
      wrap.appendChild(hint)
    } else {
      const song = catalogById(current.songId)
      const info = document.createElement('p')
      info.className = 'now-playing'
      info.innerHTML = `<strong>${song.title}</strong>${song.artist ? '　' + song.artist : ''}`
      wrap.appendChild(info)

      const lineDisplay = document.createElement('p')
      lineDisplay.className = 'lyric-blank-line'
      lineDisplay.textContent = current.revealed ? current.line : current.masked
      wrap.appendChild(lineDisplay)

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

      if (!current.revealed) {
        const revealBtn = document.createElement('button')
        revealBtn.className = 'btn btn-primary btn-large'
        revealBtn.textContent = '👀 公布答案'
        revealBtn.addEventListener(
          'click',
          withGuard(async () => {
            revealCurrent()
            render()
          }),
        )
        wrap.appendChild(revealBtn)
      }
    }

    const drawBtn = document.createElement('button')
    drawBtn.className = 'btn btn-primary btn-large'
    drawBtn.disabled = game.finished || !hasMoreRounds()
    drawBtn.textContent = current ? '➡️ 下一題' : '🎲 抽第一題'
    drawBtn.addEventListener('click', withGuard(() => drawRound()))
    wrap.appendChild(drawBtn)

    return wrap
  }

  render()
}
