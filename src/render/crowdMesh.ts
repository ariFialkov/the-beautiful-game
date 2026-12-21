import * as THREE from 'three';
import { CELL_H, CELL_W, CROWD_EDGES, CROWD_FRAMES, CROWD_VARIANTS, CROWD_VIEWS, FOOT_PAD, type CrowdAtlas, type CrowdFrame } from './crowd';

/** A spectator's place: his feet on the step (x, y, z), the way he faces (yaw: 0 is +z), whose fan he is (0 home,
 *  1 away, 2 neither), and how far back under the roof (0 front .. 1 back: the light falls off). */
export interface CrowdSeat { x: number; y: number; z: number; yaw: number; side: 0 | 1 | 2; depth: number }
export interface CrowdLook { shirt: THREE.Color; legs: THREE.Color; jacket: boolean; variant: number; height: number; width: number }

const FRAME = new Map<string, number>(CROWD_FRAMES.map((f, i) => [f, i]));
const fi = (n: CrowdFrame) => FRAME.get(n)!;

const VERT = /* glsl */`
attribute vec3 iPos; attribute vec4 iLook; attribute vec3 iShirt; attribute vec3 iLegs; attribute vec2 iYaw; attribute vec4 iAnim;
uniform float uRoofShade; uniform vec2 uGrid; uniform float uTime;
varying vec2 vUvA; varying vec2 vUvB; varying float vMix; varying vec3 vShirt; varying vec3 vLegs; varying float vJacket; varying float vShade;
#include <fog_pars_vertex>
void main() {
  float variant = iLook.x; float hgt = iLook.y; float wid = iLook.z;
  // the angle he's seen from, in his own frame (+: from his left), picks the view
  vec3 toCam = cameraPosition - iPos; float s = sin(iYaw.x), c = cos(iYaw.x);
  float lz = toCam.x * s + toCam.z * c, lx = toCam.x * c - toCam.z * s; float rel = atan(lx, lz);
  float view = abs(rel) > 1.95 ? 3.0 : rel > 0.31 ? 0.0 : rel < -0.31 ? 2.0 : 1.0;
  // a quad turned to face the camera about the vertical; iAnim: the two poses he's between, how far, and how much he's
  // hopping (iYaw.y: his phase)
  float hop = max(0.0, sin(uTime * 7.5 + iYaw.y)) * 0.16 * iAnim.w;
  vec2 d = normalize(vec2(-toCam.x, -toCam.z) + 1e-5); vec3 right = vec3(-d.y, 0.0, d.x);
  float w = ${CELL_W.toFixed(2)} * hgt * wid, h = ${CELL_H.toFixed(2)} * hgt;
  vec3 p = iPos + right * position.x * w + vec3(0.0, (position.y + 0.5) * h - ${FOOT_PAD.toFixed(2)} * hgt + hop, 0.0);
  float row = variant * ${CROWD_VIEWS.length.toFixed(1)} + view;
  vUvA = (vec2(iAnim.x, row) + uv) / uGrid; vUvB = (vec2(iAnim.y, row) + uv) / uGrid; vMix = iAnim.z;
  // (iLook.w: 2 for a jacket, plus how far back under the roof he is)
  vJacket = step(1.5, iLook.w); vShade = 1.0 - uRoofShade * (iLook.w - vJacket * 2.0);
  vShirt = iShirt; vLegs = iLegs;
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */`
uniform sampler2D uColor; uniform sampler2D uMask; uniform vec3 uLight; uniform float uA2C;
varying vec2 vUvA; varying vec2 vUvB; varying float vMix; varying vec3 vShirt; varying vec3 vLegs; varying float vJacket; varying float vShade;
#include <fog_pars_fragment>
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  // between two poses: the two drawings cross-faded (both premultiplied, so the blend is a true mix of the two)
  vec4 c = texture2D(uColor, vUvA); vec4 m = texture2D(uMask, vUvA);
  if (vMix > 0.004) { c = mix(c, texture2D(uColor, vUvB), vMix); m = mix(m, texture2D(uMask, vUvB), vMix); }
  // (coverage thins out down the mipmaps: lift it with the level, so a far-off crowd keeps its body)
  vec2 px = vUvA * vec2(textureSize(uColor, 0)); float lod = max(0.0, 0.5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px)))));
  float a = c.a * (1.0 + lod * 0.22);
  if (uA2C > 0.5) { if (a < 0.08) discard; a = clamp((a - 0.5) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0); }
  else if (a < 0.5) discard;
  float inv = 1.0 / max(c.a, 1e-3);
  vec3 col = toLinear(clamp(c.rgb * inv, 0.0, 1.0)); m *= inv;
  float mx = max(col.r, max(col.g, col.b)), mn = min(col.r, min(col.g, col.b));
  float white = smoothstep(0.24, 0.1, (mx - mn) / max(mx, 1e-3)) * smoothstep(0.08, 0.3, mx);
  float light = m.a;
  // his clothes: the white kit he was drawn in repainted (keeping its folds), and with a jacket on, his bare arms too
  float shirt = clamp(m.r * white + m.g * mix(white, 1.0, vJacket), 0.0, 1.0);
  float legs = clamp(m.b, 0.0, 1.0);
  float tone = mix(light * 0.8, mx, white);
  col = mix(col, vShirt * tone, shirt);
  col = mix(col, vLegs * tone, legs);
  gl_FragColor = vec4(col * uLight * vShade, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;


/** What a fan wants to be doing. */
const enum Do { Sit, Lean, SitClap, Stand, Cheer, Pump, Clap, Despair }
const N_FRAMES = CROWD_FRAMES.length;
/** The step to take from one pose toward another (the poses form a tree, with sit and stand at its heart), and each
 *  step's length in seconds. */
const NEXT = new Int8Array(N_FRAMES * N_FRAMES).fill(-1); const STEP = new Float32Array(N_FRAMES * N_FRAMES).fill(0.2);
{
  const adj: number[][] = Array.from({ length: N_FRAMES }, () => []);
  for (const [a, b, t] of CROWD_EDGES) { adj[fi(a)].push(fi(b)); adj[fi(b)].push(fi(a)); STEP[fi(a) * N_FRAMES + fi(b)] = STEP[fi(b) * N_FRAMES + fi(a)] = t; }
  for (let to = 0; to < N_FRAMES; to++) {
    // (breadth first out from the destination: each pose's first step is toward the one it was reached from)
    const via = new Int8Array(N_FRAMES).fill(-1); via[to] = to; const q = [to];
    while (q.length) { const u = q.shift()!; for (const v of adj[u]) if (via[v] < 0) { via[v] = u; q.push(v); } }
    for (let from = 0; from < N_FRAMES; from++) NEXT[from * N_FRAMES + to] = from === to ? to : via[from];
  }
}
/** A clap goes back and forth between these (hands apart, hands together). */
const CLAP_PAIRS: Record<number, number> = { [fi('clapOpen')]: fi('clapShut'), [fi('clapShut')]: fi('clapOpen'), [fi('sitClapOpen')]: fi('sitClapShut'), [fi('sitClapShut')]: fi('sitClapOpen') };

/** The crowd: one instanced draw of camera-facing quads showing the atlas (see crowd.ts). Each fan's pose is run on
 *  the CPU: he picks what he wants to do from the mood of the match (after his own reaction time) and steps there
 *  through the drawn poses at his own pace, cross-fading from each drawing to the next. Getting up, sitting down,
 *  arms going up and coming down, and every clap, are smooth. */
export class CrowdMesh {
  mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  /** Celebration and despair per side (0 home, 1 away), easing off after a goal. */
  private excite = [0, 0]; private despair = [0, 0];
  private applause = 0; private stand = 0;
  // each fan: where he is (pose `cur`, stepping to `nxt`, `prog` of the way) and where he's going (`aim`); what he
  // wants and what he's about to want (taken up after his reaction time, `lag`); his pace; his idle whim and when it
  // changes; his nature (`thr`: how readily he gets up, `kind`: how he celebrates); his side, phase, hop
  private n: number; private cur: Int8Array; private nxt: Int8Array; private prog: Float32Array; private aim: Int8Array;
  private want: Int8Array; private pend: Int8Array; private pendAt: Float32Array; private lag: Float32Array; private pace: Float32Array;
  private whim: Int8Array; private whimUntil: Float32Array; private thr: Float32Array; private kind: Float32Array; private side: Uint8Array;
  private phase: Float32Array; private hopW: Float32Array; private swapAt: Float32Array; private swap: Uint8Array;
  private anim: THREE.InstancedBufferAttribute;

  constructor(readonly atlas: CrowdAtlas, seats: CrowdSeat[], look: (s: CrowdSeat, i: number) => CrowdLook, opts: { light: THREE.Color; msaa: boolean; roofShade: number }) {
    const n = seats.length; this.n = n;
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position')); geo.setAttribute('uv', quad.getAttribute('uv'));
    const pos = new Float32Array(n * 3), lk = new Float32Array(n * 4), sh = new Float32Array(n * 3), lg = new Float32Array(n * 3), yaw = new Float32Array(n * 2);
    this.cur = new Int8Array(n); this.nxt = new Int8Array(n); this.prog = new Float32Array(n); this.aim = new Int8Array(n);
    this.want = new Int8Array(n); this.pend = new Int8Array(n); this.pendAt = new Float32Array(n); this.lag = new Float32Array(n); this.pace = new Float32Array(n);
    this.whim = new Int8Array(n); this.whimUntil = new Float32Array(n); this.thr = new Float32Array(n); this.kind = new Float32Array(n); this.side = new Uint8Array(n);
    this.phase = new Float32Array(n); this.hopW = new Float32Array(n); this.swapAt = new Float32Array(n); this.swap = new Uint8Array(n);
    seats.forEach((s, i) => {
      const l = look(s, i);
      pos.set([s.x, s.y, s.z], i * 3); yaw[i * 2] = s.yaw;
      lk.set([l.variant % CROWD_VARIANTS, l.height, l.width, (l.jacket ? 2 : 0) + Math.min(1, Math.max(0, s.depth))], i * 4);
      sh.set([l.shirt.r, l.shirt.g, l.shirt.b], i * 3); lg.set([l.legs.r, l.legs.g, l.legs.b], i * 3);
      this.thr[i] = 0.04 + Math.random() * 0.9; this.kind[i] = Math.random(); this.side[i] = s.side; this.phase[i] = yaw[i * 2 + 1] = Math.random() * 6.28;
      this.lag[i] = 0.05 + Math.random() ** 1.5 * 1.1; this.pace[i] = 0.8 + Math.random() * 0.45;
      this.whim[i] = Math.random() < 0.3 ? Do.Lean : Do.Sit; this.whimUntil[i] = Math.random() * 14;
      const start = this.whim[i] === Do.Lean ? fi('lean') : fi('sit'); this.cur[i] = this.nxt[i] = this.aim[i] = start; this.want[i] = this.pend[i] = this.whim[i];
    });
    geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 3));
    geo.setAttribute('iLook', new THREE.InstancedBufferAttribute(lk, 4));
    geo.setAttribute('iShirt', new THREE.InstancedBufferAttribute(sh, 3));
    geo.setAttribute('iLegs', new THREE.InstancedBufferAttribute(lg, 3));
    geo.setAttribute('iYaw', new THREE.InstancedBufferAttribute(yaw, 2));
    this.anim = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4); this.anim.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iAnim', this.anim);
    geo.instanceCount = n;
    // (bounds: everything in the stands, so the whole crowd is never culled by a box around one quad)
    const box = new THREE.Box3(); for (const s of seats) box.expandByPoint(new THREE.Vector3(s.x, s.y, s.z));
    box.expandByScalar(CELL_H); geo.boundingBox = box; geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, fog: true, alphaToCoverage: opts.msaa,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uColor: { value: atlas.color }, uMask: { value: atlas.mask }, uGrid: { value: new THREE.Vector2(atlas.cols, atlas.rows) },
        uLight: { value: opts.light.clone() }, uRoofShade: { value: opts.roofShade }, uTime: { value: 0 }, uA2C: { value: opts.msaa ? 1 : 0 },
      }]),
    });
    this.mat.uniforms.uColor.value = atlas.color; this.mat.uniforms.uMask.value = atlas.mask; // (merge clones values: hand the textures back)
    this.mesh = new THREE.Mesh(geo, this.mat); this.mesh.name = 'crowd'; this.mesh.frustumCulled = true;
    this.update(0, 0); this.update(0, 0); // (both halves)
  }

  /** A goal: `side`'s fans up on their feet, the other side's hands on heads. */
  goal(side: 0 | 1) { this.excite[side] = 1; this.despair[1 - side] = 1; this.applause = 0; }
  /** Something to applaud (a save, a near miss): the crowd claps for a while (level 0..1). */
  applaud(level = 0.6) { this.applause = Math.max(this.applause, level); }
  /** The tension of an attack (0..1): fans get to their feet. */
  tension(level: number) { this.stand += (level - this.stand) * 0.03; }

  /** What fan `i` wants to do, from the mood: each has his own threshold, so the crowd rises and settles in waves. */
  private wants(i: number, t: number): Do {
    const s = this.side[i], th = this.thr[i], k = this.kind[i];
    const ex = s === 2 ? Math.max(this.excite[0], this.excite[1]) * 0.5 : this.excite[s] ** 0.5;
    const de = s === 2 ? 0 : this.despair[s] ** 0.6;
    if (ex > th) {
      // (some alternate: arms up, then a fist, and back)
      if (k < 0.45) { if (t > this.swapAt[i]) { this.swapAt[i] = t + 1 + Math.random() * 1.4; this.swap[i] ^= 1; } return this.swap[i] ? Do.Pump : Do.Cheer; }
      return k < 0.7 ? Do.Pump : k < 0.9 ? Do.Clap : Do.Cheer;
    }
    if (de > th) return (k * 7.3) % 1 < 0.55 ? Do.Despair : Do.Lean;
    if (this.stand * 0.85 > th) return (k * 3.7) % 1 < 0.75 ? Do.Stand : Do.Clap;
    if (this.applause > th) return Do.SitClap;
    if (t > this.whimUntil[i]) { const u = Math.random(); this.whim[i] = u < 0.62 ? Do.Sit : u < 0.95 ? Do.Lean : Do.SitClap; this.whimUntil[i] = t + 5 + Math.random() * 10; }
    return this.whim[i];
  }

  private half = 0;
  update(dt: number, time: number) {
    this.mat.uniforms.uTime.value = time;
    for (const s of [0, 1]) { this.excite[s] = Math.max(0, this.excite[s] - dt / 9); this.despair[s] = Math.max(0, this.despair[s] - dt / 7); }
    this.applause = Math.max(0, this.applause - dt / 5);
    const A = this.anim.array as Float32Array;
    const GOAL: Record<Do, number> = [fi('sit'), fi('lean'), fi('sitClapOpen'), fi('stand'), fi('cheer'), fi('pump'), fi('clapOpen'), fi('despair')];
    const cheer = fi('cheer'), pump = fi('pump');
    // (half the fans each frame, in turn, each stepped by the time since his last turn: the cost halves, and the
    // cross-fades still move on every other frame)
    const h = this.half; this.half ^= 1;
    const dt2 = dt === 0 ? 0 : Math.min(0.1, dt * 2);
    for (let i = h; i < this.n; i += 2) {
      // what he wants, once he's had time to react to it
      const w = this.wants(i, time);
      if (w !== this.want[i]) { if (w !== this.pend[i]) { this.pend[i] = w; this.pendAt[i] = time; } else if (time - this.pendAt[i] >= this.lag[i] * (w >= Do.Cheer ? 0.45 : 1)) this.want[i] = w; } // (a goal: quicker off the mark)
      else this.pend[i] = w;
      const want = this.want[i] as Do;
      // where that takes him (a clap goes back and forth: hands apart, hands together)
      let aim = GOAL[want]; const was = this.aim[i];
      if ((want === Do.Clap || want === Do.SitClap) && (was === aim || was === CLAP_PAIRS[aim])) { aim = was; if (this.cur[i] === aim && this.nxt[i] === aim) aim = CLAP_PAIRS[aim]; }
      this.aim[i] = aim;
      // step along: finish the step he's on, then take the next one toward it
      let c = this.cur[i], nx = this.nxt[i], p = this.prog[i];
      if (c !== nx) { p += (dt2 * this.pace[i]) / STEP[c * N_FRAMES + nx]; if (p >= 1) { c = nx; p = 0; } }
      if (c === nx && c !== aim) { nx = NEXT[c * N_FRAMES + aim]; p = 0; }
      this.cur[i] = c; this.nxt[i] = nx; this.prog[i] = p;
      // a little hop for some, arms up for a goal (eased in and out)
      const hopping = (c === cheer || c === pump) && this.kind[i] < 0.6 ? 1 : 0;
      this.hopW[i] += (hopping - this.hopW[i]) * Math.min(1, dt2 * 4);
      const o = i * 4; A[o] = c; A[o + 1] = nx; A[o + 2] = p; A[o + 3] = this.hopW[i];
    }
    this.anim.needsUpdate = true;
  }
}
