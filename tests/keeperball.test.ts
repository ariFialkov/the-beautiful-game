import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, PITCH_FUTSAL } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), touchCurl: 0, ...o }) as any;
function match(futsal: boolean) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos']; const five = (x: any[]) => [x[0], x[2], x[8], x[10], x[9]];
  const m = new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: futsal ? 'futsal' : 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: futsal ? five(startingXI(rosterOf(home.id))) : startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: futsal ? five(startingXI(rosterOf(away.id))) : startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  for (let i = 0; i < 60 * 4 && m.phase !== 'play'; i++) m.update(1 / 60, pad());
  (m as any).setPiece = null; return m;
}
function hold(m: Match, team: number, depth: number) {
  const t = m.teams[team]; const k = t.agents.find((a) => a.isGK)!; const gx = -t.attackDir * m.pitch.length / 2;
  k.pos = { x: gx + t.attackDir * depth, z: 0 }; k.prevPos = { ...k.pos };
  const b = m.ball; b.held = true; b.owner = k; b.vx = b.vy = b.vz = 0; b.x = k.pos.x; b.z = k.pos.z; b.lastTouch = k; b.lastTouchTeam = k.team; b.lastTouchTime = m.time; k.keeperHold = 0;
  const inBox = (p: { x: number; z: number }) => (p.x - gx) * t.attackDir < m.pitch.boxDepth && Math.abs(p.z) < m.pitch.boxWidth / 2;
  return { k, gx, dir: t.attackDir, inBox };
}

test('the keeper with the ball in his hands is given room: the bots jog out of his area and nobody closes him down', () => {
  for (const futsal of [true, false]) {
    const m = match(futsal); const { k, gx, dir, inBox } = hold(m, 0, futsal ? 3 : 10);
    const opp = m.teams[1].agents.filter((a) => !a.isGK);
    const spots = futsal ? [[2, 2], [4, -3], [5, 1]] : [[3, 3], [5, -4], [8, 2], [4, -9]];
    spots.forEach(([x, z], i) => { const a = opp[i]; a.pos = { x: gx + dir * (k.pos.x * dir + m.pitch.length / 2 + x), z }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; });
    (m as any).idleTime = 0; let nearest = Infinity, fastIn = 0;
    for (let i = 1; i <= 60 * 8; i++) {
      m.update(1 / 60, pad({ move: { x: Math.floor(i / 30) % 2 ? 0.15 : -0.15, y: 0 } })); // (your keeper, keeping still-ish)
      assert.ok(m.ball.held && m.ball.owner === k, 'still in his hands');
      for (const o of opp) { if (inBox(o.pos) && o.speed() > o.maxSpeed * 0.7) fastIn++; if (i > 60) nearest = Math.min(nearest, Math.hypot(o.pos.x - k.pos.x, o.pos.z - k.pos.z)); }
    }
    const inside = opp.filter((o) => inBox(o.pos)).length;
    console.log(`  ${futsal ? 'futsal' : '11-a-side'}: after 8 s ${inside} in his area; nearest after the first second ${nearest.toFixed(1)} m`);
    assert.equal(inside, 0, 'nobody left in his area');
    assert.equal(fastIn, 0, 'they jog out, no sprinting about in his area');
    assert.ok(nearest > (futsal ? 2.5 : 4), `nobody closes him down (nearest ${nearest.toFixed(1)} m)`);
  }
});

test("your player in the opponents' area when their keeper takes it jogs out, and pushing at the keeper doesn't take him back in", () => {
  const m = match(false); const { k } = hold(m, 1, 4);
  const me = m.teams[0].agents.find((a) => a.role === 'ST') ?? m.teams[0].agents[10]; m.setControlled(me);
  me.pos = { x: k.pos.x - m.teams[1].attackDir * 6, z: 2 }; me.prevPos = { ...me.pos }; me.vel = { x: 0, z: 0 };
  const towardKeeper = () => { const d = { x: k.pos.x - me.pos.x, z: k.pos.z - me.pos.z }; const l = Math.hypot(d.x, d.z) || 1; const r = m.stickToWorld(1, 0), f = m.stickToWorld(0, 1); return { x: (d.x * r.x + d.z * r.z) / l, y: (d.x * f.x + d.z * f.z) / l }; };
  const d0 = Math.hypot(me.pos.x - k.pos.x, me.pos.z - k.pos.z); let top = 0;
  for (let i = 0; i < 60 && m.ball.held; i++) { m.update(1 / 60, pad({ move: towardKeeper(), sprint: btn(true) })); top = Math.max(top, me.speed()); }
  const d1 = Math.hypot(me.pos.x - k.pos.x, me.pos.z - k.pos.z);
  console.log(`  pushing at the keeper with sprint held: ${d0.toFixed(1)} m -> ${d1.toFixed(1)} m from him, top speed ${top.toFixed(1)} m/s`);
  assert.ok(d1 > d0 + 1, 'he is walked out, away from the keeper');
  assert.ok(top < me.maxSpeed * 0.65, 'at a jog');
});
