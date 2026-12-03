import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
const B = () => ({ down: false, justPressed: false, justReleased: false, heldTime: 0 });
const pad = (o: any = {}): any => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: B(), pass: B(), shoot: B(), through: B(), lob: B(), switch: B(), slide: B(), finesse: B(), shield: B(), loft: B(), skillMod: B(), pause: B(), touchCurl: 0, passKey: false, lastSource: 'gamepad', ...o });
type Btn = 'pass' | 'shoot' | 'through' | 'lob';

/** A plays it to B (the man you take over); `btn` goes down `before` seconds before the ball would reach B and stays
 *  down for `hold` seconds. C is there for a pass on; for a shot B is on the edge of the box. How B played it. */
function firstTime(btn: Btn, before: number, hold: number, dist = 16, rv = 0, drift = 0) {
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  const D = m.teams[0].attackDir; m.controlBasis = { right: { x: 0, z: D }, forward: { x: D, z: 0 } };
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: -D * 46 + (i % 5), z: -30 + i * 2 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; (m as any).markOffside = () => {};
  const A = m.teams[0].agents[6], R = m.teams[0].agents[9], C = m.teams[0].agents[8];
  const shoot = btn === 'shoot'; const bx = shoot ? 36 : 10;
  A.pos = { x: D * (bx - (shoot ? 2 : dist)), z: shoot ? -dist : 0 }; A.prevPos = { ...A.pos }; A.heading = v2.norm({ x: D * bx - A.pos.x, z: 2 - A.pos.z });
  R.pos = { x: D * bx, z: 2 }; R.prevPos = { ...R.pos }; R.heading = v2.norm(v2.sub(A.pos, R.pos));
  C.pos = { x: D * (bx + 12), z: 14 }; C.prevPos = { ...C.pos };
  (m as any).setControlled(A); m.ball.reset(A.pos.x + A.heading.x * 0.42, A.pos.z + A.heading.z * 0.42); m.ball.owner = A;
  let kickedA = -1, touches = 0, kickR = -1, kind = '', reached = -1, kicksC = 0, cHasIt = false;
  m.on((e) => {
    if (e.type === 'kick' && e.agent === A && kickedA < 0) kickedA = m.time;
    if (e.type === 'touch' && e.agent === R && kickR < 0) touches++;
    if (e.type === 'kick' && e.agent === R && kickR < 0) { kickR = m.time; kind = e.kind; }
    if (e.type === 'kick' && e.agent === C) kicksC++;
  });
  m.startKick(A, 'pass', 0.4, A.heading, { targetAgent: R });
  let stage = 0, frames = 0; const holdF = Math.max(1, Math.round(hold * 60));
  const want = shoot ? { x: 0, y: 1 } : (() => { const d = v2.norm(v2.sub(C.pos, R.pos)); return { x: d.z * D, y: d.x * D }; })();
  for (let i = 0; i < 60 * 5; i++) {
    if (kickedA < 0 && rv) R.vel = { x: D * rv, z: 0 };
    (m as any).idleTime = 0;
    // (when the ball gets to him: within a stride of where he'll be - or, for a pass a little off him, its nearest point)
    let eta = Infinity; if (kickedA > 0 && !m.ball.owner && kickR < 0) {
      let best = 3, near = Infinity;
      for (const q of m.predicted()) { const dd = Math.hypot(q.x - R.pos.x - R.vel.x * q.t, q.z - R.pos.z - R.vel.z * q.t); if (dd < 1.0) { eta = q.t; break; } if (dd < best) { best = dd; near = q.t; } }
      if (eta === Infinity) eta = near;
    }
    if (stage === 0 && eta <= before) stage = 1;
    const down = stage === 1 && frames < holdF, jp = stage === 1 && frames === 0, jr = stage === 1 && frames === holdF;
    if (stage === 1) { frames++; if (frames > holdF) stage = 2; }
    if (reached < 0 && kickedA > 0 && m.time - kickedA > 0.2 && v2.dist(R.pos, { x: m.ball.x, z: m.ball.z }) < 1.3) reached = m.time;
    // (`drift`: he's sprinted away from the pass for that long first - so a late press finds it out of his reach)
    const away = drift > 0 && kickedA > 0 && m.time - kickedA < drift && m.controlled === R;
    m.update(1 / 60, pad({ move: away ? { x: 0, y: 1 } : m.controlled === R ? want : { x: 0, y: 0 }, sprint: { ...B(), down: away }, [btn]: { down, justPressed: jp, justReleased: jr, heldTime: 0 } }));
    if (m.ball.owner === C) cHasIt = true;
    if (kickR > 0 && (cHasIt || m.time - kickR > (btn === 'pass' ? 2.6 : 0.15))) break;
  }
  return { first: kickR > 0 && touches === 0, touches, delay: kickR - reached, kind, kicksC, cHasIt };
}

