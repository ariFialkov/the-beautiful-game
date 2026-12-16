import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, PITCH_FUTSAL, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), touchCurl: 0, ...o }) as any;

function game(human: number | null, futsal = false) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const five = (x: any[]) => [x[0], x[2], x[8], x[10], x[9]];
  const pl = (id: string) => futsal ? five(startingXI(rosterOf(id))) : startingXI(rosterOf(id));
  return new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: futsal ? 'futsal' : 'kickoff', humanTeam: human, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: pl(home.id), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: pl(away.id), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
}

/** Run a kick-off; `press` = the time (s) the taker's pass button is pressed, or null for none. Returns what happened. */
function run(m: Match, human: boolean, press: number | null) {
  if (human) m.kickoff(0, true); // (your side kicks off)
  const kp = m.kickoffPass!; const taker = kp.taker, to = kp.to!; const start = new Map(m.agents.map((a) => [a, { ...a.pos }]));
  let movedBefore = 0, passAt = -1, gotAt = -1, toMoved = 0; const t0 = m.time; const toStart = { ...to.pos };
  for (let i = 0; i < 60 * 10 && gotAt < 0; i++) {
    const t = m.time - t0; const now = press !== null && t >= press && t < press + 1 / 60;
    m.update(1 / 60, human ? pad({ pass: btn(now, now) }) : undefined);
    if (passAt < 0 && kp.passedAt >= 0) { passAt = kp.passedAt - t0; for (const a of m.agents) if (!a.isGK && a !== taker && v2.dist(a.pos, start.get(a)!) > 0.05) movedBefore++; }
    if (passAt >= 0) toMoved = Math.max(toMoved, v2.dist(to.pos, toStart));
    if (m.ball.owner === to) gotAt = m.time - t0;
    if (m.ball.lastTouch && m.ball.lastTouch !== taker && m.ball.lastTouch !== to) break;
  }
  return { passAt, gotAt, movedBefore, toMoved, open: m.kickoffPass === null };
}

test('kick-off: nobody moves, the first pass goes by itself after 5 s, softly, and the man it is for takes it', () => {
  for (const futsal of [false, true]) {
    const r = run(game(0, futsal), true, null);
    assert.ok(Math.abs(r.passAt - Match.KICKOFF_AUTO) < 0.1, `${futsal ? 'futsal' : '11'}: played by itself at ${r.passAt.toFixed(2)} s`);
    assert.equal(r.movedBefore, 0, 'nobody moved before it was played');
    assert.ok(r.gotAt > 0 && r.gotAt - r.passAt < 2.2, `he has it ${(r.gotAt - r.passAt).toFixed(2)} s after the pass`);
    assert.ok(r.toMoved < 0.8, `the man it was for waited for it (moved ${r.toMoved.toFixed(2)} m)`);
  }
});

test('kick-off: pressing pass (or shoot) plays the same soft pass at once; a bot taker plays it just after the whistle', () => {
  for (let k = 0; k < 6; k++) {
    const m = game(0); const r = run(m, true, 1 + k * 0.4);
    assert.ok(Math.abs(r.passAt - (1 + k * 0.4)) < 0.05, `played when pressed (${r.passAt.toFixed(2)})`);
    assert.ok(r.gotAt > 0 && r.gotAt - r.passAt < 2.2, `the team-mate controlled it (${(r.gotAt - r.passAt).toFixed(2)} s)`);
    assert.ok(r.open, 'then it is open play');
  }
  for (const futsal of [false, true]) {
    const r = run(game(null, futsal), false, null);
    assert.ok(r.passAt > 1 && r.passAt < 2.6, `bot kick-off played at ${r.passAt.toFixed(2)} s`);
    assert.ok(r.gotAt > 0 && r.gotAt - r.passAt < 2.2, 'and taken cleanly');
  }
});
