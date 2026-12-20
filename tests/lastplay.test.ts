import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import type { Agent } from '../src/game/player';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

/** A free match (no scripted result) with everyone's AI off, the clock just past the added time of a half. */
function atTheEnd(half: 1 | 2) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 330, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.agents.forEach((a, i) => { a.isHuman = true; a.pos = { x: -30 + (i % 6) * 3, z: -30 + Math.floor(i / 6) * 3 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; a.intent = { move: { x: 0, z: 0 }, sprint: false }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  (m as any).half = half; m.added = [2, 3];
  m.clock = 330 * (half === 1 ? 0.5 + 2 / 90 : 1 + 3 / 90) + 0.05; // (just past the board's minutes)
  const ev: string[] = []; m.on((e) => ev.push(e.type));
  return { m, ev, home: m.teams[0].agents, away: m.teams[1].agents };
}
function own(m: Match, a: Agent, x: number, z: number) {
  a.pos = { x, z }; a.prevPos = { x, z }; a.vel = { x: 0, z: 0 }; a.heading = { x: 1, z: 0 };
  m.ball.reset(x + 0.4, z); (m as any).giveControl(a);
}
const run = (m: Match, sec: number, until: () => boolean = () => false) => { for (let t = 0; t < sec; t += 1 / 60) { m.update(1 / 60); if (until()) return t; } return -1; };
const over = (m: Match) => m.ended || m.phase === 'halftime';

test('time up: the side on the ball plays on until an opponent has it, then the whistle', () => {
  const { m, ev, home, away } = atTheEnd(2);
  own(m, home[6], 0, 0);
  run(m, 4);
  assert.ok(!m.ended, 'still on the ball four seconds past the added time: play goes on');
  // a defender gets a touch on it (it squirts loose, nobody has it): still on
  m.ball.owner = null; m.ball.lastTouch = away[3]; m.ball.lastTouchTeam = 1; m.ball.vx = 3; m.ball.vz = 0;
  run(m, 0.5);
  assert.ok(!m.ended, 'a touch that nobody controls does not end it');
  // ...now he brings it under control
  own(m, away[3], 10, 5);
  const t = run(m, 1, () => m.ended);
  assert.ok(t >= 0 && t < 0.1, `the whistle as soon as the other side has it (${t.toFixed(2)} s)`);
  assert.equal(ev.filter((e) => e === 'fulltime').length, 1);
});

test('time up during a corner: it is taken and played out; a goal kick to the other side ends it', () => {
  const { m, home } = atTheEnd(2); const at = m.teams[0].attackDir;
  own(m, home[6], 0, 0);
  (m as any).restart('corner', 0, { x: at * 52.3, z: 33.8 });
  run(m, 3);
  assert.ok(!m.ended && m.setPiece?.team === 0, 'the corner is set to be taken');
  // the ball goes out off the attackers: a goal kick for the defending side, and that's the end
  (m as any).restart('goalkick', 1, { x: at * 47, z: 6 });
  const t = run(m, 1, () => m.ended);
  assert.ok(t >= 0 && t < 0.1, 'the other side\'s restart is the end');
});

test('a goal in the last play ends it at the kick-off; nobody can keep the ball for ever', () => {
  const { m, home } = atTheEnd(2);
  own(m, home[9], 0, 0); run(m, 1);
  m.teams[0].score++; m.phase = 'goal'; m.phaseTimer = 0.5; (m as any).lastConceded = 1; m.ball.owner = null;
  const t = run(m, 3, () => m.ended);
  assert.ok(t >= 0, 'over after the goal');
  // keeping the ball: the referee's patience runs out at about half a minute of a full match
  const k = atTheEnd(2); own(k.m, k.home[6], 0, 0);
  const keep = () => { if (k.m.ball.owner !== k.home[6]) own(k.m, k.home[6], 0, 0); };
  let tt = 0; for (; tt < 60 && !k.m.ended; tt += 1 / 60) { keep(); k.m.update(1 / 60); }
  assert.ok(k.m.ended && tt > 20 && tt < 40, `ended after ${tt.toFixed(1)} s of keep-ball`);
});

test('half time waits for the last play too', () => {
  const { m, home, away } = atTheEnd(1);
  own(m, away[8], 0, 0);
  run(m, 3);
  assert.ok(!over(m), 'the first half plays on while the side on the ball keeps it');
  // a throw-in to the other side is the end
  (m as any).restart('throw', 0, { x: 5, z: 34 });
  const t = run(m, 1, () => over(m));
  assert.ok(t >= 0 && m.phase === 'halftime' && m.setPiece === null, 'half time, the throw is not carried over');
  void home;
});
