import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { predictPath } from '../src/game/ball';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), flair: btn(), loft: btn(), touchCurl: 0, lastSource: 'gamepad', ...o }) as any;
let seed = 3; Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
function setup() {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  m.agents.forEach((a, i) => { if (a.isGK) return; a.pos = { x: (a.team ? 30 : -30) + (i % 6) * 2, z: -30 + Math.floor(i / 6) * 2 }; a.prevPos = { ...a.pos }; });
  m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; m.kickoffPass = null;
  const at = m.teams[0].attackDir; const me = m.teams[0].agents[9]; (m as any).setControlled(me);
  m.controlBasis = { right: { x: 0, z: -at }, forward: { x: at, z: 0 } } as any;
  return { m, at, me };
}
// stick (x,y) in the control basis: forward = attack direction
function scenario(name: string, prep: (m: Match, at: number, me: any) => void, stick: { x: number; y: number }, kind: 'shoot' | 'pass' = 'shoot', runIn = { x: 0, y: 0 }) {
  const { m, at, me } = setup(); prep(m, at, me);
  let special = '', fired = -1, t0 = m.time; let pressed = false; let res = ''; let ballV = 0, dirOk = 0;
  for (let i = 0; i < 60 * 4 && !res; i++) {
    const b = m.ball; const near = b.owner === me ? i >= 20 : i >= 3;
    const press = !pressed && near && (b.owner === me || i > 2); const hold = !pressed && near;
    const inp = pad({ move: pressed || press ? stick : runIn, shield: btn(true), flair: btn(true), [kind]: btn(hold, press && !pressed, false) });
    if (press) pressed = true;
    // release a frame later (shots fire on release)
    if (pressed && i > 0 && !special && kind) inp[kind] = btn(false, false, true);
    m.update(1 / 60, inp);
    if (me.action?.type === 'kick' && me.action.data?.special && !special) special = me.action.data.special;
    if (fired < 0 && b.lastTouch === me && !b.owner && b.speed() > 3) { fired = m.time - t0; ballV = b.speed3(); const d = v2.norm({ x: b.vx, z: b.vz }); dirOk = d.x * at; }
    if (Math.abs(b.x) > 53) res = Math.abs(b.z) < 3.66 && b.y < 2.44 ? 'GOAL' : 'wide';
    else if (fired > 0 && m.time - t0 > fired + 1.5) res = 'struck';
  }
  return { special, fired, ballV, dirOk };
}
const own = (off: number, face: number) => (m: Match, at: number, me: any) => { me.pos = { x: at * 30, z: 0 }; me.heading = { x: at * Math.cos(face), z: Math.sin(face) }; me.prevPos = { ...me.pos }; m.ball.reset(me.pos.x + me.heading.x * 0.4, me.heading.z * 0.4); m.ball.owner = me; };
function cross(f: number, lat: number, y: number, face: number | 'away') { return (m: Match, at: number, me: any) => {
  me.pos = { x: at * 41, z: 0 }; me.heading = face === 'away' ? v2.norm({ x: me.pos.x - at * 38, z: -22 }) : { x: at * Math.cos(face), z: Math.sin(face) }; me.prevPos = { ...me.pos };
  const hd = me.heading; const P = { x: me.pos.x + hd.x * f - hd.z * lat, z: me.pos.z + hd.z * f + hd.x * lat };
  const from = { x: at * 38, z: 22 }; m.ball.reset(from.x, from.z); const T = 1.0; const dx = P.x - from.x, dz = P.z - from.z;
  let best = 1, err = 9; for (let k = 0.9; k < 1.8; k += 0.02) { const vy = (y - 0.11 + 4.9 * T * T) / T; m.ball.strike({ x: dx / T * k, y: vy, z: dz / T * k }, { x: 0, y: 0, z: 0 }, m.teams[0].agents[7], m.time); const path = predictPath(m.ball, 2, 1 / 60); let dmin = 9; for (const q of path) dmin = Math.min(dmin, Math.hypot(q.x - P.x, q.y - y, q.z - P.z)); if (dmin < err) { err = dmin; best = k; } }
  const vy = (y - 0.11 + 4.9 * T * T) / T; m.ball.strike({ x: dx / T * best, y: vy, z: dz / T * best }, { x: 0, y: 0, z: 0 }, m.teams[0].agents[7], m.time); m.ball.lastTouchTeam = 0; me.ai.expectBall = m.time + 3;
}; }
// Skill strikes (the skill modifier held with shoot or pass): the strike played depends on where the ball is relative to
// him as he meets it.
test('skill strikes: at his feet - trivela ahead, rabona across, backheel behind - and a pass turned and released', () => {
  const a = scenario('owned, aim ahead (trivela)', own(0, 0), { x: 0, y: 1 });
  assert.equal(a.special, 'trivela'); assert.ok(a.fired > 0 && a.ballV > 15 && a.dirOk > 0.8, `struck toward goal (${a.ballV.toFixed(1)} m/s)`);
  const b = scenario('owned, aim across (rabona)', own(0, 0), { x: 1, y: 0.2 }, 'shoot', { x: 0, y: 1 });
  assert.equal(b.special, 'rabona'); assert.ok(b.fired > 0, 'struck');
  const c = scenario('owned, aim behind (backheel)', own(0, 0), { x: 0, y: -1 }, 'pass', { x: 0, y: 1 });
  assert.equal(c.special, 'backheel'); assert.ok(c.fired > 0 && c.dirOk < -0.5, 'played back behind him');
  const d = scenario('pass rolling in (turn)', (m, at, me) => { me.pos = { x: at * 30, z: 0 }; me.heading = { x: -at, z: 0 }; me.prevPos = { ...me.pos }; m.ball.reset(at * 20, 0); m.ball.strike({ x: at * 11, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, m.teams[0].agents[7], m.time); m.ball.setRolling(); m.ball.lastTouchTeam = 0; me.ai.expectBall = m.time + 3; }, { x: 0, y: 1 });
  assert.equal(d.special, 'turn'); assert.ok(d.fired > 0 && d.dirOk > 0.8, 'turned and struck toward goal');
});

test('skill strikes: in the air - a bicycle kick overhead, a scissor kick in front, a scorpion behind', () => {
  const a = scenario('cross overhead, back to goal', cross(0.0, 0, 1.75, Math.PI), { x: 0, y: 1 });
  assert.equal(a.special, 'bicycle'); assert.ok(a.fired > 0 && a.dirOk > 0.8 && a.ballV > 15, `overhead toward goal (${a.ballV.toFixed(1)} m/s)`);
  const b = scenario('cross hip height in front', cross(0.5, 0.3, 0.9, 0.3), { x: 0, y: 1 });
  assert.equal(b.special, 'scissor'); assert.ok(b.fired > 0 && b.dirOk > 0.8, 'struck toward goal');
  const c = scenario('cross behind him', cross(-0.5, 0.1, 0.9, 'away'), { x: 0, y: 1 });
  assert.equal(c.special, 'scorpion'); assert.ok(c.fired > 0 && c.dirOk > 0.5, 'struck toward goal');
});
