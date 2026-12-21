import type { PlayerCard } from '@shared/types';
import { v2, type V2 } from './pitch';
import type { Motion } from './motion';

export type ActionType = 'kick' | 'tackle' | 'slide' | 'dive' | 'fallen' | 'stumble' | 'throw' | 'celebrate' | 'touch' | 'trap' | 'header' | 'skill';
export interface Action { type: ActionType; t: number; duration: number; fired: boolean; dir: number; data?: any; }

/** Actions that take over the player's legs (no free running, no new decisions). */
/** A keeper's dive as a jump: a push-off, then the hips on a ballistic arc that has them at the height the ball needs
 *  as it arrives (as far as a man can get up or down in the time), then the landing - on his side for a dive across,
 *  on his feet for a leap at one over his head. Worked out once per dive and kept on its data. */
export interface DiveArc { tp: number; yp: number; vy: number; tLand: number; yEnd: number; flat: number; lat: number; high: number }
/** How long a dive needs to get the hips down to a low ball (push-off, then about as fast as a man drops). */
export function diveDropTime(ballY: number, lat: number, h: number): number {
  const yc = Math.max(0.22 * h, Math.min(1.35 * h, ballY - (0.75 - 0.43 * Math.max(0.15, Math.min(1, lat / 1.2))))); const fall = 0.9 * h - yc;
  return fall <= 0 ? 0 : 0.13 + (-1.4 + Math.sqrt(1.96 + 19.6 * fall)) / 9.8;
}
export function diveArc(d: any, h: number): DiveArc {
  if (d.arc) return d.arc as DiveArc;
  const cl = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const fl = Math.max(0.12, d.flight ?? 0.35); const ballY = (d.hands?.y ?? d.high ?? 1) as number;
  const lat = cl(((d.lat ?? 1.2) as number) / 1.2, 0.15, 1); const high = cl((ballY - 0.6) / 1.6, 0, 1);
  const flat = cl((lat - 0.3) / 0.35, 0, 1);
  const tp = cl(fl * 0.35, 0.06, 0.13); const yp = 0.9 * h; const yEnd = (0.82 - 0.62 * flat) * h;
  // the hips go to about a body-width below the ball: low dives skim the turf, high ones are a real leap
  const yc = cl(ballY - (0.75 - 0.43 * lat), 0.22 * h, 1.35 * h);
  const tc = Math.max(0.05, fl - tp);
  // (he can leap about as high as a standing jump, and get down only a little faster than he'd fall: for a low one
  // that's on him quickly, it's the hands that get down to it, ahead of the body)
  const vy = cl((yc - yp + 4.9 * tc * tc) / tc, -1.4, 2.8);
  const tLand = tp + Math.max(0.08, (vy + Math.sqrt(vy * vy + 19.6 * (yp - yEnd))) / 9.8);
  return (d.arc = { tp, yp, vy, tLand, yEnd, flat, lat, high });
}

const BLOCKING: ReadonlySet<ActionType> = new Set(['tackle', 'slide', 'dive', 'fallen', 'stumble', 'throw', 'header', 'skill']);

export interface Intent {
  move: V2;            // desired movement direction, length 0..1
  sprint: boolean;
  face?: V2 | null;    // face this way while moving (jockeying, setting up a kick)
  jockey?: boolean;    // defensive side-step: short quick steps, capped speed
  /** Per-step steering override (dribble assist, stepping up to a kick). Cleared every step; `move` keeps the player's wish. */
  steer?: V2 | null;
  /** Per-step sprint boost (e.g. recovering a loose touch); cleared every step, doesn't change the player's own wish. */
  boost?: boolean;
}

export interface PendingKick { kind: 'pass' | 'through' | 'lob' | 'shoot'; power: number; dir: V2; opts: any; t0: number; }

