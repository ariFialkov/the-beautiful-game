#!/usr/bin/env python3
"""Generate the game's sound effects (public/sfx).

Pitch sounds are real recordings: football kicks, footsteps on grass, mud, snow and a sports-hall floor, a referee's
whistle, the goalpost, the net, glove catches, slides and falls, ball bounces, light rain. All are from Freesound under
licences that allow commercial use (CC0, or CC BY with credit: public/sfx/credits.json, shown under Settings -> Credits), fetched from the LAION Freesound
set on Hugging Face (only the rows needed, by HTTP range requests). Most recordings hold many hits (a run of kicks, a
walk across a field): each is found by its onset, cut, faded and levelled, and the cleanest (by how far it stands over
the background) are kept, spread across the recordings so no one recording dominates a pool.

UI sounds are designed here (additive synthesis, a little room), so they're clean and of a piece: a soft tick for
moving between options, a two-note pluck for choosing, the reverse for going back, swooshes for panels, a sparkle for a
pack's reveal.

Setup: the crowd's venv has everything (tools/crowd/.venv: soundfile, scipy, pyarrow, requests). Then:
    npm run sfx           (or: tools/crowd/.venv/bin/python tools/sfx/generate.py)
ffmpeg must be on the PATH.
"""
import hashlib, json, os, subprocess, sys, tempfile
import numpy as np
import soundfile as sf
from scipy import signal

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'public', 'sfx'); SOURCES = os.path.join(HERE, '.sources')
DATASET = 'https://huggingface.co/datasets/benjamin-paine/freesound-laion-640k/resolve/main/'
SR = 48000
sys.path.insert(0, HERE)

# ------------------------------------------------------------------------------------------------- the recordings
# Pools of one-shots: the recordings to look in, how long each hit is kept (s), how many to keep, the lowest
# signal-to-noise (dB) accepted, the spectral centroid range (Hz), and the shortest gap to the next hit (s).
POOLS = {
    'kick':         dict(src=[503079, 594142, 499397, 497972, 543167, 166110, 496733], length=0.42, n=14, snr=24, cen=(230, 2500), gap=0.25),
    'kick.hall':    dict(src=[418552, 594142, 543167, 497972], length=0.5, n=7, snr=22, cen=(220, 3000), gap=0.25),
    'touch':        dict(src=[503079, 446586, 261267, 446639, 154786, 476622], length=0.26, n=12, snr=18, cen=(180, 2500), gap=0.15, whole=[446586, 261267, 446639]),
    'bounce':       dict(src=[476622, 154786, 543179], length=0.32, n=12, snr=22, cen=(100, 3000), gap=0.2),
    'bounce.court': dict(src=[396309, 396308, 559068], length=0.38, n=8, snr=22, cen=(100, 4000), gap=0.2),
    'step.grass':   dict(src=[556042, 575317, 426315, 485487, 463852], pieces={556042: [19]}, length=0.2, n=20, snr=18, cen=(200, 6000), gap=0.12),
    'step.wet':     dict(src=[455057, 583756, 367810, 231850], length=0.26, n=18, snr=18, cen=(150, 6000), gap=0.12),
    'step.snow':    dict(src=[419111, 521530, 452790], length=0.3, n=14, snr=14, cen=(300, 8000), gap=0.12),
    'step.court':   dict(src=[178069, 42204], length=0.16, n=14, snr=20, cen=(200, 8000), gap=0.1),
    'squeak':       dict(src=[376823, 68247, 255245, 187343], length=0.34, n=10, snr=18, cen=(600, 8000), gap=0.2),
    # (556042 is a pack on grass with its takes apart in silence: 19 walking steps, a run, 10 jumps and landings,
    # 9 scrapes, 9 scuffs)
    'slide':        dict(src=[556042], pieces={556042: range(30, 39)}, length=0.9, n=9, snr=0, cen=(80, 9000), gap=0.5, refine=False),
    'body':         dict(src=[556042, 346692, 346693, 346694, 346695, 504626, 575413, 575417, 575418], pieces={556042: range(20, 30)}, length=0.6, n=12, snr=18, cen=(80, 3000), gap=0.35),
    'catch':        dict(src=[425254, 94647, 164499, 164526, 164527, 164528, 164529, 164530], length=0.3, n=12, snr=20, cen=(150, 5000), gap=0.2),
    'post':         dict(src=[420164], length=1.1, n=4, snr=20, cen=(100, 5000), gap=0.8, depth=48.0),
    'board':        dict(src=[543176, 128698, 543167, 594142], length=0.42, n=6, snr=16, cen=(120, 6000), gap=0.25, depth=30.0),
}
# The pools that are cut where the next hit starts (footsteps follow each other fast).
CUT_AT_NEXT = {'step.grass', 'step.wet', 'step.snow', 'step.court', 'kick', 'touch', 'bounce'}
RAIN = (536223, 1.0, 29.0)            # light rain, looped
WHISTLE = (184726, 218318)            # the coach's whistle (clean), the referee's (a gym's tail)

