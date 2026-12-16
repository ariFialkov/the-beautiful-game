import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Kit } from '@shared/teams';
import { B, BONES, Body } from '../game/skeleton';
import { shirtWrapTexture } from './kits';

/** The modelled players (public/models): two skinned bodies (outfield, goalkeeper) and six heads, each with a lighter
 *  version for low quality. The bodies are skinned to the game's own 22-bone skeleton, so the simulation animates them
 *  exactly as it did the procedural figure; the kit is painted onto them in the shader from the team's colours and the
 *  game's own shirt texture (name and number). If they can't be loaded, players keep the procedural look. */

interface Part { geo: THREE.BufferGeometry; map: THREE.Texture | null }
interface BodyModel { hi: Part; lo: Part; joints: Record<string, [number, number, number]>; skin: THREE.Color }
interface HeadModel { hi: Part; lo: Part; skin: THREE.Color }
export interface PlayerModels { bodies: { outfield: BodyModel; keeper: BodyModel }; heads: Record<string, HeadModel> }

const BONE_ORDER = Object.entries(B).sort((a, b) => a[1] - b[1]).map(([k]) => k);
export const HEADS = ['afro', 'blond-fair', 'braids', 'buzz-olive', 'fade', 'quiff-tan'] as const;
let models: PlayerModels | null = null;
let low = false;
/** The loaded models, or null (still loading, or unavailable: the procedural figure is drawn). */
export const playerModels = () => models;
/** The lighter models on low quality. */
export function setPlayerModelsLow(on: boolean) { low = on; }

async function loadPart(base: URL, file: string, loader: GLTFLoader): Promise<Part> {
  const buf = await (await fetch(new URL(file, base))).arrayBuffer();
  const gltf = await loader.parseAsync(buf, '');
  gltf.scene.updateMatrixWorld(true);
  let part: Part | null = null;
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh; if (!m.isMesh || part) return;
    // (unpacked from the quantized form the files are stored in: the shaders below read plain positions)
    const geo = m.geometry.clone();
    for (const name of Object.keys(geo.attributes)) {
      const at = geo.getAttribute(name) as THREE.BufferAttribute;
      if (name === 'skinIndex' || (!at.normalized && at.array instanceof Float32Array)) continue;
      const out = new Float32Array(at.count * at.itemSize);
      for (let i = 0; i < at.count; i++) for (let c = 0; c < at.itemSize; c++) out[i * at.itemSize + c] = at.getComponent(i, c);
      geo.setAttribute(name, new THREE.BufferAttribute(out, at.itemSize));
    }
    geo.applyMatrix4(m.matrixWorld);
    const map = (m.material as THREE.MeshStandardMaterial).map ?? null;
    if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; }
    part = { geo, map };
  });
  if (!part) throw new Error(`no mesh in ${file}`);
  return part;
}

/** Which parts of the body wear which part of the kit, from the bones each vertex follows: shirt (torso, and the
 *  hips above the waistband), sleeves (arms), shorts (hips and thighs), socks (shins), and the keeper's gloves. The
 *  shader repaints only what's white in the texture (the modelled kit), so skin and boots stay as they are. Returns
 *  the texture coordinates of the bare knees (to sample the body's skin tone). */
function kitWeights(geo: THREE.BufferGeometry, keeper: boolean): number[] {
  const idx = geo.getAttribute('skinIndex'), wt = geo.getAttribute('skinWeight'), pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
  const n = pos.count; const kit = new Float32Array(n * 4), glove = new Float32Array(n); const knees: number[] = [];
  for (let v = 0; v < n; v++) {
    const y = pos.getY(v);
    for (let k = 0; k < 4; k++) {
      const bone = idx.getComponent(v, k), w = wt.getComponent(v, k); if (w <= 0) continue;
      let slot = -1;
      if (bone === B.spine1 || bone === B.spine2 || bone === B.chest || bone === B.neck || bone === B.clavL || bone === B.clavR) slot = 0;
      else if (bone === B.armL || bone === B.armR || bone === B.foreL || bone === B.foreR) slot = 1;
      else if (bone === B.pelvis || bone === B.thighL || bone === B.thighR) slot = y > 0.94 ? 0 : 2;
      else if (bone === B.shinL || bone === B.shinR) slot = 3;
      else if ((bone === B.handL || bone === B.handR) && keeper) glove[v] += w;
      if (slot >= 0) kit[v * 4 + slot] += w;
    }
    if (y > 0.53 && y < 0.6 && Math.abs(pos.getZ(v)) < 0.2) knees.push(uv.getX(v), uv.getY(v));
  }
  geo.setAttribute('kitA', new THREE.BufferAttribute(kit, 4));
  geo.setAttribute('kitG', new THREE.BufferAttribute(glove, 1));
  return knees;
}

