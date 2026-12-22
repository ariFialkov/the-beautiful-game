import type { Match, MatchEvent } from '../game/match';
import type { Agent } from '../game/player';
import type { PlayOpts } from './sfx';

/** Where the sounds go (the recorded set, or a recorder in the tests). */
export interface SfxSink { play(name: string, o?: PlayOpts): number; has(name: string): boolean; }
/** Where we hear from: the camera, and its right on the ground (for the pan). */
export interface Ear { x: number; y: number; z: number; rx: number; rz: number }

/** The sounds of each surface: what a foot, the ball's bounce and a kick sound like on it. */
interface Kit { step: string; kick: string; bounce: string; splash: string | null; splashGain: number; stepGain: number; bounceGain: number; lowpass: number; squeaks: boolean }
const GRASS: Kit = { step: 'step.grass', kick: 'kick', bounce: 'bounce', splash: null, splashGain: 0, stepGain: 1, bounceGain: 1, lowpass: 0, squeaks: false };
const KITS: Record<string, Kit> = {
  dry: GRASS, firm: GRASS,
  // (a wet pitch: the studs in the soaked turf squelch, and the ball throws up spray where it lands)
  wet: { ...GRASS, step: 'step.wet', splash: 'step.wet', splashGain: 0.6, stepGain: 1.1 },
  // (snow deadens everything: the ball lands with a crump, steps crunch, the rest is muffled)
  snow: { ...GRASS, step: 'step.snow', splash: 'step.snow', splashGain: 0.5, stepGain: 0.85, bounceGain: 0.45, lowpass: 4200 },
  court: { step: 'step.court', kick: 'kick.hall', bounce: 'bounce.court', splash: null, splashGain: 0, stepGain: 0.8, bounceGain: 0.9, lowpass: 0, squeaks: true },
};

/** Levels. Effects sit under everything: heard, not announced. */
const LV = { pass: 0.18, passPow: 0.22, shot: 0.3, shotPow: 0.32, touch: 0.13, touchHeavy: 0.19, header: 0.24, step: 0.09, bounce: 0.03, bounceMax: 0.3,
  slide: 0.3, body: 0.26, catch: 0.38, parry: 0.3, post: 0.5, board: 0.12, boardMax: 0.4, squeak: 0.09, whistle: 0.2 };

/**
 * The sounds of the game itself, laid under the crowd: boots on the ball (a pass, a shot, a first touch, a header),
 * footsteps, slides, bodies hitting the ground, the keeper's gloves, the ball bouncing, the woodwork, the referee's
 * whistle. Each is placed where it happens: quieter the further it is from the ball (where the attention is), panned
 * across the camera's view. The surface decides the kit: grass, a soaked pitch (squelching steps, spray off the ball),
 * snow (crunching, deadened, muffled), the hall's floor (hard steps, squeaking soles, the ball off the boards).
 * Light rain falls throughout a wet game.
 */
export class PitchSfx {
  private kit: Kit;
  private feet = new Map<Agent, number>(); private acts = new Map<Agent, string | null>();
  private turn = new Map<Agent, { x: number; z: number; t: number; cool: number }>();
  private bounces: number; private stepBudget = 0; private last = new Map<string, number>(); private t = 0;
  private off: (() => void) | null = null;

  constructor(private m: Match, private sink: SfxSink, private ear: () => Ear | null) {
    this.kit = KITS[m.surface.id] ?? GRASS; this.bounces = m.ball.bounces;
    for (const a of m.agents) { this.feet.set(a, a.motion?.footfalls ?? 0); this.acts.set(a, a.action?.type ?? null); }
    this.off = m.on((e) => this.event(e)) ?? null;
  }
  dispose() { this.off?.(); this.off = null; }

  /** Place a sound: its level by how far it is from the ball, its pan across the view. */
  private at(x: number, z: number, y = 0): { att: number; pan: number } {
    const b = this.m.ball; const d = Math.hypot(x - b.x, z - b.z, (y - b.y) * 0.5);
    const att = 1 / Math.sqrt(1 + (d / 16) ** 2);
    const e = this.ear(); if (!e) return { att, pan: 0 };
    const dx = x - e.x, dz = z - e.z; const dist = Math.max(10, Math.hypot(dx, dz, y - e.y));
    return { att, pan: Math.max(-0.8, Math.min(0.8, ((dx * e.rx + dz * e.rz) / dist) * 1.4)) };
  }
  private play(name: string, x: number, z: number, gain: number, o: PlayOpts & { y?: number; gap?: number } = {}) {
    if (gain <= 0.004) return;
    const gap = o.gap ?? 0.04; const prev = this.last.get(name) ?? -9; if (this.t - prev < gap) return; this.last.set(name, this.t);
    const p = this.at(x, z, o.y ?? 0);
    this.sink.play(name, { rate: 0.94 + Math.random() * 0.12, ...o, gain: gain * p.att, pan: p.pan, lowpass: o.lowpass ?? (this.kit.lowpass || undefined) });
  }

