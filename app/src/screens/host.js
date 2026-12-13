import { loadCatalog, songUrl, mergedSong } from '../catalog.js'
import {
  getActiveGame,
  goToNextSong,
  goToPreviousSong,
  getCurrentSongId,
  hasPreviousSong,
  getPosition,
  getRound,
  setRound,
  getCurrentTeam,
  advanceTurn,
  spendSkipToken,
  spendChallengeToken,
  setPlacement,
  adjustTokens,
  isCorrectPlacement,
  sortedInsertIndex,
  resolveRound,
  markFinished,
} from '../state.js'
import * as player from '../components/audioPlayer.js'
import { renderScoreboard } from '../components/scoreboard.js'
import { renderTimeline } from '../components/timeline.js'

const BONUS_FIELDS = [
  ['title', '歌名'],
  ['artist', '歌手'],
  ['year', '年代'],
]

function normalize(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '')
}

function lcsLength(a, b) {
  const dp = Array(a.length + 1)
    .fill(null)
    .map(() => Array(b.length + 1).fill(0))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }
  return dp[a.length][b.length]
}

function matchPercent(guess, answer) {
  const g = normalize(guess)
  const a = normalize(answer)
  if (!g || !a) return 0
  return Math.round((lcsLength(g, a) / a.length) * 100)
}

