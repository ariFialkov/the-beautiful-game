"""Emotion for a spoken clip: its pitch contour and timing reshaped the way a commentator's voice moves.

The text-to-speech model reads everything in much the same even, newsreader tone. Here each clip is reshaped with
Praat's PSOLA (pitch-synchronous overlap-add, through the parselmouth package). It keeps the voice's own waveform
and moves only the pitch and the timing, so a raised voice keeps its timbre instead of sounding like a sped-up tape.

Each delivery is a few numbers:
  shift    semitones up (or down) for the whole clip: a raised voice
  rng      the pitch range around the clip's own median, as a multiple: more (or less) up and down
  contour  an extra shape over the clip, in semitones:
             ('peak', a)     starts a semitones higher and eases off (a call that bursts out: "Goal!")
             ('fall', a, b)  from a to b, quickly at first (a groan: "Oh, off the post")
             ('rise', a, b)  from a to b, mostly near the end (anticipation: "Through ball...")
  carry    the end of the clip eased onto this many semitones above its median instead of falling to a full stop:
           a name said as the ball arrives ("Zimmermann..."), or leading into what he does ("Zimmermann... shoots!")
  hold     the main vowel held this many times longer ("Gooal", "Ohh")
  tempo    the whole clip this many times longer (> 1 slower)
  accel    the end this many times quicker than the start (pressing on)
  bright   dB of presence (2.5 kHz) on top of the booth EQ: the edge of a voice pushed hard
"""
import hashlib
import numpy as np

PRESETS = {
    'calm':    dict(shift=0.0, rng=1.15),
    'warm':    dict(shift=0.4, rng=1.3),
    'lively':  dict(shift=1.5, rng=1.4, tempo=0.97, bright=1),
    'excited': dict(shift=3.5, rng=1.5, tempo=0.95, contour=('peak', 2.0), bright=2),
    'goal':    dict(shift=6.0, rng=1.55, contour=('peak', 3.0), hold=2.6, bright=3),
    'build':   dict(shift=0.8, rng=1.3, contour=('rise', -0.5, 4.0), accel=1.18, bright=1),
    'tense':   dict(shift=0.3, rng=1.05, tempo=1.04, contour=('rise', 0.0, 1.8)),
    'anguish': dict(shift=2.5, rng=1.35, tempo=1.05, contour=('fall', 4.0, -3.5), hold=1.8, bright=1.5),
    'rue':     dict(shift=0.5, rng=1.3, tempo=1.03, contour=('fall', 1.5, -2.0)),
    'gloom':   dict(shift=-1.2, rng=0.85, tempo=1.05, contour=('fall', 0.5, -2.0)),
    'carry':   dict(shift=0.6, rng=1.2, carry=1.0),
    'lead-in': dict(shift=3.0, rng=1.35, carry=3.0, bright=2),
}
# no clip goes more than an octave above its own median
CEILING = 12.0


def preset(name: str, text: str, who: str) -> dict:
    """The delivery for one clip: the named preset, nudged a little by the text so no two lines have quite the
    same tune (a real commentator never says two lines the same way)."""
    p = dict(PRESETS[name])
    r = np.random.default_rng(int(hashlib.sha1(f'{who}|{text}'.encode()).hexdigest()[:8], 16))
    p['shift'] = round(p['shift'] + r.uniform(-0.6, 0.6), 2)
    p['rng'] = round(p['rng'] * r.uniform(0.94, 1.06), 3)
    if 'contour' in p:
        k = r.uniform(0.85, 1.15); c = p['contour']
        p['contour'] = (c[0], *[round(v * k, 2) for v in c[1:]])
    return p


def _voiced_runs(times, voiced, gap=0.03):
    runs, start, prev = [], None, None
    for t, v in zip(times, voiced):
        if not v: continue
        if start is None: start = t
        elif t - prev > gap: runs.append((start, prev)); start = t
        prev = t
    if start is not None: runs.append((start, prev))
    return runs


# Cleaning the voice (all deliveries): the text-to-speech voices creak - their pitch drops into vocal fry at the ends
# of phrases and wobbles from one cycle to the next, which is what makes them sound gravelly. The resynthesis puts the
# pulses back evenly: the pitch is tracked down to LO Hz (so creak is found, and re-pulsed, rather than copied over
# as noise), the frame-to-frame wobble on top of the melody is held to WOBBLE semitones, and the melody is kept from
# sinking more than FLOOR semitones under the clip's median (eased, not clipped).
CLEAN = dict(lo=40, wobble=0.35, floor=-5.0)


