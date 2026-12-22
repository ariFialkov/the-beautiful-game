import type { Agent } from './player';
import { SURFACES, type Surface, type SurfaceId } from './surface';

/* Physical constants for a size-5 football. */
export const G = 9.81;
export const BALL_R = 0.11;
const MASS = 0.43;
const INERTIA = (2 / 3) * MASS * BALL_R * BALL_R; // thin-shelled sphere
const AIR_K = 0.5 * 1.2 * Math.PI * BALL_R * BALL_R / MASS; // 0.5·ρ·A/m
const MAGNUS_K = AIR_K * BALL_R; // lift ≈ spin parameter (rω/v), so a = K·(ω×v)
const MAX_STEP = 1 / 120;

export interface V3 { x: number; y: number; z: number; }
export type ContactEvent = 'post' | 'bar' | 'net' | 'board' | null;

/** Drag coefficient with the drag crisis: a hard-struck ball is relatively slippery, a slow one draggy. */
function dragCd(speed: number): number { return speed < 12 ? 0.45 : speed > 20 ? 0.22 : 0.45 - ((speed - 12) / 8) * 0.23; }

/** Spin vector for a strike along `yaw` with sidespin (+ curls right) and topspin (+ dips, - floats/backspin), in rad/s. */
/** How hard a knuckleball wobbles: the sideways force per (m/s)² of pace at full strength. */
export const KNUCKLE_K = 0.0075;

export function spinVector(yaw: number, side: number, top: number): V3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: top * s, y: -side, z: -top * c };
}

/** Pure ball state and physics, shared by matches, free kicks, prediction and the kick solver. */
export class BallBody {
  x = 0; y = BALL_R; z = 0;
  vx = 0; vy = 0; vz = 0;
  /** Angular velocity (rad/s). Drives Magnus curve in the air and skid/roll/check on the ground. */
  wx = 0; wy = 0; wz = 0;
  /** A knuckleball: struck with next to no spin, it wobbles in the air, side to side and up and down, more the faster
   *  it's going. `knuckle` is how strongly (0: an ordinary ball), `knuckleSeed` picks its pattern and `knuckleT` is how
   *  far into its flight it is. The wobble is a fixed function of those, so a copy of the ball flies the same way (the
   *  director's checks stay exact); a bounce or a new strike ends it. */
  /** Bounces off the ground so far, and how hard the last one came down (m/s): for the sound. */
  bounces = 0; bounceSpeed = 0;
  knuckle = 0; knuckleSeed = 0; knuckleT = 0;
  radius = BALL_R;
  surface: Surface = SURFACES.dry;
  /** A futsal cage round the court: the ball comes back off it, and only leaves through a goal mouth. */
  cage: Cage | null = null;

  speed() { return Math.hypot(this.vx, this.vz); }
  speed3() { return Math.hypot(this.vx, this.vy, this.vz); }
  onGround() { return this.y <= this.radius + 0.005 && Math.abs(this.vy) < 0.05; }
  copyFrom(b: BallBody) { this.x = b.x; this.y = b.y; this.z = b.z; this.vx = b.vx; this.vy = b.vy; this.vz = b.vz; this.wx = b.wx; this.wy = b.wy; this.wz = b.wz; this.surface = b.surface; this.cage = b.cage; this.knuckle = b.knuckle; this.knuckleSeed = b.knuckleSeed; this.knuckleT = b.knuckleT; return this; }
  setRolling() { this.wx = this.vz / this.radius; this.wz = -this.vx / this.radius; }

