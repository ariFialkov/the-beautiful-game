import * as THREE from 'three';
import { Rng } from '../../shared/rng';
import { skillFrame } from './skills';
import { B, Body, Pose, Rig, aimRotation, twoBone, worldColliders, sideSign, type Capsule, type Side } from './skeleton';
import { diveArc, type Agent } from './player';

/** Per-player movement personality, derived from the card id: no two players run quite the same. */
export interface Style { stride: number; cadence: number; armSwing: number; elbow: number; upright: number; swagger: number; toeOut: number; bounce: number; armWidth: number; scan: number; }
export function styleFor(id: string): Style {
  const r = new Rng(`style:${id}`);
  return { stride: r.range(0.92, 1.1), cadence: r.range(0.94, 1.06), armSwing: r.range(0.8, 1.2), elbow: r.range(0.85, 1.2), upright: r.range(-0.05, 0.05), swagger: r.range(0, 1), toeOut: r.range(0.05, 0.22), bounce: r.range(0.8, 1.2), armWidth: r.range(0.8, 1.3), scan: r.range(1.1, 2.2) };
}

const V = () => new THREE.Vector3();
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const ease = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const fwdOf = (yaw: number, out: THREE.Vector3) => out.set(Math.sin(yaw), 0, Math.cos(yaw));
const leftOf = (yaw: number, out: THREE.Vector3) => out.set(Math.cos(yaw), 0, -Math.sin(yaw));
const angDiff = (a: number, b: number) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };

class Foot {
  pos = V(); yaw = 0;       // planted ankle position (world) and foot yaw
  swing = false; from = V(); to = V(); fromYaw = 0; toYaw = 0; t = 0; dur = 0.3;
  stanceT = 0;               // seconds since landing
  late = 0; y0 = 0;          // coming down early (the stride changed under it): seconds left, and the height it's coming from
}
interface FootTarget { pos: THREE.Vector3; yaw: number; pitch: number; roll: number; toe: number; }
interface ArmTarget { x: number; y: number; z: number; elbow: number; ik: THREE.Vector3 | null; ikW: number; /** where the elbow points under IK (default: down, back and out) */ pole?: THREE.Vector3 | null; /** reach toward the target at full stretch, never folding short of it */ stretch?: boolean; }
interface Targets {
  pelvis: THREE.Vector3; pPitch: number; pRoll: number; pYaw: number;
  sPitch: number; sRoll: number; sYaw: number; headYaw: number; headPitch: number;
  foot: Record<Side, FootTarget>; arm: Record<Side, ArmTarget>;
}
const newTargets = (): Targets => ({
  pelvis: V(), pPitch: 0, pRoll: 0, pYaw: 0, sPitch: 0, sRoll: 0, sYaw: 0, headYaw: 0, headPitch: 0,
  foot: { L: { pos: V(), yaw: 0, pitch: 0, roll: 0, toe: 0 }, R: { pos: V(), yaw: 0, pitch: 0, roll: 0, toe: 0 } },
  arm: { L: { x: 0, y: 0, z: 0, elbow: 0, ik: null, ikW: 0 }, R: { x: 0, y: 0, z: 0, elbow: 0, ik: null, ikW: 0 } },
});

/** A celebration pose: the hips' drop (× height), pelvis pitch / roll, spine pitch / roll / twist, head pitch / yaw
 *  (radians; pitch forward is +, so the head thrown back is -), and the main and other arm as [raise (−3 straight up),
 *  out to the side, elbow bend, twist]. Mirrored for a left-sided player. */
interface CPose { drop: number; pp: number; pr: number; sp: number; sr: number; sy: number; hp: number; hy: number; M: number[]; O: number[] }
type CKey = Partial<CPose> & { t: number };
const HANG = [0.12, 0.22, 0.35, 0];
/** Ease between the keys either side of u (each key carries on what it doesn't change from the one before). */
function sampleCeleb(keys: CPose[] & { t?: never } | (CPose & { t: number })[], u: number): CPose {
  const ks = keys as (CPose & { t: number })[];
  let i = 0; while (i < ks.length - 1 && ks[i + 1].t <= u) i++;
  const a = ks[i], b = ks[Math.min(i + 1, ks.length - 1)];
  const w = b === a ? 0 : ease((u - a.t) / (b.t - a.t));
  const L = (p: number, q: number) => p + (q - p) * w;
  return { drop: L(a.drop, b.drop), pp: L(a.pp, b.pp), pr: L(a.pr, b.pr), sp: L(a.sp, b.sp), sr: L(a.sr, b.sr), sy: L(a.sy, b.sy), hp: L(a.hp, b.hp), hy: L(a.hy, b.hy),
    M: a.M.map((v, j) => L(v, b.M[j] ?? 0)), O: a.O.map((v, j) => L(v, b.O[j] ?? 0)) };
}
function celebKeys(keys: CKey[]): (CPose & { t: number })[] {
  let prev: CPose & { t: number } = { t: 0, drop: 0, pp: 0, pr: 0, sp: 0, sr: 0, sy: 0, hp: 0, hy: 0, M: HANG, O: HANG };
  return keys.map((k) => (prev = { ...prev, ...k, M: k.M ?? prev.M, O: k.O ?? prev.O }));
}
const FIST_UP = [-0.4, 1.4, 2.0, 0.6], ROAR_DOWN = [0.3, 0.35, 1.95], OPEN = [-0.3, 0.9, 0.3, -0.7], V_UP = [-2.6, 0.6, 0.15], SKY = [-2.95, 0.22, 0.04];
const BADGE = [-0.6, -0.2, 2.1, -0.5], BADGE_OFF = [-0.75, -0.25, 1.85, -0.5], EAR = [-0.6, 1.2, 2.65, 0.75];
/** Each celebration's moment, from the instant he arrives (seconds). */
const CELEB: Record<string, (CPose & { t: number })[]> = {
  // a double fist pump, down to the hips, crouched and roaring; then up, chest out, fists clenched; then arms open
  pump: celebKeys([
    { t: 0, drop: 0.08, sp: 0.15, hp: -0.1, M: [-1.35, 0.45, 2.3], O: [0.1, 0.45, 1.3] },
    { t: 0.22, drop: 0.1, sp: 0.4, hp: 0.05, M: ROAR_DOWN, O: [0.25, 0.5, 1.5] },
    { t: 0.42, drop: 0.07, sp: 0.28, M: [-1.2, 0.45, 2.3] },
    { t: 0.62, drop: 0.11, sp: 0.42, hp: 0.05, M: ROAR_DOWN },
    { t: 0.95, drop: 0.06, sp: -0.22, hp: -0.45, M: FIST_UP, O: FIST_UP },
    { t: 1.5, drop: 0.05, sp: -0.3, hp: -0.55, sr: 0.08, M: [-0.45, 1.45, 2.15, 0.65], O: [-0.35, 1.35, 1.95, 0.55] },
    { t: 1.95, drop: 0.03, sp: -0.12, hp: -0.25, sr: 0, M: OPEN, O: OPEN },
  ]),
  // the dip, the jump with a punch at the sky (see celebFeet for the legs), the landing, then arms up in a V
  leap: celebKeys([
    { t: 0, drop: 0.12, sp: 0.42, hp: 0.1, M: [0.55, 0.3, 0.7], O: [0.55, 0.3, 0.7] },
    { t: 0.2, drop: 0.1, sp: 0.1, hp: -0.2, M: [-2.0, 0.25, 1.2], O: [-0.9, 0.45, 1.3] },
    { t: 0.46, drop: 0, sp: -0.18, hp: -0.55, M: [-3.05, 0.1, 0.0], O: [-0.3, 0.7, 1.7] },
    { t: 0.74, drop: 0.14, sp: 0.32, hp: -0.1, M: [-1.6, 0.4, 2.0], O: [0.1, 0.5, 1.3] },
    { t: 1.0, drop: 0.05, sp: -0.2, hp: -0.5, M: V_UP, O: V_UP },
    { t: 1.6, drop: 0.04, sp: -0.28, hp: -0.55, M: FIST_UP, O: FIST_UP },
    { t: 2.0, drop: 0.03, sp: -0.1, hp: -0.25, M: OPEN, O: OPEN },
  ]),
  // on his knees and sliding: leaning back, arms flung wide and up, head back; then sat up, fists clenched, roaring
  slide: celebKeys([
    { t: 0, pp: -0.15, sp: -0.35, hp: -0.4, M: [-1.8, 1.15, 0.2], O: [-1.8, 1.15, 0.2] },
    { t: 0.5, pp: -0.25, sp: -0.62, hp: -0.6, M: [-2.35, 1.05, 0.12], O: [-2.35, 1.05, 0.12] },
    { t: 1.15, pp: -0.2, sp: -0.55, hp: -0.55, M: [-2.4, 0.95, 0.1], O: [-2.4, 0.95, 0.1] },
    { t: 1.5, pp: 0, sp: 0.05, hp: -0.35, M: FIST_UP, O: FIST_UP },
    { t: 1.72, sp: 0.3, hp: -0.1, M: ROAR_DOWN, O: ROAR_DOWN },
    { t: 1.95, sp: -0.15, hp: -0.5, M: FIST_UP, O: FIST_UP },
    { t: 2.3, sp: -0.05, hp: -0.3, M: OPEN, O: OPEN },
  ]),
  // the aeroplane comes in to land: arms still out, then both pointing up at the sky
  plane: celebKeys([
    { t: 0, sp: -0.1, sr: 0.12, hp: -0.2, M: [-0.1, 1.45, 0.1], O: [-0.1, 1.45, 0.1] },
    { t: 0.45, sp: -0.1, sr: -0.05, hp: -0.3, M: [-0.25, 1.5, 0.1], O: [-0.25, 1.5, 0.1] },
    { t: 0.95, sp: -0.22, sr: 0, hp: -0.6, M: SKY, O: SKY },
    { t: 1.7, sp: -0.25, hp: -0.65, M: [-2.85, 0.3, 0.1], O: [-2.85, 0.3, 0.1] },
    { t: 2.1, sp: -0.1, hp: -0.3, M: OPEN, O: OPEN },
  ]),
  // pointing up to the sky with both hands, looking up; a kiss of the fingers; pointing up again
  sky: celebKeys([
    { t: 0, drop: 0.03, sp: -0.05, hp: -0.3, M: [-2.2, 0.3, 0.6], O: [-1.6, 0.35, 0.8] },
    { t: 0.4, sp: -0.25, hp: -0.75, M: SKY, O: SKY },
    { t: 1.2, sp: -0.3, hp: -0.8, M: [-2.9, 0.28, 0.06], O: [-2.9, 0.28, 0.06] },
    { t: 1.45, sp: 0, hp: -0.1, M: [-1.55, -0.05, 2.55], O: [-0.5, 0.4, 1.0] },
    { t: 1.75, sp: -0.25, hp: -0.7, M: SKY, O: [-2.4, 0.4, 0.2] },
    { t: 2.2, sp: -0.1, hp: -0.3, M: OPEN, O: OPEN },
  ]),
  // a hand cupped to his ear at the fans, turned toward them, the other arm out: louder! then both arms waving them on
  ear: celebKeys([
    { t: 0, drop: 0.03, sy: 0.15, hy: 0.3, M: EAR, O: [-0.4, 1.1, 0.4] },
    { t: 0.35, drop: 0.05, sp: 0.12, pr: 0.06, sy: 0.4, hy: 0.7, hp: 0.05, M: [-0.65, 1.25, 2.7, 0.8], O: [-0.35, 1.25, 0.3] },
    { t: 1.1, drop: 0.05, sp: 0.15, pr: 0.08, sy: 0.45, hy: 0.75, M: [-0.65, 1.25, 2.7, 0.8], O: [-0.35, 1.25, 0.3] },
    { t: 1.4, drop: 0.05, sp: -0.15, pr: 0, sy: 0, hy: 0, hp: -0.35, M: [-2.3, 0.8, 1.3], O: [-2.3, 0.8, 1.3] },
    { t: 1.65, M: [-2.85, 0.6, 0.4], O: [-2.85, 0.6, 0.4] },
    { t: 1.9, M: [-2.3, 0.8, 1.3], O: [-2.3, 0.8, 1.3] },
    { t: 2.15, sp: -0.1, hp: -0.25, M: OPEN, O: OPEN },
  ]),
  // two thumps of the badge (his hand to his chest), pointing to the fans; then arms up
  badge: celebKeys([
    { t: 0, drop: 0.03, sp: 0.05, hp: -0.1, sy: -0.1, M: BADGE, O: [-1.35, 0.85, 0.12] },
    { t: 0.22, sp: -0.08, M: BADGE_OFF },
    { t: 0.4, sp: 0.05, M: BADGE },
    { t: 0.58, sp: -0.08, M: BADGE_OFF },
    { t: 0.8, sp: -0.15, hp: -0.4, M: BADGE },
    { t: 1.4, sp: -0.2, hp: -0.45, sy: 0, M: BADGE, O: [-1.5, 0.8, 0.1] },
    { t: 1.75, sp: -0.25, hp: -0.55, M: V_UP, O: V_UP },
    { t: 2.2, sp: -0.1, hp: -0.3, M: OPEN, O: OPEN },
  ]),
  // arms spread wide, chest out, soaking it up, turning slowly to take it in; then beckoning them on
  wide: celebKeys([
    { t: 0, drop: 0.02, sp: -0.1, hp: -0.2, M: [-0.35, 1.3, 0.3, -0.6], O: [-0.35, 1.3, 0.3, -0.6] },
    { t: 0.5, sp: -0.3, hp: -0.45, sy: 0.18, M: [-0.45, 1.4, 0.2, -0.8], O: [-0.45, 1.4, 0.2, -0.8] },
    { t: 1.2, sp: -0.32, hp: -0.45, sy: -0.18, M: [-0.45, 1.4, 0.2, -0.8], O: [-0.45, 1.4, 0.2, -0.8] },
    { t: 1.5, sp: -0.15, hp: -0.3, sy: 0, M: [-0.9, 1.35, 1.1], O: [-0.9, 1.35, 1.1] },
    { t: 1.7, M: [-0.4, 1.35, 0.4], O: [-0.4, 1.35, 0.4] },
    { t: 1.9, M: [-0.9, 1.35, 1.1], O: [-0.9, 1.35, 1.1] },
    { t: 2.2, M: OPEN, O: OPEN },
  ]),
};
/** The run away, before his moment: what the arms are doing at a sprint (undefined: the stride's own arm swing). */
const CELEB_RUN: Record<string, { M?: number[]; O?: number[]; swing?: number; hp?: number }> = {
  slide: { hp: -0.2 }, plane: {}, pump: { M: [-1.6, 0.25, 0.1], swing: 0.1, hp: -0.25 }, leap: { M: [-2.75, 0.2, 0.15], swing: 0.12, hp: -0.3 },
  sky: { M: [-2.8, 0.22, 0.08], O: [-2.8, 0.22, 0.08], swing: 0.08, hp: -0.4 }, ear: { M: EAR, hp: -0.15 },
  badge: { M: BADGE, swing: 0.04, hp: -0.2 }, wide: { M: [-0.4, 1.3, 0.3, -0.6], O: [-0.4, 1.3, 0.3, -0.6], swing: 0.06, hp: -0.25 },
};