  private event(e: MatchEvent) {
    const k = this.kit;
    switch (e.type) {
      case 'kick': {
        const a = e.agent; const p = Math.max(0, Math.min(1, e.power ?? 0.5)); const shot = e.kind === 'shoot';
        // (a shot is struck through the ball: fuller and a touch lower than a pass)
        this.play(k.kick, a.pos.x, a.pos.z, shot ? LV.shot + LV.shotPow * p : LV.pass + LV.passPow * p, { rate: (shot ? 0.92 : 1.0) + Math.random() * 0.08 - p * 0.05 });
        break;
      }
      case 'touch': this.play('touch', e.agent.pos.x, e.agent.pos.z, e.heavy ? LV.touchHeavy : LV.touch); break;
      case 'header': this.play('touch', e.agent.pos.x, e.agent.pos.z, LV.header, { rate: 0.8 + Math.random() * 0.08, y: 1.8 }); break;
      case 'tackle': if (e.success && e.agent.action?.type !== 'slide') { this.play('touch', e.agent.pos.x, e.agent.pos.z, LV.touchHeavy); this.play('body', e.agent.pos.x, e.agent.pos.z, LV.body * 0.4, { delay: 0.04 }); } break;
      case 'save': {
        const g = e.keeper;
        if (e.caught) this.play('catch', g.pos.x, g.pos.z, LV.catch, { y: 1 });
        else { this.play('catch', g.pos.x, g.pos.z, LV.parry, { rate: 1.12 + Math.random() * 0.08, y: 1 }); this.play('touch', g.pos.x, g.pos.z, LV.touch, { delay: 0.01 }); }
        break;
      }
      case 'post': { const b = this.m.ball; this.play('post', b.x, b.z, LV.post, { rate: e.bar ? 0.9 : 1, y: b.y, lowpass: undefined }); break; }
      case 'board': { const b = this.m.ball; this.play('board', b.x, b.z, Math.min(LV.boardMax, LV.board + e.speed / 40), { gap: 0.08 }); break; }
      case 'foul': {
        // (the whistle comes from the referee, the same wherever the foul was; the match screen blows it)
        const v = e.on; if (v.action?.type !== 'fallen' && v.action?.type !== 'slide') this.play('body', v.pos.x, v.pos.z, LV.body * 0.7, { delay: 0.05 });
        break;
      }
    }
  }

  update(dt: number) {
    this.t += dt; const m = this.m; const k = this.kit;
    this.stepBudget = Math.min(4, this.stepBudget + dt * 14);
    for (const a of m.agents) {
      // footsteps: each foot put down, near the ball, as many as the budget allows (a crowd of them is a texture)
      const f = a.motion?.footfalls ?? 0; const before = this.feet.get(a) ?? f; this.feet.set(a, f);
      const sp = Math.hypot(a.vel.x, a.vel.z);
      if (f > before && sp > 0.6 && this.stepBudget >= 1) {
        const near = Math.hypot(a.pos.x - m.ball.x, a.pos.z - m.ball.z);
        if (near < 22) { this.stepBudget -= 1; this.play(k.step, a.pos.x, a.pos.z, LV.step * k.stepGain * (0.35 + Math.min(1, sp / 7.5)), { gap: 0, rate: 0.9 + Math.random() * 0.2 }); }
      }
      // the hall: soles squeak on a hard cut
      if (k.squeaks) {
        const tr = this.turn.get(a) ?? { x: a.vel.x, z: a.vel.z, t: 0, cool: 0 }; tr.t += dt; tr.cool -= dt;
        if (tr.t >= 0.2) {
          const s0 = Math.hypot(tr.x, tr.z); const cos = s0 > 0.1 && sp > 0.1 ? (tr.x * a.vel.x + tr.z * a.vel.z) / (s0 * sp) : 1;
          if (tr.cool <= 0 && Math.max(s0, sp) > 3.5 && cos < 0.5 && Math.random() < 0.6) { this.play('squeak', a.pos.x, a.pos.z, LV.squeak, { gap: 0.15 }); tr.cool = 1.2; }
          tr.x = a.vel.x; tr.z = a.vel.z; tr.t = 0;
        }
        this.turn.set(a, tr);
      }
      // going to ground: a slide, a fall, a keeper's dive (heard as he lands)
      const act = a.action?.type ?? null; const was = this.acts.get(a) ?? null; this.acts.set(a, act);
      if (act !== was) {
        if (act === 'slide') { this.play('slide', a.pos.x, a.pos.z, LV.slide * (k.splash ? 1.15 : 1), { gap: 0.1 }); this.play('body', a.pos.x, a.pos.z, LV.body * 0.35, { delay: 0.06, gap: 0 }); }
        else if (act === 'fallen' && was !== 'slide' && was !== 'dive') this.play('body', a.pos.x, a.pos.z, LV.body, { delay: 0.08, gap: 0.1 });
        else if (act === 'dive') {
          this.play('body', a.pos.x, a.pos.z, LV.body * 0.85, { delay: 0.42, gap: 0.1 });
          if (k.splash) this.play('slide', a.pos.x, a.pos.z, LV.slide * 0.4, { delay: 0.45, gap: 0 });
        }
        else if (act === 'stumble') this.play(k.step, a.pos.x, a.pos.z, LV.step * 2, { gap: 0 });
      }
    }
    // the ball landing
    const b = m.ball;
    if (b.bounces !== this.bounces) {
      this.bounces = b.bounces; const v = b.bounceSpeed;
      if (v > 1) {
        const g = Math.min(LV.bounceMax, LV.bounce * v) * k.bounceGain;
        this.play(k.bounce, b.x, b.z, g, { gap: 0.06 });
        if (k.splash && v > 2.5) this.play(k.splash, b.x, b.z, g * k.splashGain, { gap: 0.06 });
      }
    }
  }
}

