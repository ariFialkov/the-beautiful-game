import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, FK_RUNUP } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { BallBody, BALL_R, predictPath, solveKick } from '../src/game/ball';
import { SURFACES } from '../src/game/surface';
import { SpinGesture, type SpinKind } from '../src/game/spinGesture';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), ...o }) as any;
const seeded = <T>(seed: number, f: () => T): T => { const r = Math.random; let s = seed; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647); try { return f(); } finally { Math.random = r; } };

// ------------------------------------------------------------------ the gestures
const draw = (pts: Array<[number, number]>) => { const g = new SpinGesture(); for (const [x, y] of pts) for (let i = 0; i < 3; i++) g.feed(x, y); return g.spin; };
const D: [number, number] = [0, -1], U: [number, number] = [0, 1], L: [number, number] = [-1, 0], R: [number, number] = [1, 0], O: [number, number] = [0, 0];
const DR: [number, number] = [0.7, -0.7], UR: [number, number] = [0.7, 0.7], DL: [number, number] = [-0.7, -0.7], UL: [number, number] = [-0.7, 0.7];

test('spin gestures: rolls round either side curl, flicks put top / back spin on, down-up-down is a knuckleball', () => {
  const cases: Array<[string, Array<[number, number]>, SpinKind, number?]> = [
    ['down, round the right, up', [D, DR, R, UR, U], 'curlL', 1],
    ['down, round the left, up', [D, DL, L, UL, U], 'curlR', 1],
    ['a quarter roll: half the curl', [D, DR, R], 'curlL', 0.5],
    ['down then up', [D, O, U], 'top'],
    ['up then down', [U, O, D], 'back'],
    ['down, up, down', [D, O, U, O, D], 'knuckle'],
    ['keys one after another: down, right, up', [D, O, R, O, U], 'curlL'],
    ['keys: down, left, up', [D, O, L, O, U], 'curlR'],
    ['just held down', [D, D, D], 'none'],
    ['a sideways wiggle', [L, O, R, O, L], 'none'],
    ['a roll, then down-up-down: the latest gesture counts', [D, DR, R, UR, U, O, D, O, U, O, D], 'knuckle'],
  ];
  for (const [name, pts, kind, amount] of cases) {
    const s = draw(pts);
    assert.equal(s.kind, kind, name);
    if (amount !== undefined) assert.equal(s.amount, amount, name);
  }
});

// ------------------------------------------------------------------ in the match
function setup() {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  for (let i = 0; i < 30; i++) m.update(1 / 60, pad());
  const at = m.teams[0].attackDir;
  (m as any).restart('freekick', 0, { x: at * (52.5 - 25), z: 0 });
  m.controlBasis = { right: { x: 0, z: at }, forward: { x: at, z: 0 } };
  const fk = m.freeKick!;
  for (const w of fk.wall) { w.pos = { x: w.pos.x, z: 30 }; w.prevPos = { ...w.pos }; } // (out of the way)
  const gk = m.teams[1].agents[0]; gk.pos = { x: 0, z: -30 }; gk.prevPos = { ...gk.pos };
  for (let i = 0; i < 70; i++) m.update(1 / 60, pad());
  return { m, fk, at };
}
/** Your free kick: power held, released, the gesture drawn in the run-up, then shoot again right on the strike. */
function take(gesture: Array<[number, number]>) {
  const { m, fk, at } = setup(); const taker = fk.taker;
  for (let i = 0; i < 30; i++) m.update(1 / 60, pad({ shoot: btn(true, i === 0) }));
  m.update(1 / 60, pad({ shoot: btn(false, false, true) }));
  const rel = fk.releasedAt!;
  for (const p of gesture) for (let i = 0; i < 3; i++) m.update(1 / 60, pad({ aim: { x: p[0], y: p[1] } }));
  const spin = fk.spin.spin.kind; let pressed = false;
  const pts: { x: number; y: number; z: number }[] = []; let knuckle = 0;
  for (let i = 0; i < 60 * 4; i++) {
    const press = !pressed && m.time >= rel + FK_RUNUP - 0.07; if (press) pressed = true;
    m.update(1 / 60, pad({ shoot: btn(press, press) })); const b = m.ball;
    if (b.lastTouch === taker && !b.owner) { pts.push({ x: b.x, y: b.y, z: b.z }); knuckle = Math.max(knuckle, b.knuckle); }
    if (pts.length && (Math.abs(b.x) > 52.5 || b.lastTouch !== taker)) break;
  }
  return { m, pts, spin, knuckle, at };
}
/** How far the flight bows off the straight line from the strike to the goal line, toward screen right (+). */
function bowRight(pts: { x: number; z: number }[], at: number) {
  const s0 = pts[0], s1 = pts[pts.length - 1]; const dx = s1.x - s0.x, dz = s1.z - s0.z; const l = Math.hypot(dx, dz);
  // (+: to the right of the chord, looking along it toward the goal - screen right, with the camera behind the taker)
  let bow = 0; for (const p of pts) { const off = ((p.x - s0.x) * -dz + (p.z - s0.z) * dx) / l; if (Math.abs(off) > Math.abs(bow)) bow = off; }
  return bow * Math.sign(dx * at);
}
const apex = (pts: { y: number }[]) => Math.max(...pts.map((p) => p.y));