/** Procedural motion for one player: a planted-foot running gait with balance, plus actions driven by IK targets.
 *  It runs inside the simulation so the colliders used for ball contact are exactly the limbs that are drawn. */
export class Motion {
  /** Feet put down so far (each a footstep, for the sound). */
  footfalls = 0;
  readonly body: Body; readonly rig: Rig; readonly style: Style;
  pose = new Pose(); prev = new Pose();
  private feet: Record<Side, Foot> = { L: new Foot(), R: new Foot() };
  private phase = 0; private gaitOn = false;
  private lastX = 0; private lastZ = 0; private inited = false;
  private headYaw = 0; private headPitch = 0; private scanT = 0; private time = 0;
  private bob = 0; private crouch = 0;
  private caps: Capsule[] = []; private capsDirty = true;
  private T = newTargets();
  /** When he last stopped (standing still, the idle comes in over a moment). */
  private stillSince = 0;
  // scratch
  private q1 = new THREE.Quaternion(); private q2 = new THREE.Quaternion(); private q3 = new THREE.Quaternion(); private qw = new THREE.Quaternion();
  private e = new THREE.Euler(); private v1 = V(); private v2 = V(); private v3 = V(); private v4 = V(); private v5 = V(); private v6 = V(); private v7 = V();
  private mid = V(); private end = V(); private pole = V();
  private sc = new THREE.Vector3(); private pp = V();
  // The body's own facing: it follows the player's heading at the rate hips can really turn, so a snap change of
  // direction is a turn, not a flip.
  private visYaw = 0;
  // The pose last shown, for the joint-speed limits (nothing in the body moves faster than a body can), and whether
  // the next pose is taken as it is (the first one, or after being placed somewhere new).
  private shown = new Pose(); private snap = true; private shownPelQ = new THREE.Quaternion(); private shownPelP = V();
  // Upper body as a damped spring on what the legs do to it (accelerating, braking, cutting, being bumped): weight
  // shifts carry through and settle. `brace` is the arms coming out for balance after a knock.
  private sw = { p: 0, r: 0, vp: 0, vr: 0 }; private brace = 0;
  private strafe = false;
  // A kick has the feet from its first moment until he comes down from it (then the stride picks up from there).
  private kickOf: object | null = null; private kickRel = false; private kickRelT = 0;
  /** (diagnostics: which limits shaped the last pose) */
  dbg = { lat: 0, fold: 0, lim: 0, reach: 0, drop: 0 };
  private qa = new THREE.Quaternion(); private qb = new THREE.Quaternion(); private va = V(); private vb = V(); private vc = V(); private vd = V();

  constructor(public agent: Agent) {
    this.body = new Body(agent.card.look.height / 1.8, agent.card.look.build);
    this.rig = new Rig(this.body); this.style = styleFor(agent.card.id);
  }

  /** World capsules for the current pose. */
  colliders(): Capsule[] { if (this.capsDirty) { worldColliders(this.rig, this.caps); this.capsDirty = false; } return this.caps; }
  ankle(side: Side, out = V()) { return this.rig.pos(side === 'L' ? B.footL : B.footR, out); }
  /** The striking surface of a foot (instep, slightly ahead of the ankle). */
  footPoint(side: Side, out = V()) { return this.rig.point(side === 'L' ? B.footL : B.footR, 0, -0.05 * this.body.h, 0.07 * this.body.h, out); }
  headPoint(out = V()) { return this.rig.point(B.head, 0, 0.11 * this.body.h, 0.02, out); }
  handPoint(side: Side, out = V()) { return this.rig.point(side === 'L' ? B.handL : B.handR, 0, -0.05 * this.body.h, 0, out); }

  private idealFoot(side: Side, x: number, z: number, yaw: number, width: number, out: THREE.Vector3) {
    leftOf(yaw, this.v6); return out.set(x + this.v6.x * sideSign(side) * width, this.body.ankleHeight, z + this.v6.z * sideSign(side) * width);
  }
  private reset(x: number, z: number, yaw: number) {
    for (const s of ['L', 'R'] as Side[]) { const f = this.feet[s]; this.idealFoot(s, x, z, yaw, 0.11 * this.body.h, f.pos); f.yaw = yaw + sideSign(s) * this.style.toeOut; f.swing = false; f.stanceT = 1; }
    this.gaitOn = false; this.inited = true; this.visYaw = yaw; this.snap = true;
  }
  /** A knock from another body (world direction of the push, and how hard in m/s): the upper body gives and recovers,
   *  the arms come out. The legs hold: these are athletes. */
  bump(nx: number, nz: number, hard: number) {
    const f = Math.sin(this.visYaw) * nx + Math.cos(this.visYaw) * nz, l = Math.cos(this.visYaw) * nx - Math.sin(this.visYaw) * nz;
    const k = Math.min(2.4, hard) * 1.1; this.sw.vp += f * k; this.sw.vr += -l * k; this.brace = Math.min(1, this.brace + Math.min(1, hard * 0.45));
  }

