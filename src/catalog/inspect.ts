import * as THREE from 'three';

/** What an asset is made of, read off the live scene graph (so the catalog can't drift from the code). */
export interface MaterialInfo { id: string; type: string; color: string | null; emissive: string | null; opacity: number; transparent: boolean; wireframe: boolean; doubleSided: boolean; roughness: number | null; metalness: number | null; vertexColors: boolean; customShader: boolean; map: string | null; uses: number; }
export interface TextureInfo { id: string; label: string; width: number; height: number; kind: string; repeat: string; filter: string; colorSpace: string; preview: string; }
export interface PartInfo { name: string; parent: string; geometry: string; size: [number, number, number]; triangles: number; count: number; material: string; drawn: string; }
export interface LightInfo { type: string; color: string; ground: string | null; intensity: number; position: string | null; shadows: boolean; }
export interface Stats {
  meshes: number; drawCalls: number; triangles: number; vertices: number; points: number; lines: number; instances: number; bones: number;
  size: [number, number, number]; materials: MaterialInfo[]; textures: TextureInfo[]; parts: PartInfo[]; lights: LightInfo[];
}

const hex = (c: THREE.Color | undefined | null) => (c ? `#${c.getHexString()}` : null);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function describeGeometry(g: THREE.BufferGeometry): string {
  const p = (g as any).parameters as Record<string, number> | undefined; const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
  if (!p) return g.type;
  switch (g.type) {
    case 'SphereGeometry': return `Sphere r ${f(p.radius)} (${p.widthSegments}×${p.heightSegments})`;
    case 'CapsuleGeometry': return `Capsule r ${f(p.radius)} len ${f(p.height ?? p.length)} (${p.capSegments}/${p.radialSegments})`;
    case 'CylinderGeometry': return `Cylinder r ${f(p.radiusTop)}→${f(p.radiusBottom)} h ${f(p.height)} (${p.radialSegments} sides${(p as any).openEnded ? ', open' : ''})`;
    case 'BoxGeometry': return `Box ${f(p.width)} × ${f(p.height)} × ${f(p.depth)}`;
    case 'PlaneGeometry': return `Plane ${f(p.width)} × ${f(p.height)} (${p.widthSegments}×${p.heightSegments})`;
    case 'CircleGeometry': return `Circle r ${f(p.radius)} (${p.segments})`;
    case 'RingGeometry': return `Ring r ${f(p.innerRadius)}–${f(p.outerRadius)} (${p.thetaSegments})`;
    default: return g.type;
  }
}

/** A texture's pixels as a data URL (canvas, image or raw data), scaled down to `max` on its long side. */
export function texturePreview(t: THREE.Texture, max = 512): { url: string; width: number; height: number; kind: string } {
  const img: any = t.image; let w = img?.width ?? 0, h = img?.height ?? 0; let kind = 'image';
  const out = document.createElement('canvas'); const s = Math.min(1, max / Math.max(1, w, h));
  out.width = Math.max(1, Math.round(w * s)); out.height = Math.max(1, Math.round(h * s)); const g = out.getContext('2d')!;
  try {
    if (img instanceof HTMLCanvasElement) { kind = 'canvas (drawn in code)'; g.drawImage(img, 0, 0, out.width, out.height); }
    else if (img && img.data && w && h) {
      kind = 'data (generated in code)'; const full = document.createElement('canvas'); full.width = w; full.height = h;
      const id = new ImageData(w, h); const d = img.data as ArrayLike<number>; const ch = d.length / (w * h);
      for (let i = 0; i < w * h; i++) { id.data[i * 4] = d[i * ch]; id.data[i * 4 + 1] = d[i * ch + (ch > 1 ? 1 : 0)]; id.data[i * 4 + 2] = d[i * ch + (ch > 2 ? 2 : 0)]; id.data[i * 4 + 3] = 255; }
      full.getContext('2d')!.putImageData(id, 0, 0); g.drawImage(full, 0, 0, out.width, out.height);
    } else if (img) g.drawImage(img, 0, 0, out.width, out.height);
  } catch { /* (an image we can't read back: leave it blank) */ }
  return { url: out.toDataURL('image/png'), width: w, height: h, kind };
}

const SURROUNDS = ['ground', 'apron', 'turf-blades'];
const FILTER: Record<number, string> = { [THREE.NearestFilter]: 'nearest', [THREE.LinearFilter]: 'linear', [THREE.LinearMipmapLinearFilter]: 'trilinear', [THREE.NearestMipmapNearestFilter]: 'nearest-mip', [THREE.LinearMipmapNearestFilter]: 'linear-mip-nearest', [THREE.NearestMipmapLinearFilter]: 'nearest-mip-linear' };

