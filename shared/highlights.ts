/**
 * Highlights of the day: a goal's replay, submitted by a player, scored, and the best three shown on a reel.
 * This file is shared by the game and the highlights server (server/highlights), so both read, check and score a
 * replay the same way: the server never takes the game's word for a score, it works it out again from the replay.
 *
 * A replay is the recorded match frames around a goal (as the game's instant replay draws them): the ball, and each
 * player's place, heading and pose. It is packed small: 15 frames a second, places to the centimetre, joint rotations
 * in a byte per component, each value stored as the change since the frame before (so it compresses well), then
 * gzipped. About 9 seconds of an 11-a-side goal comes to roughly 60-150 kB.
 */

export const HIGHLIGHTS = {
  /** Submissions a player can make in a day (UTC). */
  perDay: 3,
  /** And from one network address in a day (a household, or someone clearing their storage to get round the above). */
  perAddressDay: 8,
  /** Submissions the server takes in a day, all players together (the folder never runs away). */
  perDayTotal: 500,
  /** Days a submission is kept. */
  keepDays: 7,
  /** The largest replay accepted, compressed. */
  maxBytes: 400 * 1024,
  /** How many make the reel. */
  reel: 3,
};
export const REPLAY_FPS = 15;
export const BONES = 22;
const MAGIC = 0x52474254; // 'TBGR'
const VERSION = 1;

/** One recorded frame, as the game draws it: seconds, the ball (x, y, z), and per player [x, z, heading, pelvis x, y,
 *  z, then 22 joint quaternions (x, y, z, w)], or null for a player not on the pitch. */
export interface ReplayFrame { t: number; ball: ArrayLike<number>; agents: Array<ArrayLike<number> | null> }

/** What a submission says about itself. Ids only, never free text: whatever is shown on the reel comes from the
 *  game's own team and player lists. */
export interface HighlightMeta {
  v: 1;
  mode: 'kickoff' | 'futsal' | 'fut';
  surface: string;
  /** Pitch length and width (m). */
  pitch: [number, number];
  /** The two teams (ids) and which kit each wore. */
  teams: [string, string];
  kits: ['h' | 'a', 'h' | 'a'];
  /** Each recorded player: [team 0/1, card id]. */
  players: Array<[0 | 1, string]>;
  /** Who scored (card id), for which side, at what minute, and the score after it. */
  scorer: string | null;
  scorerTeam: 0 | 1;
  minute: number;
  score: [number, number];
  /** The frame the ball crossed the line. */
  goalFrame: number;
}

export interface Replay { meta: HighlightMeta; frames: Array<{ t: number; ball: Float32Array; agents: Array<Float32Array | null> }> }

export function dayKey(at = Date.now()): string { return new Date(at).toISOString().slice(0, 10); }

/* ------------------------------------------------------------ packing ------------------------------------------- */

