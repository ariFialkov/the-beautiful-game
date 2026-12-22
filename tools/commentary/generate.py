#!/usr/bin/env python3
"""Generate the match commentary audio: every line in lines.txt in the two commentators' voices, and every player's
and team's name, as MP3 "sprites" (many short MP3 files end to end) plus a manifest of where each clip sits.

The voices are Kokoro (https://github.com/hexgrad/kokoro, Apache-2.0), an open-weight text-to-speech model, run
locally through kokoro-onnx. Two of its stock British English voices are used: no real person's voice is cloned.

Each clip is then given a delivery (emotion.py): its pitch contour and timing reshaped for the moment, so a goal is
screamed, a near miss groaned and a through ball builds. The delivery comes from the line's category (EMOTION below),
or from an optional fifth field on the line in lines.txt.

Setup (once):
    python3 -m venv tools/commentary/.venv
    tools/commentary/.venv/bin/pip install kokoro-onnx soundfile praat-parselmouth
Then:
    npm run commentary          (or: tools/commentary/.venv/bin/python tools/commentary/generate.py)

The model files are downloaded on first run into tools/commentary/.models (or $KOKORO_DIR). Clips are cached in
tools/commentary/.cache by a hash of their text, voice and settings, so editing a line only regenerates that line.
ffmpeg must be on the PATH.
"""
import hashlib, json, os, re, subprocess, sys, tempfile, unicodedata, urllib.request
import numpy as np
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'public', 'commentary')
CACHE = os.path.join(HERE, '.cache')
MODELS = os.environ.get('KOKORO_DIR', os.path.join(HERE, '.models'))
RELEASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'
SR = 24000
VERSION = 4  # bump to force every clip to be rebuilt (processing changes)

sys.path.insert(0, HERE)
from emotion import PRESETS, preset, emote  # noqa: E402

# The two voices. L: the play-by-play caller, brighter and quicker. C: the co-commentator, deeper and measured.
# A voice's style vector is two halves: the first drives the timbre (how it sounds), the second the prosody (pitch,
# timing, energy: how it moves). 'lively' blends in part of another stock voice's prosody, for a caller with more life
# in him; 'timbre' part of another's timbre. bm_lewis on its own is the roughest of Kokoro's male English voices
# (measured over the same lines: harmonics-to-noise 7.1 dB, shimmer 13.8%, where clean human narration measured
# 12.6-20.7 dB and 5.7-9%), and it rasps; 40% of am_echo's timbre clears it (at the same pitch: +0.8 dB HNR, DNSMOS
# signal 3.57 -> 3.65, overall 4.00 -> 4.17) and he stays deep (about 93 Hz). The lead's prosody donor was am_santa,
# itself a rough voice; am_puck keeps the life in him with less grit (jitter 2.0% -> 1.8%).
VOICES = {'L': {'voice': 'bm_george', 'speed': 1.04, 'lively': ['am_puck', 0.25]},
          'C': {'voice': 'bm_lewis', 'speed': 0.98, 'timbre': ['am_echo', 0.4]}}
# The MP3 encoding: VBR quality 2 (about 76 kb/s). The 40 kb/s it used to be distorted the speech band itself (log
# spectral distance below 4.7 kHz 6.1 dB, against 2.8 dB now): the "gargly", metallic edge of a low-bitrate MP3.
MP3 = ['-c:a', 'libmp3lame', '-q:a', '2']
# Energy (0 calm .. 3 screaming): talking speed and level (dB). The pitch comes from the delivery.
ENERGY = {0: (0.97, -1.5), 1: (1.0, 0.0), 2: (1.07, 1.5), 3: (1.13, 3.0)}
# The delivery for a category (the longest matching prefix wins); anything else goes by its energy.
EMOTION = {
    'goal.call': 'goal', 'goal.own.colour': 'gloom', 'goal.own': 'anguish', 'goal.colour': None, 'goal': 'excited',
    'shot': 'excited', 'header': 'excited', 'save.parry': 'excited', 'card.red': 'excited', 'card.second': 'excited',
    'penalty.saved': 'excited', 'shootout.saved': 'excited', 'shootout.end': 'excited',
    'post.colour': 'rue', 'miss.colour': 'rue', 'post': 'anguish', 'bar': 'anguish', 'miss': 'anguish',
    'penalty.missed': 'anguish', 'shootout.missed': 'anguish',
    'pass.through': 'build', 'cross': 'build', 'break': 'build', 'break.colour': None, 'freekick': 'build', 'freekick.colour': None,
    'penalty.step': 'tense', 'shootout': 'tense', 'late': 'tense', 'added': 'tense', 'x.late': 'tense',
}
BY_ENERGY = {0: 'calm', 1: 'warm', 2: 'lively', 3: 'excited'}