test('free kick spin: a curl to the left bends it to the left of the picture, to the right the other way; both still find the aim', () => {
  seeded(20261221, () => {
    const left = take([D, DR, R, UR, U, O]), right = take([D, DL, L, UL, U, O]);
    assert.equal(left.spin, 'curlL'); assert.equal(right.spin, 'curlR');
    for (const r of [left, right]) assert.ok(r.pts.length > 10 && Math.abs(r.pts[r.pts.length - 1].x) > 52.5, 'it reaches the goal line');
    const bl = bowRight(left.pts, left.at), br = bowRight(right.pts, right.at);
    // a ball bending to the left swings out to the right first: it bows to the right of the straight line
    assert.ok(bl > 0.4, `curl left bows ${bl.toFixed(2)} m to the right of the line`);
    assert.ok(br < -0.4, `curl right bows ${br.toFixed(2)} m`);
    for (const r of [left, right]) assert.ok(Math.abs(r.pts[r.pts.length - 1].z) < 1.6, `crossed at z ${r.pts[r.pts.length - 1].z.toFixed(2)} (aimed at the middle)`);
  });
});

test('free kick spin: topspin dips (struck higher, comes down onto the target), backspin flies flatter, a knuckleball wobbles', () => {
  seeded(20261222, () => {
    const none = take([]), top = take([D, O, U, O]), back = take([U, O, D, O]), knuck = take([D, O, U, O, D, O]);
    assert.equal(none.spin, 'none'); assert.equal(top.spin, 'top'); assert.equal(back.spin, 'back'); assert.equal(knuck.spin, 'knuckle');
    const a = { none: apex(none.pts), top: apex(top.pts), back: apex(back.pts) };
    assert.ok(a.top > a.none + 0.2 && a.none > a.back + 0.1, `apex: top ${a.top.toFixed(2)}, none ${a.none.toFixed(2)}, back ${a.back.toFixed(2)}`);
    assert.equal(knuck.knuckle, 1, 'struck as a knuckleball');
    assert.equal(none.knuckle, 0);
  });
});

test('free kicks are struck like shots: low and direct, even from range', () => {
  const m = setup().m;
  for (const [dist, maxApex] of [[20, 3.4], [26, 3.9], [32, 4.6]] as const) for (const p of [0.3, 0.6, 0.9]) {
    const sp = m.freeKickSpeed(p, dist);
    const s = solveKick({ x: 0, y: BALL_R, z: 0 }, { x: dist, y: 2.0, z: 2.4 }, sp, -0.6 * 55, 18, SURFACES.dry);
    const b = new BallBody(); b.vx = s.v.x; b.vy = s.v.y; b.vz = s.v.z; b.wx = s.w.x; b.wy = s.w.y; b.wz = s.w.z; let top = 0;
    for (let t = 0; t < 4 && b.x < dist; t += 1 / 240) { b.integrate(1 / 240); top = Math.max(top, b.y); }
    assert.ok(top < maxApex, `${dist} m at power ${p} (${sp.toFixed(1)} m/s): apex ${top.toFixed(2)} m`);
  }
});

test('a knuckleball moves about in flight (more the harder it is hit), and nobody on the pitch can read it', () => {
  const fly = (speed: number, knuckle: number, seed: number) => {
    const b = new BallBody(); b.x = 0; b.y = BALL_R; b.vx = speed * 0.97; b.vy = speed * 0.18; b.knuckle = knuckle; b.knuckleSeed = seed;
    let maxDev = 0; const ref = new BallBody(); ref.x = 0; ref.y = BALL_R; ref.vx = b.vx; ref.vy = b.vy;
    for (let t = 0; t < 3 && b.x < 28; t += 1 / 120) { b.integrate(1 / 120); ref.integrate(1 / 120); maxDev = Math.max(maxDev, Math.hypot(b.z - ref.z, b.y - ref.y)); }
    return maxDev;
  };
  let fast = 0, slow = 0; const seeds = [0.11, 0.37, 0.52, 0.78, 0.93];
  for (const s of seeds) { fast += fly(30, 1, s) / seeds.length; slow += fly(20, 1, s) / seeds.length; }
  assert.ok(fast > 0.15 && fast < 1.4, `at 30 m/s it moves ${fast.toFixed(2)} m off the line`);
  assert.ok(fast > slow * 1.2, `harder hit, more movement (${fast.toFixed(2)} vs ${slow.toFixed(2)})`);
  // the players' and the keeper's read of the flight is the plain one: the wobble is what they can't see coming
  const b = new BallBody(); b.x = 0; b.y = BALL_R; b.vx = 29; b.vy = 5; b.knuckle = 1; b.knuckleSeed = 0.37;
  const real = predictPath(b, 1), seen = predictPath(b, 1, 1 / 30, true);
  const off = Math.max(...real.map((p, i) => Math.hypot(p.z - seen[i].z, p.y - seen[i].y)));
  assert.ok(off > 0.1, `what they read is not where it goes (${off.toFixed(2)} m apart)`);
});