/** Pack a replay (frames already at REPLAY_FPS) into bytes (uncompressed: `pack` gzips). */
export function encodeReplay(meta: HighlightMeta, frames: ReplayFrame[]): Uint8Array {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const nA = meta.players.length, nF = frames.length;
  const i16PerFrame = 3 + nA * 6, i8PerFrame = nA * BONES * 4, maskBytes = Math.ceil(nA / 8);
  const i16 = new Int16Array(nF * i16PerFrame), i8 = new Int8Array(nF * i8PerFrame), mask = new Uint8Array(nF * maskBytes);
  const q16 = (v: number, s: number) => Math.max(-32768, Math.min(32767, Math.round(v * s)));
  frames.forEach((f, fi) => {
    let o = fi * i16PerFrame; i16[o++] = q16(f.ball[0], 100); i16[o++] = q16(f.ball[1], 100); i16[o++] = q16(f.ball[2], 100);
    for (let a = 0; a < nA; a++) {
      const p = f.agents[a]; const b = o + a * 6, c = fi * i8PerFrame + a * BONES * 4;
      if (!p) continue;
      mask[fi * maskBytes + (a >> 3)] |= 1 << (a & 7);
      i16[b] = q16(p[0], 100); i16[b + 1] = q16(p[1], 100); i16[b + 2] = q16(p[2], 10000);
      i16[b + 3] = q16(p[3], 1000); i16[b + 4] = q16(p[4], 1000); i16[b + 5] = q16(p[5], 1000);
      for (let j = 0; j < BONES; j++) {
        // (a quaternion and its negative are the same rotation: keep w >= 0 so the stream changes smoothly)
        const s = p[9 + j * 4] < 0 ? -1 : 1;
        for (let k = 0; k < 4; k++) i8[c + j * 4 + k] = Math.max(-127, Math.min(127, Math.round(p[6 + j * 4 + k] * s * 127)));
      }
    }
  });
  // each value as the change since the frame before (wrapping): long runs of small numbers, which gzip shrinks well
  for (let i = i16.length - 1; i >= i16PerFrame; i--) i16[i] = (i16[i] - i16[i - i16PerFrame]) << 16 >> 16;
  for (let i = i8.length - 1; i >= i8PerFrame; i--) i8[i] = (i8[i] - i8[i - i8PerFrame]) << 24 >> 24;
  const head = 4 + 1 + 1 + 2 + 1 + 1 + 4;
  const out = new Uint8Array(head + metaBytes.length + mask.length + i16.byteLength + i8.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true); dv.setUint8(4, VERSION); dv.setUint8(5, REPLAY_FPS); dv.setUint16(6, nF, true); dv.setUint8(8, nA); dv.setUint8(9, BONES); dv.setUint32(10, metaBytes.length, true);
  let o = head; out.set(metaBytes, o); o += metaBytes.length; out.set(mask, o); o += mask.length;
  new Uint8Array(out.buffer, o, i16.byteLength).set(new Uint8Array(i16.buffer)); o += i16.byteLength;
  out.set(new Uint8Array(i8.buffer), o);
  return out;
}