/** The body texture's skin tone: the median colour at the knees. */
function skinTone(map: THREE.Texture | null, uvs: number[]): THREE.Color {
  const img = map?.image as CanvasImageSource | undefined;
  if (!img || !uvs.length || typeof document === 'undefined') return new THREE.Color('#c98b5e');
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const cx = cv.getContext('2d', { willReadFrequently: true })!; cx.drawImage(img, 0, 0, 256, 256);
  const px = cx.getImageData(0, 0, 256, 256).data; const s: number[][] = [];
  for (let i = 0; i < uvs.length; i += 2) {
    const x = Math.min(255, Math.max(0, Math.floor(uvs[i] * 256))), y = Math.min(255, Math.max(0, Math.floor(uvs[i + 1] * 256)));
    const o = (y * 256 + x) * 4; s.push([px[o], px[o + 1], px[o + 2]]);
  }
  const med = (c: number) => { const v = s.map((p) => p[c]).sort((a, b) => a - b); return v[v.length >> 1]; };
  return new THREE.Color().setRGB(med(0) / 255, med(1) / 255, med(2) / 255, THREE.SRGBColorSpace);
}

/** Load the player models (once). `progress` gets 0..1 as the files come in. Resolves to null if they can't be had. */
export async function loadPlayerModels(dir = 'models/', progress?: (f: number) => void): Promise<PlayerModels | null> {
  if (models) return models;
  try {
    const base = new URL(dir, document.baseURI);
    const manifest = await (await fetch(new URL('manifest.json', base))).json();
    const files = manifest.files as Record<string, { file: string; lo?: string }>;
    const total = Object.values(files).reduce((n, f) => n + (f.lo ? 2 : 1), 0); let done = 0;
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const one = async (file: string) => { const p = await loadPart(base, file, loader); progress?.(++done / total); return p; };
    const pair = async (key: string) => { const f = files[key]; const hi = await one(f.file); return { hi, lo: f.lo ? await one(f.lo) : hi }; };
    const body = async (key: 'outfield' | 'goalkeeper'): Promise<BodyModel> => {
      const { hi, lo } = await pair(`body-${key}`);
      const knees = kitWeights(hi.geo, key === 'goalkeeper'); kitWeights(lo.geo, key === 'goalkeeper');
      return { hi, lo, joints: manifest.bodies[key].joints, skin: skinTone(hi.map, knees) };
    };
    const bodies = { outfield: await body('outfield'), keeper: await body('goalkeeper') };
    const heads: Record<string, HeadModel> = {};
    for (const h of HEADS) heads[h] = { ...(await pair(`head-${h}`)), skin: new THREE.Color().setStyle(manifest.heads[h].skin, THREE.SRGBColorSpace) };
    models = { bodies, heads };
    return models;
  } catch (e) {
    console.warn('[players] models unavailable, keeping the procedural look', e);
    return null;
  }
}

/** The head for a player: by his skin tone (the card's `look.skin`, light to dark), varied by hair and shirt number. */
export function headFor(skin: number, hair: number, number: number): string {
  const byTone = [['blond-fair', 'quiff-tan'], ['quiff-tan', 'blond-fair', 'buzz-olive'], ['buzz-olive', 'quiff-tan'], ['afro', 'fade', 'buzz-olive'], ['fade', 'afro', 'braids'], ['braids', 'fade']][Math.max(0, Math.min(5, skin))];
  return byTone[(hair + number) % byTone.length];
}

/** The inverse bind matrices: each bone's frame in the model, at that joint, with a limb's frame turned so it runs
 *  down the bone's -Y the way the game's limbs do; the model is first scaled to the player. */
function bindInverses(joints: Record<string, [number, number, number]>, scale: THREE.Vector3): THREE.Matrix4[] {
  const at = (n: string) => new THREE.Vector3(...joints[n]).multiply(scale);
  const next: Record<string, string> = { armL: 'foreL', foreL: 'handL', armR: 'foreR', foreR: 'handR', thighL: 'shinL', shinL: 'footL', thighR: 'shinR', shinR: 'footR' };
  const down = new THREE.Vector3(0, -1, 0), dir = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
  const out: THREE.Matrix4[] = [];
  for (let i = 0; i < BONES; i++) {
    const name = BONE_ORDER[i]; const p = at(name); q.identity();
    if (next[name]) { dir.copy(at(next[name])).sub(p).normalize(); q.setFromUnitVectors(down, dir); }
    else if (name === 'handL' || name === 'handR') { dir.copy(p).sub(at(name === 'handL' ? 'foreL' : 'foreR')).normalize(); q.setFromUnitVectors(down, dir); } // (the hand carries on the line of the forearm)
    out.push(new THREE.Matrix4().compose(p, q, one).invert().multiply(new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z)));
  }
  return out;
}

