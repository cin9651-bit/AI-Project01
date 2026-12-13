#!/usr/bin/env python3
"""One-off cleanup over every song already in catalog.json:

1. Re-run the title/artist parsing heuristic (fetch_song.parse_title) over
   the original videoTitle -- always overwrites title/artist, since every
   entry so far only ever held a previous auto-guess (nothing here has been
   through the App's manual-edit path, which lives in browser localStorage,
   not catalog.json). Safe to re-derive fresh after improving the parser.
2. Look up original artist / exact release year / artist gender-or-group
   online (fetch_song.enrich_metadata) for anything not already set.

Usage:
    python3 app/scripts/retag_catalog.py            # re-parse titles + online lookup
    python3 app/scripts/retag_catalog.py --no-lookup # re-parse titles only (fast, offline)
"""

import argparse

import fetch_song as fs


def main():
    parser = argparse.ArgumentParser(description='重新整理歌曲庫的歌名/歌手/年份/性別')
    parser.add_argument('--no-lookup', action='store_true', help='跳過線上查詢原唱/年份/性別（離線或想快一點時用）')
    args = parser.parse_args()

    catalog = fs.load_catalog()
    title_changed = 0
    artist_changed = 0
    info_changed = 0

    for i, entry in enumerate(catalog, start=1):
        raw_title = entry.get('videoTitle') or entry['title']
        guessed_title, guessed_artist = fs.parse_title(raw_title)

        entry['videoTitle'] = raw_title
        if entry.get('title') != guessed_title:
            entry['title'] = guessed_title
            title_changed += 1
        if guessed_artist and entry.get('artist') != guessed_artist:
            entry['artist'] = guessed_artist
            artist_changed += 1

        needs_year = not entry.get('year')
        needs_genders = not entry.get('genders')
        if not args.no_lookup and (needs_year or needs_genders):
            print(f'[{i}/{len(catalog)}] 查詢中: {entry["title"]}')
            info = fs.enrich_metadata(entry['title'], entry.get('artist'))
            if needs_year and info['year']:
                entry['year'] = info['year']
                info_changed += 1
            if needs_genders and info['genders']:
                entry['genders'] = info['genders']
            if not entry.get('artist') and info['artist']:
                entry['artist'] = info['artist']

        fs.save_catalog(catalog)  # save incrementally in case of interruption

    print(f'完成！更新了 {title_changed} 首歌的歌名、{artist_changed} 首歌的歌手，{info_changed} 首歌補上了年份')
    print('查不到或猜不準的可以到 App 設定畫面手動修正')


if __name__ == '__main__':
    main()
