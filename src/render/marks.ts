import * as THREE from 'three';

/** Marks left on the pitch that are too fine for the trail map (about 10 cm a texel): boot prints and slide streaks in
 *  snow, skid marks in the rain, faint scuffs on a dry day. Each is a small flat quad from one instanced mesh, cut from a
 *  generated atlas, that fades out over its own lifetime (the snow fills a print in, the grass stands back up). One draw
 *  call for all of them, a ring of fixed size (the oldest goes first). */

export type MarkKind = 'print' | 'skid' | 'scuff' | 'clear' | 'slide' | 'gouge' | 'flat';
const TILES: Record<MarkKind, number> = { print: 0, skid: 1, scuff: 2, clear: 3, slide: 4, gouge: 6, flat: 7 };
/** Kinds drawn in more than one variant (the next tile along), and kinds mirrored across at random. */
const VARIANTS: Partial<Record<MarkKind, number>> = { slide: 2 };
const MIRRORED: Partial<Record<MarkKind, boolean>> = { slide: true, gouge: true, flat: true };
const TILE_N = 8;

/** A whole slide as one tile, drawn pixel by pixel along +x from where the boot went in (x = 0) to where the body
 *  stopped (the right-hand end): narrow at first and widening to the hips, ragged along both edges, streaked the way it
 *  was dragged, with whatever it pushed up banked along the sides, heaped at the front and flung out beside it. One
 *  tile is stretched over the whole slide, so nothing repeats along it. */