  /** Advance the physics by dt seconds (sub-stepped). Returns the last goal-frame contact, if any. */
  integrate(dt: number, goals?: GoalFrame[]): ContactEvent {
    let ev: ContactEvent = null;
    // With goals in play, sub-step by distance too so a fast ball cannot tunnel through a 6 cm post.
    const n = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-9), goals ? Math.ceil((this.speed3() * dt) / 0.04) : 1); const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.step(h);
      if (this.cage && this.offCage(this.cage)) ev = ev ?? 'board';
      if (goals) for (const g of goals) { const e = collideGoal(this, g, h); if (e) ev = e; }
    }
    return ev;
  }

  private step(h: number) {
    const r = this.radius, s = this.surface;
    const airborne = this.y > r + 0.005 || this.vy > 0.05;
    const sp = this.speed3();
    // aerodynamic drag
    const k = AIR_K * dragCd(sp) * sp;
    let ax = -k * this.vx, ay = -k * this.vy, az = -k * this.vz;
    if (airborne) {
      ay -= G;
      // Magnus force a = K (ω × v), capped at a lift coefficient of 0.4
      let mx = this.wy * this.vz - this.wz * this.vy, my = this.wz * this.vx - this.wx * this.vz, mz = this.wx * this.vy - this.wy * this.vx;
      const mag = Math.hypot(mx, my, mz) * MAGNUS_K, cap = AIR_K * 0.4 * sp * sp;
      const f = mag > cap && mag > 0 ? cap / mag : 1;
      ax += mx * MAGNUS_K * f; ay += my * MAGNUS_K * f; az += mz * MAGNUS_K * f;
      const decay = Math.exp(-0.08 * h); this.wx *= decay; this.wy *= decay; this.wz *= decay;
      if (this.knuckle > 0 && sp > 8) {
        // the wobble: two slow swings across the line and up and down (a few a second), with a force like the Magnus
        // force's, growing with the square of the pace (a 30 m/s knuckleball moves about a foot or two; a soft one hardly)
        this.knuckleT += h; const t = this.knuckleT, q = this.knuckleSeed;
        const side = Math.sin(t * 4.6 + q * 6.28) * 0.55 + Math.sin(t * 7.9 + q * 17.3) * 0.45;
        const up = (Math.sin(t * 5.7 + q * 11.1) * 0.6 + Math.sin(t * 9.1 + q * 23.7) * 0.4) * 0.6;
        const a = this.knuckle * KNUCKLE_K * sp * sp; const hs = Math.hypot(this.vx, this.vz) || 1;
        ax += (-this.vz / hs) * side * a; az += (this.vx / hs) * side * a; ay += up * a;
      }
    }
    this.vx += ax * h; this.vy += ay * h; this.vz += az * h;
    this.x += this.vx * h; this.y += this.vy * h; this.z += this.vz * h;

    if (this.y <= r) {
      if (this.vy < -0.7) {
        // Bounce: restitution on the normal, friction impulse (bounded by μ·Jn) on the contact point.
        const vin = -this.vy; this.knuckle = 0; this.bounces++; this.bounceSpeed = vin;
        const e = s.bounce * (1 - Math.min(0.3, vin / 40));
        this.vy = e * vin;
        this.y = r + (r - this.y) * e;
        this.contactFriction(s.mu * (1 + e) * vin);
        this.wy *= 0.7;
      } else {
        this.y = r; this.vy = 0;
      }
    }
    if (this.y <= r + 1e-6 && this.vy === 0) this.ground(h);
  }

  /** Off the cage: the boards (lively, up to their top) and the fence above them (it gives, so less comes back). The
   *  end walls stop short of the goal mouth, under the bar. Returns true if it hit. */
  private offCage(c: Cage): boolean {
    const r = this.radius; let hit = false;
    const bounce = (vn: number) => { const e = this.y < c.board ? 0.62 : 0.3; return -vn * e; };
    if (Math.abs(this.z) > c.hz - r && this.vz * Math.sign(this.z) > 0) {
      this.z = Math.sign(this.z) * (c.hz - r); this.vz = bounce(this.vz); this.vx *= 0.88; this.wx *= -0.4; this.wy *= 0.5; this.wz *= 0.6; hit = true;
    }
    const mouth = Math.abs(this.z) < c.gapHalf && this.y < c.gapTop;
    if (!mouth && Math.abs(this.x) > c.hx - r && this.vx * Math.sign(this.x) > 0 && Math.abs(this.x) < c.hx + 0.6) {
      this.x = Math.sign(this.x) * (c.hx - r); this.vx = bounce(this.vx); this.vz *= 0.88; this.wz *= -0.4; this.wy *= 0.5; this.wx *= 0.6; hit = true;
    }
    return hit;
  }

  /** Apply a tangential friction impulse of at most `maxDv` (as velocity change) toward rolling without slipping. */
  private contactFriction(maxDv: number) {
    const r = this.radius;
    const vcx = this.vx + this.wz * r, vcz = this.vz - this.wx * r;
    const vc = Math.hypot(vcx, vcz);
    if (vc < 1e-6) return;
    const dv = Math.min(maxDv, 0.4 * vc); // 0.4·vc removes all slip for a hollow sphere
    const jx = -dv * vcx / vc * MASS, jz = -dv * vcz / vc * MASS;
    this.vx += jx / MASS; this.vz += jz / MASS;
    this.wx += (-r * jz) / INERTIA; this.wz += (r * jx) / INERTIA;
  }

  private ground(h: number) {
    const r = this.radius, s = this.surface;
    const vcx = this.vx + this.wz * r, vcz = this.vz - this.wx * r;
    if (Math.hypot(vcx, vcz) > 0.03) {
      this.contactFriction(s.mu * G * h); // skidding: backspin checks, topspin kicks on
    } else {
      const hs = Math.hypot(this.vx, this.vz);
      if (hs > 0) {
        const dec = (s.rollC * G + s.rollV * hs) * h;
        if (dec >= hs) { this.vx = 0; this.vz = 0; } else { this.vx *= (hs - dec) / hs; this.vz *= (hs - dec) / hs; }
      }
      this.setRolling();
    }
    this.wy *= Math.exp(-4 * h);
  }
}

