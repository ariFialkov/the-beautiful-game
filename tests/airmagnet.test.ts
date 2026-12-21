import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const btn = (down = false, jp = false, jr = false) => ({ down, justPressed: jp, justReleased: jr });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), ...o }) as any;

/** A high ball (a clearance, a long cross) hit by an opponent to come down somewhere within 10 m of your man, with
 *  everyone else out of the way. How close he is as it comes down through 1.6 m (or whether he's already won it in
 *  the air), and how far from it he ends up. */
function highBall(on: boolean, k: number, stick = { x: 0, y: 0 }) {
  let rs = 1000 + k; const random = Math.random; Math.random = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  try {
    const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
    const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: 0, script: null, durationSec: 3000, clockMinutes: 90,
      teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
    for (let i = 0; i < 400 && m.phase !== 'play'; i++) m.update(1 / 60, pad({ pass: btn(i % 30 === 5, i % 30 === 5) }));
    for (let i = 0; i < 30; i++) m.update(1 / 60, pad());
    m.airMagnetOn = on; m.controlBasis = { right: { x: 0, z: 1 }, forward: { x: 1, z: 0 } };
    const me = m.teams[0].agents[6]; const opp = m.teams[1].agents[6];
    for (const a of m.agents) if (!a.isGK && a !== me && a !== opp) { a.pos = { x: a.team ? 40 : -40, z: a.pos.z > 0 ? 30 : -30 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; }
    me.pos = { x: 0, z: 0 }; me.prevPos = { ...me.pos }; me.vel = { x: 0, z: 0 };
    opp.pos = { x: -25, z: 20 }; opp.prevPos = { ...opp.pos };
    m.setControlled(me);
    const b = m.ball; b.owner = null; b.held = false; b.x = -22; b.y = 0.3; b.z = 18;
    const ang = (k * 2.39) % (Math.PI * 2); const r = 4 + (k % 4) * 2; const land = { x: Math.cos(ang) * r, z: Math.sin(ang) * r };
    const dx = land.x - b.x, dz = land.z - b.z, d = Math.hypot(dx, dz); const T = 1.7 + (k % 3) * 0.3; const vh = (d / T) * 1.12;
    b.strike({ x: (dx / d) * vh, y: (9.81 * T) / 2 + 0.6, z: (dz / d) * vh }, { x: 0, y: 0, z: 0 }, opp, m.time);
    let under = false, comeDown = -1;
    for (let i = 0; i < 60 * 4; i++) {
      const py = b.y; m.update(1 / 60, pad({ move: stick }));
      if (b.vy < 0 && py >= 1.6 && b.y < 1.6 && comeDown < 0) { comeDown = Math.hypot(b.x - me.pos.x, b.z - me.pos.z); under ||= comeDown < 1.5; }
      if (b.lastTouch && b.lastTouch !== opp) { under ||= comeDown < 0 && b.lastTouch === me; break; }
    }
    return { under, comeDown };
  } finally { Math.random = random; }
}

test('air magnet: with the stick left alone, your man is drawn under a high ball (FIFA style) instead of watching it land', () => {
  const N = 16; let on = 0, off = 0;
  for (let k = 0; k < N; k++) { if (highBall(true, k).under) on++; if (highBall(false, k).under) off++; }
  console.log(`  under it as it comes down: ${on}/${N} with the magnet, ${off}/${N} without`);
  assert.ok(on >= N * 0.75, `with the magnet: ${on}/${N}`);
  assert.ok(on >= off + N * 0.4, `a big help (${on} vs ${off})`);
});

test('air magnet: the stick pushed hard and held takes him away from it', () => {
  let away = 0; const N = 8;
  for (let k = 0; k < N; k++) { const r = highBall(true, k, { x: 0, y: -1 }); if (!r.under && (r.comeDown < 0 || r.comeDown > 3)) away++; }
  assert.ok(away >= N - 1, `went where the stick said ${away}/${N}`);
});
