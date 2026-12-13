// Shared team-status list used by both the host screen (live, turn marker +
// token correction) and the end screen (final, read-only, ranked).

export function renderScoreboard(players, { activeTeamId, winTarget, onAdjustToken, sorted = false } = {}) {
  const list = sorted
    ? [...players].sort((a, b) => b.timeline.length - a.timeline.length || b.tokens - a.tokens)
    : players

  const el = document.createElement('div')
  el.className = 'scoreboard'

  list.forEach((player, idx) => {
    const row = document.createElement('div')
    row.className = 'scoreboard-row'

    if (sorted) {
      const rank = document.createElement('span')
      rank.className = 'scoreboard-rank'
      rank.textContent = idx === 0 ? '🏆' : `#${idx + 1}`
      row.appendChild(rank)
    } else if (player.id === activeTeamId) {
      const turnMarker = document.createElement('span')
      turnMarker.className = 'scoreboard-rank'
      turnMarker.textContent = '🎯'
      row.appendChild(turnMarker)
    }

    const name = document.createElement('span')
    name.className = 'scoreboard-name'
    name.textContent = player.name
    row.appendChild(name)

    const cards = document.createElement('span')
    cards.className = 'scoreboard-score'
    cards.textContent = winTarget ? `${player.timeline.length}/${winTarget}` : `${player.timeline.length}`
    row.appendChild(cards)

    const tokens = document.createElement('span')
    tokens.className = 'scoreboard-tokens'
    tokens.textContent = `${player.tokens}`
    row.appendChild(tokens)

    if (onAdjustToken) {
      const minusBtn = document.createElement('button')
      minusBtn.className = 'btn btn-undo btn-token-adjust'
      minusBtn.textContent = '－'
      minusBtn.addEventListener('click', () => onAdjustToken(player.id, -1))
      row.appendChild(minusBtn)

      const plusBtn = document.createElement('button')
      plusBtn.className = 'btn btn-score btn-token-adjust'
      plusBtn.textContent = '＋'
      plusBtn.addEventListener('click', () => onAdjustToken(player.id, 1))
      row.appendChild(plusBtn)
    }

    el.appendChild(row)
  })

  return el
}
