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
VERSION = 2  # bump to force every clip to be rebuilt (processing changes)

sys.path.insert(0, HERE)
from emotion import PRESETS, preset, emote  # noqa: E402

# The two voices. L: the play-by-play caller, brighter and quicker. C: the co-commentator, deeper and measured.
# 'lively' blends in part of another stock voice's prosody (how it moves, not how it sounds: the second half of the
# style vector drives pitch, timing and energy, the first half the timbre), for a caller with more life in him.
VOICES = {'L': {'voice': 'bm_george', 'speed': 1.04, 'lively': ['am_santa', 0.25]},
          'C': {'voice': 'bm_lewis', 'speed': 0.98}}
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
    return Kokoro(os.path.join(MODELS, 'kokoro-v1.0.onnx'), os.path.join(MODELS, 'voices-v1.0.bin'))


_tts = None
def style(v: dict):
    """The voice's style: its own name, or its vectors with another voice's prosody half blended in."""
    if not v.get('lively'): return v['voice']
    other, w = v['lively']
    s = _voices[v['voice']].copy(); s[:, :, 128:] = (1 - w) * s[:, :, 128:] + w * _voices[other][:, :, 128:]
    return s


_voices = None
def clip(text: str, who: str, energy: int, emotion: str | None = None) -> bytes:
    """One clip as MP3 bytes (a complete file), from the cache when it's been made before."""
    global _tts, _voices
    v = VOICES[who]; speed, gain = ENERGY[energy]
    mood = preset(emotion or BY_ENERGY[energy], text, who)
    key = hashlib.sha1(json.dumps([VERSION, text, v, speed, gain, mood]).encode()).hexdigest()[:20]
    os.makedirs(CACHE, exist_ok=True); path = os.path.join(CACHE, key + '.mp3')
    if os.path.exists(path): return open(path, 'rb').read()
    if _tts is None: _tts = models(); _voices = np.load(os.path.join(MODELS, 'voices-v1.0.bin'))
    audio, sr = _tts.create(text, voice=style(v), speed=v['speed'] * speed, lang='en-gb')
    audio = np.asarray(audio, dtype=np.float32)
    # trim the silence either side (a clip starts the instant it's played), keeping a breath of room
    loud = np.where(np.abs(audio) > 0.01)[0]
    if len(loud): audio = audio[max(0, loud[0] - int(0.03 * sr)): loud[-1] + int(0.08 * sr)]
    audio = emote(audio, sr, mood)
    with tempfile.TemporaryDirectory() as d:
        a, b = os.path.join(d, 'a.wav'), os.path.join(d, 'b.wav')
        sf.write(a, audio, sr)
        # the broadcast booth: no rumble, a little presence (more when the voice is pushed), gently compressed
        chain = [f'aresample={SR}', 'highpass=f=85', f'equalizer=f=3000:t=q:w=1.2:g={2.5 + mood.get("bright", 0)}',
                 'acompressor=threshold=0.12:ratio=3:attack=4:release=90:makeup=1.4']
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-af', ','.join(chain), '-ac', '1', '-ar', str(SR), b], check=True)
        x, _ = sf.read(b, dtype='float32')
        # level: every clip to the same loudness (RMS of its voiced part), louder for the big moments, peaks kept in
        voiced = x[np.abs(x) > 0.02]
        rms = float(np.sqrt(np.mean(voiced ** 2))) if len(voiced) else 0.1
        x = x * (10 ** ((-19 + gain) / 20) / max(rms, 1e-4))
        peak = float(np.max(np.abs(x))) if len(x) else 1
        if peak > 0.97: x = x * (0.97 / peak)
        sf.write(a, x, SR)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-c:a', 'libmp3lame', '-b:a', '40k', '-ac', '1', '-ar', str(SR), path], check=True)
    return open(path, 'rb').read()


def duration(mp3: bytes) -> float:
    with tempfile.NamedTemporaryFile(suffix='.mp3') as f:
        f.write(mp3); f.flush()
        out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f.name], capture_output=True, text=True).stdout
    return round(float(out.strip()), 3)


class Sprite:
    """Clips end to end in one file: [byte offset, byte length, seconds] each."""
    def __init__(self, name):
        self.name, self.data = name, bytearray()
    def add(self, mp3: bytes):
        entry = [len(self.data), len(mp3), duration(mp3)]; self.data += mp3; return entry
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
        if len(parts) not in (4, 5) or parts[1] not in VOICES or not parts[2].isdigit() or int(parts[2]) not in ENERGY:
            sys.exit(f'lines.txt:{n}: expected "category | L or C | 0-3 | text" (and optionally "| delivery")')
        if len(parts) == 5 and parts[4] not in PRESETS: sys.exit(f'lines.txt:{n}: no delivery called "{parts[4]}" (there are {", ".join(PRESETS)})')
        rows.append((parts[0], parts[1], int(parts[2]), parts[3], parts[4] if len(parts) == 5 else emotion_for(parts[0], int(parts[2]))))
    return rows


