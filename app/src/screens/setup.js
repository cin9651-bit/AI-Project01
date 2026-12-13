import { loadCatalog, songUrl, mergedSong } from '../catalog.js'
import {
  getPlaylists,
  savePlaylist,
  deletePlaylist,
  setSongTag,
  startGame,
  getActiveGame,
  endGame,
  getPosition,
  WIN_TARGET_DEFAULT,
} from '../state.js'

const GENDER_OPTIONS = [
  ['male', '男歌手'],
  ['female', '女歌手'],
  ['group', '團體'],
]

const PRECACHE_TIMEOUT_MS = 8000

function decadeOf(year) {
  return year ? `${Math.floor(year / 10) * 10}s` : null
}

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export async function renderSetup(container, { navigate }) {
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
  root.className = 'screen screen-setup'
  container.appendChild(root)

  let playlists = getPlaylists()
  let selectedPlaylistId = playlists[0]?.id ?? null
  let players = ['隊伍 1', '隊伍 2']
  let startMode = 'beginning'
  let winTarget = WIN_TARGET_DEFAULT
  let decadeFilter = 'all'
  let genderFilter = 'all'
  let showTitles = false
  let builderError = ''
  let startError = ''
  const checked = new Set()

  function mergedCatalog() {
    return catalog.map(mergedSong)
  }

  // First-ever visit (no playlists saved yet): auto-create a random
  // 10-song playlist and pre-select it, so there's already something ready
  // to go on the home page instead of an empty "建立新歌單" prompt — but
  // still land on the normal home page and let the player press 開始遊戲
  // themselves. Anyone who deletes all their playlists later gets the same
  // convenient fallback rather than a dead end.
  if (playlists.length === 0) {
    const pool = mergedCatalog().filter((s) => s.year)
    if (pool.length > 0) {
      const shuffled = [...pool].sort(() => Math.random() - 0.5)
      const songIds = shuffled.slice(0, Math.min(10, pool.length)).map((s) => s.id)
      const playlist = savePlaylist({ name: '隨機10首', songIds })
      playlists = getPlaylists()
      selectedPlaylistId = playlist.id
    }
  }

  function knownDecades() {
    return [...new Set(mergedCatalog().map((s) => decadeOf(s.year)).filter(Boolean))].sort()
  }

  function visibleSongs() {
    return mergedCatalog().filter((song) => {
      if (decadeFilter !== 'all' && decadeOf(song.year) !== decadeFilter) return false
      if (genderFilter !== 'all' && !(song.genders || []).includes(genderFilter)) return false
      return true
    })
  }

  function renderAll() {
    root.innerHTML = ''

    const switchBtn = document.createElement('button')
    switchBtn.className = 'btn btn-secondary'
    switchBtn.textContent = '🔀 切換遊戲模式'
    switchBtn.addEventListener('click', () => navigate('home'))
    root.appendChild(switchBtn)

    // ---- Resume banner: shown above the normal home page whenever a game
    // is already in progress, so 回首頁 always lands on the real home page
    // (per explicit feedback), while still offering a quick way back in. ----
    const activeGame = getActiveGame()
    if (activeGame) {
      const position = getPosition()
      const resumeSection = document.createElement('section')
      resumeSection.innerHTML = '<h2>🎮 遊戲進行中</h2>'
      const status = document.createElement('p')
      status.className = 'hint'
      status.textContent = position.current > 0 ? `目前第 ${position.current} / ${position.total} 題` : `共 ${position.total} 首`
      resumeSection.appendChild(status)

      const resumeBtn = document.createElement('button')
      resumeBtn.className = 'btn btn-primary btn-large'
      resumeBtn.textContent = '▶️ 回到目前題目'
      resumeBtn.addEventListener('click', () => navigate('host'))
      resumeSection.appendChild(resumeBtn)

      const endBtn = document.createElement('button')
      endBtn.className = 'btn btn-secondary'
      endBtn.textContent = '🆕 結束並開始新遊戲'
      endBtn.addEventListener('click', () => {
        endGame()
        renderAll()
      })
      resumeSection.appendChild(endBtn)

      root.appendChild(resumeSection)
    }

    // ---- Playlist section ----
    const playlistSection = document.createElement('section')
    playlistSection.innerHTML = '<h2>1. 選擇歌單</h2>'

    if (catalog.length === 0) {
      const warn = document.createElement('p')
      warn.className = 'hint'
      warn.textContent =
        '歌曲庫是空的。請在電腦上執行 python3 app/scripts/fetch_song.py "<YouTube網址>" "歌名" 加歌，加完重新整理這頁。'
      playlistSection.appendChild(warn)
    }

    if (playlists.length > 0) {
      const select = document.createElement('select')
      select.className = 'playlist-select'
      playlists.forEach((p) => {
        const opt = document.createElement('option')
        opt.value = p.id
        opt.textContent = `${p.name}（${p.songIds.length} 首）`
        if (p.id === selectedPlaylistId) opt.selected = true
        select.appendChild(opt)
      })
      select.addEventListener('change', () => {
        selectedPlaylistId = select.value
      })
      playlistSection.appendChild(select)

      const delBtn = document.createElement('button')
      delBtn.className = 'btn btn-secondary'
      delBtn.textContent = '刪除此歌單'
      delBtn.addEventListener('click', () => {
        if (!selectedPlaylistId) return
        deletePlaylist(selectedPlaylistId)
        playlists = getPlaylists()
        selectedPlaylistId = playlists[0]?.id ?? null
        renderAll()
      })
      playlistSection.appendChild(delBtn)
    } else {
      const none = document.createElement('p')
      none.className = 'hint'
      none.textContent = '目前沒有歌單，請在下方建立一個新歌單。'
      playlistSection.appendChild(none)
    }

    root.appendChild(playlistSection)

    // ---- New playlist builder: collapsed by default so the home page
    // stays short for the common case (a playlist already exists / the
    // auto-generated 隨機10首 is enough) — expandable any time. ----
    const builderSection = document.createElement('details')
    builderSection.className = 'collapsible-section'
    const builderSummary = document.createElement('summary')
    builderSummary.textContent = '➕ 建立新歌單'
    builderSection.appendChild(builderSummary)

    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.placeholder = '歌單名稱，例如：週末聚會'
    nameInput.className = 'text-input'
    builderSection.appendChild(nameInput)

    // ---- Filters ----
    const filterRow = document.createElement('div')
    filterRow.className = 'filter-row'

    const decadeSelect = document.createElement('select')
    decadeSelect.className = 'filter-select'
    function renderDecadeOptions() {
      const current = decadeSelect.value || decadeFilter
      decadeSelect.innerHTML = ''
      ;[['all', '年代：全部'], ...knownDecades().map((d) => [d, d])].forEach(([value, label]) => {
        const opt = document.createElement('option')
        opt.value = value
        opt.textContent = label
        decadeSelect.appendChild(opt)
      })
      // Preserve the current selection if it's still a valid option after
      // an edit changed which decades exist, otherwise fall back to "全部".
      const stillValid = [...decadeSelect.options].some((o) => o.value === current)
      decadeSelect.value = stillValid ? current : 'all'
      decadeFilter = decadeSelect.value
    }
    renderDecadeOptions()
    decadeSelect.addEventListener('change', () => {
      decadeFilter = decadeSelect.value
      renderSongPicker()
    })
    filterRow.appendChild(decadeSelect)

    const genderSelect = document.createElement('select')
    genderSelect.className = 'filter-select'
    ;[['all', '性別：全部'], ...GENDER_OPTIONS].forEach(([value, label]) => {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = label
      if (value === genderFilter) opt.selected = true
      genderSelect.appendChild(opt)
    })
    genderSelect.addEventListener('change', () => {
      genderFilter = genderSelect.value
      renderSongPicker()
    })
    filterRow.appendChild(genderSelect)

    builderSection.appendChild(filterRow)

    // ---- Select all / none ----
    const selectAllRow = document.createElement('div')
    const selectAllBtn = document.createElement('button')
    selectAllBtn.className = 'btn btn-secondary'
    selectAllBtn.textContent = '全選（依目前篩選）'
    selectAllBtn.addEventListener('click', () => {
      visibleSongs().forEach((s) => checked.add(s.id))
      renderSongPicker()
    })
    selectAllRow.appendChild(selectAllBtn)

    const selectNoneBtn = document.createElement('button')
    selectNoneBtn.className = 'btn btn-secondary'
    selectNoneBtn.textContent = '取消全選'
    selectNoneBtn.addEventListener('click', () => {
      visibleSongs().forEach((s) => checked.delete(s.id))
      renderSongPicker()
    })
    selectAllRow.appendChild(selectNoneBtn)
    builderSection.appendChild(selectAllRow)

    // ---- Random pick N (within current filter) ----
    const randomRow = document.createElement('div')
    randomRow.className = 'random-pick-row'

    const randomLabel = document.createElement('span')
    randomLabel.className = 'hint'
    randomLabel.textContent = '🎲 隨機選'
    randomRow.appendChild(randomLabel)

    const randomInput = document.createElement('input')
    randomInput.type = 'number'
    randomInput.className = 'text-input random-pick-input'
    randomInput.min = '1'
    randomInput.value = '10'
    randomRow.appendChild(randomInput)

    const randomUnit = document.createElement('span')
    randomUnit.className = 'hint'
    randomUnit.textContent = '首（依目前篩選）'
    randomRow.appendChild(randomUnit)

    const randomBtn = document.createElement('button')
    randomBtn.className = 'btn btn-secondary'
    randomBtn.textContent = '套用'
    randomBtn.addEventListener('click', () => {
      const n = parseInt(randomInput.value, 10)
      const count = Number.isFinite(n) && n > 0 ? n : 0
      const pool = visibleSongs()
      // Scoped to the current filter, same as 全選/取消全選 above: clear
      // whatever was checked within that filtered view first, then pick
      // fresh, so re-clicking with a different count doesn't just add on
      // top of a previous random pick.
      pool.forEach((s) => checked.delete(s.id))
      const shuffled = [...pool].sort(() => Math.random() - 0.5)
      shuffled.slice(0, count).forEach((s) => checked.add(s.id))
      renderSongPicker()
    })
    randomRow.appendChild(randomBtn)

    builderSection.appendChild(randomRow)

    // Song titles are the answers players are meant to guess — showing them
    // wide open while building today's playlist (possibly on a shared
    // screen) hands out spoilers. Default is a plain numbered dropdown;
    // titles only show if the host deliberately opts in to check them.
    const revealTitlesLabel = document.createElement('label')
    revealTitlesLabel.className = 'song-checkbox'
    const revealTitlesCb = document.createElement('input')
    revealTitlesCb.type = 'checkbox'
    revealTitlesCb.checked = showTitles
    revealTitlesCb.addEventListener('change', () => {
      showTitles = revealTitlesCb.checked
      renderSongPicker()
    })
    revealTitlesLabel.appendChild(revealTitlesCb)
    revealTitlesLabel.append(' 🔍 顯示歌名（僅供核對用，注意勿讓玩家看到）')
    builderSection.appendChild(revealTitlesLabel)

    const pickerWrap = document.createElement('div')
    builderSection.appendChild(pickerWrap)

    function renderSongPicker() {
      pickerWrap.innerHTML = ''
      const songs = visibleSongs()
      if (songs.length === 0) {
        const empty = document.createElement('p')
        empty.className = 'hint'
        empty.textContent = '沒有符合篩選條件的歌曲'
        pickerWrap.appendChild(empty)
        return
      }

      const select = document.createElement('select')
      select.className = 'song-picker'
      select.multiple = true
      select.size = Math.min(10, songs.length)
      songs.forEach((song, idx) => {
        const opt = document.createElement('option')
        opt.value = song.id
        opt.textContent = showTitles
          ? `${song.title}${song.artist ? '　' + song.artist : ''}${song.year ? `（${song.year}）` : '（缺年份）'}`
          : `第 ${idx + 1} 首・${formatDuration(song.duration)}`
        opt.selected = checked.has(song.id)
        select.appendChild(opt)
      })
      const countHint = document.createElement('p')
      countHint.className = 'hint'
      function updateCount() {
        const selectedInView = [...checked].filter((id) => songs.some((s) => s.id === id)).length
        countHint.textContent = `已選 ${checked.size} 首總計（目前篩選中選了 ${selectedInView} / ${songs.length} 首）— Ctrl/Cmd 點選可複選`
      }
      select.addEventListener('change', () => {
        Array.from(select.options).forEach((opt) => {
          if (opt.selected) checked.add(opt.value)
          else checked.delete(opt.value)
        })
        updateCount()
      })
      pickerWrap.appendChild(select)
      updateCount()
      pickerWrap.appendChild(countHint)
    }
    renderSongPicker()

    // ---- Song metadata editor: collapsed by default (titles are spoilers),
    // and its rows are only built when actually expanded so a large catalog
    // doesn't pay the DOM cost while collapsed. ----
    const editorDetails = document.createElement('details')
    editorDetails.className = 'song-editor'
    const editorSummary = document.createElement('summary')
    editorSummary.textContent = '✏️ 編輯歌曲資料（歌名／歌手／年份／性別，會顯示所有歌名）'
    editorDetails.appendChild(editorSummary)
    const editorBody = document.createElement('div')
    editorDetails.appendChild(editorBody)

    function renderEditorRows() {
      editorBody.innerHTML = ''
      mergedCatalog().forEach((song) => {
        const row = document.createElement('div')
        row.className = 'song-row'

        const tagRow = document.createElement('div')
        tagRow.className = 'song-tag-row'

        function onTagChange(patch) {
          setSongTag(song.id, patch)
          renderDecadeOptions()
          renderSongPicker()
        }

        const titleInput = document.createElement('input')
        titleInput.type = 'text'
        titleInput.className = 'text-input tag-input'
        titleInput.placeholder = '歌名'
        titleInput.value = song.title ?? ''
        titleInput.addEventListener('change', () => onTagChange({ title: titleInput.value.trim() || null }))
        tagRow.appendChild(titleInput)

        const artistInput = document.createElement('input')
        artistInput.type = 'text'
        artistInput.className = 'text-input tag-input'
        artistInput.placeholder = '歌手'
        artistInput.value = song.artist ?? ''
        artistInput.addEventListener('change', () => onTagChange({ artist: artistInput.value.trim() || null }))
        tagRow.appendChild(artistInput)

        const yearInput = document.createElement('input')
        yearInput.type = 'number'
        yearInput.className = 'text-input tag-input'
        yearInput.placeholder = '年份，例如 1999'
        yearInput.value = song.year ?? ''
        yearInput.addEventListener('change', () => {
          const n = parseInt(yearInput.value, 10)
          onTagChange({ year: Number.isFinite(n) ? n : null })
        })
        tagRow.appendChild(yearInput)

        row.appendChild(tagRow)

        const genderRow = document.createElement('div')
        genderRow.className = 'song-gender-row'
        const currentGenders = new Set(song.genders || [])
        GENDER_OPTIONS.forEach(([value, label2]) => {
          const genderLabel = document.createElement('label')
          genderLabel.className = 'gender-checkbox'
          const genderCb = document.createElement('input')
          genderCb.type = 'checkbox'
          genderCb.checked = currentGenders.has(value)
          genderCb.addEventListener('change', () => {
            if (genderCb.checked) currentGenders.add(value)
            else currentGenders.delete(value)
            onTagChange({ genders: [...currentGenders] })
          })
          genderLabel.appendChild(genderCb)
          genderLabel.append(` ${label2}`)
          genderRow.appendChild(genderLabel)
        })
        row.appendChild(genderRow)

        editorBody.appendChild(row)
      })
    }
    editorDetails.addEventListener('toggle', () => {
      if (editorDetails.open) renderEditorRows()
    })
    builderSection.appendChild(editorDetails)

    if (builderError) {
      const errEl = document.createElement('p')
      errEl.className = 'inline-error'
      errEl.textContent = builderError
      builderSection.appendChild(errEl)
    }

    const saveBtn = document.createElement('button')
    saveBtn.className = 'btn'
    saveBtn.textContent = '儲存歌單'
    saveBtn.addEventListener('click', () => {
      if (!nameInput.value.trim() || checked.size === 0) {
        builderError = '請輸入歌單名稱並至少選一首歌'
        renderAll()
        return
      }
      builderError = ''
      const playlist = savePlaylist({ name: nameInput.value.trim(), songIds: [...checked] })
      playlists = getPlaylists()
      selectedPlaylistId = playlist.id
      checked.clear()
      renderAll()
    })
    builderSection.appendChild(saveBtn)

    root.appendChild(builderSection)

    // ---- Game options: collapsed by default, expandable any time ----
    const optionsSection = document.createElement('details')
    optionsSection.className = 'collapsible-section'
    const optionsSummary = document.createElement('summary')
    optionsSummary.textContent = '⚙️ 遊戲設定'
    optionsSection.appendChild(optionsSummary)

    const startModeLabel = document.createElement('label')
    startModeLabel.className = 'slider-label'
    startModeLabel.textContent = '播放起始點'
    optionsSection.appendChild(startModeLabel)
    const startModeSelect = document.createElement('select')
    startModeSelect.className = 'filter-select'
    ;[
      ['beginning', '從頭開始'],
      ['random', '隨機開始（增加猜歌難度）'],
    ].forEach(([value, label]) => {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = label
      if (value === startMode) opt.selected = true
      startModeSelect.appendChild(opt)
    })
    startModeSelect.addEventListener('change', () => {
      startMode = startModeSelect.value
    })
    optionsSection.appendChild(startModeSelect)

    const winTargetLabel = document.createElement('label')
    winTargetLabel.className = 'slider-label'
    winTargetLabel.textContent = '獲勝所需卡片數'
    optionsSection.appendChild(winTargetLabel)
    const winTargetInput = document.createElement('input')
    winTargetInput.type = 'number'
    winTargetInput.className = 'text-input'
    winTargetInput.min = '1'
    winTargetInput.value = String(winTarget)
    winTargetInput.addEventListener('change', () => {
      const n = parseInt(winTargetInput.value, 10)
      winTarget = Number.isFinite(n) && n > 0 ? n : WIN_TARGET_DEFAULT
      winTargetInput.value = String(winTarget)
    })
    optionsSection.appendChild(winTargetInput)

    const revealHint = document.createElement('p')
    revealHint.className = 'hint'
    revealHint.textContent =
      '每隊輪流把新歌插進自己的時間軸：一邊決定插在哪個位置，一邊同時猜歌名/歌手/年代換代幣，公布答案後對照結果——玩法細節在遊戲畫面裡說明'
    optionsSection.appendChild(revealHint)

    const playersLabel = document.createElement('h3')
    playersLabel.textContent = '玩家 / 隊伍'
    optionsSection.appendChild(playersLabel)

    const playersList = document.createElement('div')
    playersList.className = 'players-list'
    function renderPlayers() {
      playersList.innerHTML = ''
      players.forEach((name, idx) => {
        const row = document.createElement('div')
        row.className = 'player-row'
        const input = document.createElement('input')
        input.type = 'text'
        input.value = name
        input.className = 'text-input'
        input.addEventListener('input', () => {
          players[idx] = input.value
        })
        row.appendChild(input)

        const removeBtn = document.createElement('button')
        removeBtn.className = 'btn btn-secondary btn-remove'
        removeBtn.textContent = '✕'
        removeBtn.addEventListener('click', () => {
          players.splice(idx, 1)
          renderPlayers()
        })
        row.appendChild(removeBtn)

        playersList.appendChild(row)
      })
    }
    renderPlayers()
    optionsSection.appendChild(playersList)

    const addPlayerBtn = document.createElement('button')
    addPlayerBtn.className = 'btn btn-secondary'
    addPlayerBtn.textContent = '＋ 新增玩家/隊伍'
    addPlayerBtn.addEventListener('click', () => {
      players.push(`隊伍 ${players.length + 1}`)
      renderPlayers()
    })
    optionsSection.appendChild(addPlayerBtn)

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
    startBtn.textContent = '開始遊戲'
    startBtn.addEventListener('click', () => startGameFlow())
    startSection.appendChild(startBtn)

    const progressWrap = document.createElement('div')
    progressWrap.className = 'precache-progress hidden'
    const progressBar = document.createElement('progress')
    progressBar.max = 1
    progressBar.value = 0
    const progressText = document.createElement('p')
    progressText.className = 'hint'
    const skipCacheBtn = document.createElement('button')
    skipCacheBtn.className = 'btn btn-secondary'
    skipCacheBtn.textContent = '⏭️ 略過快取，直接開始'
    progressWrap.appendChild(progressBar)
    progressWrap.appendChild(progressText)
    progressWrap.appendChild(skipCacheBtn)
    startSection.appendChild(progressWrap)

    root.appendChild(startSection)

    async function fetchWithTimeout(url) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), PRECACHE_TIMEOUT_MS)
      try {
        await fetch(url, { cache: 'force-cache', signal: controller.signal })
      } catch {
        // Offline, timed-out, or song missing — game can still proceed,
        // that song just won't be pre-cached; playback will retry at draw
        // time (and may fail there too, which host.js already handles).
      } finally {
        clearTimeout(timer)
      }
    }

    async function startGameFlow() {
      const playlist = playlists.find((p) => p.id === selectedPlaylistId)
      if (!playlist || playlist.songIds.length === 0) {
        startError = '請先選擇一個非空的歌單'
        renderAll()
        return
      }
      const cleanPlayers = players.map((n) => n.trim()).filter(Boolean)
      if (cleanPlayers.length === 0) {
        startError = '請至少輸入一位玩家/隊伍名稱'
        renderAll()
        return
      }

      const songs = playlist.songIds.map((id) => catalog.find((s) => s.id === id)).filter(Boolean)
      const missingYear = songs.filter((s) => !mergedSong(s).year)
      if (missingYear.length > 0) {
        startError = `以下歌曲缺少年份，插牌玩法需要年份才能判斷對錯，請先到「編輯歌曲資料」補上或取消勾選：${missingYear
          .map((s) => mergedSong(s).title)
          .join('、')}`
        renderAll()
        return
      }
      startError = ''

      startBtn.disabled = true
      progressWrap.classList.remove('hidden')

      // Warm the service worker's runtime cache for the whole playlist up
      // front, while we still have decent wifi — otherwise the very first
      // playback of every song at the actual party would need network.
      let skipRequested = false
      skipCacheBtn.addEventListener('click', () => {
        skipRequested = true
      })

      let done = 0
      for (const song of songs) {
        if (skipRequested) break
        await fetchWithTimeout(songUrl(song))
        done += 1
        progressBar.value = done / songs.length
        progressText.textContent = `快取歌曲中 ${done}/${songs.length}`
      }

      startGame({
        playlistId: playlist.id,
        songIds: playlist.songIds,
        startMode,
        winTarget,
        playerNames: cleanPlayers,
      })
      navigate('host')
    }
  }

  renderAll()
}