export function inspect(root: THREE.Object3D, extraTextures: Array<{ label: string; texture: THREE.Texture }> = [], bounds?: THREE.Box3): Stats {
  root.updateMatrixWorld(true);
  const mats = new Map<THREE.Material, MaterialInfo>(); const texs = new Map<THREE.Texture, TextureInfo>(); const parts = new Map<string, PartInfo>(); const lights: LightInfo[] = [];
  let meshes = 0, drawCalls = 0, triangles = 0, vertices = 0, points = 0, lines = 0, instances = 0, bones = 0;
  const tex = (t: THREE.Texture, label: string) => {
    let info = texs.get(t);
    if (!info) {
      const p = texturePreview(t);
      info = { id: `T${texs.size + 1}`, label, width: p.width, height: p.height, kind: p.kind, repeat: t.wrapS === THREE.RepeatWrapping || t.wrapT === THREE.RepeatWrapping ? `repeats ×${r3(t.repeat.x)}, ${r3(t.repeat.y)}` : 'clamped', filter: FILTER[t.minFilter] ?? String(t.minFilter), colorSpace: t.colorSpace || 'linear (data)', preview: p.url };
      texs.set(t, info);
    }
    return info;
  };
  const mat = (m: THREE.Material): MaterialInfo => {
    let info = mats.get(m);
    if (!info) {
      const a = m as any; const map: THREE.Texture | null = a.map ?? null;
      info = { id: `M${mats.size + 1}`, type: m.type.replace('Material', '').replace(/^Mesh/, ''), color: hex(a.color), emissive: a.emissive && (a.emissive.r + a.emissive.g + a.emissive.b > 0) ? hex(a.emissive) : null,
        opacity: m.opacity, transparent: m.transparent, wireframe: !!a.wireframe, doubleSided: m.side === THREE.DoubleSide, roughness: a.roughness ?? null, metalness: a.metalness ?? null, vertexColors: !!m.vertexColors,
        customShader: m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile, map: map ? tex(map, `${m.type.replace('Material', '')} colour map`).id : null, uses: 0 };
      mats.set(m, info);
    }
    info.uses++; return info;
  };
  const named = (o: THREE.Object3D): string => { let p = o.parent; while (p && p !== root.parent) { if (p.name) return p.name; p = p.parent; } return ''; };
  const box = new THREE.Box3(); const v = new THREE.Vector3(); const total = new THREE.Box3();
  // (props that only dress the preview are marked `helper`; `keep` brings one of their parts back)
  const skip = new Set<THREE.Object3D>(); root.traverse((o) => { if (o.userData.helper) o.traverse((c) => { if (!c.userData.keep) skip.add(c); }); });
  root.traverse((o) => {
    const any = o as any; if (skip.has(o)) return;
    if (any.isLight) {
      const l = o as THREE.Light; const d = l as any;
      lights.push({ type: l.type, color: hex(l.color)!, ground: d.groundColor ? hex(d.groundColor) : null, intensity: r3(l.intensity), position: any.isAmbientLight || any.isHemisphereLight ? null : `${r3(o.position.x)}, ${r3(o.position.y)}, ${r3(o.position.z)}`, shadows: !!d.castShadow });
      return;
    }
    const geo: THREE.BufferGeometry | undefined = any.geometry; if (!geo || !any.material) return;
    const m = Array.isArray(any.material) ? any.material[0] : any.material as THREE.Material; const mi = mat(m);
    const pos = geo.getAttribute('position'); const n = geo.index ? geo.index.count : pos ? pos.count : 0; const inst = any.isInstancedMesh ? (o as THREE.InstancedMesh).count : 1;
    let tris = 0, drawn = 'triangles';
    if (any.isPoints) { points += pos.count; drawn = 'points'; } else if (any.isLineSegments) { lines += pos.count / 2; drawn = 'lines'; } else if (any.isLine) { lines += pos.count - 1; drawn = 'lines'; }
    else { tris = (n / 3) * inst; triangles += tris; vertices += (pos?.count ?? 0) * inst; meshes++; if (any.isSprite) drawn = 'sprite'; }
    drawCalls++; if (inst > 1) instances += inst;
    if (!geo.boundingBox || any.isPoints || any.isLine) geo.computeBoundingBox();
    // the asset's real extent: every visible part, bar the ground it sits on and the blade patch that follows the camera
    if (o.visible && !SURROUNDS.includes(o.name)) { if (any.isInstancedMesh) { (o as THREE.InstancedMesh).computeBoundingBox(); total.union(box.copy((o as THREE.InstancedMesh).boundingBox!).applyMatrix4(o.matrixWorld)); } else total.union(box.copy(geo.boundingBox!).applyMatrix4(o.matrixWorld)); }
    box.copy(geo.boundingBox!); box.getSize(v); const ws = new THREE.Vector3().setFromMatrixScale(o.matrixWorld);
    const size: [number, number, number] = [r3(v.x * ws.x), r3(v.y * ws.y), r3(v.z * ws.z)];
    const name = (o.name || o.type).replace(/-[LR]$/, ''); const parent = named(o); const gd = describeGeometry(geo) + (inst > 1 ? ` × ${inst.toLocaleString()} instances` : '');
    const key = `${name}|${parent.replace(/-?[LR]$/, '')}|${gd}|${mi.id}|${size.join(',')}`;
    const hit = parts.get(key); if (hit) { hit.count++; hit.triangles += tris; } else parts.set(key, { name, parent, geometry: gd, size, triangles: tris, count: 1, material: mi.id, drawn });
  });
  for (const e of extraTextures) tex(e.texture, e.label).label = e.label;
  const s = total.isEmpty() ? new THREE.Vector3() : total.getSize(new THREE.Vector3()); void bounds;
  return { meshes, drawCalls, triangles: Math.round(triangles), vertices, points, lines, instances, bones, size: [r3(s.x), r3(s.y), r3(s.z)], materials: [...mats.values()], textures: [...texs.values()], parts: [...parts.values()], lights };
}