def main():
    os.makedirs(CACHE, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    roster = json.loads(subprocess.run(['node', '--import', 'tsx', os.path.join(HERE, 'roster.ts')], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    rows = read_lines()
    # hash: each file's content, which the game adds to its URL (a cached manifest always finds the audio it was made with)
    manifest = {'version': VERSION, 'voices': {k: v['voice'] for k, v in VOICES.items()}, 'files': {}, 'hash': {}, 'lines': {}, 'teams': {}}
    sprites = {who: Sprite(f'lines-{who}.mp3') for who in VOICES}
    for i, (cat, who, energy, text, mood) in enumerate(rows):
        manifest['lines'].setdefault(cat, []).append([who, *sprites[who].add(clip(text, who, energy, mood))])
        if i % 25 == 0: print(f'lines {i}/{len(rows)}', flush=True)
    for who, s in sprites.items(): manifest['files'][who] = s.write(); manifest['hash'][s.name] = s.hash()
    for ti, team in enumerate(roster):
        s = Sprite(f'names/{team["id"]}.mp3'); t = {'file': None, 'home': None, 'away': None, 'players': {}}
        t['home'] = s.add(clip(f'{spoken(team["name"])}, against...', 'L', 1))
        t['away'] = s.add(clip(f'{spoken(team["name"])}.', 'L', 1))
        for p in team['players']:
            say = spoken(p['name'])
            # said in passing as he gets the ball, and called out (a shot, a goal)
            t['players'][p['id']] = [s.add(clip(f'{say}.', 'L', 1)), s.add(clip(f'{say}!', 'L', 3, 'excited'))]
        t['file'] = s.write(); manifest['hash'][s.name] = s.hash(); manifest['teams'][team['id']] = t
        print(f'names {ti + 1}/{len(roster)} {team["name"]}', flush=True)
    with open(os.path.join(OUT, 'manifest.json'), 'w') as f: json.dump(manifest, f, separators=(',', ':'))
    demos(rows, roster)
    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fs in os.walk(OUT) for fn in fs)
    print(f'done: {len(rows)} lines, {sum(len(t["players"]) for t in roster)} players, {total / 1e6:.1f} MB in public/commentary')


def demos(rows, roster):
    """Two short listening samples for the asset catalog: a passage of play, and a goal with the replay talk."""
    line = {}
    for cat, who, energy, text, mood in rows: line.setdefault(cat, []).append((who, energy, text, mood))
    team = {t['id']: t for t in roster}; home, away = team['lon-royals'], team['mad-blancos']
    def L(cat, i=0): w, e, t, m = line[cat][i]; return clip(t, w, e, m)
    def name(t, i, hot=False): return clip(f"{spoken(t['players'][i]['name'])}{'!' if hot else '.'}", 'L', 3 if hot else 1, 'excited' if hot else None)
    def render(path, seq):
        out = []
        for gap, mp3 in seq:
            with tempfile.NamedTemporaryFile(suffix='.mp3') as f:
                f.write(mp3); f.flush(); x, _ = sf.read(f.name, dtype='float32')
            out += [np.zeros(int(gap * SR), np.float32), x]
        with tempfile.TemporaryDirectory() as d:
            w = os.path.join(d, 'demo.wav'); sf.write(w, np.concatenate(out), SR)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', w, '-c:a', 'libmp3lame', '-b:a', '64k', path], check=True)
    os.makedirs(os.path.join(OUT, 'samples'), exist_ok=True)
    render(os.path.join(OUT, 'samples', 'play.mp3'), [
        (0, L('intro.open')), (0.06, clip(f"{spoken(home['name'])}, against...", 'L', 1)), (0.06, clip(f"{spoken(away['name'])}.", 'L', 1)),
        (0.25, L('intro.after')), (0.45, L('intro.colour', 2)), (0.8, L('kickoff.first')), (1.2, name(home, 4)), (0.9, name(home, 9)),
        (0.3, L('pass.through')), (0.6, name(home, 11, True)), (0.06, L('shot.tail', 2)), (0.4, L('save.parry', 1)), (0.45, L('save.colour', 4)),
        (0.6, L('corner', 2)), (0.45, L('corner.colour', 1))])
    render(os.path.join(OUT, 'samples', 'goal.mp3'), [
        (0, name(home, 2)), (0.7, L('cross', 1)), (0.3, name(home, 16, True)), (0.06, L('header.tail', 2)), (0.2, L('goal.call', 1)),
        (0.06, name(home, 16, True)), (0.15, L('goal.opener', 1)), (0.3, L('score.1-0.h')), (0.45, L('goal.colour', 1)),
        (1.2, L('replay', 2)), (0.45, L('replay.colour', 0))])


if __name__ == '__main__':
    main()
