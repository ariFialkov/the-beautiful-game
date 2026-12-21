/** Small procedural sound design (kicks, whistles, the woodwork) and the buses the recorded sound plays through: the
 *  commentary's, and the crowd's (crowdSound.ts), which dips under the commentary. Until the recorded crowd is in, a
 *  procedural swell stands in for it. */
class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private crowd: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  /** The commentary's own level into the master, and the crowd's duck under it while they talk. */
  private voice: GainNode | null = null; private crowdDuck: GainNode | null = null;
  enabled = true;
  /** What the player's own setting asks for, and whether the platform around the game has muted it. */
  private wanted = true; private muted = false;
  private ensure() {
    if (this.ctx) return;
    const C = (window.AudioContext || (window as any).webkitAudioContext);
    if (!C) return;
    this.ctx = new C();
    this.master = this.ctx.createGain(); this.master.gain.value = this.enabled ? 0.6 : 0; this.master.connect(this.ctx.destination);
  }
  unlock() { this.ensure(); this.ctx?.resume(); }
  setEnabled(on: boolean) { this.wanted = on; this.apply(); }
  /** The platform's mute button: silences the game whatever its own setting says. */
  setMuted(muted: boolean) { this.muted = muted; this.apply(); }
  private apply() { this.enabled = this.wanted && !this.muted; if (this.master) this.master.gain.value = this.enabled ? 0.6 : 0; }

  private noise(duration: number): AudioBufferSourceNode | null {
    if (!this.ctx) return null;
    const buf = this.ctx.createBuffer(1, Math.ceil(this.ctx.sampleRate * duration), this.ctx.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource(); src.buffer = buf; return src;
  }
  /** The crowd's way to the speakers: dipped while the commentators talk (kept for the session). */
  private duckNode(): GainNode | null {
    this.ensure(); if (!this.ctx || !this.master) return null;
    if (!this.crowdDuck) { this.crowdDuck = this.ctx.createGain(); this.crowdDuck.connect(this.master); }
    return this.crowdDuck;
  }
  /** Where the recorded crowd plays. While it does, the procedural swell is silent. */
  crowdBus(): { ctx: AudioContext; out: GainNode } | null { const d = this.duckNode(); return d && this.ctx ? { ctx: this.ctx, out: d } : null; }
  /** The recorded crowd is playing (the procedural swell stands aside). */
  realCrowd = false;
  startCrowd() {
    const duck = this.duckNode(); if (!this.ctx || !duck || this.crowd) return;
    const src = this.noise(4); if (!src) return; src.loop = true;
    const filter = this.ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 900; filter.Q.value = 0.7;
    const gain = this.ctx.createGain(); gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(duck); src.start();
    this.crowd = { gain, filter };
  }
  stopCrowd() { if (this.crowd && this.ctx) { const c = this.crowd; this.crowd = null; c.gain.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 0.5); setTimeout(() => c.gain.disconnect(), 600); } }
  /** No constant background bed (a looping noise hum reads as cabin noise): the crowd is only heard as a swell when
   *  something happens — a goal, a big save — and falls silent again. */
  crowdLevel(level: number) { if (this.realCrowd) level = 0; if (this.crowd && this.ctx) this.crowd.gain.gain.setTargetAtTime(level < 0.3 ? 0 : level * 0.22, this.ctx.currentTime, level < 0.3 ? 0.5 : 0.15); }
  /** Where the commentary plays (through the master: the sound setting and the platform's mute apply to it). */
  voiceBus(): { ctx: AudioContext; out: GainNode } | null {
    this.ensure(); if (!this.ctx || !this.master) return null;
    if (!this.voice) { this.voice = this.ctx.createGain(); this.voice.gain.value = 1.15; this.voice.connect(this.master); }
    return { ctx: this.ctx, out: this.voice };
  }
  /** The crowd dips while the commentators talk. */
  duck(on: boolean) { if (this.crowdDuck && this.ctx) this.crowdDuck.gain.setTargetAtTime(on ? 0.55 : 1, this.ctx.currentTime, on ? 0.08 : 0.4); }
  kick(power = 0.5) {
    if (!this.ctx || !this.master || !this.enabled) return;
    const src = this.noise(0.12); if (!src) return;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 400 + power * 900;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.5 + power * 0.5, this.ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.12);
    src.connect(f).connect(g).connect(this.master); src.start();
  }
  whistle(long = false) {
    if (!this.ctx || !this.master || !this.enabled) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.setValueAtTime(2800, t);
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 40; const lg = this.ctx.createGain(); lg.gain.value = 120; lfo.connect(lg).connect(o.frequency);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.setValueAtTime(0.25, t + (long ? 1.0 : 0.35)); g.gain.exponentialRampToValueAtTime(0.0001, t + (long ? 1.2 : 0.5));
    o.connect(g).connect(this.master); o.start(t); lfo.start(t); o.stop(t + 1.3); lfo.stop(t + 1.3);
  }
  goal() { this.crowdLevel(1); setTimeout(() => this.crowdLevel(0.2), 3500); this.post(0.3); }
  post(vol = 0.6) {
    if (!this.ctx || !this.master || !this.enabled) return;
    const t = this.ctx.currentTime; const o = this.ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(380, t); o.frequency.exponentialRampToValueAtTime(220, t + 0.4);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.5);
  }
  ui() {
    if (!this.ctx || !this.master || !this.enabled) return;
    const t = this.ctx.currentTime; const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(1320, t + 0.06);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.12);
  }
}
export const audio = new Audio();
