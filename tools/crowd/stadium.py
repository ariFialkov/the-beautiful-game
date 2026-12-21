"""The stadium a chant is heard in: the crowd's effort (bright, pushed voices), the distance across the ground (highs
and lows lost) and its reverb (early reflections off the stands and roof, then a long tail that darkens as it dies).
Applied when the clips are assembled, so it can be tuned without singing anything again."""
import functools
import numpy as np
from scipy import signal
from sing import SR

@functools.lru_cache(None)
def impulse(seed=7, rt60=2.1, sr=SR) -> np.ndarray:
    """A stadium's reverb: early reflections off the stands and roof, then a long, darkening tail (stereo)."""
    rng = np.random.default_rng(seed); n = int(rt60 * 1.4 * sr); t = np.arange(n) / sr
    ir = np.zeros((2, n), np.float32)
    for c in range(2):
        tail = rng.normal(0, 1, n) * np.exp(-6.9 * t / rt60) * np.minimum(1, t / 0.035)
        # darker as it decays: filter the tail in chunks with a falling cutoff
        b, a = signal.butter(2, 3800 / (sr / 2)); dark = signal.lfilter(b, a, tail)
        b2, a2 = signal.butter(2, 1400 / (sr / 2)); darker = signal.lfilter(b2, a2, tail)
        w = np.minimum(1, t / rt60); ir[c] = (dark * (1 - w) + darker * w).astype(np.float32)
        for k in range(14):   # early reflections
            d = int(rng.uniform(0.012, 0.11) * sr); ir[c, d] += rng.uniform(0.2, 0.6) * (1 if rng.random() < 0.5 else -1)
    return ir / np.abs(ir).sum(axis=1, keepdims=True).max() * 9

def stadium(x: np.ndarray, distance=0.7, dry=0.42, wet=1.0, level=-17.0) -> np.ndarray:
    """Put a dry crowd across a stadium, at a fixed loudness (active RMS, dBFS): every chant and name alike."""
    y = x.copy()
    act = lambda z: (lambda e: e > e.max() * 0.1)(np.sqrt(np.convolve((z ** 2).mean(0), np.ones(SR // 20) / (SR // 20), 'same')))
    y = y * (0.1 / (np.sqrt(((y ** 2).mean(0))[act(y)].mean()) + 1e-9))
    # vocal effort: presence lift and a little drive, as shouting voices
    b, a = signal.butter(2, [1200 / (SR / 2), 3600 / (SR / 2)], 'band'); y = y + 0.6 * signal.lfilter(b, a, y, axis=1)
    y = np.tanh(y * 3.0) / 1.6
    # distance
    b, a = signal.butter(2, (7200 - 3600 * distance) / (SR / 2)); y = signal.lfilter(b, a, y, axis=1)
    b, a = signal.butter(1, 170 / (SR / 2), 'high'); y = signal.lfilter(b, a, y, axis=1)
    ir = impulse(); pre = int(0.022 * SR)
    rev = np.stack([np.concatenate([np.zeros(pre), signal.fftconvolve(y[c], ir[c])])[: y.shape[1]] for c in range(2)])
    rev *= np.sqrt((y ** 2).mean()) / (np.sqrt((rev ** 2).mean()) + 1e-9)   # (the tail as strong as the voices)
    out = y * dry + rev * wet
    out *= 10 ** (level / 20) / (np.sqrt(((out ** 2).mean(0))[act(out)].mean()) + 1e-9)
    return (np.tanh(out / 0.95) * 0.95).astype(np.float32)   # (a soft limit on the loudest moments)
