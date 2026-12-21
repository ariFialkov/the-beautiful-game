import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import './catalog.css';
import { buildCatalog, CATEGORIES, KINDS, MODES, type AssetDef, type Built } from './assets';
import { inspect, type Stats } from './inspect';
import { makeLighting } from '../render/scene';
import { clearHumanoidMaterials } from '../render/humanoid';
import { loadPlayerModels } from '../render/models';
import { setCrowdRenderer } from '../render/crowd';
import { clearKitTextures } from '../render/kits';

// ---------------------------------------------------------------- source text (for line numbers and excerpts)
const RAW = import.meta.glob(['../render/*.ts', '../game/skeleton.ts', '../freekick/freekick.ts', '../../shared/teams.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const SOURCES: Record<string, string[]> = {};
for (const [k, v] of Object.entries(RAW)) SOURCES[k.startsWith('../../') ? k.slice(6) : `src/${k.slice(3)}`] = v.split('\n');
function locate(file: string, find: string, count = 12): { line: number; text: string } | null {
  const lines = SOURCES[file]; if (!lines) return null; const i = lines.findIndex((l) => l.includes(find)); if (i < 0) return null;
  return { line: i + 1, text: lines.slice(i, i + count).join('\n') };
}
const sourceUrl = (file: string, line?: number) => `https://github.com/${__SOURCE_REPO__}/blob/${__SOURCE_REF__}/${file}${line ? `#L${line}` : ''}`;

// ---------------------------------------------------------------- tiny DOM helper
type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') e.className = String(v); else if (k === 'html') e.innerHTML = String(v); else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'style') e.setAttribute('style', String(v)); else if (v === true) e.setAttribute(k, ''); else e.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) e.append(c);
  return e;
}
const fmt = (n: number) => n.toLocaleString('en-US');
const dims = (s: [number, number, number]) => (s[0] + s[1] + s[2] === 0 ? '—' : s.map((v) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2))).join(' × ') + ' m');

// ---------------------------------------------------------------- staging: lights, floor, camera
const STUDIO_BG = 0x101a2c;
function stage(b: Built, shadowMap: number): { scene: THREE.Scene; bounds: THREE.Box3 } {
  const scene = new THREE.Scene(); scene.add(b.object); b.object.updateMatrixWorld(true);
  const bounds = b.bounds ?? new THREE.Box3().setFromObject(b.object); const c = bounds.getCenter(new THREE.Vector3()); const r = Math.max(0.2, bounds.getSize(new THREE.Vector3()).length() / 2);
  if (b.env === 'day' || b.env === 'night') {
    const { sun } = makeLighting(scene, b.env === 'night', true, Math.min(90, r * 1.1)); scene.fog = null;
    sun.shadow.mapSize.set(shadowMap, shadowMap);
  } else {
    scene.background = new THREE.Color(b.background ?? STUDIO_BG);
    if (b.env === 'studio') {
      scene.add(new THREE.HemisphereLight(0xe6eeff, 0x2a3650, 1.15));
      const key = new THREE.DirectionalLight(0xffffff, 2.5); key.position.set(c.x + r * 0.9, c.y + r * 2.2, c.z + r * 1.5); key.target.position.copy(c); key.castShadow = true;
      key.shadow.mapSize.set(shadowMap, shadowMap); const sc = key.shadow.camera; sc.left = sc.bottom = -r * 1.3; sc.right = sc.top = r * 1.3; sc.near = 0.1; sc.far = r * 6; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02;
      scene.add(key, key.target);
      const rim = new THREE.DirectionalLight(0x9fc4ff, 1.1); rim.position.set(c.x - r, c.y + r, c.z - r * 1.4); rim.target.position.copy(c); scene.add(rim, rim.target);
      if (b.floor !== false) {
        const floor = new THREE.Mesh(new THREE.CircleGeometry(r * 16, 64), new THREE.MeshLambertMaterial({ color: typeof b.floor === 'number' ? b.floor : 0x2c3a55 })); floor.name = '(studio floor)';
        floor.rotation.x = -Math.PI / 2; floor.position.set(c.x, bounds.min.y - 0.002, c.z); floor.receiveShadow = true; scene.add(floor);
        scene.fog = new THREE.Fog(b.background ?? STUDIO_BG, r * 3.5, r * 11);
      }
    }
  }
  return { scene, bounds };
}
/** Put the camera on `dir` from the bounds' centre, just far enough to fit them. */
function frame(camera: THREE.PerspectiveCamera, bounds: THREE.Box3, dir: THREE.Vector3, zoom = 1): THREE.Vector3 {
  const c = bounds.getCenter(new THREE.Vector3()); const d = dir.clone().normalize();
  const up = Math.abs(d.y) > 0.98 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0); const right = new THREE.Vector3().crossVectors(up, d).normalize(); const top = new THREE.Vector3().crossVectors(d, right);
  const tv = Math.tan((camera.fov * Math.PI) / 360), th = tv * camera.aspect; let dist = 0.2;
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z).sub(c);
    dist = Math.max(dist, p.dot(d) + Math.max(Math.abs(p.dot(right)) / th, Math.abs(p.dot(top)) / tv));
  }
  dist *= 1.06 * zoom; camera.position.copy(c).addScaledVector(d, dist); camera.near = Math.max(0.02, dist / 200); camera.far = dist * 20 + 800; camera.up.copy(up); camera.lookAt(c); camera.updateProjectionMatrix();
  return c;
}
function configure(r: THREE.WebGLRenderer) {
  // (the game's own renderer settings: see Stage in src/render/scene.ts)
  r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
}
function release(root: THREE.Object3D) {
  root.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []; for (const x of mats) { (x as THREE.MeshBasicMaterial).map?.dispose(); x.dispose(); } });
  clearHumanoidMaterials(); clearKitTextures();
}
const defaults = (d: AssetDef) => Object.fromEntries((d.options ?? []).map((o) => [o.key, o.default ?? o.values[0].value]));