def emotion_for(cat: str, energy: int) -> str:
    best = None
    for k in EMOTION:
        if (cat == k or cat.startswith(k + '.')) and (best is None or len(k) > len(best)): best = k
    return (best and EMOTION[best]) or BY_ENERGY[energy]

# How names are said: an English commentator's reading of them (the model reads plain English spelling best).
SAY = {
    'Inoue': 'Inoway', 'Gelbschwarz': 'Gelb-shvarts', 'München': 'Munich', 'Phocéens': 'Fo-say-ah',
    'Dragões': 'Dragoinsh', 'Águias': 'Agee-as', 'Águilas': 'Agee-las', 'Xeneizes': 'Shen-ay-says',
    'Kanaryalar': 'Kanar-ya-lar', 'Aslanlar': 'Aslan-lar', 'Lumière': 'Loom-yair', 'Blauw-Zwart': 'Blao-Zvart',
    'Havenstad': 'Harven-stat', 'Ciudad de México': 'Mexico City',
}
CHARS = {'ć': 'ch', 'č': 'ch', 'Ć': 'Ch', 'Č': 'Ch', 'š': 'sh', 'Š': 'Sh', 'ž': 'zh', 'Ž': 'Zh', 'ı': 'i', 'İ': 'I',
         'ş': 'sh', 'Ş': 'Sh', 'ğ': '', 'đ': 'j', 'Đ': 'J', 'ø': 'o', 'Ø': 'O', 'ł': 'w', 'Ł': 'W', 'ñ': 'ny', 'ß': 'ss'}


def spoken(name: str) -> str:
    for k, v in SAY.items(): name = name.replace(k, v)
    name = ''.join(CHARS.get(ch, ch) for ch in name)
    # (any other accent: the plain letter, which is how it'd be read out in English)
    return ''.join(ch for ch in unicodedata.normalize('NFKD', name) if not unicodedata.combining(ch))


def models():
    os.makedirs(MODELS, exist_ok=True)
    for f in ('kokoro-v1.0.onnx', 'voices-v1.0.bin'):
        p = os.path.join(MODELS, f)
        if not os.path.exists(p):
            print('downloading', f, '...', flush=True)
            urllib.request.urlretrieve(RELEASE + f, p + '.part'); os.replace(p + '.part', p)
    from kokoro_onnx import Kokoro
    import onnxruntime as ort
    # (one thread each: the clips are made on every core at once, see prerender)
    so = ort.SessionOptions(); so.intra_op_num_threads = int(os.environ.get('TTS_THREADS', '1')); so.inter_op_num_threads = 1
    sess = ort.InferenceSession(os.path.join(MODELS, 'kokoro-v1.0.onnx'), so, providers=['CPUExecutionProvider'])
    return Kokoro.from_session(sess, os.path.join(MODELS, 'voices-v1.0.bin'))


_tts = None
def style(v: dict):
    """The voice's style: its own name, or its vectors with other voices blended in: 'lively' blends another voice's
    prosody half (how it moves), 'timbre' another's timbre half (how it sounds)."""
    if not v.get('lively') and not v.get('timbre'): return v['voice']
    s = _voices[v['voice']].copy()
    if v.get('lively'): other, w = v['lively']; s[:, :, 128:] = (1 - w) * s[:, :, 128:] + w * _voices[other][:, :, 128:]
    if v.get('timbre'): other, w = v['timbre']; s[:, :, :128] = (1 - w) * s[:, :, :128] + w * _voices[other][:, :, :128]
    return s


_voices = None
def clip(text: str, who: str, energy: int, emotion: str | None = None) -> bytes:
    return make(text, who, energy, emotion)[0]


