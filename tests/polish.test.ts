import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { attackMoveOf } from '../src/game/ai';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
const B = () => ({ down: false, justPressed: false, justReleased: false, heldTime: 0 });
const pad = (o: any = {}): any => ({ move: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, sprint: B(), pass: B(), shoot: B(), through: B(), lob: B(), switch: B(), slide: B(), finesse: B(), shield: B(), loft: B(), skillMod: B(), pause: B(), touchCurl: 0, passKey: false, lastSource: 'gamepad', ...o });
function game(human: number | null = 0) {
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: human, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  const D = m.teams[0].attackDir; m.controlBasis = { right: { x: 0, z: D }, forward: { x: D, z: 0 } };
  return { m, D };
}
/** Everyone out of the way, for a drill between a few players. */
function clear(m: Match, D: number) { m.agents.forEach((a, i) => { a.pos = { x: -D * 46 + (i % 5), z: -30 + i * 2 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; }); m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null; (m as any).markOffside = () => {}; }

test('defending: a player who just runs at them with the ball from his own third is closed down and stopped', () => {
  let box = 0, challenged = 0; const N = 12; // (enough runs that one unlucky handful doesn't fail it: about 1 in 12 gets through)
  for (let k = 0; k < N; k++) {
    const { m, D } = game(); for (let i = 0; i < 200; i++) m.update(1 / 60);
    const me = m.teams[0].agents[[2, 5, 6][k % 3]]; m.phase = 'play'; m.setPiece = null;
    me.pos = { x: -D * 30, z: ((k % 5) - 2) * 8 }; me.prevPos = { ...me.pos }; me.vel = { x: 0, z: 0 };
    (m as any).setControlled(me); m.ball.reset(me.pos.x + D * 0.4, me.pos.z); m.ball.owner = me; m.possessionTeam = 0;
    for (let i = 0; i < 90; i++) m.update(1 / 60, pad());
    let done = false; m.on((e) => { if ((e.type === 'tackle' && e.agent.team === 1) || (e.type === 'foul' && e.by.team === 1)) challenged++; });
    const run = pad({ move: { x: 0, y: 1 }, sprint: { ...B(), down: true } });
    for (let i = 0; i < 60 * 12 && !done; i++) {
      m.update(1 / 60, m.controlled === me ? run : pad());
      if (m.ball.owner !== me && (m.ball.owner || v2.dist(me.pos, { x: m.ball.x, z: m.ball.z }) > 4)) done = true;
      if (m.phase !== 'play') done = true;
      if (me.pos.x * D > 36 && Math.abs(me.pos.z) < 20 && m.ball.owner === me) { done = true; box++; }
    }
  }
  console.log(`  reached the box untouched ${box}/${N}; tackles and fouls by the defenders: ${challenged}`);
  assert.ok(box <= 4, `${box}/${N} runs went the length of the pitch`);
  assert.ok(challenged >= 1, 'somebody put a foot in');
});

test('passing: a clear aim always finds its man, whatever the distance', () => {
  // (seeded: the positions come from a few seconds of AI play, and a run with two borderline aims in a small sample
  // could fall under the bar by chance)
  const random = Math.random; let rs = 5; Math.random = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  try {
  let ok = 0, n = 0;
  for (let k = 0; k < 6; k++) {
    const { m } = game(); for (let i = 0; i < 300 + k * 120; i++) m.update(1 / 60);
    m.phase = 'play'; m.setPiece = null; const me = m.teams[0].agents[1 + (k * 3) % 10];
    for (const t of m.teams[0].agents) {
      if (t === me || t.isGK) continue; const d = v2.dist(t.pos, me.pos); if (d < 6 || d > 36) continue;
      // (only where the aim is clear: nobody else within 15 degrees of the same line)
      const ang = (p: { pos: { x: number; z: number } }) => Math.atan2(p.pos.z - me.pos.z, p.pos.x - me.pos.x);
      if (m.teams[0].agents.some((o) => o !== t && o !== me && Math.abs(Math.atan2(Math.sin(ang(o) - ang(t)), Math.cos(ang(o) - ang(t)))) < 0.26)) continue;
      const dir = { x: Math.cos(ang(t) + 0.04), z: Math.sin(ang(t) + 0.04) };
      for (const power of [0.2, 0.6, 1]) { n++; if (m.pickPassTarget(me, dir, false, false, power) === t) ok++; }
    }
  }
  console.log(`  ${ok}/${n} picks went to the man aimed at`);
  assert.ok(n > 15 && ok >= n * 0.97, `${ok}/${n}`);
  } finally { Math.random = random; }
});

test('receiving: a standing man lets a firm pass come to him, takes it cleanly, and is not robbed straight away', () => {
  for (const [dist, hold, marked] of [[9, 4, false], [16, 6, false], [24, 14, false], [12, 5, true], [18, 8, true]] as const) {
    const { m, D } = game(); clear(m, D);
    const p = m.teams[0].agents[6], r = m.teams[0].agents[9]; const dir = { x: D * Math.cos(0.4), z: Math.sin(0.4) };
    p.pos = { x: 0, z: 0 }; p.prevPos = { ...p.pos }; p.heading = { x: D, z: 0 };
    r.pos = v2.scale(dir, dist); r.prevPos = { ...r.pos }; r.heading = v2.scale(dir, -1);
    // a marker a yard and a half behind him
    if (marked) { const o = m.teams[1].agents[3]; o.pos = v2.scale(dir, dist + 1.6); o.prevPos = { ...o.pos }; }
    (m as any).setControlled(p); m.ball.reset(D * 0.42, 0); m.ball.owner = p;
    let kicked = -1, got = -1, v0 = 0, rAtKick = { ...r.pos }, moved = 0, kept = true;
    m.on((e) => { if (e.type === 'kick' && e.agent === p && kicked < 0) { kicked = m.time; rAtKick = { ...r.pos }; } });
    for (let i = 0; i < 60 * 5; i++) {
      // (the passer stands still; the stick only aims the pass)
      p.vel = { x: 0, z: 0 }; m.update(1 / 60, pad({ move: m.controlled === p ? { x: Math.sin(0.4) * 0.19, y: Math.cos(0.4) * 0.19 } : { x: 0, y: 0 }, pass: { down: i < hold, justPressed: i === 0, justReleased: i === hold, heldTime: 0 } }));
      if (kicked > 0 && !v0) v0 = m.ball.speed();
      if (kicked > 0 && got < 0 && m.ball.owner === r) { got = m.time; moved = v2.dist(r.pos, rAtKick); }
      if (got > 0 && m.ball.owner && m.ball.owner.team === 1 && m.time - got < 0.7) kept = false;
      if (got > 0 && m.time - got > 0.9) break;
    }
    console.log(`  ${dist} m${marked ? ' (marked)' : ''}: struck at ${v0.toFixed(1)} m/s, there in ${(got - kicked).toFixed(2)} s; he moved ${moved.toFixed(1)} m to take it`);
    assert.ok(got > 0, `${dist} m: received`);
    assert.ok(v0 > 12.5, `${dist} m: a crisp pass (${v0.toFixed(1)} m/s)`);
    if (!marked) assert.ok(moved < 2.2 + dist * 0.05, `${dist} m: he waited for it (moved ${moved.toFixed(1)} m)`); // (marked, he comes to meet it)
    assert.ok(kept, `${dist} m: the marker did not take it off him as he controlled it`);
  }
});

test('attacking movement: with the ball wide in the final third the box is attacked in lanes; in front of the box the striker varies his game', () => {
  const watch = (bx: number, bz: number, secs: number) => {
    const { m, D } = game(); for (let i = 0; i < 240; i++) m.update(1 / 60);
    m.phase = 'play'; m.setPiece = null;
    const me = m.teams[0].agents[bz > 10 ? 8 : 6]; (m as any).setControlled(me); m.possessionTeam = 0;
    const seen = new Map<string, Set<string>>();
    for (let i = 0; i < 60 * secs; i++) {
      me.pos = { x: D * bx, z: bz }; me.vel = { x: 0, z: 0 }; m.ball.reset(me.pos.x + D * 0.4, bz); m.ball.owner = me; m.phase = 'play'; (m as any).idleTime = 0;
      // (he is the one on the ball throughout: a team-mate running through him as he's put back on his spot can knock
      // it loose for a frame, and control would then pass to that team-mate - who'd stand there making no runs at all)
      if (m.controlled !== me) (m as any).setControlled(me);
      m.update(1 / 60, pad({ shield: { ...B(), down: true } }));
      for (const a of m.teams[0].agents) { const k = attackMoveOf(a, m.time); if (k) { if (!seen.has(a.role)) seen.set(a.role, new Set()); seen.get(a.role)!.add(k); } }
    }
    return { m, D, seen };
  };
  const cross = watch(38, 27, 10);
  assert.ok(cross.seen.get('ST')?.has('near'), 'the striker goes to the near post');
  assert.ok(cross.seen.get('LW')?.has('far'), 'the far winger attacks the back post');
  assert.ok(cross.seen.get('CAM')?.has('spot'), 'the ten arrives on the penalty spot');
  const inBox = cross.m.teams[0].agents.filter((a) => (52.5 - a.pos.x * cross.D) < 20 && Math.abs(a.pos.z) < 20).length;
  assert.ok(inBox >= 3, `${inBox} in and around the box for the cross`);
  const central = watch(24, 2, 14); const st = [...(central.seen.get('ST') ?? [])];
  console.log(`  cross: ${[...cross.seen].map(([r, s]) => `${r} ${[...s].join('/')}`).join(', ')} · central: striker ${st.join('/')}, wingers ${[...(central.seen.get('RW') ?? [])].join('/')}`);
  assert.ok(st.length >= 2 && st.every((k) => ['drop', 'behind', 'pull'].includes(k)), `the striker's moves: ${st.join(', ')}`);
});

test('keeper: off his line for a dipping shot from range, he drops back and across and gets to most of them', () => {
  // (the keeper's read of a shot from range is a little off, at random: seeded, so the rate decides and not the luck of
  // a run - unseeded it ranged 3-8 of these 12)
  const random = Math.random; let rs = 20261217; Math.random = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  try {
  let saved = 0, stepped = 0; const N = 12; let seed = 5; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < N; k++) {
    const { m } = game(null); m.agents.forEach((a, i) => { if (a.isGK) return; a.isHuman = true; a.pos = { x: -45 + (i % 6) * 2, z: -30 + Math.floor(i / 6) * 2 }; a.prevPos = { ...a.pos }; });
    m.phase = 'play'; m.phaseTimer = 0; m.setPiece = null;
    const at = m.teams[0].attackDir; const s = m.teams[0].agents[9]; const gk = m.teams[1].agents[0]; gk.isHuman = false;
    const dist = 28 + rnd() * 6, z0 = (rnd() - 0.5) * 12; const zHit = (k % 2 ? 1 : -1) * 2.6;
    s.pos = { x: at * (52.5 - dist), z: z0 }; s.prevPos = { ...s.pos }; s.heading = { x: at, z: 0 };
    const d = m.teams[1].agents[3]; d.pos = { x: at * (52.5 - dist + 3), z: z0 + (z0 > 0 ? 3.5 : -3.5) }; d.prevPos = { ...d.pos };
    m.ball.reset(s.pos.x + at * 0.4, z0); m.ball.owner = s; for (let i = 0; i < 90; i++) m.update(1 / 60);
    m.ball.reset(s.pos.x + at * 0.4, z0); m.ball.owner = s; const gx = at * 52.8;
    m.startKick(s, 'shoot', 0.75, v2.norm({ x: gx - s.pos.x, z: zHit - z0 }), { target: { x: gx, z: zHit, y: 1.3 }, botSkill: 1 });
    let struck = false, k0 = { ...gk.pos }, res = '';
    for (let i = 0; i < 180 && !res; i++) { m.update(1 / 60); const b = m.ball; if (!struck && b.lastTouch === s && !b.owner) { struck = true; k0 = { ...gk.pos }; } if (struck && !gk.action && v2.dist(gk.pos, k0) > 0.4) stepped++; if (struck && b.lastTouch === gk) res = 'saved'; else if (struck && Math.abs(b.x) > 53) res = 'in'; }
    if (res === 'saved') saved++;
  }
  console.log(`  saved ${saved}/${N}`);
  assert.ok(saved >= N / 3, `saved ${saved}/${N}`);
  assert.ok(stepped > 0, 'he moved his feet before going');
  } finally { Math.random = random; }
});