/** A futsal cage: the inner faces of the side walls (|z| = hz) and end walls (|x| = hx), the goal mouth left open
 *  (|z| < gapHalf, below gapTop), and the height of the solid boards (the fence above them). */
export interface Cage { hx: number; hz: number; gapHalf: number; gapTop: number; board: number; }

/** A goal: posts and crossbar on the goal line plus the net behind it. `side` is +1 for the goal at +x. */
export interface GoalFrame { lineX: number; side: 1 | -1; halfW: number; height: number; depth: number; }
const POST_R = 0.06;

function segPoint(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / (dx * dx + dy * dy + dz * dz)));
  return { x: ax + dx * t, y: ay + dy * t, z: az + dz * t };
}

/** Collide the ball with one goal's woodwork and net. */
export function collideGoal(b: BallBody, g: GoalFrame, h: number): ContactEvent {
  const r = b.radius; let ev: ContactEvent = null;
  // quick reject
  if (Math.abs(b.x - g.lineX) > g.depth + 1 || Math.abs(b.z) > g.halfW + 1.5 || b.y > g.height + 1) return null;
  const segs: Array<[number, number, number, number, number, number, 'post' | 'bar']> = [
    [g.lineX, 0, -g.halfW, g.lineX, g.height, -g.halfW, 'post'],
    [g.lineX, 0, g.halfW, g.lineX, g.height, g.halfW, 'post'],
    [g.lineX, g.height, -g.halfW, g.lineX, g.height, g.halfW, 'bar'],
  ];
  for (const [ax, ay, az, bx, by, bz, kind] of segs) {
    const c = segPoint(b.x, b.y, b.z, ax, ay, az, bx, by, bz);
    let nx = b.x - c.x, ny = b.y - c.y, nz = b.z - c.z; const d = Math.hypot(nx, ny, nz);
    if (d < r + POST_R && d > 1e-6) {
      nx /= d; ny /= d; nz /= d;
      b.x = c.x + nx * (r + POST_R); b.y = c.y + ny * (r + POST_R); b.z = c.z + nz * (r + POST_R);
      const vn = b.vx * nx + b.vy * ny + b.vz * nz;
      if (vn < 0) {
        b.vx -= 1.55 * vn * nx; b.vy -= 1.55 * vn * ny; b.vz -= 1.55 * vn * nz;
        b.vx *= 0.92; b.vy *= 0.92; b.vz *= 0.92; b.wx *= 0.5; b.wy *= 0.5; b.wz *= 0.5;
        if (-vn > 1.5) ev = kind;
      }
    }
  }
  const depthIn = (b.x - g.lineX) * g.side; // >0 behind the line
  if (depthIn > 0 && depthIn < g.depth + r) {
    const insideMouth = Math.abs(b.z) < g.halfW && b.y < g.height;
    if (insideMouth) {
      const damp = Math.exp(-2.5 * h); b.vx *= damp; b.vz *= damp;
      if (depthIn > g.depth - r) { b.x = g.lineX + g.side * (g.depth - r); if (b.vx * g.side > 0) { b.vx = -b.vx * 0.12; b.vz *= 0.5; b.vy *= 0.6; ev = ev ?? 'net'; } }
      if (Math.abs(b.z) > g.halfW - r) { b.z = Math.sign(b.z) * (g.halfW - r); if (b.vz * Math.sign(b.z) > 0) { b.vz = -b.vz * 0.2; b.vx *= 0.6; } }
      if (b.y > g.height - r) { b.y = g.height - r; if (b.vy > 0) b.vy = -b.vy * 0.2; }
    } else if (Math.abs(b.z) >= g.halfW && Math.abs(b.z) < g.halfW + r && b.y < g.height) {
      b.z = Math.sign(b.z) * (g.halfW + r); if (b.vz * Math.sign(b.z) < 0) { b.vz = -b.vz * 0.3; b.vx *= 0.7; } // outside of the side netting
    } else if (Math.abs(b.z) < g.halfW && b.y >= g.height && b.y < g.height + r) {
      b.y = g.height + r; if (b.vy < 0) { b.vy = Math.abs(b.vy) * 0.3; b.vx *= 0.8; } // on top of the net
    }
  }
  return ev;
}