// ---------------------------------------------------------------- thumbnails (one hidden renderer, shared)
class Thumbs {
  private renderer: THREE.WebGLRenderer | null = null; private camera = new THREE.PerspectiveCamera(32, 4 / 3, 0.1, 2000);
  readonly ok: boolean;
  constructor() {
    try { const c = document.createElement('canvas'); c.width = 800; c.height = 600; this.renderer = new THREE.WebGLRenderer({ canvas: c, antialias: true, preserveDrawingBuffer: true }); this.renderer.setPixelRatio(1); this.renderer.setSize(800, 600, false); configure(this.renderer); setCrowdRenderer(this.renderer, true); }
    catch { this.renderer = null; }
    this.ok = !!this.renderer;
  }
  shoot(d: AssetDef): { url: string; stats: Stats } | null {
    if (!this.renderer) return null;
    const b = d.build(defaults(d)); const { scene, bounds } = stage(b, 1024);
    frame(this.camera, bounds, new THREE.Vector3(...(b.view ?? [0.6, 0.35, 1])), b.zoom);
    for (let i = 0; i < 3; i++) b.update?.(1 / 60, 0.9 + i / 60, this.camera);
    const stats = inspect(b.object, b.extraTextures, b.bounds);
    this.renderer.render(scene, this.camera); const url = this.renderer.domElement.toDataURL('image/webp', 0.86);
    release(scene); this.renderer.renderLists.dispose();
    return { url, stats };
  }
}

