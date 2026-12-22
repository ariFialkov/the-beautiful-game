#!/usr/bin/env node
/**
 * Turn the player models (public/models/*.glb) into glTF JSON with their binary data embedded (*.json), and point the
 * models' manifest at them. The platform the game is uploaded to doesn't accept .glb files; the glTF loader reads
 * either form (it looks at the content, not the extension), and nothing about the models changes: the same JSON and
 * the same bytes, the bytes carried as base64 (about a third bigger on disk; much of that is won back by gzip).
 *
 *   node tools/models/glb-to-json.mjs            (converts every .glb in public/models, then removes it)
 */
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const dir = new URL('../../public/models/', import.meta.url).pathname;
let n = 0, before = 0, after = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.glb'))) {
  const b = readFileSync(join(dir, f)); const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error(`${f}: not a GLB`);
  let o = 12, json = null, bin = null;
  while (o < b.length) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true); const chunk = b.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8')); else if (type === 0x004e4942) bin = chunk;
    o += 8 + len;
  }
  if (!json) throw new Error(`${f}: no JSON chunk`);
  if (bin) {
    // (the GLB's own buffer is the one with no uri: give it the bytes as a data URI)
    const i = json.buffers.findIndex((x) => x.uri === undefined);
    json.buffers[i].uri = `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}`;
    json.buffers[i].byteLength = Math.min(json.buffers[i].byteLength, bin.length);
  }
  const out = f.replace(/\.glb$/, '.json'); const text = JSON.stringify(json);
  writeFileSync(join(dir, out), text); unlinkSync(join(dir, f));
  before += b.length; after += text.length; n++;
}
const mp = join(dir, 'manifest.json'); const man = readFileSync(mp, 'utf8');
writeFileSync(mp, man.replace(/\.glb"/g, '.json"'));
console.log(`${n} models: ${(before / 1e6).toFixed(2)} MB of .glb -> ${(after / 1e6).toFixed(2)} MB of .json`);