test('first time: a pass or shot asked for before the ball arrives is struck with his first touch, however the button is timed', () => {
  let seed = 9; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const cases: Array<[string, () => ReturnType<typeof firstTime>]> = [
    ['pass, tapped and let go early', () => firstTime('pass', 0.4 + rnd() * 0.5, 0.06)],
    ['pass, tapped in the last moment', () => firstTime('pass', 0.06 + rnd() * 0.1, 0.06)],
    ['pass, still held as it arrives', () => firstTime('pass', 0.15 + rnd() * 0.5, 0.7)],
    ['pass, receiver on the run', () => firstTime('pass', 0.08 + rnd() * 0.6, 0.06 + rnd() * 0.3, 16, 3 + rnd() * 4)],
    ['through ball', () => firstTime('through', 0.08 + rnd() * 0.7, 0.06 + rnd() * 0.4)],
    ['cross', () => firstTime('lob', 0.08 + rnd() * 0.7, 0.06 + rnd() * 0.4)],
    ['shot, wound up and still held as it arrives', () => firstTime('shoot', 0.15 + rnd() * 0.6, 0.8, 10 + rnd() * 8)],
    ['shot, tapped', () => firstTime('shoot', 0.08 + rnd() * 0.7, 0.07, 10 + rnd() * 8)],
    ['shot, pressed in the last moment', () => firstTime('shoot', 0.07 + rnd() * 0.08, 0.3, 10 + rnd() * 8)],
    ['shot, running onto it', () => firstTime('shoot', 0.08 + rnd() * 0.6, 0.1 + rnd() * 0.5, 12, 3 + rnd() * 4)],
  ];
  for (const [label, f] of cases) {
    let ok = 0, delay = 0; const N = 5;
    for (let k = 0; k < N; k++) { const r = f(); if (r.first) { ok++; delay += r.delay; } }
    console.log(`  ${label}: ${ok}/${N} first time${ok ? `, ${(delay / ok).toFixed(2)} s after it reached him` : ''}`);
    assert.ok(ok >= N - 1, `${label}: ${ok}/${N} were first time`);
    if (ok) assert.ok(delay / ok < 0.2, `${label}: struck as it arrives (${(delay / ok).toFixed(2)} s)`);
  }
});

test('first time: a one-two reaches the third man, and a button still held does not make him hit it on as well', () => {
  for (const hold of [0.07, 0.7]) {
    const r = firstTime('pass', 0.3, hold);
    assert.ok(r.first && r.kind === 'pass', 'played first time');
    assert.ok(r.cHasIt, `the pass on reached its man (held ${hold} s)`);
    assert.equal(r.kicksC, 0, `he was not made to play it on by the same press (held ${hold} s)`);
  }
});

test('first time: asked for too late, with the ball going by out of reach, he takes it down and then plays it - no swing at thin air', () => {
  let got = 0, first = 0; const N = 6;
  for (let k = 0; k < N; k++) { const r = firstTime('shoot', 0.1 + k * 0.02, 0.8, 11, 0, 0.3 + (k % 3) * 0.08); if (r.kind === 'shoot' && !r.cHasIt) got++; if (r.first) first++; }
  console.log(`  out of reach: the shot got away ${got}/${N} (${first} of them first time)`);
  assert.ok(got >= N - 1, `the shot was still got away ${got}/${N} times`);
});
