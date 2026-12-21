import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, MAX_SUBS } from '../src/game/match';
import { PITCH_11, PITCH_FUTSAL } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
import { benchOf, futsalFive } from '../src/game/lineup';

function game(futsal = false, human: number | null = 0) {
  const h = TEAM_BY_ID['lon-royals'], a = TEAM_BY_ID['mad-blancos'];
  const hx = startingXI(rosterOf(h.id)), ax = startingXI(rosterOf(a.id)); const hp = futsal ? futsalFive(hx) : hx, ap = futsal ? futsalFive(ax) : ax;
  const m = new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: futsal ? 'futsal' : 'kickoff', humanTeam: human, script: null, durationSec: futsal ? 170 : 330, clockMinutes: futsal ? 40 : 90,
    teams: [{ team: h, players: hp, kit: h.home, kitKey: 'h', name: h.name, short: h.short, bench: benchOf(h.id, hp) }, { team: a, players: ap, kit: a.home, kitKey: 'a', name: a.name, short: a.short, bench: benchOf(a.id, ap) }] });
  return m;
}
const stop = (m: Match) => { m.phase = 'dead'; m.phaseTimer = 5; m.pendingRestart = null; };

test('a substitution: the new man takes the place (same slot and role), fresh, unbooked; the old one is off for good', () => {
  const m = game(); const t = m.teams[0]; const ag = t.agents[9]; const role = ag.role, home = { ...ag.home }; const old = ag.card;
  ag.energy = 0.3; ag.yellow = 1; const on = t.bench[0]; let ev: any = null; m.on((e) => { if (e.type === 'sub') ev = e; });
  assert.equal(m.requestSub(0, ag, on), null); assert.equal(t.subsLeft(), MAX_SUBS - 1, 'a waiting sub counts');
  stop(m); m.update(1 / 60);
  assert.equal(ag.card.id, on.id); assert.equal(ag.role, role); assert.deepEqual(ag.home, home); assert.equal(ag.energy, 1); assert.equal(ag.yellow, 0);
  assert.equal(t.agents[9], ag, 'the same place in the side'); assert.ok(ev && ev.off.id === old.id && ev.on.id === on.id);
  assert.ok(!t.bench.some((c) => c.id === on.id) && t.off.some((c) => c.id === old.id)); assert.equal(t.subsMade, 1);
  assert.match(m.requestSub(0, t.agents[8], old) ?? '', /already been taken off/);
  assert.equal(ag.maxSpeed, 5.8 + (on.attrs.pace / 99) * 3.0, 'his own pace');
});

test('the limit is five (waiting ones included); a waiting sub can be changed or called off', () => {
  const m = game(); const t = m.teams[0];
  for (let i = 1; i <= MAX_SUBS; i++) assert.equal(m.requestSub(0, t.agents[i], t.bench[i - 1]), null);
  assert.match(m.requestSub(0, t.agents[7], t.bench[6]) ?? '', /All 5/);
  assert.equal(m.requestSub(0, t.agents[1], t.bench[6]), null, 'another man for a place already waiting: no extra sub'); assert.equal(t.pendingSubs.find((p) => p.agent === t.agents[1])!.card.id, t.bench[6].id);
  assert.match(m.requestSub(0, t.agents[7], t.bench[6]) ?? '', /already coming on/);
  m.cancelSub(0, t.agents[2]); assert.equal(t.subsLeft(), 1);
  assert.match(m.requestSub(0, t.agents[3], rosterOf('mad-blancos')[0]) ?? '', /not on the bench/);
});

test('a sub waits for a stoppage: never with the ball in play, however far his man is from it', () => {
  const m = game(); const t = m.teams[0]; m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  m.agents.forEach((a) => { a.isHuman = true; a.pos = { x: -40, z: -30 }; a.prevPos = { ...a.pos }; });
  const ag = t.agents[9]; const on = t.bench[0]; m.ball.reset(30, 20); m.ball.lastTouch = null;
  m.requestSub(0, ag, on); for (let i = 0; i < 120; i++) { m.update(1 / 60); m.phase = 'play'; }
  assert.equal(t.pendingSubs.length, 1, 'still waiting, 40 m from the ball'); assert.notEqual(ag.card.id, on.id);
  stop(m); m.update(1 / 60);
  assert.equal(t.pendingSubs.length, 0, 'made once the ball is dead'); assert.equal(ag.card.id, on.id);
  // (a restart: made, unless he's the one taking it)
  const m2 = game(); const t2 = m2.teams[0]; const taker = t2.agents[3];
  (m2 as any).restart('throw', 0, { x: taker.pos.x, z: 34 }, taker); const tk = m2.setPiece!.taker;
  m2.requestSub(0, tk, t2.bench[0]); m2.update(1 / 60); assert.equal(t2.pendingSubs.length, 1, 'not the man taking the throw');
  m2.requestSub(0, t2.agents.find((a) => a !== tk && !a.isGK)!, t2.bench[1]); m2.update(1 / 60); assert.equal(t2.pendingSubs.length, 1, 'anyone else: made');
});

