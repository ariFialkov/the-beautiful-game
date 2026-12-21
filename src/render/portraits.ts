import * as THREE from 'three';
import type { PlayerCard } from '@shared/types';
import { TEAM_BY_ID, type Kit } from '@shared/teams';
import { Humanoid } from './humanoid';
import { B } from '../game/skeleton';
import type { Stage } from './scene';

/** Player portraits for cards: each one is the player's own 3D model (his head, hair, build and club shirt), posed and
 *  rendered once off-screen, head and shoulders on a clear background, and kept as an image. They are made one per
 *  frame as they are asked for, so a screen full of cards fills in over a moment without a hitch. */

const W = 208, H = 260; // (the image; rendered at twice this and scaled down, which smooths the edges)
const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const queue: Array<() => void> = [];
let busy = false;
let stage: Stage | null = null;
let rig: { scene: THREE.Scene; cam: THREE.PerspectiveCamera; rt: THREE.WebGLRenderTarget; px: Uint8Array; big: HTMLCanvasElement; out: HTMLCanvasElement } | null = null;

export function initPortraits(s: Stage) { stage = s; }

function build() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x39425c, 1.25));
  const key = new THREE.DirectionalLight(0xffffff, 2.3); key.position.set(1.6, 2.4, 3.2); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fc4ff, 1.6); rim.position.set(-2.5, 1.5, -2.5); scene.add(rim);
  const cam = new THREE.PerspectiveCamera(20, W / H, 0.3, 20);
  const rt = new THREE.WebGLRenderTarget(W * 2, H * 2, { depthBuffer: true }); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const big = document.createElement('canvas'); big.width = W * 2; big.height = H * 2;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  return { scene, cam, rt, px: new Uint8Array(W * 2 * H * 2 * 4), big, out };
}

function render(card: PlayerCard, kit: Kit, kitKey: string): string {
  const r = rig ?? (rig = build()); const gl = stage!.renderer;
  const h = new Humanoid(card, kit, kitKey, card.position === 'GK');
  h.setShadowsReal(false);
  for (const n of ['blob-shadow', 'select-ring']) { const o = h.root.getObjectByName(n); if (o) o.visible = false; }
  h.root.rotation.y = -0.32; // (a three-quarter turn)
  r.scene.add(h.root);
  for (let i = 0; i < 4; i++) h.puppetUpdate(1 / 30, { state: 'idle', time: 3 + i / 30 });
  h.root.updateMatrixWorld(true);
  const head = new THREE.Vector3(); h.bones[B.head].getWorldPosition(head);
  const span = 0.7 * h.scale; // (above the hair to mid-chest)
  const cy = head.y + 0.005 * h.scale; const dist = span / 2 / Math.tan((r.cam.fov * Math.PI) / 360);
  r.cam.position.set(head.x + 0.12, cy + 0.06, head.z + dist); r.cam.lookAt(head.x, cy, head.z); r.cam.updateMatrixWorld();
  const prevTarget = gl.getRenderTarget(); const prevColor = new THREE.Color(); gl.getClearColor(prevColor); const prevAlpha = gl.getClearAlpha();
  gl.setRenderTarget(r.rt); gl.setClearColor(0x000000, 0); gl.clear(); gl.render(r.scene, r.cam);
  gl.readRenderTargetPixels(r.rt, 0, 0, W * 2, H * 2, r.px);
  gl.setRenderTarget(prevTarget); gl.setClearColor(prevColor, prevAlpha);
  r.scene.remove(h.root);
  h.root.traverse((o) => { const sk = (o as THREE.SkinnedMesh).skeleton; if (sk) sk.dispose(); });
  // (the frame comes back bottom row first)
  const ctx = r.big.getContext('2d')!; const img = ctx.createImageData(W * 2, H * 2); const row = W * 2 * 4;
  for (let y = 0; y < H * 2; y++) img.data.set(r.px.subarray((H * 2 - 1 - y) * row, (H * 2 - y) * row), y * row);
  ctx.putImageData(img, 0, 0);
  const o = r.out.getContext('2d')!; o.clearRect(0, 0, W, H); o.imageSmoothingQuality = 'high'; o.drawImage(r.big, 0, 0, W, H);
  return r.out.toDataURL('image/webp', 0.9);
}

function pump() {
  if (busy) return; const next = queue.shift(); if (!next) return;
  busy = true; requestAnimationFrame(() => { try { next(); } finally { busy = false; pump(); } });
}

/** The player's portrait (in his club's home shirt unless a kit is given), as an image address. Empty if it can't be made. */
export function portrait(card: PlayerCard, kit?: Kit, kitKey?: string): Promise<string> {
  const team = TEAM_BY_ID[card.teamId]; const k = kit ?? team?.home; const kk = kitKey ?? `${card.teamId}:h`;
  const id = `${card.id}|${kk}`;
  const have = cache.get(id); if (have !== undefined) return Promise.resolve(have);
  let p = pending.get(id);
  if (!p) {
    p = new Promise<string>((resolve) => {
      queue.push(() => { let url = ''; try { if (stage && k) url = render(card, k, kk); } catch (e) { console.warn('[tbg] portrait', e); } cache.set(id, url); pending.delete(id); resolve(url); });
      pump();
    });
    pending.set(id, p);
  }
  return p;
}
/** Fill an <img> with the player's portrait when it's ready (it stays hidden until then). */
export function portraitInto(img: HTMLImageElement, card: PlayerCard, kit?: Kit, kitKey?: string) {
  const have = cache.get(`${card.id}|${kitKey ?? `${card.teamId}:h`}`);
  if (have) { img.src = have; img.classList.add('ready'); return; }
  void portrait(card, kit, kitKey).then((url) => { if (url) { img.src = url; img.classList.add('ready'); } });
}
