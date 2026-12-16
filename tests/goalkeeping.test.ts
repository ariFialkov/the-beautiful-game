import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { predictPath } from '../src/game/ball';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

// The keeper's reading of the game: when he dives, where he stands, when he comes off his line.
const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];

/** Team 0 attacks team 1's keeper; everyone else is parked out of the way (and driven by the test). */
function setup(seed: number) {
  let s = seed; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.agents.forEach((a, i) => { if (a.isGK) return; a.isHuman = true; a.pos = { x: -45 + (i % 6) * 2, z: -30 + Math.floor(i / 6) * 2 }; a.prevPos = { ...a.pos }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null;
  const at = m.teams[0].attackDir; const gx = at * 52.5; const gk = m.teams[1].agents[0]; gk.isHuman = false;
  return { m, at, gx, gk, P: (out: number, z: number) => ({ x: gx - at * out, z }) };
}

/** The angle (degrees) between where the keeper stands and the line splitting the goal's angle, seen from A. */
function offBisector(gx: number, A: { x: number; z: number }, K: { x: number; z: number }) {
  const w = 3.66; const d1 = Math.hypot(gx - A.x, -w - A.z), d2 = Math.hypot(gx - A.x, w - A.z); const B = { x: gx, z: -w + 2 * w * d1 / (d1 + d2) };
  let d = (Math.atan2(K.z - A.z, K.x - A.x) - Math.atan2(B.z - A.z, B.x - A.x)) * 180 / Math.PI; if (d > 180) d -= 360; if (d < -180) d += 360; return d;
}

test('keeper waits on a shot from range and dives late and explosively, not the instant it is struck', () => {
  const flights: number[] = []; const leads: number[] = []; let waited = 0, timed = 0;
  for (let n = 0; n < 12; n++) {
    const { m, at, gx, gk, P } = setup(101 + n * 7); const s = m.teams[0].agents[9];
    const z0 = (n % 3 - 1) * 4; s.pos = P(25 + (n % 4) * 1.5, z0); s.prevPos = { ...s.pos }; s.heading = { x: at, z: 0 };
    m.ball.reset(s.pos.x + at * 0.4, z0); m.ball.owner = s;
    for (let i = 0; i < 90; i++) m.update(1 / 60);
    m.ball.reset(s.pos.x + at * 0.4, z0); m.ball.owner = s;
    // (placed a couple of yards to his side, low or at chest height: a save he has time to set himself for)
    const zHit = gk.pos.z + (n % 2 ? 1 : -1) * 1.9, y = n % 4 < 2 ? 0.4 : 1.3;
    m.startKick(s, 'shoot', 0.7, v2.norm({ x: gx - s.pos.x, z: zHit - z0 }), { target: { x: gx + at * 0.3, z: zHit, y }, botSkill: 1 });
    let struck = -1, diveAt = -1, arrive = -1;
    for (let i = 0; i < 60 * 3 && arrive < 0; i++) {
      m.update(1 / 60); const b = m.ball;
      if (struck < 0 && b.lastTouch === s && !b.owner) struck = m.time;
      if (diveAt < 0 && gk.action?.type === 'dive') { diveAt = m.time; flights.push(gk.action.data.flight); }
      if (struck > 0 && (Math.abs(b.x - gx) < Math.abs(gk.pos.x - gx) || b.lastTouch === gk)) arrive = m.time;
    }
    if (struck < 0 || diveAt < 0 || arrive < 0 || arrive - struck < 0.75) continue;
    timed++; leads.push(arrive - diveAt);
    if (diveAt - struck > 0.3) waited++; // (not gone on his first read, with the ball still most of its way out)
  }
  assert.ok(timed >= 4, `enough dives at shots with time to wait on (${timed})`);
  assert.ok(waited >= timed * 0.75, `waits on shots with time in hand: ${waited} of ${timed} waited`);
  assert.ok(Math.max(...leads) <= 0.62, `goes just before it gets there (${leads.map((f) => f.toFixed(2)).join(' ')} s before)`);
  assert.ok(Math.max(...flights) <= 0.56, `dives are short and explosive (flights ${flights.map((f) => f.toFixed(2)).join(' ')})`);
});

test('keeper comes off his line to sweep up a through ball before the runner gets to it', () => {
  let swept = 0;
  for (const [speed, runnerOut, aimOut, aimZ] of [[20, 22, 9, 0], [23, 24, 7, 2], [25, 26, 6, 0], [24, 18, 4, -1]]) {
    const { m, at, gk, P } = setup(11); const passer = m.teams[0].agents[7], runner = m.teams[0].agents[9];
    passer.pos = P(32, 6); runner.pos = P(runnerOut, -3); runner.prevPos = { ...runner.pos };
    m.ball.reset(passer.pos.x + at * 0.5, passer.pos.z); m.ball.owner = passer;
    for (let i = 0; i < 120; i++) m.update(1 / 60);
    const from = { x: m.ball.x, z: m.ball.z }; const d = v2.norm(v2.sub(P(aimOut, aimZ), from));
    m.ball.owner = null; m.ball.strike({ x: d.x * speed, y: 0, z: d.z * speed }, { x: 0, y: 0, z: 0 }, passer, m.time);
    let first = '';
    for (let i = 0; i < 60 * 4 && !first; i++) {
      runner.intent.move = v2.norm(v2.sub({ x: m.ball.x, z: m.ball.z }, runner.pos)); runner.intent.sprint = true;
      m.update(1 / 60); const b = m.ball;
      if (b.lastTouch === gk || b.owner === gk) first = 'keeper'; else if (b.lastTouch === runner || b.owner === runner) first = 'runner';
    }
    if (first === 'keeper') swept++;
  }
  assert.ok(swept >= 3, `sweeps the through balls he can get to first (${swept} of 4)`);
});

test('keeper comes and claims a floated cross dropping into his area', () => {
  let claimed = 0, n = 0;
  for (const [landOut, landZ, T] of [[6, -1, 1.4], [5, 0, 1.4], [6, -1, 1.7], [5, 0, 1.7], [8, 2, 1.7]]) {
    const { m, gk, P } = setup(11); const crosser = m.teams[0].agents[7], header = m.teams[0].agents[9];
    crosser.pos = P(14, 27); header.pos = P(landOut + 2, landZ + (landZ > 0 ? -2 : 2)); header.prevPos = { ...header.pos };
    m.ball.reset(crosser.pos.x, crosser.pos.z); m.ball.owner = crosser;
    for (let i = 0; i < 120; i++) m.update(1 / 60);
    const land = P(landOut, landZ); const dx = land.x - m.ball.x, dz = land.z - m.ball.z; const vy = (1.8 - m.ball.y + 4.9 * T * T) / T;
    m.ball.owner = null; let best = 1, bestErr = Infinity;
    for (let k = 0.9; k < 2.2; k += 0.02) {
      m.ball.strike({ x: dx / T * k, y: vy, z: dz / T * k }, { x: 0, y: 0, z: 0 }, crosser, m.time);
      const path = predictPath(m.ball, 3, 1 / 60); const q = path.find((p, i) => i > 3 && p.y < 1.8 && path[i - 1].y >= 1.8);
      if (q) { const err = Math.hypot(q.x - land.x, q.z - land.z); if (err < bestErr) { bestErr = err; best = k; } }
    }
    m.ball.strike({ x: dx / T * best, y: vy, z: dz / T * best }, { x: 0, y: 0, z: 0 }, crosser, m.time); n++;
    for (let i = 0; i < 60 * 3; i++) {
      header.intent.move = v2.norm(v2.sub(land, header.pos)); header.intent.sprint = true; m.update(1 / 60);
      if (m.ball.lastTouch === gk) { claimed++; break; } if (m.ball.lastTouch === header || (i > 20 && m.ball.y < 0.3)) break;
    }
  }
  assert.ok(claimed >= n - 1, `claims the crosses dropping in his area (${claimed} of ${n})`);
});

test('keeper squares up on the angle, and stays inside his posts for a ball by the byline', () => {
  for (const [out, across] of [[11, 8], [16, 10], [22, 12], [30, 15]]) {
    const { m, at, gx, gk, P } = setup(5); const c = m.teams[0].agents[9]; c.pos = P(out, across); c.prevPos = { ...c.pos };
    m.ball.reset(c.pos.x + at * 0.3, c.pos.z); m.ball.owner = c;
    for (let i = 0; i < 180; i++) { c.pos = P(out, across); c.vel = { x: 0, z: 0 }; m.update(1 / 60); }
    const off = offBisector(gx, { x: m.ball.x, z: m.ball.z }, gk.pos);
    assert.ok(Math.abs(off) < 3, `${out} m out, ${across} across: on the angle (${off.toFixed(1)}° off it)`);
    assert.ok(Math.abs(gk.pos.x - gx) > 1.5, `${out} m out, ${across} across: off his line to narrow the angle (${Math.abs(gk.pos.x - gx).toFixed(1)} m)`);
  }
  const { m, at, gx, gk, P } = setup(5); const c = m.teams[0].agents[9]; c.pos = P(4, 18); c.prevPos = { ...c.pos };
  m.ball.reset(c.pos.x + at * 0.3, c.pos.z); m.ball.owner = c;
  for (let i = 0; i < 180; i++) { c.pos = P(4, 18); c.vel = { x: 0, z: 0 }; m.update(1 / 60); }
  assert.ok(Math.abs(gk.pos.z) < 3.66 && Math.abs(gk.pos.x - gx) < 1.5, `by the byline he guards his near post from inside it (z ${gk.pos.z.toFixed(1)}, ${Math.abs(gk.pos.x - gx).toFixed(1)} m out)`);
});
