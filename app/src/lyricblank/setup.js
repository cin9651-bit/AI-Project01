import { loadLyrics } from '../lyrics.js'
import { startLyricGame, setQueue, getLyricGame, endLyricGame } from './state.js'

export async function renderLyricSetup(container, { navigate }) {
  container.innerHTML = '<p class="loading">載入歌詞庫中…</p>'

  let lyricsBySongId
  try {
    lyricsBySongId = await loadLyrics()
  } catch (err) {
    container.innerHTML = `<p class="error">${err.message}</p>`
    return
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-lyricblank-setup'
  container.appendChild(root)

  const allSongIds = Object.keys(lyricsBySongId)
  const checked = new Set(allSongIds) // default: use the whole pilot pool
  let teams = ['隊伍 1', '隊伍 2']
  let targetScore = 5
  let startError = ''

  function renderAll() {
    root.innerHTML = ''

    const switchBtn = document.createElement('button')
    switchBtn.className = 'btn btn-secondary'
    switchBtn.textContent = '🔀 切換遊戲模式'
    switchBtn.addEventListener('click', () => navigate('home'))
    root.appendChild(switchBtn)

    const heading = document.createElement('h2')
    heading.textContent = '🔇 消音挑戰'
    root.appendChild(heading)

    const pilotNote = document.createElement('p')
    pilotNote.className = 'hint'
    pilotNote.textContent = `目前歌詞庫只有 ${allSongIds.length} 首歌是試跑批次，其餘歌曲庫的歌還沒有歌詞資料，暫時無法用在這個遊戲。`
    root.appendChild(pilotNote)

    const activeGame = getLyricGame()
    if (activeGame) {
      const resumeSection = document.createElement('section')
      resumeSection.innerHTML = '<h2>🎮 進行中</h2>'
      const resumeBtn = document.createElement('button')
      resumeBtn.className = 'btn btn-primary btn-large'
      resumeBtn.textContent = '▶️ 回到目前題目'
      resumeBtn.addEventListener('click', () => navigate('lyricHost'))
      resumeSection.appendChild(resumeBtn)
      const endBtn = document.createElement('button')
      endBtn.className = 'btn btn-secondary'
      endBtn.textContent = '🆕 結束並開始新局'
      endBtn.addEventListener('click', () => {
        endLyricGame()
        renderAll()
      })
      resumeSection.appendChild(endBtn)
      root.appendChild(resumeSection)
    }

    // ---- Song pool ----
    const poolSection = document.createElement('section')
    poolSection.innerHTML = `<h2>1. 選歌（共 ${allSongIds.length} 首有歌詞）</h2>`

    const select = document.createElement('select')
    select.className = 'song-picker'
    select.multiple = true
    select.size = Math.min(10, allSongIds.length)
    allSongIds.forEach((id) => {
      const song = lyricsBySongId[id]
      const opt = document.createElement('option')
      opt.value = id
      opt.textContent = `${song.title}　${song.artist}（${song.lines.length} 句可用）`
      opt.selected = checked.has(id)
      select.appendChild(opt)
    })
    select.addEventListener('change', () => {
      Array.from(select.options).forEach((opt) => {
        if (opt.selected) checked.add(opt.value)
        else checked.delete(opt.value)
      })
      countHint.textContent = `已選 ${checked.size} / ${allSongIds.length} 首`
    })
    poolSection.appendChild(select)

    const countHint = document.createElement('p')
    countHint.className = 'hint'
    countHint.textContent = `已選 ${checked.size} / ${allSongIds.length} 首 — Ctrl/Cmd 點選可複選`
    poolSection.appendChild(countHint)
    root.appendChild(poolSection)

    // ---- Teams ----
    const teamsSection = document.createElement('section')
    teamsSection.innerHTML = '<h2>2. 隊伍</h2>'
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

    // ---- Target score ----
    const optionsSection = document.createElement('section')
    optionsSection.innerHTML = '<h2>3. 遊戲設定</h2>'
    const targetLabel = document.createElement('label')
    targetLabel.className = 'slider-label'
    targetLabel.textContent = '獲勝所需分數'
    optionsSection.appendChild(targetLabel)
    const targetInput = document.createElement('input')
    targetInput.type = 'number'
    targetInput.className = 'text-input'
    targetInput.min = '1'
    targetInput.value = String(targetScore)
    targetInput.addEventListener('change', () => {
      const n = parseInt(targetInput.value, 10)
      targetScore = Number.isFinite(n) && n > 0 ? n : 5
      targetInput.value = String(targetScore)
    })
    optionsSection.appendChild(targetInput)
    const hint = document.createElement('p')
    hint.className = 'hint'
    hint.textContent =
      '主持人抽一句歌詞，畫面會遮住其中一段連續的字；音樂在背景播放整首歌營造氣氛（不特別對時間軸）。哪隊先喊出被遮住的部分，主持人按下該隊「+1分」。'
    optionsSection.appendChild(hint)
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
    startBtn.textContent = '開始挑戰！'
    startBtn.addEventListener('click', () => {
      const cleanTeams = teams.map((n) => n.trim()).filter(Boolean)
      if (cleanTeams.length === 0) {
        startError = '請至少輸入一支隊伍'
        renderAll()
        return
      }
      if (checked.size === 0) {
        startError = '請至少選一首歌'
        renderAll()
        return
      }
      startError = ''
      const poolSongIds = [...checked]
      startLyricGame({ poolSongIds, teamNames: cleanTeams, targetScore })
      const pairs = []
      poolSongIds.forEach((id) => {
        lyricsBySongId[id].lines.forEach((_, lineIndex) => pairs.push({ songId: id, lineIndex }))
      })
      setQueue(pairs)
      navigate('lyricHost')
    })
    startSection.appendChild(startBtn)
    root.appendChild(startSection)
  }

  renderAll()
}