export async function renderHost(container, { navigate }) {
  const game = getActiveGame()
  if (!game) {
    navigate('setup')
    return
  }

  const catalog = await loadCatalog()

  let currentSongId = getCurrentSongId()
  let currentSong = currentSongId ? catalog.find((s) => s.id === currentSongId) : null
  let isPlaying = false
  let lastStart = 0
  let isScrubbing = false
  let loadError = false

  // Transient, not persisted: which gap the active team has tentatively
  // tapped but not yet confirmed, and which team (if any) has "armed"
  // itself to spend a challenge token. Losing these on an accidental
  // reload mid-tap is an acceptable trade-off for not syncing yet more
  // state — the committed placement/challenge (via setPlacement /
  // spendChallengeToken) IS persisted.
  let pendingGap = null
  let armedChallengerId = null
  let loopEnabled = false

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
    if (loopEnabled) {
      player
        .replay(lastStart)
        .then(() => render())
        .catch(() => {
          loadError = true
          isPlaying = false
          render()
        })
      return
    }
    isPlaying = false
    render()
  })
  player.onTimeUpdate((current, duration) => {
    if (isScrubbing) return
    const bar = root.querySelector('.progress-bar')
    const label = root.querySelector('.progress-time')
    if (bar && duration > 0) {
      bar.max = duration
      bar.value = current
    }
    if (label) {
      label.textContent = `${formatTime(current)} / ${formatTime(duration)}`
    }
  })

  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return '0:00'
    const m = Math.floor(seconds / 60)
    const s = Math.floor(seconds % 60)
    return `${m}:${String(s).padStart(2, '0')}`
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-host'
  container.appendChild(root)

  function teamById(id) {
    return game.players.find((p) => p.id === id)
  }

  function timelineCardsFor(team) {
    return team.timeline.map((id) => {
      const s = mergedSong(catalog.find((c) => c.id === id))
      return { id, year: s.year, title: s.title }
    })
  }

  function derivePhase() {
    if (game.winnerId) return 'won'
    if (game.finished) return 'deck-exhausted'
    if (loadError) return 'error'
    if (!currentSong) return 'idle'
    const round = getRound(currentSongId)
    return round.resolved ? 'revealed' : 'placing'
  }

  const goHome = withGuard(async () => {
    player.pause()
    isPlaying = false
    navigate('setup')
  })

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

    const position = getPosition()
    const progress = document.createElement('p')
    progress.className = 'progress-counter'
    progress.textContent = position.current > 0 ? `第 ${position.current} / ${position.total} 首` : `共 ${position.total} 首`
    root.appendChild(progress)

    root.appendChild(
      renderScoreboard(game.players, {
        activeTeamId: getCurrentTeam()?.id,
        winTarget: game.winTarget,
        onAdjustToken: withGuard((teamId, delta) => {
          adjustTokens(teamId, delta)
          render()
        }),
      }),
    )

    const stage = document.createElement('div')
    stage.className = 'stage'
    const phase = derivePhase()

    if (phase === 'won') {
      stage.appendChild(renderWon())
    } else if (phase === 'deck-exhausted') {
      stage.appendChild(renderDeckExhausted())
    } else if (phase === 'idle') {
      stage.appendChild(renderIdle())
    } else if (phase === 'error') {
      stage.appendChild(renderError())
    } else if (phase === 'placing') {
      stage.appendChild(renderPlaybackControls())
      stage.appendChild(renderPlacing())
    } else {
      stage.appendChild(renderPlaybackControls())
      stage.appendChild(renderRevealed())
    }

    root.appendChild(stage)
  }

  function renderIdle() {
    const wrap = document.createElement('div')
    const startBtn = document.createElement('button')
    startBtn.className = 'btn btn-primary btn-large'
    startBtn.textContent = `▶️ 輪到 ${getCurrentTeam()?.name}，抽歌！`
    startBtn.addEventListener('click', withGuard(() => drawSong()))
    wrap.appendChild(startBtn)
    return wrap
  }

  function renderError() {
    const wrap = document.createElement('div')
    const errMsg = document.createElement('p')
    errMsg.className = 'error'
    errMsg.textContent = `⚠️ 「${currentSong?.title ?? '這首歌'}」載入失敗（可能是離線或檔案遺失），已跳過`
    wrap.appendChild(errMsg)
    const skipBtn = document.createElement('button')
    skipBtn.className = 'btn btn-primary btn-large'
    skipBtn.textContent = '▶️ 下一首'
    skipBtn.addEventListener('click', withGuard(() => drawSong()))
    wrap.appendChild(skipBtn)
    return wrap
  }

  function renderWon() {
    const wrap = document.createElement('div')
    wrap.className = 'win-banner'
    const winner = teamById(game.winnerId)
    wrap.innerHTML = `<h2>🏆 ${winner?.name} 獲勝！</h2><p class="hint">已集滿 ${winner?.timeline.length} 張正確的牌</p>`
    const endBtn = document.createElement('button')
    endBtn.className = 'btn btn-primary btn-large'
    endBtn.textContent = '🏁 查看最終結果'
    endBtn.addEventListener('click', () => navigate('end'))
    wrap.appendChild(endBtn)
    return wrap
  }

  function renderDeckExhausted() {
    const wrap = document.createElement('div')
    wrap.className = 'deck-exhausted-banner'
    wrap.innerHTML = `<h2>🎵 歌單放完了</h2><p class="hint">沒有隊伍集滿 ${game.winTarget} 張牌，看誰的牌最多</p>`
    const endBtn = document.createElement('button')
    endBtn.className = 'btn btn-primary btn-large'
    endBtn.textContent = '🏁 查看排名'
    endBtn.addEventListener('click', () => navigate('end'))
    wrap.appendChild(endBtn)
    return wrap
  }

  function renderPlaybackControls() {
    const wrap = document.createElement('div')
    wrap.className = 'playback-controls'

    const status = document.createElement('p')
    status.className = 'now-playing'
    status.textContent = isPlaying ? '🎵 播放中，猜猜看！' : '⏸ 已暫停'
    wrap.appendChild(status)

    const progressWrap = document.createElement('div')
    progressWrap.className = 'progress-bar-wrap'
    const progressBar = document.createElement('input')
    progressBar.type = 'range'
    progressBar.className = 'progress-bar'
    progressBar.min = '0'
    progressBar.max = String(player.getDuration() || 0)
    progressBar.value = String(player.getCurrentTime() || 0)
    progressBar.addEventListener('pointerdown', () => {
      isScrubbing = true
    })
    progressBar.addEventListener('change', () => {
      player.seek(Number(progressBar.value))
      isScrubbing = false
    })
    progressWrap.appendChild(progressBar)
    const timeLabel = document.createElement('p')
    timeLabel.className = 'progress-time hint'
    timeLabel.textContent = `${formatTime(player.getCurrentTime())} / ${formatTime(player.getDuration())}`
    progressWrap.appendChild(timeLabel)
    wrap.appendChild(progressWrap)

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

    const rewindBtn = document.createElement('button')
    rewindBtn.className = 'btn btn-secondary'
    rewindBtn.textContent = '⏪ 快退10s'
    rewindBtn.addEventListener('click', () => {
      player.seek(Math.max(0, player.getCurrentTime() - 10))
      render()
    })
    controls.appendChild(rewindBtn)

    const forwardBtn = document.createElement('button')
    forwardBtn.className = 'btn btn-secondary'
    forwardBtn.textContent = '⏩ 快進10s'
    forwardBtn.addEventListener('click', () => {
      const duration = player.getDuration()
      player.seek(Math.min(duration || Infinity, player.getCurrentTime() + 10))
      render()
    })
    controls.appendChild(forwardBtn)

    const replayBtn = document.createElement('button')
    replayBtn.className = 'btn btn-secondary'
    replayBtn.textContent = '🔁 重播'
    replayBtn.addEventListener('click', async () => {
      try {
        await player.replay(lastStart)
        isPlaying = true
      } catch {
        loadError = true
      }
      render()
    })
    controls.appendChild(replayBtn)

    const loopBtn = document.createElement('button')
    loopBtn.className = loopEnabled ? 'btn btn-primary' : 'btn btn-secondary'
    loopBtn.textContent = loopEnabled ? '🔂 循環播放中' : '🔂 循環播放'
    loopBtn.addEventListener('click', () => {
      loopEnabled = !loopEnabled
      render()
    })
    controls.appendChild(loopBtn)

    wrap.appendChild(controls)
    return wrap
  }

  function renderPlacing() {
    const wrap = document.createElement('div')
    const round = getRound(currentSongId)
    const activeTeam = teamById(round.activeTeamId)
    const song = mergedSong(currentSong)

    if (round.skipped) {
      const skippedMsg = document.createElement('p')
      skippedMsg.className = 'hint'
      skippedMsg.textContent = `⏭ ${activeTeam?.name} 已用代幣跳過這首`
      wrap.appendChild(skippedMsg)
      return wrap
    }

    // A team's very first card has exactly one possible gap (the timeline
    // is empty) -- there's no real decision to make, so pre-select it
    // instead of making the host tap the single obvious gap every time.
    if (!round.placement && activeTeam.timeline.length === 0 && pendingGap === null) {
      pendingGap = 0
    }

    const heading = document.createElement('h3')
    heading.textContent = round.challenge
      ? `🎯 ${teamById(round.challenge.teamId)?.name} 搶答中…`
      : round.placement
        ? `${activeTeam?.name}：確認位置後可以公布年份`
        : `輪到 ${activeTeam?.name}：這首歌該插在時間軸哪裡？`
    wrap.appendChild(heading)

    wrap.appendChild(
      renderTimeline(timelineCardsFor(activeTeam), {
        primaryGap: round.placement ? round.placement.index : pendingGap,
        secondaryGap: round.challenge ? round.challenge.index : null,
        interactive: !round.placement || armedChallengerId !== null,
        onSelectGap: withGuard(async (index) => {
          if (armedChallengerId) {
            spendChallengeToken(armedChallengerId, index)
            armedChallengerId = null
          } else if (!round.placement) {
            pendingGap = index
          }
          render()
        }),
      }),
    )

    // Guessing year (via card placement above), title, and artist all
    // happens together right from the start of the round — the host can
    // reveal/hide each field on demand at any point, not just after 公布年份.
    wrap.appendChild(renderBonusPanel(round, song))

    const controls = document.createElement('div')
    controls.className = 'controls-row'

    if (!round.placement) {
      const skipBtn = document.createElement('button')
      skipBtn.className = 'btn btn-secondary'
      skipBtn.textContent = `⏭ 用代幣跳過（剩 ${activeTeam.tokens}）`
      skipBtn.disabled = activeTeam.tokens <= 0
      skipBtn.addEventListener(
        'click',
        withGuard(async () => {
          spendSkipToken(activeTeam.id)
          await drawSong()
        }),
      )
      controls.appendChild(skipBtn)

      const confirmBtn = document.createElement('button')
      confirmBtn.className = 'btn btn-primary'
      confirmBtn.textContent = '✅ 確認位置'
      confirmBtn.disabled = pendingGap === null
      confirmBtn.addEventListener(
        'click',
        withGuard(() => {
          setPlacement(pendingGap)
          pendingGap = null
          render()
        }),
      )
      controls.appendChild(confirmBtn)
    } else {
      if (!round.challenge) {
        game.players
          .filter((t) => t.id !== round.activeTeamId && t.tokens > 0)
          .forEach((t) => {
            const challengeBtn = document.createElement('button')
            challengeBtn.className = 'btn btn-secondary'
            challengeBtn.textContent =
              armedChallengerId === t.id ? `👆 點時間軸選 ${t.name} 猜的位置` : `🎯 ${t.name} 搶答（花1代幣）`
            challengeBtn.addEventListener(
              'click',
              withGuard(() => {
                armedChallengerId = armedChallengerId === t.id ? null : t.id
                render()
              }),
            )
            controls.appendChild(challengeBtn)
          })
      }

      const revealBtn = document.createElement('button')
      revealBtn.className = 'btn btn-primary btn-large'
      revealBtn.textContent = '🎉 公布年份'
      revealBtn.addEventListener('click', withGuard(() => revealYear()))
      controls.appendChild(revealBtn)
    }

    wrap.appendChild(controls)
    return wrap
  }

  function renderRevealed() {
    const wrap = document.createElement('div')
    const round = getRound(currentSongId)
    const song = mergedSong(currentSong)

    const answer = document.createElement('div')
    answer.className = 'answer-reveal'
    answer.innerHTML = `<h2>${song.year ?? '未知年份'}</h2><p class="hint">${song.title}${song.artist ? '　' + song.artist : ''}</p>`
    wrap.appendChild(answer)

    if (round.skipped) {
      const skippedMsg = document.createElement('p')
      skippedMsg.className = 'hint'
      skippedMsg.textContent = '⏭ 這首被跳過了'
      wrap.appendChild(skippedMsg)
    } else {
      const outcomeMsg = document.createElement('p')
      outcomeMsg.className = round.outcome?.wonBy ? 'outcome-success' : 'outcome-fail'
      const activeTeam = teamById(round.activeTeamId)
      const challengeTeam = round.challenge ? teamById(round.challenge.teamId) : null
      if (!round.outcome?.wonBy) {
        outcomeMsg.textContent = challengeTeam ? `❌ 兩隊都猜錯，卡片作廢` : `❌ ${activeTeam?.name} 放錯了，卡片作廢`
      } else if (round.outcome.wonBy === round.activeTeamId) {
        outcomeMsg.textContent = challengeTeam
          ? `✅ ${activeTeam?.name} 放對了！${challengeTeam.name} 搶答失敗`
          : `✅ ${activeTeam?.name} 放對了！`
      } else {
        outcomeMsg.textContent = `🔄 ${challengeTeam?.name} 搶答成功，卡片變成 ${challengeTeam?.name} 的！`
      }
      wrap.appendChild(outcomeMsg)

      wrap.appendChild(
        renderTimeline(timelineCardsFor(teamById(round.outcome?.wonBy || round.activeTeamId)), { interactive: false }),
      )
    }

    if (!round.skipped) {
      wrap.appendChild(renderBonusPanel(round, song))
    }

    const nextBtn = document.createElement('button')
    nextBtn.className = 'btn btn-primary btn-large'
    nextBtn.textContent = '下一題 ➡️'
    nextBtn.addEventListener('click', withGuard(() => nextTurn()))
    wrap.appendChild(nextBtn)

    if (hasPreviousSong()) {
      const prevBtn = document.createElement('button')
      prevBtn.className = 'btn btn-secondary'
      prevBtn.textContent = '⬅️ 上一題'
      prevBtn.addEventListener('click', withGuard(() => goTo(goToPreviousSong)))
      wrap.appendChild(prevBtn)
    }

    return wrap
  }

  function renderBonusPanel(round, song) {
    const wrap = document.createElement('div')
    wrap.className = 'guess-panel'
    const heading = document.createElement('h3')
    heading.textContent = '🎤 猜歌名／歌手／年代'
    wrap.appendChild(heading)

    // The host can reveal/hide each field on demand right from the start
    // of the round — not gated behind 公布年份 — so this doubles as a
    // manual hint system during placing, not just a post-hoc answer check.
    const revealControls = document.createElement('div')
    revealControls.className = 'controls-row'

    const revealAllBtn = document.createElement('button')
    revealAllBtn.className = 'btn btn-secondary'
    revealAllBtn.textContent = '👀 全部一起看答案'
    revealAllBtn.addEventListener(
      'click',
      withGuard(() => {
        BONUS_FIELDS.forEach(([key]) => {
          round.bonus[key].revealed = true
        })
        setRound(currentSongId, { bonus: round.bonus })
        render()
      }),
    )
    revealControls.appendChild(revealAllBtn)

    const resetBtn = document.createElement('button')
    resetBtn.className = 'btn btn-secondary'
    resetBtn.textContent = '🙈 重置（隱藏答案）'
    resetBtn.addEventListener(
      'click',
      withGuard(() => {
        BONUS_FIELDS.forEach(([key]) => {
          round.bonus[key].revealed = false
        })
        setRound(currentSongId, { bonus: round.bonus })
        render()
      }),
    )
    revealControls.appendChild(resetBtn)

    wrap.appendChild(revealControls)

    BONUS_FIELDS.forEach(([key, label]) => {
      const row = document.createElement('div')
      row.className = 'guess-row'
      const bonus = round.bonus[key]
      const fieldRevealed = bonus.revealed

      // Toggle sits first (left) and stays in the same slot whether it
      // reads 顯示 or 隱藏, so the row layout doesn't shift around.
      const toggleBtn = document.createElement('button')
      toggleBtn.className = 'btn btn-secondary btn-reveal-toggle'
      toggleBtn.textContent = fieldRevealed ? `🙈 隱藏${label}` : `👁 顯示${label}`
      toggleBtn.addEventListener(
        'click',
        withGuard(() => {
          round.bonus[key].revealed = !round.bonus[key].revealed
          setRound(currentSongId, { bonus: round.bonus })
          render()
        }),
      )
      row.appendChild(toggleBtn)

      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'text-input guess-input'
      input.placeholder = `猜${label}`
      input.value = bonus.guess

      const percentLabel = document.createElement('span')
      percentLabel.className = 'guess-answer'
      function updatePercent() {
        // Nothing shows until this field is individually revealed — neither
        // the answer nor even the bare percentage, so there's no "0%" sitting
        // there as a tell before the host has actually checked the guess.
        if (!fieldRevealed) {
          percentLabel.textContent = ''
          return
        }
        const percent = matchPercent(input.value, song[key])
        percentLabel.textContent = `${song[key] || '（未設定）'} — 正確率 ${percent}%`
      }
      updatePercent()
      input.addEventListener('change', () => {
        round.bonus[key].guess = input.value
        setRound(currentSongId, { bonus: round.bonus })
      })
      input.addEventListener('input', updatePercent)
      row.appendChild(percentLabel)
      row.appendChild(input)

      wrap.appendChild(row)
    })

    return wrap
  }

  function revealYear() {
    const round = getRound(currentSongId)
    const song = mergedSong(currentSong)
    const activeTeam = teamById(round.activeTeamId)
    const years = activeTeam.timeline.map((id) => mergedSong(catalog.find((c) => c.id === id)).year)

    let wonBy = null
    if (isCorrectPlacement(years, song.year, round.placement.index)) {
      wonBy = round.activeTeamId
    } else if (round.challenge && isCorrectPlacement(years, song.year, round.challenge.index)) {
      wonBy = round.challenge.teamId
    }

    // The tapped gap index was only valid against the timeline shown on
    // screen (always activeTeam's) -- when a challenger steals the card it
    // lands in *their own* timeline instead, which can be a different
    // length/order entirely. Recompute the correct sorted slot for whichever
    // team's timeline the card is actually about to be inserted into.
    let index = null
    if (wonBy) {
      const winnerTeam = teamById(wonBy)
      const winnerYears = winnerTeam.timeline.map((id) => mergedSong(catalog.find((c) => c.id === id)).year)
      index = sortedInsertIndex(winnerYears, song.year)
    }
    resolveRound(wonBy, index)
    render()
  }

  async function nextTurn() {
    advanceTurn()
    await drawSong()
  }

  async function drawSong() {
    await goTo(goToNextSong)
  }

  // Shared by 抽歌 / 下一位 / 上一題 / skip-on-error: `advance` is
  // goToNextSong or goToPreviousSong from state.js, already updated the
  // history pointer by the time this runs -- this just loads whatever song
  // that pointer now points at and (re)starts playback for it.
  async function goTo(advance) {
    const songId = advance()
    if (!songId) {
      if (advance === goToNextSong) markFinished()
      render()
      return
    }
    currentSongId = songId
    currentSong = catalog.find((s) => s.id === songId)
    if (!currentSong) {
      // Song was removed from the library after the playlist was built —
      // skip it rather than getting stuck.
      await goTo(advance)
      return
    }
    // Reset transient per-round UI state left over from whatever song was
    // showing before — otherwise a tentatively-tapped (not yet confirmed)
    // gap from a skipped/previous round would visually carry over as
    // "selected" on a round the host never touched.
    pendingGap = null
    armedChallengerId = null
    loadError = false
    isPlaying = true
    render()
    window.scrollTo({ top: 0 })

    let duration
    try {
      duration = await player.loadSong(songUrl(currentSong))
    } catch {
      loadError = true
      render()
      return
    }
    // Leave 15s of headroom so a random start doesn't land right at the
    // fade-out/silence of the song.
    lastStart = game.startMode === 'random' ? Math.random() * Math.max(0, duration - 15) : 0
    try {
      await player.play(songUrl(currentSong), lastStart)
    } catch {
      loadError = true
      render()
      return
    }
    render()
  }

  if (currentSong) {
    // Resuming (via 回到目前題目 or a reload): re-load the song into the
    // shared <audio> element so playback controls work, but start paused
    // rather than autoplaying music the host didn't just ask for. Also
    // re-render once loaded so the progress bar/duration reflect the loaded
    // song immediately instead of staying at 0:00 until the host presses
    // 繼續 (that used to only refresh via the timeupdate event, which never
    // fires while paused).
    isPlaying = false
    player
      .loadSong(songUrl(currentSong))
      .then(() => render())
      .catch(() => {
        loadError = true
        render()
      })
  }

  render()
}
