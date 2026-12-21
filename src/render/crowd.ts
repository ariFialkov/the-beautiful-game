import * as THREE from 'three';
import type { PlayerCard } from '@shared/types';
import type { Kit } from '@shared/teams';
import { Humanoid } from './humanoid';
import { B, Pose } from '../game/skeleton';

/** The crowd, as impostors of the game's own player models.
 *
 *  Hundreds of modelled, skinned figures in the stands would cost far too much, so the figures are drawn once, at load,
 *  into a texture atlas: each of the six modelled heads (on the outfield body, kit painted white) in every pose a
 *  spectator needs (sitting, leaning, clapping, standing, arms up, a fist pump, hands on head), from four angles
 *  (front, 35 degrees to either side, and behind). Alongside the colour, a second atlas records which pixels are shirt,
 *  arms and legs, and how much light fell on them. Each fan in the stands is then a single quad turned to face the
 *  camera (an instanced draw for the whole crowd) showing the cell for his look, pose and the angle he is seen from,
 *  with his own shirt colour (a team's colours, or his own clothes), long or short sleeves, trousers, size and build
 *  painted on in the shader. The pose changes with the match: seated and still, applauding, on their feet, arms up
 *  for a goal (only the scoring side's fans), hands on heads for the others. */

/** The key poses. */
const KEY_FRAMES = ['sit', 'lean', 'sitClapOpen', 'sitClapShut', 'stand', 'cheer', 'pump', 'despair', 'clapOpen', 'clapShut'] as const;
type KeyFrame = typeof KEY_FRAMES[number];
/** The in-betweens: a skeleton pose part of the way from one key pose to another (every bone's rotation eased
 *  between the two), drawn like the rest. A fan moving from one pose to another passes through them. */
const BETWEEN = {
  rise1: ['sit', 'stand', 1 / 3], rise2: ['sit', 'stand', 2 / 3], leanHalf: ['sit', 'lean', 0.5],
  sitClapUp: ['sit', 'sitClapOpen', 0.5], sitClapMid: ['sitClapOpen', 'sitClapShut', 0.5],
  armsHalf: ['stand', 'cheer', 0.5], pumpHalf: ['stand', 'pump', 0.5], despairHalf: ['stand', 'despair', 0.5],
  clapUp: ['stand', 'clapOpen', 0.5], clapMid: ['clapOpen', 'clapShut', 0.5],
} as const satisfies Record<string, readonly [KeyFrame, KeyFrame, number]>;
/** The poses (columns of the atlas): the key poses, then the in-betweens. */
export const CROWD_FRAMES = [...KEY_FRAMES, ...(Object.keys(BETWEEN) as Array<keyof typeof BETWEEN>)] as const;
export type CrowdFrame = typeof CROWD_FRAMES[number];
/** How the poses join up, and how long a fan takes over each step (seconds, before his own pace): getting up from his
 *  seat in three steps, arms going up in two, hands coming together for each clap, and so on. */
export const CROWD_EDGES: Array<[CrowdFrame, CrowdFrame, number]> = [
  ['sit', 'rise1', 0.24], ['rise1', 'rise2', 0.24], ['rise2', 'stand', 0.24],
  ['sit', 'leanHalf', 0.38], ['leanHalf', 'lean', 0.38],
  ['sit', 'sitClapUp', 0.17], ['sitClapUp', 'sitClapOpen', 0.17], ['sitClapOpen', 'sitClapMid', 0.09], ['sitClapMid', 'sitClapShut', 0.09],
  ['stand', 'armsHalf', 0.17], ['armsHalf', 'cheer', 0.17], ['stand', 'pumpHalf', 0.15], ['pumpHalf', 'pump', 0.15],
  ['stand', 'despairHalf', 0.24], ['despairHalf', 'despair', 0.24],
  ['stand', 'clapUp', 0.15], ['clapUp', 'clapOpen', 0.15], ['clapOpen', 'clapMid', 0.09], ['clapMid', 'clapShut', 0.09],
];
/** The angles the figures are drawn from: the camera this far round to the fan's left (+), front, right, and from
 *  behind (radians). */
export const CROWD_VIEWS = [-0.62, 0, 0.62, Math.PI];
/** The six modelled heads, each picked through `headFor` by a look (skin tone, hair, number). */
const HEAD_LOOKS: Array<{ skin: number; hair: number }> = [{ skin: 0, hair: 0 }, { skin: 1, hair: 0 }, { skin: 2, hair: 0 }, { skin: 3, hair: 0 }, { skin: 4, hair: 0 }, { skin: 5, hair: 0 }];
export const CROWD_VARIANTS = HEAD_LOOKS.length;
/** A cell's size in the world (metres): a standing man with his arms up fits. The figure's feet are at its bottom
 *  edge plus FOOT_PAD, his middle at the centre. */
