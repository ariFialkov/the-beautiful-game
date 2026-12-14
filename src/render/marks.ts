import * as THREE from 'three';

/** Marks left on the pitch that are too fine for the trail map (about 10 cm a texel): boot prints and slide streaks in
 *  snow, skid marks in the rain, faint scuffs on a dry day. Each is a small flat quad from one instanced mesh, cut from a
 *  generated atlas, that fades out over its own lifetime (the snow fills a print in, the grass stands back up). One draw
 *  call for all of them, a ring of fixed size (the oldest goes first). */

export type MarkKind = 'print' | 'skid' | 'scuff' | 'clear';
const TILES: Record<MarkKind, number> = { print: 0, skid: 1, scuff: 2, clear: 3 };
const TILE_N = 4;

/** The atlas: four 128 px tiles side by side. Each is drawn along +x (the direction of travel) and lit as if by a high sun
 *  from the far side, so a print reads as a dent and a skid as a gouge. */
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
    // (pieces are laid end to end along a slide, so the gouge runs the tile's length: feathered along its edges, only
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
    // a straight lane with rounded ends (laid end to end, the pieces make one continuous groove)
    const lane = (y0: number, h: number) => { g.beginPath(); g.rect(12, y0, 104, h); g.ellipse(12, y0 + h / 2, 8, h / 2, 0, 0, Math.PI * 2); g.ellipse(116, y0 + h / 2, 8, h / 2, 0, 0, Math.PI * 2); g.fill(); };
    g.shadowBlur = 4; g.shadowColor = 'rgba(255,255,255,0.6)'; g.fillStyle = 'rgba(255,255,255,0.7)'; lane(10, 108);   // banked-up snow
    g.shadowColor = 'rgba(70,90,84,0.6)'; g.fillStyle = 'rgba(96,116,108,0.9)'; lane(24, 82);                          // slush
    g.shadowBlur = 0;
    for (let k = 0; k < 70; k++) { const x = 10 + rnd() * 108, y = 30 + rnd() * 70; g.fillStyle = `rgba(${rnd() < 0.55 ? '196,206,216' : '62,98,60'},${0.3 + rnd() * 0.4})`; g.fillRect(x, y, 8 + rnd() * 12, 3); }
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  return t;
}

export class Marks {
  readonly mesh: THREE.InstancedMesh;
  readonly atlas: THREE.CanvasTexture;
  private info: THREE.InstancedBufferAttribute; // per mark: birth time, lifetime, atlas tile, strength
  private next = 0; private used = 0;
  private lo = Infinity; private hi = -1;
  private readonly time = { value: 0 };
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private up = new THREE.Vector3(0, 1, 0);
  private p = new THREE.Vector3(); private s = new THREE.Vector3();

  constructor(private capacity: number, y: number) {
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    this.info = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4); this.info.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aMark', this.info);
    this.atlas = marksAtlas();
    const mat = new THREE.MeshLambertMaterial({ map: this.atlas, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const time = this.time;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uMarkTime = time;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aMark; uniform float uMarkTime; varying float vMarkA;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          vMapUv = (vMapUv + vec2(aMark.z, 0.0)) * vec2(${(1 / TILE_N).toFixed(4)}, 1.0);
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

  /** A mark of `kind`, `len` × `wid` metres, centred at (x, z), lying along (dx, dz). */
  add(kind: MarkKind, x: number, z: number, dx: number, dz: number, len: number, wid: number, strength: number, life: number, now: number) {
    const i = this.next; this.next = (this.next + 1) % this.capacity; this.used = Math.min(this.capacity, this.used + 1);
    this.q.setFromAxisAngle(this.up, Math.atan2(-dz, dx));
    this.m4.compose(this.p.set(x, 0, z), this.q, this.s.set(len, 1, wid)); this.mesh.setMatrixAt(i, this.m4);
    this.info.setXYZW(i, now, life, TILES[kind], Math.min(1, strength));
    this.lo = Math.min(this.lo, i); this.hi = Math.max(this.hi, i);
    this.mesh.count = this.used;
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
