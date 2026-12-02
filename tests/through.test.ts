import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
const B = () => ({ down: false, justPressed: false, justReleased: false, heldTime: 0 });
const pad = (o: any = {}): any => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: B(), pass: B(), shoot: B(), through: B(), lob: B(), switch: B(), slide: B(), finesse: B(), shield: B(), loft: B(), skillMod: B(), pause: B(), touchCurl: 0, passKey: false, lastSource: 'gamepad', ...o });

/** A through ball as it's played in a match: the passer in midfield with the ball, a striker `gap` m ahead of him
 *  between two centre-backs who are level with him (a yard goal-side, a few yards either side), and the through-ball
 *  button held for `hold` frames. `rv`: the striker's pace as it's played (he's timed his run to be level with them);
 *  `free`: left to himself before the pass, `back` m short of the line. The stick is held up the pitch afterwards. */
function through(gap: number, rv: number, hold: number, free = false, back = 0) {
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  const D = m.teams[0].attackDir; m.controlBasis = { right: { x: 0, z: D }, forward: { x: D, z: 0 } };
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: -D * 48 + (i % 3), z: -33 + i * 0.6 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null;
  const p = m.teams[0].agents[6], r = m.teams[0].agents[9]; const px = 2, rz = 4;
  p.pos = { x: D * px, z: -2 }; p.prevPos = { ...p.pos }; p.heading = { x: D, z: 0 };
  r.pos = { x: D * (px + gap - back - rv * (0.15 + hold / 60)), z: rz }; r.prevPos = { ...r.pos }; r.heading = { x: D, z: 0 };
  const cbs = [m.teams[1].agents[2], m.teams[1].agents[3]]; const cpos = [{ x: D * (px + gap + 1.2), z: rz + 3.5 }, { x: D * (px + gap + 1.2), z: rz - 5 }];
  const holdCbs = () => cbs.forEach((c, i) => { c.pos = { ...cpos[i] }; c.prevPos = { ...cpos[i] }; c.vel = { x: 0, z: 0 }; c.heading = { x: -D, z: 0 }; }); holdCbs();
  (m as any).setControlled(p); m.ball.reset(p.pos.x + D * 0.42, p.pos.z); m.ball.owner = p; m.possessionTeam = 0;
  let kicked = -1, v0 = 0, who = '', off = false, vKick = 0; let rk = { ...r.pos }; let took = 0, vTook = 0, into = 0;
  m.on((e) => { if (e.type === 'kick' && e.agent === p && kicked < 0) { kicked = m.time; vKick = r.vel.x * D; rk = { ...r.pos }; } if (e.type === 'offside') off = true; if (e.type === 'out' && !who) who = 'out'; });
  for (let i = 0; i < 60 * 8 && !who; i++) {
    if (kicked < 0) { holdCbs(); if (!free) r.vel = { x: D * rv, z: 0 }; }
    (m as any).idleTime = 0;
    m.update(1 / 60, pad({ move: kicked > 0 ? { x: 0.1, y: 1 } : { x: 0.02, y: 0.18 }, through: { down: i < hold, justPressed: i === 0, justReleased: i === hold, heldTime: 0 }, sprint: { ...B(), down: kicked > 0 } }));
    if (kicked > 0 && !v0) v0 = m.ball.speed3();
    if (kicked > 0 && m.ball.owner) { who = m.ball.owner === r ? 'runner' : m.ball.owner.team === 1 ? 'defender' : 'mate'; took = m.time - kicked; vTook = r.speed() / r.maxSpeed; into = v2.dist(r.pos, rk); }
    if (off) who = 'offside';
  }
  return { who, v0, took, vTook, into, vKick };
}

test('through balls: struck with pace into the space, and the runner takes them in his stride', () => {
  let ok = 0, n = 0; const N = 4;
  for (const [gap, rv] of [[10, 4], [10, 7.5], [18, 4], [18, 7.5], [26, 4], [26, 7.5]] as const) {
    let got = 0, v0 = 0, pace = 0, into = 0, t = 0;
    for (let k = 0; k < N; k++) { const r = through(gap, rv, 18); n++; v0 += r.v0 / N; if (r.who === 'runner') { got++; ok++; pace += r.vTook; into += r.into; t += r.took; } }
    console.log(`  striker ${gap} m ahead, moving ${rv} m/s: ${got}/${N} reach him; struck ${v0.toFixed(0)} m/s${got ? `, taken ${(into / got).toFixed(0)} m into the space after ${(t / got).toFixed(1)} s at ${(100 * pace / got).toFixed(0)}% of his top speed` : ''}`);
    assert.ok(v0 >= (gap < 14 ? 17 : 21), `${gap} m: struck with pace (${v0.toFixed(1)} m/s)`);
    if (got) { assert.ok(pace / got > 0.7, `${gap} m, ${rv}: he is running when he takes it (${(100 * pace / got).toFixed(0)}%)`); assert.ok(into / got > 4, `${gap} m: it was played into space (${(into / got).toFixed(1)} m)`); }
  }
  console.log(`  ${ok}/${n} through balls reached the runner`);
  assert.ok(ok >= n * 0.75, `${ok}/${n} reached him`);
});

test('through balls: the man it is for starts his run as you wind it up, and is moving when it is played', () => {
  // a striker five yards short of the last line, left to himself: without the wind-up he'd be coming short or standing
  let moving = 0; const N = 4; let v = 0;
  for (let k = 0; k < N; k++) { const r = through(20, 0, 22, true, 5); v += r.vKick / N; if (r.vKick > 2.5) moving++; }
  console.log(`  after a third of a second's wind-up he is going forward at ${v.toFixed(1)} m/s when it's struck`);
  assert.ok(moving >= N - 1, `${moving}/${N} were on the move`);
});

test('ground passes are struck firmly: a tap is a proper pass, a hold is zipped', () => {
  const pass = (hold: number) => {
    const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
      teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
    const D = m.teams[0].attackDir; m.controlBasis = { right: { x: 0, z: D }, forward: { x: D, z: 0 } };
    m.agents.forEach((a, i) => { a.pos = { x: -D * 46 + (i % 5), z: -30 + i * 2 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; }); m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; (m as any).markOffside = () => {}; // (a drill on an empty pitch: no offside)
    const p = m.teams[0].agents[6], r = m.teams[0].agents[9]; p.pos = { x: 0, z: 0 }; p.prevPos = { ...p.pos }; p.heading = { x: D, z: 0 };
    r.pos = { x: D * 16, z: 3 }; r.prevPos = { ...r.pos }; r.heading = { x: -D, z: 0 };
    (m as any).setControlled(p); m.ball.reset(D * 0.42, 0); m.ball.owner = p;
    let kicked = false, v0 = 0, got = false; m.on((e) => { if (e.type === 'kick' && e.agent === p) kicked = true; });
    for (let i = 0; i < 60 * 4 && !got; i++) { (m as any).idleTime = 0; m.update(1 / 60, pad({ pass: { down: i < hold, justPressed: i === 0, justReleased: i === hold, heldTime: 0 } })); if (kicked && !v0) v0 = m.ball.speed(); if (kicked && m.ball.owner === r) got = true; }
    return { v0, got };
  };
  const tap = pass(4), held = pass(28);
  console.log(`  16 m pass: tapped ${tap.v0.toFixed(1)} m/s, held ${held.v0.toFixed(1)} m/s`);
  assert.ok(tap.got && held.got, 'both are controlled'); assert.ok(tap.v0 > 15.5, `a tap is firm (${tap.v0.toFixed(1)})`); assert.ok(held.v0 > tap.v0 + 2.5, 'a hold is harder');
});
