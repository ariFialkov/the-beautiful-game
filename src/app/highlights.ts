import { HIGHLIGHTS, dayKey, encodeReplay, decodeReplay, pack, unpack, scoreReplay, handleOf, type HighlightMeta, type ReplayFrame, type Replay } from '@shared/highlights';

/** One highlight on the reel (or in the dev's list). */
export interface HighlightItem {
  id: string; day: string; score: number; label: string; handle: string;
  info: { mode: HighlightMeta['mode']; teams: [string, string]; scorer: string | null; scorerTeam: 0 | 1; minute: number; score: [number, number]; surface: string };
  parts?: Record<string, number> | null;
}
export interface Top { mode: 'auto' | 'manual'; items: HighlightItem[] }
export interface Submitted { ok: boolean; remaining: number; score?: number; label?: string; error?: string }

interface Backend {
  readonly shared: boolean;
  quota(device: string): Promise<{ remaining: number; limit: number }>;
  submit(device: string, gz: Uint8Array): Promise<Submitted>;
  top(): Promise<Top>;
  replay(item: HighlightItem): Promise<Uint8Array>;
  list(day: string, key: string): Promise<{ items: HighlightItem[]; picks: string[] | null }>;
  setPicks(day: string, ids: string[] | null, key: string): Promise<void>;
}

/** The highlights server (server/highlights), at the address the build was given (VITE_HIGHLIGHTS_URL). */
class Remote implements Backend {
  readonly shared = true;
  constructor(private base: string) {}
  private async req(path: string, init?: RequestInit) {
    const r = await fetch(this.base + path, init); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error((j as any).error ?? `HTTP ${r.status}`), { status: r.status, body: j });
    return j as any;
  }
  async quota(device: string) { const j = await this.req(`/quota?device=${device}`); return { remaining: j.remaining, limit: j.limit }; }
  async submit(device: string, gz: Uint8Array): Promise<Submitted> {
    try { const j = await this.req(`/submit?device=${device}`, { method: 'POST', body: gz as BodyInit, headers: { 'Content-Type': 'application/octet-stream' } }); return { ok: true, remaining: j.remaining, score: j.score, label: j.label }; }
    catch (e: any) { return { ok: false, remaining: e?.body?.remaining ?? -1, error: e?.message ?? 'Could not submit' }; }
  }
  async top() { const j = await this.req('/top'); return { mode: j.mode, items: j.items } as Top; }
  async replay(item: HighlightItem) { const r = await fetch(`${this.base}/replay/${item.day}/${item.id}`); if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); }
  async list(day: string, key: string) { const j = await this.req(`/list?day=${day}`, { headers: { Authorization: `Bearer ${key}` } }); return { items: j.items, picks: j.picks }; }
  async setPicks(day: string, ids: string[] | null, key: string) { await this.req('/picks', { method: 'PUT', body: JSON.stringify({ day, ids }), headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }); }
}

/** No server configured: the same thing on this device, in IndexedDB: its own submissions, its own top three. Only
 *  today's are kept (the day's three at most, about 115 kB each: under half a megabyte in all); earlier days are
 *  cleared whenever the highlights are looked at or added to. */