type SlideLook = {
  floor: number[]; streak: number[]; under: number[]; wallLit: number[]; wallDark: number[]; rim: number[]; clump: number[];
  rimDark: number[]; floorA: number; rimA: number; rimW: number; mound: number; clumps: number; underAt: number; sheen?: number[];
};
function slideTile(d: Uint8ClampedArray, S: number, seed: number, L: SlideLook) {
  let sd = seed; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  // (1D value noise, smoothed; three octaves give a ragged but not jagged edge)
  const n1 = (n: number) => { const v = Array.from({ length: n + 2 }, rnd); return (t: number) => { const x = Math.max(0, Math.min(n, t * n)); const i = Math.floor(x), f = x - i, k = f * f * (3 - 2 * f); return v[i] + (v[i + 1] - v[i]) * k; }; };
  const fbm = () => { const a = n1(3), b = n1(9), c = n1(26); return (t: number) => (a(t) * 0.55 + b(t) * 0.3 + c(t) * 0.15) * 2 - 1; };
  const crumb = () => { const a = n1(5), b = n1(17), c = n1(53); return (t: number) => (a(t) * 0.35 + b(t) * 0.35 + c(t) * 0.3) * 2 - 1; }; // (rougher: a broken edge)
  // (2D value noise, stretched along the slide: nu cells along it, nv across, wrapping across)
  const n2 = (nu: number, nv: number) => { const gr = Array.from({ length: (nu + 2) * nv }, rnd); const G = (a: number, b: number) => gr[Math.min(nu + 1, a) * nv + ((b % nv) + nv) % nv];
    return (u: number, w: number) => { const x = Math.max(0, u) * nu, y = w * nv; const i = Math.floor(x), j = Math.floor(y); let fx = x - i, fy = y - j; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
      return (G(i, j) * (1 - fx) + G(i + 1, j) * fx) * (1 - fy) + (G(i, j + 1) * (1 - fx) + G(i + 1, j + 1) * fx) * fy; }; };
  const brk = n2(9, 37), grain = n2(38, 70);
  const cl = fbm(), eT = crumb(), eB = crumb(), rT = fbm(), rB = fbm(), wav = fbm(), dep = fbm(), lump = n1(41);
  const rows = Array.from({ length: S + 8 }, rnd), rows2 = Array.from({ length: S + 8 }, rnd), rows3 = Array.from({ length: S + 8 }, rnd);
  const at = (a: number[], i: number) => a[((i % S) + S) % S]; // (wrapping: a lookup can be scaled past the tile)
  const row = (a: number[], y: number) => { const i = Math.floor(y), f = y - i; return (at(a, i) * (1 - f) + at(a, i + 1) * f + (at(a, i - 1) + at(a, i + 2)) * 0.5) / 2; };
  const sm = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  // clumps thrown out to the sides, mostly toward the front
  const blobs = Array.from({ length: L.clumps }, () => { const u = 0.3 + 0.62 * Math.sqrt(rnd()); const side = rnd() < 0.5 ? -1 : 1; return { u, v: side * (0.6 + 0.24 * rnd()), r: 0.006 + 0.012 * rnd(), rv: 0.025 + 0.04 * rnd(), a: 0.5 + 0.5 * rnd() }; });
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S, v = ((y + 0.5) / S) * 2 - 1;
    // the groove's half-width: the trailing boot's where it went in, quickly the hips', rounded at both ends
    let hw = 0.54 * (0.36 + 0.64 * sm(0.0, 0.2, u)) * (1 + 0.2 * dep(u));
    if (u > 0.9) hw *= Math.sqrt(Math.max(0, 1 - ((u - 0.9) / 0.07) ** 2));
    if (u < 0.035) hw *= Math.sqrt(Math.max(0, 1 - ((0.035 - u) / 0.03) ** 2));
    const c = 0.08 * cl(u); const top = v >= c;
    const edge = Math.max(1e-4, hw * (1 + 0.26 * (top ? eT(u) : eB(u))));
    const dd = Math.abs(v - c) / edge; // < 1 inside the groove
    const out = Math.max(0, Math.abs(v - c) - edge); // how far outside it (in half-tile units)
    // the bank pushed up along each side: fuller toward the front, and heaped where it stopped
    const rimT = Math.max(0.01, L.rimW * (0.55 + 0.65 * u) * (1 + 0.35 * (top ? rT(u) : rB(u))) * (hw > 0.02 ? 1 : 0));
    let rimK = hw > 0.02 ? Math.max(0, 1 - out / rimT) ** 1.6 * sm(0.0, 0.08, u) : 0;
    const mu = (u - 0.975) / 0.03, mv = (v - c) / 0.6; const mound = L.mound * Math.exp(-(mu * mu + mv * mv) * 2.2) * (dd > 0.95 ? 1 : 0);
    rimK = Math.max(rimK, mound);
    let ca = 0; for (const b of blobs) { const q = ((u - b.u) / b.r) ** 2 + ((v - b.v) / b.rv) ** 2; if (q < 1) ca = Math.max(ca, b.a * (1 - q) ** 0.7); }
    // inside: the floor, streaked the way it was dragged (the streaks wander a little), and what shows underneath
    const yy = y + 3 * wav(u); const st = row(rows, yy), st2 = row(rows2, yy * 0.5);
    const depth = Math.max(0, 1 - dd * dd); const press = sm(0.25, 0.75, u) * depth;
    // (what shows underneath comes through in broken streaks where his weight was, never as a solid patch)
    const under = 0.8 * sm(L.underAt, L.underAt + 0.16, press * (0.3 + 0.9 * st2) + 0.18 * dep(Math.min(1, u * 2.7))) * sm(0.3, 0.6, row(rows3, yy * 1.7)) * sm(0.2, 0.55, brk(u * 1.3 + 0.1, yy / S + 0.31));
    const lumpK = 0.8 * sm(0.42, 0.62, lump(u) * row(rows3, yy * 0.35 + 40)) * depth; // (lumps of packed snow left in it)
    let r = L.floor[0], g = L.floor[1], b = L.floor[2];
    const sk = sm(0.45, 0.8, st) * sm(0.25, 0.65, brk(u, yy / S)); // (each streak runs a while and breaks off) r += (L.streak[0] - r) * sk; g += (L.streak[1] - g) * sk; b += (L.streak[2] - b) * sk;
    r += (L.under[0] - r) * under; g += (L.under[1] - g) * under; b += (L.under[2] - b) * under;
    r += (L.streak[0] - r) * lumpK; g += (L.streak[1] - g) * lumpK; b += (L.streak[2] - b) * lumpK;
    const gn = 0.94 + 0.12 * grain(u, yy / S); r *= gn; g *= gn; b *= gn;
    if (L.sheen) { const w = Math.max(0, 1 - Math.abs(v - c) / 0.07) * 0.35 * sm(0.2, 0.6, u); r += (L.sheen[0] - r) * w; g += (L.sheen[1] - g) * w; b += (L.sheen[2] - b) * w; }
    // the walls: lit on the near side, in shade on the far (as the rest of the atlas)
    const wall = sm(0.7, 1.0, dd); const wc = top ? L.wallDark : L.wallLit; r += (wc[0] - r) * wall * 0.7; g += (wc[1] - g) * wall * 0.7; b += (wc[2] - b) * wall * 0.7;
    const inA = L.floorA * (1 - sm(0.94, 1.04, dd)) * (0.85 + 0.15 * st);
    // outside: the bank and the clumps over the bare ground
    const oa = Math.max(rimK * L.rimA, ca * L.rimA);
    // (the bank: in shade on the far side of the groove, lit on the near)
    const rr = rimK >= ca ? (top ? L.rimDark : L.rim) : L.clump; const shade = 1;
    const a = inA + oa * (1 - inA);
    const k = a > 0 ? inA / a : 1;
    const i = (y * S + x) * 4;
    d[i] = r * k + rr[0] * shade * (1 - k); d[i + 1] = g * k + rr[1] * shade * (1 - k); d[i + 2] = b * k + rr[2] * shade * (1 - k);
    d[i + 3] = 255 * Math.min(1, a) * (0.92 + 0.08 * rnd());
  }
}
const SNOW_SLIDE: SlideLook = { floor: [150, 160, 172], streak: [204, 212, 224], under: [92, 118, 90], wallLit: [232, 236, 244], wallDark: [112, 124, 146],
  rim: [252, 253, 255], rimDark: [190, 198, 214], clump: [244, 247, 252], floorA: 0.94, rimA: 0.9, rimW: 0.2, mound: 0.95, clumps: 18, underAt: 0.3 };