/** Unpack (and check) a replay. Throws on anything malformed or out of range. */
export function decodeReplay(bytes: Uint8Array): Replay {
  const head = 14; if (bytes.length < head) throw new Error('too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error('not a replay');
  if (dv.getUint8(4) !== VERSION || dv.getUint8(5) !== REPLAY_FPS || dv.getUint8(9) !== BONES) throw new Error('unsupported replay');
  const nF = dv.getUint16(6, true), nA = dv.getUint8(8), metaLen = dv.getUint32(10, true);
  if (nF < 20 || nF > 15 * 14 || nA < 2 || nA > 24 || metaLen > 8192) throw new Error('replay out of range');
  const i16PerFrame = 3 + nA * 6, i8PerFrame = nA * BONES * 4, maskBytes = Math.ceil(nA / 8);
  const need = head + metaLen + nF * maskBytes + nF * i16PerFrame * 2 + nF * i8PerFrame;
  if (bytes.length !== need) throw new Error('replay size mismatch');
  let o = head;
  const meta = checkMeta(JSON.parse(new TextDecoder().decode(bytes.subarray(o, o + metaLen))), nA, nF); o += metaLen;
  const mask = bytes.subarray(o, o + nF * maskBytes); o += nF * maskBytes;
  const i16 = new Int16Array(nF * i16PerFrame); new Uint8Array(i16.buffer).set(bytes.subarray(o, o + i16.byteLength)); o += i16.byteLength;
  const i8 = new Int8Array(nF * i8PerFrame); new Uint8Array(i8.buffer).set(bytes.subarray(o, o + i8.byteLength));
  for (let i = i16PerFrame; i < i16.length; i++) i16[i] = (i16[i] + i16[i - i16PerFrame]) << 16 >> 16;
  for (let i = i8PerFrame; i < i8.length; i++) i8[i] = (i8[i] + i8[i - i8PerFrame]) << 24 >> 24;
  const [L, W] = meta.pitch;
  const frames: Replay['frames'] = [];
  for (let fi = 0; fi < nF; fi++) {
    const b = fi * i16PerFrame; const ball = new Float32Array([i16[b] / 100, i16[b + 1] / 100, i16[b + 2] / 100]);
    if (Math.abs(ball[0]) > L / 2 + 20 || Math.abs(ball[2]) > W / 2 + 20 || ball[1] < -1 || ball[1] > 60) throw new Error('ball off the map');
    const agents: Array<Float32Array | null> = [];
    for (let a = 0; a < nA; a++) {
      if (!(mask[fi * maskBytes + (a >> 3)] & (1 << (a & 7)))) { agents.push(null); continue; }
      const p = new Float32Array(6 + BONES * 4); const c = b + 3 + a * 6;
      p[0] = i16[c] / 100; p[1] = i16[c + 1] / 100; p[2] = i16[c + 2] / 10000; p[3] = i16[c + 3] / 1000; p[4] = i16[c + 4] / 1000; p[5] = i16[c + 5] / 1000;
      if (Math.abs(p[0]) > L / 2 + 20 || Math.abs(p[1]) > W / 2 + 20) throw new Error('player off the map');
      const q = fi * i8PerFrame + a * BONES * 4;
      for (let j = 0; j < BONES; j++) {
        let x = i8[q + j * 4] / 127, y = i8[q + j * 4 + 1] / 127, z = i8[q + j * 4 + 2] / 127, w = i8[q + j * 4 + 3] / 127;
        const n = Math.hypot(x, y, z, w) || 1; x /= n; y /= n; z /= n; w /= n;
        p[6 + j * 4] = x; p[7 + j * 4] = y; p[8 + j * 4] = z; p[9 + j * 4] = w;
      }
      agents.push(p);
    }
    frames.push({ t: fi / REPLAY_FPS, ball, agents });
  }
  return { meta, frames };
}

const ID = /^[a-z0-9-]{1,40}$/, CARD = /^[a-z0-9-]{1,40}:[A-Za-z0-9_-]{1,40}$/;
function checkMeta(m: any, nA: number, nF: number): HighlightMeta {
  const ok = m && m.v === 1 && ['kickoff', 'futsal', 'fut'].includes(m.mode) && typeof m.surface === 'string' && ID.test(m.surface)
    && Array.isArray(m.pitch) && m.pitch.length === 2 && m.pitch.every((x: any) => typeof x === 'number' && x >= 20 && x <= 130)
    && Array.isArray(m.teams) && m.teams.length === 2 && m.teams.every((x: any) => typeof x === 'string' && ID.test(x))
    && Array.isArray(m.kits) && m.kits.length === 2 && m.kits.every((x: any) => x === 'h' || x === 'a')
    && Array.isArray(m.players) && m.players.length === nA && m.players.every((p: any) => Array.isArray(p) && (p[0] === 0 || p[0] === 1) && typeof p[1] === 'string' && CARD.test(p[1]))
    && (m.scorer === null || (typeof m.scorer === 'string' && CARD.test(m.scorer))) && (m.scorerTeam === 0 || m.scorerTeam === 1)
    && Number.isInteger(m.minute) && m.minute >= 0 && m.minute <= 130
    && Array.isArray(m.score) && m.score.length === 2 && m.score.every((x: any) => Number.isInteger(x) && x >= 0 && x <= 30)
    && Number.isInteger(m.goalFrame) && m.goalFrame >= 10 && m.goalFrame < nF;
  if (!ok) throw new Error('bad replay details');
  return { v: 1, mode: m.mode, surface: m.surface, pitch: [m.pitch[0], m.pitch[1]], teams: [m.teams[0], m.teams[1]], kits: [m.kits[0], m.kits[1]], players: m.players.map((p: any) => [p[0], p[1]]), scorer: m.scorer, scorerTeam: m.scorerTeam, minute: m.minute, score: [m.score[0], m.score[1]], goalFrame: m.goalFrame };
}

/** gzip (where the platform has CompressionStream: every current browser, Node 18+, Cloudflare Workers). */
export async function pack(bytes: Uint8Array): Promise<Uint8Array> { return stream(bytes, new CompressionStream('gzip')); }
export async function unpack(bytes: Uint8Array, limit = 8 * 1024 * 1024): Promise<Uint8Array> { return stream(bytes, new DecompressionStream('gzip'), limit); }
async function stream(bytes: Uint8Array, t: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const r = (new Blob([bytes as BlobPart]).stream().pipeThrough(t as any) as ReadableStream<Uint8Array>).getReader(); const parts: Uint8Array[] = []; let n = 0;
  for (;;) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > limit) { await r.cancel(); throw new Error('too large'); } parts.push(value); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}