def source(i: int) -> np.ndarray:
    p = os.path.join(SOURCES, f'{i}.flac')
    if not os.path.exists(p):
        import pyarrow.parquet as pq
        from rangefile import RangeFile
        s = next(x for x in json.load(open(os.path.join(HERE, 'sources.json'))) if x['id'] == i)
        pf = pq.ParquetFile(RangeFile(DATASET + s['file'], block=4 << 20))
        a = pf.read_row_group(s['rg'], columns=['audio']).column('audio').to_pylist()[s['row']]
        os.makedirs(SOURCES, exist_ok=True); open(p, 'wb').write(a['bytes']); print(f'  fetched {i} ({s["title"]})', flush=True)
    x, sr = sf.read(p, always_2d=True); x = x.mean(1)
    if sr != SR: x = signal.resample_poly(x, SR, sr)
    b, a = signal.butter(2, 35 / (SR / 2), 'high'); return signal.lfilter(b, a, x).astype(np.float32)

def onsets(x, min_gap):
    h = int(0.005 * SR); n = len(x) // h; e = np.sqrt((x[:n * h].reshape(n, h) ** 2).mean(1)) + 1e-7; db = 20 * np.log10(e)
    floor = np.percentile(db, 20); out = []; last = -9
    for i in range(8, n - 2):
        if db[i] - db[max(0, i - 8):i - 1].max() > 9 and db[i] > floor + 15 and (i - last) * 0.005 > min_gap: out.append(i * h); last = i
    return out

def measure(x, at, length):
    seg = x[max(0, at - int(0.006 * SR)): at + int(length * SR)]; pre = x[max(0, at - int(0.25 * SR)): max(0, at - int(0.03 * SR))]
    pk = 20 * np.log10(np.abs(seg).max() + 1e-9); nf = 20 * np.log10(np.sqrt((pre ** 2).mean()) + 1e-9) if len(pre) > 200 else -90
    S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))); f = np.fft.rfftfreq(len(seg), 1 / SR)
    return pk - nf, float((S * f).sum() / (S.sum() + 1e-9))

def refine(seg, depth=38.0, min_len=0.06):
    """One clean hit: start just before its main peak, end before any second strong hit and once it has died away (or
    reached the background); None if the background is too close to the hit."""
    h = int(0.002 * SR); n = len(seg) // h
    if n < 10: return None
    e = 20 * np.log10(np.sqrt((seg[:n * h].reshape(n, h) ** 2).mean(1)) + 1e-9); p = int(e.argmax()); pk = e[p]
    a = p
    while a > 0 and p - a < 20 and e[a - 1] > pk - 20: a -= 1
    floor = np.percentile(e, 10)
    if floor > pk - 26: return None
    end = n
    for k in range(p + 25, n):                       # a second strong hit (50 ms on)
        if e[k] > pk - 9 and e[k] > e[k - 3] + 6: end = k - 3; break
    lim = max(pk - depth, floor + 5)
    for k in range(p + 5, end):                      # died away
        if (e[k:k + 8] < lim).all(): end = min(end, k + 10); break
    a = max(0, (a - 1) * h); b = min(len(seg), end * h)
    if (b - a) < min_len * SR: return None
    return seg[a:b]