def make(text: str, who: str, energy: int, emotion: str | None = None) -> tuple[bytes, float]:
    """One clip as MP3 bytes (a complete file) and its length in seconds, from the cache when it's been made before.
    (The length is the audio's own, not the MP3's: an MP3 is padded at both ends, which the browser trims off.)"""
    global _tts, _voices
    v = VOICES[who]; speed, gain = ENERGY[energy]
    mood = preset(emotion or BY_ENERGY[energy], text, who)
    key = hashlib.sha1(json.dumps([VERSION, text, v, speed, gain, mood, MP3]).encode()).hexdigest()[:20]
    os.makedirs(CACHE, exist_ok=True); path = os.path.join(CACHE, key + '.mp3')
    if os.path.exists(path) and os.path.exists(path + '.len'): return open(path, 'rb').read(), float(open(path + '.len').read())
    if _tts is None: _tts = models(); _voices = np.load(os.path.join(MODELS, 'voices-v1.0.bin'))
    audio, sr = _tts.create(text, voice=style(v), speed=v['speed'] * speed, lang='en-gb')
    audio = np.asarray(audio, dtype=np.float32)
    # trim the silence either side (a clip starts the instant it's played), keeping only a breath at the end; a name
    # leading into what he does ("Zimmermann... shoots!") keeps almost none, so the two run on
    loud = np.where(np.abs(audio) > 0.01)[0]
    if len(loud): audio = audio[max(0, loud[0] - int(0.015 * sr)): loud[-1] + int((0.02 if emotion == 'lead-in' else 0.05) * sr)]
    audio = emote(audio, sr, mood)
    with tempfile.TemporaryDirectory() as d:
        a, b = os.path.join(d, 'a.wav'), os.path.join(d, 'b.wav')
        sf.write(a, audio, sr)
        # the broadcast booth: no rumble, a little presence (more when the voice is pushed), gently compressed (a
        # slow, light compressor: the quick, hard one it had brought up the noise between the harmonics, -1 dB HNR)
        chain = [f'aresample={SR}', 'highpass=f=85', f'equalizer=f=3000:t=q:w=1.2:g={1.5 + mood.get("bright", 0)}',
                 'acompressor=threshold=0.2:ratio=2:attack=15:release=200:makeup=1.2']
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-af', ','.join(chain), '-ac', '1', '-ar', str(SR), b], check=True)
        x, _ = sf.read(b, dtype='float32')
        # level: every clip to the same loudness (RMS of its voiced part), louder for the big moments, peaks kept in
        voiced = x[np.abs(x) > 0.02]
        rms = float(np.sqrt(np.mean(voiced ** 2))) if len(voiced) else 0.1
        x = x * (10 ** ((-19 + gain) / 20) / max(rms, 1e-4))
        peak = float(np.max(np.abs(x))) if len(x) else 1
        if peak > 0.97: x = x * (0.97 / peak)
        # soft edges: no click as a clip starts, and it dies away rather than stopping dead
        fi, fo = min(len(x), int(0.006 * SR)), min(len(x), int(0.03 * SR))
        x[:fi] *= np.linspace(0, 1, fi); x[len(x) - fo:] *= np.linspace(1, 0, fo) ** 2
        sf.write(a, x, SR)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, *MP3, '-ac', '1', '-ar', str(SR), path], check=True)
        open(path + '.len', 'w').write(f'{len(x) / SR:.3f}')
    return open(path, 'rb').read(), round(len(x) / SR, 3)


class Sprite:
    """Clips end to end in one file: [byte offset, byte length, seconds] each."""
    def __init__(self, name):
        self.name, self.data = name, bytearray()
    def add(self, made: tuple[bytes, float]):
        mp3, dur = made; entry = [len(self.data), len(mp3), dur]; self.data += mp3; return entry
    def write(self):
        p = os.path.join(OUT, self.name); os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'wb').write(self.data); return self.name

    def hash(self):
        return hashlib.sha1(self.data).hexdigest()[:12]


def read_lines():
    rows = []
    for n, raw in enumerate(open(os.path.join(HERE, 'lines.txt'), encoding='utf-8'), 1):
        s = raw.strip()
        if not s or s.startswith('#'): continue
        parts = [p.strip() for p in s.split('|')]
        # a cue in front of the text: how the line comes in after the one before it (see the exchanges in lines.txt)
        cue = None; mc = re.match(r'^\[(cut\s+)?([+-]?\d*\.?\d+)\]\s*', parts[3]) if len(parts) >= 4 else None
        if mc:
            cue = {'cut': float(mc.group(2))} if mc.group(1) else {'gap': float(mc.group(2))}; parts[3] = parts[3][mc.end():]
            if 'cut' in cue and not 0 < cue['cut'] < 1: sys.exit(f'lines.txt:{n}: a cut comes between 0 and 1 of the way through the line before')
        if len(parts) not in (4, 5) or parts[1] not in VOICES or not parts[2].isdigit() or int(parts[2]) not in ENERGY:
            sys.exit(f'lines.txt:{n}: expected "category | L or C | 0-3 | text" (and optionally "| delivery")')
        if len(parts) == 5 and parts[4] not in PRESETS: sys.exit(f'lines.txt:{n}: no delivery called "{parts[4]}" (there are {", ".join(PRESETS)})')
        rows.append((parts[0], parts[1], int(parts[2]), parts[3], parts[4] if len(parts) == 5 else emotion_for(parts[0], int(parts[2])), cue))
    return rows


