import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { type Bucket } from '../server/highlights/src/worker';
import { goalReplay } from './helpers/goalReplay';
import { encodeReplay, pack, dayKey, HIGHLIGHTS } from '../shared/highlights';

/** Enough of R2 for the worker: objects with custom metadata, listed by prefix. */
class MemoryBucket implements Bucket {
  m = new Map<string, { body: Uint8Array; customMetadata?: Record<string, string>; uploaded: Date }>();
  async put(key: string, value: ArrayBuffer | Uint8Array | string, o: { customMetadata?: Record<string, string> } = {}) {
    const body = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value as ArrayBuffer);
    this.m.set(key, { body, customMetadata: o.customMetadata, uploaded: new Date() });
  }
  async get(key: string) { const o = this.m.get(key); return o ? { arrayBuffer: async () => o.body.slice().buffer, text: async () => new TextDecoder().decode(o.body), customMetadata: o.customMetadata } : null; }
  async head(key: string) { const o = this.m.get(key); return o ? { key, customMetadata: o.customMetadata, uploaded: o.uploaded } : null; }
  async list(o: { prefix: string }) { return { objects: [...this.m].filter(([k]) => k.startsWith(o.prefix)).map(([key, v]) => ({ key, customMetadata: v.customMetadata, uploaded: v.uploaded })), truncated: false }; }
  async delete(keys: string | string[]) { for (const k of Array.isArray(keys) ? keys : [keys]) this.m.delete(k); }
}
const ADMIN = 'a-long-test-admin-key-0123456789';
function env() { return { BUCKET: new MemoryBucket(), ADMIN_KEY: ADMIN }; }
const call = (e: ReturnType<typeof env>, path: string, init: RequestInit & { ip?: string } = {}) =>
  worker.fetch(new Request('https://h.example' + path, { ...init, headers: { 'CF-Connecting-IP': init.ip ?? '203.0.113.5', ...(init.headers ?? {}) } }), e as any);
const dev = (n: number) => `device-${String(n).padStart(12, '0')}`;

test('highlights server: daily limits per player, per address and in all; bad replays refused', async () => {
  const { meta, frames } = goalReplay(); const body = await pack(encodeReplay(meta, frames));
  const e = env();
  assert.deepEqual(await (await call(e, `/quota?device=${dev(1)}`)).json(), { day: dayKey(), limit: 3, used: 0, remaining: 3 });
  for (let i = 0; i < 3; i++) {
    const r = await call(e, `/submit?device=${dev(1)}`, { method: 'POST', body });
    assert.equal(r.status, 200); const j = await r.json() as any; assert.equal(j.remaining, 2 - i); assert.ok(j.score >= 1 && j.label);
  }
  const over = await call(e, `/submit?device=${dev(1)}`, { method: 'POST', body }); assert.equal(over.status, 429);
  assert.equal((await (await call(e, `/quota?device=${dev(1)}`)).json() as any).remaining, 0);
  // the same address, new devices: up to the address's limit
  for (let n = 2; n <= HIGHLIGHTS.perAddressDay - 2; n++) assert.equal((await call(e, `/submit?device=${dev(n)}`, { method: 'POST', body })).status, 200);
  assert.equal((await call(e, `/submit?device=${dev(99)}`, { method: 'POST', body })).status, 429, 'address limit');
  assert.equal((await call(e, `/submit?device=${dev(99)}`, { method: 'POST', body, ip: '198.51.100.7' })).status, 200, 'another address is fine');
  // the day's total
  const total = HIGHLIGHTS.perDayTotal; HIGHLIGHTS.perDayTotal = 9;
  try { assert.equal((await call(e, `/submit?device=${dev(50)}`, { method: 'POST', body, ip: '192.0.2.1' })).status, 429, 'daily total'); } finally { HIGHLIGHTS.perDayTotal = total; }
  // broken or doctored
  assert.equal((await call(e, `/submit?device=${dev(60)}`, { method: 'POST', body: new Uint8Array(500).fill(7), ip: '192.0.2.9' })).status, 400);
  assert.equal((await call(e, `/submit?device=${dev(61)}`, { method: 'POST', body: await pack(encodeReplay({ ...meta, minute: 999 }, frames)), ip: '192.0.2.9' })).status, 400);
  assert.equal((await call(e, `/submit?device=bad`, { method: 'POST', body })).status, 400);
});

test('highlights server: the top three by score, or the dev\'s own picks (and back)', async () => {
  const e = env(); const { meta, frames } = goalReplay(); const body = await pack(encodeReplay(meta, frames)); const day = dayKey();
  const ids: string[] = [];
  for (let n = 0; n < 5; n++) { const j = await (await call(e, `/submit?device=${dev(n)}`, { method: 'POST', body, ip: `10.0.0.${n}` })).json() as any; ids.push(j.id); }
  // (made-up scores, so the order is known)
  ids.forEach((id, i) => { const o = e.BUCKET.m.get(`d/${day}/${id}`)!; o.customMetadata!.score = String([40, 90, 10, 70, 55][i]); });
  let top = await (await call(e, '/top')).json() as any;
  assert.equal(top.mode, 'auto'); assert.deepEqual(top.items.map((x: any) => x.score), [90, 70, 55]);
  assert.ok(top.items.every((x: any) => x.handle.startsWith('Player ') && x.info.teams[0] === 'lon-royals'));
  assert.equal((await call(e, `/replay/${day}/${top.items[0].id}`)).status, 200);
  // manual mode: only with the key
  const pick = { day, ids: [ids[2], ids[0]] };
  assert.equal((await call(e, '/picks', { method: 'PUT', body: JSON.stringify(pick) })).status, 401);
  assert.equal((await call(e, '/picks', { method: 'PUT', body: JSON.stringify(pick), headers: { Authorization: 'Bearer wrong-key-wrong-key-wrong-key-00' } })).status, 401);
  assert.equal((await call(e, '/list', { headers: { Authorization: `Bearer ${ADMIN}` } })).status, 200);
  assert.equal((await call(e, '/picks', { method: 'PUT', body: JSON.stringify(pick), headers: { Authorization: `Bearer ${ADMIN}` } })).status, 200);
  top = await (await call(e, '/top')).json() as any;
  assert.equal(top.mode, 'manual'); assert.deepEqual(top.items.map((x: any) => x.id), [ids[2], ids[0]]);
  assert.equal((await call(e, '/picks', { method: 'PUT', body: JSON.stringify({ day, ids: ['nope'] }), headers: { Authorization: `Bearer ${ADMIN}` } })).status, 400);
  assert.equal((await call(e, '/picks', { method: 'PUT', body: JSON.stringify({ day, ids: null }), headers: { Authorization: `Bearer ${ADMIN}` } })).status, 200);
  assert.equal(((await (await call(e, '/top')).json()) as any).mode, 'auto');
});

test('highlights server: old days are cleared out', async () => {
  const e = env(); const { meta, frames } = goalReplay(); const body = await pack(encodeReplay(meta, frames));
  const old = dayKey(Date.now() - (HIGHLIGHTS.keepDays + 2) * 86400000), recent = dayKey(Date.now() - 86400000);
  await e.BUCKET.put(`d/${old}/x`, 'old'); await e.BUCKET.put(`d/${recent}/y`, 'recent');
  assert.equal((await call(e, `/submit?device=${dev(1)}`, { method: 'POST', body })).status, 200);
  assert.ok(!e.BUCKET.m.has(`d/${old}/x`) && e.BUCKET.m.has(`d/${recent}/y`));
});