  /** Advance one simulation step. `ball` is the ball position (look target); actions carry their own IK targets in `action.data`. */
  update(dt: number, ball: { x: number; y: number; z: number }) {
    const a = this.agent; const h = this.body.h; const st = this.style;
    this.prev.copy(this.pose); this.time += dt;
    const x = a.pos.x, z = a.pos.z; const headYaw = Math.atan2(a.heading.x, a.heading.z);
    if (!this.inited || Math.hypot(x - this.lastX, z - this.lastZ) > 2) this.reset(x, z, headYaw);
    this.lastX = x; this.lastZ = z;
    { const d = angDiff(this.visYaw, headYaw); const lim = (Math.abs(d) > 2 ? 16 : 10.5) * dt; this.visYaw += clamp(d, -lim, lim); }
    const yaw = this.visYaw;
    const vx = a.vel.x, vz = a.vel.z; const sp = Math.hypot(vx, vz); const sf = clamp(sp / 9, 0, 1);
    const moveYaw = sp > 0.3 ? Math.atan2(vx, vz) : yaw;
    const act = a.action; const atype = act?.type;
    const jockey = !!a.intent.jockey && sp < 4.5;
    const carrying = a.hasBall;
    const T = this.T;

    /* ---------------- gait ---------------- */
    // Moving across or back from the way he faces: a shuffle - quick short steps on a wide base, feet under their own
    // hips - never one leg crossing far over the other.
    const offAxis = Math.abs(angDiff(moveYaw, yaw));
    this.strafe = sp > 0.5 && (this.strafe ? offAxis > 0.55 : offAxis > 0.85);
    const shuffle = jockey || this.strafe;
    const steps = (1.8 + 2.1 * sf) * st.cadence * (this.strafe && !jockey ? 1.3 : 1);        // steps per second (≈3.7 at a sprint)
    const cycleHz = steps / 2;
    const running = sp > 2.2;
    // Ground-contact fraction of the stride, from how far the body may travel over a planted foot (a leg's reach):
    // ~0.6 walking, ~0.3 jogging, ~0.17 sprinting (about a tenth of a second per contact).
    const travel = (this.strafe ? 0.5 : sp < 2.2 ? 0.85 : 0.78) * h;
    const duty = clamp((travel * steps) / (2 * Math.max(0.1, sp)), 0.16, 0.62);
    if (sp > 0.35 && !this.gaitOn) { this.gaitOn = true; for (const s of ['L', 'R'] as Side[]) this.feet[s].stanceT = 0; } // (a first step, not the end of one)
    else if (sp < 0.2 && !this.feet.L.swing && !this.feet.R.swing) this.gaitOn = false;
    const own = atype === 'kick' && !!act!.data?.special && act!.data.special !== 'trivela'; // (a skill strike drives the whole body itself)
    const acro = own && ['bicycle', 'scissor', 'scorpion'].includes(act!.data.special);
    const kick = atype === 'kick' && !act!.data?.throwIn && !act!.data?.keeperThrow && !own ? act! : null;
    if (kick && this.kickOf !== kick) {
      this.kickOf = kick; this.kickRel = false;
      for (const s of ['L', 'R'] as Side[]) { const f = this.feet[s]; if (!this.snap) { f.pos.copy(T.foot[s].pos); f.pos.y = Math.max(this.body.ankleHeight, f.pos.y); f.yaw = T.foot[s].yaw; } f.swing = false; }
    }
    if (!kick) this.kickOf = null;
    else if (!this.kickRel) {
      // He comes down from it onto the kicking foot: it's already on its way to the next step when the standing foot,
      // which the body has ridden over, leaves the ground.
      const ks: Side = kick.data?.side ?? 'R'; const pl: Side = ks === 'L' ? 'R' : 'L'; const tsK = kick.data?.strike ?? 0.17;
      const pfp = this.feet[pl].pos; const behind = -((pfp.x - x) * Math.sin(yaw) + (pfp.z - z) * Math.cos(yaw));
      const kd = kick.data?.kind; const big = kd === 'shoot' || kd === 'lob'; // (a pass is stepped out of; a shot is followed through)
      if (kick.t > tsK + (big ? 0.15 : 0.08) || (kick.t > tsK + 0.03 && (behind > 0.36 * h || Math.hypot(pfp.x - x, pfp.z - z) > 0.55 * h))) {
        this.kickRel = true; this.kickRelT = kick.t;
        this.feet[ks].pos.copy(T.foot[ks].pos); this.feet[ks].yaw = T.foot[ks].yaw; this.feet[pl].pos.y = this.body.ankleHeight; this.feet[pl].stanceT = 0.1;
        if (this.gaitOn) { const fpK = Math.max(duty + (1 - duty) * 0.3, Math.min(0.97, 0.9 * duty + 0.5)); this.phase = ks === 'L' ? fpK : (fpK + 0.5) % 1; }
      }
    }
    const kickHold = !!kick && !this.kickRel;
    const frozen = own || atype === 'skill' || atype === 'slide' || atype === 'dive' || atype === 'fallen' || atype === 'header' || (atype === 'celebrate' && (act!.data?.style === 2 || ((act!.data?.style === 'slide' || act!.data?.style === 'leap') && act!.data?.ft >= 0 && !(act!.data?.backT > 0.45))));
    // A planted foot the body has run away from (he sped up, or cut, after it was put down) comes off sooner: the
    // stride quickens rather than the leg being dragged.
    let hurry = 1;
    if (this.gaitOn && !frozen && !kickHold) for (const s of ['L', 'R'] as Side[]) {
      const f = this.feet[s]; if (f.swing) continue;
      const bx = f.pos.x - x, bz = f.pos.z - z; if (bx * vx + bz * vz > 0) continue;
      const over = Math.hypot(bx, bz) / (travel * 0.5 + 0.12 * h);
      if (over > 1.1) hurry = Math.max(hurry, Math.min(3.5, 1 + (over - 1.1) * 8));
    }
    if (this.gaitOn) this.phase = (this.phase + dt * cycleHz * hurry) % 1;
    const width = (jockey ? 0.2 : this.strafe ? 0.17 : atype === 'celebrate' ? 0.12 : a.isGK && sp < 1 ? 0.16 : lerp(0.11, 0.05, sf)) * h * a.card.look.build;
    const stanceDur = duty / Math.max(0.5, cycleHz);
    for (const s of ['L', 'R'] as Side[]) {
      const f = this.feet[s]; const other = this.feet[s === 'L' ? 'R' : 'L'];
      const fp = (this.phase + (s === 'R' ? 0.5 : 0)) % 1;
      if (frozen || kickHold) { f.swing = false; continue; }
      if (this.gaitOn) {
        const inSwing = fp >= duty;
        if (inSwing && !f.swing) { f.swing = true; f.from.copy(f.pos); f.fromYaw = f.yaw; f.t = 0; f.dur = (1 - duty) / cycleHz; f.late = 0; }
        if (inSwing && f.swing && f.late > 0) f.late = 0; // (the stride came back round to it: it carries on as a step)
        if (!inSwing && f.swing) {
          // Its time in the air is up. If it's there, it's down; if the stride changed under it (he braked, or cut) and
          // it's still on its way, it comes down from where it is as quickly as a foot can - it's never just put there.
          const cur = T.foot[s].pos; const gap = Math.hypot(f.to.x - cur.x, f.to.z - cur.z) + Math.max(0, cur.y - this.body.ankleHeight);
          if (f.late <= 0 && gap > 0.06 && !this.snap) { f.late = clamp(gap / 5, 0.04, 0.16); f.from.copy(cur); f.fromYaw = T.foot[s].yaw; f.y0 = Math.max(0, cur.y - this.body.ankleHeight); f.t = 0; f.dur = f.late; }
          else if (f.late <= 0 || f.t >= f.dur) { f.swing = false; f.late = 0; f.pos.copy(f.to); f.yaw = f.toYaw; f.stanceT = 0; this.footfalls++; }
        }
      } else if (!f.swing && !other.swing) {
        this.idealFoot(s, x, z, yaw, width, this.v1);
        if (Math.hypot(this.v1.x - f.pos.x, this.v1.z - f.pos.z) > 0.2 * h || Math.abs(angDiff(f.yaw, yaw)) > 0.75) { f.swing = true; f.from.copy(f.pos); f.fromYaw = f.yaw; f.t = 0; f.dur = 0.26; }
      }
      if (f.swing) {
        f.t += dt;
        // time to touchdown from the live gait phase (stays right while the cadence changes)
        const remain = this.gaitOn && f.late <= 0 ? (1 - fp) / Math.max(0.5, cycleHz) : Math.max(0, f.dur - f.t);
        if (this.gaitOn && f.late <= 0) f.dur = f.t + remain;
        // re-predict the landing spot so the foot goes where the body will be
        if (this.gaitOn) {
          const lead = remain + stanceDur * 0.5;
          leftOf(shuffle ? yaw : moveYaw, this.v2);
          f.to.set(x + vx * lead + this.v2.x * sideSign(s) * width, this.body.ankleHeight, z + vz * lead + this.v2.z * sideSign(s) * width);
          f.toYaw = (shuffle ? yaw : moveYaw) + sideSign(s) * st.toeOut * (1 + st.swagger * 0.4);
        } else {
          this.idealFoot(s, x, z, yaw, width, f.to); f.toYaw = yaw + sideSign(s) * st.toeOut;
          if (f.t >= f.dur) { f.swing = false; f.pos.copy(f.to); f.yaw = f.toYaw; f.stanceT = 0; this.footfalls++; }
        }
      } else f.stanceT += dt;
    }

    /* ---------------- locomotion targets ---------------- */
    // leg "forwardness" for arm swing and pelvis twist: +1 when that leg is out in front
    const legFwd = (s: Side) => {
      const f = this.feet[s];
      if (f.swing) return lerp(-1, 1, ease(f.t / Math.max(0.05, f.dur)));
      if (!this.gaitOn) return 0;
      return lerp(1, -1, clamp(f.stanceT / Math.max(0.05, stanceDur), 0, 1));
    };
    const fL = legFwd('L'), fR = legFwd('R');
    // pelvis height, bob and crouch
    const crouchT = (0.015 + 0.05 * sf) * h + (jockey ? 0.09 * h : 0) + (a.isGK && sp < 2 ? 0.1 * h : 0) + (carrying ? 0.02 * h : 0);
    this.crouch += (crouchT - this.crouch) * Math.min(1, dt * 8);
    const bobAmp = (running ? 0.012 + 0.032 * sf : 0.014) * h * st.bounce;
    const bobWave = Math.cos(4 * Math.PI * (this.phase - duty / 2));
    const bobT = this.gaitOn ? (running ? -bobAmp * bobWave : bobAmp * bobWave) : Math.sin(this.time * 2.2) * 0.004 * h;
    this.bob += (bobT - this.bob) * Math.min(1, dt * 20);
    const stanceSide: Side = this.feet.L.swing ? 'R' : 'L';
    const sway = (this.gaitOn ? (running ? 0.008 : 0.025) * (1 + st.swagger) : Math.sin(this.time * 0.9) * 0.012 * st.swagger) * h * sideSign(stanceSide);
    T.pelvis.set(sway, this.body.pelvisHeight - this.crouch + this.bob, 0);
    { const sw = this.sw; const w0 = 10, z0 = 0.6;
      // (a move that throws the body itself - a lunge, a dive, a fall - isn't also leant into: its own pose is the lean)
      const own = atype === 'tackle' || atype === 'slide' || atype === 'dive' || atype === 'fallen' || atype === 'stumble' || atype === 'header' ? 0.35 : 1;
      const tp = clamp(a.accelFwd * 0.018, -0.09, 0.14) * own, tr = clamp(a.accelLat * 0.03, -0.22, 0.22) * own;
      sw.vp += ((tp - sw.p) * w0 * w0 - 2 * z0 * w0 * sw.vp) * dt; sw.p = clamp(sw.p + sw.vp * dt, -0.2, 0.3);
      sw.vr += ((tr - sw.r) * w0 * w0 - 2 * z0 * w0 * sw.vr) * dt; sw.r = clamp(sw.r + sw.vr * dt, -0.3, 0.3);
      this.brace = Math.max(0, this.brace - dt * 1.6); }
    const lean = 0.04 + 0.11 * sf + this.sw.p + st.upright + (jockey ? 0.18 : 0) + (a.isGK && sp < 2 ? 0.2 : 0);
    const bank = this.sw.r;
    T.pPitch = lean * 0.35; T.pRoll = bank * 0.6 + (this.gaitOn ? 0.04 * sideSign(stanceSide) * (1 - sf) : 0);
    T.pYaw = -0.14 * (0.3 + sf) * (fL - fR) * 0.5 * (this.gaitOn ? 1 : 0) + (jockey ? 0 : 0);
    T.sPitch = lean * 0.65 + (carrying ? 0.07 : 0); T.sRoll = bank * 0.5 - (this.gaitOn ? 0.03 * st.swagger * sideSign(stanceSide) : 0);
    T.sYaw = 0.2 * (0.3 + sf) * (fL - fR) * 0.5 * (this.gaitOn ? 1 : 0) * (1 + st.swagger * 0.3);
    // feet
    for (const s of ['L', 'R'] as Side[]) {
      const f = this.feet[s]; const ft = T.foot[s];
      if (f.swing && !frozen) {
        const u = clamp(f.t / Math.max(0.05, f.dur), 0, 1); const e = ease(u);
        ft.pos.lerpVectors(f.from, f.to, e);
        const lift = (this.gaitOn ? 0.045 + 0.2 * sf : 0.06) * h * st.stride;
        ft.pos.y = this.body.ankleHeight + (f.late > 0 ? f.y0 * (1 - e) : lift * Math.sin(Math.PI * u)); // (down as it reaches its spot, not sliding the last of the way along the ground)
        // sprinting: the heel kicks up behind before the knee drives through
        // (the heel comes up toward the backside - the knee folds - rather than the whole leg trailing out behind)
        const recover = this.gaitOn && !shuffle && f.late <= 0 ? 0.3 * sf * sf * h * st.stride : 0; const k = Math.sin(Math.PI * Math.min(1, u / 0.62)) * 0.9;
        fwdOf(moveYaw, this.v1); ft.pos.addScaledVector(this.v1, -recover * 0.35 * k); ft.pos.y += recover * 1.05 * k;
        ft.yaw = f.fromYaw + angDiff(f.fromYaw, f.toYaw) * e; ft.pitch = lerp(-0.7 * sf - 0.15, 0.25 * sf, u) * (shuffle ? 0.3 : 1); ft.toe = 0;
      } else {
        ft.pos.copy(f.pos); ft.yaw = f.yaw; ft.pitch = 0; ft.toe = 0;
        if (this.gaitOn && !kickHold) {
          const k = clamp(f.stanceT / Math.max(0.05, stanceDur), 0, 1);
          const strike = clamp(1 - k / 0.2, 0, 1) * 0.18 * sf;          // heel strike: toe up
          const toeOff = clamp((k - 0.62) / 0.38, 0, 1) * (0.35 + sf);    // toe-off: heel up
          ft.pitch = strike - 0.75 * toeOff; ft.pos.y += 0.1 * h * toeOff; ft.toe = 0.6 * toeOff;
          fwdOf(ft.yaw, this.v1); ft.pos.addScaledVector(this.v1, 0.04 * h * toeOff);
        }
      }
      ft.roll = 0;
    }
    // arms
    const amp = (0.22 + 0.9 * sf) * st.armSwing * (this.gaitOn ? 1 : 0);
    for (const s of ['L', 'R'] as Side[]) {
      const ar = T.arm[s]; const sg = sideSign(s);
      ar.x = amp * (s === 'L' ? fL : fR) - (carrying ? 0.15 : 0);
      ar.z = sg * ((0.1 + 0.08 * sf) * st.armWidth + (carrying || jockey ? 0.3 : 0) + (a.isGK && sp < 2 ? 0.5 : 0));
      ar.y = -sg * 0.15 * sf; ar.elbow = (0.25 + 1.25 * sf) * st.elbow + (a.isGK && sp < 2 ? 0.7 : 0) + (jockey ? 0.4 : 0);
      // (arms carry their own weight: they trail the body's pitching, come away from it in a cut, out wide after a knock)
      ar.x += clamp(-this.sw.vp * 0.09, -0.35, 0.35); ar.z += sg * (Math.abs(this.sw.r) * 0.6 + this.brace * 0.55); ar.elbow += this.brace * 0.3;
      ar.ik = null; ar.ikW = 0; ar.pole = null; ar.stretch = false;
    }
    // Standing still (no step, nothing to do): relaxed and alive, never a mannequin. The weight shifts slowly from one
    // leg to the other (the hips drop on the free side, the shoulders answer), the chest rises and falls, the arms hang
    // a little away from him with a soft bend and drift with it, and the head looks about now and then. A player with
    // swagger stands with his hands on his hips (put there: on the hips, elbows out and back).
    if (!this.gaitOn && !act && sp < 0.3) {
      const tt = this.time, seed = (a.index + a.team * 11) * 1.37; const idle = clamp((tt - this.stillSince) / 0.6, 0, 1);
      const shift = Math.sin(tt * 0.55 + seed) * 0.7 + Math.sin(tt * 0.23 + seed * 2) * 0.3; // (-1 .. 1: which leg he's on)
      const breath = Math.sin(tt * 1.7 + seed);
      T.pelvis.x += shift * 0.022 * h * idle; T.pRoll += -shift * 0.045 * idle; T.sRoll += shift * 0.05 * idle;
      T.sPitch += breath * 0.018 * idle; T.pelvis.y += (breath * 0.003 - 0.008) * h * idle;
      this.headYaw += (Math.sin(tt * 0.31 + seed) * 0.45 + Math.sin(tt * 0.13 + seed * 3) * 0.25) * 0.02 * idle; // (a drift: the ball still pulls the eye back)
      fwdOf(yaw, this.v1); leftOf(yaw, this.v2);
      for (const s of ['L', 'R'] as Side[]) {
        const ar = T.arm[s]; const sg = sideSign(s);
        if (st.swagger > 0.7 && !a.isGK) {
          const px = x + this.v2.x * T.pelvis.x + this.v1.x * T.pelvis.z, pz = z + this.v2.z * T.pelvis.x + this.v1.z * T.pelvis.z;
          ar.ik = V().set(px + this.v2.x * sg * (this.body.hipHalf + 0.07 * h) + this.v1.x * 0.03 * h, T.pelvis.y + 0.04 * h, pz + this.v2.z * sg * (this.body.hipHalf + 0.07 * h) + this.v1.z * 0.03 * h);
          ar.ikW = idle; ar.pole = V().copy(this.v2).multiplyScalar(sg).addScaledVector(this.v1, -0.7).normalize();
        } else {
          ar.x = lerp(ar.x, -0.06 + breath * 0.03 + shift * sg * 0.04, idle); ar.z = lerp(ar.z, sg * (0.17 + Math.max(0, shift * sg) * 0.04), idle);
          ar.elbow = lerp(ar.elbow, 0.38 + breath * 0.04, idle); ar.y = lerp(ar.y, -sg * 0.12, idle);
        }
      }
    } else this.stillSince = this.time;
    // a throw-in: holding the ball up behind the head in both hands
    if (a.throwHold && atype !== 'kick') {
      for (const s of ['L', 'R'] as Side[]) { const ar = T.arm[s]; ar.x = -2.75; ar.z = sideSign(s) * 0.3; ar.y = 0; ar.elbow = 1.95; ar.ik = null; ar.ikW = 0; }
      T.sPitch -= 0.08;
    }
    // head: watch the ball, keep the eyes level; dribblers glance up to scan
    this.scanT += dt;
    let lookX = ball.x, lookY = ball.y, lookZ = ball.z;
    if (carrying && (this.scanT % st.scan) > st.scan - 0.45) { fwdOf(yaw, this.v1); lookX = x + this.v1.x * 20; lookY = 1.6; lookZ = z + this.v1.z * 20; }
    const dx = lookX - x, dz = lookZ - z; const dist = Math.max(0.5, Math.hypot(dx, dz));
    const wantYaw = clamp(angDiff(yaw, Math.atan2(dx, dz)), -1.2, 1.2);
    const wantPitch = clamp(Math.atan2(1.6 * h - lookY, dist) - (T.pPitch + T.sPitch) * 0.8, -0.5, 0.75);
    this.headYaw += (wantYaw - this.headYaw) * Math.min(1, dt * 7); this.headPitch += (wantPitch - this.headPitch) * Math.min(1, dt * 7);
    T.headYaw = this.headYaw; T.headPitch = this.headPitch;

    /* ---------------- actions ---------------- */
    if (act) this.applyAction(act, T, x, z, yaw, sp, dt);
    else if (a.isGK && !a.hasBall && sp < 2) { /* ready stance handled by crouch/arms above */ }

    // An action that has the feet (a slide, a dive, a jump, a fall) leaves them where it put them: he gets up and
    // steps off from there, not from where they were when it began.
    if (frozen && atype !== 'skill') for (const s of ['L', 'R'] as Side[]) { const f = this.feet[s]; f.pos.set(T.foot[s].pos.x, this.body.ankleHeight, T.foot[s].pos.z); f.yaw = T.foot[s].yaw; f.swing = false; f.stanceT = 0.2; }

    /* ---------------- solve ---------------- */
    this.solve(T, x, z, yaw, headYaw, dt);
  }