/** The match ball: physics body plus game bookkeeping (who controls it, last touch, shots in flight). */
export class Ball extends BallBody {
  /** The player in control (dribbling, or a keeper holding it). The ball itself is always free unless `held`. */
  owner: Agent | null = null;
  /** True while a goalkeeper has it in his hands. */
  held = false;
  lastTouch: Agent | null = null;
  lastTouchTeam = -1;
  lastTouchTime = -10;
  /** Time since last strike. */
  flight = 0;
  inFlightShot: { team: number; target: V3 | null } | null = null;
  /** Previous step position, for render interpolation and line crossing. */
  px = 0; py = BALL_R; pz = 0;

  reset(x = 0, z = 0) {
    this.x = x; this.z = z; this.y = this.radius; this.vx = this.vy = this.vz = 0; this.wx = this.wy = this.wz = 0;
    this.owner = null; this.held = false; this.inFlightShot = null; this.px = x; this.py = this.y; this.pz = z;
  }

  /** Strike the ball: full 3D velocity and spin. */
  strike(v: V3, w: V3, by: Agent | null, time: number) {
    this.vx = v.x; this.vy = v.y; this.vz = v.z; this.wx = w.x; this.wy = w.y; this.wz = w.z;
    this.owner = null; this.held = false; this.flight = 0; this.knuckle = 0;
    if (by) { this.lastTouch = by; this.lastTouchTeam = by.team; this.lastTouchTime = time; }
    if (this.y < this.radius + 0.01 && this.vy > 0) this.y = this.radius + 0.01;
  }

  update(dt: number, goals?: GoalFrame[]): ContactEvent {
    this.px = this.x; this.py = this.y; this.pz = this.z;
    if (this.held) return null;
    this.flight += dt;
    return this.integrate(dt, goals);
  }
}

/* ------------------------------ prediction ------------------------------ */
export interface PathPoint { t: number; x: number; y: number; z: number; vx: number; vz: number; }
const scratch = new BallBody();
/** Simulate the ball forward (ignoring players and goals), sampling every `step` seconds. `asSeen`: the flight as a
 *  player reads it, without a knuckleball's wobble (he can't know which way it'll go). */
export function predictPath(b: BallBody, duration = 3, step = 1 / 30, asSeen = false): PathPoint[] {
  const s = scratch.copyFrom(b); if (asSeen) s.knuckle = 0; const out: PathPoint[] = [{ t: 0, x: s.x, y: s.y, z: s.z, vx: s.vx, vz: s.vz }];
  for (let t = step; t <= duration + 1e-9; t += step) { s.integrate(step); out.push({ t, x: s.x, y: s.y, z: s.z, vx: s.vx, vz: s.vz }); if (s.speed3() < 0.05 && s.y <= s.radius + 0.001) break; }
  return out;
}

