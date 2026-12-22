/**
 * The highlights server: a Cloudflare Worker with an R2 bucket (both on Cloudflare's free tier).
 *
 *   GET  /quota?device=ID        how many submissions this player has left today
 *   POST /submit?device=ID       a goal replay (gzipped, see shared/highlights.ts): checked, scored here, stored
 *   GET  /top                    today's top three: the algorithm's, or the dev's own picks (manual mode)
 *   GET  /replay/DAY/ID          one replay
 *   GET  /list?day=DAY           (dev) every submission of a day, with its score
 *   PUT  /picks                  (dev) {day, ids: [three ids]} for manual mode, or {day, ids: null} for automatic
 *
 * Limits: HIGHLIGHTS.perDay a player (by the device's random id), perAddressDay a network address (kept only as a
 * salted hash that changes daily), perDayTotal in all. A replay is decoded, range-checked and scored here: what the
 * game claims about it is never taken on trust. Days older than keepDays are deleted. The dev's calls need the
 * ADMIN_KEY secret (wrangler secret put ADMIN_KEY), sent as "Authorization: Bearer ...".
 */
import { HIGHLIGHTS, dayKey, decodeReplay, unpack, scoreReplay, handleOf } from '../../../shared/highlights';

export interface Bucket {
  put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { customMetadata?: Record<string, string>; httpMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string>; customMetadata?: Record<string, string> } | null>;
  head(key: string): Promise<{ key: string; customMetadata?: Record<string, string>; uploaded: Date } | null>;
  list(opts: { prefix: string; cursor?: string; limit?: number; include?: string[] }): Promise<{ objects: Array<{ key: string; customMetadata?: Record<string, string>; uploaded: Date }>; truncated: boolean; cursor?: string }>;
  delete(keys: string | string[]): Promise<void>;
}
export interface Env { BUCKET: Bucket; ADMIN_KEY?: string; ALLOWED_ORIGINS?: string; SALT?: string }

const DEVICE = /^[A-Za-z0-9_-]{16,64}$/, DAY = /^\d{4}-\d{2}-\d{2}$/, ID = /^[a-f0-9-]{36}$/;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const cors = corsFor(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' } });
    try {
      const res = await route(req, env, new URL(req.url));
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (e: any) {
      return json({ error: 'server error' }, 500, cors);
    }
  },
};

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname.replace(/\/+$/, '');
  const today = dayKey();
  if (req.method === 'GET' && p === '/quota') {
    const device = url.searchParams.get('device') ?? ''; if (!DEVICE.test(device)) return json({ error: 'bad device' }, 400);
    const dev = await hash(device, 'dev'); const used = (await dayObjects(env, today)).filter((o) => o.customMetadata?.dev === dev).length;
    return json({ day: today, limit: HIGHLIGHTS.perDay, used, remaining: Math.max(0, HIGHLIGHTS.perDay - used) });
  }
  if (req.method === 'POST' && p === '/submit') return submit(req, env, url, today);
  if (req.method === 'GET' && p === '/top') return json(await top(env, today));
  const rm = p.match(/^\/replay\/(\d{4}-\d{2}-\d{2})\/([a-f0-9-]{36})$/);
  if (req.method === 'GET' && rm) {
    const o = await env.BUCKET.get(`d/${rm[1]}/${rm[2]}`); if (!o) return json({ error: 'not found' }, 404);
    return new Response(await o.arrayBuffer(), { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400, immutable' } });
  }
  if (p === '/list' || p === '/picks') {
    if (!admin(req, env)) return json({ error: 'not allowed' }, 401);
    if (req.method === 'GET' && p === '/list') {
      const day = url.searchParams.get('day') ?? today; if (!DAY.test(day)) return json({ error: 'bad day' }, 400);
      return json({ day, items: (await dayObjects(env, day)).map(entry).sort((a, b) => b.score - a.score), picks: await picksFor(env, day) });
    }
    if (req.method === 'PUT' && p === '/picks') {
      const body = await req.json().catch(() => null) as { day?: string; ids?: string[] | null } | null;
      const day = body?.day ?? today; if (!DAY.test(day)) return json({ error: 'bad day' }, 400);
      if (body?.ids === null) { await env.BUCKET.delete(`picks/${day}.json`); return json({ day, mode: 'auto' }); }
      const ids = body?.ids;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > HIGHLIGHTS.reel || !ids.every((i) => typeof i === 'string' && ID.test(i))) return json({ error: `pick 1 to ${HIGHLIGHTS.reel} submissions` }, 400);
      for (const i of ids) if (!(await env.BUCKET.head(`d/${day}/${i}`))) return json({ error: `no submission ${i} on ${day}` }, 400);
      await env.BUCKET.put(`picks/${day}.json`, JSON.stringify(ids), { httpMetadata: { contentType: 'application/json' } });
      return json({ day, mode: 'manual', ids });
    }
  }
  return json({ error: 'not found' }, 404);
}