  /** Skill strikes. The acrobatic ones are leaps that meet the ball where it was planned (`contact`, at `strike`) and end
   *  on the floor, then he gets up: the overhead kick lies back in the air with the kicking leg coming up over him as
   *  the other one drops (the scissor of the legs); the scissor kick goes up sideways; the scorpion dives forward onto
   *  his hands with the heel whipping up over his back. The rabona's kicking leg wraps behind the standing one; the
   *  backheel steps over the ball and strikes it back with the heel; the turn is one touch across him. */
  private specialKick(act: NonNullable<Agent['action']>, T: Targets, x: number, z: number, yaw: number) {
    const h = this.body.h; const d = act.data; const t = act.t, dur = act.duration; const ts = Math.max(0.08, d.strike ?? 0.3);
    const side: Side = d.side ?? 'R'; const plant: Side = side === 'L' ? 'R' : 'L'; const sg = sideSign(side), sp_ = sideSign(plant);
    const fw = fwdOf(yaw, V()), lw = leftOf(yaw, V());
    const ankle = this.body.ankleHeight, PH = this.body.pelvisHeight;
    const c = V().set(d.contact.x, d.contact.y, d.contact.z);
    const W = (l: number, y: number, f: number) => V().set(x + lw.x * l + fw.x * f, y, z + lw.z * l + fw.z * f); // (his own frame: left, up, forward)
    const kf = T.foot[side], pf = T.foot[plant], ka = T.arm[side], pa = T.arm[plant];
    const e = ease(t / ts); const after = Math.max(0, t - ts);
    const up = clamp((t - (dur - 0.6)) / 0.6, 0, 1), upE = ease(up); // (getting back up, the last 0.6 s)
    const stand = (s: Side) => W(sideSign(s) * 0.12 * h, ankle, 0);
    const arms = (rx: number, rz: number, el: number, k = 1) => { for (const s of ['L', 'R'] as Side[]) { const ar = T.arm[s]; ar.x = lerp(ar.x, rx, k); ar.z = lerp(ar.z, sideSign(s) * rz, k); ar.elbow = lerp(ar.elbow, el, k); ar.ik = null; ar.ikW = 0; } };
    switch (d.special) {
      case 'bicycle': case 'scissor': {
        const over = d.special === 'bicycle';
        const peak = over ? Math.max(PH + 0.15 * h, c.y - 0.25 * h) : Math.max(PH * 0.95, c.y + 0.05 * h);
        const fall = clamp(after / (over ? 0.38 : 0.34), 0, 1); const low = 0.2 * h;
        const py = t < ts ? lerp(PH, peak, e) : up <= 0 ? lerp(peak, low, ease(fall)) : lerp(low, PH, upE);
        T.pelvis.y = py;
        const lay = t < ts ? e : up <= 0 ? 1 : 1 - upE; // (how far over he is)
        if (over) { T.pPitch = -1.5 * lay; T.sPitch = -0.3 * lay; T.headPitch = 0.45 * lay; }
        else { T.pRoll = -sp_ * 1.25 * lay; T.sRoll = -sp_ * 0.3 * lay; T.pYaw += -sg * 0.35 * lay; T.headPitch = 0.2 * lay; }
        // the kicking foot: up to the ball, through it and on over, then down along the ground with him
        const lying = over ? W(sg * 0.1 * h, ankle, 0.85 * h) : W(-sp_ * 0.15 * h, ankle, 0.75 * h);
        const thru = c.clone().addScaledVector(fw, over ? -0.25 * h : 0.15 * h).addScaledVector(lw, over ? 0 : sp_ * 0.35 * h); thru.y += (over ? 0.15 : 0.05) * h;
        let kp: THREE.Vector3;
        if (t < ts) kp = V().lerpVectors(stand(side), c, Math.pow(e, 1.4));
        else if (up <= 0) kp = fall < 0.3 ? V().lerpVectors(c, thru, fall / 0.3) : V().lerpVectors(thru, lying, ease((fall - 0.3) / 0.7));
        else kp = V().lerpVectors(lying, stand(side), upE);
        kf.pos.copy(kp); kf.pos.y = Math.max(ankle, kf.pos.y); kf.pitch = t < ts + 0.2 ? -0.7 : 0; kf.yaw = yaw + (over ? 0 : sg * 0.8 * lay);
        // the other leg goes up first and comes down as the kicking one goes through it
        const sw = Math.sin(Math.PI * clamp(t / (ts * 0.95), 0, 1));
        const pHigh = W(sp_ * 0.1 * h, Math.max(ankle, py + (over ? 0.25 : 0.1) * h), (over ? 0.45 : 0.35) * h);
        const pLie = over ? W(sp_ * 0.14 * h, ankle, 0.8 * h) : W(-sp_ * 0.05 * h, ankle, 0.65 * h);
        if (t < ts) pf.pos.copy(V().lerpVectors(stand(plant), pHigh, sw)); else if (up <= 0) pf.pos.copy(V().lerpVectors(stand(plant), pLie, ease(fall))); else pf.pos.copy(V().lerpVectors(pLie, stand(plant), upE));
        pf.pos.y = Math.max(ankle, pf.pos.y); pf.pitch = -0.4 * lay; pf.yaw = yaw;
        // arms out for balance in the air, down to break the fall, then pushing up
        if (t < ts) arms(-0.5, 1.35, 0.3, e); else if (up <= 0) arms(0.35, 0.85, 0.5, ease(fall)); else arms(0.1, 0.35, 0.4, upE);
        break;
      }
      case 'scorpion': {
        const fall = clamp(after / 0.35, 0, 1); const low = 0.3 * h;
        const py = t < ts ? lerp(PH, 0.72 * h, e) : up <= 0 ? lerp(0.72 * h, low, ease(fall)) : lerp(low, PH, upE);
        const lay = t < ts ? e : up <= 0 ? 1 : 1 - upE;
        T.pelvis.y = py; T.pelvis.z += 0.3 * h * lay; T.pPitch = 1.3 * lay; T.sPitch = 0.25 * lay; T.headPitch = -0.5 * lay; // (chest down, head up)
        // the heel whips up over his back to the ball behind him
        const back = W(sg * 0.08 * h, ankle, 0.6 * h);
        let kp: THREE.Vector3;
        if (t < ts) kp = V().lerpVectors(stand(side), c, Math.pow(e, 1.3));
        else if (up <= 0) kp = V().lerpVectors(c, back, ease(fall));
        else kp = V().lerpVectors(back, stand(side), upE);
        kf.pos.copy(kp); kf.pos.y = Math.max(ankle, kf.pos.y); kf.pitch = 1.2 * lay; kf.yaw = yaw;
        pf.pos.copy(up > 0 ? V().lerpVectors(W(sp_ * 0.12 * h, ankle, 0.55 * h), stand(plant), upE) : V().lerpVectors(stand(plant), W(sp_ * 0.12 * h, ankle, 0.55 * h), ease(fall))); pf.pitch = 0.6 * lay; pf.yaw = yaw;
        // hands to the ground ahead of him to take his weight
        const hk = t < ts ? e : up <= 0 ? 1 : 1 - upE;
        for (const s of ['L', 'R'] as Side[]) { const ar = T.arm[s]; ar.ik = W(sideSign(s) * 0.24 * h, 0.06, 0.75 * h); ar.ikW = hk; ar.x = lerp(ar.x, -1.2, hk); ar.z = lerp(ar.z, sideSign(s) * 0.3, hk); ar.elbow = lerp(ar.elbow, 0.3, hk); }
        break;
      }
      case 'rabona': {
        // standing foot planted on the kicking side of the ball; the kicking leg wraps round behind it and strikes across
        const plantPos = c.clone().addScaledVector(lw, sg * 0.22 * h).addScaledVector(fw, 0.06 * h); plantPos.y = ankle;
        pf.pos.lerpVectors(pf.pos, plantPos, ease(t / (ts * 0.6))); pf.yaw = yaw;
        const behind = plantPos.clone().addScaledVector(fw, -0.3 * h).addScaledVector(lw, -sg * 0.05 * h); behind.y = 0.3 * h;
        const hit = c.clone().addScaledVector(lw, sg * 0.06 * h); hit.y = Math.max(ankle, c.y);
        const dir = V().set(d.dir.x, 0, d.dir.z).normalize(); const follow = c.clone().addScaledVector(dir, 0.3 * h); follow.y = 0.25 * h;
        const ta = ts * 0.55;
        kf.pos.copy(t < ta ? V().lerpVectors(stand(side), behind, ease(t / ta)) : t < ts ? V().lerpVectors(behind, hit, Math.pow((t - ta) / (ts - ta), 1.4)) : V().lerpVectors(follow, stand(side), ease((t - ts - 0.15) / 0.25)).lerp(follow, t < ts + 0.15 ? 1 - ease(after / 0.15) : 0));
        kf.pos.y = Math.max(ankle, kf.pos.y); kf.yaw = yaw - sg * 0.6; kf.pitch = -0.3;
        const tw = Math.sin(Math.PI * clamp(t / dur, 0, 1));
        T.pYaw += sg * 0.45 * tw; T.sYaw -= sg * 0.3 * tw; T.sRoll = -sp_ * 0.2 * tw; T.pelvis.y -= 0.05 * h * tw;
        pa.x = lerp(pa.x, -0.4, tw); pa.z = lerp(pa.z, sp_ * 1.0, tw); ka.x = lerp(ka.x, 0.4, tw); ka.z = lerp(ka.z, sg * 0.5, tw);
        break;
      }
      case 'backheel': {
        // standing foot beside the ball, the kicking foot steps over it and strikes it back with the heel
        const plantPos = c.clone().addScaledVector(lw, sp_ * 0.2 * h).addScaledVector(fw, 0.08 * h); plantPos.y = ankle;
        pf.pos.lerpVectors(pf.pos, plantPos, ease(t / (ts * 0.6))); pf.yaw = yaw;
        const overB = c.clone().addScaledVector(fw, 0.22 * h); overB.y = 0.22 * h;
        const hit = c.clone().addScaledVector(fw, 0.06 * h); hit.y = Math.max(ankle, c.y);
        const dir = V().set(d.dir.x, 0, d.dir.z).normalize(); const follow = c.clone().addScaledVector(dir, 0.22 * h); follow.y = 0.18 * h;
        const ta = ts * 0.6;
        kf.pos.copy(t < ta ? V().lerpVectors(stand(side), overB, ease(t / ta)) : t < ts ? V().lerpVectors(overB, hit, (t - ta) / (ts - ta)) : t < ts + 0.12 ? V().lerpVectors(hit, follow, ease(after / 0.12)) : V().lerpVectors(follow, stand(side), ease((after - 0.12) / 0.2)));
        kf.pos.y = Math.max(ankle, kf.pos.y); kf.pitch = 0.55 * Math.sin(Math.PI * clamp(t / dur, 0, 1)); kf.yaw = yaw;
        T.sPitch += 0.15 * Math.sin(Math.PI * clamp(t / dur, 0, 1));
        break;
      }
      case 'turn': default: {
        // one touch across him with the inside of the foot, turning him the way it's going
        const dir = V().set(d.dir.x, 0, d.dir.z).normalize(); const to = c.clone().addScaledVector(dir, 0.25 * h); to.y = ankle;
        kf.pos.copy(t < ts ? V().lerpVectors(stand(side), c, ease(t / ts)) : V().lerpVectors(c, to, ease(after / Math.max(0.05, dur - ts))));
        kf.pos.y = Math.max(ankle, kf.pos.y); kf.yaw = Math.atan2(dir.x, dir.z) + sg * 1.0;
        T.pelvis.y -= 0.04 * h * Math.sin(Math.PI * clamp(t / dur, 0, 1));
        break;
      }
    }
  }