// ---------------------------------------------------------------- the interactive viewer
class Viewer {
  private renderer: THREE.WebGLRenderer; private camera = new THREE.PerspectiveCamera(32, 1, 0.1, 2000); private controls: OrbitControls;
  private scene: THREE.Scene | null = null; private built: Built | null = null; private raf = 0; private last = 0; private t = 0;
  private wire = new THREE.MeshBasicMaterial({ color: 0x19f5a4, wireframe: true }); private home = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  paused = false; spin = false; private acc = 0; private bgIndex = 0; private baseBg: THREE.Color | THREE.Texture | null = null;
  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); configure(this.renderer); setCrowdRenderer(this.renderer, true);
    this.controls = new OrbitControls(this.camera, canvas); this.controls.enableDamping = true; this.controls.dampingFactor = 0.08; this.controls.autoRotateSpeed = 1.6;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
  }
  private resize() { const p = this.canvas.parentElement!; const w = Math.max(50, p.clientWidth), h = Math.max(50, p.clientHeight); this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  show(d: AssetDef, opts: Record<string, string>, keepView: boolean): Stats {
    const dirNow = this.camera.position.clone().sub(this.controls.target);
    this.clear(); this.resize();
    const b = d.build(opts); const { scene, bounds } = stage(b, 2048); this.built = b; this.scene = scene; this.baseBg = scene.background as THREE.Color; this.applyBackground(); this.setWireframe(this.wired);
    const dir = keepView && dirNow.lengthSq() > 0 ? dirNow : new THREE.Vector3(...(b.view ?? [0.6, 0.35, 1]));
    const c = frame(this.camera, bounds, dir, b.zoom); this.controls.target.copy(c); this.controls.minDistance = this.camera.position.distanceTo(c) / 30; this.controls.maxDistance = this.camera.position.distanceTo(c) * 6;
    if (!keepView) { this.home.pos.copy(this.camera.position); this.home.target.copy(c); }
    this.t = 0.9; b.update?.(1 / 60, this.t, this.camera); this.controls.update();
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.loop); }
    return inspect(b.object, b.extraTextures, b.bounds);
  }
  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop); const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (!this.scene || !this.built) return;
    // (fixed 1/60 steps, as the motion system expects, however slowly this machine draws)
    if (!this.paused) { this.acc = Math.min(this.acc + dt, 0.1); try { while (this.acc >= 1 / 60) { this.acc -= 1 / 60; this.t += 1 / 60; this.built.update?.(1 / 60, this.t, this.camera); } } catch (e) { console.error(e); } }
    this.controls.autoRotate = this.spin; this.controls.update(); this.renderer.render(this.scene, this.camera);
  };
  reset() { this.camera.position.copy(this.home.pos); this.controls.target.copy(this.home.target); this.controls.update(); }
  private wired = false;
  setWireframe(on: boolean) { this.wired = on; if (!this.scene) return; this.scene.overrideMaterial = on ? this.wire : null; const f = this.scene.getObjectByName('(studio floor)'); if (f) f.visible = !on; }
  /** Step the backdrop (studio views only: match scenes keep their own sky). */
  cycleBackground(): string { this.bgIndex = (this.bgIndex + 1) % 4; this.applyBackground(); return ['Default', 'Light', 'Grey', 'Pitch green'][this.bgIndex]; }
  private applyBackground() {
    if (!this.scene) return; const c = [null, 0xdfe4ec, 0x6b7380, 0x2a7a37][this.bgIndex];
    this.scene.background = c === null ? this.baseBg : new THREE.Color(c); if (this.scene.fog) (this.scene.fog as THREE.Fog).color.copy(c === null ? (this.baseBg as THREE.Color) : new THREE.Color(c));
  }
  snapshot(): string { if (this.scene) this.renderer.render(this.scene, this.camera); return this.canvas.toDataURL('image/png'); }
  clear() { if (this.scene) { release(this.scene); this.scene = null; this.built = null; } }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; this.clear(); }
}

// ---------------------------------------------------------------- state
// the modelled players (the game's public/models, one folder up from the catalog), before any figure is drawn
await loadPlayerModels('../models/');
const catalog = buildCatalog();
const byId = new Map(catalog.map((d) => [d.id, d]));
const shots = new Map<string, { url: string; stats: Stats }>();
const haystack = new Map(catalog.map((d) => [d.id, [d.name, d.id, d.category, d.summary, ...d.description, ...d.kinds, ...d.modes, ...d.tags, ...d.facts.flat(), ...(d.swatches ?? []).flatMap((s) => [s.label, s.color]), ...d.source.map((s) => s.file), ...d.reskin].join(' \n ').toLowerCase()]));
const params = new URLSearchParams(location.search);
const filters = { q: params.get('q') ?? '', cat: new Set(params.getAll('cat')), kind: new Set(params.getAll('type')), mode: new Set(params.getAll('mode')), sort: params.get('sort') ?? 'catalog', view: params.get('view') === 'table' ? 'table' : 'grid' };
const GROUPS = [{ key: 'cat', label: 'Category', values: CATEGORIES as readonly string[], of: (d: AssetDef) => [d.category as string] }, { key: 'kind', label: 'Type', values: KINDS as readonly string[], of: (d: AssetDef) => d.kinds as string[] }, { key: 'mode', label: 'Used in', values: MODES as readonly string[], of: (d: AssetDef) => d.modes as string[] }] as const;

