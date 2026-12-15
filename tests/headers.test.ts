import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

function match(human: number | null) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  return new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: human, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
}

test('a header at goal met running in is struck flat and hard; one reached for off balance loops', () => {
  const shot = (runIn: number, ballVx: number, offset: number) => {
    const m = match(0); const a = m.teams[0].agents.find((x) => !x.isGK)!; const dir = m.teams[0].attackDir; const gx = dir * 52.5;
    a.pos = { x: gx - dir * 11, z: 1 }; a.vel = { x: dir * runIn, z: 0 }; a.heading = { x: dir, z: 0 };
    const b = m.ball; b.owner = null; b.held = false; b.x = a.pos.x + dir * offset; b.z = 1; b.y = 2.2; b.vx = dir * ballVx; b.vz = ballVx ? 8 : 16; b.vy = -1;
    (a as any).action = { type: 'header', data: { intent: { kind: 'shoot', dir: { x: dir, z: 0 }, power: 0.6, at: 0 } } };
    (m as any).doHeader(a);
    const s = Math.hypot(b.vx, b.vy, b.vz); return { s, up: b.vy / s };
  };
  let good = { s: 0, up: 0 }, bad = { s: 0, up: 0 }; const N = 12;
  for (let i = 0; i < N; i++) { const g = shot(5, 0, 0.25), o = shot(-3, 6, -0.3); good.s += g.s / N; good.up += g.up / N; bad.s += o.s / N; bad.up += o.up / N; }
  assert.ok(good.s > 20, `running onto a cross: hard (${good.s.toFixed(1)} m/s)`);
  assert.ok(good.up < 0.02, `and flat or downward (launch ${(Math.asin(good.up) * 57.3).toFixed(1)} deg)`);
  assert.ok(bad.s < good.s - 5 && bad.up > good.up + 0.15, `off balance: slower and looping (${bad.s.toFixed(1)} m/s, ${(Math.asin(bad.up) * 57.3).toFixed(1)} deg)`);
});

test('bots do not head a dropping ball back and forth: headed on to him from a header, he takes it down', () => {
  const m = match(null); const t = m.teams[1]; const dir = t.attackDir;
  const [a, mate] = t.agents.filter((x) => !x.isGK).slice(0, 2);
  // deep in his own half, nobody else near
  for (const o of m.agents) if (o !== a && o !== mate) o.pos = { x: -dir * 5, z: 30 };
  a.pos = { x: -dir * 30, z: -3 }; mate.pos = { x: -dir * 21, z: -7 }; a.heading = { x: dir, z: 0 }; a.vel = { x: 0, z: 0 };
  const b = m.ball; b.owner = null; b.held = false; b.x = a.pos.x; b.z = a.pos.z; b.y = 2.1; b.vx = -dir * 8; b.vz = 3; b.vy = -2;
  // the first header: nodded down to the team-mate's feet, not looped up for him to head on
  (a as any).action = { type: 'header', data: {} }; b.lastTouchTime = -10; (m as any).doHeader(a);
  assert.equal(m.headerChain, 1);
  assert.ok(b.vy < 2, `nodded down, not looped up (vy ${b.vy.toFixed(2)})`);
  // headed on to him from that header: he takes it down
  b.x = mate.pos.x; b.z = mate.pos.z; b.y = 2.0; b.vx = dir * 9; b.vy = -2;
  (mate as any).action = { type: 'header', data: {} }; (m as any).doHeader(mate);
  assert.equal(m.headerChain, 2);
  assert.ok(Math.hypot(b.vx, b.vz) < 4 && b.vy < 1.5, `cushioned to his feet (${Math.hypot(b.vx, b.vz).toFixed(1)} m/s)`);
});