def _job(a):
    make(*a); return 1


def prerender(jobs):
    """Make every clip not in the cache yet, on all cores (each worker loads its own model)."""
    from concurrent.futures import ProcessPoolExecutor
    todo = [j for j in dict.fromkeys(jobs) if not cached(*j)]
    if not todo: return
    print(f'{len(todo)} clips to make, on {os.cpu_count()} cores', flush=True)
    with ProcessPoolExecutor(max(1, os.cpu_count() or 1)) as ex:
        for i, _ in enumerate(ex.map(_job, todo, chunksize=4)):
            if i % 100 == 0: print(f'  {i}/{len(todo)}', flush=True)


def cached(text, who, energy, emotion=None):
    v = VOICES[who]; speed, gain = ENERGY[energy]; mood = preset(emotion or BY_ENERGY[energy], text, who)
    key = hashlib.sha1(json.dumps([VERSION, text, v, speed, gain, mood, MP3]).encode()).hexdigest()[:20]
    p = os.path.join(CACHE, key + '.mp3'); return os.path.exists(p) and os.path.exists(p + '.len')


def main():
    os.makedirs(CACHE, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    roster = json.loads(subprocess.run(['node', '--import', 'tsx', os.path.join(HERE, 'roster.ts')], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    rows = read_lines()
    jobs = [(text, who, energy, mood) for cat, who, energy, text, mood, cue in rows]
    for team in roster:
        jobs += [(f'{spoken(team["name"])}, against...', 'L', 1, 'carry'), (f'{spoken(team["name"])}.', 'L', 1, None)]
        for p in team['players']:
            say = spoken(p['name']); jobs += [(f'{say}.', 'L', 1, 'carry'), (f'{say}!', 'L', 3, 'excited'), (f'{say}!', 'L', 3, 'lead-in')]
    prerender(jobs)
    # hash: each file's content, which the game adds to its URL (a cached manifest always finds the audio it was made with)
    manifest = {'version': VERSION, 'voices': {k: v['voice'] for k, v in VOICES.items()}, 'files': {}, 'hash': {}, 'lines': {}, 'teams': {}}
    sprites = {who: Sprite(f'lines-{who}.mp3') for who in VOICES}
    for i, (cat, who, energy, text, mood, cue) in enumerate(rows):
        manifest['lines'].setdefault(cat, []).append([who, *sprites[who].add(make(text, who, energy, mood)), *([cue] if cue else [])])
        if i % 25 == 0: print(f'lines {i}/{len(rows)}', flush=True)
    for who, s in sprites.items(): manifest['files'][who] = s.write(); manifest['hash'][s.name] = s.hash()
    for ti, team in enumerate(roster):
        s = Sprite(f'names/{team["id"]}.mp3'); t = {'file': None, 'home': None, 'away': None, 'players': {}}
        t['home'] = s.add(make(f'{spoken(team["name"])}, against...', 'L', 1, 'carry'))
        t['away'] = s.add(make(f'{spoken(team["name"])}.', 'L', 1))
        for p in team['players']:
            say = spoken(p['name'])
            # said in passing as he gets the ball (the voice carrying on, not a full stop), called out (the scorer),
            # and leading straight into what he does ("Zimmermann... shoots!")
            t['players'][p['id']] = [s.add(make(f'{say}.', 'L', 1, 'carry')), s.add(make(f'{say}!', 'L', 3, 'excited')), s.add(make(f'{say}!', 'L', 3, 'lead-in'))]
        t['file'] = s.write(); manifest['hash'][s.name] = s.hash(); manifest['teams'][team['id']] = t
        print(f'names {ti + 1}/{len(roster)} {team["name"]}', flush=True)
    with open(os.path.join(OUT, 'manifest.json'), 'w') as f: json.dump(manifest, f, separators=(',', ':'))
    demos(rows, roster)
    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fs in os.walk(OUT) for fn in fs)
    print(f'done: {len(rows)} lines, {sum(len(t["players"]) for t in roster)} players, {total / 1e6:.1f} MB in public/commentary')


def demos(rows, roster):
    """Four short listening samples for the asset catalog: a passage of play, a goal with the replay talk, the two
    of them talking in a lull, and them introducing themselves. Timed the way the game times them (see timeline in src/commentary/director.ts)."""
    line = {}
    for cat, who, energy, text, mood, cue in rows: line.setdefault(cat, []).append((who, energy, text, mood, cue))
    team = {t['id']: t for t in roster}; home, away = team['lon-royals'], team['mad-blancos']
    def L(cat, i=0, gap=None):
        w, e, t, m, cue = line[cat][i]; return (gap, make(t, w, e, m), cue)
    def name(t, i, form='carry', gap=None):
        say = spoken(t['players'][i]['name'])
        return (gap, make(f'{say}.', 'L', 1, 'carry') if form == 'carry' else make(f'{say}!', 'L', 3, form), None)
    def x(cat): return [L(cat, i) for i in range(len(line[cat]))]
    def render(path, seq):
        clips, at, prev = [], 0.0, None
        for gap, (mp3, dur), cue in seq:
            with tempfile.NamedTemporaryFile(suffix='.mp3') as f:
                f.write(mp3); f.flush(); a, _ = sf.read(f.name, dtype='float32')
            if prev is not None:
                if cue and 'cut' in cue:
                    # cutting in: the voice before gives way, fading under the new one
                    start = prev[0] + cue['cut'] * prev[2]; a0 = prev[1]; k = int(start * SR) - prev[3]
                    if 0 < k < len(a0): fade = np.ones(len(a0)); n = min(len(a0) - k, int(0.15 * SR)); fade[k:k + n] = np.linspace(1, 0, n); fade[k + n:] = 0; a0 *= fade.astype(np.float32)
                    at = start
                else: at = prev[0] + prev[2] + (cue['gap'] if cue and 'gap' in cue else gap if gap is not None else 0.2)
            prev = (at, a, dur, int(at * SR)); clips.append(prev)
        out = np.zeros(max(c[3] + len(c[1]) for c in clips) + SR // 4, np.float32)
        for _, a, _, o in clips: out[o:o + len(a)] += a
        with tempfile.TemporaryDirectory() as d:
            w = os.path.join(d, 'demo.wav'); sf.write(w, np.clip(out, -1, 1), SR)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', w, '-c:a', 'libmp3lame', '-b:a', '64k', path], check=True)
    os.makedirs(os.path.join(OUT, 'samples'), exist_ok=True)
    render(os.path.join(OUT, 'samples', 'play.mp3'), [
        L('intro.open', 0, 0), (0.04, make(f"{spoken(home['name'])}, against...", 'L', 1, 'carry'), None), (0.04, make(f"{spoken(away['name'])}.", 'L', 1), None),
        L('intro.after', 0, 0.25), L('intro.colour', 2, 0.15), L('kickoff.first', 0, 0.8), name(home, 4, gap=1.2), name(home, 9, gap=0.8),
        L('pass.through', 0, 0.2), name(home, 11, 'lead-in', 0.5), L('shot.tail', 2, 0.02), L('save.parry', 1, 0.3), L('save.colour', 4, -0.15),
        L('corner', 2, 0.6), L('corner.colour', 1, 0.15)])
    render(os.path.join(OUT, 'samples', 'goal.mp3'), [
        name(home, 2, gap=0), L('cross', 1, 0.6), name(home, 16, 'lead-in', 0.25), L('header.tail', 2, 0.02), L('goal.call', 1, 0.15),
        name(home, 16, 'excited', 0.04), L('goal.opener', 1, 0.1), L('score.1-0.h', 0, 0.3), L('goal.colour', 1, -0.1),
        L('replay', 2, 1.2), L('replay.colour', 0, 0.15)])
    # the two of them introducing themselves, then the teams, and the co-commentator's view
    render(os.path.join(OUT, 'samples', 'intro.mp3'), [*x('x.intro.1'), L('intro.match', 0), (0.04, make(f"{spoken(home['name'])}, against...", 'L', 1, 'carry'), None),
        (0.04, make(f"{spoken(away['name'])}.", 'L', 1), None), L('intro.colour', 1, 0.25), (1.2, *L('x.intro.3')[1:]), *x('x.intro.3')[1:]])
    render(os.path.join(OUT, 'samples', 'booth.mp3'), [*x('x.general.8'), (0.9, *L('x.general.14')[1:]), *x('x.general.14')[1:], (0.9, *L('x.early.2')[1:]), *x('x.early.2')[1:]])


if __name__ == '__main__':
    main()
