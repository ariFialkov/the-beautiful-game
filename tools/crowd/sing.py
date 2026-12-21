"""A crowd singing a chant, from a text-to-speech voice: every syllable is spoken by Kokoro (stock voices, no real
person's voice), then sung: Praat's PSOLA holds it on its note and stretches its vowel to the note's length. Dozens of
"performers" (different voices and blends of voices, each a little sharp or flat, early or late, louder or softer)
sing it together, and the lot is put in a stadium: far off across the pitch (high frequencies lost, a long reverb).

A chant is written as syllables on a beat grid:  [("his", "G3", 0.5), ("dick", "G3", 0.5), ...]  where the note is a
pitch name (or None for a shout on no particular note) and the number its length in beats; ("-", None, n) is a rest.
A name slot ({'slot': 'P4'}) leaves room for a name, sung separately (sing_name) and laid in at that beat."""
import os, re, hashlib, functools
import numpy as np
import parselmouth
from parselmouth.praat import call
from scipy import signal

SR = 24000
HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.environ.get('KOKORO_DIR', os.path.join(HERE, '..', 'commentary', '.models'))
CACHE = os.path.join(HERE, '.cache'); os.makedirs(CACHE, exist_ok=True)

NOTE = {n: i for i, n in enumerate(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])}
def hz(note: str) -> float:
    m = re.match(r'([A-G]#?)(\d)', note); return 440.0 * 2 ** ((NOTE[m.group(1)] + 12 * (int(m.group(2)) + 1) - 69) / 12)

_tts = None; _styles = None
def tts():
    global _tts, _styles
    if _tts is None:
        import onnxruntime as ort
        from kokoro_onnx import Kokoro
        # (one thread each: the generator runs several of these side by side)
        so = ort.SessionOptions(); so.intra_op_num_threads = int(os.environ.get('TTS_THREADS', '1')); so.inter_op_num_threads = 1
        sess = ort.InferenceSession(os.path.join(MODELS, 'kokoro-v1.0.onnx'), so, providers=['CPUExecutionProvider'])
        _tts = Kokoro.from_session(sess, os.path.join(MODELS, 'voices-v1.0.bin'))
        _styles = np.load(os.path.join(MODELS, 'voices-v1.0.bin'))
    return _tts, _styles

# The singers' voices: Kokoro's English men, and blends of pairs of them (a style vector between two voices is a
# third voice), plus a few women. Each performer is one of these.
MEN = ['bm_george', 'bm_lewis', 'bm_daniel', 'bm_fable', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'am_santa']
BLENDS = [('bm_george', 'am_onyx', 0.5), ('bm_lewis', 'am_fenrir', 0.5), ('bm_daniel', 'am_michael', 0.4), ('bm_fable', 'am_eric', 0.5),
          ('bm_george', 'am_santa', 0.35), ('bm_lewis', 'am_adam', 0.45), ('am_liam', 'bm_daniel', 0.5), ('am_echo', 'bm_fable', 0.6)]
WOMEN = ['bf_emma', 'bf_isabella', 'bf_alice']
VOICES = [(v, None, 0) for v in MEN[:10]] + [(a, b, w) for a, b, w in BLENDS[:4]] + [(v, None, 0) for v in WOMEN[:2]]   # (16: each is a text-to-speech pass per syllable)

def style(v):
    a, b, w = v; _, S = tts()
    return S[a] if b is None else S[a] * (1 - w) + S[b] * w

def speak(text: str, v, speed=1.0) -> np.ndarray:
    speed = round(speed, 2)
    """One utterance, cached on disk; trimmed of its leading and trailing silence."""
    key = hashlib.sha1(f'{text}|{v}|{speed}|2'.encode()).hexdigest()[:16]; p = os.path.join(CACHE, key + '.npy')
    if os.path.exists(p): return np.load(p)
    k, _ = tts()
    x, sr = k.create(text, voice=style(v), speed=speed, lang='en-gb' if v[0].startswith('b') else 'en-us'); assert sr == SR
    x = np.asarray(x, dtype=np.float32)
    e = np.convolve(np.abs(x), np.ones(240) / 240, 'same'); on = np.where(e > e.max() * 0.04)[0]
    x = x[max(0, on[0] - 120): on[-1] + 240] if len(on) else x
    np.save(p, x); return x

