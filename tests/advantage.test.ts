import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

// Advantage: a foul on a side that's better off playing on is waited on, and only brought back if nothing comes of it.
function setup(seed: number) {
  let s = seed; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: (a.team ? 30 : -30) + (i % 6) * 2, z: -30 + Math.floor(i / 6) * 2 }; a.prevPos = { ...a.pos }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  const at = m.teams[0].attackDir; const P = (x: number, z: number) => ({ x: at * x, z });
  const [att, mate] = [m.teams[0].agents[9], m.teams[0].agents[7]]; const def = m.teams[1].agents[4];
  att.pos = P(10, 0); mate.pos = P(18, 6); def.pos = P(9, -0.6); for (const a of [att, mate, def]) { a.prevPos = { ...a.pos }; a.heading = { x: at, z: 0 }; }
  const ev: any[] = []; m.on((e) => ev.push(e));
  return { m, at, P, att, mate, def, ev };
}
const run = (m: Match, sec: number) => { for (let i = 0; i < sec * 60; i++) m.update(1 / 60); };
const freeKick = (ev: any[]) => ev.some((e) => e.type === 'setpiece' && (e.kind === 'freekick' || e.kind === 'penalty'));

test('advantage: the pass is already away when he is brought down - play goes on, no free kick', () => {
  const { m, at, att, mate, def, ev } = setup(3);
  m.ball.reset(att.pos.x + at * 0.4, att.pos.z); m.ball.owner = att;
  m.startKick(att, 'pass', 0.6, v2.norm(v2.sub(mate.pos, att.pos)), { targetAgent: mate });
  for (let i = 0; i < 40 && m.ball.owner; i++) m.update(1 / 60);
  (m as any).foul(def, att, true, { x: at, z: 0 });
  assert.ok(ev.some((e) => e.type === 'advantage'), 'advantage signalled');
  run(m, 3);
  assert.ok(!freeKick(ev), 'no free kick');
  assert.equal(m.advantage, null, 'settled');
  assert.equal(m.phase, 'play');
});

test('advantage: a shot already on its way when the foul comes - the goal stands', () => {
  const { m, at, P, att, def, ev } = setup(5);
  att.pos = P(40, 0); att.prevPos = { ...att.pos }; def.pos = P(39, -0.6); def.prevPos = { ...def.pos };
  for (const k of m.teams[1].agents) if (k.isGK) { k.pos = P(52.4, 3.6); k.prevPos = { ...k.pos }; k.isHuman = true; } // (keeper beaten)
  m.ball.reset(att.pos.x + at * 0.4, att.pos.z); m.ball.owner = att;
  m.startKick(att, 'shoot', 0.8, { x: at, z: 0 }, { target: { x: at * 52.8, z: -2.5, y: 0.6 }, botSkill: 1 });
  for (let i = 0; i < 40 && m.ball.owner; i++) m.update(1 / 60);
  (m as any).foul(def, att, true, { x: at, z: 0 });
  run(m, 2);
  assert.ok(ev.some((e) => e.type === 'goal' && e.team === 0), 'the goal counted');
  assert.ok(!freeKick(ev), 'and no free kick was given');
});

test('advantage: no team-mate on hand when he goes down - it is a free kick straight away', () => {
  const { m, at, P, att, mate, def, ev } = setup(7);
  mate.pos = P(-20, 20); mate.prevPos = { ...mate.pos }; m.ball.reset(att.pos.x + at * 0.4, att.pos.z); m.ball.owner = att;
  (m as any).foul(def, att, true, { x: at, z: 0 });
  assert.ok(!ev.some((e) => e.type === 'advantage'), 'no advantage');
  assert.ok(ev.some((e) => e.type === 'foul'), 'whistle');
  assert.equal(m.phase, 'dead');
});

test('advantage: the pass is cut out by the side that fouled - brought back for the free kick where it happened', () => {
  const { m, at, P, att, mate, def, ev } = setup(9);
  const cut = m.teams[1].agents[5]; cut.pos = P(14, 3); cut.prevPos = { ...cut.pos }; mate.pos = P(18, 6); mate.prevPos = { ...mate.pos };
  m.ball.reset(att.pos.x + at * 0.4, att.pos.z); m.ball.owner = att;
  m.startKick(att, 'pass', 0.3, v2.norm(v2.sub(mate.pos, att.pos)), { targetAgent: mate });
  for (let i = 0; i < 40 && m.ball.owner; i++) m.update(1 / 60);
  const spot = { ...att.pos };
  (m as any).foul(def, att, true, { x: at, z: 0 });
  assert.ok(ev.some((e) => e.type === 'advantage'), 'advantage at first');
  // the other side gets a touch on it
  m.ball.lastTouch = cut; m.ball.lastTouchTeam = 1; m.ball.lastTouchTime = m.time + 0.01; run(m, 2.5);
  const sp = ev.find((e) => e.type === 'setpiece');
  assert.ok(sp && sp.kind === 'freekick' && sp.team === 0, 'free kick to the side fouled');
  assert.ok(m.setPiece && v2.dist(m.setPiece.pos, spot) < 1.5, 'from where the foul was');
});
