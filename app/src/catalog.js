// Reads the static song library written by app/scripts/fetch_song.py.
// catalog.json lives under public/songs/, which is excluded from the SW's
// build-time precache (see vite.config.js globIgnores) so newly-fetched
// songs show up without a rebuild — it's just fetched live over the network,
// same as any other request. This is fine because the setup screen already
// requires network to pre-cache the chosen playlist's mp3s anyway.

import { getSongTag } from './state.js'

let cached = null

export async function loadCatalog() {
  if (cached) return cached
  const res = await fetch('/songs/catalog.json', { cache: 'no-cache' })
  if (!res.ok) throw new Error(`無法讀取歌曲庫 (catalog.json): ${res.status}`)
  cached = await res.json()
  return cached
}

export function songUrl(song) {
  return `/songs/${song.file}`
}

// Overlays in-app-edited title/artist/year/genders tags (see state.js) on top
// of whatever catalog.json shipped with (which may itself already carry
// values looked up by app/scripts/fetch_song.py's online metadata lookup). Tag
// values win when present, otherwise fall back to the catalog's own value.
export function mergedSong(song) {
  const tag = getSongTag(song.id)
  return {
    ...song,
    title: tag.title || song.title,
    artist: tag.artist || song.artist || null,
    year: tag.year || song.year || null,
    genders: tag.genders?.length ? tag.genders : song.genders || [],
  }
}
