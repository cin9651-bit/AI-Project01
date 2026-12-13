#!/usr/bin/env python3
"""Download a song's audio from YouTube into the 猜歌王 web app's song library.

For personal / small-friend-group non-commercial use only. Downloading audio
from YouTube generally isn't allowed by YouTube's Terms of Service -- don't
redistribute the resulting files.

Usage:
    python3 app/scripts/fetch_song.py "<youtube_url>" ["display name"]

Requires (see app/scripts/requirements.txt):
    pip3 install yt-dlp
    brew install ffmpeg   # yt-dlp shells out to ffmpeg to produce mp3
"""

import argparse
import json
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
SONGS_DIR = APP_ROOT / 'public' / 'songs'
CATALOG_PATH = SONGS_DIR / 'catalog.json'

# Invoked as `python3 -m yt_dlp` rather than relying on a bare `yt-dlp` on
# PATH: `pip3 install --user` (the common case when the system Python's
# site-packages isn't writable) puts the yt-dlp console script somewhere
# that often isn't on PATH, but the module is always importable this way.
YT_DLP = [sys.executable, '-m', 'yt_dlp']

# YouTube's "web" client (yt-dlp's default) currently triggers a server-side
# SABR-streaming enforcement that breaks extraction ("The page needs to be
# reloaded."). Requesting the android client sidesteps it -- it loses access
# to some premium formats (they'd need a PO token we don't have), but still
# exposes plain audio/progressive formats good enough for short game clips.
PLAYER_CLIENT_ARGS = ['--extractor-args', 'youtube:player_client=android']

# Trailing "junk" commonly tacked onto music-video titles on YouTube, in
# rough order of how likely they are to appear together (stripped repeatedly
# until none match, since videos often stack several of these).
_JUNK_PATTERNS = [
    r'\(?official\s*music\s*video\)?',
    r'\(?official\s*(lyric\s*)?video\)?',
    r'\(?official\s*mv\)?',
    r'官方(完整版|動畫版|MV|完整版MV)*',
    r'完整版\s*MV',
    r'動態歌詞\s*Lyrics',
    r'\bmusic\s*video\b',
    r'\blyric(s)?\s*video\b',
    r'\bm\s*/\s*v\b',
    r'\bmv\b',
    r'\b4K\s*(UltraHD)?\b',
    r'\bHD\b',
    r'[\*\-]{2,}',
    r'(粵|粤|國|国)(語|语)版',
]
_JUNK_RE = re.compile('|'.join(f'(?:{p})' for p in _JUNK_PATTERNS), re.IGNORECASE)

# Weaker single-character delimiters, tried only after the stronger " - "
# separator and the 「Artist【Title】」 bracket convention both fail to match
# -- a bare "-" or "~" sometimes shows up *inside* a title/branding tail
# rather than between artist and title, so it's the least trustworthy signal.
_WEAK_DELIMITERS = ['-', '~', '|', '／', '/']
_BRACKET_PAIRS = [('【', '】'), ('「', '」'), ('『', '』'), ('《', '》')]


# Promo/quality tags that sometimes appear as a *leading* bracket group
# before the actual "Artist ... Title" content (e.g. "【纯享】董嘉鸿粤语版
# 《租购》..."). These aren't the artist name -- strip the bracket entirely
# rather than letting the split logic mistake it (plus everything up to the
# next bracket) for the artist.
_LEADING_PROMO_TAGS = ['纯享', '純享', '官方', '超清', '完整版', '精華版', '精华版', '未增删版', '未增刪版']


def _strip_leading_promo_tag(text):
    m = re.match(r'^【([^】]*)】\s*(.+)$', text)
    if m and m.group(1) in _LEADING_PROMO_TAGS:
        return m.group(2).strip()
    return text


def _strip_junk(text):
    prev = None
    while prev != text:
        prev = text
        text = _JUNK_RE.sub('', text)
    # Collapse leftover empty bracket pairs (including plain [] used for
    # "[Official Video]"-style tags) left behind by stripping junk out of
    # their middle.
    text = re.sub(r'[（(]\s*[）)]|【\s*】|「\s*」|『\s*』|《\s*》|\[\s*\]', '', text)
    return re.sub(r'\s+', ' ', text).strip(' -~|／/、,，')


