#!/usr/bin/env python3
"""Generate the crowd's audio (public/crowd): the stadium itself from real recordings, and the chants sung by a crowd
of text-to-speech voices.

1. Recordings: real football crowds from Freesound, all under licences that allow commercial use (CC0, or CC BY with
   credit: public/crowd/credits.json, shown in the game under Settings -> Credits). They're fetched from the LAION Freesound set on Hugging Face
   (benjamin-paine/freesound-laion-640k: only the rows needed, by HTTP range requests into its Parquet files), cut,
   levelled and encoded: three beds that loop seamlessly (the murmur of a full ground, a roaring one for danger,
   booing) and one-shots (goal roars, the "ooh" of a near miss, boos, a foul's protest, whistles, applause).
2. Chants: terrace songs (chants.py) sung by dozens of Kokoro voices on the notes and put far across a stadium
   (sing.py); each opposition's names (its keeper, its best forward, its best player, and the team) are sung
   separately for the name slots, one sprite per team, so a match loads only its two.

Setup (once):
    python3 -m venv tools/crowd/.venv
    tools/crowd/.venv/bin/pip install kokoro-onnx soundfile praat-parselmouth scipy pyarrow requests
Then:
    npm run crowd           (or: tools/crowd/.venv/bin/python tools/crowd/generate.py)

The Kokoro model is shared with the commentary (tools/commentary/.models, downloaded there on first use, or
$KOKORO_DIR). Sources, sung syllables and rendered clips are cached (tools/crowd/.sources, .cache).
"""
import hashlib, importlib.util, io, json, os, re, subprocess, sys, tempfile
from multiprocessing import Pool
import numpy as np
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'public', 'crowd')
SOURCES = os.path.join(HERE, '.sources'); CLIPS = os.path.join(HERE, '.cache', 'clips')
VERSION = 1
sys.path.insert(0, HERE)

# ------------------------------------------------------------------------------------------------- recordings
DATASET = 'https://huggingface.co/datasets/benjamin-paine/freesound-laion-640k/resolve/main/'
RSR = 48000
# Beds (looped): a stretch of a recording, its loudness (dBFS RMS).
# (kept to 80, 60 and 30 s: the game holds them decoded, about 190 kB a second)
BEDS = {'calm': (494360, 0.0, 83.0, -20), 'roar': (612046, 1.0, 64.0, -17), 'boo': (486203, 0.5, 33.5, -19)}
# One-shots: (source, from, to) seconds, and each kind's loudness at its loudest.
SHOTS = {
    'goal': ([(494352, 4.6, 14.8), (237678, 2.6, 22.0), (463492, 4.2, 9.9)], -11),
    'cheer': ([(397434, 0.0, 20.3)], -16),
    'ooh': ([(237683, 3.6, 9.5), (237684, 1.6, 7.0), (237674, 35.5, 41.5), (494362, 2.6, 7.5), (494361, 0.4, 3.8), (237674, 7.4, 12.5)], -14),
    'huuu': ([(612131, 30.0, 36.5)], -14),
    'boo': ([(494359, 4.6, 13.0), (440087, 0.15, 8.5), (463919, 0.0, 8.0)], -15),
    'foul': ([(189822, 0.0, 6.0)], -16),
    'whistles': ([(463920, 0.0, 10.0)], -19),
    'applause': ([(463915, 3.0, 13.0), (57587, 0.0, 5.8), (263678, 0.0, 11.8), (463924, 0.0, 9.0)], -17),
}

