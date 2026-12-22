#!/usr/bin/env python3
"""Listen to the game's effects offline: public/sfx/samples/.

For each surface, a stretch of a headless match is played (tools/sfx/log.ts) and every sound the game would make is
mixed as the game mixes it (its level, pan, pitch, muffling), over the ground's murmur at its in-game level (and the
rain, on a wet day). Plus a tour of the menu sounds. Run after generate.py:
    tools/crowd/.venv/bin/python tools/sfx/demo.py
"""
import json, os, subprocess, sys
import numpy as np
from scipy import signal

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
SFX = os.path.join(ROOT, 'public', 'sfx'); OUT = os.path.join(SFX, 'samples'); SR = 48000

def decode(path, span=None):
    data = open(path, 'rb').read(); data = data[span[0]: span[0] + span[1]] if span else data
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', str(SR), 'pipe:1'], input=data, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)

def encode(x, path):
    x = np.clip(x, -0.99, 0.99).astype(np.float32)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '128k', path], input=x.tobytes(), check=True)

man = json.load(open(os.path.join(SFX, 'manifest.json')))
clips = {n: [decode(os.path.join(SFX, 'pitch.mp3'), s) for s in spans] for n, spans in man['pitch'].items()}
clips.update({n: [decode(os.path.join(SFX, 'ui.mp3'), s) for s in spans] for n, spans in man['ui'].items()})
rng = np.random.default_rng(3)

def place(mix, x, t, gain=1.0, pan=0.0, rate=1.0, lowpass=None):
    if rate != 1.0: x = np.interp(np.arange(0, len(x) - 1, rate), np.arange(len(x)), x)
    if lowpass: b, a = signal.butter(2, lowpass / (SR / 2)); x = signal.lfilter(b, a, x)
    i = int(t * SR); x = x[: max(0, mix.shape[1] - i)] * gain
    a = (pan + 1) * np.pi / 4; mix[0, i:i + len(x)] += x * np.cos(a); mix[1, i:i + len(x)] += x * np.sin(a)

def bed(name, secs, level):
    path = os.path.join(ROOT, 'public', 'crowd', f'bed-{name}.mp3') if name != 'rain' else os.path.join(SFX, 'rain.mp3')
    if not os.path.exists(path): return None
    x = decode(path); n = int(secs * SR); off = int(SR * 1.3)
    x = np.tile(x, n // len(x) + 2)
    return np.stack([x[off:off + n], x[off + len(x) // 7: off + len(x) // 7 + n]]) * level

def match(surface, secs, seed, skip=3.0):
    log = subprocess.run(['npx', 'tsx', os.path.join(HERE, 'log.ts'), surface, str(secs + skip), str(seed)], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    mix = np.zeros((2, int(secs * SR) + SR))
    for line in log.splitlines():
        e = json.loads(line); t = e['t'] - skip + e.get('delay', 0)
        if t < 0 or e['name'] not in clips: continue
        v = clips[e['name']]; x = v[rng.integers(len(v))]
        place(mix, x, t, e.get('gain', 1), e.get('pan', 0), e.get('rate', 1), e.get('lowpass'))
    calm = bed('calm', mix.shape[1] / SR, 0.8)
    if calm is not None: mix += calm
    if surface == 'wet':
        r = bed('rain', mix.shape[1] / SR, 0.3)
        if r is not None: mix += r
    return mix * 0.6   # (the master)

def ui_tour():
    seq = [('ui.move', 0.0), ('ui.move', 0.25), ('ui.move', 0.5), ('ui.select', 0.9), ('ui.whoosh', 1.4), ('ui.move', 2.2), ('ui.toggle', 2.6), ('ui.toggle', 3.0),
           ('ui.open', 3.6), ('ui.move', 4.2), ('ui.card', 4.6), ('ui.close', 5.2), ('ui.back', 5.8), ('ui.error', 6.5), ('ui.coins', 7.3),
           ('ui.whoosh', 8.1), ('ui.reveal', 8.6), ('ui.card', 9.4), ('ui.card', 9.75), ('ui.chime', 10.3), ('ui.chime', 11.0), ('ui.boom', 11.8)]
    mix = np.zeros((2, int(14 * SR)))
    for n, t in seq: place(mix, clips[n][0], t, 0.9)
    return mix * 0.6

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    jobs = {'grass': ('dry', 18, 7), 'rain': ('wet', 18, 11), 'snow': ('snow', 18, 5), 'futsal': ('court', 16, 9)}
    want = sys.argv[1:] or [*jobs, 'menus']
    for name in want:
        mix = ui_tour() if name == 'menus' else match(*jobs[name])
        encode(mix.T.reshape(-1), os.path.join(OUT, f'{name}.mp3'))
        a = mix[:, : len(mix[0])]; rms = 20 * np.log10(np.sqrt((a ** 2).mean()) + 1e-9); pk = 20 * np.log10(np.abs(a).max() + 1e-9)
        print(f'{name}: rms {rms:.1f} dB, peak {pk:.1f} dB')
