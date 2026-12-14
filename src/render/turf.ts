import * as THREE from 'three';
import type { PitchSpec } from '../game/pitch';
import type { Match } from '../game/match';
import { Marks, type MarkKind } from './marks';

/** Natural turf, Premier League style.
 *
 *  - The surface: the painted pitch (lines and a faint stripe base) under fine blade detail and broad mottling, and the
 *    mowing stripes as real lawns show them - not paint, but light: each stripe was mown the other way along the pitch, so
 *    its blades lean the other way and it reads light or dark depending on where you look from.
 *  - Trails: a map of the pitch that the players' boots, slides, falls and the rolling ball brush as they go. Brushed
 *    grass leans the way it was pushed (so it catches the light differently, like a footprint across a stripe), is a
 *    little flattened and crushed, and stands back up: in seconds on a dry day, slower wet, slowest in snow (MARKING).
 *  - Marks: what the trail map is too coarse for (boot prints in snow, skids in the rain, scuffs) are decals (marks.ts).
 *  - Weather: rain leaves standing water that mirrors the sky; snow lies everywhere but the cleared lines and the
 *    trampled lanes.
 *  - Blades: up close, layers of grass ("shells") rise from the surface, growing in tufts, swaying in the wind (stronger
 *    in rain and snow), trodden down where the trails are and parting around the boots and the ball. They cover the
 *    ground ahead of a low camera and fade out with distance, where the surface's own detail takes over.
 */

type Weather = 'none' | 'rain' | 'snow' | string;