def source(i: int) -> np.ndarray:
    """A source recording (mono, RSR), fetched once into .sources."""
    p = os.path.join(SOURCES, f'{i}.flac')
    if not os.path.exists(p):
        import pyarrow.parquet as pq
        from rangefile import RangeFile
        s = next(x for x in json.load(open(os.path.join(HERE, 'sources.json'))) if x['id'] == i)
        pf = pq.ParquetFile(RangeFile(DATASET + s['file'], block=4 << 20))
        a = pf.read_row_group(s['rg'], columns=['audio']).column('audio').to_pylist()[s['row']]
        os.makedirs(SOURCES, exist_ok=True); open(p, 'wb').write(a['bytes'])
        print(f'  fetched {i} ({s["title"]})', flush=True)
    x, sr = sf.read(p, always_2d=True); x = x.mean(1)
    if sr != RSR: from scipy.signal import resample_poly; x = resample_poly(x, RSR, sr)
    return x.astype(np.float32)

def rms_db(x): return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)
def loudest(x, sr, win=1.5):
    n = int(win * sr); return max(rms_db(x[i:i + n]) for i in range(0, max(1, len(x) - n), n // 4))

def mp3(x: np.ndarray, sr: int, kbps: int, path=None) -> bytes:
    with tempfile.TemporaryDirectory() as d:
        a = os.path.join(d, 'a.wav'); b = os.path.join(d, 'b.mp3')
        sf.write(a, x.T if x.ndim == 2 else x, sr)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-c:a', 'libmp3lame', '-b:a', f'{kbps}k', b], check=True)
        data = open(b, 'rb').read()
    if path: os.makedirs(os.path.dirname(path), exist_ok=True); open(path, 'wb').write(data)
    return data

def bed(name, i, a, b, level):
    """A seamless loop: the end cross-faded into the start (3 s), the loop padded with half a second of itself either
    side so the player can loop between any two points one period apart."""
    x = source(i); x = x[int(a * RSR): int(b * RSR) if b else len(x)]
    F = 3 * RSR; P = len(x) - F
    w = np.linspace(0, np.pi / 2, F); y = x[:P].copy(); y[:F] = x[:F] * np.sin(w) + x[P:P + F] * np.cos(w)
    y *= 10 ** ((level - rms_db(y)) / 20)
    pad = RSR // 2; z = np.concatenate([y[-pad:], y, y[:pad]])
    mp3(np.clip(z, -0.99, 0.99), RSR, 64, os.path.join(OUT, f'bed-{name}.mp3'))
    return {'file': f'bed-{name}.mp3', 'period': round(P / RSR, 4), 'pad': 0.5}

def shot(i, a, b, level) -> np.ndarray:
    x = source(i)[int(a * RSR): int(b * RSR)].copy()
    fi, fo = int(0.04 * RSR), min(len(x) // 3, int(1.4 * RSR))
    x[:fi] *= np.sin(np.linspace(0, np.pi / 2, fi)) ** 2; x[-fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
    x *= 10 ** ((level - loudest(x, RSR)) / 20); return np.clip(x, -0.99, 0.99)

class Sprite:
    """Clips end to end in one file, each a complete MP3: [byte offset, byte length, seconds]."""
    def __init__(self, name): self.name, self.data = name, bytearray()
    def add(self, data: bytes, dur: float): e = [len(self.data), len(data), round(dur, 3)]; self.data += data; return e
    def write(self):
        p = os.path.join(OUT, self.name); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(self.data)
        return hashlib.sha1(self.data).hexdigest()[:12]

# ------------------------------------------------------------------------------------------------- chants and names
def _spoken():
    spec = importlib.util.spec_from_file_location('commentary_generate', os.path.join(HERE, '..', 'commentary', 'generate.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m.spoken

TEAM_WORD = {'United States': 'U S A', 'South Korea': 'Korea', 'Tyneside United': 'United', 'Glasgow Hoops': 'Hoops', 'Glasgow Thistle': 'Thistle'}
def team_word(t) -> str:
    """What a crowd calls a side: a club by the last word of its name (the Royals: 'Royals'), a country by name."""
    if t['name'] in TEAM_WORD: return TEAM_WORD[t['name']]
    return t['name'] if t['nation'] else t['name'].split()[-1]

def targets(t) -> list:
    """The opposition players a crowd picks on: the keeper, the best forward, the best player besides."""
    ps = t['players']; out = []
    gk = next((p for p in ps if p['pos'] == 'GK'), None); out += [gk] if gk else []
    fw = sorted([p for p in ps if p['pos'] in ('ST', 'LW', 'RW', 'CAM')], key=lambda p: -p['rating'])
    if fw: out.append(fw[0])
    rest = sorted([p for p in ps if p not in out], key=lambda p: -p['rating'])
    if rest: out.append(rest[0])
    return out

def count_syllables(text: str) -> int:
    n = 0
    for w in re.findall(r"[A-Za-z']+", text):
        w = w.lower(); g = re.findall(r'[aeiouy]+', w)
        n += max(1, len(g) - (1 if w.endswith('e') and len(g) > 1 and not w.endswith(('le', 'ee')) else 0))
    return max(1, n)

def clip_key(kind, payload) -> str:
    import sing
    src = open(os.path.join(HERE, 'sing.py'), 'rb').read()
    return hashlib.sha1(json.dumps([VERSION, kind, payload], sort_keys=True).encode() + src).hexdigest()[:16]

def render(job):
    """A chant (its syllables) or a name (its text, slot) sung by the crowd, dry; cached as .npy."""
    os.environ.setdefault('OMP_NUM_THREADS', '1')
    import sing
    from chants import BPM, SLOTS
    kind, payload, seed = job
    key = clip_key(kind, payload); p = os.path.join(CLIPS, key + '.npy')
    if os.path.exists(p): return key, json.load(open(p + '.json'))
    if kind == 'chant':
        dry, grid = sing.render_line(payload['sylls'], BPM, SLOTS, n=40, seed=seed)
        meta = {'slots': [{'at': round(g, 3), **{k: v for k, v in s.items()}} for g, s in zip(grid, [s for s in payload['sylls'] if isinstance(s, dict)])]}
    else:
        slot = SLOTS[payload['slot']]; notes = slot['notes'][min(max(slot['notes']), count_syllables(payload['text']))]
        sylls = [(payload['text'], notes, slot['sung']), ('-', None, slot['beats'] - slot['sung'])]
        dry, _ = sing.render_line(sylls, BPM, SLOTS, n=40, seed=seed); meta = {}
    os.makedirs(CLIPS, exist_ok=True); np.save(p, dry.astype(np.float16)); json.dump(meta, open(p + '.json', 'w'))
    return key, meta

def main():
    os.makedirs(OUT, exist_ok=True)
    from chants import CHANTS, BPM
    import sing
    spoken = _spoken()
    man = {'version': VERSION, 'beds': {}, 'shots': {}, 'chants': {}, 'teams': {}, 'bpm': BPM, 'hash': {}}
    # 1. recordings
    print('recordings', flush=True)
    for name, (i, a, b, lv) in BEDS.items(): man['beds'][name] = bed(name, i, a, b, lv)
    sp = Sprite('reactions.mp3')
    for kind, (cuts, lv) in SHOTS.items():
        man['shots'][kind] = []
        for (i, a, b) in cuts:
            x = shot(i, a, b, lv); man['shots'][kind].append(sp.add(mp3(x, RSR, 80), len(x) / RSR))
    man['hash']['reactions.mp3'] = sp.write()
    # 2. chants and names
    roster = json.loads(subprocess.run(['node', '--import', 'tsx', os.path.join(HERE, 'roster.ts')], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    jobs = [('chant', {'id': cid, 'sylls': c['sylls']}, 11 + k) for k, (cid, c) in enumerate(CHANTS.items())]
    names = {}
    for t in roster:
        names[t['id']] = {'team': ('name', {'text': spoken(team_word(t)), 'slot': 'T2'}, 3), 'players': {}}
        for p in targets(t):
            full = spoken(p['name']); sur = spoken(p['short'])
            names[t['id']]['players'][p['id']] = {'P4': ('name', {'text': full, 'slot': 'P4'}, 5), 'P2': ('name', {'text': sur, 'slot': 'P2'}, 7)}
    for t in names.values():
        jobs.append(t['team']); jobs += [j for p in t['players'].values() for j in p.values()]
    uniq = {clip_key(k, p): (k, p, s) for k, p, s in jobs}
    print(f'chants and names: {len(uniq)} clips to sing', flush=True)
    done = {}
    with Pool(int(os.environ.get('JOBS', '4'))) as pool:
        for n, (key, meta) in enumerate(pool.imap_unordered(render, list(uniq.values())), 1):
            done[key] = meta
            if n % 20 == 0 or n == len(uniq): print(f'  {n}/{len(uniq)}', flush=True)
    from stadium import stadium
    def load(k, p):
        """A sung clip, put in the stadium, trimmed once its reverb has died away."""
        wet = stadium(np.load(os.path.join(CLIPS, clip_key(k, p) + '.npy')).astype(np.float32))
        e = np.abs(wet).max(0); last = np.where(e > 2e-3)[0]
        return wet[:, : (last[-1] + 1200) if len(last) else wet.shape[1]]
    cs = Sprite('chants.mp3')
    for cid, c in CHANTS.items():
        k, p, _ = next(j for j in jobs if j[0] == 'chant' and j[1]['id'] == cid); x = load(k, p)
        man['chants'][cid] = {'span': cs.add(mp3(x, sing.SR, 64), x.shape[1] / sing.SR), 'about': c['about'], 'when': c['when'], 'slots': done[clip_key(k, p)]['slots']}
    man['hash']['chants.mp3'] = cs.write()
    for tid, t in names.items():
        s = Sprite(f'names/{tid}.mp3'); x = load(*t['team'][:2]); entry = {'file': s.name, 'team': s.add(mp3(x, sing.SR, 48), x.shape[1] / sing.SR), 'players': {}}
        for pid, slots in t['players'].items():
            entry['players'][pid] = {}
            for slot, j in slots.items(): x = load(*j[:2]); entry['players'][pid][slot] = s.add(mp3(x, sing.SR, 48), x.shape[1] / sing.SR)
        man['teams'][tid] = entry; man['hash'][s.name] = s.write()
    json.dump(man, open(os.path.join(OUT, 'manifest.json'), 'w'), separators=(',', ':'))
    credits()
    size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs)
    print(f'done: {len(man["chants"])} chants, {len(names)} teams, {size / 1e6:.1f} MB in public/crowd')

def credits():
    # (as JSON, shown in the game under Settings -> Credits: the platform the game is uploaded to takes no .md files)
    src = json.load(open(os.path.join(HERE, 'sources.json')))
    lic = {'CC0-1.0': ('CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'), 'CC-BY-4.0': ('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'), 'CC-BY-3.0': ('CC BY 3.0', 'https://creativecommons.org/licenses/by/3.0/')}
    out = {'title': 'Crowd sound',
           'intro': 'The stadium recordings are from Freesound (https://freesound.org), by the people below. Those marked CC0 are in the public domain; the CC BY ones are used under their licence, with thanks. They have been cut, levelled and re-encoded for the game.',
           'items': [{'title': s['title'], 'by': s['user'], 'url': s['url'], 'license': lic[s['license']][0], 'licenseUrl': lic[s['license']][1]} for s in src],
           'outro': 'The chants are sung by voices from Kokoro (https://github.com/hexgrad/kokoro) (Apache 2.0), a text-to-speech model, made to sing by the game\'s own tools (tools/crowd). No real person\'s voice is used. The tunes are original.'}
    json.dump(out, open(os.path.join(OUT, 'credits.json'), 'w'), indent=1, ensure_ascii=False)

if __name__ == '__main__':
    main()
