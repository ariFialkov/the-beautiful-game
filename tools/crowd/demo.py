"""A demo of the crowd from the files the game ships (public/crowd), mixed the way the game plays them: the ground's
murmur, a chant with a name sung into it, the roar building as an attack nears goal, an "ooh", boos and whistles for
a foul, then a goal and the chant that follows. Writes a WAV (stereo, 48 kHz) to the path given."""
import json, os, subprocess, sys, io
import numpy as np, soundfile as sf

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')); C = os.path.join(ROOT, 'public', 'crowd'); SR = 48000
man = json.load(open(os.path.join(C, 'manifest.json')))

def decode(data: bytes) -> np.ndarray:
    out = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-f', 'f32le', '-ac', '2', '-ar', str(SR), 'pipe:1'], input=data, capture_output=True, check=True).stdout
    return np.frombuffer(out, np.float32).reshape(-1, 2).T.copy()
def span(file, s): return decode(open(os.path.join(C, file), 'rb').read()[s[0]: s[0] + s[1]])
def bed(name, secs, offset=0.0):
    b = man['beds'][name]; x = decode(open(os.path.join(C, b['file']), 'rb').read())[0]; P = int(b['period'] * SR); pad = int(b['pad'] * SR)
    loop = x[pad: pad + P]; n = int(secs * SR); i0 = int(offset * SR) % P; j0 = (i0 + P // 2) % P
    idx = lambda j: loop[(np.arange(n) + j) % P]
    return np.stack([idx(i0), idx(j0)])

def main(out_path, home='lon-royals', away='mad-blancos', length=48.0):
    n = int(length * SR); mix = np.zeros((2, n), np.float32)
    def env(points):  # [(t, level)] -> gain curve
        t = np.arange(n) / SR; ts, vs = zip(*points); return np.interp(t, ts, vs).astype(np.float32)
    def add(x, t, g=1.0):
        i = int(t * SR); j = min(n, i + x.shape[1]); mix[:, i:j] += x[:, : j - i] * g
    mix += bed('calm', length) * env([(0, 0.8), (13, 0.8), (17, 0.9), (31, 0.9), (33, 1.0), (40, 0.95), (48, 0.85)])
    mix += bed('roar', length) * env([(0, 0), (12, 0), (16, 0.7), (18, 0.85), (18.6, 0.3), (21, 0), (27, 0), (30.5, 0.9), (31, 1.0), (38, 0.6), (44, 0.15), (48, 0)])
    mix += bed('boo', length) * env([(0, 0), (22, 0), (22.6, 0.5), (26, 0.4), (28, 0)])
    pick = lambda kind, k=0: span('reactions.mp3', man['shots'][kind][k % len(man['shots'][kind])])
    # a chant at the away side's keeper (or whoever the crowd knows), the name laid in on the beat
    def chant(cid, t, player=None, g=0.6 * 0.9):
        c = man['chants'][cid]; add(span('chants.mp3', c['span']), t, g)
        tm = man['teams'][away]; own = man['teams'][home]
        for s in c['slots']:
            if s['slot'] == 'T2': x = span((own if s.get('own') else tm)['file'], (own if s.get('own') else tm)['team'])
            else: x = span(tm['file'], tm['players'][player][s['slot']])
            add(x, t + s['at'] - 0.25, g)
    p = list(man['teams'][away]['players'])
    chant('offside', 1.0, p[1])
    add(pick('ooh', 0), 18.4, 0.95)
    add(pick('boo', 0), 22.5, 0.9); add(pick('whistles'), 23.0, 0.5)
    add(pick('goal', 1), 30.8, 1.0); add(pick('cheer'), 33.0, 0.5)
    chant('notsinging', 39.0)
    mix = np.tanh(mix * 0.9) * 0.95
    sf.write(out_path, mix.T, SR)
    print('wrote', out_path)

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'crowd-demo.wav')