/** A footballer: momentum-based movement (acceleration, braking and cornering limits) plus actions. */
export class Agent {
  pos: V2 = { x: 0, z: 0 };
  vel: V2 = { x: 0, z: 0 };
  heading: V2 = { x: 1, z: 0 };
  /** Previous fixed-step state, for render interpolation. */
  prevPos: V2 = { x: 0, z: 0 };
  prevHeadingAngle = 0;
  intent: Intent = { move: { x: 0, z: 0 }, sprint: false };
  action: Action | null = null;
  pendingKick: PendingKick | null = null;
  /** Seconds before this player can touch the ball again (after kicks, heavy touches, being tackled). */
  cooldown = 0;
  /** Seconds before the next dribble touch. */
  touchCooldown = 0;
  /** Seconds left of a plant-and-cut: extra grip and turn for an athletic change of direction. */
  agileT = 0;
  /** A sprint knock-on: until this match time, his next dribble touch knocks the ball well ahead. */
  knockNext = -1;
  /** Seconds left to chase down his own knock-on: still his ball (steered on to it), and a touch quicker after it. */
  burstT = 0;
  /** Seconds before another tackle can start: committing to a tackle has a price, so mashing does nothing. */
  tackleCooldown = 0;
  stunned = 0;
  /** Holding the ball for a throw-in (both hands, behind the head). */
  throwHold = false;
  home: V2 = { x: 0, z: 0 };
  role = 'CM';
  isGK = false;
  isHuman = false;
  hasBall = false;
  animPhase = 0;
  animTime = 0;
  /** Smoothed accelerations along / across the heading (m/s²) and turn rate (rad/s), used for body lean. */
  accelFwd = 0; accelLat = 0; turnRate = 0;
  lastTouchFoot = 1;
  yellow = 0;
  sentOff = false;
  ai: { nextDecision: number; target: V2; mode: string; marking: Agent | null; expectBall: number; diveAt: number; dive: any; shotKey: number; lapseKey: number; lapse: boolean; penDone?: boolean } = { nextDecision: 0, target: { x: 0, z: 0 }, mode: 'shape', marking: null, expectBall: 0, diveAt: 0, dive: null, shotKey: -1, lapseKey: -1, lapse: false };
  keeperHold = 0;
  /** Skeleton and procedural animation (assigned by the match). */
  motion?: Motion;
  maxSpeed!: number;
  accel!: number;
  agility!: number;
  skill!: { dribble: number; pass: number; shoot: number; defend: number; control: number };
  /** Stamina (0..1, from the card) and the energy left in this match (1 = fresh; it resets every game). */
  staminaStat!: number;
  energy = 1;

  constructor(public card: PlayerCard, public team: number, public index: number) {
    this.setCard(card);
    this.isGK = card.position === 'GK';
  }
  /** What a card makes of him: pace, acceleration, agility, skills, stamina. */
  private setCard(card: PlayerCard) {
    const a = card.attrs; this.card = card;
    this.maxSpeed = 5.8 + (a.pace / 99) * 3.0;          // 7.1 .. 8.8 m/s
    this.accel = 8 + (a.physical / 99) * 2.5 + (a.pace / 99) * 2.5; // (sharp off the mark)
    this.agility = 0.5 + (a.dribbling / 99) * 0.5;
    this.staminaStat = (a.stamina ?? 70) / 99;
    this.skill = { dribble: a.dribbling / 99, pass: a.passing / 99, shoot: a.shooting / 99, defend: a.defending / 99, control: (a.dribbling * 0.6 + a.passing * 0.4) / 99 };
  }
  /** A substitution: another player takes this place in the side (the same slot, role and spot on the pitch, so every
   *  part of the match that knows this place carries on), with his own card, his own body, and the energy he comes on
   *  with. Nothing of the man he replaces stays: no booking, no action, no cooldowns. */
  substitute(card: PlayerCard, energy = 1) {
    this.setCard(card); this.energy = energy; this.yellow = 0;
    this.action = null; this.pendingKick = null; this.cooldown = 0; this.touchCooldown = 0; this.agileT = 0; this.knockNext = -1; this.burstT = 0; this.tackleCooldown = 0; this.stunned = 0; this.throwHold = false; this.keeperHold = 0;
    this.vel = { x: 0, z: 0 }; this.accelFwd = 0; this.accelLat = 0; this.turnRate = 0;
  }

