import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commentate, manifest } from './helpers/commentate';

test('the commentary box: one voice at a time, every goal called, no line twice running', () => {
  for (const [mode, seed] of [['kickoff', 'c1'], ['futsal', 'c2']] as const) {
    const { said, goals, t } = commentate(mode, seed);
    // nobody talks over anybody (a bigger moment cuts the last line short instead)
    for (let i = 1; i < said.length; i++) {
      const p = said[i - 1]; const end = p.stoppedAt ?? p.t + p.len;
      assert.ok(said[i].t >= end - 1e-6, `${mode}: "${said[i].what.join(' ')}" at ${said[i].t.toFixed(2)} talks over "${p.what.join(' ')}"`);
    }
    // the welcome, with both teams named
    assert.deepEqual(said[0].what.slice(1), ['team:lon-royals', 'team:mad-blancos'], `${mode}: the intro names the teams`);
    // every goal: the call comes at once
    for (const g of goals) assert.ok(said.some((s) => s.t >= g && s.t < g + 0.3 && s.what[0].startsWith('goal.')), `${mode}: the goal at ${g.toFixed(1)} is called`);
    // a variety of things, and the same line never twice in a row
    const cats = new Set(said.flatMap((s) => s.what.map((w) => w.split(':')[0])));
    for (const c of ['intro.open', 'name', 'x.', 'halftime', 'fulltime']) assert.ok([...cats].some((k) => k.startsWith(c)), `${mode}: says ${c}`);
    const lastOf = new Map<string, string>();
    for (const s of said) s.what.forEach((w, i) => {
      if (w.startsWith('name') || w.startsWith('team') || w.startsWith('x.') || (manifest.lines[w]?.length ?? 0) < 2) return;
      assert.notEqual(lastOf.get(w), s.keys[i], `${mode}: the same "${w}" line twice running`); lastOf.set(w, s.keys[i]);
    });
    // talking, but not non-stop: between a fifth and two thirds of the time
    const talk = said.reduce((s, x) => s + ((x.stoppedAt ?? x.t + x.len) - x.t), 0) / t;
    assert.ok(talk > 0.2 && talk < 0.67, `${mode}: talks ${(talk * 100).toFixed(0)}% of the time`);
    // both voices are heard
    assert.ok(said.some((s) => s.who.includes('C')) && said.some((s) => s.who.includes('L')), `${mode}: both voices`);
  }
});

test('the commentary audio: every file the manifest points into exists, and is fetched by its content hash', async () => {
  const { readFileSync } = await import('node:fs'); const { createHash } = await import('node:crypto');
  const files = [manifest.files.L, manifest.files.C, ...Object.values(manifest.teams).map((t) => t.file)];
  for (const f of files) {
    const bytes = readFileSync(new URL(`../public/commentary/${f}`, import.meta.url));
    // the hash is what keeps a cached manifest and its audio together (the service worker serves both from cache)
    assert.equal(manifest.hash?.[f], createHash('sha1').update(bytes).digest('hex').slice(0, 12), `${f}: the manifest's hash matches the file`);
    // and every clip sits inside its file, starting on an MP3 frame
    const spans = f === manifest.files.L || f === manifest.files.C
      ? Object.values(manifest.lines).flat().filter(([who]) => manifest.files[who] === f).map(([, o, n]) => [o, n])
      : Object.values(manifest.teams).filter((t) => t.file === f).flatMap((t) => [t.home, t.away, ...Object.values(t.players).flat()]).map(([o, n]) => [o, n]);
    for (const [o, n] of spans) {
      assert.ok(o + n <= bytes.length, `${f}: a clip at ${o} runs past the end`);
      assert.ok(bytes[o] === 0xff || (bytes[o] === 0x49 && bytes[o + 1] === 0x44), `${f}: the clip at ${o} starts on an MP3 frame or ID3 tag`);
    }
  }
});