/** Where a ball in the air first comes down (ignoring players): the full flight is simulated, however long, and the
 *  touchdown is interpolated between steps. Also returns how long until then, and the highest point still to come. */
const landScratch = new BallBody();
export function predictLanding(b: BallBody, maxT = 8): { x: number; z: number; t: number; apex: number } | null {
  const s = landScratch.copyFrom(b); const h = 1 / 120; let t = 0; let apex = s.y;
  if (s.y <= s.radius + 0.02 && s.vy <= 0.05) return null;
  while (t < maxT) {
    const px = s.x, py = s.y, pz = s.z, pvy = s.vy;
    s.integrate(h); t += h; apex = Math.max(apex, s.y);
    if (pvy < 0 && s.vy >= 0) { // the first bounce happened during this step
      const k = Math.max(0, Math.min(1, (py - s.radius) / Math.max(1e-6, -pvy * h)));
      return { x: px + (s.x - px) * k, z: pz + (s.z - pz) * k, t: t - h + h * k, apex };
    }
  }
  return null;
}

/** Where a ball will come to rest (or how far it has got after `maxT` s), ignoring players. */
const restScratch = new BallBody();
export function predictRest(b: BallBody, maxT = 8): { x: number; z: number; t: number } {
  const s = restScratch.copyFrom(b); const h = 1 / 60; let t = 0;
  while (t < maxT && (s.speed3() > 0.4 || s.y > s.radius + 0.02)) { s.integrate(h); t += h; }
  return { x: s.x, z: s.z, t };
}

/* ------------------------------ ground pass tables ------------------------------ */
const ARRIVE = 10; // passes arrive with pace
const passTables = new Map<string, Array<{ v0: number; dist: number; time: number }>>();
function passTable(surface: Surface, arrive: number) {
  const key = `${surface.id}:${arrive}`;
  let t = passTables.get(key);
  if (t) return t;
  t = [];
  const b = new BallBody(); b.surface = surface;
  for (let v0 = Math.max(3, arrive + 0.5); v0 <= 32; v0 += 0.5) {
    b.x = 0; b.y = BALL_R; b.z = 0; b.vx = v0; b.vy = 0; b.vz = 0; b.setRolling(); b.wy = 0;
    let time = 0; while (b.vx > arrive && time < 8) { b.integrate(1 / 60); time += 1 / 60; }
    t.push({ v0, dist: b.x, time });
  }
  passTables.set(key, t); return t;
}
function passLookup(dist: number, surface: Surface, arrive: number) {
  const tab = passTable(surface, arrive);
  if (dist <= tab[0].dist) return { v0: tab[0].v0, time: tab[0].time * dist / Math.max(1e-3, tab[0].dist) };
  for (let i = 1; i < tab.length; i++) if (tab[i].dist >= dist) { const a = tab[i - 1], c = tab[i]; const k = (dist - a.dist) / Math.max(1e-6, c.dist - a.dist); return { v0: a.v0 + (c.v0 - a.v0) * k, time: a.time + (c.time - a.time) * k }; }
  const last = tab[tab.length - 1]; return { v0: last.v0, time: last.time * dist / Math.max(1, last.dist) };
}
/** How far a ball rolling at `speed` m/s runs on before it stops, on this surface. */
export function rollOut(speed: number, surface: Surface = SURFACES.dry): number {
  if (speed <= 0.45) return 0;
  const tab = passTable(surface, 0.4);
  if (speed <= tab[0].v0) return tab[0].dist * speed / tab[0].v0;
  for (let i = 1; i < tab.length; i++) if (tab[i].v0 >= speed) { const a = tab[i - 1], c = tab[i]; return a.dist + (c.dist - a.dist) * (speed - a.v0) / (c.v0 - a.v0); }
  return tab[tab.length - 1].dist;
}
/* ------------------------------ a struck ball's journey along the ground ------------------------------ */
/** The ways a pass along the ground is struck: rolled, or clipped a foot or two off the turf (launch angle, radians).
 *  A rolled ball keeps its pace a long way; a clipped one is quick through the air and checks when it lands. */