def emote(audio: np.ndarray, sr: int, p: dict, clean: dict | None = None) -> np.ndarray:
    c0 = CLEAN if clean is None else clean
    import parselmouth
    from parselmouth.praat import call
    snd = parselmouth.Sound(np.asarray(audio, dtype=np.float64), sampling_frequency=sr)
    dur = snd.get_total_duration()
    lo = c0.get('lo', 60)
    pitch = snd.to_pitch_ac(0.005, lo, 500)
    times = pitch.xs(); f0 = pitch.selected_array['frequency']; voiced = f0 > 0
    if voiced.sum() < 6: return np.asarray(audio, dtype=np.float32)
    med = float(np.median(f0[voiced])); tn = times / dur
    st = 12 * np.log2(np.where(voiced, f0, med) / med)
    # the melody (smoothed over ~60 ms of voicing) is what gets widened; the small wobble on top of it stays as it
    # was, or the widening would make the voice warble
    melody = st.copy(); vi = np.where(voiced)[0]
    if len(vi) > 12: melody[vi] = np.convolve(np.pad(st[vi], 6, mode='edge'), np.ones(13) / 13, mode='valid')
    wob = st - melody
    if c0.get('wobble') is not None: wob = np.clip(wob, -c0['wobble'], c0['wobble'])
    st = melody * p['rng'] + wob
    c = p.get('contour'); add = np.zeros(len(times))
    if c and c[0] == 'rise': add = c[1] + (c[2] - c[1]) * tn ** 1.5
    elif c and c[0] == 'fall': add = c[1] + (c[2] - c[1]) * np.sqrt(tn)
    elif c and c[0] == 'peak': add = c[1] * np.exp(-np.maximum(0, times - times[voiced][0] - 0.15) / 0.6)
    target = st + p['shift'] + add
    if p.get('carry') is not None and len(vi) > 12:
        # the last 40% of the voicing eased (smoothstep) from where it was onto the carry level
        t0, t1 = times[vi[0]] + 0.6 * (times[vi[-1]] - times[vi[0]]), times[vi[-1]]
        w = np.clip((times - t0) / max(t1 - t0, 1e-3), 0, 1); w = w * w * (3 - 2 * w)
        target = target * (1 - w) + (p['carry'] + p['shift'] * 0.5) * w
    target = np.minimum(target, CEILING)
    if c0.get('floor') is not None:
        # a soft floor: below it, only a third of the fall remains (and smoothly: a 1-semitone knee)
        f = c0['floor'] + p['shift']; d = target - f
        target = np.where(d >= 1, target, f + np.where(d > -1, (d + 1) ** 2 / 4, 0) + np.minimum(0, d + 1) / 3)
    man = call(snd, 'To Manipulation', 0.005, lo, 500)
    tier = call('Create PitchTier', 'pitch', 0, dur)
    for t, s, v in zip(times[::2], target[::2], voiced[::2]):
        if v: call(tier, 'Add point', float(t), float(med * 2 ** (s / 12)))
    call([tier, man], 'Replace pitch tier')
    tempo, accel, hold = p.get('tempo', 1.0), p.get('accel'), p.get('hold')
    if tempo != 1 or accel or hold:
        dt = call('Create DurationTier', 'time', 0, dur)
        grid = np.linspace(0, dur, 40)
        fac = np.full(len(grid), tempo)
        if accel: fac = fac / (1 + (accel - 1) * grid / dur)
        span = None
        if hold:
            runs = _voiced_runs(times, voiced)
            # the main vowel: the longest voiced stretch in the first part of the clip (where the call is)
            a, b = max([r for r in runs if r[0] < dur * 0.6] or runs, key=lambda r: r[1] - r[0])
            span = (a - 0.02, b + 0.02)
            # held in its middle, ramped in and out, so the consonants either side stay crisp
            for t, f in [(a, tempo), (a + (b - a) * 0.3, tempo * hold), (b - (b - a) * 0.2, tempo * hold), (b, tempo)]:
                call(dt, 'Add point', float(t), float(f))
        for t, f in zip(grid, fac):
            if not span or not (span[0] <= t <= span[1]): call(dt, 'Add point', float(t), float(f))
        call([dt, man], 'Replace duration tier')
    out = call(man, 'Get resynthesis (overlap-add)')
    return out.values[0].astype(np.float32)
