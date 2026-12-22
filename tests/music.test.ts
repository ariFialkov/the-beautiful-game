import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { shuffle } from '../src/app/music';

test('menu music: every song once per round, in a random order, never the same song twice running', () => {
  let s = 99; const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const first = [0, 0, 0, 0, 0]; let last: number | null = null;
  for (let r = 0; r < 4000; r++) {
    const o = shuffle(5, last, rand);
    assert.deepEqual([...o].sort(), [0, 1, 2, 3, 4]);
    assert.notEqual(o[0], last, 'the song just played opens the next round');
    first[o[0]]++; last = o[4];
  }
  for (const n of first) assert.ok(n > 600 && n < 1000, `first songs ${first}`);
  assert.deepEqual(shuffle(1, 0, rand), [0]);
});

test('menu music: every song is at the same loudness, and there', () => {
  const man = JSON.parse(readFileSync('public/music/manifest.json', 'utf8')) as { target: number; tracks: Array<{ file: string; title: string; artist: string; lufs: number }> };
  assert.ok(man.tracks.length >= 5);
  const l = man.tracks.map((t) => t.lufs);
  assert.ok(Math.max(...l) - Math.min(...l) <= 1, `loudness spread ${l}`);
  for (const t of man.tracks) { assert.ok(Math.abs(t.lufs - man.target) <= 1, `${t.title}: ${t.lufs} LUFS`); assert.ok(t.title && t.artist); assert.ok(existsSync(`public/music/${t.file}`), t.file); }
});