  private applyAction(act: NonNullable<Agent['action']>, T: Targets, x: number, z: number, yaw: number, sp: number, dt: number) {
    const h = this.body.h; const d = act.data ?? {}; const t = act.t, dur = act.duration;
    const fw = fwdOf(yaw, this.v3), lw = leftOf(yaw, this.v4);
    const fadeOut = (start: number) => 1 - ease((t - start) / Math.max(0.01, dur - start));
    const contact = d.contact as { x: number; y: number; z: number } | undefined;
    switch (act.type) {
      case 'kick': {
        if (d.throwIn) {
          // the throw: lean back with the ball cocked behind the head, then heave it with both arms, releasing at the top
          const ts = d.strike ?? 0.42; const wind = ease(t / (ts * 0.55)); const heave = t < ts * 0.55 ? 0 : ease((t - ts * 0.55) / (ts * 0.45)); const follow = t > ts ? ease((t - ts) / 0.25) : 0;
          for (const s of ['L', 'R'] as Side[]) {
            const ar = T.arm[s]; ar.z = sideSign(s) * 0.3; ar.y = 0; ar.ik = null; ar.ikW = 0;
            // (let go with the arms still up over the head, then they come on through and down)
            ar.x = lerp(lerp(-2.75, -3.0, wind), -2.3, heave) + 1.25 * follow; ar.elbow = lerp(lerp(1.95, 2.35, wind), 0.35, heave);
          }
          T.sPitch += lerp(lerp(-0.08, -0.45, wind), 0.14, heave) + 0.2 * follow; T.pPitch += lerp(-0.12 * wind, 0.06, heave) + 0.05 * follow;
          T.pelvis.y -= 0.04 * h * wind; // (knees give a little in the wind-up)
          break;
        }
        if (d.keeperThrow) {
          // a keeper's throw: an underarm bowl along the floor, or an overarm sling over the top
          const k = clamp(t / Math.max(0.05, dur), 0, 1); const ts = d.strike ?? 0.2; const sw = t < ts ? ease(t / ts) : 1;
          const arm = T.arm[d.side === 'L' ? 'L' : 'R'];
          if (d.keeperThrow === 'roll') { arm.x = lerp(0.9, -1.1, sw); arm.z = sideSign(d.side === 'L' ? 'L' : 'R') * 0.2; arm.elbow = 0.25; T.pelvis.y -= 0.18 * h * Math.sin(Math.PI * k); T.sPitch = lerp(T.sPitch, 0.55, Math.sin(Math.PI * k)); }
          else { arm.x = lerp(-0.2, -3.0, sw) + (t > ts ? (t - ts) * 4 : 0); arm.z = sideSign(d.side === 'L' ? 'L' : 'R') * lerp(0.9, 0.3, sw); arm.elbow = lerp(1.6, 0.1, sw); T.sPitch = lerp(T.sPitch, lerp(-0.25, 0.3, sw), 0.8); }
          break;
        }
        if (d.special && d.special !== 'trivela') { this.specialKick(act, T, x, z, yaw); break; }
        const side: Side = d.side ?? 'R'; const plant: Side = side === 'L' ? 'R' : 'L'; const sg = sideSign(side), sp_ = sideSign(plant);
        const dir = d.dir ? this.v1.set(d.dir.x, 0, d.dir.z).normalize() : this.v1.copy(fw);
        const triv = d.special === 'trivela'; // (struck with the outside of the boot: the foot turned in, the swing across)
        const left = this.v2.set(dir.z, 0, -dir.x); // left of the kick direction
        const ts = d.strike ?? 0.17; const shot = d.kind === 'shoot'; const lob = d.kind === 'lob'; const thru = d.kind === 'through'; const side_ = d.kind === 'pass' || thru;
        const ag = this.agent; const hipHalf = this.body.hipHalf; const ankleH = this.body.ankleHeight;
        // The feet are the kick's until he comes down from it; the rest of the body goes into it and out of it gradually.
        const w = this.kickRel ? 1 - ease((t - this.kickRelT) / Math.max(0.08, dur - this.kickRelT)) : 1;
        const wb = Math.min(ease(t / 0.1), fadeOut(ts + (shot || lob ? 0.15 : 0.08)));
        // where the body will be at the strike, and the hips going to the ball: the kicking hip a short step behind it
        const lead = Math.max(0, ts - t); const bx = x + ag.vel.x * lead, bz = z + ag.vel.z * lead;
        const c = contact && !d.held ? this.v5.set(contact.x, contact.y, contact.z) : this.v5.set(bx + dir.x * 0.42 * h + lw.x * sg * hipHalf, d.held ? Math.min(contact?.y ?? 0.4, 0.5 * h) : 0.11, bz + dir.z * 0.42 * h + lw.z * sg * hipHalf);
        const shift = this.v7.set(c.x - dir.x * 0.2 * h - (bx + lw.x * sg * hipHalf), 0, c.z - dir.z * 0.2 * h - (bz + lw.z * sg * hipHalf));
        { const l = shift.length(); const max = 0.2 * h; if (l > max) shift.multiplyScalar(max / l); }
        const ws = t < ts ? ease(t / (ts * 0.85)) : 1 - ease((t - ts) / 0.22);
        T.pelvis.x += shift.dot(lw) * ws; T.pelvis.z += shift.dot(fw) * ws;
        // how big a swing there's time for (a stab at a ball arriving first time is all knee)
        const amp = clamp((ts - 0.05) / 0.13, 0.25, 1);
        // standing foot: a step to beside the ball - no further than its own hip lets it stand
        const pf = T.foot[plant]; const plantPos = this.v6.copy(c).addScaledVector(dir, -0.12 * h).addScaledVector(left, sp_ * 0.23 * h);
        { const hx = bx + shift.x + lw.x * sp_ * hipHalf, hz = bz + shift.z + lw.z * sp_ * hipHalf; const dx = plantPos.x - hx, dz = plantPos.z - hz; const l = Math.hypot(dx, dz); const max = 0.4 * h;
          if (l > max) { plantPos.x = hx + dx * max / l; plantPos.z = hz + dz * max / l; } }
        plantPos.y = ankleH;
        { const tp = ts * 0.6; const u = clamp(t / tp, 0, 1); const far = Math.hypot(plantPos.x - pf.pos.x, plantPos.z - pf.pos.z);
          const tgt = V().lerpVectors(pf.pos, plantPos, ease(u)); tgt.y += Math.sin(Math.PI * u) * Math.min(0.08 * h, far * 0.4);
          const pyaw = pf.yaw + angDiff(pf.yaw, Math.atan2(dir.x, dir.z)) * ease(u);
          if (!this.kickRel && u >= 1) { const f = this.feet[plant]; f.pos.copy(plantPos); f.yaw = pyaw; } // (it's down: he steps off from here)
          pf.pos.lerp(tgt, w); pf.yaw = lerp(pf.yaw, pyaw, w); pf.pitch *= 1 - w; }
        // kicking foot: drawn back behind its own hip with the knee folded, whipped through the ball, and on through
        const kf = T.foot[side];
        const gx = x + shift.x * ws + lw.x * sg * hipHalf, gz = z + shift.z * ws + lw.z * sg * hipHalf; // under the kicking hip
        const bd = V().copy(dir); if (dir.dot(fw) > -0.2) bd.addScaledVector(fw, 0.8).normalize(); // (the leg draws back the way the hips face)
        const back = this.pp.set(gx, 0, gz).addScaledVector(bd, -(shot ? 0.44 : lob ? 0.4 : thru ? 0.36 : 0.32) * amp * h).addScaledVector(left, sg * 0.04 * h);
        back.y = lerp(0.14, shot ? 0.5 : lob ? 0.4 : thru ? 0.28 : 0.22, amp) * h;
        const hit = V().copy(c).addScaledVector(dir, -0.1 * h).addScaledVector(left, sg * (triv ? -0.07 : side_ ? 0.13 : 0.03) * h); hit.y = Math.max(ankleH, c.y - 0.01);
        const follow = V().copy(c).addScaledVector(dir, (shot ? 0.5 : lob ? 0.42 : 0.3) * h); follow.y = (shot ? 0.5 : lob ? 0.5 : thru ? 0.24 : 0.2) * h;
        { const along = (follow.x - gx) * dir.x + (follow.z - gz) * dir.z; const max = 0.72 * h; if (along > max) follow.addScaledVector(dir, max - along); }
        const ta = ts * 0.55;
        let p: THREE.Vector3;
        if (t < ta) p = V().lerpVectors(kf.pos, back, ease(t / ta));
        else if (t < ts) p = V().lerpVectors(back, hit, Math.pow((t - ta) / (ts - ta), 1.5));
        else p = V().lerpVectors(hit, follow, ease((t - ts) / (shot || lob ? 0.16 : 0.1)));
        p.y = Math.max(ankleH, p.y);
        kf.pos.lerp(p, w);
        const kyaw = Math.atan2(dir.x, dir.z) + (triv ? -sg * 0.9 : side_ ? sg * 1.1 : 0); const ky = ease(t / ta);
        kf.yaw = lerp(kf.yaw, kf.yaw + angDiff(kf.yaw, kyaw) * ky, w); kf.pitch = lerp(kf.pitch, lerp(kf.pitch, side_ ? -0.1 : -0.8, ky), w);
        // hips open as the leg draws back and close through the ball, the shoulders turning against them; lean over a
        // driven ball, back for a lob
        const open = t < ta ? Math.sin(Math.PI / 2 * t / ta) : lerp(1, -1, ease((t - ta) / (ts + 0.12 - ta)));
        const ky_ = sg * 0.3 * (0.4 + 0.6 * amp) * open * wb;
        T.pYaw += ky_; T.sYaw -= ky_ * 0.9;
        T.pelvis.y -= (0.03 + 0.04 * amp) * h * wb;
        T.sPitch = lerp(T.sPitch, lob ? -0.12 : shot ? 0.2 : 0.12, wb); T.sRoll = lerp(T.sRoll, sp_ * -0.16, wb);
        const pa = T.arm[plant], ka = T.arm[side];
        // (the arm on the standing side comes out and across for balance, the other goes back - as far as the swing is big)
        const reach = shot || lob ? 1 : 0.35 + 0.3 * amp;
        pa.x = lerp(pa.x, -0.5 * reach, wb); pa.z = lerp(pa.z, sp_ * (0.3 + 0.8 * reach), wb); pa.elbow = lerp(pa.elbow, 0.5, wb);
        ka.x = lerp(ka.x, 0.55 * reach, wb); ka.z = lerp(ka.z, sg * (0.25 + 0.3 * reach), wb);
        break;
      }
      case 'touch': case 'trap': {
        if (!contact) break;
        const side: Side = d.side ?? 'R'; const sg = sideSign(side);
        const tc = d.tc ?? 0.09; const w = t < tc ? ease(t / tc) : 1 - ease((t - tc) / Math.max(0.05, dur - tc));
        const f = T.foot[side]; const c = this.v5.set(contact.x, contact.y, contact.z);
        const mv = sp > 0.3 ? this.v1.set(this.agent.vel.x, 0, this.agent.vel.z).normalize() : this.v1.copy(fw);
        const part = d.part ?? 'foot';
        if (part === 'hands') {
          for (const s2 of ['L', 'R'] as Side[]) { const ar = T.arm[s2]; ar.ik = V().set(c.x + lw.x * sideSign(s2) * 0.1, c.y, c.z + lw.z * sideSign(s2) * 0.1); ar.ikW = w; }
          // (down behind a low one; up on his toes, then off the ground, for one over his head)
          const hop = clamp(c.y - 1.9 * h, 0, 0.45);
          T.sPitch = lerp(T.sPitch, c.y < 0.6 ? 0.6 : c.y > 1.7 ? -0.08 : 0.15, w); T.pelvis.y += (hop - (c.y < 0.6 ? 0.25 * h : 0)) * w;
          if (hop > 0) for (const s2 of ['L', 'R'] as Side[]) { T.foot[s2].pos.y += Math.max(0, hop - 0.08) * w; T.foot[s2].pitch = lerp(T.foot[s2].pitch, -0.6, w); T.arm[s2].stretch = true; }
          break;
        }
        if (part === 'chest') { T.sPitch = lerp(T.sPitch, -0.35, w); T.arm.L.z += 0.8 * w; T.arm.R.z -= 0.8 * w; T.headPitch = lerp(T.headPitch, 0.5, w); break; }
        if (part === 'thigh') { const hip = this.v6.set(x, 0, z).addScaledVector(lw, sg * 0.1 * h).addScaledVector(fw, 0.28 * h); hip.y = 0.62 * h; f.pos.lerp(hip, w); f.pitch = lerp(f.pitch, -0.6, w); break; }
        // inside of the foot to the ball
        const tgt = this.v6.copy(c).addScaledVector(mv, -0.09 * h).addScaledVector(lw, sg * 0.06 * h);
        tgt.y = Math.max(this.body.ankleHeight, c.y - 0.02);
        f.pos.lerp(tgt, w); f.yaw = lerp(f.yaw, Math.atan2(mv.x, mv.z) + sg * 0.7, w); f.pitch = lerp(f.pitch, act.type === 'trap' ? 0.25 : 0, w);
        T.sPitch += 0.08 * w; T.headPitch = lerp(T.headPitch, 0.6, w * 0.6);
        break;
      }
      case 'tackle': {
        // a standing tackle: a long lunging step at the ball off a bent standing leg, hips going with it
        const side: Side = d.side ?? 'R'; const sg = sideSign(side);
        const lunge = t < 0.32 ? ease(t / 0.32) : fadeOut(0.42);
        const f = T.foot[side];
        const tgt = contact ? this.v5.set(contact.x, Math.max(this.body.ankleHeight, contact.y - 0.03), contact.z) : this.v5.set(x + fw.x * 0.9 * h, this.body.ankleHeight, z + fw.z * 0.9 * h);
        // (the foot goes where a lunge can put it: out in front of that hip, within a stride - not behind him or across)
        { const rx = tgt.x - x, rz = tgt.z - z; let fo = rx * fw.x + rz * fw.z, la = (rx * lw.x + rz * lw.z) * sg;
          fo = clamp(fo, 0.4 * h, 1.05 * h); la = clamp(la, -0.12 * h, 0.5 * h);
          tgt.x = x + fw.x * fo + lw.x * la * sg; tgt.z = z + fw.z * fo + lw.z * la * sg; tgt.y = Math.min(tgt.y, 0.3 * h);
          T.pelvis.z += Math.max(0, fo - 0.45 * h) * 0.62 * lunge; T.pelvis.x += la * sg * 0.3 * lunge; }
        f.pos.lerp(tgt, lunge); f.yaw = lerp(f.yaw, yaw + sg * 0.5, lunge); f.pitch = lerp(f.pitch, 0.1, lunge);
        T.pelvis.y -= 0.17 * h * lunge; T.sPitch = lerp(T.sPitch, 0.26, lunge); T.pPitch = lerp(T.pPitch, 0.2, lunge); T.pYaw += -sg * 0.2 * lunge; T.sYaw += sg * 0.15 * lunge;
        T.arm.L.z = lerp(T.arm.L.z, 0.9, lunge); T.arm.R.z = lerp(T.arm.R.z, -0.9, lunge); T.arm[side].x = lerp(T.arm[side].x, 0.4, lunge);
        break;
      }
      case 'slide': {
        // a slide tackle: down on the hip and the outside of the trailing leg, leading leg long along the ground at
        // the ball, trailing leg folded with its knee up, one hand down behind
        const side: Side = d.side ?? 'R'; const sg = sideSign(side);
        const down = ease(t / 0.2); const up = t > 0.75 ? ease((t - 0.75) / Math.max(0.1, dur - 0.75)) : 0; const k = down * (1 - up);
        T.pelvis.y = lerp(T.pelvis.y, 0.25 * h, k); T.pelvis.z -= 0.12 * h * k;
        T.pPitch = lerp(T.pPitch, -0.6, k); T.pRoll = lerp(T.pRoll, -sg * 0.22, k); T.sPitch = lerp(T.sPitch, 0.3, k); T.headPitch = lerp(T.headPitch, 0.3, k);
        const lead = T.foot[side], trail = T.foot[side === 'L' ? 'R' : 'L'];
        const ahead = this.v5.set(x + fw.x * 0.78 * h + lw.x * sg * 0.1 * h, this.body.ankleHeight + 0.02 * h, z + fw.z * 0.78 * h + lw.z * sg * 0.1 * h);
        if (contact) { // (he reaches for the ball as far as the leg goes from where he's sliding)
          const rx = contact.x - x, rz = contact.z - z; const fo = clamp(rx * fw.x + rz * fw.z, 0.6 * h, 0.82 * h), la = clamp((rx * lw.x + rz * lw.z) * sg, -0.1 * h, 0.35 * h);
          ahead.x = x + fw.x * fo + lw.x * la * sg; ahead.z = z + fw.z * fo + lw.z * la * sg;
        }
        lead.pos.lerp(ahead, k); lead.pitch = lerp(lead.pitch, 0.3, k); lead.yaw = lerp(lead.yaw, yaw + sg * 0.3, k);
        const under = this.v6.set(x + fw.x * 0.36 * h - lw.x * sg * 0.16 * h, this.body.ankleHeight, z + fw.z * 0.36 * h - lw.z * sg * 0.16 * h);
        trail.pos.lerp(under, k); trail.pitch = lerp(trail.pitch, -0.2, k); trail.yaw = lerp(trail.yaw, yaw - sg * 0.25, k);
        const arm = T.arm[side === 'L' ? 'R' : 'L']; arm.ik = V().set(x - fw.x * 0.42 * h - lw.x * sg * 0.3 * h, 0.05, z - fw.z * 0.42 * h - lw.z * sg * 0.3 * h); arm.ikW = k;
        T.arm[side].x = lerp(T.arm[side].x, -0.8, k); T.arm[side].z = lerp(T.arm[side].z, sg * 0.9, k);
        break;
      }
      case 'skill': {
        // the move's own keys for both feet, the lean and the crouch, blended in and out of the run so moves flow
        const u = clamp(t / Math.max(0.05, dur), 0, 1); const fr = skillFrame(d, u);
        const w = Math.min(ease(t / 0.09), ease((dur - t) / 0.1));
        const sS: Side = d.side > 0 ? 'R' : 'L', sO: Side = d.side > 0 ? 'L' : 'R';
        for (const [s, fp] of [[sS, fr.footS], [sO, fr.footO]] as const) {
          const foot = this.feet[s]; const tgt = this.v6.set(fp.x, this.body.ankleHeight + fp.y, fp.z);
          foot.pos.lerp(tgt, Math.max(w, 0.35)); foot.yaw = yaw + sideSign(s) * 0.15; foot.stanceT = 0;
          T.foot[s].pos.copy(foot.pos); T.foot[s].yaw = foot.yaw; T.foot[s].pitch = fp.y > 0.14 ? -0.25 : fp.y > 0.04 ? 0.2 : 0;
        }
        T.pRoll += fr.roll * 0.55 * w; T.sRoll += fr.roll * 0.35 * w; T.pelvis.y -= fr.crouch * w; T.sPitch += fr.pitch * w; T.pPitch += 0.06 * w;
        for (const s of ['L', 'R'] as Side[]) { const ar = T.arm[s]; ar.z = lerp(ar.z, sideSign(s) * (0.5 + 0.5 * Math.abs(fr.roll)), w); ar.x = lerp(ar.x, -0.35 + 0.25 * Math.sin(this.time * 7 + (s === 'L' ? 0 : Math.PI)), w); ar.elbow = lerp(ar.elbow, 0.55, w); }
        T.headPitch = lerp(T.headPitch, 0.35, 0.6 * w); // eyes on the ball
        break;
      }
      case 'header': {
        const j = Math.sin(Math.PI * clamp(t / dur, 0, 1));
        if (d.wall) {
          // a free-kick wall jumping together: straight up, arms tucked in front, chin down
          T.pelvis.y += 0.17 * h * j;
          for (const s of ['L', 'R'] as Side[]) { const f = T.foot[s]; f.pos.set(x + lw.x * sideSign(s) * 0.1 * h, T.pelvis.y - 0.6 * h, z + lw.z * sideSign(s) * 0.1 * h); f.pitch = -0.5 * j; }
          T.arm.L.x = -0.35; T.arm.R.x = -0.35; T.arm.L.z = 0.15; T.arm.R.z = -0.15; T.arm.L.elbow = T.arm.R.elbow = 1.4; T.arm.L.ik = T.arm.R.ik = null;
          T.headPitch = lerp(T.headPitch, 0.35, 0.8);
          break;
        }
        const lift = typeof d.jump === 'number' ? d.jump * j : 0.38 * h * j; // (as high as the ball needs)
        T.pelvis.y += lift;
        for (const s of ['L', 'R'] as Side[]) { const f = T.foot[s]; f.pos.set(x - fw.x * 0.12 * h + lw.x * sideSign(s) * 0.12 * h, Math.max(this.body.ankleHeight, T.pelvis.y - 0.62 * h), z - fw.z * 0.12 * h + lw.z * sideSign(s) * 0.12 * h); f.pitch = lift > 0.05 ? -0.6 : 0; }
        const snap = t / dur < 0.4 ? -0.35 * ease(t / (dur * 0.4)) : -0.35 + 0.85 * ease((t / dur - 0.4) / 0.25);
        T.sPitch = snap; T.headPitch = lerp(T.headPitch, snap * 0.6 + 0.1, 0.8);
        T.arm.L.x = -0.7; T.arm.R.x = -0.7; T.arm.L.z = 1.0; T.arm.R.z = -1.0; T.arm.L.elbow = T.arm.R.elbow = 1.1;
        break;
      }
      case 'dive': {
        // A dive is a jump. He dips and drives off the far leg (the push), then the hips are on a ballistic arc that has
        // them where the ball needs them as it arrives; the body tips over toward the ball as it goes, arms whipping up
        // to full stretch at it; then he lands - on his side, sliding, for a dive across; on his feet for a leap at one
        // over his head - gathers, and gets up.
        const sideW = d.side ?? 1; // +1 = player's left
        const fl = Math.max(0.12, d.flight ?? 0.35); const arc = diveArc(d, h);
        const tp = arc.tp, tL = arc.tLand, flat = arc.flat, lat = arc.lat, high = arc.high;
        const upAt = Math.max(fl + 0.1, tL) + lerp(0.1, 0.4, flat);
        const up = t > upAt ? ease(clamp((t - upAt) / Math.max(0.3, dur - upAt), 0, 1)) : 0;
        const rise = Math.sin(Math.PI * up) * flat; // (getting up: over his knees and hands, chest forward)
        const stand = T.pelvis.y; const tau = t - tp;
        const py = t < tp ? lerp(stand, arc.yp, ease(t / tp)) : t < tL ? arc.yp + arc.vy * tau - 4.9 * tau * tau : arc.yEnd;
        T.pelvis.y = lerp(py, stand, up);
        // the lean over: under way from the push, done as the ball arrives (never quicker than a body can tip), and on
        // down to lying on his side by the time he lands
        // (full stretch takes time: half a second and more for a dive right across - from close in the ball is there
        // before he's fully out, and it's what his hands can reach from where he's got to that counts)
        const tR = Math.max(Math.min(fl, tL), tp + 0.2 + (d.mode === 'wall' ? 0.1 : 0.3) * lat);
        const fallen = flat * clamp((arc.yp - py) / Math.max(0.05, arc.yp - arc.yEnd), 0, 1); // (as far over as he is down)
        const r1 = Math.max(ease(clamp((t - tp * 0.4) / (tR - tp * 0.4), 0, 1)), fallen * fallen * (3 - 2 * fallen));
        const r2 = ease(clamp((t - tR) / Math.max(0.1, tL - tR), 0, 1));
        const kk = r1 * (1 - up);
        const rollFull = lerp(lerp(1.45, 0.85, high) * lat, Math.max(1.45 * flat, 0.2 * lat), t < tL ? r2 : 1); const roll = rollFull * kk;
        T.pelvis.x += sideW * 0.5 * h * lat * kk;
        T.pRoll = lerp(T.pRoll, -sideW * rollFull, kk);
        T.sRoll = lerp(T.sRoll, -sideW * 0.2, kk); T.sPitch = lerp(T.sPitch, -0.08, kk * (t < tL ? 1 : 0.4)); // the chest opens to the ball
        T.headPitch = lerp(T.headPitch, -0.15, kk); T.pPitch += 0.45 * rise; T.sPitch += 0.3 * rise; T.pelvis.y -= 0.22 * h * rise;
        // Arms: a counter-swing down and back on the push, then both whip up to full stretch at the ball (the top arm
        // over the head, the bottom one along the line of the dive), elbows soft and pointing away from the shot. The
        // hands stay on the ball's point until it has come; then they ride with the body, and once he's down they
        // gather in to the chest (the ball, if he's held it) and push him back up.
        const tgt = d.hands as { x: number; y: number; z: number } | undefined;
        const swing = Math.sin(Math.PI * clamp(t / 0.16, 0, 1)) * (1 - r1) * clamp((fl - 0.22) / 0.2, 0, 1); // (only with time for it)
        const tG = Math.max(tL, fl + 0.1); const gatherIn = ease(clamp((t - tG) / 0.26, 0, 1));
        const reach = ease(clamp((t - 0.03) / Math.max(0.15, fl * 0.6), 0, 1)) * (1 - gatherIn);
        const onBall = 1 - ease(clamp((t - fl - 0.04) / 0.14, 0, 1));
        const gather = gatherIn * (1 - up);
        for (const s2 of ['L', 'R'] as Side[]) {
          const ar = T.arm[s2]; const lead = sideSign(s2) === sideW;
          ar.x = lerp(ar.x, 0.55, swing); ar.elbow = lerp(ar.elbow, 0.45, swing); ar.z = lerp(ar.z, sideSign(s2) * 0.35, swing);
          ar.x = lerp(ar.x, lead ? -2.95 : -2.7, reach); ar.z = lerp(ar.z, sideSign(s2) * (lead ? 0.3 : 0.12), reach); ar.y = lerp(ar.y, 0, reach); ar.elbow = lerp(ar.elbow, 0.15, reach);
          ar.x = lerp(ar.x, -1.2, gather); ar.z = lerp(ar.z, sideSign(s2) * 0.25, gather); ar.elbow = lerp(ar.elbow, 1.75, gather);
          if (tgt) {
            ar.ik = V().set(tgt.x + lw.x * sideSign(s2) * 0.09, tgt.y + (lead ? -0.03 : 0.03), tgt.z + lw.z * sideSign(s2) * 0.09); ar.ikW = reach * onBall;
            ar.pole = V().set(-fw.x, -0.25, -fw.z); ar.stretch = true; // (elbows back, away from the shot: no arms folding into the body)
          }
        }
        // Legs: planted through the push (the near one comes off first, the far one drives), then they trail from the
        // hips along the line of the body as it tips, the far leg long and the near one tucked; on the ground they lie
        // where they fall, and come back under him as he gets up.
        const legLen = this.body.thigh + this.body.shin; const sn = Math.sin(roll), cs = Math.cos(roll);
        const legSave = tgt && tgt.y < 0.5 && tL > fl + 0.04 ? clamp((tL - fl - 0.04) / 0.1, 0, 1) * (1 - ease(clamp((t - fl - 0.1) / 0.2, 0, 1))) : 0;
        const px = x + lw.x * T.pelvis.x + fw.x * T.pelvis.z, pz = z + lw.z * T.pelvis.x + fw.z * T.pelvis.z;
        for (const s2 of ['L', 'R'] as Side[]) {
          const f = T.foot[s2]; const near = sideSign(s2) === sideW; const sg2 = sideSign(s2);
          const w = ease(clamp((t - (near ? tp * 0.3 : tp * 0.85)) / 0.1, 0, 1));
          const len = legLen * (near ? lerp(0.74, 0.6, flat * (t >= tL ? 1 : 0.5)) : 0.95);
          const hipx = px + lw.x * sg2 * this.body.hipHalf * cs, hipz = pz + lw.z * sg2 * this.body.hipHalf * cs;
          const fwdOff = (near ? 0.2 : -0.1) * h * r1; // (scissored: the near knee comes through in front)
          const air = this.v6.set(hipx - lw.x * sideW * sn * len + fw.x * fwdOff, Math.max(this.body.ankleHeight + (t < tL ? 0 : 0.02), T.pelvis.y - cs * len), hipz - lw.z * sideW * sn * len + fw.z * fwdOff);
          const home = this.v7.set(x + lw.x * sg2 * 0.13 * h, this.body.ankleHeight, z + lw.z * sg2 * 0.13 * h);
          air.lerp(home, up);
          // a low one that's on him before he can get down: the near leg goes out along the ground at it
          if (near && tgt && legSave > 0) {
            const lx = tgt.x - hipx, lz = tgt.z - hipz; const ll = Math.hypot(lx, lz) || 1; const rr = Math.min(ll, legLen * 0.96) / ll;
            const k2 = legSave * (1 - up) * clamp((legLen * 1.35 - ll) / (legLen * 0.3), 0, 1); // (only one a leg can get to)
            air.lerp(this.v5.set(hipx + lx * rr, this.body.ankleHeight + 0.02, hipz + lz * rr), k2);
            f.yaw = lerp(f.yaw, Math.atan2(lw.x * sideW, lw.z * sideW) - sideW * 0.9, k2 * w);
          }
          f.pos.lerp(air, w); f.pitch = lerp(f.pitch, -0.5, w * (1 - up) * (t < tL ? 1 : 0.4));
        }
        break;
      }
      case 'fallen': case 'stumble': {
        if (act.type === 'stumble') { const k = Math.sin(Math.PI * clamp(t / dur, 0, 1)); T.pPitch += 0.35 * k; T.sPitch += 0.25 * k; T.arm.L.z += 0.9 * k; T.arm.R.z -= 0.9 * k; T.arm.L.x -= 0.8 * k; T.arm.R.x -= 0.5 * k; break; }
        const down = ease(t / 0.22); const up = t > dur * 0.7 ? ease((t - dur * 0.7) / (dur * 0.3)) : 0; const k = down * (1 - up);
        T.pelvis.y = lerp(T.pelvis.y, 0.2 * h, k); T.pelvis.z += 0.2 * h * k;
        T.pPitch = lerp(T.pPitch, 1.3, k); T.sPitch = lerp(T.sPitch, 0.15, k); T.headPitch = lerp(T.headPitch, -0.5, k);
        for (const s of ['L', 'R'] as Side[]) {
          const f = T.foot[s]; f.pos.lerp(this.v6.set(x - fw.x * 0.85 * h + lw.x * sideSign(s) * 0.15, this.body.ankleHeight, z - fw.z * 0.85 * h + lw.z * sideSign(s) * 0.15), k); f.pitch = lerp(f.pitch, -1.2, k);
          const ar = T.arm[s]; ar.ik = V().set(x + fw.x * 0.55 * h + lw.x * sideSign(s) * 0.3, 0.05, z + fw.z * 0.55 * h + lw.z * sideSign(s) * 0.3); ar.ikW = k;
        }
        break;
      }
      case 'celebrate': {
        this.celebrate(T, act, x, z, fw, lw, h);
        break;
      }
      case 'throw': {
        const k = clamp(t / dur, 0, 1);
        for (const s of ['L', 'R'] as Side[]) { const ar = T.arm[s]; ar.x = lerp(-2.9, -1.0, ease(k)); ar.z = sideSign(s) * 0.25; ar.elbow = lerp(1.4, 0.2, ease(k)); }
        T.sPitch = lerp(-0.3, 0.25, ease(k));
        break;
      }
    }
    void dt;
  }