  speed() { return v2.len(this.vel); }
  /** How much a tired body takes off his top speed and acceleration (none until his energy drops below 60%). */
  fatigue() { return Math.max(0, Math.min(1, (0.6 - this.energy) / 0.6)); }
  /** Energy runs down with the work he does - sprints most, then running, tackles and leaps - faster for a low stamina
   *  stat, and comes back slowly while he walks or stands. `scale` stretches it to the match's length. */
  tire(dt: number, scale: number) {
    const sp = this.speed(); const at = this.action?.type;
    let d = this.intent.sprint && sp > this.maxSpeed * 0.72 ? 0.0072 : sp > 4 ? 0.0038 : sp > 1.8 ? 0.0016 : -0.0013 * (0.7 + 0.6 * this.staminaStat);
    if (at === 'slide' || at === 'tackle' || at === 'header' || at === 'dive') d += 0.02;
    if (d > 0) d *= (1.6 - this.staminaStat) * (this.isGK ? 0.4 : 1);
    this.energy = Math.max(0, Math.min(1, this.energy - d * dt * scale));
  }
  startAction(type: ActionType, duration: number, dir = 1, data?: any): Action {
    this.action = { type, t: 0, duration, fired: false, dir, data };
    return this.action;
  }
  /** Busy = cannot start new actions or make on-ball decisions. */
  busy() { return !!this.action && (BLOCKING.has(this.action.type) || this.action.type === 'kick'); }
  legsBusy() { return !!this.action && BLOCKING.has(this.action.type); }

  update(dt: number, speedMul = 1, grip = 1) {
    this.prevPos = { x: this.pos.x, z: this.pos.z }; this.prevHeadingAngle = Math.atan2(this.heading.z, this.heading.x);
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.touchCooldown > 0) this.touchCooldown -= dt;
    if (this.agileT > 0) this.agileT -= dt;
    if (this.burstT > 0) this.burstT -= dt;
    if (this.tackleCooldown > 0) this.tackleCooldown -= dt;
    if (this.stunned > 0) this.stunned -= dt;
    this.animTime += dt;
    if (this.action) { this.action.t += dt; if (this.action.t >= this.action.duration) this.action = null; }
    const act = this.action;
    const before = { x: this.vel.x, z: this.vel.z };
    const sp = this.speed();

