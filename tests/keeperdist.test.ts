import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

// Your keeper with the ball in his hands (FIFA style): pass throws it, cross drop-kicks it to who you aim at, shoot
// punts it as far as he can, through ball drops it at his feet.
const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), flair: btn(), touchCurl: 0, ...o }) as any;
function setup(seed = 3) {
  let s = seed; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  const t = m.teams[0]; const at = t.attackDir; const k = t.agents.find((a) => a.isGK)!; const gx = -at * 52.5;
  // everyone else well out of the way; one team-mate where we want him
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: at * (10 + (i % 6) * 3), z: 32 - Math.floor(i / 6) * 3 }; a.prevPos = { ...a.pos }; a.isHuman = a.team === 0; });
  k.pos = { x: gx + at * 6, z: 0 }; k.prevPos = { ...k.pos }; k.heading = { x: at, z: 0 };
  const b = m.ball; b.held = true; b.owner = k; b.vx = b.vy = b.vz = 0; b.x = k.pos.x; b.z = k.pos.z; b.lastTouch = k; b.lastTouchTeam = 0; b.lastTouchTime = m.time; k.keeperHold = 0;
  (m as any).setControlled(k); m.controlBasis = { right: { x: 0, z: -at }, forward: { x: at, z: 0 } } as any;
  return { m, at, k, gx, mate: t.agents[5] };
}
/** Press and release a button aiming at `aim` (world), then follow the ball until it first comes down (or `sec`). */
function play(m: Match, k: any, which: string, aim: { x: number; z: number }, sec = 5) {
  const d = v2.norm(v2.sub(aim, k.pos)); const at = m.teams[0].attackDir;
  const stick = { x: -d.z * at, y: d.x * at }; // (the control basis: forward = attack, right = -z·at)
  m.update(1 / 60, pad({ move: stick, [which]: btn(true, true) })); m.update(1 / 60, pad({ move: stick, [which]: btn(true) }));
  m.update(1 / 60, pad({ move: stick, [which]: btn(false, false, true) }));
  let land: { x: number; z: number } | null = null; let thrown = false; let maxY = 0;
  for (let i = 0; i < 60 * sec; i++) {
    m.update(1 / 60, pad()); const b = m.ball;
    if (!b.held && b.owner !== k) thrown = true;
    if (thrown) { maxY = Math.max(maxY, b.y); if (!land && b.y < 0.3 && i > 10 && maxY > 0.5) land = { x: b.x, z: b.z }; }
  }
  return { land, maxY, thrown, owner: m.ball.owner };
}

test('keeper: pass throws it, accurately - rolled to a man close by, overarm to one further off', () => {
  for (const dist of [12, 30]) {
    const { m, at, k, mate } = setup(5 + dist); mate.pos = { x: k.pos.x + at * dist, z: 6 }; mate.prevPos = { ...mate.pos };
    const spot = { ...mate.pos }; const r = play(m, k, 'pass', spot, 3.5);
    const got = r.owner === mate || (r.land && v2.dist(r.land, spot) < 3);
    assert.ok(r.thrown && got, `${dist} m: thrown to him (landed ${r.land ? v2.dist(r.land, spot).toFixed(1) + ' m from where he stood' : '-'}, owner ${r.owner?.card.shortName})`);
    assert.ok(dist < 18 ? r.maxY < 0.9 : r.maxY > 1.5, `${dist} m: ${dist < 18 ? 'rolled' : 'thrown overarm'} (top ${r.maxY.toFixed(1)} m)`);
  }
});

test('keeper: cross drop-kicks it to the man aimed at; shoot boots it to about halfway; through drops it at his feet', () => {
  { const { m, at, k, mate } = setup(9); mate.pos = { x: k.pos.x + at * 42, z: -14 }; mate.prevPos = { ...mate.pos };
    const spot = { ...mate.pos }; const r = play(m, k, 'lob', spot);
    assert.ok(r.land && v2.dist(r.land, spot) < 5, `drop kick lands near him (${r.land ? v2.dist(r.land, spot).toFixed(1) : '-'} m from where he stood)`); }
  { const { m, at, k } = setup(11);
    const r = play(m, k, 'shoot', { x: k.pos.x + at * 30, z: 0 });
    assert.ok(r.land && Math.abs(r.land.x) < 9, `punted to about halfway (lands ${r.land ? (r.land.x * at).toFixed(1) : '-'} m from it)`); }
  { const { m, k } = setup(13);
    m.update(1 / 60, pad({ through: btn(true, true) })); for (let i = 0; i < 40; i++) m.update(1 / 60, pad());
    assert.ok(!m.ball.held && m.ball.owner === k, 'dropped at his feet, and his to play');
    for (let i = 0; i < 60; i++) m.update(1 / 60, pad({ move: { x: 0, y: 1 } }));
    assert.ok(m.ball.owner === k && v2.dist(k.pos, { x: m.ball.x, z: m.ball.z }) < 1.5, 'and he runs with it');
  }
});
