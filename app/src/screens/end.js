import { getActiveGame, endGame, startGame } from '../state.js'
import { renderScoreboard } from '../components/scoreboard.js'

export function renderEnd(container, { navigate }) {
  const game = getActiveGame()
  if (!game) {
    navigate('setup')
    return
  }

  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-end'

  const title = document.createElement('h1')
  title.textContent = game.winnerId
    ? `🏆 ${game.players.find((p) => p.id === game.winnerId)?.name} 獲勝！`
    : '🎵 歌單放完了！'
  root.appendChild(title)

  root.appendChild(renderScoreboard(game.players, { winTarget: game.winTarget, sorted: true }))

  const playAgainBtn = document.createElement('button')
  playAgainBtn.className = 'btn btn-primary btn-large'
  playAgainBtn.textContent = '🔁 同一批玩家再玩一次'
  playAgainBtn.addEventListener('click', () => {
    startGame({
      playlistId: game.playlistId,
      songIds: game.songIds,
      startMode: game.startMode,
      winTarget: game.winTarget,
      playerNames: game.players.map((p) => p.name),
    })
    navigate('host')
  })
  root.appendChild(playAgainBtn)

  const homeBtn = document.createElement('button')
  homeBtn.className = 'btn btn-secondary btn-large'
  homeBtn.textContent = '🏠 回首頁'
  homeBtn.addEventListener('click', () => navigate('setup'))
  root.appendChild(homeBtn)

  const newGameBtn = document.createElement('button')
  newGameBtn.className = 'btn btn-secondary btn-large'
  newGameBtn.textContent = '🆕 換歌單 / 新玩家'
  newGameBtn.addEventListener('click', () => {
    endGame()
    navigate('setup')
  })
  root.appendChild(newGameBtn)

  container.appendChild(root)
}
