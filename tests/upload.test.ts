import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** File types the platform the game is uploaded to refuses (everything in public/ is copied into the build). */
const REFUSED = ['.md', '.webmanifest', '.glb'];
function files(dir: string): string[] { return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; }); }

test('upload: nothing in the build is of a type the platform refuses', () => {
  const bad = files('public').filter((f) => REFUSED.some((x) => f.toLowerCase().endsWith(x)));
  assert.deepEqual(bad, [], `refused by the platform: ${bad.join(', ')}`);
  assert.ok(!/\.webmanifest/.test(readFileSync('index.html', 'utf8')), 'index.html links a .webmanifest');
});

test('upload: the player models are all there, as glTF JSON', () => {
  const man = JSON.parse(readFileSync('public/models/manifest.json', 'utf8')) as { files: Record<string, { file: string; lo: string }> };
  for (const [k, v] of Object.entries(man.files)) for (const f of [v.file, v.lo]) {
    assert.ok(f.endsWith('.json') && existsSync(join('public/models', f)), `${k}: ${f}`);
    const j = JSON.parse(readFileSync(join('public/models', f), 'utf8')); assert.equal(j.asset?.version, '2.0', f);
  }
  // and the credits, for the sounds that need them
  for (const d of ['crowd', 'sfx', 'music']) { const c = JSON.parse(readFileSync(`public/${d}/credits.json`, 'utf8')); assert.ok(c.items.length > 0, d); }
});