    if (act && BLOCKING.has(act.type)) {
      // Committed movement: lunges and slides carry their own momentum and decay with friction.
      const d = act.data?.dir as V2 | undefined;
      if (act.type === 'slide' && d) {
        const slideT = 0.75;
        if (act.t < slideT) { const s = act.data.speed as number; const v = Math.max(0, s - (7.5 / (act.data.slideFactor ?? 1)) * act.t); this.vel = v2.scale(d, v); }
        else this.vel = v2.scale(this.vel, Math.exp(-10 * dt));
      } else if (act.type === 'tackle' && d) {
        const lunge = act.t < 0.3 ? 4.2 : Math.max(0, 4.2 - (act.t - 0.3) * 16);
        this.vel = v2.lerp(this.vel, v2.scale(d, Math.max(lunge, 0)), 1 - Math.exp(-12 * dt));
      } else if (act.type === 'dive' && act.data?.vel) {
        // the push-off drives him up to launch speed; he carries it through the air, and the landing bleeds it off
        const arc = act.data.arc as DiveArc | undefined; const tp = arc?.tp ?? 0.08; const end = Math.max(act.data.flight ?? 0.3, arc?.tLand ?? 0);
        if (act.t < tp) { const u = act.t / tp; this.vel = v2.lerp(act.data.v0 ?? (act.data.v0 = { ...this.vel }), act.data.vel, u * u * (3 - 2 * u)); }
        else this.vel = v2.scale(act.data.vel, act.t < end ? 1 : Math.max(0, 1 - (act.t - end) / 0.28));
      } else if (act.type === 'header' && act.data?.contact && !act.data.done && !act.data.wall) {
        // rising to meet it: the body carries toward where the ball will be at the moment of contact
        const c = act.data.contact as { x: number; z: number }; const rem = Math.max(0.06, (act.data.tc ?? 0.2) - act.t);
        let want = { x: (c.x - this.pos.x) / rem, z: (c.z - this.pos.z) / rem }; const l = v2.len(want); if (l > 6) want = v2.scale(want, 6 / l);
        this.vel = v2.lerp(this.vel, want, 1 - Math.exp(-14 * dt));
      } else if (act.type === 'skill') {
        // a skill move: the body follows the move's path (set by the match each step)
        if (act.data?.vel) this.vel = act.data.vel;
      } else if (act.type === 'stumble') {
        this.vel = v2.scale(this.vel, Math.exp(-3 * dt));
      } else {
        this.vel = v2.scale(this.vel, Math.exp(-(act.type === 'header' ? 2 : 8) * dt));
      }
    } else if (act?.type === 'celebrate' && act.data?.slideV) {
      // a knee slide: carried on by its own momentum along the turf, slowing to a stop
      const v0 = act.data.slideV as V2; const s0 = v2.len(v0); const u = act.t - act.data.ft;
      this.vel = v2.scale(v0, Math.max(0, s0 - 4.2 * u) / Math.max(0.01, s0));
    } else {
      // Free running: accelerate toward the intended velocity with separate limits for speeding up,
      // braking and cornering, so sharp turns at pace need a plant and a slow-down.
      const m = this.intent.steer ?? this.intent.move; const ml = Math.min(1, v2.len(m));
      const tired = this.fatigue();
      let top = this.maxSpeed * speedMul * (this.intent.sprint || this.intent.boost ? 1 - 0.14 * tired : 0.7 * (1 - 0.06 * tired));
      if (this.hasBall) top *= 0.93;
      if (this.burstT > 0 && (this.intent.sprint || this.intent.boost)) top *= 1.12; // (after a knock-on: away after it)
      if (this.intent.jockey) top = Math.min(top, 3.4);
      if (act?.type === 'kick') top *= 0.45;
      if (this.stunned > 0) top *= 0.3;
      const desired = ml > 0.05 ? v2.scale(v2.norm(m), ml * top) : { x: 0, z: 0 };
      const dv = v2.sub(desired, this.vel);
      if (sp > 0.3) {
        const t = v2.scale(this.vel, 1 / sp);
        const dvt = v2.dot(dv, t); const dvn = v2.sub(dv, v2.scale(t, dvt));
        const cut = this.agileT > 0 ? 1 : 0; // planting to cut: a burst of grip
        const maxUp = grip * this.accel * (1 - 0.5 * Math.min(1, sp / this.maxSpeed)) * (1 + 0.4 * cut) * (1 - 0.18 * tired);
        const maxBrake = grip * (15 + 9 * cut);
        const maxLat = grip * (12 + this.agility * 7) * (this.intent.jockey ? 1.4 : 1) * (1 + 0.9 * cut);
        const at = Math.max(-maxBrake * dt, Math.min(maxUp * dt, dvt));
        const nl = v2.len(dvn); const an = nl > maxLat * dt ? v2.scale(dvn, (maxLat * dt) / nl) : dvn;
        this.vel = v2.add(this.vel, v2.add(v2.scale(t, at), an));
      } else {
        const l = v2.len(dv); const lim = grip * this.accel * dt;
        this.vel = l > lim ? v2.add(this.vel, v2.scale(dv, lim / l)) : desired;
      }
    }
    this.pos = v2.add(this.pos, v2.scale(this.vel, dt));

    // Facing: follow the run, or a requested facing; turn rate drops with speed.
    const face = this.intent.face;
    const nsp = this.speed();
    const want = act && BLOCKING.has(act.type) ? null : face && v2.len(face) > 0.01 ? v2.norm(face) : nsp > 0.4 ? v2.norm(this.vel) : null;
    const cur = Math.atan2(this.heading.z, this.heading.x);
    if (want) {
      let d = Math.atan2(want.z, want.x) - cur; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
      const rate = ((14 + this.agility * 10) / (1 + 0.17 * nsp)) * (this.agileT > 0 ? 1.8 : 1) * dt;
      const step = Math.abs(d) <= rate ? d : Math.sign(d) * rate;
      this.heading = v2.fromAngle(cur + step);
      this.turnRate += (step / dt - this.turnRate) * Math.min(1, dt * 10);
    } else this.turnRate *= Math.exp(-8 * dt);

    // Smoothed accelerations for body lean.
    const acc = v2.scale(v2.sub(this.vel, before), 1 / dt);
    const h = this.heading; const right = { x: -h.z, z: h.x };
    const k = Math.min(1, dt * 8);
    this.accelFwd += (v2.dot(acc, h) - this.accelFwd) * k;
    this.accelLat += (v2.dot(acc, right) - this.accelLat) * k;
    this.animPhase += nsp * dt * (this.intent.jockey ? 3.4 : 2.6);
  }
}
