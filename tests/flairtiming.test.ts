import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), flair: btn(), loft: btn(), touchCurl: 0, lastSource: 'gamepad', ...o }) as any;
function setup() {
  let seed = 3; Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: (a.team ? 30 : -30) + (i % 6) * 2, z: -30 + Math.floor(i / 6) * 2 }; a.prevPos = { ...a.pos }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  const at = m.teams[0].attackDir; const me = m.teams[0].agents[9]; (m as any).setControlled(me);
  m.controlBasis = { right: { x: 0, z: -at }, forward: { x: at, z: 0 } } as any;
  const mate = m.teams[0].agents[7]; return { m, at, me, mate };
}
/** owned: dribble 20 frames, then tap (press+release) with the stick on `stick`; incoming: a pass rolling in, tapped early */
function run(kind: 'pass' | 'shoot', flair: boolean, sit: 'owned' | 'incoming', stick: { x: number; y: number }) {
  const { m, at, me, mate } = setup();
  if (sit === 'owned') { me.pos = { x: at * 25, z: 0 }; me.heading = { x: at, z: 0 }; me.prevPos = { ...me.pos }; m.ball.reset(me.pos.x + at * 0.4, 0); m.ball.owner = me; mate.pos = { x: at * 25 + stick.y * at * 15, z: -stick.x * at * 15 }; mate.prevPos = { ...mate.pos }; }
  else { me.pos = { x: at * 30, z: 0 }; me.heading = { x: -at, z: 0 }; me.prevPos = { ...me.pos }; mate.pos = { x: at * 18, z: 0 }; mate.prevPos = { ...mate.pos }; m.ball.reset(at * 20, 0); m.ball.strike({ x: at * 11, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, mate, m.time); m.ball.setRolling(); m.ball.lastTouchTeam = 0; me.ai.expectBall = m.time + 3; }
  const pressAt = sit === 'owned' ? 20 : 10; let tPress = -1, tGone = -1, tArrive = -1, special = '';
  for (let i = 0; i < 60 * 4 && tGone < 0; i++) {
    const st = i < pressAt ? (sit === 'owned' ? { x: 0, y: 1 } : { x: 0, y: 0 }) : stick;
    const inp = pad({ move: st, shield: btn(flair), flair: btn(flair) });
    if (i === pressAt) { inp[kind] = btn(true, true); tPress = m.time; } else if (i === pressAt + 1) inp[kind] = btn(false, false, true);
    m.update(1 / 60, inp);
    if (me.action?.data?.special && !special) special = me.action.data.special;
    const b = m.ball; if (sit === 'incoming' && tArrive < 0 && v2.dist(me.pos, { x: b.x, z: b.z }) < 1.0) tArrive = m.time;
    if (b.lastTouch === me && !b.owner && b.speed() > 4 && i > pressAt) tGone = m.time;
  }
  return { gone: tGone - tPress, afterArrive: tArrive > 0 ? tGone - tArrive : NaN, special };
}
// A skill pass or shot is no slower to get away than the ordinary one (it only looks different).
test('skill strikes get the ball away as quickly as the ordinary pass or shot', () => {
  for (const sit of ['owned', 'incoming'] as const) for (const kind of ['pass', 'shoot'] as const) for (const [lbl, stick] of [['ahead', { x: 0, y: 1 }], ['across', { x: 1, y: 0.2 }], ['behind', { x: 0, y: -1 }]] as const) {
    if (sit === 'incoming' && lbl !== 'ahead') continue;
    const n = run(kind, false, sit, stick), f = run(kind, true, sit, stick);
    assert.ok(f.special, `${sit} ${kind} ${lbl}: played as a skill strike`);
    assert.ok(f.gone > 0 && f.gone <= n.gone + 0.03, `${sit} ${kind} ${lbl}: skill ${f.special} away in ${f.gone.toFixed(2)} s, ordinary ${n.gone.toFixed(2)} s`);
  }
});
