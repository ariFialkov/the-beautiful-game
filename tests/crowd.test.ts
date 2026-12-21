import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CROWD_EDGES, CROWD_FRAMES, type CrowdAtlas } from '../src/render/crowd';
import { CrowdMesh, type CrowdSeat } from '../src/render/crowdMesh';

const fi = (n: string) => (CROWD_FRAMES as readonly string[]).indexOf(n);
const atlas: CrowdAtlas = { color: new THREE.Texture(), mask: new THREE.Texture(), cols: CROWD_FRAMES.length, rows: 24, cellPx: [80, 160] };
function crowd(n = 400) {
  const seats: CrowdSeat[] = Array.from({ length: n }, (_, i) => ({ x: i * 0.5, y: 1, z: 30, yaw: Math.PI, side: i % 4 === 0 ? 1 : 0, depth: 0.5 }));
  return new CrowdMesh(atlas, seats, () => ({ shirt: new THREE.Color(1, 0, 0), legs: new THREE.Color(0, 0, 1), jacket: false, variant: 0, height: 1, width: 1 }), { light: new THREE.Color(1, 1, 1), msaa: false, roofShade: 0.3 });
}
const anim = (c: CrowdMesh) => (c.mesh.geometry.getAttribute('iAnim') as THREE.InstancedBufferAttribute).array as Float32Array;
const SEATED = new Set(['sit', 'lean', 'leanHalf', 'sitClapUp', 'sitClapOpen', 'sitClapMid', 'sitClapShut'].map(fi));
const CELEBRATING = new Set(['cheer', 'pump', 'armsHalf', 'pumpHalf', 'clapOpen', 'clapMid', 'clapShut', 'clapUp'].map(fi));

test('crowd: fans only ever blend between neighbouring poses (no jumps), get up for their goal and sit back down', () => {
  const edges = new Set(CROWD_EDGES.flatMap(([a, b]) => [`${fi(a)}-${fi(b)}`, `${fi(b)}-${fi(a)}`]));
  const c = crowd(); const A = anim(c); let t = 0;
  const step = (secs: number, check: () => void = () => {}) => { for (let k = 0; k < secs * 60; k++) { t += 1 / 60; c.update(1 / 60, t); for (let i = 0; i < 400; i++) { const a = A[i * 4], b = A[i * 4 + 1], m = A[i * 4 + 2]; assert.ok(a === b || edges.has(`${a}-${b}`), `fan ${i}: ${CROWD_FRAMES[a]} to ${CROWD_FRAMES[b]}`); assert.ok(m >= 0 && m <= 1); } check(); } };
  step(3);
  const count = (set: Set<number>, side: number) => { let n = 0; for (let i = 0; i < 400; i++) if ((i % 4 === 0 ? 1 : 0) === side && set.has(A[i * 4])) n++; return n; };
  assert.ok(count(SEATED, 0) === 300, 'all sat before the goal');
  c.goal(0);
  // nobody is up in the first instant: they get up through the rising poses, each at his own moment
  step(0.1); assert.ok(count(CELEBRATING, 0) === 0, 'no instant jump to arms up');
  let rising = 0; step(2.4, () => { for (let i = 0; i < 400; i++) if (A[i * 4] === fi('rise1') || A[i * 4] === fi('rise2')) rising++; });
  assert.ok(rising > 0, 'fans were seen rising');
  const up = count(CELEBRATING, 0); console.log(`  home fans celebrating 2.5 s after their goal: ${up}/300; away fans: ${count(CELEBRATING, 1)}/100`);
  assert.ok(up > 200, `${up}/300 home fans celebrating`);
  assert.equal(count(CELEBRATING, 1), 0, 'away fans do not celebrate a home goal');
  step(16);
  assert.ok(count(SEATED, 0) > 280, `back in their seats (${count(SEATED, 0)}/300)`);
});