async function submit(req: Request, env: Env, url: URL, today: string): Promise<Response> {
  const device = url.searchParams.get('device') ?? ''; if (!DEVICE.test(device)) return json({ error: 'bad device' }, 400);
  const len = Number(req.headers.get('Content-Length') ?? '0'); if (len > HIGHLIGHTS.maxBytes) return json({ error: 'replay too large' }, 413);
  const body = new Uint8Array(await req.arrayBuffer()); if (body.length > HIGHLIGHTS.maxBytes || body.length < 100) return json({ error: 'replay too large or empty' }, 413);
  let replay;
  try { replay = decodeReplay(await unpack(body, 4 * 1024 * 1024)); } catch (e: any) { return json({ error: `not a valid replay (${e?.message ?? e})` }, 400); }
  const objs = await dayObjects(env, today);
  const dev = await hash(device, 'dev'); const ip = await hash(req.headers.get('CF-Connecting-IP') ?? 'unknown', 'ip' + today + (env.SALT ?? ''));
  const used = objs.filter((o) => o.customMetadata?.dev === dev).length;
  if (used >= HIGHLIGHTS.perDay) return json({ error: 'no submissions left today', remaining: 0 }, 429);
  if (objs.filter((o) => o.customMetadata?.ip === ip).length >= HIGHLIGHTS.perAddressDay) return json({ error: 'too many submissions from this network today', remaining: 0 }, 429);
  if (objs.length >= HIGHLIGHTS.perDayTotal) return json({ error: 'the highlights are full for today', remaining: 0 }, 429);
  if (!objs.length) await prune(env, today); // (the day's first submission: clear out the old days)
  const s = scoreReplay(replay); const m = replay.meta; const id = crypto.randomUUID();
  const info = JSON.stringify({ mode: m.mode, teams: m.teams, scorer: m.scorer, scorerTeam: m.scorerTeam, minute: m.minute, score: m.score, surface: m.surface });
  await env.BUCKET.put(`d/${today}/${id}`, body, { customMetadata: { dev, ip, score: String(s.score), label: s.label, handle: handleOf(device), info, parts: JSON.stringify(s.parts) }, httpMetadata: { contentType: 'application/octet-stream' } });
  return json({ id, day: today, score: s.score, label: s.label, remaining: Math.max(0, HIGHLIGHTS.perDay - used - 1) });
}

/** Today's three: the dev's picks if there are any, else the best by score (and, early in a day with fewer than
 *  three, the best of the day before or the one before that to make up the reel). */
async function top(env: Env, today: string) {
  const picks = await picksFor(env, today);
  if (picks) {
    const items = (await Promise.all(picks.map(async (id) => { const h = await env.BUCKET.head(`d/${today}/${id}`); return h ? entry(h) : null; }))).filter((x): x is ReturnType<typeof entry> => !!x);
    if (items.length) return { day: today, mode: 'manual', items };
  }
  const items: Array<ReturnType<typeof entry>> = [];
  for (let back = 0; back < 3 && items.length < HIGHLIGHTS.reel; back++) {
    const day = dayKey(Date.parse(today) - back * 86400000);
    const best = (await dayObjects(env, day)).map(entry).sort((a, b) => b.score - a.score || a.at - b.at);
    items.push(...best.slice(0, HIGHLIGHTS.reel - items.length));
  }
  return { day: today, mode: 'auto', items };
}

function entry(o: { key: string; customMetadata?: Record<string, string>; uploaded: Date }) {
  const [, day, id] = o.key.split('/'); const md = o.customMetadata ?? {};
  let info: unknown = null; try { info = JSON.parse(md.info ?? 'null'); } catch { /* */ }
  let parts: unknown = null; try { parts = JSON.parse(md.parts ?? 'null'); } catch { /* */ }
  return { id, day, score: Number(md.score ?? 0), label: md.label ?? '', handle: md.handle ?? '', info, parts, at: new Date(o.uploaded).getTime() };
}

async function dayObjects(env: Env, day: string) {
  const out: Array<{ key: string; customMetadata?: Record<string, string>; uploaded: Date }> = []; let cursor: string | undefined;
  do { const r = await env.BUCKET.list({ prefix: `d/${day}/`, cursor, limit: 1000, include: ['customMetadata'] }); out.push(...r.objects); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
async function picksFor(env: Env, day: string): Promise<string[] | null> {
  const o = await env.BUCKET.get(`picks/${day}.json`); if (!o) return null;
  try { const ids = JSON.parse(await o.text()); return Array.isArray(ids) ? ids.filter((i) => typeof i === 'string' && ID.test(i)) : null; } catch { return null; }
}
async function prune(env: Env, today: string) {
  for (let back = HIGHLIGHTS.keepDays + 1; back <= HIGHLIGHTS.keepDays + 7; back++) {
    const day = dayKey(Date.parse(today) - back * 86400000);
    const objs = await dayObjects(env, day); if (objs.length) await env.BUCKET.delete(objs.map((o) => o.key));
    await env.BUCKET.delete(`picks/${day}.json`);
  }
}
function admin(req: Request, env: Env) {
  const key = env.ADMIN_KEY; const got = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!key || key.length < 16 || got.length !== key.length) return false;
  let d = 0; for (let i = 0; i < key.length; i++) d |= key.charCodeAt(i) ^ got.charCodeAt(i); return d === 0;
}
async function hash(s: string, salt: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + s));
  return Array.from(new Uint8Array(b).slice(0, 12), (x) => x.toString(16).padStart(2, '0')).join('');
}
function corsFor(req: Request, env: Env): Record<string, string> {
  const allowed = (env.ALLOWED_ORIGINS ?? '*').split(',').map((s) => s.trim()).filter(Boolean); const origin = req.headers.get('Origin') ?? '';
  return { 'Access-Control-Allow-Origin': allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : allowed[0] ?? '', Vary: 'Origin' };
}
function json(x: unknown, status = 200, headers: Record<string, string> = {}) { return new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } }); }
