// Reads the pilot lyrics library at public/songs/lyrics.json (see
// [[project_catalog_update_workflow]]-style memory note: this is the
// lyric-gathering equivalent, currently a 24-song pilot batch, not full
// catalog coverage). Mirrors catalog.js's fetch/cache shape.

let cached = null

export async function loadLyrics() {
  if (cached) return cached
  const res = await fetch('/songs/lyrics.json', { cache: 'no-cache' })
  if (!res.ok) throw new Error(`無法讀取歌詞庫 (lyrics.json): ${res.status}`)
  cached = await res.json()
  return cached
}