const WET_SLIDE: SlideLook = { floor: [92, 76, 50], streak: [76, 98, 52], under: [66, 52, 36], wallLit: [104, 122, 70], wallDark: [56, 48, 34],
  rim: [70, 102, 50], rimDark: [44, 66, 34], clump: [86, 70, 46], floorA: 0.86, rimA: 0.55, rimW: 0.12, mound: 0.7, clumps: 10, underAt: 0.35, sheen: [166, 176, 184] };
const DRY_SLIDE: SlideLook = { floor: [178, 196, 124], streak: [204, 214, 156], under: [132, 110, 72], wallLit: [190, 204, 140], wallDark: [120, 140, 84],
  rim: [150, 176, 98], rimDark: [110, 134, 70], clump: [128, 106, 70], floorA: 0.62, rimA: 0.35, rimW: 0.08, mound: 0.4, clumps: 6, underAt: 0.62 };

/** The atlas: eight 128 px tiles side by side. Each is drawn along +x (the direction of travel) and lit as if by a high
 *  sun from the far side, so a print reads as a dent and a skid as a gouge. The last four are whole slides (two in
 *  snow, one in the wet, one on a dry pitch), each stretched over its slide. */
export function marksAtlas(): THREE.CanvasTexture {
  const S = 128; const c = document.createElement('canvas'); c.width = S * TILE_N; c.height = S;
  const g = c.getContext('2d')!;
  let seed = 5; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const tile = (i: number, draw: () => void) => { g.save(); g.beginPath(); g.rect(i * S, 0, S, S); g.clip(); g.translate(i * S, 0); draw(); g.restore(); };
  const grad = typeof g.createRadialGradient === 'function'; // (a bare test canvas may not draw gradients)
  // a boot print pressed into snow: sole and heel, the walls lit on one side and shaded on the other, studs at the bottom
  tile(0, () => {
    // (the tile is stretched to the print's length and width, 31 × 13 cm: the art fills it - toe forward (+x), heel behind)
    const boot = (dx: number, dy: number, k = 1) => {
      g.beginPath(); g.ellipse(84 + dx, 64 + dy, 36 * k, 40 * k, 0, 0, Math.PI * 2); g.fill();          // the forefoot
      g.beginPath(); g.ellipse(58 + dx, 64 + dy, 22 * k, 30 * k, 0, 0, Math.PI * 2); g.fill();          // the waist
      g.beginPath(); g.ellipse(24 + dx, 64 + dy, 16 * k, 32 * k, 0, 0, Math.PI * 2); g.fill(); };       // the heel
    g.shadowBlur = 5;
    g.shadowColor = 'rgba(255,255,255,0.7)'; g.fillStyle = 'rgba(255,255,255,0.55)'; boot(-1, -8);   // the lit rim (snow pushed up)
    g.shadowColor = 'rgba(80,92,118,0.6)'; g.fillStyle = 'rgba(104,116,140,0.55)'; boot(1, 7);       // the shaded wall
    g.shadowBlur = 3; g.shadowColor = 'rgba(176,188,206,0.8)';
    g.fillStyle = 'rgba(182,193,210,0.92)'; boot(0, 0, 0.9);                                       // the packed floor
    g.shadowBlur = 0; g.fillStyle = 'rgba(160,172,192,0.5)';
    for (const [x, y] of [[104, 50], [104, 78], [90, 40], [90, 88], [74, 46], [74, 82], [24, 50], [24, 78]]) { g.beginPath(); g.ellipse(x, y, 3, 6, 0, 0, Math.PI * 2); g.fill(); } // (stud dents)
  });
  // a skid in wet turf: a gouge of mud, torn grass along its edges, deepest where the boot or the hip dug in
  {
    // (a short skid - a hard cut, a ball landing on the wet - so the gouge runs the tile's length: feathered along its edges, only
    // briefly at its ends; streaked along the way it was dragged)
    const img = typeof g.createImageData === 'function' ? g.createImageData(S, S) : null; const d = img?.data ?? new Uint8ClampedArray(S * S * 4); // (a bare test canvas may not have pixels)
    const row = Array.from({ length: S }, () => rnd()); const row2 = Array.from({ length: S }, () => rnd());
    const sm = (a: number[], y: number) => (a[Math.max(0, y - 1)] + a[y] * 2 + a[Math.min(S - 1, y + 1)]) / 4;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const across = Math.abs(y - 63.5) / 54, edge = 1 - Math.min(1, Math.max(0, (across - 0.55) / 0.45));
      const end = Math.min(1, Math.min(x, S - 1 - x) / 10);
      const streak = sm(row, y), grassy = sm(row2, y) * 0.7 + rnd() * 0.3;
      const water = Math.max(0, 1 - Math.abs(y - 63.5) / 9) * 0.16;
      let r = 100 + (76 - 100) * grassy, gg = 82 + (108 - 82) * grassy, b = 54 + (50 - 54) * grassy;
      r += (168 - r) * water; gg += (176 - gg) * water; b += (186 - b) * water;
      const i = (y * S + x) * 4; d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = 255 * 0.8 * edge * edge * end * (0.6 + 0.4 * streak) * (0.85 + 0.15 * rnd());
    }
    if (img) g.putImageData(img, 1 * S, 0);
  }
  // a scuff on dry grass: a pale brush of bent blades and a little loose earth
  tile(2, () => {
    for (let k = 0; k < 90; k++) { const x = 10 + rnd() * 108, y = 64 + (rnd() - 0.5) * 110 * Math.sin(Math.PI * (x / 128)); const a = 0.2 + rnd() * 0.35;
      g.fillStyle = rnd() < 0.3 ? `rgba(120,98,62,${a})` : `rgba(170,190,110,${a})`; g.fillRect(x, y, 5 + rnd() * 9, 3 + rnd() * 4); }
  });
  // snow cleared by a slide (or rolled flat by the ball): slush and grass showing through, snow banked up along both edges
  tile(3, () => {
    // a straight lane with rounded ends (the ball's groove is laid end to end from these; a hard cut leaves one)
    const lane = (y0: number, h: number) => { g.beginPath(); g.rect(12, y0, 104, h); g.moveTo(20, y0 + h / 2); g.ellipse(12, y0 + h / 2, 8, h / 2, 0, 0, Math.PI * 2); g.moveTo(124, y0 + h / 2); g.ellipse(116, y0 + h / 2, 8, h / 2, 0, 0, Math.PI * 2); g.fill(); };
    g.shadowBlur = 4; g.shadowColor = 'rgba(255,255,255,0.6)'; g.fillStyle = 'rgba(255,255,255,0.7)'; lane(10, 108);   // banked-up snow
    g.shadowColor = 'rgba(70,90,84,0.6)'; g.fillStyle = 'rgba(96,116,108,0.9)'; lane(24, 82);                          // slush
    g.shadowBlur = 0;
    for (let k = 0; k < 70; k++) { const x = 10 + rnd() * 108, y = 30 + rnd() * 70; g.fillStyle = `rgba(${rnd() < 0.55 ? '196,206,216' : '62,98,60'},${0.3 + rnd() * 0.4})`; g.fillRect(x, y, 8 + rnd() * 12, 3); }
  });
  // whole slides: in snow (two of them), in the wet, on a dry pitch
  if (typeof g.createImageData === 'function') {
    for (const [tl, seed, look] of [[4, 11, SNOW_SLIDE], [5, 29, SNOW_SLIDE], [6, 47, WET_SLIDE], [7, 61, DRY_SLIDE]] as const) {
      const img = g.createImageData(S, S); if (!img?.data) break; slideTile(img.data, S, seed, look); g.putImageData(img, tl * S, 0);
    }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  return t;
}