function noiseTexture(size: number, blades: boolean): THREE.DataTexture {
  // value noise with a little clustering (tufts), wrapped for tiling
  const data = new Uint8Array(size * size * 4);
  let seed = blades ? 7 : 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const base = new Float32Array(size * size); for (let i = 0; i < base.length; i++) base[i] = rnd();
  const at = (x: number, y: number) => base[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v: number;
    if (blades) v = at(x, y) * 0.75 + (at(x + 1, y) + at(x, y + 1) + at(x - 1, y) + at(x, y - 1)) * 0.0625; // crisp blades, loosely clustered
    else { // short blade strokes for the surface: smeared along one axis, a touch of cross-grain
      v = 0; for (let k = -2; k <= 2; k++) v += at(x, y + k) * (k === 0 ? 0.3 : 0.175); v = v * 0.85 + at(x + 1, y) * 0.15;
    }
    const b = Math.max(0, Math.min(255, Math.round(v * 255)));
    const i = (y * size + x) * 4; data[i] = data[i + 1] = data[i + 2] = b; data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = blades ? THREE.NearestFilter : THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

/** A tile of grass relief seen from above: a few thousand blades (short strokes, leaning roughly along the mow, rising
 *  from root to tip), as height (B) and the surface normal it gives (R, G = its x and z tilt). Lit per pixel, it makes the
 *  sun catch the tops and leave the gaps in shade - depth without a single extra triangle. */
function reliefTexture(size: number): THREE.DataTexture {
  const h = new Float32Array(size * size);
  let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const put = (x: number, y: number, v: number) => { const i = (((y | 0) % size + size) % size) * size + (((x | 0) % size + size) % size); if (v > h[i]) h[i] = v; };
  for (let k = 0; k < size * size / 60; k++) {
    const x0 = rnd() * size, y0 = rnd() * size; const len = 7 + rnd() * 18;
    const ang = Math.PI / 2 + (rnd() - 0.5) * 1.9; const dx = Math.cos(ang), dy = Math.sin(ang); // (leaning roughly along the pitch's width, as mown)
    const top = 0.55 + rnd() * 0.45;
    for (let s = 0; s < len; s += 0.5) {
      const v = top * (0.3 + 0.7 * (s / len)); const x = x0 + dx * s, y = y0 + dy * s;
      put(x, y, v); put(x + 1, y, v * 0.75); put(x - 1, y, v * 0.6);
    }
  }
  // soften a touch, then the normal from the slope (wrapping, so it tiles)
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  const sm = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) sm[y * size + x] = at(x, y) * 0.5 + (at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1)) * 0.125;
  const sat = (x: number, y: number) => sm[((y + size) % size) * size + ((x + size) % size)];
  const data = new Uint8Array(size * size * 4); const k = 2.6;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let nx = -(sat(x + 1, y) - sat(x - 1, y)) * k, nz = -(sat(x, y + 1) - sat(x, y - 1)) * k; const l = Math.hypot(nx, nz, 1); nx /= l; nz /= l;
    const i = (y * size + x) * 4; data[i] = Math.round(127.5 + 127.5 * nx); data[i + 1] = Math.round(127.5 + 127.5 * nz); data[i + 2] = Math.round(sat(x, y) * 255); data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

// Shared shader pieces: where we are on the pitch, the detail, the stripes' sheen, the trail.
/** The relief: blades at two scales (fine, and tufts that still read from the high cameras), seen with a short parallax
 *  step on high quality so they stand up off the ground as the view moves; the light normal, tilted with the wind waves. */
const RELIEF = /* glsl */ `
uniform sampler2D uRelief;
vec3 turfN;
float turfRelief(float brush) {
  vec3 V = normalize(cameraPosition - vTW);
  vec2 uvF = vTW.xz / 0.85, uvC = vTW.xz / 3.7 + vec2(0.31, 0.57);
  #if TURF_PARALLAX > 0
    // steep parallax: march down the blades until we hit one (taller blades hide what's behind them)
    vec2 stepUv = -V.xz / max(V.y, 0.3) * (0.03 / 0.85) / float(TURF_PARALLAX);
    float layer = 1.0; float hh = texture2D(uRelief, uvF).b;
    for (int i = 0; i < TURF_PARALLAX; i++) { if (hh >= layer) break; layer -= 1.0 / float(TURF_PARALLAX); uvF += stepUv; hh = texture2D(uRelief, uvF).b; }
  #endif
  vec4 f = texture2D(uRelief, uvF), c = texture2D(uRelief, uvC);
  float flatK = 1.0 - 0.65 * brush; // (trodden grass lies flatter)
  vec2 tilt = ((f.rg - 0.5) * 2.0 * 0.85 + (c.rg - 0.5) * 2.0 * 1.35) * flatK + uWindDir * turfWave() * 0.55;
  turfN = normalize(vec3(tilt.x, 1.0, tilt.y));
  return mix(0.5, f.b * 0.55 + c.b * 0.45, flatK);
}
`;

const COMMON = /* glsl */ `
uniform sampler2D uDetail; uniform sampler2D uTrail; uniform vec2 uHalf; uniform float uStripeW;
uniform float uSheen; uniform float uWet; uniform float uRain; uniform float uSnow; uniform vec3 uSky;
uniform vec2 uWindDir; uniform float uWindAmp; uniform float uTime;
varying vec3 vTW;
float turfCover; // (how much snow lies here: set by turfShade)
// gust fronts rolling across the pitch with the wind: where one passes, the grass bends over
float turfWave() {
  vec2 p = vTW.xz; float a = dot(p, uWindDir), b = dot(p, vec2(-uWindDir.y, uWindDir.x));
  float w = sin(a * 0.42 - uTime * 2.3 + sin(b * 0.13) * 1.7) * 0.6 + sin(a * 0.9 - uTime * 3.9 + b * 0.21) * 0.25 + sin(a * 0.17 - uTime * 1.1) * 0.15;
  return w * uWindAmp;
}
float turfBrush(out vec2 bdir) {
  vec4 tr = texture2D(uTrail, vec2(vTW.x / (uHalf.x * 2.0) + 0.5, 0.5 - vTW.z / (uHalf.y * 2.0)));
  bdir = tr.gb * 2.0 - 1.0;
  return clamp((tr.r - 0.06) / 0.94, 0.0, 1.0); // (below the canvas's rounding floor: none)
}
/** The grass's colour: natural tone, mowing stripes as light, trodden grass, then the weather on top (standing water
 *  catching the sky in the rain; snow lying everywhere but the cleared lines (band) and where the play has trampled it). */
vec3 turfShade(vec3 col, float brush, vec2 bdir, float band) {
  float d = texture2D(uDetail, vTW.xz / 1.4).r, d2 = texture2D(uDetail, vTW.xz / 11.0 + 0.37).r, d3 = texture2D(uDetail, vTW.xz / 37.0 + 0.71).r;
  vec3 V = normalize(cameraPosition - vTW);
  // natural grass: deeper and less saturated than paint, blade to blade a little yellower or bluer, in broad soft patches
  float lum = dot(col, vec3(0.299, 0.587, 0.114)); col = mix(vec3(lum), col, 0.68) * vec3(0.8, 0.84, 0.64);
  col *= mix(vec3(0.86, 0.88, 0.72), vec3(1.05, 1.06, 1.04), d);
  col *= mix(vec3(1.07, 1.04, 0.86), vec3(0.93, 0.98, 1.05), d3) * (0.9 + 0.2 * d2);
  col *= (0.88 + 0.24 * d);
  // mowing: stripes across the pitch, each mown along it the other way - the blades lean with the mower
  float band2 = floor((vTW.x + uHalf.x) / uStripeW); float mow = mod(band2, 2.0) < 0.5 ? 1.0 : -1.0;
  float bk = clamp(brush * 2.0, 0.0, 1.0);
  vec2 lean = mix(vec2(0.0, mow), bdir, bk) + uWindDir * turfWave() * 1.1; // (and with the wind)
  lean /= max(0.001, length(lean));
  vec2 vxz = V.xz / max(0.001, length(V.xz));
  float grazing = 1.0 - 0.55 * V.y; // (seen low across the pitch, the stripes stand out most)
  col *= 1.0 - uSheen * (1.0 + 0.35 * bk) * dot(vxz, lean) * grazing; // looking along the lean: the blades' light backs; against it: dark
  col *= 1.0 + brush * (0.08 - 0.22 * uWet);       // trodden: bent blades show their pale backs; wet, they lie flat and dark
  // far across the pitch the blades' sides catch the light: a soft silvery haze toward the far touchline
  float fres = pow(1.0 - clamp(V.y, 0.0, 1.0), 4.0);
  col = mix(col, col * vec3(1.22, 1.26, 1.12) + vec3(0.006, 0.01, 0.006), fres * 0.4 * (1.0 - uSnow));
  // rain: water on the blades and in the hollows mirrors the sky, most at a low angle and in the puddles
  float puddle = smoothstep(0.6, 0.78, d3 * 0.55 + d2 * 0.45) * uRain;
  col *= 1.0 - 0.12 * puddle;
  col = mix(col, uSky, uRain * clamp(fres * (0.25 + 0.6 * puddle) + puddle * 0.22, 0.0, 0.75));
  turfCover = 0.0;
  #if TURF_SNOW
  { // snow: lying everywhere, thinner in patches; the lines cleared; trodden to slush where the play goes
    float cv = 0.9 + (d3 - 0.5) * 0.55 + (d2 - 0.5) * 0.35 + (d - 0.5) * 0.12;
    cv = smoothstep(0.3, 0.75, cv) * (1.0 - band) * (1.0 - 0.45 * brush * brush); // (one pass leaves a print; only the busiest lanes go to slush)
    vec3 under = col * vec3(0.7, 0.78, 0.76); // (the grass beneath: wet and dark)
    vec3 snowC = vec3(0.86, 0.89, 0.95) * (0.95 + 0.05 * d) * (0.96 + 0.08 * d2);
    col = mix(under, snowC, cv);
    // glints: a crystal here and there catches the light, flickering as the view moves (up close only)
    vec2 cell = floor(vTW.xz * 70.0); float hsh = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
    float tw = fract(hsh * 13.7 + dot(V, vec3(6.0, 4.0, 5.0)));
    col += vec3(0.5) * step(0.994, hsh) * step(0.55, tw) * cv * smoothstep(18.0, 4.0, distance(cameraPosition, vTW));
    turfCover = cv;
  }
  #endif
  return col;
}
`;

function injectVertex(shader: THREE.WebGLProgramParametersWithUniforms, shells: boolean) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vTW;\n${shells ? 'uniform float uShellH; uniform vec2 uWind; uniform float uTime; varying float vFrac;' : ''}`)
    .replace('#include <begin_vertex>', shells ? `#include <begin_vertex>
      vFrac = instanceMatrix[3].y / uShellH;
      { // the blades sway: more at the tips, in waves across the pitch, with gusts
        vec2 wp = (modelMatrix * vec4(transformed, 1.0)).xz;
        float wave = sin(uTime * 1.9 + dot(wp, vec2(0.31, 0.23))) * 0.6 + sin(uTime * 3.7 + dot(wp, vec2(-0.47, 0.61))) * 0.4;
        float gust = 0.65 + 0.35 * sin(uTime * 0.37 + wp.x * 0.05);
        transformed.xz += uWind * (0.4 + 0.6 * wave) * gust * vFrac * vFrac;
      }` : '#include <begin_vertex>')
    .replace('#include <project_vertex>', `#include <project_vertex>
      #ifdef USE_INSTANCING
        vTW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      #else
        vTW = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #endif`);
}

