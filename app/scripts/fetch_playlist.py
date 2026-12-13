#!/usr/bin/env python3
"""Download every song in a YouTube playlist into the 猜歌王 song library.

For personal / small-friend-group non-commercial use only. Downloading audio
from YouTube generally isn't allowed by YouTube's Terms of Service -- don't
redistribute the resulting files.

Usage:
    python3 app/scripts/fetch_playlist.py "<youtube_playlist_url>"

One video failing (region-locked, deleted, private, etc.) doesn't abort the
rest of the playlist -- failures are collected and reported at the end.

Requires (see app/scripts/requirements.txt):
    pip3 install yt-dlp
    brew install ffmpeg
"""

import argparse
import json
import sys

import fetch_song as fs


def list_entries(playlist_url):
    """Flat (no-download) enumeration of a playlist's videos."""
    out = fs.run([*fs.YT_DLP, '--flat-playlist', '--dump-json', '--no-warnings', playlist_url])
    entries = []
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        entries.append(json.loads(line))
    return entries


def main():
    parser = argparse.ArgumentParser(description='抓取整個 YouTube 播放清單加入猜歌王歌曲庫')
    parser.add_argument('playlist_url', help='YouTube 播放清單網址')
    parser.add_argument('--no-lookup', action='store_true', help='跳過線上查詢原唱/年份/性別（離線或想快一點時用）')
    args = parser.parse_args()

    fs.SONGS_DIR.mkdir(parents=True, exist_ok=True)

    print('讀取播放清單內容...')
    entries = list_entries(args.playlist_url)
    total = len(entries)
    if total == 0:
        raise SystemExit('播放清單是空的，或無法讀取')
    print(f'播放清單共有 {total} 首')

    catalog = fs.load_catalog()
    succeeded = []
    failed = []

    for i, entry in enumerate(entries, start=1):
        video_id = entry.get('id')
        title = entry.get('title') or video_id
        video_url = f'https://www.youtube.com/watch?v={video_id}'

        print(f'[{i}/{total}] {title}')
        try:
            meta = fs.probe(video_url)
            duration = meta.get('duration')
            if not duration:
                raise RuntimeError('無法取得歌曲長度')
            video_title = meta.get('title', title)
            guessed_title, guessed_artist = fs.parse_title(video_title)

            artist, year, genders = guessed_artist, None, []
            if not args.no_lookup:
                info = fs.enrich_metadata(guessed_title, guessed_artist)
                artist, year, genders = info['artist'], info['year'], info['genders']

            fs.download(video_url, video_id)
            catalog = fs.upsert(catalog, {
                'id': video_id,
                'title': guessed_title,
                'videoTitle': video_title,
                'artist': artist,
                'year': year,
                'genders': genders,
                'file': f'{video_id}.mp3',
                'duration': duration,
            })
            # Save after each success so a mid-batch interruption (Ctrl-C,
            # network drop) doesn't lose everything downloaded so far.
            fs.save_catalog(catalog)
            succeeded.append(title)
        except (SystemExit, RuntimeError) as e:
            print(f'  跳過（{e}）', file=sys.stderr)
            failed.append(title)

    print()
    print(f'完成！成功 {len(succeeded)} 首，失敗 {len(failed)} 首')
    if failed:
        print('失敗的歌曲：')
        for title in failed:
            print(f'  - {title}')
    print(f'目前歌曲庫共有 {len(catalog)} 首歌')


if __name__ == '__main__':
    main()