export const GROUND_LOFTS = [0, 0.13, 0.2];
const ROLL_DT = 0.05, ROLL_N = 110, ROLL_V0 = 8, ROLL_V1 = 34;
const rollProfiles = new Map<string, { d: Float32Array[]; v: Float32Array[] }>();
function rollProfile(surface: Surface, loft: number) {
  const key = `${surface.id}:${loft}`; let p = rollProfiles.get(key); if (p) return p;
  p = { d: [], v: [] }; const b = new BallBody(); b.surface = surface; const th = GROUND_LOFTS[loft];
  for (let v0 = ROLL_V0; v0 <= ROLL_V1; v0++) {
    const d = new Float32Array(ROLL_N), v = new Float32Array(ROLL_N);
    b.x = 0; b.y = BALL_R; b.z = 0; b.vx = v0 * Math.cos(th); b.vy = v0 * Math.sin(th); b.vz = 0; b.wx = b.wy = b.wz = 0; if (th === 0) { b.setRolling(); b.wy = 0; }
    for (let i = 0; i < ROLL_N; i++) { d[i] = b.x; v[i] = Math.max(0, b.vx); for (let k = 0; k < 6; k++) b.integrate(ROLL_DT / 6); }
    p.d.push(d); p.v.push(v);
  }
  rollProfiles.set(key, p); return p;
}
/** Where a ball struck at `v0` m/s (rolled, or clipped: `loft` indexes GROUND_LOFTS) has got to after `t` seconds, and
 *  how fast it's still going along the ground. */
export function rollAt(v0: number, t: number, surface: Surface = SURFACES.dry, loft = 0): { d: number; v: number } {
  const p = rollProfile(surface, loft); const vi = Math.max(0, Math.min(ROLL_V1 - ROLL_V0 - 1e-6, v0 - ROLL_V0)); const i0 = Math.floor(vi), fv = vi - i0;
  const ti = Math.max(0, Math.min(ROLL_N - 1 - 1e-6, t / ROLL_DT)); const j0 = Math.floor(ti), ft = ti - j0;
  const at = (arr: Float32Array[], i: number) => arr[i][j0] + (arr[i][j0 + 1] - arr[i][j0]) * ft;
  return { d: at(p.d, i0) + (at(p.d, i0 + 1) - at(p.d, i0)) * fv, v: at(p.v, i0) + (at(p.v, i0 + 1) - at(p.v, i0)) * fv };
}
/** When that ball has travelled `dist` metres (-1 if it never gets there). */
export function rollTime(v0: number, dist: number, surface: Surface = SURFACES.dry, loft = 0): number {
  if (rollAt(v0, ROLL_DT * (ROLL_N - 1), surface, loft).d < dist) return -1;
  let lo = 0, hi = ROLL_DT * (ROLL_N - 1); for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2; if (rollAt(v0, mid, surface, loft).d >= dist) hi = mid; else lo = mid; }
  return hi;
}

/** Launch speed for a ground pass that arrives `dist` metres away still rolling at `arrive` m/s, on this surface. */
export function passSpeedFor(dist: number, surface: Surface = SURFACES.dry, arrive = ARRIVE): number { return passLookup(dist, surface, arrive).v0; }
export function passTimeFor(dist: number, surface: Surface = SURFACES.dry, arrive = ARRIVE): number { return passLookup(dist, surface, arrive).time; }

/** A ground pass that covers `dist` metres in `time` seconds: its launch speed and the pace it arrives with.
 *  If that is impossible the closest achievable (fastest firm pass, or a gentle one that arrives late) is returned. */
export function passForTime(dist: number, time: number, surface: Surface = SURFACES.dry): { v0: number; arrive: number; time: number } {
  let prev: { v0: number; arrive: number; time: number } | null = null;
  for (let arrive = 2; arrive <= 14; arrive += 1) {
    const cur = { ...passLookup(dist, surface, arrive), arrive };
    if (cur.time <= time) {
      if (!prev) return cur;
      const k = (prev.time - time) / Math.max(1e-6, prev.time - cur.time);
      return { v0: prev.v0 + (cur.v0 - prev.v0) * k, arrive: prev.arrive + (cur.arrive - prev.arrive) * k, time };
    }
    prev = cur;
  }
  return prev!;
}

