import { audio } from './audio';

export interface Track { id: string; file: string; title: string; artist: string; seconds: number; lufs: number }

/** The shuffle: every song once, in a random order, then a new order (never starting with the song just played). */
export function shuffle(n: number, after: number | null, rand: () => number = Math.random): number[] {
  const o = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
  if (n > 1 && o[0] === after) { const k = 1 + Math.floor(rand() * (n - 1)); [o[0], o[k]] = [o[k], o[0]]; }
  return o;
}

/** The level the music plays at, into the master (the songs themselves are all at the same loudness: tools/music). */
const LEVEL = 0.7;

/**
 * The menus' music (as in FIFA): a playlist in a random order, every song once before any repeats, streamed (one
 * song at a time, never decoded whole). It plays through the game's master, so the Sound setting and the platform's
 * mute apply, and has its own setting (Settings → Music). It fades out for a match or a free-kick duel and picks up
 * where it left off after; a skip fades the song out and the next one in.
 */
class MenuMusic {
  tracks: Track[] = []; order: number[] = []; private pos = -1;
  private el: HTMLAudioElement | null = null; private gain: GainNode | null = null; private ctx: AudioContext | null = null;
  private active = true; private enabled = true; private loading: Promise<void> | null = null; private fadeT: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  get current(): Track | null { return this.pos >= 0 ? this.tracks[this.order[this.pos]] ?? null : null; }
  get playing() { return !!this.el && !this.el.paused; }
  /** Shown (and heard): started, wanted here, and switched on. */
  get audible() { return !!this.current && this.active && this.enabled && audio.enabled; }
  /** How far into the song (0..1). */
  get progress() { const e = this.el; return e && e.duration ? e.currentTime / e.duration : 0; }
  onChange(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit() { for (const f of this.listeners) f(); }

  /** Called on the first gesture (browsers only let sound start after one). */
  start() {
    if (this.loading) return;
    this.loading = (async () => {
      try {
        const base = `${import.meta.env.BASE_URL}music/`;
        const man = await (await fetch(base + 'manifest.json')).json() as { tracks: Track[] };
        this.tracks = man.tracks; if (!this.tracks.length) return;
        const bus = audio.sfxBus(); if (!bus) return;
        this.ctx = bus.ctx;
        const el = new Audio(); el.preload = 'auto'; el.crossOrigin = 'anonymous'; (el as any).playsInline = true; this.el = el;
        this.gain = bus.ctx.createGain(); this.gain.gain.value = 0;
        bus.ctx.createMediaElementSource(el).connect(this.gain).connect(bus.out);
        el.addEventListener('ended', () => this.next(false));
        el.addEventListener('error', () => { if (this.tracks.length > 1) setTimeout(() => this.next(false), 500); });
        el.addEventListener('timeupdate', () => this.emit());
        el.addEventListener('play', () => this.emit()); el.addEventListener('pause', () => this.emit());
        this.order = shuffle(this.tracks.length, null); this.pos = 0; this.load();
        this.apply();
      } catch (e) { console.warn('music', e); }
    })();
  }
  private load() { const t = this.current; if (!t || !this.el) return; this.el.src = `${import.meta.env.BASE_URL}music/${t.file}`; this.emit(); }

  /** On to the next song in the order (a skip fades the current one out first). */
  skip() { if (!this.el || !this.current) return; this.next(true); }
  private next(fade: boolean) {
    const go = () => {
      if (++this.pos >= this.order.length) { this.order = shuffle(this.tracks.length, this.order[this.order.length - 1]); this.pos = 0; }
      this.load(); this.apply(true);
    };
    if (fade && this.playing) { this.ramp(0, 0.12); this.later(go, 450); } else go();
  }

  /** The menus want music (or a match / a duel doesn't). */
  setActive(on: boolean) { if (on === this.active) return; this.active = on; this.apply(); this.emit(); }
  /** A screen's own level for it (1: as usual; the highlights reel plays it under the crowd). */
  setVolume(f: number) { this.vol = f; if (this.active && this.enabled) this.ramp(LEVEL * f, 0.5); }
  private vol = 1;
  /** The player's Music setting. */
  setEnabled(on: boolean) { if (on === this.enabled) return; this.enabled = on; this.apply(); this.emit(); }

  private apply(fresh = false) {
    const el = this.el; if (!el || !this.gain) return;
    if (this.active && this.enabled) {
      if (this.fadeT) { clearTimeout(this.fadeT); this.fadeT = null; }
      void this.ctx?.resume(); el.play().catch(() => { /* (no gesture yet: tried again on the next) */ });
      if (fresh) this.gain.gain.setValueAtTime(0, this.ctx!.currentTime);
      this.ramp(LEVEL * this.vol, fresh ? 0.25 : 0.6);
    } else {
      this.ramp(0, 0.35); this.later(() => { if (!(this.active && this.enabled)) el.pause(); }, 1400);
    }
  }
  private ramp(v: number, tau: number) { if (this.gain && this.ctx) { this.gain.gain.cancelScheduledValues(this.ctx.currentTime); this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, tau); } }
  private later(fn: () => void, ms: number) { if (this.fadeT) clearTimeout(this.fadeT); this.fadeT = setTimeout(() => { this.fadeT = null; fn(); }, ms); }
}
export const music = new MenuMusic();