export const CELL_W = 1.2, CELL_H = 2.4, FOOT_PAD = 0.04;

export interface CrowdAtlas {
  /** Colour (sRGB) and coverage. */
  color: THREE.Texture;
  /** r: shirt, g: arms, b: legs (trousers), a: the light on that pixel (for repainting it). */
  mask: THREE.Texture;
  cols: number; rows: number; cellPx: [number, number];
}

const e = (x: number, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ'));

/** A spectator's pose: a key pose, or an in-between (rising from a seat, he leans forward over his feet). */
function crowdPose(f: CrowdFrame, body: Humanoid['body']): Pose {
  if (f in BETWEEN) {
    const [a, b, t] = BETWEEN[f as keyof typeof BETWEEN];
    const p = new Pose().lerp(keyPose(a, body), keyPose(b, body), t);
    if (a === 'sit' && b === 'stand') {
      const k = Math.sin(Math.PI * t); p.q[B.spine1].multiply(e(0.38 * k)); p.q[B.neck].multiply(e(-0.2 * k)); p.pelvis.z += 0.1 * k * body.h;
    }
    return p;
  }
  return keyPose(f as KeyFrame, body);
}
function keyPose(f: KeyFrame, body: Humanoid['body']): Pose {
  const p = new Pose(); p.pelvis.copy(body.offsets[B.pelvis]);
  const sym = (l: number, r: number, q: (s: number) => THREE.Quaternion) => { p.q[l].copy(q(1)); p.q[r].copy(q(-1)); };
  const seated = f === 'sit' || f === 'lean' || f === 'sitClapOpen' || f === 'sitClapShut';
  if (seated) {
    // on a seat at knee height: thighs forward, shins down, feet flat on the step
    p.pelvis.set(0, body.ankleHeight + body.shin + 0.03 * body.h, -0.06 * body.h);
    sym(B.thighL, B.thighR, (s) => e(-1.5, s * 0.1, s * 0.06));
    sym(B.shinL, B.shinR, () => e(1.42));
    sym(B.footL, B.footR, () => e(0.06));
    p.q[B.spine1].copy(e(f === 'lean' ? 0.22 : 0.04)); p.q[B.spine2].copy(e(f === 'lean' ? 0.12 : 0.02));
    p.q[B.neck].copy(e(f === 'lean' ? -0.22 : -0.04)); p.q[B.head].copy(e(f === 'lean' ? -0.12 : 0.02, f === 'sit' ? 0.12 : 0));
  } else {
    sym(B.thighL, B.thighR, (s) => e(0, 0, s * 0.03));
    p.q[B.head].copy(e(f === 'despair' ? 0.25 : -0.06));
  }
  switch (f) {
    case 'sit': // hands resting on the thighs
      sym(B.armL, B.armR, (s) => e(-0.42, 0, s * 0.1)); sym(B.foreL, B.foreR, () => e(-0.95)); break;
    case 'lean': // elbows on the knees
      sym(B.armL, B.armR, (s) => e(-0.95, 0, s * 0.05)); sym(B.foreL, B.foreR, (s) => e(-1.05, 0, -s * 0.45)); break;
    case 'sitClapOpen': case 'clapOpen':
      sym(B.armL, B.armR, (s) => e(-0.75, 0, s * 0.22)); sym(B.foreL, B.foreR, (s) => e(-1.2, 0, -s * 0.5)); break;
    case 'sitClapShut': case 'clapShut':
      sym(B.armL, B.armR, (s) => e(-0.78, 0, s * 0.12)); sym(B.foreL, B.foreR, (s) => e(-1.25, 0, -s * 0.95)); break;
    case 'stand':
      sym(B.armL, B.armR, (s) => e(-0.08, 0, s * 0.08)); sym(B.foreL, B.foreR, () => e(-0.25)); break;
    case 'cheer': // both arms up in a V
      sym(B.armL, B.armR, (s) => e(-0.15, 0, s * 2.62)); sym(B.foreL, B.foreR, (s) => e(0, 0, s * 0.22));
      p.q[B.head].copy(e(-0.25)); p.q[B.spine2].copy(e(-0.08)); break;
    case 'pump': // one fist punching the air, the other clenched at his side
      p.q[B.armR].copy(e(-0.2, 0, -2.85)); p.q[B.foreR].copy(e(-0.5));
      p.q[B.armL].copy(e(-0.55, 0, 0.25)); p.q[B.foreL].copy(e(-1.6)); p.q[B.head].copy(e(-0.18, 0.15)); break;
    case 'despair': // hands on his head
      sym(B.armL, B.armR, (s) => e(-0.55, 0, s * 2.35)); sym(B.foreL, B.foreR, (s) => e(0, 0, s * 2.1));
      p.q[B.spine1].copy(e(0.08)); break;
  }
  return p;
}

const WHITE: Kit = { primary: '#ffffff', secondary: '#ffffff', shorts: '#ffffff', socks: '#ffffff', pattern: 'solid' };
function fanCard(i: number): PlayerCard {
  const l = HEAD_LOOKS[i];
  return { id: `fan-${i}`, name: 'Fan', shortName: '', number: 0, position: 'CM', rating: 60, nationality: 'World', look: { skin: l.skin, hair: l.hair, hairColor: 0, height: 1.78, build: 1 }, attrs: {} as PlayerCard['attrs'], rarity: 'bronze' } as unknown as PlayerCard;
}

/** The masks: shirt (the torso's kit), arms (sleeves and bare arms), legs (shorts, thighs, shins: trousers), from the
 *  bones each vertex follows (the model's own kit weights). */
function maskMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 kitA; varying vec4 vK;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvK = kitA;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vK;').replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor = vec4(clamp(vK.x, 0.0, 1.0), clamp(vK.y, 0.0, 1.0), clamp(vK.z + vK.w, 0.0, 1.0), 1.0);');
  };
  m.customProgramCacheKey = () => 'crowd-mask';
  return m;
}

