import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Motion } from '../src/game/motion';
import { B } from '../src/game/skeleton';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { generateMatchScript } from '../shared/script';
import { Rng } from '../shared/rng';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
import { Agent } from '../src/game/player';

type Stat = { n: number; bad: number; worst: number };
const S: Record<string, Record<string, Stat>> = {}; let cur = 'play';
const add = (k: string, v: number, ok: boolean) => { const g = (S[cur] ??= {}); const s = (g[k] ??= { n: 0, bad: 0, worst: 0 }); s.n++; if (!ok) { s.bad++; s.worst = Math.max(s.worst, v); } };
const down = new THREE.Vector3(0, -1, 0), d = new THREE.Vector3();
// hinge: rotation about local X only, within [lo, hi]
function hinge(q: THREE.Quaternion, lo: number, hi: number, key: string) {
  const w = Math.max(-1, Math.min(1, q.w)); const ang = 2 * Math.atan2(q.x * Math.sign(w || 1), Math.abs(w));
  const off = 2 * Math.asin(Math.min(1, Math.hypot(q.y, q.z)));
  add(key + ' angle', ang < lo ? lo - ang : ang - hi, ang >= lo - 0.05 && ang <= hi + 0.05);
  add(key + ' off-axis', off, off < 0.15);
}
// cone: the bone's direction (local -Y) in its parent frame: polar from straight down, by azimuth (forward / out / back / in)
function cone(q: THREE.Quaternion, out: number, lim: { f: number; o: number; b: number; i: number; free?: number }, key: string) {
  d.copy(down).applyQuaternion(q); const th = Math.acos(Math.max(-1, Math.min(1, -d.y))); if (lim.free && th > lim.free) { add(key, 0, true); return; } const fw = d.z, ou = d.x * out;
  const L = Math.hypot(fw, ou) || 1; const cf = fw / L, co = ou / L;
  const mx = (cf > 0 ? cf * cf * lim.f : cf * cf * lim.b) + (co > 0 ? co * co * lim.o : co * co * lim.i);
  add(key, th - mx, th <= mx + 0.05);
}
const orig = (Motion.prototype as any).solve;
(Motion.prototype as any).solve = function (...args: any[]) {
  orig.apply(this, args); const q = this.pose.q as THREE.Quaternion[];
  hinge(q[B.shinL], 0, 2.6, 'knee'); hinge(q[B.shinR], 0, 2.6, 'knee');
  hinge(q[B.foreL], -2.6, 0, 'elbow'); hinge(q[B.foreR], -2.6, 0, 'elbow');
  cone(q[B.thighL], 1, { f: 2.2, o: 1.0, b: 0.65, i: 0.45 }, 'hip'); cone(q[B.thighR], -1, { f: 2.2, o: 1.0, b: 0.65, i: 0.45 }, 'hip');
  cone(q[B.armL], 1, { f: 3.1, o: 3.1, b: 1.2, i: 1.2, free: 1.25 }, 'shoulder'); cone(q[B.armR], -1, { f: 3.1, o: 3.1, b: 1.2, i: 1.2, free: 1.25 }, 'shoulder');
  let sp = 0; for (const i of [B.spine1, B.spine2, B.chest]) sp += 2 * Math.acos(Math.min(1, Math.abs(q[i].w)));
  add('spine total', sp, sp < 1.4);
  const nk = 2 * Math.acos(Math.min(1, Math.abs(q[B.neck].w))) + 2 * Math.acos(Math.min(1, Math.abs(q[B.head].w)));
  add('neck+head', nk, nk < 1.5);
};
const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
function match(seed: number, script?: any) {
  let s = seed; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: script ?? null, durationSec: script?.durationSec ?? 600, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
}
// Every pose is held to what a body can do: knees and elbows only fold (and never sideways), hips and shoulders stay in
// their ranges, the spine and neck bend only so far - in play, celebrations and the menu figures.
test('anatomy: no joint goes outside a human range (play, celebrations, menu figures)', () => {
  cur = 'play'; { const m = match(3); for (let i = 0; i < 60 * 15; i++) m.update(1 / 60); }

// 2. celebrations
cur = 'celebrations';
for (const style of ['slide', 'leap', 'sky', 'badge']) {
  const script = generateMatchScript(new Rng('celeb-' + style), 'kickoff', 'draw', 2, 0.6); const m = match(5, script);
  for (let i = 0; i < 120; i++) m.update(1 / 60);
  const t = m.teams[0]; const st = t.agents.find((a) => a.role === 'ST') ?? t.agents[10];
  st.pos = { x: t.attackDir * 40, z: 6 }; st.prevPos = { ...st.pos }; st.vel = { x: t.attackDir * 6, z: -1 }; st.action = null;
  m.ball.owner = null; m.ball.lastTouch = st; m.ball.lastTouchTeam = 0; m.ball.lastTouchTime = m.time;
  (m as any).scoreGoal(0); const c = m.celebration!; c.style = style as any; st.action!.data.style = style;
  for (let i = 0; i < 60 * 6; i++) m.update(1 / 60);
}
// 3. menu puppets: idle, juggle, keeper ready, dive, run, kick
cur = 'puppets';
for (const [state, extra] of [['idle', {}], ['juggle', {}], ['keeperReady', {}], ['run', {}], ['dive', { duration: 1.25 }], ['kick', { duration: 0.6, strike: 0.17 }], ['celebrate', {}]] as const) {
  cur = 'puppet ' + state; const a = new Agent(rosterOf(home.id)[8], 0, 0); const mo = new Motion(a); a.isGK = state === 'keeperReady' || state === 'dive';
  for (let i = 0; i < 60 * 6; i++) {
    const t = i / 60; a.vel = state === 'run' ? { x: 0, z: 6 } : { x: 0, z: 0 }; if (state === 'run') a.pos = { x: 0, z: 6 * t };
    a.action = state === 'dive' ? { type: 'dive', t: t % 1.25, duration: 1.25, fired: true, dir: 1, data: { side: 1, hands: { x: 1.5, y: 1.2, z: 0 } } } as any
      : state === 'kick' ? { type: 'kick', t: t % 0.6, duration: 0.6, fired: true, dir: 1, data: { side: 'R', dir: { x: 0, z: 1 }, kind: 'shoot', strike: 0.17 } } as any
      : state === 'celebrate' ? { type: 'celebrate', t: 1 + (t % 4), duration: 99, fired: true, dir: 1, data: { style: ['slide', 'pump', 'leap', 'plane'][Math.floor(t / 1.5) % 4] } } as any : null;
    mo.update(1 / 60, { x: 0, y: state === 'juggle' ? 0.3 + Math.abs(Math.sin(t * 5)) : 0.11, z: 0.4 });
  }
}
  const bad: string[] = [];
  for (const [k, g] of Object.entries(S)) for (const [j, st] of Object.entries(g)) if (st.bad) bad.push(`${k}: ${j} ${st.bad}/${st.n} frames, by up to ${st.worst.toFixed(2)} rad`);
  assert.equal(bad.length, 0, bad.join('; '));
});
