import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, allPlayers, rosterOf, startingXI } from '../shared/teams';

const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
const B = () => ({ down: false, justPressed: false, justReleased: false, heldTime: 0 });
const pad = (): any => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: B(), pass: B(), shoot: B(), through: B(), lob: B(), switch: B(), slide: B(), finesse: B(), shield: B(), loft: B(), skillMod: B(), pause: B(), touchCurl: 0, passKey: false, lastSource: 'gamepad' });

/** One pass between two players on an empty pitch: `dist` metres, the receiver standing (or running at `rv` m/s). */
function play(kind: 'pass' | 'lob' | 'through', dist: number, power: number, rv = 0, lofted = false) {
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  const D = m.teams[0].attackDir; m.controlBasis = { right: { x: 0, z: D }, forward: { x: D, z: 0 } };
  m.agents.forEach((a, i) => { a.pos = { x: -D * 50 + (i % 3), z: -33 + i * 0.6 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; (m as any).markOffside = () => {};
  const p = m.teams[0].agents[6], r = m.teams[0].agents[9]; const ang = rv ? 0.3 : 0.8; const dir = { x: D * Math.cos(ang), z: Math.sin(ang) };
  const p0 = { x: -D * 27, z: -Math.sin(ang) * dist / 2 }; p.pos = { ...p0 }; p.prevPos = { ...p0 }; p.heading = dir;
  r.pos = v2.add(p0, v2.scale(dir, dist)); r.prevPos = { ...r.pos }; r.heading = rv ? { x: D, z: 0 } : v2.scale(dir, -1);
  (m as any).setControlled(p); m.ball.reset(p.pos.x + dir.x * 0.42, p.pos.z + dir.z * 0.42); m.ball.owner = p;
  let kicked = -1, got = -1, apex = 0, out = false; let rAt = { ...r.pos }; let land: { x: number; z: number } | null = null;
  m.on((e) => { if (e.type === 'kick' && e.agent === p && kicked < 0) kicked = m.time; if (e.type === 'out') out = true; });
  m.startKick(p, kind, power, dir, { targetAgent: r, lofted });
  for (let i = 0; i < 60 * 7 && got < 0 && !out; i++) {
    if (kicked < 0) { r.vel = { x: D * rv, z: 0 }; rAt = { ...r.pos }; }
    (m as any).idleTime = 0; m.update(1 / 60, pad()); const b = m.ball; // (a player who is there, just not touching the stick)
    if (kicked > 0) { apex = Math.max(apex, b.y); if (!land && apex > 0.6 && b.y < 0.25 && m.time - kicked > 0.25) land = { x: b.x, z: b.z }; }
    if (kicked > 0 && b.owner === r) got = m.time;
  }
  const where = rv ? v2.add(rAt, { x: D * rv * Math.max(0, m.time - kicked), z: 0 }) : rAt;
  return { m, p, received: got > 0, time: got - kicked, off: v2.dist(r.pos, where), apex, range: m.passRange(p), landed: land ? v2.dist(land, p0) : 0, out };
}
const tally = (label: string, f: () => ReturnType<typeof play>, n: number, maxTime: number, maxOff: number) => {
  let rec = 0, clean = 0, t = 0;
  for (let i = 0; i < n; i++) { const r = f(); if (r.received) { rec++; t += r.time; if (r.time < maxTime && r.off < maxOff) clean++; } }
  console.log(`  ${label}: received ${rec}/${n}, first time ${clean}/${n}, about ${(t / Math.max(1, rec)).toFixed(1)} s`);
  assert.equal(rec, n, `${label}: every one reaches him`); assert.ok(clean >= n - 1, `${label}: ${clean}/${n} taken cleanly where he was`);
};

test('range: an average passer can find a man about as far as the halfway line is from the goal line', () => {
  const ps = allPlayers().filter((x) => x.position !== 'GK'); const avg = ps.reduce((s, x) => s + x.attrs.passing, 0) / ps.length / 99;
  const range = 34 + 24 * avg; console.log(`  average outfield passing ${(avg * 99).toFixed(0)}: range ${range.toFixed(0)} m`);
  assert.ok(Math.abs(range - 52.5) < 3, `${range.toFixed(1)} m`);
  // asked for more than that, it comes down at full stretch, short of him
  const r = play('lob', 68, 1); console.log(`  a 68 m ball from a ${r.range.toFixed(0)} m passer came down ${r.landed.toFixed(0)} m out`);
  assert.ok(r.landed > r.range - 6 && r.landed < r.range + 4, `landed ${r.landed.toFixed(0)} m out`);
});

test('long passes along the ground: firm, on target and there in a couple of seconds at 30, 40 and 50 m', () => {
  for (const d of [30, 40, 50]) for (const p of [0.4, 1]) tally(`${d} m, ${p === 1 ? 'held' : 'tapped'}`, () => play('pass', d, p), 4, d * 0.075, 5.5);
});

test('long lofted passes: tapped or held, they drop on him and he kills them first time at 30, 40 and 50 m', () => {
  for (const d of [30, 40, 50]) for (const p of [0.3, 0.7, 1]) tally(`${d} m, power ${p}`, () => play('lob', d, p), 5, d * 0.03 + 2.2, 5);
  // (a long ball is a raking pass, not a balloon)
  const high = play('lob', 50, 0.3); assert.ok(high.apex < 11, `a tapped 50 m ball peaks at ${high.apex.toFixed(1)} m`);
});

test('long balls to a man on the move: led by their time in the air, he takes them on his run', () => {
  for (const d of [25, 38]) tally(`lofted pass to a runner ${d} m away`, () => play('lob', d, 0.6, 5.5), 4, 5.2, 9);
  for (const d of [22, 34]) tally(`lofted through ball, runner ${d} m away`, () => play('through', d, 0.8, 7, true), 4, 4.5, 9);
  for (const d of [35, 45]) tally(`ground pass to a runner ${d} m away`, () => play('pass', d, 0.6, 5), 4, 3.6, 13);
});
