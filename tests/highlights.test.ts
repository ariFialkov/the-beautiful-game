import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalReplay } from './helpers/goalReplay';
import { encodeReplay, decodeReplay, pack, unpack, scoreReplay, REPLAY_FPS, BONES, HIGHLIGHTS, type HighlightMeta, type ReplayFrame } from '../shared/highlights';

test('highlights: a goal replay packs small and comes back as it was', async () => {
  const { meta, frames } = goalReplay();
  const raw = encodeReplay(meta, frames); const gz = await pack(raw);
  assert.ok(gz.length < HIGHLIGHTS.maxBytes / 2, `packed ${gz.length} bytes`);
  const r = decodeReplay(await unpack(gz));
  assert.deepEqual(r.meta, meta); assert.equal(r.frames.length, frames.length);
  let pos = 0, quat = 0, ball = 0;
  frames.forEach((f, i) => {
    const g = r.frames[i]; ball = Math.max(ball, Math.hypot(f.ball[0] - g.ball[0], f.ball[1] - g.ball[1], f.ball[2] - g.ball[2]));
    f.agents.forEach((p, a) => {
      const q = g.agents[a]!; pos = Math.max(pos, Math.hypot(p![0] - q[0], p![1] - q[1]));
      for (let j = 0; j < BONES; j++) { const d = Math.abs(p![6 + j * 4] * q[6 + j * 4] + p![7 + j * 4] * q[7 + j * 4] + p![8 + j * 4] * q[8 + j * 4] + p![9 + j * 4] * q[9 + j * 4]); quat = Math.max(quat, 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI); }
    });
  });
  assert.ok(ball < 0.01 && pos < 0.01, `places within a centimetre: ball ${ball}, players ${pos}`);
  assert.ok(quat < 2.5, `joints within ${quat.toFixed(2)} degrees`);
  const s = scoreReplay(r); assert.ok(s.score >= 1 && s.score <= 100, JSON.stringify(s));
  console.log(`  # ${frames.length} frames, ${(gz.length / 1024).toFixed(0)} kB packed; scored ${s.score} (${s.label}) ${JSON.stringify(s.parts)}`);
});

/** A made-up replay: two players and a keeper, the ball struck from `from` along a path into the goal at (z, height). */
function synthetic(o: { from: [number, number]; to: [number, number]; bend?: number; speed?: number; run?: number; defenders?: number }) {
  const L = 105, W = 68; const n = 4 + (o.defenders ?? 0);
  const frames: ReplayFrame[] = []; const strikeAt = 70; const dur = Math.hypot(L / 2 - o.from[0], o.to[0] - o.from[1]) / (o.speed ?? 25);
  const pose = (x: number, z: number) => { const p = new Float32Array(6 + BONES * 4); p[0] = x; p[1] = z; for (let j = 0; j < BONES; j++) p[9 + j * 4] = 1; return p; };
  for (let i = 0; i < strikeAt + Math.ceil(dur * REPLAY_FPS) + 20; i++) {
    const t = i / REPLAY_FPS; let ball: number[];
    const runFrom = o.from[0] - (o.run ?? 0);
    if (i <= strikeAt) { const k = i / strikeAt; ball = [runFrom + (o.from[0] - runFrom) * k, 0.11, o.from[1]]; }
    else { const k = Math.min(1.05, (t - strikeAt / REPLAY_FPS) / dur); ball = [o.from[0] + (L / 2 - o.from[0]) * k, 0.11 + o.to[1] * k, o.from[1] + (o.to[0] - o.from[1]) * k + (o.bend ?? 0) * Math.sin(Math.PI * Math.min(1, k))]; }
    const agents: Array<Float32Array | null> = [pose(Math.min(ball[0], o.from[0]) - 0.6, i <= strikeAt ? ball[2] : o.from[1]), pose(-20, 10), pose(L / 2 - 1, 0), pose(0, -20)];
    for (let d = 0; d < (o.defenders ?? 0); d++) agents.push(pose(runFrom + 6 + d * 5, o.from[1] + (d % 2 ? 0.8 : -0.8)));
    frames.push({ t, ball, agents });
  }
  const goalFrame = frames.findIndex((f) => f.ball[0] >= L / 2 - 0.05);
  const meta: HighlightMeta = { v: 1, mode: 'kickoff', surface: 'dry', pitch: [L, W], teams: ['lon-royals', 'mad-blancos'], kits: ['h', 'h'],
    players: [[0, 'lon-royals:a'], [0, 'lon-royals:b'], [1, 'mad-blancos:gk'], [1, 'mad-blancos:c'], ...Array.from({ length: o.defenders ?? 0 }, (_, d) => [1, `mad-blancos:d${d}`] as [0 | 1, string])],
    scorer: 'lon-royals:a', scorerTeam: 0, minute: 30, score: [1, 0], goalFrame };
  return decodeReplay(encodeReplay(meta, frames));
}

test('highlights: the algorithm rates a screamer and a solo run over a tap-in', () => {
  const tap = scoreReplay(synthetic({ from: [48, 0.5], to: [0.3, 0.3], speed: 15 }));
  const curler = scoreReplay(synthetic({ from: [24, 8], to: [-3.4, 2.2], bend: 2.6, speed: 27 }));
  const solo = scoreReplay(synthetic({ from: [38, -4], to: [2.6, 0.4], run: 30, defenders: 3, speed: 22 }));
  assert.ok(curler.score > tap.score + 35, `curler ${curler.score} vs tap-in ${tap.score}`);
  assert.ok(solo.score > tap.score + 20, `solo ${solo.score} vs tap-in ${tap.score}`);
  assert.equal(curler.label, 'Long-range curler'); assert.equal(solo.label, 'Solo run');
  assert.ok(tap.score < 30, `a tap-in is no highlight: ${tap.score}`);
  console.log(`  # tap-in ${tap.score} ${tap.label}, curler ${curler.score} ${curler.label}, solo ${solo.score} ${solo.label}`);
});

test('highlights: a doctored or broken replay is refused', async () => {
  const { meta, frames } = goalReplay();
  const raw = encodeReplay(meta, frames);
  assert.throws(() => decodeReplay(raw.slice(0, raw.length - 3)), /size/);
  assert.throws(() => decodeReplay(new Uint8Array(64)), /replay/);
  const far = frames.map((f) => ({ ...f, ball: [f.ball[0] + 300, f.ball[1], f.ball[2]] }));
  assert.throws(() => decodeReplay(encodeReplay(meta, far)), /map/);
  assert.throws(() => decodeReplay(encodeReplay({ ...meta, teams: ['<script>', 'x'] as any }, frames)), /details/);
  await assert.rejects(unpack(await pack(new Uint8Array(9 * 1024 * 1024)), 8 * 1024 * 1024), /large/);
});
