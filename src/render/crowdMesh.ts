import * as THREE from 'three';
import { CELL_H, CELL_W, CROWD_FRAMES, CROWD_VARIANTS, CROWD_VIEWS, FOOT_PAD, type CrowdAtlas } from './crowd';

/** A spectator's place: his feet on the step (x, y, z), the way he faces (yaw: 0 is +z), whose fan he is (0 home,
 *  1 away, 2 neither), and how far back under the roof (0 front .. 1 back: the light falls off). */
export interface CrowdSeat { x: number; y: number; z: number; yaw: number; side: 0 | 1 | 2; depth: number }
export interface CrowdLook { shirt: THREE.Color; legs: THREE.Color; jacket: boolean; variant: number; height: number; width: number }

const F = (n: typeof CROWD_FRAMES[number]) => CROWD_FRAMES.indexOf(n).toFixed(1);

const VERT = /* glsl */`
attribute vec3 iPos; attribute vec4 iLook; attribute vec3 iShirt; attribute vec3 iLegs; attribute vec4 iMood;
uniform float uTime; uniform float uRoofShade; uniform vec2 uExcite; uniform vec2 uDespair; uniform float uApplause; uniform float uStand; uniform vec2 uGrid;
varying vec2 vUv; varying vec3 vShirt; varying vec3 vLegs; varying float vJacket; varying float vShade;
#include <fog_pars_vertex>
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float yaw = iMood.w; float variant = iLook.x; float hgt = iLook.y; float wid = iLook.z;
  float phase = iMood.x; float thr = iMood.y; float side = iMood.z;
  // the angle he's seen from, in his own frame (+: from his left), picks the view
  vec3 toCam = cameraPosition - iPos; float s = sin(yaw), c = cos(yaw);
  float lz = toCam.x * s + toCam.z * c, lx = toCam.x * c - toCam.z * s; float rel = atan(lx, lz);
  float view = abs(rel) > 1.95 ? 3.0 : rel > 0.31 ? 0.0 : rel < -0.31 ? 2.0 : 1.0;
  // what he's doing: on his feet for his side's goal (arms up, fist pumps, applause, a little hop), hands on head for
  // the other side's, standing when it's tense, applauding when there's something to applaud, otherwise sat (now and
  // then leaning forward, elbows on his knees)
  float ex = side < 0.5 ? uExcite.x : side < 1.5 ? uExcite.y : max(uExcite.x, uExcite.y) * 0.5;
  float de = side < 0.5 ? uDespair.x : side < 1.5 ? uDespair.y : 0.0;
  float t = uTime + phase * 7.0; float frame; float hop = 0.0;
  float beat = step(0.5, fract(t * 2.6));
  if (ex > thr) {
    float k = hash(phase * 13.1);
    frame = k < 0.45 ? mix(${F('cheer')}, ${F('pump')}, step(0.5, fract(t * 0.9))) : k < 0.7 ? ${F('pump')} : k < 0.9 ? mix(${F('clapOpen')}, ${F('clapShut')}, beat) : ${F('cheer')};
    hop = max(0.0, sin(t * 7.5)) * 0.16 * step(k, 0.6);
  } else if (de > thr) frame = hash(phase * 5.3) < 0.55 ? ${F('despair')} : ${F('lean')};
  else if (uStand > thr) frame = hash(phase * 3.7) < 0.75 ? ${F('stand')} : mix(${F('clapOpen')}, ${F('clapShut')}, beat);
  else if (uApplause > thr) frame = mix(${F('sitClapOpen')}, ${F('sitClapShut')}, beat);
  else {
    float idle = hash(floor(t / 9.0) + phase * 31.0);
    frame = idle < 0.62 ? ${F('sit')} : idle < 0.94 ? ${F('lean')} : mix(${F('sitClapOpen')}, ${F('sitClapShut')}, beat);
  }
  // a quad turned to face the camera about the vertical
  vec2 d = normalize(vec2(-toCam.x, -toCam.z) + 1e-5); vec3 right = vec3(-d.y, 0.0, d.x);
  float w = ${CELL_W.toFixed(2)} * hgt * wid, h = ${CELL_H.toFixed(2)} * hgt;
  vec3 p = iPos + right * position.x * w + vec3(0.0, (position.y + 0.5) * h - ${FOOT_PAD.toFixed(2)} * hgt + hop, 0.0);
  vec2 cell = vec2(frame, variant * ${CROWD_VIEWS.length.toFixed(1)} + view);
  vUv = (cell + uv) / uGrid;
  // (iLook.w: 2 for a jacket, plus how far back under the roof he is)
  vJacket = step(1.5, iLook.w); vShade = 1.0 - uRoofShade * (iLook.w - vJacket * 2.0);
  vShirt = iShirt; vLegs = iLegs;
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */`
uniform sampler2D uColor; uniform sampler2D uMask; uniform vec3 uLight; uniform float uA2C;
varying vec2 vUv; varying vec3 vShirt; varying vec3 vLegs; varying float vJacket; varying float vShade;
#include <fog_pars_fragment>
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec4 c = texture2D(uColor, vUv);
  // (coverage thins out down the mipmaps: lift it with the level, so a far-off crowd keeps its body)
  vec2 px = vUv * vec2(textureSize(uColor, 0)); float lod = max(0.0, 0.5 * log2(max(dot(dFdx(px), dFdx(px)), dot(dFdy(px), dFdy(px)))));
  float a = c.a * (1.0 + lod * 0.22);
  if (uA2C > 0.5) { if (a < 0.08) discard; a = clamp((a - 0.5) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0); }
  else if (a < 0.5) discard;
  vec4 m = texture2D(uMask, vUv); float inv = 1.0 / max(c.a, 1e-3);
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