def _split_on_brackets(text):
    for open_b, close_b in _BRACKET_PAIRS:
        if open_b in text and close_b in text:
            before = text[:text.index(open_b)].strip()
            inside = text[text.index(open_b) + 1 : text.index(close_b)].strip()
            if before and inside:
                return inside, before
    return None


def parse_title(raw_title):
    """Best-effort split of a raw YouTube music-video title into
    (clean_title, artist_guess). This is a heuristic over common naming
    conventions, not a reliable parser -- it will get plenty of titles
    wrong or only partially clean. That's expected: the web app lets the
    host edit title/artist by hand afterward for anything this misses."""
    cleaned = _strip_leading_promo_tag(_strip_junk(raw_title))

    if ' - ' in cleaned:
        left, right = cleaned.split(' - ', 1)
        left, right = left.strip(), right.strip()
        if left and right:
            return _strip_junk(right) or right, left

    bracket_split = _split_on_brackets(cleaned)
    if bracket_split:
        return bracket_split

    for delim in _WEAK_DELIMITERS:
        if delim in cleaned:
            left, right = cleaned.split(delim, 1)
            left, right = left.strip(), right.strip()
            if left and right:
                return _strip_junk(right) or right, left

    return cleaned or raw_title, None


USER_AGENT = 'GuessSongKing/1.0 (personal party-game project; contact: n/a)'

# MusicBrainz asks unauthenticated clients to keep to 1 req/sec.
_MB_MIN_INTERVAL = 1.1
_mb_last_call = 0.0


def _http_get_json(url, headers=None):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except Exception:
        return None


def lookup_release_info(title, artist):
    """Query the free iTunes Search API for a song's original artist and
    release year. Best-effort: returns (year, original_artist) or (None, None)
    if nothing matches closely enough. Not reliable for obscure/regional
    tracks -- the web app still lets the host correct anything wrong."""
    query = f'{artist} {title}' if artist else title
    url = 'https://itunes.apple.com/search?' + urllib.parse.urlencode({
        'term': query, 'media': 'music', 'entity': 'song', 'limit': 5,
    })
    data = _http_get_json(url)
    if not data or not data.get('results'):
        return None, None

    for result in data['results']:
        track = result.get('trackName', '')
        if normalize_for_match(title) in normalize_for_match(track) or normalize_for_match(track) in normalize_for_match(title):
            release_date = result.get('releaseDate', '')
            year = int(release_date[:4]) if release_date[:4].isdigit() else None
            return year, result.get('artistName')

    # No close title match among the top results -- don't trust the year
    # from an unrelated hit (a search engine will always return *something*,
    # and blindly taking its release date has produced clearly-wrong years,
    # e.g. a completely different, much newer song). Only the artist name is
    # cautiously kept as a last resort, and only when we had no better guess.
    if not artist:
        top = data['results'][0]
        return None, top.get('artistName')
    return None, None


def normalize_for_match(s):
    return re.sub(r'[\s\W_]+', '', (s or '')).lower()


def lookup_artist_gender(artist_name):
    """Query MusicBrainz's open artist database for whether `artist_name` is
    a solo Person (and their gender, if listed) or a Group/band. Returns a
    list like ['female'], ['male'], ['group'], or [] if no confident match."""
    global _mb_last_call
    if not artist_name:
        return []

    wait = _MB_MIN_INTERVAL - (time.time() - _mb_last_call)
    if wait > 0:
        time.sleep(wait)

    url = 'https://musicbrainz.org/ws/2/artist/?' + urllib.parse.urlencode({
        'query': f'artist:"{artist_name}"', 'fmt': 'json', 'limit': 1,
    })
    data = _http_get_json(url)
    _mb_last_call = time.time()

    if not data or not data.get('artists'):
        return []
    artist = data['artists'][0]
    if normalize_for_match(artist.get('name', '')) != normalize_for_match(artist_name):
        return []  # top hit isn't actually this artist -- don't guess

    if artist.get('type') == 'Group':
        return ['group']
    gender = (artist.get('gender') or '').lower()
    if gender in ('male', 'female'):
        return [gender]
    return []


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        raise SystemExit(f'指令失敗: {" ".join(cmd)}')
    return result.stdout


def probe(url):
    """Metadata-only pass (no download) to get a stable id/title/duration."""
    out = run([*YT_DLP, *PLAYER_CLIENT_ARGS, '--no-playlist', '--skip-download', '--dump-json', url])
    return json.loads(out)