/* ------------------------------------------------------------ scoring ------------------------------------------- */

export interface HighlightScore {
  /** 0..100. */
  score: number;
  /** What kind of goal it reads as, for the reel's caption. */
  label: string;
  /** The parts it was scored on (for the dev's view). */
  parts: Record<string, number>;
}

/**
 * How good a goal is, from the replay alone (the server runs this too: nobody can send their own score). What makes a
 * goal of the day, roughly in FIFA's terms: where it was struck from, how hard, how much it bent, where it went in
 * (the top corner beats the middle of the net), how it was struck (a volley or a header off the ground), a dribble
 * through players, and a move: the ball worked through several of the side before the finish. A tap-in scores low,
 * a 30-yard curler into the top corner or a solo run through the defence high.
 */
export function scoreReplay(r: Replay): HighlightScore {
  const F = r.frames, m = r.meta; const g = Math.min(m.goalFrame, F.length - 1); const L = m.pitch[0], W = m.pitch[1];
  const futsal = m.mode === 'futsal'; const sc = futsal ? 0.45 : 1; // (a futsal pitch is about half the size)
  const dt = 1 / REPLAY_FPS;
  const vel = (i: number) => { const a = F[Math.max(0, i - 1)].ball, b = F[i].ball; return [(b[0] - a[0]) / dt, (b[1] - a[1]) / dt, (b[2] - a[2]) / dt]; };
  const speed = (i: number) => { const v = vel(i); return Math.hypot(v[0], v[1], v[2]); };
  const side = Math.sign(F[g].ball[0]) || 1;
  // the strike: going back from the goal, the last frame where the ball suddenly sped up (not a bounce: a bounce turns
  // the vertical speed round but doesn't add much)
  let strike = -1;
  for (let i = g; i > 1; i--) {
    const s0 = speed(i - 1), s1 = speed(i); const v0 = vel(i - 1), v1 = vel(i);
    const bounce = F[i - 1].ball[1] < 0.3 && v0[1] < 0 && v1[1] > 0 && s1 < s0 * 1.15;
    if (s1 - s0 > 6 && s1 > 9 && !bounce) { strike = i - 1; break; }
  }
  const parts: Record<string, number> = {};
  if (strike < 0) return { score: 5, label: 'Goal', parts: { strike: 0 } };
  const from = F[strike].ball; const goalX = side * L / 2;
  const dist = Math.hypot(goalX - from[0], from[2]);
  // speed just after the strike (the next frames, to step over the contact frame)
  const shotSpeed = Math.max(speed(Math.min(g, strike + 1)), speed(Math.min(g, strike + 2)));
  // the bend: how far the ball's path strays from the straight line between where it was struck and where it crossed
  const to = F[g].ball; const dx = to[0] - from[0], dz = to[2] - from[2]; const len = Math.hypot(dx, dz) || 1;
  let curl = 0; for (let i = strike; i <= g; i++) { const b = F[i].ball; curl = Math.max(curl, Math.abs(((b[0] - from[0]) * dz - (b[2] - from[2]) * dx) / len)); }
  // where it went in: near a post, and high (the top corner)
  const goalW = futsal ? 3 : 7.32, goalH = futsal ? 2 : 2.44;
  const post = 1 - Math.min(1, Math.abs(Math.abs(to[2]) - goalW / 2) / (goalW / 2)); const high = Math.min(1, Math.max(0, to[1] / goalH));
  const corner = post * high;
  // how it was struck: off the ground (a volley, a header), or chipped (a high arc for its length)
  let peak = 0; for (let i = strike; i <= g; i++) peak = Math.max(peak, F[i].ball[1]);
  const volley = from[1] > 0.45 ? 1 : 0; const header = from[1] > 1.3 ? 1 : 0; const chip = peak > Math.max(3, dist * 0.18) && dist > 12 * sc ? 1 : 0;
  // who had it: at each frame, the player nearest the ball (if close enough to have it)
  const team = (a: number) => m.players[a]?.[0];
  const holder = (i: number) => {
    let best = -1, bd = 1.4; const b = F[i].ball; if (b[1] > 2.2) return -1;
    F[i].agents.forEach((p, a) => { if (!p) return; const d = Math.hypot(p[0] - b[0], p[1] - b[2]); if (d < bd) { bd = d; best = a; } });
    return best;
  };
  const scorerIdx = holder(strike) >= 0 ? holder(strike) : holder(Math.max(0, strike - 1));
  // the run: how far the scorer carried it himself before the strike, and how many of the other side he went past
  let runStart = strike; let gap = 0;
  for (let i = strike; i >= 0; i--) { const h = holder(i); if (h === scorerIdx) { runStart = i; gap = 0; } else if (h >= 0 || ++gap > 6) break; }
  const runDist = Math.hypot(F[strike].ball[0] - F[runStart].ball[0], F[strike].ball[2] - F[runStart].ball[2]);
  const goalSideOf = (i: number, a: number) => { const p = F[i].agents[a]; return p ? (p[0] - F[i].ball[0]) * side > 0 : false; };
  let beaten = 0;
  if (scorerIdx >= 0) F[runStart].agents.forEach((p, a) => { if (p && team(a) !== team(scorerIdx) && goalSideOf(runStart, a) && !goalSideOf(strike, a) && Math.hypot(p[0] - F[runStart].ball[0], p[1] - F[runStart].ball[2]) < 25 * sc) beaten++; });
  // the move: different players of the scoring side who had the ball in the build-up
  const had = new Set<number>(); for (let i = Math.max(0, strike - 7 * REPLAY_FPS); i <= strike; i++) { const h = holder(i); if (h >= 0 && team(h) === m.scorerTeam) had.add(h); }
  const passes = Math.max(0, had.size - 1);
  parts.distance = Math.round(dist * 10) / 10; parts.speed = Math.round(shotSpeed * 10) / 10; parts.curl = Math.round(curl * 100) / 100;
  parts.corner = Math.round(corner * 100) / 100; parts.volley = volley; parts.header = header; parts.chip = chip;
  parts.run = Math.round(runDist * 10) / 10; parts.beaten = beaten; parts.passes = passes;
  // weights: each part brings up to its share, the whole kept to 0..100
  const d = dist / sc, run = runDist / sc;
  const s = 26 * clamp01((d - 8) / 22) + 10 * clamp01((shotSpeed - 14) / 16) + 13 * clamp01(curl / (2.5 * sc)) + 12 * corner
    + 8 * Math.max(volley * (header ? 0.6 : 1), chip) + 14 * clamp01(run / 25) + 10 * clamp01(beaten / 3) + 7 * clamp01(passes / 4);
  const score = Math.round(Math.max(1, Math.min(100, s)));
  const label = header ? 'Header' : chip ? 'Chip' : beaten >= 2 || run > 22 * sc ? 'Solo run' : volley ? 'Volley' : d >= 24 && curl > 1.2 * sc ? 'Long-range curler'
    : d >= 24 ? 'Long-range strike' : curl > 1.5 * sc ? 'Curler' : passes >= 3 ? 'Team goal' : corner > 0.6 ? 'Top corner' : 'Finish';
  return { score, label, parts };
}
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** A short, stable handle for a submitter (never a real name: the device's random id, hashed). */
export function handleOf(device: string): string {
  let h = 2166136261; for (let i = 0; i < device.length; i++) { h ^= device.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `Player ${String((h >>> 0) % 9000 + 1000)}`;
}
