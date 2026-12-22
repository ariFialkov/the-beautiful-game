#!/usr/bin/env python3
"""Build the menu music (public/music) from the songs in tools/music/originals.

Every song is brought to the same loudness: its integrated loudness (EBU R128, LUFS: how loud it sounds on average,
not its peaks) is measured, and one fixed gain brings it to TARGET. Nothing else about the mix is touched (no
compression, no limiting); a song whose peaks would then pass PEAK_CEILING is turned down to fit instead (reported).

To add a song: put the file in tools/music/originals/, add it to tools/music/playlist.json (id, source file, title,
artist), and run  npm run music  (python3 and ffmpeg; nothing else). Songs already built are kept as they are (their
originals needn't be here); --all rebuilds every one.
"""
import json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
SRC = os.path.join(HERE, 'originals'); OUT = os.path.join(ROOT, 'public', 'music')
TARGET = -14.0        # LUFS, integrated
PEAK_CEILING = -1.0   # dBTP
KBPS = 128

def loudness(path, gain_db=0.0):
    """Integrated loudness (LUFS) and true peak (dBTP), after an optional gain."""
    af = (f'volume={gain_db}dB,' if gain_db else '') + 'ebur128=peak=true'
    err = subprocess.run(['ffmpeg', '-nostats', '-i', path, '-af', af, '-f', 'null', '-'], capture_output=True, text=True).stderr
    summary = err[err.rfind('Summary:'):]
    i = float(re.search(r'I:\s+(-?[\d.]+) LUFS', summary).group(1)); tp = float(re.search(r'Peak:\s+(-?[\d.inf]+) dBFS', summary).group(1))
    return i, tp

def duration(path):
    return float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True).stdout)

def main():
    rebuild = '--all' in sys.argv
    os.makedirs(OUT, exist_ok=True)
    playlist = json.load(open(os.path.join(HERE, 'playlist.json')))
    old = {t['id']: t for t in json.load(open(os.path.join(OUT, 'manifest.json')))['tracks']} if os.path.exists(os.path.join(OUT, 'manifest.json')) else {}
    tracks = []
    for t in playlist:
        file = f"{t['id']}.mp3"; dst = os.path.join(OUT, file); src = os.path.join(SRC, t['source'])
        if not rebuild and os.path.exists(dst) and t['id'] in old and not os.path.exists(src):
            tracks.append({**old[t['id']], 'title': t['title'], 'artist': t['artist']}); print(f"{t['id']}: kept"); continue
        if not rebuild and os.path.exists(dst) and t['id'] in old and old[t['id']].get('source') == t['source']:
            tracks.append({**old[t['id']], 'title': t['title'], 'artist': t['artist']}); print(f"{t['id']}: kept"); continue
        i0, tp0 = loudness(src); gain = TARGET - i0
        if tp0 + gain > PEAK_CEILING: print(f"  {t['id']}: peaks would reach {tp0 + gain:.1f} dBTP; turned down {tp0 + gain - PEAK_CEILING:.1f} dB more"); gain = PEAK_CEILING - tp0
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-map_metadata', '-1', '-af', f'volume={gain:.2f}dB', '-ar', '44100', '-ac', '2',
                        '-c:a', 'libmp3lame', '-b:a', f'{KBPS}k', '-metadata', f"title={t['title']}", '-metadata', f"artist={t['artist']}", dst], check=True)
        i1, tp1 = loudness(dst)
        print(f"{t['id']}: {i0:.1f} LUFS (peak {tp0:.1f}) -> gain {gain:+.1f} dB -> {i1:.1f} LUFS (peak {tp1:.1f})")
        tracks.append({'id': t['id'], 'file': file, 'title': t['title'], 'artist': t['artist'], 'seconds': round(duration(dst), 1), 'lufs': round(i1, 1), 'source': t['source']})
    json.dump({'target': TARGET, 'tracks': tracks}, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=1, ensure_ascii=False)
    for f in os.listdir(OUT):
        if f.endswith('.mp3') and f not in {t['file'] for t in tracks}: os.remove(os.path.join(OUT, f)); print(f'removed {f}')
    # the credits (shown in the game under Settings -> Credits)
    json.dump({'title': 'Menu music', 'intro': 'Royalty-free songs, used with thanks to their artists. Each has been levelled to the same loudness (about -14 LUFS) and re-encoded; nothing else is changed.',
               'items': [{'title': t['title'], 'by': t['artist']} for t in tracks], 'outro': ''}, open(os.path.join(OUT, 'credits.json'), 'w'), indent=1, ensure_ascii=False)
    print(f"{len(tracks)} songs, {sum(os.path.getsize(os.path.join(OUT, t['file'])) for t in tracks) / 1e6:.1f} MB")

if __name__ == '__main__':
    main()