def download(url, video_id):
    """Download+convert to mp3, letting yt-dlp pick whatever audio-only
    format YouTube currently serves (bestaudio/best) rather than hardcoding
    an itag, which breaks whenever YouTube reshuffles formats."""
    out_template = str(SONGS_DIR / f'{video_id}.%(ext)s')
    run([
        *YT_DLP,
        *PLAYER_CLIENT_ARGS,
        '-f', 'bestaudio/best',
        '-x', '--audio-format', 'mp3',
        '--audio-quality', '0',
        '--no-playlist',
        '-o', out_template,
        url,
    ])
    mp3_path = SONGS_DIR / f'{video_id}.mp3'
    if not mp3_path.exists():
        raise SystemExit(f'下載後找不到 {mp3_path}，可能是 ffmpeg 未安裝或轉檔失敗')
    return mp3_path


def load_catalog():
    if CATALOG_PATH.exists():
        return json.loads(CATALOG_PATH.read_text(encoding='utf-8'))
    return []


def save_catalog(catalog):
    CATALOG_PATH.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding='utf-8'
    )


def upsert(catalog, entry):
    for i, existing in enumerate(catalog):
        if existing['id'] == entry['id']:
            catalog[i] = entry
            return catalog
    catalog.append(entry)
    return catalog


def enrich_metadata(title, artist_guess):
    """Best-effort online lookup: original artist, exact release year, and
    the artist's gender or group-status. Every part of this can silently
    come back empty (no internet, no match, obscure track) -- callers treat
    None/[] as 'unknown', not an error."""
    year, original_artist = lookup_release_info(title, artist_guess)
    artist = original_artist or artist_guess
    genders = lookup_artist_gender(artist) if artist else []
    return {
        'artist': artist,
        'year': year,
        'genders': genders,
    }


def main():
    parser = argparse.ArgumentParser(description='抓取 YouTube 音軌加入猜歌王歌曲庫')
    parser.add_argument('url', help='YouTube 影片網址')
    parser.add_argument('display_name', nargs='?', default=None, help='顯示的歌名（預設用影片標題）')
    parser.add_argument('--artist', default=None, help='歌手名稱（不指定的話會自動查詢原唱）')
    parser.add_argument('--year', type=int, default=None, help='確切發行年份，例如 1999（不指定的話會自動查詢）')
    parser.add_argument('--genders', default=None, help='逗號分隔，可選 male,female,group（不指定的話會自動查詢）')
    parser.add_argument('--no-lookup', action='store_true', help='跳過線上查詢原唱/年份/性別（離線或想快一點時用）')
    args = parser.parse_args()

    SONGS_DIR.mkdir(parents=True, exist_ok=True)

    print('抓取影片資訊...')
    meta = probe(args.url)
    video_id = meta['id']
    video_title = meta.get('title', video_id)
    duration = meta.get('duration')

    if not duration:
        raise SystemExit('無法取得歌曲長度（duration），無法繼續')

    guessed_title, guessed_artist = parse_title(video_title)
    title = args.display_name or guessed_title
    artist = args.artist or guessed_artist
    year = args.year
    genders = args.genders.split(',') if args.genders else []

    if not args.no_lookup:
        print('查詢原唱／發行年份／歌手性別...')
        info = enrich_metadata(title, artist)
        artist = args.artist or info['artist']
        year = args.year or info['year']
        genders = genders or info['genders']

    print(f'下載並轉檔為 mp3: {title} ({video_id})...')
    download(args.url, video_id)

    catalog = load_catalog()
    catalog = upsert(catalog, {
        'id': video_id,
        'title': title,
        'videoTitle': video_title,  # original YouTube title, kept for reference/re-parsing
        'artist': artist,
        'year': year,
        'genders': genders,
        'file': f'{video_id}.mp3',
        'duration': duration,
    })
    save_catalog(catalog)

    print(f'完成！已加入歌曲庫：{title}（歌手：{artist or "未知"}／年份：{year or "未知"}／性別：{",".join(genders) or "未知"}）')
    print(f'目前歌曲庫共有 {len(catalog)} 首歌')
    print('提示：自動判斷的資料是猜測，不準的話可以在 App 設定畫面手動修改')


if __name__ == '__main__':
    main()