function matches(d: AssetDef, skip?: string): boolean {
  const hay = haystack.get(d.id)!; for (const tok of filters.q.toLowerCase().split(/\s+/).filter(Boolean)) if (!hay.includes(tok)) return false;
  for (const g of GROUPS) { if (g.key === skip) continue; const sel = filters[g.key]; if (sel.size && !g.of(d).some((v) => sel.has(v))) return false; }
  return true;
}
function visible(): AssetDef[] {
  const out = catalog.filter((d) => matches(d)); const tri = (d: AssetDef) => shots.get(d.id)?.stats.triangles ?? -1;
  if (filters.sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
  else if (filters.sort === 'triangles') out.sort((a, b) => tri(b) - tri(a));
  else if (filters.sort === 'textures') out.sort((a, b) => (shots.get(b.id)?.stats.textures.length ?? -1) - (shots.get(a.id)?.stats.textures.length ?? -1));
  return out;
}
function syncUrl() {
  const p = new URLSearchParams(); if (filters.q) p.set('q', filters.q); for (const v of filters.cat) p.append('cat', v); for (const v of filters.kind) p.append('type', v); for (const v of filters.mode) p.append('mode', v);
  if (filters.sort !== 'catalog') p.set('sort', filters.sort); if (filters.view !== 'grid') p.set('view', filters.view);
  const s = p.toString(); history.replaceState(null, '', `${location.pathname}${s ? `?${s}` : ''}${location.hash}`);
}

// ---------------------------------------------------------------- page
const root = document.getElementById('catalog')!;
const search = el('input', { type: 'search', id: 'search', placeholder: 'Search assets, colours, files…  ( / )', 'aria-label': 'Search assets', autocomplete: 'off', spellcheck: 'false', value: filters.q, oninput: () => { filters.q = search.value; syncUrl(); render(); } });
const sortSel = el('select', { 'aria-label': 'Sort', onchange: () => { filters.sort = sortSel.value; syncUrl(); render(); } }, ...[['catalog', 'Catalog order'], ['name', 'Name A–Z'], ['triangles', 'Most triangles'], ['textures', 'Most textures']].map(([v, l]) => el('option', { value: v, selected: filters.sort === v }, l)));
const viewBtn = el('button', { class: 'ghost', type: 'button', onclick: () => { filters.view = filters.view === 'grid' ? 'table' : 'grid'; syncUrl(); render(); } });
const count = el('div', { class: 'count', 'aria-live': 'polite' });
const progress = el('div', { class: 'progress' });
const sidebar = el('aside', { class: 'filters', 'aria-label': 'Filters' });
const results = el('main', { class: 'results' });
const here = location.pathname.replace(/asset-catalog\/?(index\.html)?$/, '');
root.append(
  el('header', { class: 'top' },
    el('div', { class: 'brand' }, el('img', { class: 'mark', src: `${import.meta.env.BASE_URL}icons/icon.svg`, alt: '', width: '40', height: '40' }), el('div', {}, el('h1', {}, 'Asset Catalog'), el('p', {}, 'The Beautiful Game · every 3D asset, rendered live from the game’s code'))),
    el('nav', { class: 'links' }, el('a', { href: here }, 'Play the game'), el('a', { href: `https://github.com/${__SOURCE_REPO__}`, target: '_blank', rel: 'noopener' }, 'Source on GitHub'))),
  el('section', { class: 'intro' },
    el('p', {}, el('strong', {}, 'Read this first: '), 'the game ships no model or image files. Every mesh is assembled from primitives and every texture is drawn on a canvas when a scene is built. Each entry below is built by the same code a match runs, so the pictures, triangle counts, materials and textures are always current. Open an asset to orbit it, change its variants, read what it is made of, and see what a reskin has to respect.')),
  el('div', { class: 'toolbar' }, search, sortSel, viewBtn,
    el('button', { class: 'ghost', type: 'button', title: 'Download the catalog as JSON (facts and measured stats)', onclick: () => exportData('json') }, 'JSON'),
    el('button', { class: 'ghost', type: 'button', title: 'Download the catalog as a spreadsheet (CSV)', onclick: () => exportData('csv') }, 'CSV'), count, progress),
  el('div', { class: 'layout' }, sidebar, results),
);

function chip(group: (typeof GROUPS)[number], value: string): HTMLElement {
  const sel = filters[group.key]; const n = catalog.filter((d) => matches(d, group.key) && group.of(d).includes(value)).length; const on = sel.has(value);
  return el('button', { type: 'button', class: `chip${on ? ' on' : ''}`, 'aria-pressed': String(on), disabled: !n && !on, onclick: () => { if (on) sel.delete(value); else sel.add(value); syncUrl(); render(); } }, el('span', {}, value), el('span', { class: 'n' }, String(n)));
}
function render() {
  const list = visible(); const active = filters.q || GROUPS.some((g) => filters[g.key].size);
  sidebar.replaceChildren(...GROUPS.map((g) => el('section', {}, el('h2', {}, g.label), el('div', { class: 'chips' }, ...g.values.map((v) => chip(g, v))))));
  if (active) sidebar.append(el('button', { class: 'clear', type: 'button', onclick: () => { filters.q = ''; search.value = ''; for (const g of GROUPS) filters[g.key].clear(); syncUrl(); render(); } }, 'Clear all filters'));
  count.textContent = `${list.length} of ${catalog.length} assets`; viewBtn.textContent = filters.view === 'grid' ? 'Table view' : 'Grid view';
  if (!list.length) { results.replaceChildren(el('div', { class: 'empty' }, el('h2', {}, 'Nothing matches'), el('p', {}, 'Try a part ("net", "boots"), a colour ("#19f5a4"), a team, or a file name ("turf.ts").'))); return; }
  results.replaceChildren(filters.view === 'table' ? table(list) : el('div', { class: 'grid' }, ...list.map(card)));
  queue(list);
}
const statLine = (d: AssetDef): string => { const s = shots.get(d.id)?.stats; if (!s) return 'measuring…'; const bits = [s.triangles ? `${fmt(s.triangles)} tris` : s.points ? `${fmt(s.points)} points` : s.lines ? `${fmt(s.lines)} lines` : '', `${s.materials.length} mat`, s.textures.length ? `${s.textures.length} tex` : '']; return bits.filter(Boolean).join(' · '); };
function card(d: AssetDef): HTMLElement {
  const shot = shots.get(d.id);
  return el('a', { class: 'card', href: `#${d.id}`, 'data-id': d.id },
    el('div', { class: 'thumb' }, shot ? el('img', { src: shot.url, alt: `${d.name} preview`, loading: 'lazy' }) : el('div', { class: 'ph' }, thumbs.ok ? 'rendering…' : 'no WebGL')),
    el('div', { class: 'meta' }, el('div', { class: 'cat' }, d.category), el('h3', {}, d.name), el('p', {}, d.summary),
      d.swatches?.length ? el('div', { class: 'dots' }, ...d.swatches.slice(0, 10).map((s) => el('span', { style: `background:${s.color}`, title: `${s.label} ${s.color}` }))) : null,
      el('div', { class: 'stat' }, statLine(d))));
}
function table(list: AssetDef[]): HTMLElement {
  const row = (d: AssetDef) => { const s = shots.get(d.id)?.stats; const shot = shots.get(d.id);
    return el('tr', { onclick: () => { location.hash = d.id; }, tabindex: '0', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') location.hash = d.id; } },
      el('td', { class: 'tthumb' }, shot ? el('img', { src: shot.url, alt: '' }) : null), el('td', {}, el('a', { href: `#${d.id}` }, d.name)), el('td', {}, d.category), el('td', {}, d.kinds.join(', ')),
      el('td', { class: 'num' }, s ? fmt(s.triangles) : '…'), el('td', { class: 'num' }, s ? String(s.drawCalls) : '…'), el('td', { class: 'num' }, s ? String(s.materials.length) : '…'), el('td', { class: 'num' }, s ? String(s.textures.length) : '…'),
      el('td', { class: 'num' }, s ? dims(s.size) : '…'), el('td', { class: 'mono' }, d.source[0]?.file ?? '')); };
  return el('div', { class: 'tablewrap' }, el('table', { class: 'list' }, el('thead', {}, el('tr', {}, ...['', 'Asset', 'Category', 'Type', 'Triangles', 'Draw calls', 'Materials', 'Textures', 'Size (W × H × D)', 'Built in'].map((h) => el('th', {}, h)))), el('tbody', {}, ...list.map(row))));
}

// ---------------------------------------------------------------- preview queue
const thumbs = new Thumbs(); let pending: string[] = []; let working = false;
function queue(front: AssetDef[]) {
  const want = [...front, ...catalog].map((d) => d.id).filter((id, i, a) => !shots.has(id) && a.indexOf(id) === i); pending = want;
  if (!working && pending.length && thumbs.ok) { working = true; setTimeout(work, 30); }
  tick();
}
function tick() { const done = shots.size, all = catalog.length; progress.textContent = !thumbs.ok ? 'WebGL is unavailable: previews are off' : done < all ? `Rendering previews ${done}/${all}` : ''; progress.style.setProperty('--p', String(done / all)); progress.classList.toggle('busy', thumbs.ok && done < all); }
function work() {
  const id = pending.shift(); if (!id) { working = false; tick(); if (filters.sort !== 'catalog') render(); return; }
  const d = byId.get(id)!;
  try { const s = thumbs.shoot(d); if (s) shots.set(id, s); } catch (e) { console.error(`catalog: ${id} failed to build`, e); shots.set(id, { url: '', stats: { meshes: 0, drawCalls: 0, triangles: 0, vertices: 0, points: 0, lines: 0, instances: 0, bones: 0, size: [0, 0, 0], materials: [], textures: [], parts: [], lights: [] } }); problems.push(`${id}: ${(e as Error).message}`); }
  const s = shots.get(id)!;
  const c = results.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`);
  if (c) { if (s.url) c.querySelector('.thumb')!.replaceChildren(el('img', { src: s.url, alt: `${d.name} preview` })); else c.querySelector('.ph')!.textContent = 'preview failed'; c.querySelector('.stat')!.textContent = statLine(d); }
  else if (filters.view === 'table' && pending.length % 8 === 0) render();
  tick(); setTimeout(work, 0);
}
const problems: string[] = [];
for (const d of catalog) for (const s of d.source) if (!locate(s.file, s.find)) problems.push(`${d.id}: source marker not found in ${s.file}: ${s.find}`);
if (problems.length) console.warn('catalog problems', problems);
(window as unknown as Record<string, unknown>).__catalog = { problems, shots, catalog };

// ---------------------------------------------------------------- export
function exportData(kind: 'json' | 'csv') {
  const rows = catalog.map((d) => { const s = shots.get(d.id)?.stats; return { id: d.id, name: d.name, category: d.category, types: d.kinds, usedIn: d.modes, summary: d.summary, facts: Object.fromEntries(d.facts), colours: Object.fromEntries((d.swatches ?? []).map((x) => [x.label, x.color])), reskinNotes: d.reskin, source: d.source.map((x) => { const l = locate(x.file, x.find); return `${x.file}${l ? `#L${l.line}` : ''}`; }),
    triangles: s?.triangles ?? null, vertices: s?.vertices ?? null, drawCalls: s?.drawCalls ?? null, sizeMetres: s?.size ?? null, materials: s?.materials.map(({ id, type, color, opacity, roughness, metalness, map, customShader }) => ({ id, type, color, opacity, roughness, metalness, map, customShader })) ?? null, textures: s?.textures.map(({ id, label, width, height, kind: k }) => ({ id, label, width, height, source: k })) ?? null, url: `${location.origin}${location.pathname}#${d.id}` }; });
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const text = kind === 'json' ? JSON.stringify({ generated: new Date().toISOString(), commit: __SOURCE_REF__, assets: rows }, null, 2)
    : [['id', 'name', 'category', 'types', 'used in', 'triangles', 'vertices', 'draw calls', 'materials', 'textures', 'width m', 'height m', 'depth m', 'source', 'summary', 'url'].join(','), ...rows.map((r) => [r.id, r.name, r.category, r.types.join('; '), r.usedIn.join('; '), r.triangles, r.vertices, r.drawCalls, r.materials?.length, r.textures?.length, r.sizeMetres?.[0], r.sizeMetres?.[1], r.sizeMetres?.[2], r.source.join('; '), r.summary, r.url].map(q).join(','))].join('\n');
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/csv' })), download: `tbg-asset-catalog.${kind}` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- detail panel
const overlay = el('div', { class: 'overlay', hidden: true }); document.body.append(overlay);
let viewer: Viewer | null = null; let openId = ''; let lastFocus: Element | null = null;
const section = (title: string, ...kids: Child[]) => el('section', { class: 'block' }, el('h3', {}, title), ...kids);
const swatch = (color: string | null) => (color ? el('span', { class: 'sw', style: `background:${color}`, title: color }) : null);
function grid2(head: string[], rows: Child[][], cls = ''): HTMLElement {
  return el('div', { class: 'tablewrap' }, el('table', { class: `data ${cls}` }, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c)))))));
}
function measured(d: AssetDef, s: Stats): { tiles: HTMLElement; tables: HTMLElement } {
  const tiles: Array<[string, string]> = [['Triangles', fmt(s.triangles)], ['Vertices', fmt(s.vertices)], ['Draw calls', String(s.drawCalls)], ['Materials', String(s.materials.length)], ['Textures', String(s.textures.length)], ['Size, W × H × D', dims(s.size)]];
  if (s.lights.length) tiles.splice(5, 0, ['Lights', String(s.lights.length)]);
  if (s.points) tiles.splice(1, 0, ['Points', fmt(s.points)]); if (s.lines) tiles.splice(1, 0, ['Line segments', fmt(s.lines)]); if (s.instances) tiles.splice(3, 0, ['Instances', fmt(s.instances)]);
  const mat = new Map(s.materials.map((m) => [m.id, m]));
  const top = el('div', { class: 'tiles' }, ...tiles.map(([k, v]) => el('div', { class: `tile${k.startsWith('Size') ? ' wide' : ''}` }, el('b', {}, v), el('span', {}, k)))); const out = el('div', { class: 'measured' });
  if (s.parts.length) out.append(section('Parts (as built)', el('p', { class: 'hint' }, 'Read off the live object with the options chosen in the viewer. Geometry is the primitive before scaling; Size is its bounding box in the scene, in metres.'),
    grid2(['Part', 'Bone / group', 'Geometry', 'Size', 'Tris', 'Mat'], s.parts.map((p) => [`${p.name}${p.count > 1 ? ` × ${p.count}` : ''}`, p.parent.replace(/-?[LR]$/, (x) => (p.count > 1 ? '' : x)) || '—', p.geometry, p.size.join(' × '), p.drawn === 'triangles' || p.drawn === 'sprite' ? fmt(Math.round(p.triangles)) : p.drawn, el('span', { class: 'matref' }, swatch(mat.get(p.material)?.color ?? null), p.material)]), 'parts')));
  if (s.materials.length) out.append(section('Materials', grid2(['Id', 'Type', 'Colour', 'Surface', 'Flags', 'Map', 'Used by'], s.materials.map((m) => [m.id, m.type, el('span', { class: 'matref' }, swatch(m.color), m.color ?? '—'), m.roughness !== null ? `rough ${m.roughness} · metal ${m.metalness}` : m.type === 'Basic' || m.type === 'Sprite' || m.type === 'LineBasic' || m.type === 'Points' ? 'unlit' : 'diffuse', [m.transparent ? `alpha ${m.opacity}` : '', m.wireframe ? 'wireframe' : '', m.doubleSided ? 'two-sided' : '', m.customShader ? 'custom shader' : '', m.emissive ? `glow ${m.emissive}` : ''].filter(Boolean).join(', ') || '—', m.map ?? '—', `${m.uses} part${m.uses === 1 ? '' : 's'}`]))));
  if (s.textures.length) out.append(section('Textures', el('p', { class: 'hint' }, 'Generated at run time. Right-click or use the link to save one as a starting point.'), el('div', { class: 'textures' }, ...s.textures.map((t) => el('figure', {}, el('a', { href: t.preview, download: `${d.id}-${t.id}.png`, title: 'Download PNG preview' }, el('img', { src: t.preview, alt: t.label, loading: 'lazy' })), el('figcaption', {}, el('b', {}, `${t.id} · ${t.label}`), el('span', {}, `${t.width} × ${t.height} px · ${t.kind} · ${t.filter} · ${t.repeat} · ${t.colorSpace}`)))))));
  if (s.lights.length) out.append(section('Lights', grid2(['Type', 'Colour', 'Intensity', 'From', 'Shadows'], s.lights.map((l) => [l.type.replace('Light', ''), el('span', { class: 'matref' }, swatch(l.color), l.color, l.ground ? el('span', { class: 'matref' }, ' / ', swatch(l.ground), l.ground) : null), String(l.intensity), l.position ?? 'everywhere', l.shadows ? 'yes' : 'no']))));
  return { tiles: top, tables: out };
}
function open(id: string, optString = '') {
  const d = byId.get(id); if (!d) { close(); return; }
  const opts = { ...defaults(d), ...Object.fromEntries(new URLSearchParams(optString)) }; openId = id; lastFocus = lastFocus ?? document.activeElement;
  const canvas = el('canvas', { 'aria-label': `${d.name}: interactive 3D view` }); const live = el('div', {}), liveTables = el('div', {});
  const list = visible(); const idx = list.findIndex((x) => x.id === id); const prev = list[idx - 1], next = list[idx + 1];
  const setOpts = () => { const def = defaults(d); const p = new URLSearchParams(Object.entries(opts).filter(([k, v]) => def[k] !== v)); history.replaceState(null, '', `${location.pathname}${location.search}#${id}${p.toString() ? `?${p}` : ''}`); };
  const rebuild = (keep: boolean) => { if (!viewer) return; try { const m = measured(d, viewer.show(d, opts, keep)); live.replaceChildren(m.tiles); liveTables.replaceChildren(m.tables); } catch (e) { console.error(e); liveTables.replaceChildren(); live.replaceChildren(el('p', { class: 'hint' }, `This variant failed to build: ${(e as Error).message}`)); } };
  const toggle = (label: string, fn: (on: boolean) => void, on = false) => { const b = el('button', { type: 'button', class: `ghost${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick: () => { const v = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(v)); b.classList.toggle('on', v); fn(v); } }, label); return b; };
  const bgBtn = el('button', { type: 'button', class: 'ghost', onclick: () => { bgBtn.textContent = `Backdrop: ${viewer!.cycleBackground()}`; } }, 'Backdrop: Default');
  const controls = el('div', { class: 'vcontrols' },
    toggle('Auto-rotate', (v) => { viewer!.spin = v; }), toggle('Wireframe', (v) => viewer!.setWireframe(v)), toggle('Pause', (v) => { viewer!.paused = v; }), bgBtn,
    el('button', { type: 'button', class: 'ghost', onclick: () => viewer!.reset() }, 'Reset view'),
    el('button', { type: 'button', class: 'ghost', onclick: () => { const a = el('a', { href: viewer!.snapshot(), download: `${d.id}.png` }); a.click(); } }, 'Save PNG'));
  const options = (d.options ?? []).length ? el('div', { class: 'options' }, ...d.options!.map((o) => { const s = el('select', { id: `opt-${o.key}`, onchange: () => { opts[o.key] = s.value; setOpts(); rebuild(true); } }, ...o.values.map((v) => el('option', { value: v.value, selected: opts[o.key] === v.value }, v.label))); return el('label', { for: `opt-${o.key}` }, el('span', {}, o.label), s); })) : null;
  const src = d.source.map((s) => { const at = locate(s.file, s.find, s.lines ?? 12); return el('details', { class: 'src' }, el('summary', {}, el('span', {}, s.label), el('a', { href: sourceUrl(s.file, at?.line), target: '_blank', rel: 'noopener', onclick: (e: Event) => e.stopPropagation() }, `${s.file}${at ? `:${at.line}` : ''}`)), el('pre', {}, at?.text ?? 'Source excerpt unavailable.')); });
  const info = el('div', { class: 'info' },
    el('div', { class: 'crumbs' }, d.category, ' · ', el('code', {}, d.id)), el('h2', { id: 'detail-title' }, d.name), el('p', { class: 'lede' }, d.summary),
    el('div', { class: 'badges' }, ...d.kinds.map((k) => el('span', { class: 'badge' }, k)), ...d.modes.map((m) => el('span', { class: 'badge alt' }, m))),
    live,
    section('What it is', ...d.description.map((p) => el('p', {}, p))),
    section('Key facts', el('dl', { class: 'facts' }, ...d.facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))),
    d.swatches?.length ? section('Colours', el('div', { class: 'swatches' }, ...d.swatches.map((s) => { const b = el('button', { type: 'button', title: 'Copy hex', onclick: () => { navigator.clipboard?.writeText(s.color).then(() => { b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 900); }).catch(() => undefined); } }, el('span', { class: 'sw big', style: `background:${s.color}` }), el('span', {}, el('b', {}, s.label), el('code', {}, s.color))); return b; }))) : null,
    d.html ? el('div', { html: d.html }) : null,
    el('section', { class: 'block reskin' }, el('h3', {}, 'Reskinning this'), el('ul', {}, ...d.reskin.map((r) => el('li', {}, r)))),
    liveTables,
    ...(d.tables ?? []).map((t) => section(t.title, grid2(t.head, t.rows))),
    section('Where it is built', el('p', { class: 'hint' }, 'Links go to the exact commit this page was built from.'), ...src),
    el('div', { class: 'tags' }, ...d.tags.map((t) => el('button', { type: 'button', class: 'tag', onclick: () => { filters.q = t; search.value = t; syncUrl(); location.hash = ''; } }, t))));
  const panel = el('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'detail-title' },
    el('div', { class: 'pbar' },
      el('button', { type: 'button', class: 'ghost', disabled: !prev, title: 'Previous asset (←)', onclick: () => { if (prev) location.hash = prev.id; } }, '← Prev'),
      el('span', { class: 'pos' }, idx >= 0 ? `${idx + 1} / ${list.length}` : ''),
      el('button', { type: 'button', class: 'ghost', disabled: !next, title: 'Next asset (→)', onclick: () => { if (next) location.hash = next.id; } }, 'Next →'),
      el('button', { type: 'button', class: 'ghost close', title: 'Close (Esc)', onclick: () => { location.hash = ''; } }, 'Close ✕')),
    el('div', { class: 'pbody' }, el('div', { class: 'view' }, el('div', { class: 'canvaswrap' }, canvas, el('div', { class: 'vhint' }, 'Drag to orbit · scroll to zoom · right-drag to pan')), controls, options), info));
  viewer?.stop(); overlay.replaceChildren(panel); overlay.hidden = false; document.body.classList.add('modal');
  try { viewer = new Viewer(canvas); } catch { viewer = null; canvas.replaceWith(el('div', { class: 'ph' }, 'WebGL is unavailable, so the 3D view is off. The facts and source below still apply.')); }
  rebuild(false); (panel.querySelector('.close') as HTMLElement).focus();
}
function close() { if (!openId) return; openId = ''; viewer?.stop(); viewer = null; overlay.hidden = true; overlay.replaceChildren(); document.body.classList.remove('modal'); (lastFocus as HTMLElement | null)?.focus?.(); lastFocus = null; render(); }
function route() { const [id, q = ''] = decodeURIComponent(location.hash.slice(1)).split('?'); if (id && byId.has(id)) open(id, q); else close(); }
overlay.addEventListener('click', (e) => { if (e.target === overlay) location.hash = ''; });
window.addEventListener('hashchange', route);
window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement)?.tagName ?? '');
  if (e.key === '/' && !typing && !openId) { e.preventDefault(); search.focus(); search.select(); }
  else if (e.key === 'Escape') { if (openId) location.hash = ''; else if (document.activeElement === search) { search.blur(); } }
  else if (openId && !typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { const list = visible(); const i = list.findIndex((x) => x.id === openId); const n = list[i + (e.key === 'ArrowLeft' ? -1 : 1)]; if (n) location.hash = n.id; }
});

render(); route();