let cached: { key: string; atlas: CrowdAtlas } | null = null;
let current: { renderer: THREE.WebGLRenderer; msaa: boolean } | null = null;
/** The renderer stadiums draw their crowd with (the Stage's, or the asset catalog's); `msaa`: it antialiases. */
export function setCrowdRenderer(renderer: THREE.WebGLRenderer, msaa: boolean) { current = { renderer, msaa }; } // (the atlas is plain data: any renderer can draw it)
export const crowdRenderer = () => current;

/** Draw the atlas (once per quality level; it's kept for the session). Needs the renderer the scene will be drawn
 *  with. `small`: half-size cells, for low quality.
 *
 *  Layout: a column per pose (CROWD_FRAMES), a row per look and angle (row = variant * views + view, counted from
 *  the bottom of the texture). Colour and masks are stored premultiplied by coverage, so the mipmaps blend a figure's
 *  edge with nothing rather than with black. Each look-and-angle strip is drawn at twice the size into a small
 *  target and averaged down, which keeps the targets well inside what any device can render to. */
export function crowdAtlas(renderer: THREE.WebGLRenderer, small = false): CrowdAtlas {
  const key = small ? 'lo' : 'hi';
  if (cached?.key === key) return cached.atlas;
  if (cached) { cached.atlas.color.dispose(); cached.atlas.mask.dispose(); }
  const cw = small ? 40 : 80, ch = cw * 2, SS = 2;
  const F = CROWD_FRAMES.length, V = CROWD_VIEWS.length;
  const cols = F, rows = CROWD_VARIANTS * V; const W = cols * cw, H = rows * ch;
  const SW = W * SS, SH = ch * SS; // (one strip)
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xeef4ff, 0x6b6250, 0.68));
  const key1 = new THREE.DirectionalLight(0xffffff, 0.8); key1.position.set(-3, 6, 7); scene.add(key1);
  const rim = new THREE.DirectionalLight(0xffffff, 0.18); rim.position.set(4, 3, -5); scene.add(rim);
  const cam = new THREE.OrthographicCamera(-CELL_W / 2, CELL_W / 2, CELL_H / 2, -CELL_H / 2, 0.1, 40);
  const fans = HEAD_LOOKS.map((_, i) => new Humanoid(fanCard(i), WHITE, 'crowd'));
  for (const f of fans) f.root.traverse((o) => { if (o.name === 'blob-shadow' || o.name === 'select-ring') o.visible = false; });
  const rt = new THREE.WebGLRenderTarget(SW, SH); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const rtM = new THREE.WebGLRenderTarget(SW, SH), rtL = new THREE.WebGLRenderTarget(SW, SH);
  const prev = { target: renderer.getRenderTarget(), auto: renderer.autoClear, clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), tone: renderer.toneMapping, shadow: renderer.shadowMap.enabled };
  renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = false;
  renderer.setClearColor(0x000000, 0); renderer.autoClear = false;
  const mask = maskMaterial(); const shade = new THREE.MeshLambertMaterial({ color: 0xffffff }); const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
  const centre = new THREE.Vector3(0, CELL_H / 2 - FOOT_PAD, 0);
  // (the passes swap each mesh's material: the body gets the pass's own, the head none of the masks, only the light)
  const meshes: Array<{ m: THREE.Mesh; own: THREE.Material | THREE.Material[] }> = [];
  for (const f of fans) f.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.visible) meshes.push({ m, own: m.material }); });
  const poses = fans.map((fan) => CROWD_FRAMES.map((f) => crowdPose(f, fan.body)));
  const col = new Uint8Array(W * H * 4), msk = new Uint8Array(W * H * 4);
  const big = new Uint8Array(SW * SH * 4);
  const strip = (target: THREE.WebGLRenderTarget, v: number, yaw: number, override: THREE.Material | null) => {
    for (const { m, own } of meshes) m.material = !override ? own : override === mask && m.name !== 'player-body' ? black : override;
    target.scissorTest = true; target.scissor.set(0, 0, SW, SH); target.viewport.set(0, 0, SW, SH); renderer.setRenderTarget(target); renderer.clear();
    const fan = fans[v]; scene.add(fan.root);
    cam.position.set(Math.sin(yaw) * 20, centre.y + 20 * Math.tan(0.14), Math.cos(yaw) * 20); cam.lookAt(centre); cam.updateMatrixWorld();
    for (let f = 0; f < F; f++) {
      fan.applyPose(poses[v][f]); fan.root.updateMatrixWorld(true);
      target.viewport.set(f * cw * SS, 0, cw * SS, SH); target.scissor.set(f * cw * SS, 0, cw * SS, SH); renderer.setRenderTarget(target);
      renderer.render(scene, cam);
    }
    scene.remove(fan.root);
    renderer.readRenderTargetPixels(target, 0, 0, SW, SH, big);
    return down(big, W, ch, SS);
  };
  for (let v = 0; v < CROWD_VARIANTS; v++) CROWD_VIEWS.forEach((yaw, a) => {
    const c = strip(rt, v, yaw, null), m = strip(rtM, v, yaw, mask), l = strip(rtL, v, yaw, shade);
    const off = (v * V + a) * ch * W * 4;
    for (let i = 0; i < W * ch; i++) {
      const k = i * 4, al = c[k + 3] / 255, o = off + k;
      col[o] = c[k] * al; col[o + 1] = c[k + 1] * al; col[o + 2] = c[k + 2] * al; col[o + 3] = c[k + 3];
      msk[o] = m[k] * al; msk[o + 1] = m[k + 1] * al; msk[o + 2] = m[k + 2] * al; msk[o + 3] = l[k] * al;
    }
  });
  for (const { m, own } of meshes) m.material = own;
  renderer.setRenderTarget(prev.target); renderer.autoClear = prev.auto; renderer.setClearColor(prev.clear, prev.alpha); renderer.toneMapping = prev.tone; renderer.shadowMap.enabled = prev.shadow;
  rt.dispose(); rtM.dispose(); rtL.dispose(); mask.dispose(); black.dispose(); shade.dispose();
  const tex = (data: Uint8Array, w: number, h: number) => {
    // (premultiplied colour is kept as stored - the shader divides it back out before decoding sRGB itself)
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat); t.colorSpace = THREE.NoColorSpace;
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.needsUpdate = true; return t;
  };
  // (the masks change slowly across a figure: half the resolution is plenty)
  const half = new Uint8Array((W / 2) * (H / 2) * 4);
  for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) for (let k = 0; k < 4; k++) {
    const j = (yy: number, xx: number) => msk[(yy * W + xx) * 4 + k];
    half[(y * (W / 2) + x) * 4 + k] = (j(2 * y, 2 * x) + j(2 * y, 2 * x + 1) + j(2 * y + 1, 2 * x) + j(2 * y + 1, 2 * x + 1)) / 4;
  }
  const atlas: CrowdAtlas = { color: tex(col, W, H), mask: tex(half, W / 2, H / 2), cols, rows, cellPx: [cw, ch] };
  cached = { key, atlas };
  return atlas;
}

/** Average SS x SS blocks down to one pixel; colour weighted by coverage (then divided back out). */
function down(big: Uint8Array, W: number, H: number, SS: number): Uint8Array {
  const out = new Uint8Array(W * H * 4); const BW = W * SS; const n = SS * SS;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) { const j = ((y * SS + dy) * BW + x * SS + dx) * 4; const w = big[j + 3]; r += big[j] * w; g += big[j + 1] * w; b += big[j + 2] * w; a += w; }
    const i = (y * W + x) * 4; if (a > 0) { out[i] = r / a; out[i + 1] = g / a; out[i + 2] = b / a; } out[i + 3] = a / n;
  }
  return out;
}
