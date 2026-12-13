import { getBingoGame, endBingoGame, startBingoGame, getWinners } from './state.js'

export function renderBingoEnd(container, { navigate }) {
  const game = getBingoGame()
  if (!game) {
    navigate('bingoSetup')
    return
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-bingo-end'

  const winners = getWinners()
  const label = game.winCondition === 'blackout' ? '滿貫' : '連線'

  const title = document.createElement('h1')
  title.textContent = winners.length > 0 ? `🏆 ${winners[0].name} 第一個${label}！` : '🎵 這局沒有隊伍完成賓果'
  root.appendChild(title)

  const board = document.createElement('section')
  const medal = ['🥇', '🥈', '🥉']
  // Ranking: teams that hit the win condition first (in that order), then
  // the rest sorted by how many cells they'd marked — so a game ended early
  // still produces a sensible standings list instead of an arbitrary one.
  const winnerIds = new Set(winners.map((t) => t.id))
  const rest = game.teams
    .filter((t) => !winnerIds.has(t.id))
    .sort((a, b) => b.marks.filter(Boolean).length - a.marks.filter(Boolean).length)
  const ranked = [...winners, ...rest]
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
    const marked = document.createElement('span')
    marked.className = 'scoreboard-score'
    marked.textContent = `${team.marks.filter(Boolean).length}/${team.marks.length}`
    row.appendChild(marked)
    board.appendChild(row)
  })
  root.appendChild(board)

  const playAgainBtn = document.createElement('button')
  playAgainBtn.className = 'btn btn-primary btn-large'
  playAgainBtn.textContent = '🔁 同一批隊伍再玩一次（重新洗牌）'
  playAgainBtn.addEventListener('click', () => {
    startBingoGame({
      poolSongIds: game.poolSongIds,
      gridSize: game.gridSize,
      teamNames: game.teams.map((t) => t.name),
      winCondition: game.winCondition,
    })
    navigate('bingoHost')
  })
  root.appendChild(playAgainBtn)

  const homeBtn = document.createElement('button')
  homeBtn.className = 'btn btn-secondary btn-large'
  homeBtn.textContent = '🏠 回首頁'
  homeBtn.addEventListener('click', () => navigate('bingoSetup'))
  root.appendChild(homeBtn)

  const newGameBtn = document.createElement('button')
  newGameBtn.className = 'btn btn-secondary btn-large'
  newGameBtn.textContent = '🆕 換歌單 / 新隊伍'
  newGameBtn.addEventListener('click', () => {
    endBingoGame()
    navigate('bingoSetup')
  })
  root.appendChild(newGameBtn)

  container.appendChild(root)
}