/** How each kind of day marks the turf. `mul` scales how hard boots and the ball brush the trail map; `recover` is how
 *  fast brushed grass stands back up (per second, so roughly 1/recover seconds for a mark to go); the rest are the
 *  lifetimes, in seconds, of the fine marks (prints, skids, scuffs). */
const MARKING = {
  none: { mul: 0.55, recover: 0.2, scar: 10, print: 0 },   // a dry day: faint, gone in about ten seconds
  firm: { mul: 0.45, recover: 0.28, scar: 7, print: 0 },   // hard, dry ground: fainter still
  rain: { mul: 1.3, recover: 0.035, scar: 200, print: 0 },  // wet turf: lanes linger, slides gouge skid marks that stay
  snow: { mul: 1.6, recover: 0.012, scar: 110, print: 75 }, // snow: every step a print, filled in slowly by the falling snow
};
type Kind = keyof typeof MARKING;
const PUSHERS = 12;

export class Turf {
  readonly group = Object.assign(new THREE.Group(), { name: 'turf' });
  readonly base: THREE.MeshLambertMaterial;
  readonly marks: Marks;
  private shellMat: THREE.MeshLambertMaterial | null = null;
  private shells: THREE.InstancedMesh | null = null;
  private uniforms: Record<string, THREE.IUniform>;
  private trail: HTMLCanvasElement; private tctx: CanvasRenderingContext2D; private trailTex: THREE.CanvasTexture;
  private sx: number; private sy: number;
  private wind: THREE.Vector2; private windStrength: number;
  private kind: Kind; private markMul: number; private recover: number;
  private uploadEvery = 8; private stampAcc = 0; private decayAcc = 0; private dirty = false; private frame = 0;
  private lastFoot = new Map<object, { t: number; side: number }>();
  /** Each slide in progress: where it started, and its mark (one decal, stretched as it goes on). */
  private lastSlide = new Map<object, { x: number; z: number; i: number; birth: number }>();
  private marked = new WeakSet<object>();
  private lastBall: { x: number; z: number } | null = null; private lastBallVy = 0; private lastGroove: { x: number; z: number } | null = null;
  private now = 0;
  private readonly shellH: number;