def shape(seg, fade_frac=0.35):
    seg = seg.copy(); fi = min(len(seg), int(0.003 * SR)); fo = max(1, int(len(seg) * fade_frac))
    seg[:fi] *= np.linspace(0, 1, fi); seg[-fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
    seg = seg / (np.abs(seg).max() + 1e-9) * 0.7   # (peak -3 dB: the game sets each kind's level)
    return np.pad(seg, (0, max(0, int(0.15 * SR) - len(seg))))   # (a very short mp3 is too small for some decoders)

def pieces(x):
    """A recording's takes, where they're kept apart by digital silence: [(start, end)] in samples."""
    h = SR // 100; n = len(x) // h; act = (np.abs(x[:n * h]) > 1e-5).reshape(n, h).any(1); out = []; i = 0
    while i < n:
        if act[i]:
            j = i
            while j < n and act[j:j + 5].any(): j += 1
            out.append((i * h, j * h)); i = j
        else: i += 1
    return out

USED: set = set()   # (the recordings clips were taken from: they, and only they, are credited)

def pool(name, spec):
    """The cleanest hits from the pool's recordings, taken in turn from each so no one recording dominates."""
    cands = {}
    for i in spec['src']:
        x = source(i); L = int(spec['length'] * SR)
        if i in spec.get('pieces', {}):
            ps = pieces(x); keep = np.zeros(len(x), bool)
            for k in spec['pieces'][i]: keep[ps[k][0]: ps[k][1]] = True
            if spec.get('refine', True) is False:   # the takes themselves, whole
                cands[i] = [(0, x[ps[k][0]: min(ps[k][1], ps[k][0] + L)], i) for k in spec['pieces'][i]]; continue
            x = np.where(keep, x, 0).astype(np.float32)
        if i in spec.get('whole', []):
            on = [int(np.argmax(np.abs(x) > np.abs(x).max() * 0.2))]
        else: on = onsets(x, spec['gap'])
        evs = []
        for k, at in enumerate(on):
            snr, _ = measure(x, at, spec['length'])
            if snr < spec['snr']: continue
            end = at + L
            if name in CUT_AT_NEXT and k + 1 < len(on): end = min(end, on[k + 1] - int(0.01 * SR))
            if end - at < L * 0.45: continue
            seg = x[max(0, at - int(0.004 * SR)): end]
            if spec.get('refine', True): seg = refine(seg, spec.get('depth', 38.0))
            if seg is None: continue
            # (the hit's own colour, over its first 60 ms: a ball's "pomp" sits a few hundred Hz up; a bare low bump
            # is wind or the microphone being handled)
            a = seg[: int(0.06 * SR)]; A = np.abs(np.fft.rfft(a * np.hanning(len(a)))) ** 2; f = np.fft.rfftfreq(len(a), 1 / SR)
            cen = float((A * f).sum() / (A.sum() + 1e-12))
            if not spec['cen'][0] <= cen <= spec['cen'][1]: continue
            evs.append((snr, seg, i))
        cands[i] = sorted(evs, key=lambda e: -e[0])
    out = []; r = 0
    while len(out) < spec['n'] and any(len(v) > r for v in cands.values()):
        for i in spec['src']:
            if len(cands[i]) > r and len(out) < spec['n']: out.append(shape(cands[i][r][1])); USED.add(i)
        r += 1
    return out

def rain_loop():
    i, a, b = RAIN; x = source(i)[int(a * SR): int(b * SR)]; F = 2 * SR; P = len(x) - F
    w = np.linspace(0, np.pi / 2, F); y = x[:P].copy(); y[:F] = x[:F] * np.sin(w) + x[P:P + F] * np.cos(w)
    y *= 10 ** ((-24 - 20 * np.log10(np.sqrt((y ** 2).mean()) + 1e-9)) / 20); pad = SR // 2
    return np.concatenate([y[-pad:], y, y[:pad]]), P / SR

def whistles():
    """The referee: a short blast (a foul, offside), a long one (half time), and full time's three (two short, one long)."""
    clean = source(WHISTLE[0]); e = np.abs(clean); on = int(np.argmax(e > e.max() * 0.25))
    body = clean[on: on + int(0.62 * SR)]
    # the sustained middle, for stretching: a steady stretch of the tone, cross-faded into itself
    mid = body[int(0.12 * SR): int(0.42 * SR)]
    def blast(dur):
        attack = body[: int(0.12 * SR)]; need = int(dur * SR) - len(attack) - int(0.12 * SR)
        parts = [attack]; F = int(0.04 * SR); cur = mid.copy()
        while sum(len(p) for p in parts) < len(attack) + need:
            w = np.linspace(0, 1, F); seam = parts[-1][-F:] * (1 - w) + cur[:F] * w; parts[-1] = parts[-1][:-F]; parts += [seam, cur[F:]]
        y = np.concatenate(parts)[: int(dur * SR)]
        fo = int(0.06 * SR); y[-fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
        # (a little of the stadium: a short, faint tail)
        tail = np.random.default_rng(3).normal(0, 1, int(0.5 * SR)) * np.exp(-np.arange(int(0.5 * SR)) / (0.09 * SR))
        y = np.concatenate([y, np.zeros(int(0.5 * SR))]); y += signal.fftconvolve(y, tail)[: len(y)] * 0.004
        return y / (np.abs(y).max() + 1e-9) * 0.7
    short, long = blast(0.34), blast(1.05)
    gap = np.zeros(int(0.14 * SR)); full = np.concatenate([blast(0.26)[: int(0.4 * SR)], gap, blast(0.26)[: int(0.4 * SR)], gap, long])
    return {'whistle': [short, blast(0.42)], 'whistle.long': [long], 'whistle.end': [full / (np.abs(full).max() + 1e-9) * 0.7]}

# ------------------------------------------------------------------------------------------------- UI design
def room(x, amt=0.12, rt=0.35):
    n = int(rt * SR); t = np.arange(n) / SR; ir = np.random.default_rng(5).normal(0, 1, n) * np.exp(-6.9 * t / rt)
    b, a = signal.butter(2, 6000 / (SR / 2)); ir = signal.lfilter(b, a, ir); ir /= np.abs(ir).sum() / 30
    y = np.concatenate([x, np.zeros(n)]); return y + signal.fftconvolve(y, ir)[: len(y)] * amt

def pluck(f, dur=0.18, decay=0.07, partials=((1, 1.0), (2.0, 0.22), (3.98, 0.08)), attack=0.002):
    """A soft mallet note: a few partials, the higher ones dying faster."""
    dur = max(dur, decay * 6); t = np.arange(int(dur * SR)) / SR; y = np.zeros_like(t)
    for k, a in partials: y += a * np.sin(2 * np.pi * f * k * t) * np.exp(-t / (decay / k ** 0.6))
    y *= np.minimum(1, t / attack)
    fo = int(len(y) * 0.45); y[-fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2   # (rung out: no click at its end)
    return y

def swoosh(f0, f1, dur, q=1.2):
    n = int(dur * SR); x = np.random.default_rng(int(f0 + f1)).normal(0, 1, n); out = np.zeros(n); blk = 256; zi = None
    for s in range(0, n, blk):
        u = s / n; f = f0 * (f1 / f0) ** u; b, a = signal.butter(2, [max(40, f / (1 + q * 0.5)) / (SR / 2), min(SR / 2 - 100, f * (1 + q * 0.5)) / (SR / 2)], 'band')
        if zi is None: zi = signal.lfilter_zi(b, a) * 0
        out[s:s + blk], zi = signal.lfilter(b, a, x[s:s + blk], zi=zi)
    env = np.sin(np.pi * np.linspace(0, 1, n)) ** 1.6; return out * env

def norm(x, peak=0.5):
    x = x.copy(); fo = min(len(x) // 3, int(0.08 * SR)); x[-fo:] *= np.cos(np.linspace(0, np.pi / 2, fo)) ** 2   # (always ends in silence)
    return x / (np.abs(x).max() + 1e-9) * peak
def mix(*parts):
    """(signal, start seconds, gain) parts summed."""
    L = max(int(t * SR) + len(x) for x, t, _ in parts); y = np.zeros(L)
    for x, t, g in parts: i = int(t * SR); y[i:i + len(x)] += x * g
    return y

def ui_sounds():
    A5, C6, E6, G6, C7, E5, C5 = 880.0, 1046.5, 1318.5, 1568.0, 2093.0, 659.3, 523.3
    def seq(*notes): return mix(*[(pluck(f, d), t, g) for t, f, d, g in notes])
    tick = mix((pluck(2400, 0.05, 0.012, ((1, 1), (1.5, 0.15))), 0, 0.6), (pluck(1200, 0.05, 0.018, ((1, 1),)), 0, 0.4))
    s = {
        'ui.move': norm(room(tick, 0.06), 0.28),
        'ui.select': norm(room(seq((0, A5, 0.2, 0.8), (0.045, E6, 0.26, 1.0))), 0.42),
        'ui.back': norm(room(seq((0, E6, 0.18, 0.7), (0.045, A5, 0.24, 0.8))), 0.36),
        'ui.toggle': norm(room(seq((0, C6, 0.16, 1.0))), 0.36),
        'ui.error': norm(room(seq((0, 330, 0.16, 1.0), (0.09, 294, 0.22, 1.0))), 0.34),
        'ui.open': norm(room(mix((swoosh(500, 2600, 0.22), 0, 0.5), (pluck(C6, 0.25, 0.09), 0.12, 0.25))), 0.3),
        'ui.close': norm(room(swoosh(2600, 500, 0.2) * 0.5), 0.26),
        'ui.whoosh': norm(room(swoosh(400, 3200, 0.32), 0.1), 0.3),
        'ui.card': norm(room(mix((swoosh(1800, 5500, 0.05, 2.0), 0, 1.0), (pluck(190, 0.08, 0.02, ((1, 1),)), 0, 0.5)), 0.05), 0.34),
        'ui.reveal': norm(room(seq((0, C6, 0.5, 0.7), (0.06, E6, 0.5, 0.7), (0.12, G6, 0.5, 0.7), (0.18, C7, 0.7, 0.8)), 0.25), 0.4),
        'ui.coins': norm(room(seq((0, 2637, 0.2, 0.6), (0.07, 3136, 0.25, 0.7)), 0.15), 0.3),
        'ui.chime': norm(room(seq((0, E5 * 2, 0.6, 0.8), (0.28, C5 * 2, 0.8, 0.8)), 0.25), 0.34),
    }
    # the big reveal: a low thump under the sparkle
    t = np.arange(int(0.5 * SR)) / SR; thump = np.sin(2 * np.pi * (90 * t - 45 * t * t / 0.5 * 0.5)) * np.exp(-t / 0.12) * np.cos(np.linspace(0, np.pi / 2, len(t))) ** 2
    sp = s['ui.reveal']; L = max(len(thump), len(sp)); boom = np.zeros(L); boom[: len(thump)] += thump * 0.9; boom[: len(sp)] += sp
    s['ui.boom'] = norm(boom, 0.5)
    return {k: [v.astype(np.float32)] for k, v in s.items()}

# ------------------------------------------------------------------------------------------------- output
def mp3(x, kbps=96) -> bytes:
    with tempfile.TemporaryDirectory() as d:
        a = os.path.join(d, 'a.wav'); b = os.path.join(d, 'b.mp3'); sf.write(a, np.clip(x, -0.99, 0.99), SR)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-c:a', 'libmp3lame', '-b:a', f'{kbps}k', b], check=True); return open(b, 'rb').read()

class Sprite:
    def __init__(self, name): self.name, self.data = name, bytearray()
    def add(self, x, kbps=96): m = mp3(x, kbps); e = [len(self.data), len(m), round(len(x) / SR, 3)]; self.data += m; return e
    def write(self): open(os.path.join(OUT, self.name), 'wb').write(self.data); return hashlib.sha1(self.data).hexdigest()[:12]

def main():
    os.makedirs(OUT, exist_ok=True)
    man = {'version': 1, 'pitch': {}, 'ui': {}, 'loops': {}, 'hash': {}}
    sp = Sprite('pitch.mp3')
    for name, spec in POOLS.items():
        clips = pool(name, spec); man['pitch'][name] = [sp.add(c) for c in clips]; print(f'  {name}: {len(clips)}', flush=True)
    for name, clips in whistles().items(): man['pitch'][name] = [sp.add(c) for c in clips]
    man['hash']['pitch.mp3'] = sp.write()
    rain, period = rain_loop(); open(os.path.join(OUT, 'rain.mp3'), 'wb').write(mp3(rain, 64)); man['loops']['rain'] = {'file': 'rain.mp3', 'period': round(period, 4), 'pad': 0.5}
    us = Sprite('ui.mp3')
    for name, clips in ui_sounds().items(): man['ui'][name] = [us.add(c, 128) for c in clips]
    man['hash']['ui.mp3'] = us.write()
    json.dump(man, open(os.path.join(OUT, 'manifest.json'), 'w'), separators=(',', ':'))
    credits()
    size = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT) if not os.path.isdir(os.path.join(OUT, f)))
    print(f'done: {sum(len(v) for v in man["pitch"].values())} pitch clips, {len(man["ui"])} UI sounds, {size / 1e6:.2f} MB')

def credits():
    used = USED | {RAIN[0], WHISTLE[0]}
    src = [s for s in json.load(open(os.path.join(HERE, 'sources.json'))) if s['id'] in used]
    missing = used - {s['id'] for s in src}
    if missing: raise SystemExit(f'no credit for recordings {sorted(missing)}: add them to tools/sfx/sources.json')
    # (as JSON, shown in the game under Settings -> Credits: the platform the game is uploaded to takes no .md files)
    lic = {'CC0-1.0': ('CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'), 'CC-BY-4.0': ('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'), 'CC-BY-3.0': ('CC BY 3.0', 'https://creativecommons.org/licenses/by/3.0/')}
    out = {'title': 'Sound effects',
           'intro': 'The pitch sounds are cut from recordings on Freesound (https://freesound.org), by the people below. Those marked CC0 are in the public domain; the CC BY ones are used under their licence, with thanks. They have been cut into single hits, faded, levelled and re-encoded.',
           'items': [{'title': s['title'], 'by': s['user'], 'url': s['url'], 'license': lic[s['license']][0], 'licenseUrl': lic[s['license']][1]} for s in src],
           'outro': 'The interface sounds are made by the game\'s own tools (tools/sfx/generate.py).'}
    json.dump(out, open(os.path.join(OUT, 'credits.json'), 'w'), indent=1, ensure_ascii=False)

if __name__ == '__main__':
    main()