  /** A goal celebration, as timed keyframes (see CELEB): the body eases between them, and on top of that he breathes
   *  hard, shifts his weight and looks about, so he's never a held pose. Team-mates run in with arms up and wrap their
   *  arms round him in the huddle, bouncing together; the other side slumps. */
  private celebrate(T: Targets, act: NonNullable<Agent['action']>, x: number, z: number, fw: THREE.Vector3, lw: THREE.Vector3, h: number) {
    const d = act.data ?? {}; const t = act.t; const tt = this.time;
    const legacy = typeof d.style === 'number'; // (showcase poses pass a numbered style: a finished celebration)
    const role: string = d.role ?? 'scorer';
    const style: string = legacy ? ['plane', 'pump', 'slide', 'leap'][d.style % 4] : d.style ?? 'pump';
    const ft: number = legacy ? 1.6 : d.ft ?? -1; const u = ft >= 0 ? (legacy ? ft : t - ft) : -1;
    const mir = act.dir > 0 ? 1 : -1; const main: Side = mir > 0 ? 'R' : 'L'; const off: Side = main === 'R' ? 'L' : 'R';
    const seed = (this.agent.index + this.agent.team * 11) * 1.37;
    const setArm = (s: Side, v: number[], k: number) => { const ar = T.arm[s]; ar.x = lerp(ar.x, v[0], k); ar.z = lerp(ar.z, sideSign(s) * v[1], k); ar.elbow = lerp(ar.elbow, v[2], k); ar.y = lerp(ar.y, sideSign(s) * (v[3] ?? 0), k); ar.ik = null; ar.ikW = 0; };
    const body = (c: CPose, k: number) => {
      T.pelvis.y -= c.drop * h * k; T.pPitch = lerp(T.pPitch, c.pp, k); T.pRoll = lerp(T.pRoll, c.pr * mir, k);
      T.sPitch = lerp(T.sPitch, c.sp, k); T.sRoll = lerp(T.sRoll, c.sr * mir, k); T.sYaw = lerp(T.sYaw, c.sy * mir, k);
      T.headPitch = lerp(T.headPitch, c.hp, k); T.headYaw = lerp(T.headYaw, c.hy * mir, k);
      setArm(main, c.M, k); setArm(off, c.O, k);
    };
    // breathing hard, and a little life in the head and the weight (never a statue)
    const alive = (k: number, pant = 1) => {
      T.sPitch += Math.sin(tt * 7.2 + seed) * 0.03 * pant * k; T.pelvis.y += Math.sin(tt * 7.2 + seed) * 0.006 * h * pant * k;
      T.headYaw += Math.sin(tt * 1.3 + seed) * 0.12 * k; T.headPitch += Math.sin(tt * 2.1 + seed * 2) * 0.04 * k;
      T.pRoll += Math.sin(tt * 1.7 + seed) * 0.03 * k;
    };
    if (role === 'scorer') {
      const stage: string = d.stage ?? 'finale';
      if (u < 0) {
        // the run away: a sprint, with the arms already telling you what's coming
        const run = CELEB_RUN[style]; if (!run) return;
        const k = ease(t / 0.45); const sw = Math.sin(tt * 9 + seed);
        if (style === 'plane') { const bank = clamp(-this.sw.r * 1.6, -0.35, 0.35); T.sRoll += bank; T.pRoll += bank * 0.5; setArm('L', [-0.1 + sw * 0.08, 1.45, 0.1], k); setArm('R', [-0.1 - sw * 0.08, 1.45, 0.1], k); }
        else { if (run.M) setArm(main, [run.M[0] + sw * (run.swing ?? 0), run.M[1], run.M[2], run.M[3] ?? 0], k); if (run.O) setArm(off, [run.O[0] - sw * (run.swing ?? 0), run.O[1], run.O[2], run.O[3] ?? 0], k); }
        T.headPitch = lerp(T.headPitch, run.hp ?? -0.15, k);
        return;
      }
      if (stage === 'back') {
        // up and jogging back, still buzzing: a couple of claps
        const bt = d.backT ?? 0; const k = 1 - ease(bt / 0.5);
        if (k > 0) body(sampleCeleb(CELEB[style] ?? CELEB.pump, 99), k);
        if (style === 'slide' || style === 'leap') this.celebFeet(T, style === 'slide' ? 'kneel' : 'stand', x, z, fw, lw, h, k, 0);
        const cl = bt > 0.3 && bt < 1.5 ? Math.max(0, Math.sin((bt - 0.3) * 13)) : 0;
        if (bt > 0.3 && bt < 1.5) for (const s2 of ['L', 'R'] as Side[]) { const ar = T.arm[s2]; ar.ik = V().set(x + fw.x * 0.32 * h + lw.x * sideSign(s2) * (0.03 + 0.12 * cl), 1.18 * h, z + fw.z * 0.32 * h + lw.z * sideSign(s2) * (0.03 + 0.12 * cl)); ar.ikW = 1; }
        return;
      }
      const keys = CELEB[style] ?? CELEB.pump; const k = ease(u / 0.22);
      const c = sampleCeleb(keys, u);
      if (stage === 'mob' && !legacy) {
        // in the huddle: arms round the team-mates who have him, all bouncing together
        const mt = d.mobT ?? 0; const mk = ease(mt / 0.5);
        const hug: CPose = { ...c, sp: style === 'slide' ? 0.15 : 0.12, hp: -0.25, sy: 0, sr: 0, M: [-1.35, 1.05, 1.1], O: [-1.35, 1.05, 1.1] };
        const blend = (a2: number, b2: number) => lerp(a2, b2, mk);
        const m2: CPose = { drop: blend(c.drop, style === 'slide' ? c.drop : 0.06), pp: blend(c.pp, hug.pp), pr: blend(c.pr, 0), sp: blend(c.sp, hug.sp), sr: blend(c.sr, 0), sy: blend(c.sy, 0), hp: blend(c.hp, hug.hp), hy: blend(c.hy, 0),
          M: c.M.map((v, i) => blend(v, hug.M[i] ?? 0)), O: c.O.map((v, i) => blend(v, hug.O[i] ?? 0)) };
        body(m2, k);
        // (an arm round each team-mate who has hold of him, on that side)
        for (const p of (d.hugAt ?? []) as { x: number; z: number }[]) {
          const rx = p.x - x, rz = p.z - z; const s2: Side = rx * lw.x + rz * lw.z > 0 ? 'L' : 'R'; const l = Math.hypot(rx, rz) || 1;
          const ar = T.arm[s2]; ar.ik = V().set(x + rx / l * Math.min(l, 0.75) + lw.x * sideSign(s2) * 0.05 * h, (style === 'slide' ? 1.05 : 1.36) * h, z + rz / l * Math.min(l, 0.75) + lw.z * sideSign(s2) * 0.05 * h); ar.ikW = mk;
        }
        if (style !== 'slide') T.pelvis.y += Math.max(0, Math.sin(tt * 7.5)) * 0.05 * h * mk * ((d.mob ?? 0) > 1 ? 1 : 0.4);
      } else body(c, k);
      alive(k, style === 'slide' && u < 1.3 ? 0.3 : 1);
      if (style === 'slide') this.celebFeet(T, 'kneel', x, z, fw, lw, h, ease(u / 0.18), 0);
      if (style === 'leap') {
        // the jump: a dip, up with the knees tucked, the punch at the top, and the landing taken in the legs
        const air = u > 0.2 && u < 0.72 ? Math.sin(Math.PI * (u - 0.2) / 0.52) : 0;
        this.celebFeet(T, 'stand', x, z, fw, lw, h, ease(u / 0.15), air);
      }
      return;
    }
    if (role === 'mate') {
      const k = ease((t - (d.delay ?? 0)) / 0.35);
      if (d.hug && d.toward) {
        // arms round him (round his shoulders; down over him if he's on his knees), leaning in, bouncing together
        const tw = d.toward as { x: number; z: number }; const l = Math.hypot(tw.x, tw.z) || 1; const nx = tw.x / l, nz = tw.z / l;
        const low = !!d.low; const reach = Math.min(l, 0.9);
        T.sPitch = lerp(T.sPitch, low ? 0.55 : 0.28, 0.8); T.pelvis.y -= (low ? 0.2 : 0.03) * h; T.headPitch = lerp(T.headPitch, low ? 0.2 : 0.05, 0.8);
        for (const s2 of ['L', 'R'] as Side[]) { const sg = sideSign(s2); const ar = T.arm[s2]; ar.ik = V().set(x + nx * reach + -nz * sg * 0.2 * h, (low ? 1.02 : 1.38) * h, z + nz * reach + nx * sg * 0.2 * h); ar.ikW = 1; }
        T.pelvis.y += Math.max(0, Math.sin(tt * 7.5)) * 0.05 * h * (low ? 0 : 1);
        return;
      }
      if (d.near) {
        // at the edge of the huddle: arms up, or clapping him, roaring along
        const sw = Math.sin(tt * 7 + seed);
        if (seed % 2) { setArm('L', [-2.55 + sw * 0.12, 0.55, 0.35], k); setArm('R', [-2.55 - sw * 0.12, 0.55, 0.35], k); }
        else { const cl = Math.max(0, Math.sin(tt * 11 + seed)); for (const s2 of ['L', 'R'] as Side[]) { const ar = T.arm[s2]; ar.ik = V().set(x + fw.x * 0.32 * h + lw.x * sideSign(s2) * (0.03 + 0.12 * cl), 1.25 * h, z + fw.z * 0.32 * h + lw.z * sideSign(s2) * (0.03 + 0.12 * cl)); ar.ikW = k; } }
        T.headPitch = lerp(T.headPitch, -0.2, k); alive(k); return;
      }
      if (t > (d.delay ?? 0)) {
        // running in: arms up, or pointing at him, shouting
        const sw = Math.sin(tt * 8 + seed); const v = (this.agent.index + this.agent.team * 11) % 3;
        if (v === 0) { setArm('L', [-2.5 + sw * 0.1, 0.5, 0.3], k); setArm('R', [-2.5 - sw * 0.1, 0.5, 0.3], k); }
        else if (v === 1) { setArm(main, [-1.55, 0.25, 0.1], k); }
        else { setArm(main, [-2.7 + sw * 0.15, 0.3, 0.4], k); }
        T.headPitch = lerp(T.headPitch, -0.25, k);
      }
      return;
    }
    if (role === 'keeperJoy') {
      const k = ease((t - 0.6) / 0.3); const p = 0.5 + 0.5 * Math.sin(t * 6);
      setArm(main, [lerp(-1.4, -2.95, p), 0.3, lerp(2.1, 0.2, p)], k); setArm(off, [-1.2, 0.9, 2.1], k); T.headPitch = lerp(T.headPitch, -0.4, k); alive(k);
      return;
    }
    // dejected: hands on head, hands on hips, bent over with hands on knees, or down on his haunches (a keeper)
    const k = ease((t - 0.25) / 0.7); const v = d.variant ?? 0;
    if (v === 0) { setArm('L', [-2.35, 1.05, 2.45], k); setArm('R', [-2.35, 1.05, 2.45], k); T.headPitch = lerp(T.headPitch, -0.3 + Math.sin(tt * 0.9 + seed) * 0.15, k); T.headYaw += Math.sin(tt * 1.6 + seed) * 0.25 * k; }
    else if (v === 1) { setArm('L', [0.35, 0.8, 1.75], k); setArm('R', [0.35, 0.8, 1.75], k); T.headPitch = lerp(T.headPitch, 0.55, k); }
    else if (v === 2) {
      T.pelvis.y -= 0.14 * h * k; T.pPitch = lerp(T.pPitch, 0.45, k); T.sPitch = lerp(T.sPitch, 0.45, k); T.headPitch = lerp(T.headPitch, 0.1, k);
      for (const s2 of ['L', 'R'] as Side[]) { const ar = T.arm[s2]; ar.ik = V().set(x + fw.x * 0.28 * h + lw.x * sideSign(s2) * 0.16 * h, 0.5 * h, z + fw.z * 0.28 * h + lw.z * sideSign(s2) * 0.16 * h); ar.ikW = k; }
    } else {
      T.pelvis.y -= 0.3 * h * k; T.pPitch = lerp(T.pPitch, 0.35, k); T.sPitch = lerp(T.sPitch, 0.55, k); T.headPitch = lerp(T.headPitch, 0.45, k);
      for (const s2 of ['L', 'R'] as Side[]) { const ar = T.arm[s2]; ar.ik = V().set(x + fw.x * 0.3 * h + lw.x * sideSign(s2) * 0.13 * h, 0.38 * h, z + fw.z * 0.3 * h + lw.z * sideSign(s2) * 0.13 * h); ar.ikW = k; }
    }
    alive(k * 0.4, 0.5);
  }