def sing(x: np.ndarray, f0s, length: float, hold=(0.2, 0.85), glide=0.04) -> np.ndarray:
    """Sing `x` on the notes `f0s` (one per syllable, spread over its voiced part; a None note keeps the voice's own
    shape, raised for effort), lasting `length` seconds: only the middle of it (the vowel) is stretched or squeezed."""
    snd = parselmouth.Sound(x.astype(np.float64), SR); dur = snd.duration
    man = call(snd, 'To Manipulation', 0.005, 70, 600)
    pitch = call(snd, 'To Pitch', 0.005, 70, 600)
    fr = pitch.selected_array['frequency']; xs = pitch.xs(); vo = xs[fr > 0]
    v0, v1 = (vo[0], vo[-1]) if len(vo) > 1 else (dur * 0.2, dur * 0.8)
    own = lambda t: float(np.interp(t, xs[fr > 0], fr[fr > 0])) if len(vo) > 1 else 180.0
    pt = call('Create PitchTier', 'p', 0, dur)
    n = len(f0s); span = max(0.01, v1 - v0)
    for i, f in enumerate(f0s):
        a = v0 + span * i / n; b = v0 + span * (i + 1) / n
        if f is None:
            # a shout: its own contour, lifted
            for t in np.linspace(a, b, 6): call(pt, 'Add point', t, own(t) * 1.35)
        else:
            # a sung note: a quick scoop up into it, then held (a touch of drift)
            call(pt, 'Add point', a, f * 0.94); call(pt, 'Add point', min(b, a + glide), f)
            call(pt, 'Add point', max(a + glide, b - 0.01), f * 0.995)
    call([pt, man], 'Replace pitch tier')
    # the length: stretch the vowel (the voiced middle), not the consonants
    k = max(0.45, min(8.0, (length - (dur - span)) / span))
    dt = call('Create DurationTier', 'd', 0, dur)
    call(dt, 'Add point', 0, 1.0); call(dt, 'Add point', max(0.0, v0 - 0.001), 1.0)
    call(dt, 'Add point', v0 + span * hold[0] * 0.3, k); call(dt, 'Add point', v1 - span * (1 - hold[1]) * 0.3, k)
    call(dt, 'Add point', min(dur, v1 + 0.001), 1.0); call(dt, 'Add point', dur, 1.0)
    call([dt, man], 'Replace duration tier')
    out = call(man, 'Get resynthesis (overlap-add)')
    return np.asarray(out.values[0], dtype=np.float32)

def syllable_count(word: str) -> int:
    return max(1, len(re.findall(r'[aeiouy]+', word.lower().rstrip('e'))) or 1)

# ---------------------------------------------------------------------------------------------------- the crowd
class Performer:
    def __init__(self, rng: np.random.Generator, i: int):
        self.voice = VOICES[i % len(VOICES)] if i < len(VOICES) else VOICES[rng.integers(len(VOICES))]
        self.woman = self.voice[0].startswith(('bf_', 'af_'))
        self.detune = 2 ** (rng.normal(0, 0.22) / 12)                    # a little sharp or flat (cents ~ 22)
        self.lag = rng.normal(0.025, 0.022)                              # late or early, on the whole
        self.slop = 0.03                                                 # and syllable by syllable
        self.gain = 10 ** (rng.normal(0, 2.5) / 20) * (0.6 if self.woman else 1.0)
        self.pan = rng.uniform(-0.85, 0.85)
        self.octave = 2.0 if self.woman else (0.5 if rng.random() < 0.12 else 1.0)   # women an octave up, a few men down
        self.speed = rng.uniform(0.95, 1.08)
        self.rng = rng

def render_line(sylls, bpm: float, slots: dict, n=40, seed=1, pad=2.6, lead=0.25) -> tuple[np.ndarray, list]:
    """The crowd singing a line (stereo, SR), starting `lead` s in. Returns the audio and where each name slot starts
    on the beat grid (seconds into the clip, without anyone's lag)."""
    rng = np.random.default_rng(seed); spb = 60.0 / bpm
    beats_of = lambda s: slots[s['slot']]['beats'] if isinstance(s, dict) else s[2]
    total = sum(beats_of(s) for s in sylls)
    L = int((total * spb + lead + pad) * SR); out = np.zeros((2, L), np.float32)
    grid, t = [], lead
    for s in sylls:
        if isinstance(s, dict): grid.append(t)
        t += beats_of(s) * spb
    for i in range(n):
        p = Performer(rng, i); t = lead + p.lag
        for s in sylls:
            if isinstance(s, dict): t += beats_of(s) * spb; continue
            text, note, beats = s
            if text == '-' or (p.rng.random() < 0.03 and beats < 1): t += beats * spb; continue   # (a few miss a syllable)
            notes = note if isinstance(note, list) else [note]
            f0s = [None if q is None else hz(q) * p.detune * p.octave for q in notes]
            y = sing(speak(text, p.voice), f0s, length=beats * spb * 0.92)   # (its length is the note's: the speaking pace doesn't matter)
            put(out, y * p.gain, t + p.rng.normal(0, p.slop), p.pan)
            t += beats * spb
    return out, grid

def put(out, y, t, pan):
    i = max(0, int(t * SR)); j = min(out.shape[1], i + len(y)); y = y[: j - i]
    l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    out[0, i:j] += y * l; out[1, i:j] += y * r