/** The crowd: one instanced draw of camera-facing quads showing the atlas (see crowd.ts). */
export class CrowdMesh {
  mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  /** Celebration and despair per side (0 home, 1 away), easing off after a goal. */
  private excite = [0, 0]; private despair = [0, 0];
  private applause = 0; private stand = 0;

  constructor(readonly atlas: CrowdAtlas, seats: CrowdSeat[], look: (s: CrowdSeat, i: number) => CrowdLook, opts: { light: THREE.Color; msaa: boolean; roofShade: number }) {
    const n = seats.length;
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index; geo.setAttribute('position', quad.getAttribute('position')); geo.setAttribute('uv', quad.getAttribute('uv'));
    const pos = new Float32Array(n * 3), lk = new Float32Array(n * 4), sh = new Float32Array(n * 3), lg = new Float32Array(n * 3), md = new Float32Array(n * 4);
    seats.forEach((s, i) => {
      const l = look(s, i);
      pos.set([s.x, s.y, s.z], i * 3);
      lk.set([l.variant % CROWD_VARIANTS, l.height, l.width, (l.jacket ? 2 : 0) + Math.min(1, Math.max(0, s.depth))], i * 4);
      sh.set([l.shirt.r, l.shirt.g, l.shirt.b], i * 3); lg.set([l.legs.r, l.legs.g, l.legs.b], i * 3);
      md.set([Math.random(), 0.04 + Math.random() * 0.9, s.side, s.yaw], i * 4);
    });
    geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 3));
    geo.setAttribute('iLook', new THREE.InstancedBufferAttribute(lk, 4));
    geo.setAttribute('iShirt', new THREE.InstancedBufferAttribute(sh, 3));
    geo.setAttribute('iLegs', new THREE.InstancedBufferAttribute(lg, 3));
    geo.setAttribute('iMood', new THREE.InstancedBufferAttribute(md, 4));
    geo.instanceCount = n;
    // (bounds: everything in the stands, so the whole crowd is never culled by a box around one quad)
    const box = new THREE.Box3(); for (const s of seats) box.expandByPoint(new THREE.Vector3(s.x, s.y, s.z));
    box.expandByScalar(CELL_H); geo.boundingBox = box; geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, fog: true, alphaToCoverage: opts.msaa,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uColor: { value: atlas.color }, uMask: { value: atlas.mask }, uGrid: { value: new THREE.Vector2(atlas.cols, atlas.rows) },
        uTime: { value: 0 }, uExcite: { value: new THREE.Vector2() }, uDespair: { value: new THREE.Vector2() }, uApplause: { value: 0 }, uStand: { value: 0 },
        uLight: { value: opts.light.clone() }, uRoofShade: { value: opts.roofShade }, uA2C: { value: opts.msaa ? 1 : 0 },
      }]),
    });
    this.mat.uniforms.uColor.value = atlas.color; this.mat.uniforms.uMask.value = atlas.mask; // (merge clones values: hand the textures back)
    this.mesh = new THREE.Mesh(geo, this.mat); this.mesh.name = 'crowd'; this.mesh.frustumCulled = true;
  }

  /** A goal: `side`'s fans up on their feet, the other side's hands on heads. */
  goal(side: 0 | 1) { this.excite[side] = 1; this.despair[1 - side] = 1; this.applause = 0; }
  /** Something to applaud (a save, a near miss): the crowd claps for a while (level 0..1). */
  applaud(level = 0.6) { this.applause = Math.max(this.applause, level); }
  /** The tension of an attack (0..1): fans get to their feet. */
  tension(level: number) { this.stand += (level - this.stand) * 0.05; }

  update(dt: number, time: number) {
    const u = this.mat.uniforms;
    for (const s of [0, 1]) { this.excite[s] = Math.max(0, this.excite[s] - dt / 9); this.despair[s] = Math.max(0, this.despair[s] - dt / 7); }
    this.applause = Math.max(0, this.applause - dt / 5);
    // (the excitement eases off from the back of the crowd forward: thresholds are spread 0.04..0.94)
    u.uExcite.value.set(this.excite[0] ** 0.5, this.excite[1] ** 0.5); u.uDespair.value.set(this.despair[0] ** 0.6, this.despair[1] ** 0.6);
    u.uApplause.value = this.applause; u.uStand.value = this.stand * 0.85; u.uTime.value = time;
  }
}