  /** The legs for a celebration that leaves the stride: on his knees (sliding, shins flat on the turf), or a two-footed
   *  stance, sprung off the ground by `air` (0..1) with the knees tucked up under him. */
  private celebFeet(T: Targets, how: 'kneel' | 'stand', x: number, z: number, fw: THREE.Vector3, lw: THREE.Vector3, h: number, k: number, air: number) {
    if (how === 'kneel') {
      T.pelvis.y = lerp(T.pelvis.y, 0.5 * h, k); T.pelvis.z -= 0.05 * h * k;
      for (const s of ['L', 'R'] as Side[]) { const f = T.foot[s]; f.pos.lerp(this.v6.set(x - fw.x * 0.43 * h + lw.x * sideSign(s) * 0.13 * h, this.body.ankleHeight, z - fw.z * 0.43 * h + lw.z * sideSign(s) * 0.13 * h), k); f.pitch = lerp(f.pitch, -1.45, k); }
      return;
    }
    T.pelvis.y += 0.42 * h * air;
    for (const s of ['L', 'R'] as Side[]) {
      const f = T.foot[s]; const tuck = air * air;
      f.pos.lerp(this.v6.set(x - fw.x * (0.04 + 0.2 * tuck) * h + lw.x * sideSign(s) * 0.12 * h, this.body.ankleHeight + air * 0.3 * h + tuck * 0.12 * h, z - fw.z * (0.04 + 0.2 * tuck) * h + lw.z * sideSign(s) * 0.12 * h), k);
      f.pitch = lerp(f.pitch, -0.9 * tuck, k);
    }
  }