  constructor(private spec: PitchSpec, map: THREE.Texture, weather: Weather, shellCount: number) {
    const { length: L, width: W } = spec;
    const parallax = shellCount > 0 ? 5 : 0; // (the parallax steps: high quality only)
    this.shellH = shellCount > 12 ? 0.04 : 0.028; // (a plush cut: taller blades, with the layers kept dense)
    // the trail map: one texel per 10 cm or so
    const TRAIL_W = shellCount > 0 ? 1024 : 512; this.uploadEvery = shellCount > 0 ? 8 : 12; // (a lighter map, sent less often, on low-end devices)
    this.trail = document.createElement('canvas'); this.trail.width = TRAIL_W; this.trail.height = Math.round(TRAIL_W * W / L);
    this.tctx = this.trail.getContext('2d')!; this.tctx.fillStyle = 'rgb(0,128,128)'; this.tctx.fillRect(0, 0, this.trail.width, this.trail.height);
    this.sx = this.trail.width / L; this.sy = this.trail.height / W;
    this.trailTex = new THREE.CanvasTexture(this.trail); this.trailTex.minFilter = THREE.LinearFilter; this.trailTex.generateMipmaps = false;
    const snow = weather === 'snow', rain = weather === 'rain';
    this.kind = snow ? 'snow' : rain ? 'rain' : weather === 'firm' ? 'firm' : 'none';
    this.markMul = MARKING[this.kind].mul; this.recover = MARKING[this.kind].recover;
    const a = Math.random() * Math.PI * 2; this.wind = new THREE.Vector2(Math.cos(a), Math.sin(a));
    this.windStrength = rain ? 1 : snow ? 0.75 : weather === 'firm' ? 0.3 : 0.45;
    const pushers = Array.from({ length: PUSHERS }, () => new THREE.Vector4(1e4, 1e4, 1, 0));
    this.uniforms = {
      uDetail: { value: noiseTexture(256, false) }, uTrail: { value: this.trailTex }, uHalf: { value: new THREE.Vector2(L / 2, W / 2) },
      uStripeW: { value: L / 14 }, uSheen: { value: rain ? 0.15 : 0.12 }, uWet: { value: rain ? 1 : snow ? 0.6 : 0 }, uRain: { value: rain ? 1 : 0 }, uSnow: { value: snow ? 1 : 0 },
      uSky: { value: new THREE.Color(0x5d6875) },
      uBlade: { value: noiseTexture(256, true) }, uShellH: { value: this.shellH }, uWind: { value: new THREE.Vector2() }, uTime: { value: 0 },
      uFade: { value: new THREE.Vector2(9, 22) }, uPatch: { value: new THREE.Vector3(0, 0, 22) }, uPush: { value: pushers },
      uRelief: { value: reliefTexture(512) }, uWindDir: { value: new THREE.Vector2(1, 0) }, uWindAmp: { value: 0 },
    };
    const u = this.uniforms;
    const defines = { TURF_PARALLAX: parallax, TURF_SNOW: snow ? 1 : 0 };
    // (snow only: the lines are cleared - found from the paint, blurred, so a band either side of each shows grass)
    const lineBand = (uv: string) => snow ? `smoothstep(0.07, 0.2, textureLod(map, ${uv}, 2.0).b * 0.6 + textureLod(map, ${uv}, 2.8).b * 0.4)` : '0.0';
    // the surface
    this.base = new THREE.MeshLambertMaterial({ map });
    this.base.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u); injectVertex(shader, false);
      shader.defines = { ...(shader.defines ?? {}), ...defines };
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${COMMON}\n${RELIEF}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          { vec2 bd; float br = turfBrush(bd); float rh = turfRelief(br);
            diffuseColor.rgb = turfShade(diffuseColor.rgb, br, bd, ${lineBand('vMapUv')}) * mix(mix(0.66, 1.16, rh), 1.0, turfCover * 0.75); }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(normalize(mix(turfN, vec3(0.0, 1.0, 0.0), turfCover * 0.7)), 0.0)).xyz);`);
    };
    this.base.customProgramCacheKey = () => `turf-base-${parallax}-${snow ? 's' : ''}`;
    const geo = new THREE.PlaneGeometry(L, W, 1, 1); geo.rotateX(-Math.PI / 2);
    const surf = new THREE.Mesh(geo, this.base); surf.name = 'turf-surface'; surf.receiveShadow = true; this.group.add(surf);
    // the blades
    if (shellCount > 0) {
      const sm = new THREE.MeshLambertMaterial({ map });
      sm.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, u); injectVertex(shader, true);
        shader.defines = { ...(shader.defines ?? {}), ...defines };
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${COMMON}\nuniform sampler2D uBlade; uniform vec2 uFade; uniform vec3 uPatch; uniform float uShellH; uniform vec4 uPush[${PUSHERS}]; varying float vFrac;`)
          .replace('#include <map_fragment>', `vec2 puv = vec2(vTW.x / (uHalf.x * 2.0) + 0.5, 0.5 - vTW.z / (uHalf.y * 2.0));
          diffuseColor *= texture2D(map, puv); // (the pitch's own paint, by position)
          {
            float camD = distance(cameraPosition, vTW);
            float near = smoothstep(uFade.y, uFade.x, camD);                 // blades up close; the surface takes over further out
            vec2 e = abs(vTW.xz - uPatch.xy) / uPatch.z; float edge = smoothstep(1.0, 0.8, max(e.x, e.y));
            float inside = step(abs(vTW.x), uHalf.x) * step(abs(vTW.z), uHalf.y);
            float vis = near * edge * inside;
            if (vis * 1.12 < vFrac * 0.92 + 0.06) discard;                   // (too far for this layer whatever the blade: skip the rest)
            vec2 bd; float br = turfBrush(bd);
            // the live push: the blades part around boots and the ball, bending away from them and springing back after
            vec2 bend = vec2(0.0);
            for (int i = 0; i < ${PUSHERS}; i++) { vec4 q = uPush[i]; vec2 dd = vTW.xz - q.xy; float l = length(dd); bend += dd / (l + 0.03) * q.w * clamp(1.0 - l / q.z, 0.0, 1.0); }
            float bl = min(1.0, length(bend));
            // each blade leans (the way it was brushed, and away from a boot): this layer shows it further along its lean
            vec2 lean = bd * br * 0.8 + bend * 1.2;
            vec2 sp = vTW.xz - lean * vFrac * uShellH * 2.2;
            float n = texture2D(uBlade, sp * 1.1).r;
            float tuft = texture2D(uDetail, sp / 0.5).r;                     // (blades grow in tufts: some patches denser and taller)
            float h = (n * 0.82 + tuft * 0.3) * (1.0 - br * 0.65) * (1.0 - bl * 0.6);
            #if TURF_SNOW
              h *= 0.6; // (most of it under the snow)
            #endif
            if (h * vis < vFrac * 0.92 + 0.06) discard;
            float hue = fract(n * 7.13);
            // dark down among the roots, lighter and yellower at the tips, every blade its own shade - easing to the
            // surface's own tone as the blades fade out with distance (no ring where the blades start)
            float root = mix(mix(0.56, 1.04, vFrac), 0.91, 1.0 - near);
            vec3 tint = mix(vec3(0.84, 0.86, 0.66), vec3(1.04, 1.07, 1.0), hue) / vec3(0.94, 0.965, 0.83) * mix(vec3(0.96, 0.98, 1.02), vec3(1.04, 1.03, 0.92), vFrac);
            diffuseColor.rgb = turfShade(diffuseColor.rgb, br, bd, ${lineBand('puv')});
            diffuseColor.rgb *= mix(root, 1.0, turfCover * 0.8) * mix(vec3(1.0), tint, near * (1.0 - turfCover));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.93, 0.97), uSnow * vFrac * vFrac * (1.0 - br) * 0.8); // snow on the tips
            diffuseColor.a = 1.0;
          }`);
      };
      sm.customProgramCacheKey = () => `turf-shell-${snow ? 's' : ''}`;
      this.shellMat = sm;
      const sg = new THREE.PlaneGeometry(44, 44, 22, 22); sg.rotateX(-Math.PI / 2);
      const inst = new THREE.InstancedMesh(sg, sm, shellCount);
      const m4 = new THREE.Matrix4();
      for (let i = 0; i < shellCount; i++) inst.setMatrixAt(i, m4.makeTranslation(0, (this.shellH * (i + 1)) / shellCount, 0));
      inst.name = 'turf-blades'; inst.instanceMatrix.needsUpdate = true; inst.receiveShadow = true; inst.frustumCulled = false;
      this.shells = inst; this.group.add(inst);
    }
    // the fine marks lie on the blade tips (in snow, on the snow; a skid has torn the blades away)
    const cap = (snow ? 6000 : rain ? 1500 : 500) * (shellCount > 0 ? 1 : 0.5);
    this.marks = new Marks(Math.round(cap), shellCount > 0 ? this.shellH + 0.003 : 0.004);
    this.group.add(this.marks.mesh);
  }

  /** Weather tint (applied to the surface and the blades alike). */
  tint(color: THREE.Color, emissive?: THREE.Color) {
    for (const m of [this.base, this.shellMat]) { if (!m) continue; m.color.copy(color); if (emissive) m.emissive.copy(emissive); }
  }
  /** The sky the wet turf mirrors (rain). */
  setSky(color: THREE.Color) { (this.uniforms.uSky.value as THREE.Color).copy(color); }

  /** Per frame: wind, blades following the camera, and the trail map brushed by the players and the ball. */
  update(dt: number, time: number, camera: THREE.Camera, match?: Match) {
    const u = this.uniforms; u.uTime.value = time; this.now = time;
    const gust = this.windStrength * (0.75 + 0.25 * Math.sin(time * 0.23));
    (u.uWind.value as THREE.Vector2).copy(this.wind).multiplyScalar(this.shellH * 0.9 * gust);
    (u.uWindDir.value as THREE.Vector2).copy(this.wind); u.uWindAmp.value = gust;
    if (this.shells) {
      // The blades are for low cameras (the ball cam, close-ups, set pieces): from the broadcast height they would be
      // mostly too far to see, for most of the cost. They fade out as the camera rises from 7 to 9.5 m. The patch covers
      // the ground ahead of the camera within blade range (snapped, so nothing swims), no bigger.
      const p = camera.position; const fadeK = THREE.MathUtils.clamp((9.5 - p.y) / 2.5, 0, 1);
      const fade = u.uFade.value as THREE.Vector2; fade.set(9 * fadeK, 22 * fadeK);
      const R = Math.sqrt(Math.max(0, fade.y * fade.y - p.y * p.y)); // (how far along the ground the blades reach)
      this.shells.visible = R > 0.5;
      if (this.shells.visible) {
        const dir = new THREE.Vector3(); camera.getWorldDirection(dir); const fl = Math.hypot(dir.x, dir.z) || 1;
        const t = dir.y < -0.05 ? -p.y / dir.y * fl : 40; const ahead = Math.min(t, R) * 0.55;
        const half = THREE.MathUtils.clamp(R * 0.85, 4, 22);
        const cx = Math.round((p.x + dir.x / fl * ahead) * 2) / 2, cz = Math.round((p.z + dir.z / fl * ahead) * 2) / 2;
        this.shells.position.set(cx, 0, cz); this.shells.scale.set(half / 22, 1, half / 22); (u.uPatch.value as THREE.Vector3).set(cx, cz, half);
        if (match) this.pushers(match, p);
      }
    }
    if (match) this.mark(dt, match);
    this.marks.update(time);
    // recovery: the trodden grass slowly stands up again (in steps the canvas's 8 bits can resolve)
    // (applied in steps of at least 4%: smaller ones vanish in the canvas's 8-bit rounding and leave marks stuck)
    this.decayAcc += dt;
    if (this.decayAcc * this.recover >= 0.04) {
      const a = Math.min(0.5, this.recover * this.decayAcc); this.decayAcc = 0;
      const g = this.tctx; g.globalCompositeOperation = 'source-over'; g.fillStyle = `rgba(0,128,128,${a})`; g.fillRect(0, 0, this.trail.width, this.trail.height); this.dirty = true;
    }
    if (this.dirty && (++this.frame % this.uploadEvery === 0)) { this.trailTex.needsUpdate = true; this.dirty = false; }
  }

  /** The boots and the ball nearest the camera, for the blades to part around (a standing player's feet press a little;
   *  running, a lot; the ball rolling through makes a lane). */
  private pushers(m: Match, cam: THREE.Vector3) {
    const list = this.uniforms.uPush.value as THREE.Vector4[];
    const near = m.agents.map((a) => ({ a, d: Math.hypot(a.pos.x - cam.x, a.pos.z - cam.z) })).filter((x) => x.d < 30).sort((p, q) => p.d - q.d);
    let i = 0;
    const b = m.ball;
    if (!b.held && b.y < b.radius + 0.12) list[i++].set(b.x, b.z, 0.34, 0.9);
    for (const { a } of near) { if (i >= PUSHERS) break; const sp = a.speed(); list[i++].set(a.pos.x, a.pos.z, 0.5 + Math.min(0.25, sp * 0.03), 0.55 + Math.min(0.45, sp * 0.08)); }
    for (; i < PUSHERS; i++) list[i].set(1e4, 1e4, 1, 0);
  }

  /** A brush mark: an ellipse `len` x `wid` metres, along `dir`, of strength `amt` (0..1). */
  private stamp(x: number, z: number, dx: number, dz: number, len: number, wid: number, amt: number) {
    const { length: L, width: W } = this.spec;
    if (Math.abs(x) > L / 2 || Math.abs(z) > W / 2) return;
    const a = Math.min(1, amt * this.markMul); if (a < 0.02) return;
    const l = Math.hypot(dx, dz) || 1; const ux = dx / l, uz = dz / l;
    const g = this.tctx; const px = (x + L / 2) * this.sx, py = (z + W / 2) * this.sy;
    g.save(); g.translate(px, py); g.rotate(Math.atan2(uz * this.sy, ux * this.sx));
    g.fillStyle = `rgba(255,${Math.round(127.5 + 127.5 * ux)},${Math.round(127.5 + 127.5 * uz)},${a})`;
    g.beginPath(); g.ellipse(0, 0, Math.max(0.6, (len / 2) * this.sx), Math.max(0.6, (wid / 2) * this.sy), 0, 0, Math.PI * 2); g.fill(); g.restore();
    this.dirty = true;
  }
  /** A fine mark (print, skid, scuff, cleared snow), if it lies on the pitch. */
  private fine(kind: MarkKind, x: number, z: number, dx: number, dz: number, len: number, wid: number, amt: number, life: number) {
    if (life <= 0 || Math.abs(x) > this.spec.length / 2 + 0.5 || Math.abs(z) > this.spec.width / 2 + 0.5) return;
    this.marks.add(kind, x, z, dx || 1, dz, len, wid, amt, life, this.now);
  }

  private mark(dt: number, m: Match) {
    this.stampAcc += dt; if (this.stampAcc < 1 / 30) return; const step = this.stampAcc; this.stampAcc = 0;
    const now = m.time; const k = this.kind; const M = MARKING[k];
    const snow = k === 'snow', rain = k === 'rain';
    // what a slide or a fall leaves: a groove ploughed through the snow, a muddy gouge in the wet, a pale flattened
    // streak on a dry day - one tapered mark from where the boot went in to where he stopped
    const scar: MarkKind = snow ? 'slide' : rain ? 'gouge' : 'flat'; const scarA = snow ? 0.95 : rain ? 0.9 : k === 'firm' ? 0.4 : 0.5;
    const scarW = snow ? 0.78 : rain ? 0.7 : 0.55;
    for (const a of m.agents) {
      const sp = a.speed(); const act = a.action?.type;
      if (act === 'slide' && sp > 1) { // a slide tears a streak
        this.stamp(a.pos.x, a.pos.z, a.vel.x, a.vel.z, Math.max(0.6, sp * step * 1.2), 0.45, 0.75);
        const ux = a.vel.x / sp, uz = a.vel.z / sp;
        let s = this.lastSlide.get(a);
        if (!s) { s = { x: a.pos.x - ux * 0.25, z: a.pos.z - uz * 0.25, i: -1, birth: this.now }; this.lastSlide.set(a, s); }
        // (from where it started to just past his leading boot, which pushes the snow up in front of it)
        const ex = a.pos.x + ux * 0.75, ez = a.pos.z + uz * 0.75; const dx = ex - s.x, dz = ez - s.z; const len = Math.hypot(dx, dz);
        if (len > 0.5 && M.scar > 0 && Math.abs(s.x) < this.spec.length / 2 + 0.5 && Math.abs(s.z) < this.spec.width / 2 + 0.5) {
          if (s.i < 0) s.i = this.marks.add(scar, (s.x + ex) / 2, (s.z + ez) / 2, dx, dz, len, scarW, scarA, M.scar, s.birth);
          else this.marks.reshape(s.i, s.birth, (s.x + ex) / 2, (s.z + ez) / 2, dx, dz, len, scarW);
        }
        continue;
      }
      this.lastSlide.delete(a);
      if ((act === 'dive' || act === 'fallen') && a.action!.t > 0.25 && a.action!.t < 0.45) {
        this.stamp(a.pos.x, a.pos.z, a.vel.x || a.heading.x, a.vel.z || a.heading.z, 1.4, 0.55, 0.5);
        if (!this.marked.has(a.action!)) { this.marked.add(a.action!); this.fine(scar, a.pos.x, a.pos.z, a.vel.x || a.heading.x, a.vel.z || a.heading.z, 1.5, scarW * 0.95, scarA * 0.8, M.scar); }
        continue;
      }
      if (sp < 1.2) continue;
      // footsteps, alternating feet, more often the faster he goes; a hard cut plants and drags
      const f = this.lastFoot.get(a) ?? { t: 0, side: 1 }; const every = Math.max(0.11, 0.42 - sp * 0.035);
      if (now - f.t < every) continue;
      f.t = now; f.side = -f.side; this.lastFoot.set(a, f);
      const ux = a.vel.x / sp, uz = a.vel.z / sp; const off = 0.11 * f.side;
      const cut = a.agileT > 0 ? 0.35 : 0;
      const fx = a.pos.x - uz * off, fz = a.pos.z + ux * off;
      // (a stride's brush: the boot pushes the blades along the way he runs - his route leaves a faint lane)
      this.stamp(fx, fz, a.vel.x, a.vel.z, 0.45 + sp * 0.06, 0.2, 0.28 + 0.4 * Math.min(1, sp / 8.5) + cut);
      if (snow) this.fine('print', fx, fz, ux, uz, 0.31, 0.13, 0.8 + 0.2 * Math.min(1, sp / 6), M.print * (0.75 + 0.5 * Math.random())); // (each print its own depth: some fill in sooner)
      if (cut > 0) {
        this.stamp(a.pos.x, a.pos.z, a.vel.x, a.vel.z, 0.5, 0.32, 0.45); // (a hard plant scuffs)
        if (rain) this.fine('skid', fx + ux * 0.2, fz + uz * 0.2, ux, uz, 0.7, 0.22, 0.75, M.scar * 0.6);
        else if (snow) this.fine('clear', fx + ux * 0.15, fz + uz * 0.15, ux, uz, 0.55, 0.24, 0.8, M.scar * 0.7);
        else this.fine('scuff', fx, fz, ux, uz, 0.5, 0.2, k === 'firm' ? 0.25 : 0.32, M.scar);
      }
    }
    // the ball rolling (and its landings)
    const b = m.ball; const onGround = b.y < b.radius + 0.04 && !b.held; const bs = Math.hypot(b.vx, b.vz);
    if (onGround && bs > 1) {
      const last = this.lastBall ?? { x: b.x, z: b.z }; const d = Math.hypot(b.x - last.x, b.z - last.z);
      if (d > 0.12) { const n = Math.min(8, Math.ceil(d / 0.25)); for (let i = 1; i <= n; i++) { const kk = i / n; this.stamp(last.x + (b.x - last.x) * kk, last.z + (b.z - last.z) * kk, b.vx, b.vz, Math.max(0.25, d / n + 0.1), 0.16, 0.12 + 0.3 * Math.min(1, bs / 20)); } this.lastBall = { x: b.x, z: b.z }; }
      if (snow) { // in snow the ball rolls a groove
        const g0 = this.lastGroove ?? { x: b.x, z: b.z }; const gd = Math.hypot(b.x - g0.x, b.z - g0.z);
        if (gd > 0.5) { this.fine('clear', (g0.x + b.x) / 2, (g0.z + b.z) / 2, b.x - g0.x, b.z - g0.z, gd + 0.06, 0.13, 0.4, M.print * 0.8); this.lastGroove = { x: b.x, z: b.z }; }
        else if (!this.lastGroove) this.lastGroove = { x: b.x, z: b.z };
      }
    } else { this.lastBall = onGround ? { x: b.x, z: b.z } : null; this.lastGroove = null; }
    if (b.y < b.radius + 0.08 && this.lastBallVy < -3 && b.vy >= 0) { // a landing
      this.stamp(b.x, b.z, b.vx || 1, b.vz, 0.4, 0.3, 0.35);
      if (snow) this.fine('clear', b.x, b.z, b.vx, b.vz, 0.4, 0.3, 0.7, M.print);
      else if (rain && bs > 4) this.fine('skid', b.x + b.vx * 0.03, b.z + b.vz * 0.03, b.vx, b.vz, 0.6, 0.16, 0.5, M.scar * 0.5); // (it skids on the wet)
    }
    this.lastBallVy = b.vy;
  }
}