/* ------------------------------ kick solver ------------------------------ */
export interface KickSolution { v: V3; w: V3; yaw: number; pitch: number; time: number; }

/** Find the launch direction that sends a ball struck at `speed` with the given side/top spin through `target`
 *  (a point in space, reached when the ball has travelled the horizontal distance to it). Accounts for drag, Magnus and spin.
 *  Pitch is found by bisection on a monotonic error (a ball that lands short counts as "too low"); `pitchHint` >= 0.5
 *  asks for the high, lofted arc instead of the direct one. */
export function solveKick(from: V3, target: V3, speed: number, side: number, top: number, surface: Surface, pitchHint?: number): KickSolution {
  const dx = target.x - from.x, dz = target.z - from.z; const D = Math.max(0.5, Math.hypot(dx, dz));
  const yaw0 = Math.atan2(dz, dx); const fx = Math.cos(yaw0), fz = Math.sin(yaw0);
  const b = new BallBody(); b.surface = surface;
  const sim = (yaw: number, pitch: number) => {
    const w = spinVector(yaw, side, top);
    b.x = from.x; b.y = Math.max(BALL_R, from.y); b.z = from.z;
    b.vx = Math.cos(yaw) * Math.cos(pitch) * speed; b.vz = Math.sin(yaw) * Math.cos(pitch) * speed; b.vy = Math.sin(pitch) * speed;
    b.wx = w.x; b.wy = w.y; b.wz = w.z;
    let t = 0, px = b.x, py = b.y, pz = b.z, prog = 0, prevVy = b.vy;
    while (t < 6) {
      px = b.x; py = b.y; pz = b.z; prevVy = b.vy;
      b.integrate(1 / 120); t += 1 / 120;
      prog = (b.x - from.x) * fx + (b.z - from.z) * fz;
      if (prog >= D) break;
      // landed (first bounce) before reaching the target plane: too low, by how far it fell short
      if (prevVy < 0 && b.vy >= 0 && t > 0.05 && target.y > BALL_R + 0.05) return { errH: -(D - prog) * 0.2 - 0.5, lat: 0, t };
      if (b.speed3() < 0.3) return { errH: -(D - prog) * 0.2 - 0.5, lat: 0, t };
    }
    const p0 = (px - from.x) * fx + (pz - from.z) * fz; const k = prog > p0 ? Math.max(0, Math.min(1, (D - p0) / (prog - p0))) : 1;
    const cx = px + (b.x - px) * k, cy = py + (b.y - py) * k, cz = pz + (b.z - pz) * k;
    return { errH: prog >= D ? cy - target.y : -(D - prog) * 0.2 - 0.5, lat: -(cx - from.x) * fz + (cz - from.z) * fx, t };
  };
  const high = (pitchHint ?? 0) >= 0.5;
  let lo = high ? 0.55 : -0.25, hi = high ? 1.25 : 0.75;
  let yaw = yaw0, pitch = pitchHint ?? 0.2, time = 0;
  for (let outer = 0; outer < 4; outer++) {
    // bisection on pitch for the current yaw
    let a = lo, c = hi; let ea = sim(yaw, a).errH, ec = sim(yaw, c).errH;
    if (Math.sign(ea) === Math.sign(ec)) pitch = Math.abs(ea) < Math.abs(ec) ? a : c;
    else {
      for (let i = 0; i < 18; i++) { const mid = (a + c) / 2; const em = sim(yaw, mid).errH; if (Math.sign(em) === Math.sign(ea)) { a = mid; ea = em; } else { c = mid; ec = em; } }
      pitch = (a + c) / 2;
    }
    const r = sim(yaw, pitch); time = r.t;
    if (Math.abs(r.lat) < 0.02) break;
    yaw -= Math.atan2(r.lat, D);
  }
  const w = spinVector(yaw, side, top);
  return { v: { x: Math.cos(yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: Math.sin(yaw) * Math.cos(pitch) * speed }, w, yaw, pitch, time };
}
