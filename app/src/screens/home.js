// Top-level game picker: lets the same 170-song catalog power more than one
// party game without any of them needing to know about the others. Each
// game keeps its own active-game state (see ../state.js vs ../bingo/state.js)
// so a resume banner here can point straight back into whichever one is
// mid-play, exactly like the single-game home page used to.
import { getActiveGame } from '../state.js'
import { getBingoGame, getCalledCount } from '../bingo/state.js'
import { getLyricGame } from '../lyricblank/state.js'

const GAMES = [
  {
    id: 'timeline',
    emoji: '🎴',
    title: '歌神爭霸賽',
    desc: '依年代把歌曲插進時間軸，猜對年代/歌名/歌手換代幣',
    enterScreen: (activeGame) => (activeGame ? 'host' : 'setup'),
    getActive: () => getActiveGame(),
    status: () => '',
  },
  {
    id: 'bingo',
    emoji: '🎯',
    title: '音樂賓果',
    desc: '每隊一張賓果卡，主持人依序抽歌播放，聽到就在卡片上做記號，先連線的隊伍獲勝',
    enterScreen: (activeGame) => (activeGame ? 'bingoHost' : 'bingoSetup'),
    getActive: () => getBingoGame(),
    status: (activeGame) => (activeGame ? `已抽 ${getCalledCount()} 首` : ''),
  },
  {
    id: 'lyricblank',
    emoji: '🔇',
    title: '消音挑戰',
    desc: '播歌時遮住歌詞其中一段字，最快喊出被遮住部分的隊伍得分（目前只有24首歌有歌詞，屬試跑批次）',
    enterScreen: (activeGame) => (activeGame ? 'lyricHost' : 'lyricSetup'),
    getActive: () => getLyricGame(),
    status: (activeGame) => (activeGame ? `已抽 ${activeGame.teams.length} 隊比賽中` : ''),
  },
]

export function renderHome(container, { navigate }) {
  container.innerHTML = ''
  const root = document.createElement('div')
  root.className = 'screen screen-home'

  const intro = document.createElement('p')
  intro.className = 'hint'
  intro.textContent = '選一種玩法，共用同一套 170 首歌曲庫'
  root.appendChild(intro)

  GAMES.forEach((game) => {
    const activeGame = game.getActive()
    const card = document.createElement('section')
    card.className = 'game-card'

    const heading = document.createElement('h2')
    heading.textContent = `${game.emoji} ${game.title}`
    card.appendChild(heading)

    const desc = document.createElement('p')
    desc.className = 'hint'
    desc.textContent = game.desc
    card.appendChild(desc)

    if (activeGame) {
      const status = document.createElement('p')
      status.className = 'hint'
      status.textContent = `🎮 進行中 — ${game.status(activeGame)}`
      card.appendChild(status)
    }

    const btn = document.createElement('button')
    btn.className = 'btn btn-primary btn-large'
    btn.textContent = activeGame ? '▶️ 繼續遊戲' : '開始'
    btn.addEventListener('click', () => navigate(game.enterScreen(activeGame)))
    card.appendChild(btn)

    root.appendChild(card)
  })

  container.appendChild(root)
}
