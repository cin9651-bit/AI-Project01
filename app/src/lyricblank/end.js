import { getLyricGame, endLyricGame, startLyricGame, setQueue } from './state.js'
import { loadLyrics } from '../lyrics.js'

export async function renderLyricEnd(container, { navigate }) {
  const game = getLyricGame()
  if (!game) {
    navigate('lyricSetup')
    return
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-lyricblank-end'

  const title = document.createElement('h1')
  const winner = game.teams.find((t) => t.id === game.winnerId)
  title.textContent = winner ? `🏆 ${winner.name} 獲勝！` : '🎵 題目抽完了！'
  root.appendChild(title)

  const board = document.createElement('section')
  const medal = ['🥇', '🥈', '🥉']
  const ranked = [...game.teams].sort((a, b) => b.score - a.score)
  ranked.forEach((team, idx) => {
    const row = document.createElement('div')
    row.className = 'scoreboard-row'
    const rank = document.createElement('span')
    rank.className = 'scoreboard-rank'
    rank.textContent = medal[idx] ?? `${idx + 1}.`
    row.appendChild(rank)
    const name = document.createElement('span')
    name.className = 'scoreboard-name'
    name.textContent = team.name
    row.appendChild(name)
    const score = document.createElement('span')
    score.className = 'scoreboard-score'
    score.textContent = String(team.score)
    row.appendChild(score)
    board.appendChild(row)
  })
  root.appendChild(board)

  const playAgainBtn = document.createElement('button')
  playAgainBtn.className = 'btn btn-primary btn-large'
  playAgainBtn.textContent = '🔁 同一批隊伍再玩一次'
  playAgainBtn.addEventListener('click', async () => {
    const lyricsBySongId = await loadLyrics()
    startLyricGame({
      poolSongIds: game.poolSongIds,
      teamNames: game.teams.map((t) => t.name),
      targetScore: game.targetScore,
    })
    const pairs = []
    game.poolSongIds.forEach((id) => {
      lyricsBySongId[id].lines.forEach((_, lineIndex) => pairs.push({ songId: id, lineIndex }))
    })
    setQueue(pairs)
    navigate('lyricHost')
  })
  root.appendChild(playAgainBtn)

  const homeBtn = document.createElement('button')
  homeBtn.className = 'btn btn-secondary btn-large'
  homeBtn.textContent = '🏠 回首頁'
  homeBtn.addEventListener('click', () => navigate('lyricSetup'))
  root.appendChild(homeBtn)

  const newGameBtn = document.createElement('button')
  newGameBtn.className = 'btn btn-secondary btn-large'
  newGameBtn.textContent = '🆕 換歌單 / 新隊伍'
  newGameBtn.addEventListener('click', () => {
    endLyricGame()
    navigate('lyricSetup')
  })
  root.appendChild(newGameBtn)

  container.appendChild(root)
}
