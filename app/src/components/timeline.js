// Renders one team's card timeline as a horizontally-scrollable row of
// year-labelled cards with tappable gaps between them (and at both ends).
// Tapping a gap reports its index — inserting at index i means "between
// the card currently at i-1 and the card currently at i" (i=0 is before
// everything, i=cards.length is after everything).
//
// `cards` must already be sorted ascending by year — sorting needs catalog
// data (title/year) this component doesn't have, so that's the caller's job
// (host.js), keeping this component just a dumb renderer like scoreboard.js.
export function renderTimeline(cards, { primaryGap = null, secondaryGap = null, onSelectGap, interactive = true } = {}) {
  const row = document.createElement('div')
  row.className = 'timeline-row'

  function makeGap(index) {
    const gap = document.createElement('button')
    gap.type = 'button'
    gap.className = 'timeline-gap'
    if (index === primaryGap) gap.classList.add('gap-selected-primary')
    if (index === secondaryGap) gap.classList.add('gap-selected-secondary')
    gap.disabled = !interactive
    gap.setAttribute('aria-label', `插入位置 ${index + 1}`)
    if (interactive) {
      gap.addEventListener('click', () => onSelectGap?.(index))
    }
    return gap
  }

  row.appendChild(makeGap(0))
  cards.forEach((card, i) => {
    const chip = document.createElement('div')
    chip.className = 'timeline-card'
    const year = document.createElement('span')
    year.className = 'timeline-card-year'
    year.textContent = card.year
    const title = document.createElement('span')
    title.className = 'timeline-card-title'
    title.textContent = card.title
    chip.appendChild(year)
    chip.appendChild(title)
    row.appendChild(chip)
    row.appendChild(makeGap(i + 1))
  })

  if (cards.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'hint timeline-empty'
    empty.textContent = '（時間軸還是空的，這張會是第一張）'
    row.appendChild(empty)
  }

  return row
}