  /** Build the pose from targets: pelvis/spine/head by angle, legs and (optionally) arms by IK - inside what hips,
   *  knees and ankles can do - and then held to the speeds joints can really move at. */
  private solve(T: Targets, x: number, z: number, yaw: number, headYaw: number, dt: number) {
    const a = this.agent; const p = this.pose; const rig = this.rig; const body = this.body; const h = body.h;
    const atype = a.action?.type;
    // (the skeleton's root is the player's heading; the body's own facing is carried by the pelvis)
    rig.setRoot(x, z, headYaw);
    const dyaw = angDiff(headYaw, yaw); const cy = Math.cos(dyaw), sy = Math.sin(dyaw);
    // keeper holding the ball: hands to the ball
    if (a.isGK && a.hasBall && atype !== 'kick' && atype !== 'dive') {
      const bx = x + Math.sin(yaw) * 0.3, bz = z + Math.cos(yaw) * 0.3; leftOf(yaw, this.v1);
      for (const s of ['L', 'R'] as Side[]) { T.arm[s].ik = V().set(bx + this.v1.x * sideSign(s) * 0.1, 1.02 * h, bz + this.v1.z * sideSign(s) * 0.1); T.arm[s].ikW = 1; }
    }
    // pelvis: keep the legs within reach (no hyper-extended knees). A foot in the air counts as it comes back to the
    // ground, so the hips ride smoothly down into a long stride instead of dropping when it lands.
    const lim = !this.snap; this.snap = false;
    const acroK = atype === 'kick' && ['bicycle', 'scissor', 'scorpion'].includes(a.action?.data?.special);
    const kSpd = (atype === 'dive' || acroK ? 1.7 : atype === 'header' || atype === 'slide' || (atype === 'kick' && a.action?.data?.special) ? 1.3 : 1) * dt;
    const limit = (i: number, boost = 1) => {
      const q = p.q[i], q0 = this.shown.q[i]; const max = JOINT_SPEED[i] * boost * kSpd;
      const d = 2 * Math.acos(Math.min(1, Math.abs(q0.dot(q))));
      if (d > max) { q.copy(this.qb.copy(q0).slerp(q, max / d)); if (i >= B.thighL) dbg.lim = 1; }
    };
    p.pelvis.set(T.pelvis.x * cy + T.pelvis.z * sy, T.pelvis.y, -T.pelvis.x * sy + T.pelvis.z * cy);
    p.q[B.pelvis].setFromEuler(this.e.set(T.pPitch, T.pYaw + dyaw, T.pRoll, 'YXZ'));
    rig.fk(p, 0, 0);
    const legLen = body.thigh + body.shin; const legMax = legLen * 0.985; const dbg = this.dbg; dbg.lat = dbg.fold = dbg.lim = dbg.reach = dbg.drop = 0;
    let drop = 0;
    for (const s of ['L', 'R'] as Side[]) {
      const f = this.feet[s]; let wgt = 1;
      const hip = this.v1.copy(body.offsets[s === 'L' ? B.thighL : B.thighR]).applyMatrix4(rig.world[B.pelvis]);
      let ft = T.foot[s].pos;
      if (f.swing && atype !== 'kick') {
        // (where it will land, against where the hips will be by then)
        const u = clamp(f.t / Math.max(0.05, f.dur), 0, 1); wgt = (u - 0.55) / 0.45; if (wgt <= 0 || !this.gaitOn) continue;
        const remain = Math.max(0, f.dur - f.t); hip.x += a.vel.x * remain; hip.z += a.vel.z * remain; ft = f.to;
      }
      const dxz = Math.hypot(hip.x - ft.x, hip.z - ft.z);
      const maxY = Math.sqrt(Math.max(0, legMax * legMax - dxz * dxz));
      const over = (hip.y - ft.y - maxY) * wgt; if (over > drop) drop = over;
    }
    if (drop > 0) { p.pelvis.y -= Math.min(drop, 0.2 * h); if (drop > 0.2 * h) dbg.drop = 1; }
    // Nothing in a body moves faster than a body can: each joint turns toward its new angle at no more than its own
    // top speed, and the hips shift no faster than legs can drive them. A change of plan - into a strike, out of a
    // fall, a new celebration - is then a movement, never a jump. (The hips are held to that in the world, not against
    // the heading they're drawn from: the heading may spin, the body may not.)
    { const ry = this.qa.setFromAxisAngle(UP, headYaw); const qW = this.q1.copy(ry).multiply(p.q[B.pelvis]);
      const ch = Math.cos(headYaw), sh = Math.sin(headYaw); const pW = this.v1.set(p.pelvis.x * ch + p.pelvis.z * sh, p.pelvis.y, -p.pelvis.x * sh + p.pelvis.z * ch);
      if (lim) {
        const max = JOINT_SPEED[B.pelvis] * kSpd; const d = 2 * Math.acos(Math.min(1, Math.abs(this.shownPelQ.dot(qW))));
        if (d > max) { qW.copy(this.qb.copy(this.shownPelQ).slerp(qW, max / d)); dbg.lim = 1; }
        const dp = this.v2.subVectors(pW, this.shownPelP); const dl = dp.length(); const maxP = (atype === 'dive' || acroK ? 9 : 3.4) * dt;
        if (dl > maxP) { pW.copy(this.shownPelP).addScaledVector(dp, maxP / dl); dbg.lim = 1; }
      }
      this.shownPelQ.copy(qW); this.shownPelP.copy(pW);
      p.q[B.pelvis].copy(ry.invert()).multiply(qW); p.pelvis.set(pW.x * ch - pW.z * sh, pW.y, pW.x * sh + pW.z * ch);
    }
    rig.fk(p, 0, 0);
    // spine and head by angle
    // (within what a back and a neck do: bent forward further than back, turned and tipped only so far)
    const sP = clamp(T.sPitch, -0.6, 1.1), sY = clamp(T.sYaw, -0.8, 0.8), sR = clamp(T.sRoll, -0.55, 0.55);
    const hP = clamp(T.headPitch, -0.75, 0.8), hY = clamp(T.headYaw, -1.2, 1.2);
    const sp = [0.25, 0.35, 0.4];
    for (let i = 0; i < 3; i++) p.q[B.spine1 + i].setFromEuler(this.e.set(sP * sp[i], sY * sp[i], sR * sp[i], 'YXZ'));
    p.q[B.neck].setFromEuler(this.e.set(hP * 0.4, hY * 0.4, 0, 'YXZ'));
    p.q[B.head].setFromEuler(this.e.set(hP * 0.6, hY * 0.6, 0, 'YXZ'));
    if (lim) for (let i = B.spine1; i <= B.head; i++) limit(i);
    rig.fk(p, 1, 5);
    // arms by angle (FK), then IK overrides
    for (const s of ['L', 'R'] as Side[]) {
      const L = s === 'L'; const ar = T.arm[s];
      p.q[L ? B.clavL : B.clavR].setFromEuler(this.e.set(0, 0, sideSign(s) * clamp(-ar.x, -0.6, 0.6) * 0.08, 'XYZ'));
      p.q[L ? B.armL : B.armR].setFromEuler(this.e.set(ar.x, ar.y, ar.z, 'XZY'));
      p.q[L ? B.foreL : B.foreR].setFromEuler(this.e.set(-clamp(ar.elbow, 0, 2.5), 0, 0, 'XYZ')); // (an elbow folds one way, and so far)
      p.q[L ? B.handL : B.handR].identity();
    }
    rig.fk(p, 6, 13);
    for (const s of ['L', 'R'] as Side[]) {
      const ar = T.arm[s]; if (!ar.ik || ar.ikW <= 0.01) continue;
      const L = s === 'L'; const clav = L ? B.clavL : B.clavR, arm = L ? B.armL : B.armR, fore = L ? B.foreL : B.foreR;
      const sh = rig.pos(arm, this.v1);
      // elbows point down, back and out
      fwdOf(yaw, this.v2); leftOf(yaw, this.v3);
      if (ar.pole) this.pole.copy(ar.pole); else this.pole.set(0, -0.6, 0).addScaledVector(this.v2, -0.5).addScaledVector(this.v3, sideSign(s) * 0.6);
      let ikT = ar.ik;
      if (ar.stretch) { const len = (body.upperArm + body.foreArm) * 0.97; const d = this.v7.subVectors(ar.ik, sh); const l = d.length(); if (l < len) ikT = d.multiplyScalar(len / Math.max(1e-3, l)).add(sh); }
      twoBone(sh, ikT, body.upperArm, body.foreArm, this.pole, this.mid, this.end);
      const fkElbow = rig.pos(fore, this.v4);
      this.mid.lerpVectors(fkElbow, this.mid, ar.ikW);
      const fkHand = rig.pos(L ? B.handL : B.handR, this.v5); this.end.lerpVectors(fkHand, this.end, ar.ikW);
      // (the upper arm faces the way the elbow folds - away from where the elbow points - and the forearm turns on that
      // same hinge, as it does when the arms are swung by angle: no twist appears or vanishes when the reach comes in)
      this.v7.copy(this.pole).negate(); hingeFront(this.v6.subVectors(this.mid, sh), this.v4.subVectors(this.end, this.mid), this.v7, 1);
      aimRotation(this.v6.subVectors(this.mid, sh), this.v7, this.q1);
      hingeRotation(this.q1, this.v6.subVectors(this.end, this.mid), this.q2);
      rig.rot(clav, this.qw);
      p.q[arm].copy(this.qw.invert()).multiply(this.q1);
      p.q[fore].copy(this.q1.invert()).multiply(this.q2);
    }
    // (whatever the arms were asked for, a shoulder and an elbow only go where they go)
    for (const s of ['L', 'R'] as Side[]) { const L = s === 'L'; coneClamp(p.q[L ? B.armL : B.armR], L ? 1 : -1, SHOULDER); hingeClamp(p.q[L ? B.foreL : B.foreR], -2.5, 0); }
    if (lim) for (let i = B.clavL; i <= B.handR; i++) limit(i);
    rig.fk(p, 6, 13);
    // legs by IK to the foot targets
    const pelvisRot = rig.rot(B.pelvis, this.q3);
    const pF = this.va.set(0, 0, 1).applyQuaternion(pelvisRot), pU = this.vb.set(0, 1, 0).applyQuaternion(pelvisRot), pL = this.vc.set(1, 0, 0).applyQuaternion(pelvisRot);
    const pelYaw = yaw + T.pYaw;
    for (const s of ['L', 'R'] as Side[]) {
      const L = s === 'L'; const sg = sideSign(s); const thigh = L ? B.thighL : B.thighR, shin = L ? B.shinL : B.shinR, foot = L ? B.footL : B.footR, toe = L ? B.toeL : B.toeR;
      const ft = T.foot[s];
      const hip = this.v1.copy(body.offsets[thigh]).applyMatrix4(rig.world[B.pelvis]);
      // The knee is a hinge that faces where the hip has turned it: forward of the pelvis, turned toward where the foot
      // points by no more than a hip rotates (well out, a little in) - and a little up, so that a leg raised in front
      // has its knee above the line and one trailing behind has it below, without ever flipping between the two.
      const rel = angDiff(pelYaw, ft.yaw) * sg; // (+ = turned out)
      const turn = clamp(rel, -0.45, 1.0) * 0.85 * sg;
      const axis = this.v5.copy(pL).multiplyScalar(Math.cos(turn)).addScaledVector(pF, -Math.sin(turn)); // the knee's hinge
      // the foot can only be put where the hip lets the leg go: not far across the other leg, not straight out sideways
      const tgt = this.vd.copy(ft.pos); const rv = this.v4.subVectors(tgt, hip); const rl = Math.max(1e-4, rv.length());
      const lat = rv.dot(pL) * sg; const latLo = -0.42 * rl, latHi = 0.86 * rl;
      if (lat < latLo) { tgt.addScaledVector(pL, (latLo - lat) * sg); dbg.lat = 1; } else if (lat > latHi) { tgt.addScaledVector(pL, (latHi - lat) * sg); dbg.lat = 1; }
      if (rl > legLen * 0.999) dbg.reach = 1;
      // (a knee folds so far and no further: the foot can't be drawn right up into the hip)
      { const dv = this.v4.subVectors(tgt, hip); const dl = dv.length(); const dmin = 0.27 * legLen; if (dl < dmin) { if (dl < 1e-4) dv.copy(pF).multiplyScalar(0.5).addScaledVector(pU, -1).normalize(); else dv.multiplyScalar(1 / dl); tgt.copy(hip).addScaledVector(dv, dmin); } }
      this.pole.subVectors(tgt, hip).cross(axis); if (this.pole.lengthSq() < 1e-6) this.pole.copy(pF); this.pole.normalize();
      twoBone(hip, tgt, body.thigh, body.shin, this.pole, this.mid, this.end);
      // The hip swings a thigh so far back and so far up, and the knee is a hinge that only folds one way. Past those,
      // the thigh stops where a hip stops and the shin points at the target from there: a foot left far behind comes
      // up off its heel, one asked for behind his back isn't reached - the leg never bends the way legs don't.
      { const fS = this.v6.crossVectors(axis, pU).normalize(); const planted = !this.feet[s].swing && ft.pos.y < body.ankleHeight + 0.04;
        const td = this.v4.subVectors(this.mid, hip).normalize(); const out = clamp(td.dot(axis), -0.95, 0.95); const inPlane = Math.sqrt(1 - out * out);
        let th = Math.atan2(td.dot(fS), -td.dot(pU)); if (th < -1.6 && this.v7.subVectors(tgt, hip).dot(fS) >= 0) th += Math.PI * 2; // (raised in front, not wrapped round behind)
        const extMax = planted ? 0.6 : 0.5, flexMax = 2.1; const thC = clamp(th, -extMax, flexMax);
        if (thC !== th) {
          dbg.fold = 1;
          td.copy(fS).multiplyScalar(Math.sin(thC) * inPlane).addScaledVector(pU, -Math.cos(thC) * inPlane).addScaledVector(axis, out);
          this.mid.copy(hip).addScaledVector(td, body.thigh);
          const sd = this.v7.subVectors(tgt, this.mid); let sth = sd.lengthSq() > 1e-8 ? Math.atan2(sd.dot(fS), -sd.dot(pU)) : thC - 0.3;
          let phi = thC - sth; while (phi > Math.PI) phi -= Math.PI * 2; while (phi < -Math.PI) phi += Math.PI * 2;
          phi = clamp(phi, 0.03, 2.6); sth = thC - phi;
          sd.copy(fS).multiplyScalar(Math.sin(sth) * inPlane).addScaledVector(pU, -Math.cos(sth) * inPlane).addScaledVector(axis, out);
          this.end.copy(this.mid).addScaledVector(sd, body.shin);
        }
        this.pole.subVectors(this.mid, hip).cross(axis).normalize(); // (the kneecap: square to the thigh, on the hinge)
      }
      hingeFront(this.v4.subVectors(this.mid, hip), this.v6.subVectors(this.end, this.mid), this.pole, -1);
      aimRotation(this.v4.subVectors(this.mid, hip), this.pole, this.q1);   // thigh world
      hingeRotation(this.q1, this.v4.subVectors(this.end, this.mid), this.q2); // shin world: it turns on the knee's hinge
      p.q[thigh].copy(this.qw.copy(pelvisRot).invert()).multiply(this.q1);
      p.q[shin].copy(this.qw.copy(this.q1).invert()).multiply(this.q2);
      coneClamp(p.q[thigh], L ? 1 : -1, HIP); hingeClamp(p.q[shin], 0, 2.6); // (a hip and a knee only go where they go)
      // the foot: where it's asked to point, as far as an ankle goes from square to the shin
      const kneeYaw = pelYaw + turn; const fyaw = kneeYaw + clamp(angDiff(kneeYaw, ft.yaw), -0.7, 0.7);
      this.qw.setFromEuler(this.e.set(-ft.pitch, fyaw, ft.roll, 'YXZ')); // foot world, as asked
      const loc = this.qa.copy(this.q2).invert().multiply(this.qw); if (loc.w < 0) loc.set(-loc.x, -loc.y, -loc.z, -loc.w);
      const la = 2 * Math.acos(Math.min(1, loc.w)); const maxA = 0.75;
      if (la > maxA) loc.copy(this.qb.identity().slerp(loc, maxA / la));
      p.q[foot].copy(loc);
      p.q[toe].setFromEuler(this.e.set(ft.toe, 0, 0, 'XYZ'));
    }
    if (lim) for (let i = B.thighL; i <= B.toeR; i++) limit(i, atype === 'kick' ? 1.35 : 1);
    // (and after easing toward the new pose: the way between two good poses can pass outside a joint's range)
    for (const s of ['L', 'R'] as Side[]) { const L = s === 'L'; coneClamp(p.q[L ? B.thighL : B.thighR], L ? 1 : -1, HIP); coneClamp(p.q[L ? B.armL : B.armR], L ? 1 : -1, SHOULDER); }
    this.shown.copy(p);
    rig.fk(p, 0, 21);
    this.capsDirty = true;
    void h; void this.sc;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const _hf = new THREE.Vector3(), _hu = new THREE.Vector3(), _cd = new THREE.Vector3(), _cq = new THREE.Quaternion();
/** How far a limb can swing from hanging straight down (radians), forward, out to the side, back and across the body. */
interface Cone { f: number; o: number; b: number; i: number; free?: number }
const HIP: Cone = { f: 2.2, o: 1.0, b: 0.65, i: 0.45 };
const SHOULDER: Cone = { f: 3.1, o: 3.1, b: 1.2, i: 1.2, free: 1.25 }; // (raised to the shoulder, an arm goes anywhere up there - no band between where it's held and where it's free, so it can't jump across one)
/** Keep a ball joint's bone (local -Y, in its parent's frame) inside its cone; `out` is +1 for the left side, -1 the right. */
function coneClamp(q: THREE.Quaternion, out: number, c: Cone) {
  _cd.set(0, -1, 0).applyQuaternion(q); const th = Math.acos(clamp(-_cd.y, -1, 1)); if (c.free && th > c.free) return;
  const L = Math.hypot(_cd.x, _cd.z); if (L < 1e-6) return;
  const cf = _cd.z / L, co = _cd.x * out / L;
  const mx = cf * cf * (cf > 0 ? c.f : c.b) + co * co * (co > 0 ? c.o : c.i);
  if (th <= mx) return;
  const want = _hf.set(Math.sin(mx) * _cd.x / L, -Math.cos(mx), Math.sin(mx) * _cd.z / L);
  q.premultiply(_cq.setFromUnitVectors(_cd.normalize(), want));
}
/** A hinge (knee, elbow): a turn about its own X axis only, between `lo` and `hi`. */
function hingeClamp(q: THREE.Quaternion, lo: number, hi: number) {
  const w = q.w < 0 ? -1 : 1; const ang = 2 * Math.atan2(q.x * w, Math.abs(q.w));
  const a = clamp(ang, lo, hi); q.set(Math.sin(a / 2), 0, 0, Math.cos(a / 2));
}
/** A knee or an elbow is a hinge: the upper bone's front is set from where the lower bone really goes (`sign` -1: the
 *  shin folds behind the thigh; +1: the forearm folds in front of the upper arm), so the joint only folds, never bends
 *  sideways. `front` (the pole) comes in as the preferred front and is overwritten. Near straight, or asked to bend the
 *  wrong way, the pole stands. */
function hingeFront(upper: THREE.Vector3, lower: THREE.Vector3, front: THREE.Vector3, sign: number) {
  _hu.copy(upper).normalize(); _hf.copy(lower).addScaledVector(_hu, -lower.dot(_hu)).multiplyScalar(sign); // (the knee's front is opposite where the shin folds; the elbow's, where the forearm does)
  const l = _hf.length(); const bend = l / Math.max(1e-6, lower.length()); // (the sine of how far it's folded)
  if (bend < 0.03) return;
  _hf.divideScalar(l); const pf = front.clone().addScaledVector(_hu, -front.dot(_hu)); const pl = pf.length();
  if (sign < 0 && pl > 1e-4 && _hf.dot(pf) <= 0) return; // (a knee: never turned round to bend the other way; an arm turns at the shoulder to suit)
  // (nearly straight, which way the tiny fold points says little: the planned front holds, and the real fold takes over
  // as it bends - so the bone never swings round between one frame and the next)
  const w = clamp((bend - 0.03) / 0.3, 0, 1);
  if (pl > 1e-4) front.copy(pf.multiplyScalar(1 / pl)).multiplyScalar(1 - w).addScaledVector(_hf, w).normalize(); else front.copy(_hf);
}
const _hx = new THREE.Vector3(), _hy = new THREE.Vector3(), _hz = new THREE.Vector3(), _hm = new THREE.Matrix4();
/** World rotation of the lower bone of a hinge joint (knee, elbow): along `dir`, turning on the upper bone's own side
 *  axis - so its "front" is wherever the hinge has carried it (a foot hangs toes-down behind a folded knee). */
function hingeRotation(upper: THREE.Quaternion, dir: THREE.Vector3, out: THREE.Quaternion) {
  _hx.set(1, 0, 0).applyQuaternion(upper); _hy.copy(dir).normalize().negate();
  _hz.crossVectors(_hx, _hy); if (_hz.lengthSq() < 1e-8) _hz.set(0, 0, 1).applyQuaternion(upper);
  _hz.normalize(); _hx.crossVectors(_hy, _hz).normalize();
  _hm.makeBasis(_hx, _hy, _hz); return out.setFromRotationMatrix(_hm);
}

/** Top turning speed of each joint (rad/s). */
const JOINT_SPEED: number[] = (() => {
  const w: number[] = [];
  w[B.pelvis] = 11; w[B.spine1] = w[B.spine2] = w[B.chest] = 8; w[B.neck] = w[B.head] = 6.5;
  for (const [c, a, f, hd] of [[B.clavL, B.armL, B.foreL, B.handL], [B.clavR, B.armR, B.foreR, B.handR]]) { w[c] = 10; w[a] = 18; w[f] = 18; w[hd] = 20; } // (an arm swings fast, but a snap of the elbow from one shape to another reads as a glitch)
  for (const [t, sh, f, to] of [[B.thighL, B.shinL, B.footL, B.toeL], [B.thighR, B.shinR, B.footR, B.toeR]]) { w[t] = 20; w[sh] = 32; w[f] = 28; w[to] = 30; }
  return w;
})();