export class Marks {
  readonly mesh: THREE.InstancedMesh;
  readonly atlas: THREE.CanvasTexture;
  private info: THREE.InstancedBufferAttribute; // per mark: birth time, lifetime, atlas tile (+0.5 mirrored), strength
  private births: Float64Array; // (to know a slot is still the same mark when it's reshaped)
  private next = 0; private used = 0;
  private lo = Infinity; private hi = -1;
  private readonly time = { value: 0 };
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private up = new THREE.Vector3(0, 1, 0);
  private p = new THREE.Vector3(); private s = new THREE.Vector3();

  constructor(private capacity: number, y: number) {
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    this.births = new Float64Array(capacity).fill(-1e6);
    this.info = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4); this.info.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aMark', this.info);
    this.atlas = marksAtlas();
    const mat = new THREE.MeshLambertMaterial({ map: this.atlas, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const time = this.time;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uMarkTime = time;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aMark; uniform float uMarkTime; varying float vMarkA;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          { float tl = floor(aMark.z + 0.01); vec2 tuv = vMapUv; if (aMark.z - tl > 0.25) tuv.y = 1.0 - tuv.y; // (+0.5: mirrored)
            vMapUv = (tuv + vec2(tl, 0.0)) * vec2(${(1 / TILE_N).toFixed(4)}, 1.0); }
          { float age = uMarkTime - aMark.x; vMarkA = aMark.w * smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(aMark.y * 0.35, aMark.y, age)); }`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vMarkA;')
        .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vMarkA; if (diffuseColor.a < 0.004) discard;');
    };
    mat.customProgramCacheKey = () => 'pitch-marks';
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity); this.mesh.name = 'pitch-marks';
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 1; this.mesh.position.y = y; this.mesh.receiveShadow = true;
    this.mesh.count = 0; // (nothing drawn until the first mark)
    // every slot starts long dead, so slots not yet used draw nothing even if counted
    for (let i = 0; i < capacity; i++) this.info.setX(i, -1e6);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  /** A mark of `kind`, `len` × `wid` metres, centred at (x, z), lying along (dx, dz). Returns its slot (for reshape). */
  add(kind: MarkKind, x: number, z: number, dx: number, dz: number, len: number, wid: number, strength: number, life: number, now: number): number {
    const i = this.next; this.next = (this.next + 1) % this.capacity; this.used = Math.min(this.capacity, this.used + 1);
    const tile = TILES[kind] + Math.floor(Math.random() * (VARIANTS[kind] ?? 1)) + (MIRRORED[kind] && Math.random() < 0.5 ? 0.5 : 0);
    this.info.setXYZW(i, now, life, tile, Math.min(1, strength)); this.births[i] = now;
    this.place(i, x, z, dx, dz, len, wid);
    this.mesh.count = this.used;
    return i;
  }
  /** Stretch a mark made at `birth` to a new length and lie (a slide's, as it goes on): nothing if its slot has been
   *  reused since. */
  reshape(i: number, birth: number, x: number, z: number, dx: number, dz: number, len: number, wid: number) {
    if (this.births[i] === birth) this.place(i, x, z, dx, dz, len, wid);
  }
  private place(i: number, x: number, z: number, dx: number, dz: number, len: number, wid: number) {
    this.q.setFromAxisAngle(this.up, Math.atan2(-dz, dx));
    this.m4.compose(this.p.set(x, 0, z), this.q, this.s.set(len, 1, wid)); this.mesh.setMatrixAt(i, this.m4);
    this.lo = Math.min(this.lo, i); this.hi = Math.max(this.hi, i);
  }

  /** Per frame: the clock the fades run on, and the slots changed since last frame sent to the GPU. */
  update(now: number) {
    this.time.value = now;
    if (this.hi < 0) return;
    const n = this.hi - this.lo + 1;
    // (ranges add up until the renderer uploads them and clears the list: a frame that is not drawn loses nothing)
    this.mesh.instanceMatrix.addUpdateRange(this.lo * 16, n * 16); this.mesh.instanceMatrix.needsUpdate = true;
    this.info.addUpdateRange(this.lo * 4, n * 4); this.info.needsUpdate = true;
    this.lo = Infinity; this.hi = -1;
  }
}