test('futsal subs fly: made with the ball in play once his man is out of it', () => {
  const m = game(true); const t = m.teams[0]; m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  m.agents.forEach((a) => { a.isHuman = true; a.pos = { x: -18, z: -8 }; a.prevPos = { ...a.pos }; });
  const ag = t.agents[2]; ag.pos = { x: 0, z: 0 }; ag.prevPos = { ...ag.pos }; m.ball.reset(0.5, 0); m.ball.owner = ag; const on = t.bench[0];
  m.requestSub(0, ag, on); for (let i = 0; i < 30; i++) { m.update(1 / 60); m.phase = 'play'; }
  assert.equal(t.pendingSubs.length, 1, 'not while he has the ball');
  m.ball.owner = null; m.ball.reset(14, 6); m.ball.lastTouch = null; for (let i = 0; i < 30; i++) { m.update(1 / 60); m.phase = 'play'; }
  assert.equal(t.pendingSubs.length, 0, 'on the fly, once he is out of the play'); assert.equal(ag.card.id, on.id);
});

test('futsal subs roll: the man taken off goes back on the bench, gets his breath back, and can come on again', () => {
  const m = game(true); const t = m.teams[0]; assert.equal(t.maxSubs, Infinity);
  const ag = t.agents[2]; const first = ag.card; ag.energy = 0.35; m.requestSub(0, ag, t.bench[0]); stop(m); m.update(1 / 60);
  assert.ok(t.bench.some((c) => c.id === first.id)); assert.ok(Math.abs(t.benchEnergy.get(first.id)! - 0.35) < 0.01);
  m.phase = 'play'; for (let i = 0; i < 60 * 20; i++) m.update(1 / 60);
  assert.ok(t.benchEnergy.get(first.id)! > 0.48, `rested to ${t.benchEnergy.get(first.id)!.toFixed(2)}`);
  for (let i = 0; i < 12; i++) { const c = t.bench[0]; assert.equal(m.requestSub(0, t.agents[1 + (i % 4)], c), null); stop(m); m.update(1 / 60); }
  assert.equal(t.subsMade, 13, 'no limit');
});

test('changing places: two outfield players swap roles straight away; the keeper only by substitution', () => {
  const m = game(); const t = m.teams[0]; const a = t.agents[8], b = t.agents[10]; const ra = a.role, rb = b.role, ha = { ...a.home };
  assert.equal(m.swapPositions(0, a, b), null); assert.equal(a.role, rb); assert.equal(b.role, ra); assert.deepEqual(b.home, ha);
  assert.match(m.swapPositions(0, t.agents[0], a) ?? '', /keeper/);
});

test('suggested subs: the most tired outfield player, for a bench man who suits his position; none while legs are fresh', () => {
  const m = game(); const t = m.teams[0];
  assert.equal(m.suggestSub(0), null, 'fresh legs');
  m.clock = m.opts.durationSec * 0.7; t.agents[9].energy = 0.5; t.agents[4].energy = 0.38;
  const s = m.suggestSub(0)!; assert.equal(s.agent, t.agents[4], 'the most tired first'); assert.ok(s.card.position !== 'GK');
  assert.ok(['LB', 'LW', 'CB', 'LM'].includes(s.card.position), `a left-back's replacement: ${s.card.position}`);
  assert.equal(m.suggestSub(0, new Set([t.agents[4]]))!.agent, t.agents[9], 'a declined one is skipped');
  t.agents[0].energy = 0.1; assert.notEqual(m.suggestSub(0)!.agent, t.agents[0], 'never the keeper');
});

test('the bots make their own subs in the second half; your side only when you ask', () => {
  const m = game(false, 0); const subs: number[] = []; m.on((e) => { if (e.type === 'sub') subs.push(e.team); });
  m.clock = m.opts.durationSec * 0.6; (m as any).half = 2; m.added[0] = 2;
  for (const a of m.agents) if (!a.isGK) a.energy = 0.4;
  stop(m); for (let i = 0; i < 60 * 12; i++) { if (i % 120 === 0) stop(m); m.update(1 / 60); }
  assert.ok(subs.filter((t) => t === 1).length >= 1, 'the bots made a sub'); assert.equal(subs.filter((t) => t === 0).length, 0, 'none for you');
});