const KIT_VERT_DECL = `
attribute vec4 kitA; attribute float kitG;
varying vec4 vKitA; varying float vKitG; varying vec3 vBindP;`;
const KIT_VERT = `
vKitA = kitA; vKitG = kitG; vBindP = position;`;
const KIT_FRAG_DECL = `
uniform sampler2D uShirt; uniform vec3 uSleeve; uniform vec3 uShorts; uniform vec3 uSocks; uniform vec3 uGlove; uniform vec3 uSkinMul;
varying vec4 vKitA; varying float vKitG; varying vec3 vBindP;`;
const KIT_FRAG = `
{
  vec3 c = diffuseColor.rgb;
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float sat = (mx - mn) / max(mx, 1e-3);
  float white = smoothstep(0.24, 0.10, sat) * smoothstep(0.10, 0.28, mx);
  float shade = clamp(mx / 0.82, 0.0, 1.15);
  // the shirt: the game's own wrap texture (pattern, name and number) around the torso
  float u = fract(atan(vBindP.x, vBindP.z) / 6.2831853 + 1.0);
  float v = clamp((vBindP.y - 0.94) / (1.47 - 0.94), 0.0, 1.0);
  vec3 shirt = texture2D(uShirt, vec2(u, v)).rgb;
  float kitW = vKitA.x + vKitA.y + vKitA.z + vKitA.w + vKitG;
  vec3 kc = (shirt * vKitA.x + uSleeve * vKitA.y + uShorts * vKitA.z + uSocks * vKitA.w + uGlove * vKitG) / max(kitW, 1e-3);
  c = mix(c, kc * shade, white * clamp(kitW, 0.0, 1.0));
  // bare skin (arms, knees, neck): tinted to the head's tone
  float skin = (1.0 - white) * smoothstep(0.02, 0.06, mx) * step(c.b * 1.1, c.r) * smoothstep(0.18, 0.32, sat);
  c = mix(c, diffuseColor.rgb * uSkinMul, skin);
  diffuseColor.rgb = c;
}`;
// (the texture read with its footprint capped, so a far-off player's kit doesn't blur to mush)
const MAP_FRAG = `
#ifdef USE_MAP
{
  vec2 gx = dFdx(vMapUv), gy = dFdy(vMapUv); float ts = float(textureSize(map, 0).x);
  float fp = max(length(gx), length(gy)) * ts; float k = fp > 4.0 ? 4.0 / fp : 1.0;
  diffuseColor *= textureGrad(map, vMapUv, gx * k, gy * k);
}
#endif`;

export interface ModelledOpts { kit: Kit; kitKey: string; number: number; name: string; keeper: boolean; skin: number; hair: number; high: boolean }

/** A modelled player on the given bones: the skinned body (returned, for the root) and the head (added to the head
 *  bone). The model is scaled to his height, and its width to his build. */
export function buildModelledPlayer(bones: THREE.Object3D[], body: Body, o: ModelledOpts): THREE.Object3D[] {
  const M = models!; const bm = o.keeper ? M.bodies.keeper : M.bodies.outfield; const hm = M.heads[headFor(o.skin, o.hair, o.number)];
  const bp = low ? bm.lo : bm.hi, hp = low ? hm.lo : hm.hi;
  const scale = new THREE.Vector3(body.h * Math.sqrt(body.b), body.h, body.h * Math.sqrt(body.b));
  const skinMul = new THREE.Color(hm.skin.r / Math.max(0.02, bm.skin.r), hm.skin.g / Math.max(0.02, bm.skin.g), hm.skin.b / Math.max(0.02, bm.skin.b));
  const uniforms = {
    uShirt: { value: shirtWrapTexture(o.kit, o.kitKey, o.number, o.name) }, uSleeve: { value: new THREE.Color(o.kit.primary) },
    uShorts: { value: new THREE.Color(o.kit.shorts) }, uSocks: { value: new THREE.Color(o.kit.socks) },
    uGlove: { value: new THREE.Color(o.keeper ? o.kit.secondary : '#ffffff') }, uSkinMul: { value: skinMul },
  };
  const mat = o.high ? new THREE.MeshStandardMaterial({ map: bp.map, roughness: 0.72, metalness: 0 }) : new THREE.MeshLambertMaterial({ map: bp.map });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${KIT_VERT_DECL}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${KIT_VERT}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${KIT_FRAG_DECL}`).replace('#include <map_fragment>', `${MAP_FRAG}\n${KIT_FRAG}`);
  };
  mat.customProgramCacheKey = () => 'player-kit';
  const mesh = new THREE.SkinnedMesh(bp.geo, mat);
  mesh.name = 'player-body'; mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.bind(new THREE.Skeleton(bones as THREE.Bone[], bindInverses(bm.joints, scale)), new THREE.Matrix4());
  const head = new THREE.Mesh(hp.geo, o.high ? new THREE.MeshStandardMaterial({ map: hp.map, roughness: 0.7, metalness: 0 }) : new THREE.MeshLambertMaterial({ map: hp.map }));
  head.name = 'player-head'; head.castShadow = true;
  head.scale.copy(scale); head.position.copy(new THREE.Vector3(...bm.joints.head).multiply(scale)).negate();
  bones[B.head].add(head);
  return [mesh];
}