class Local implements Backend {
  readonly shared = false;
  private db: Promise<IDBDatabase> | null = null;
  private open() {
    return this.db ??= new Promise((ok, fail) => {
      const r = indexedDB.open('tbg-highlights', 1);
      r.onupgradeneeded = () => { const s = r.result.createObjectStore('items', { keyPath: 'id' }); s.createIndex('day', 'day'); };
      r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
    });
  }
  private async all(day?: string): Promise<Array<HighlightItem & { bytes: Uint8Array; at: number }>> {
    const db = await this.open();
    return new Promise((ok, fail) => { const s = db.transaction('items').objectStore('items'); const r = day ? s.index('day').getAll(day) : s.getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
  }
  private async put(x: object) { const db = await this.open(); return new Promise<void>((ok, fail) => { const t = db.transaction('items', 'readwrite'); t.objectStore('items').put(x); t.oncomplete = () => ok(); t.onerror = () => fail(t.error); }); }
  private async drop(id: string) { const db = await this.open(); return new Promise<void>((ok) => { const t = db.transaction('items', 'readwrite'); t.objectStore('items').delete(id); t.oncomplete = () => ok(); t.onerror = () => ok(); }); }
  /** Clear out anything that isn't today's (and, should there somehow be more, all but today's best three). */
  private async tidy() {
    const today = dayKey(); const all = await this.all();
    const mine = all.filter((x) => x.day === today).sort((a, b) => b.score - a.score || a.at - b.at);
    for (const x of [...all.filter((y) => y.day !== today), ...mine.slice(HIGHLIGHTS.perDay)]) await this.drop(x.id);
    try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith('tbg.hlPicks.') && k !== `tbg.hlPicks.${today}`) localStorage.removeItem(k); } } catch { /* */ }
  }
  async quota() { await this.tidy(); const used = (await this.all(dayKey())).length; return { remaining: Math.max(0, HIGHLIGHTS.perDay - used), limit: HIGHLIGHTS.perDay }; }
  async submit(device: string, gz: Uint8Array): Promise<Submitted> {
    try {
      await this.tidy(); const day = dayKey(); const used = (await this.all(day)).length;
      if (used >= HIGHLIGHTS.perDay) return { ok: false, remaining: 0, error: 'No submissions left today' };
      const r = decodeReplay(await unpack(gz)); const s = scoreReplay(r); const m = r.meta;
      await this.put({ id: crypto.randomUUID(), day, score: s.score, label: s.label, handle: handleOf(device), parts: s.parts, at: Date.now(), bytes: gz,
        info: { mode: m.mode, teams: m.teams, scorer: m.scorer, scorerTeam: m.scorerTeam, minute: m.minute, score: m.score, surface: m.surface } });
      return { ok: true, remaining: HIGHLIGHTS.perDay - used - 1, score: s.score, label: s.label };
    } catch (e: any) { return { ok: false, remaining: -1, error: e?.message ?? 'Could not save it' }; }
  }
  async top(): Promise<Top> {
    await this.tidy(); const today = dayKey(); const all = (await this.all(today)).sort((a, b) => b.score - a.score || a.at - b.at); const picks = this.picks(today);
    if (picks) { const items = picks.map((id) => all.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x); if (items.length) return { mode: 'manual', items }; }
    return { mode: 'auto', items: all.slice(0, HIGHLIGHTS.reel) };
  }
  async replay(item: HighlightItem) { const x = (await this.all(item.day)).find((y) => y.id === item.id); if (!x) throw new Error('gone'); return x.bytes; }
  async list(day: string) { await this.tidy(); return { items: (await this.all(day)).sort((a, b) => b.score - a.score), picks: this.picks(day) }; }
  async setPicks(day: string, ids: string[] | null) { try { if (ids) localStorage.setItem(`tbg.hlPicks.${day}`, JSON.stringify(ids)); else localStorage.removeItem(`tbg.hlPicks.${day}`); } catch { /* */ } }
  private picks(day: string): string[] | null { try { const s = localStorage.getItem(`tbg.hlPicks.${day}`); return s ? JSON.parse(s) : null; } catch { return null; } }
}

/**
 * Highlights of the day (see shared/highlights.ts): submitting a goal's replay, and the reel of the day's best three.
 * Shared between every player when the build has a highlights server (VITE_HIGHLIGHTS_URL, see server/highlights);
 * without one, kept on this device.
 */
class Highlights {
  private backend: Backend;
  constructor() { const url = (import.meta.env.VITE_HIGHLIGHTS_URL as string | undefined)?.replace(/\/+$/, ''); this.backend = url ? new Remote(url) : new Local(); }
  /** Everyone's (a server), or this device's own. */
  get shared() { return this.backend.shared; }
  /** This device's own random id (no account needed: it is what the daily limit counts). */
  get device(): string {
    try {
      let d = localStorage.getItem('tbg.device');
      if (!d || !/^[A-Za-z0-9_-]{16,64}$/.test(d)) { d = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join(''); localStorage.setItem('tbg.device', d); }
      return d;
    } catch { return 'device-without-storage'; }
  }
  quota() { return this.backend.quota(this.device); }
  async submit(meta: HighlightMeta, frames: ReplayFrame[]) { return this.backend.submit(this.device, await pack(encodeReplay(meta, frames))); }
  top() { return this.backend.top(); }
  async replay(item: HighlightItem): Promise<Replay> { return decodeReplay(await unpack(await this.backend.replay(item))); }
  /* the dev's manual mode */
  get adminKey(): string { try { return localStorage.getItem('tbg.hlAdmin') ?? ''; } catch { return ''; } }
  set adminKey(k: string) { try { if (k) localStorage.setItem('tbg.hlAdmin', k); else localStorage.removeItem('tbg.hlAdmin'); } catch { /* */ } }
  list(day = dayKey()) { return this.backend.list(day, this.adminKey); }
  setPicks(ids: string[] | null, day = dayKey()) { return this.backend.setPicks(day, ids, this.adminKey); }
}
export const highlights = new Highlights();
