import * as THREE from 'three';
import type { Match } from '../game/match';
import type { Agent } from '../game/player';
import { Humanoid, setHumanoidQuality } from './humanoid';
import { setPlayerModelsLow } from './models';
import { Pose } from '../game/skeleton';
import { Stadium } from './stadium';
import { makeLighting, followShadow, type Stage } from './scene';
import { CameraRig, groundBasis } from './camera';
import { keeperKit } from './kits';
import { WeatherFx } from './weather';
import { state } from '../app/state';

let ballTex: THREE.CanvasTexture | null = null;
/** A classic panelled ball, mapped the way the sphere is: 12 black pentagons spread evenly over it (on the vertices of
 *  an icosahedron) with the seams between the panels, so its rotation reads from every side. */
export function ballTexture(): THREE.CanvasTexture {
  if (ballTex) return ballTex;
  const W = 512, H = 256; const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f6f6f2'; ctx.fillRect(0, 0, W, H);
  const img = typeof ctx.createImageData === 'function' ? ctx.createImageData(W, H) : null;
  if (img?.data) {
    const px = img.data;
    const f = (1 + Math.sqrt(5)) / 2; const raw = [[0, 1, f], [0, 1, -f], [0, -1, f], [0, -1, -f], [1, f, 0], [1, -f, 0], [-1, f, 0], [-1, -f, 0], [f, 0, 1], [f, 0, -1], [-f, 0, 1], [-f, 0, -1]];
    const V = raw.map(([x, y, z]) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; });
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      // (three.js SphereGeometry: u around, v from the top)
      const u = (i + 0.5) / W, v = (j + 0.5) / H; const st = Math.sin(Math.PI * v);
      const dx = -Math.cos(2 * Math.PI * u) * st, dy = Math.cos(Math.PI * v), dz = Math.sin(2 * Math.PI * u) * st;
      let a1 = 9, a2 = 9; for (const q of V) { const ang = Math.acos(Math.max(-1, Math.min(1, dx * q[0] + dy * q[1] + dz * q[2]))); if (ang < a1) { a2 = a1; a1 = ang; } else if (ang < a2) a2 = ang; }
      let col = 246; // white leather
      if (a1 < 0.31) col = 22; // a pentagon
      else if (Math.abs(a1 - 0.31) < 0.012 || (a2 - a1 < 0.02 && a1 > 0.31)) col = 150; // its outline, and the seams between panels
      else col = 246 - Math.round(Math.max(0, a1 - 0.45) * 14); // (a touch of shading toward the panel centres)
      const k = (j * W + i) * 4; px[k] = col; px[k + 1] = col; px[k + 2] = Math.min(255, col + (col > 200 ? -4 : 0)); px[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  ballTex = new THREE.CanvasTexture(c); ballTex.colorSpace = THREE.SRGBColorSpace; ballTex.anisotropy = 4; return ballTex;
}

export function makeBallMesh(radius = 0.11): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 20, 14), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.55, metalness: 0, emissive: 0x000000 }));
  m.name = 'ball'; m.castShadow = true;
  return m;
}

/** Turn the ball by its spin for one frame. Above about a quarter of a turn per frame the eye can't follow it (it would
 *  strobe, or seem to stop or turn backwards), so the turn shown is capped there and the panels blur to grey instead,
 *  the way they do on camera. */
export function spinBall(mesh: THREE.Object3D, axis: THREE.Vector3, rate: number, dt: number) {
  const step = rate * dt; const shown = Math.min(step, 0.42);
  if (shown > 1e-4) mesh.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, shown));
  const mat = (mesh as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
  if (mat?.emissive) { const o = Math.max(0, Math.min(0.2, (step - 0.3) * 0.35)); mat.emissive.setScalar(o); }
}

/** Landing marker texture: a thin ring with four short ticks and a small centre dot, no outline (drawn once, large,
 *  so it stays crisp). */
let reticleTex: THREE.CanvasTexture | null = null;
export function reticleTexture(): THREE.CanvasTexture {
  if (reticleTex) return reticleTex;
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineCap = 'round';
  g.lineWidth = 9; g.beginPath(); g.arc(128, 128, 76, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 10;
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; g.beginPath(); g.moveTo(128 + Math.cos(a) * 92, 128 + Math.sin(a) * 92); g.lineTo(128 + Math.cos(a) * 116, 128 + Math.sin(a) * 116); g.stroke(); }
  g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.arc(128, 128, 8, 0, Math.PI * 2); g.fill();
  reticleTex = new THREE.CanvasTexture(c); reticleTex.anisotropy = 4; reticleTex.premultiplyAlpha = true; return reticleTex; // (no dark fringe)
}

/** A referee's card: rounded, glossy, with a thin white edge. */
const cardTex: Record<string, THREE.CanvasTexture> = {};
export function cardTexture(kind: 'yellow' | 'red') {
  if (cardTex[kind]) return cardTex[kind];
  const c = document.createElement('canvas'); c.width = 64; c.height = 88; const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(2, 2, 60, 84, 7); g.fill();
  const grd = g.createLinearGradient(0, 0, 64, 88);
  if (kind === 'yellow') { grd.addColorStop(0, '#fff07a'); grd.addColorStop(1, '#f0b800'); } else { grd.addColorStop(0, '#ff5a5a'); grd.addColorStop(1, '#b80c18'); }
  g.fillStyle = grd; g.beginPath(); g.roundRect(5, 5, 54, 78, 5); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.28)'; g.beginPath(); g.moveTo(5, 5); g.lineTo(59, 5); g.lineTo(5, 50); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return (cardTex[kind] = t);
}

/** A player's name tag ("F. Lastname"), drawn crisp with a dark outline; yellow, with a small yellow card in front
 *  of it, when he's booked. */
const tagTex = new Map<string, THREE.CanvasTexture>();
export function nameTagText(full: string) { const i = full.indexOf(' '); return i > 0 ? `${full[0]}. ${full.slice(i + 1)}` : full; }
export function nameTagTexture(text: string, booked: boolean) {
  const key = `${text}|${booked}`; const hit = tagTex.get(key); if (hit) return hit;
  const c = document.createElement('canvas'); c.width = 512; c.height = 64; const g = c.getContext('2d')!;
  // sleek: medium weight, a touch of tracking, no outline - just a soft shadow to lift it off the grass
  g.font = '500 32px Inter, "Segoe UI", system-ui, -apple-system, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
  (g as any).letterSpacing = '0.5px';
  const tw = g.measureText(text).width; const cw = booked ? 13 : 0, gap = booked ? 8 : 0; const x0 = (512 - (tw + cw + gap)) / 2;
  g.shadowColor = 'rgba(0, 0, 0, 0.55)'; g.shadowBlur = 6; g.shadowOffsetY = 1;
  if (booked) {
    // the card: the height of the capitals, tilted a touch
    g.save(); g.translate(x0 + cw / 2, 32); g.rotate(-0.12); g.fillStyle = '#ffd21f'; g.fillRect(-cw / 2, -9.5, cw, 19); g.restore();
  }
  g.fillStyle = booked ? '#ffd21f' : '#ffffff'; g.fillText(text, x0 + cw + gap, 33);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; tagTex.set(key, t); return t;
}

/** Free-kick aim marker: a bold gold ring and dot with a soft shadow, readable against the white net at 30 m. */
let aimTex: THREE.CanvasTexture | null = null;
export function aimTexture(): THREE.CanvasTexture {
  if (aimTex) return aimTex;
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!;
  g.shadowColor = 'rgba(0,0,0,0.55)'; g.shadowBlur = 14;
  g.strokeStyle = '#ffd23f'; g.fillStyle = '#ffd23f'; g.lineWidth = 20;
  g.beginPath(); g.arc(128, 128, 82, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(128, 128, 20, 0, Math.PI * 2); g.fill();
  aimTex = new THREE.CanvasTexture(c); aimTex.anisotropy = 4; aimTex.premultiplyAlpha = true; return aimTex;
}

/** Set-piece target marker (where a corner is aimed; who a throw-in is for): a filled gold disc with a heavy ring and
 *  a centre dot, drawn on the grass - bold enough to read from the low corner camera 50 m away, and gold so it can't
 *  be mistaken for the white landing marker. */
let targetTex: THREE.CanvasTexture | null = null;
export function targetTexture(): THREE.CanvasTexture {
  if (targetTex) return targetTex;
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(255, 210, 63, 0.38)'; g.beginPath(); g.arc(128, 128, 104, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#ffd23f'; g.lineWidth = 30; g.beginPath(); g.arc(128, 128, 104, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#fff3c4'; g.beginPath(); g.arc(128, 128, 26, 0, Math.PI * 2); g.fill();
  targetTex = new THREE.CanvasTexture(c); targetTex.anisotropy = 8; targetTex.premultiplyAlpha = true; return targetTex;
}
/** The pointer that floats over the set-piece target (a gold chevron, the same size on screen at any distance). */
let pointerTex: THREE.CanvasTexture | null = null;
export function pointerTexture(): THREE.CanvasTexture {
  if (pointerTex) return pointerTex;
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d')!;
  g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 8; g.shadowOffsetY = 2;
  g.fillStyle = '#ffd23f'; g.beginPath(); g.moveTo(18, 26); g.lineTo(110, 26); g.lineTo(64, 104); g.closePath(); g.fill();
  g.shadowColor = 'transparent'; g.fillStyle = '#fff3c4'; g.beginPath(); g.moveTo(44, 38); g.lineTo(84, 38); g.lineTo(64, 72); g.closePath(); g.fill();
  pointerTex = new THREE.CanvasTexture(c); pointerTex.colorSpace = THREE.SRGBColorSpace; return pointerTex;
}

/** Pack a drawn pose (with its place on the pitch) into a flat array, and back. */
function packPose(x: number, z: number, ang: number, p: Pose): Float32Array {
  const n = p.q.length; const out = new Float32Array(6 + n * 4);
  out[0] = x; out[1] = z; out[2] = ang; out[3] = p.pelvis.x; out[4] = p.pelvis.y; out[5] = p.pelvis.z;
  for (let i = 0; i < n; i++) { const q = p.q[i]; out[6 + i * 4] = q.x; out[7 + i * 4] = q.y; out[8 + i * 4] = q.z; out[9 + i * 4] = q.w; }
  return out;
}
function unpackPose(a: Float32Array, p: Pose) {
  p.pelvis.set(a[3], a[4], a[5]);
  for (let i = 0; i < p.q.length; i++) p.q[i].set(a[6 + i * 4], a[7 + i * 4], a[8 + i * 4], a[9 + i * 4]);
}

const lerpAngle = (a: number, b: number, t: number) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return a + d * t; };

/** Renders a Match into the shared Stage, interpolating between fixed simulation steps. */
export class MatchView {
  scene = new THREE.Scene();
  stadium: Stadium;
  rig: CameraRig;
  private humanoids = new Map<Agent, Humanoid>();
  private ball: THREE.Mesh;
  private ballShadow: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private weather: WeatherFx;
  cinematic = false;
  private goalCamT = 0;
  private pose = new Pose();
  private wasGoal = false;
  /** FIFA-style landing marker for a ball in the air: sits where it will come down and grows as it drops. */
  private reticle: THREE.Mesh;
  private reticleAlpha = 0; private highBall = -1; private reticleKey = -1; private reticleScale = 1.3;
  /** Instant replay: the last seconds of play, recorded as they're drawn (positions, poses, the ball). */
  private rec: Array<{ t: number; ball: Float32Array; agents: Array<Float32Array | null> }> = [];
  private recAgents: Agent[] = [];
  private replay: { frames: MatchView['rec']; tau: number; t1: number; goalT: number; side: number; shot: number; onEnd: () => void } | null = null;
  private poseA = new Pose(); private poseB = new Pose();
  /** Free kicks: the aim marker on the goal, and whether the third-person free-kick camera is on. */
  /** The set-piece target on the grass: the corner's landing spot, or the man a throw-in is going to. */
  private targetMark: THREE.Mesh; private targetAlpha = 0; private targetPointer: THREE.Sprite;
  /** The corner camera (behind the flag, looking across the box): the corner it's on, and when it was delivered. */
  private cornerCam: { plan: object; taker: Agent; cam: THREE.Vector3; look: THREE.Vector3 } | null = null;
  private aimMark: THREE.Mesh; private fkCam: object | null = null; private fkSide = 0; private penFk: { src: object; fk: any } | null = null;

  /** Booked players carry a small yellow card over their head; a card being shown pops up over the offender. */
  /** Name tags: over the player you control, and over an opponent on the ball. */
  private tags: Array<{ sprite: THREE.Sprite; key: string }> = [];
  /** The stamina bar under your player's name: a dark track and a fill coloured by how much he has left. */
  private bar: { bg: THREE.Sprite; fill: THREE.Sprite } | null = null;
  private shown: { sprite: THREE.Sprite; agent: Agent; t: number } | null = null;
  constructor(private stage: Stage, public match: Match, night: boolean) {
    const [h, a] = match.opts.teams;
    const low = stage.quality === 'low';
    const surf = match.surface;
    this.stadium = new Stadium(match.pitch, h.team, a.team, night, low, surf.weather === 'rain' || surf.weather === 'snow' ? surf.weather : surf.id === 'firm' ? 'firm' : 'none');
    this.scene.add(this.stadium.group);
    // shadows: the full set on high quality; on low, light ones around the play - dropped if the device can't keep up
    const shadows = stage.quality === 'high' ? true : stage.lightShadows ? 'light' as const : false;
    this.sun = makeLighting(this.scene, night, shadows, match.pitch.futsal ? 30 : 60).sun;
    if (shadows === 'light') stage.onStruggle = () => this.dropShadows();
    // Conditions: overcast rain, snow cover, baked firm ground.
    if (surf.weather === 'rain') {
      this.stadium.pitchMaterial.color.setRGB(0.72, 0.8, 0.74); this.sun.intensity *= 0.55;
      const sky = new THREE.Color(night ? 0x0a0f18 : 0x5d6875); this.scene.background = sky; this.scene.fog = new THREE.Fog(sky, 60, 260);
      this.stadium.turf?.setSky(night ? new THREE.Color(0x1c2433) : sky.clone().multiplyScalar(0.8)); // (what the standing water mirrors)
    } else if (surf.weather === 'snow') {
      this.stadium.pitchMaterial.color.setRGB(0.86, 0.88, 0.9); this.stadium.pitchMaterial.emissive.setRGB(0.05, 0.055, 0.065); this.sun.intensity *= 0.7; // snow lying (the turf shader), the lines cleared
      const sky = new THREE.Color(night ? 0x141a24 : 0xb9c4cf); this.scene.background = sky; this.scene.fog = new THREE.Fog(sky, 50, 240);
    } else if (surf.id === 'firm') {
      this.stadium.pitchMaterial.color.setRGB(1.08, 1.02, 0.85); this.sun.intensity *= 1.15;
    }
    this.stadium.turf?.tint(this.stadium.pitchMaterial.color, this.stadium.pitchMaterial.emissive);
    this.weather = new WeatherFx(surf.weather, low);
    if (this.weather.object) this.scene.add(this.weather.object);
    setHumanoidQuality(stage.quality === 'high'); setPlayerModelsLow(low);
    this.gkKit = [keeperKit(h.kit, a.kit), keeperKit(a.kit, h.kit)]; this.shadowMode = shadows;
    for (const t of match.teams) for (const ag of t.agents) this.addFigure(ag);
    this.ball = makeBallMesh(match.ball.radius);
    if (surf.weather === 'snow') (this.ball.material as THREE.MeshStandardMaterial).color.set(0xff8a3d); // orange ball in the snow
    this.scene.add(this.ball);
    this.ballShadow = new THREE.Mesh(new THREE.CircleGeometry(0.12, 12), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
    this.ballShadow.rotation.x = -Math.PI / 2; this.ballShadow.position.y = 0.034; // (above the grass tips)
    this.scene.add(this.ballShadow);
    this.reticle = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: reticleTexture(), transparent: true, premultipliedAlpha: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.reticle.rotation.x = -Math.PI / 2; this.reticle.position.y = 0.036; this.reticle.renderOrder = 2; this.reticle.visible = false;
    this.scene.add(this.reticle);
    this.aimMark = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: aimTexture(), transparent: true, premultipliedAlpha: true, opacity: 0.95, depthWrite: false, depthTest: false }));
    this.aimMark.renderOrder = 3; this.aimMark.visible = false; this.aimMark.scale.set(1.1, 1.1, 1);
    this.scene.add(this.aimMark);
    this.targetMark = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: targetTexture(), transparent: true, premultipliedAlpha: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
    this.targetMark.name = 'target-mark'; this.targetMark.rotation.x = -Math.PI / 2; this.targetMark.position.y = 0.04; this.targetMark.renderOrder = 2; this.targetMark.visible = false;
    this.scene.add(this.targetMark);
    this.targetPointer = new THREE.Sprite(new THREE.SpriteMaterial({ map: pointerTexture(), transparent: true, depthTest: false, sizeAttenuation: false, opacity: 0 }));
    this.targetPointer.name = 'target-pointer'; this.targetPointer.center.set(0.5, 0.2); this.targetPointer.scale.set(0.045, 0.045, 1); this.targetPointer.renderOrder = 4; this.targetPointer.visible = false;
    this.scene.add(this.targetPointer);
    this.rig = new CameraRig(stage.camera, match.pitch.length, match.pitch.width);
    this.rig.heightMul = state.settings.cameraHeight;
    this.rig.setFixed(new THREE.Vector3(0, 12, -(match.pitch.width / 2 + 9)), new THREE.Vector3(0, 0.4, -3));
    match.on((e) => {
      if (e.type === 'goal') this.stadium.cheer(1, e.team === 0 ? 0 : 1); if (e.type === 'post' || e.type === 'save') this.stadium.cheer(0.6);
      if (e.type === 'foul' && e.card) this.showCard(e.by, e.card);
      // a corner: the players are placed in the box straight away, so cut to it (as a broadcast does)
      // (with nobody playing - the highlights tape - the match camera frames the box; a human gets the corner camera)
      if (e.type === 'setpiece' && e.kind === 'corner' && !this.replay) this.rig.snapBroadcast(this.cornerFocus());
      // any other restart well away from where the camera is (a foul brought back after the advantage was played): cut to it
      else if (e.type === 'setpiece' && !this.replay && this.rig.focusDistance(match.ball.x, match.ball.z) > 15) this.rig.snapBroadcast(new THREE.Vector3(match.ball.x, 0.1, match.ball.z));
    });
  }

  /** The match camera's ground basis (not the free-kick or celebration close-ups): what the minimap turns with. */
  private spinAxis = new THREE.Vector3();
  mapBasis: { right: { x: number; z: number }; forward: { x: number; z: number } } = { right: { x: 1, z: 0 }, forward: { x: 0, z: 1 } };
  get replaying() { return !!this.replay; }

  private showCard(a: Agent, kind: 'yellow' | 'red') {
    if (this.shown) this.scene.remove(this.shown.sprite);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cardTexture(kind), transparent: true, depthTest: false, sizeAttenuation: false }));
    sp.renderOrder = 5; this.scene.add(sp); this.shown = { sprite: sp, agent: a, t: 0 };
  }
  /** Name tags over the player you control and the opponent on the ball (nobody's, when they don't have it). */
  private updateTags() {
    const m = this.match; const al = m.alpha; const cam = this.stage.camera.position;
    const who: Agent[] = [];
    if (m.humanTeam !== null && m.phase !== 'goal' && !this.cinematic) {
      if (m.controlled && !m.controlled.sentOff) who.push(m.controlled);
      const o = m.ball.owner; if (o && o.team !== m.humanTeam && !o.sentOff) who.push(o);
    }
    while (this.tags.length < who.length) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, sizeAttenuation: false }));
      sp.center.set(0.5, 0); sp.renderOrder = 4; sp.scale.set(0.24, 0.03, 1); this.scene.add(sp); this.tags.push({ sprite: sp, key: '' });
    }
    this.tags.forEach((tg, i) => {
      const a = who[i]; if (!a) { tg.sprite.visible = false; return; }
      const key = `${a.card.name}|${a.yellow > 0}`;
      if (tg.key !== key) { tg.key = key; tg.sprite.material.map = nameTagTexture(nameTagText(a.card.name), a.yellow > 0); tg.sprite.material.needsUpdate = true; }
      tg.sprite.position.set(a.prevPos.x + (a.pos.x - a.prevPos.x) * al, 1.98, a.prevPos.z + (a.pos.z - a.prevPos.z) * al);
      tg.sprite.visible = tg.sprite.position.distanceTo(cam) > 3.2 && !(this.shown && this.shown.agent === a);
      tg.sprite.center.set(0.5, 0);
    });
    if (!this.bar) {
      const mk = (c: number, o: number) => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ color: c, transparent: true, opacity: o, depthTest: false, sizeAttenuation: false })); sp.renderOrder = 4; this.scene.add(sp); return sp; };
      this.bar = { bg: mk(0x0a0f1c, 0.55), fill: mk(0x3ddc84, 0.95) };
    }
    // two tags side by side on screen (you pressing the man on the ball): the one further up the screen goes on top
    if (who.length === 2 && this.tags[0].sprite.visible && this.tags[1].sprite.visible) {
      const camera = this.stage.camera; const p0 = this.tags[0].sprite.position.clone().project(camera), p1 = this.tags[1].sprite.position.clone().project(camera);
      const aspect = camera instanceof THREE.PerspectiveCamera ? camera.aspect : 1; const fov = camera instanceof THREE.PerspectiveCamera ? camera.fov : 50;
      const toNdc = 2 / (2 * Math.tan((fov * Math.PI) / 360)); // sprite scale (at unit depth) to NDC height
      const h = 0.03 * toNdc * 0.62, w = 0.24 * toNdc / aspect * 0.5; // (the text's own extent, not the canvas)
      if (Math.abs(p0.x - p1.x) < w && Math.abs(p0.y - p1.y) < h * 1.15) (p0.y > p1.y ? this.tags[0] : this.tags[1]).sprite.center.set(0.5, -0.75);
    }
    // stamina: a thin bar just under your player's name (FIFA style)
    const me = who[0] && who[0] === m.controlled ? who[0] : null; const tg0 = this.tags[0];
    const show = !!me && !!tg0 && tg0.sprite.visible;
    this.bar.bg.visible = this.bar.fill.visible = show;
    if (show && me) {
      const W = 0.055, H = 0.0032; const e = Math.max(0.02, me.energy);
      const lift = 0.0028 - tg0.sprite.center.y * 0.03; // (just under the text; follows the tag up when it's stacked)
      for (const sp of [this.bar.bg, this.bar.fill]) sp.position.copy(tg0.sprite.position);
      this.bar.bg.scale.set(W, H, 1); this.bar.bg.center.set(0.5, -lift / H);
      this.bar.fill.scale.set(W * e, H, 1); this.bar.fill.center.set(1 / (2 * e), -lift / H);
      this.bar.fill.material.color.setHex(e > 0.6 ? 0x3ddc84 : e > 0.3 ? 0xffd21f : 0xff5a4d);
    }
  }
  /** The card animation (flips up out of the referee's pocket, holds, fades). */
  private updateCards(dt: number) {
    const al = this.match.alpha;
    const at = (a: Agent) => new THREE.Vector3(a.prevPos.x + (a.pos.x - a.prevPos.x) * al, 0, a.prevPos.z + (a.pos.z - a.prevPos.z) * al);
    const c = this.shown; if (!c) return;
    c.t += dt; const t = c.t; c.sprite.visible = true;
    const pop = Math.min(1, t / 0.35); const s = (1 - Math.pow(1 - pop, 3)) * (1 + 0.25 * Math.sin(pop * Math.PI));
    const fade = t > 2.3 ? Math.max(0, 1 - (t - 2.3) / 0.5) : 1;
    c.sprite.scale.set(0.05 * s, 0.069 * s, 1); // (screen-sized: as clear from the broadcast camera as up close)
    c.sprite.material.rotation = (1 - pop) * 1.8 + Math.sin(t * 2.2) * 0.06; // spins up, then a gentle sway in the raised hand
    c.sprite.material.opacity = fade;
    c.sprite.position.copy(at(c.agent)).setY(2.4 + 0.5 * pop);
    if (c.sprite.position.distanceTo(this.stage.camera.position) < 4) c.sprite.visible = false;
    if (fade <= 0) { this.scene.remove(c.sprite); this.shown = null; }
  }

  /** The device is struggling: back to blob shadows (for the rest of the session). */
  private dropShadows() {
    this.stage.lightShadows = false; this.sun.castShadow = false; this.shadowMode = false;
    for (const h of this.humanoids.values()) h.setShadowsReal(false);
  }

  frame(dt: number, time: number) {
    followShadow(this.sun, this.stage.camera);
    const m = this.match; const al = m.alpha;
    if (this.replay) { this.playReplay(dt, time); return; }
    const record = m.time - (this.rec.length ? this.rec[this.rec.length - 1].t : -1) >= 1 / 30 - 1e-4;
    if (record && !this.recAgents.length) this.recAgents = Array.from(this.humanoids.keys());
    const snap: Array<Float32Array | null> = []; const camPos = this.stage.camera.position;
    for (const [a, h] of this.humanoids) {
      const x = a.prevPos.x + (a.pos.x - a.prevPos.x) * al, z = a.prevPos.z + (a.pos.z - a.prevPos.z) * al;
      const ang = lerpAngle(a.prevHeadingAngle, Math.atan2(a.heading.z, a.heading.x), al);
      h.place(x, z, Math.atan2(Math.cos(ang), Math.sin(ang)));
      // (a celebration shot down at pitch level: nobody walks right through the lens)
      h.root.visible = !(this.goalShot > 0 && a !== m.lastScorer && Math.hypot(x - camPos.x, z - camPos.z) < 1.6);
      if (a.motion) h.applyPose(this.pose.lerp(a.motion.prev, a.motion.pose, al));
      const sel = a === m.controlled && m.humanTeam !== null && !this.cinematic && m.phase !== 'goal';
      h.setSelected(sel, m.autopilot ? 0xf7c948 : 0x19f5a4);
      if (record) snap.push(a.motion ? packPose(x, z, ang, this.pose) : null);
    }
    const b = m.ball;
    const bx = b.px + (b.x - b.px) * al, by = b.py + (b.y - b.py) * al, bz = b.pz + (b.z - b.pz) * al;
    if (record) {
      this.rec.push({ t: m.time, ball: new Float32Array([bx, by, bz]), agents: snap });
      while (this.rec.length && this.rec[0].t < m.time - 12) this.rec.shift();
    }
    this.ball.position.set(bx, by, bz);
    // Spin the ball with its real angular velocity.
    const wl = Math.hypot(b.wx, b.wy, b.wz);
    spinBall(this.ball, this.spinAxis.set(wl > 0.01 ? b.wx / wl : 1, wl > 0.01 ? b.wy / wl : 0, wl > 0.01 ? b.wz / wl : 0), wl > 0.01 ? wl : 0, dt);
    this.ballShadow.position.set(bx, 0.034, bz);
    const sh = Math.max(0.3, 1 - (by - b.radius) * 0.25); this.ballShadow.scale.set(sh, sh, 1);
    (this.ballShadow.material as THREE.MeshBasicMaterial).opacity = 0.35 * sh;
    this.updateReticle(dt);
    this.updateTarget(dt, time);
    this.updateCards(dt);
    this.updateTags();

    // Camera: ball-driven broadcast framing, biased toward the direction of play of the team in possession.
    // (a corner waiting to be taken: the box is the picture, not the ball on the quadrant)
    const target = m.corner && m.setPiece?.kind === 'corner' ? this.cornerFocus() : new THREE.Vector3(bx, by, bz);
    const owner = b.owner;
    const playDir = owner ? m.teams[owner.team].attackDir * (owner.isGK ? 0.4 : 1) : 0;
    const lead = new THREE.Vector3(playDir, 0, 0);
    if (m.phase === 'goal') { this.goalCamT += dt; this.wasGoal = true; } else if (this.wasGoal) { this.wasGoal = false; this.goalCamT = 0; this.rig.softBlend(1.4); }
    if (this.goalCamera(dt, time)) { /* the celebration, shot like television: see goalCamera */
    } else if (this.cinematic) this.rig.cinematic(dt, target, new THREE.Vector3(b.vx, 0, b.vz).normalize(), time);
    else if (this.freeKickCamera(dt, target)) { /* third person behind the free-kick taker */ }
    else if (this.cornerCamera(dt, new THREE.Vector3(bx, by, bz))) { /* behind the corner flag, looking across the box */ }
    else { this.rig.endDir = m.teams[m.humanTeam ?? 0].attackDir; this.rig.update(dt, target, lead, time); this.mapBasis = groundBasis(this.stage.camera); }
    // controls follow the camera so left/right/up/down always match the screen
    m.controlBasis = groundBasis(this.stage.camera);
    this.sun.position.set(target.x - 40, 70, target.z - 50); this.sun.target.position.set(target.x, 0, target.z); this.sun.target.updateMatrixWorld();
    { // (the crowd gets to its feet as an attack nears goal)
      const b = m.ball; const d = m.pitch.length / 2 - Math.abs(b.x); const box = m.phase === 'play' && d < 22 && Math.abs(b.z) < m.pitch.width / 2 - 4;
      this.stadium.tension(box ? Math.min(1, (22 - d) / 14) : 0); }
    this.stadium.update(dt, time, this.stage.camera, m);
    this.weather.update(dt, this.stage.camera.position, time);
  }

  /** The celebration, cut like a broadcast: the wide shot as it goes in, then a long lens picking up the scorer's run,
   *  a hard cut to a low close-up in front of him for the finale (sliding in toward the lens, or the leap shot from
   *  below), and a slow orbit round the huddle when his team-mates get to him. Hard cuts between shots, smooth within
   *  them, a touch of hand-held drift on the close ones, and the lens set so the framing holds whatever the distance. */
  private goalShot = -1; private shotT = 0; private shotAnchor = new THREE.Vector3(); private shotDir = new THREE.Vector3(); private shotSide = 1;
  private goalCamera(dt: number, time: number): boolean {
    const m = this.match; const s = m.lastScorer; const c = m.celebration;
    if (m.phase !== 'goal' || !s || !c || c.scorer !== s || this.cinematic) { this.goalShot = -1; return false; }
    const want = this.goalCamT < 1.1 ? 0 : c.stage === 'run' ? 1 : c.stage === 'finale' ? 2 : 3;
    // (every shot holds long enough to read: no flicker of cuts when one stage follows hard on another)
    const shot = this.goalShot > 0 && want > this.goalShot && this.shotT < 0.75 ? this.goalShot : want;
    if (shot === 0) return false; // the broadcast camera, as the net bulges
    const L = m.pitch.length / 2 - 0.6, W = m.pitch.width / 2 - 0.6; const sc = m.pitch.futsal ? 0.8 : 1;
    const cam = this.stage.camera; const portrait = cam.aspect < 1;
    const base = (cam.userData.baseFov as number | undefined) ?? cam.fov;
    // a lens that shows `frame` metres of height at distance d (more in portrait, where the picture is narrow)
    const lens = (d: number, frame: number) => THREE.MathUtils.clamp((2 * Math.atan((frame * (portrait ? 1.5 : 1)) / (2 * d)) * 180) / Math.PI / base, 0.22, 1.1);
    const sp = new THREE.Vector3(s.pos.x, 0, s.pos.z); const face = new THREE.Vector3(c.face.x, 0, c.face.z).normalize();
    const cut = shot !== this.goalShot;
    if (cut) {
      this.goalShot = shot; this.shotT = 0; this.shotSide = Math.random() < 0.5 ? -1 : 1;
      if (shot === 1) {
        // (alongside his run, on the in-field side: he's heading for the corner, so there's no room in front of him)
        const run = new THREE.Vector3(c.spot.x - s.pos.x, 0, c.spot.z - s.pos.z); if (run.lengthSq() < 1) run.set(s.vel.x, 0, s.vel.z); run.normalize();
        const perp = new THREE.Vector3(-run.z, 0, run.x); if (perp.dot(face) < 0) perp.negate();
        this.shotDir.copy(run); this.shotAnchor.copy(perp);
      }
      if (shot === 2) {
        // (sliding: frame where he'll stop, so he comes in toward the lens rather than through it)
        const v = Math.hypot(s.vel.x, s.vel.z); const slide = c.style === 'slide';
        this.shotAnchor.copy(sp); if (slide && v > 1) this.shotAnchor.add(new THREE.Vector3(s.vel.x / v, 0, s.vel.z / v).multiplyScalar(Math.min(9, (v * v) / 8.4)));
      }
      if (shot !== 1) this.shotDir.copy(face);
    }
    this.shotT += dt; const t = this.shotT;
    const pos = new THREE.Vector3(), look = new THREE.Vector3(); let frame = 3, smooth = 0.5;
    if (shot === 1) {
      // the long lens tracking alongside him as he wheels away, a step ahead of him
      pos.copy(sp).addScaledVector(this.shotDir, 3.5 * sc).addScaledVector(this.shotAnchor, 9 * sc).setY(1.7);
      look.set(s.pos.x + s.vel.x * 0.12, 1.05, s.pos.z + s.vel.z * 0.12);
      frame = 3.6; smooth = 0.3;
    } else if (shot === 2) {
      // low, in front of him, pushing in slowly and drifting round
      const slide = c.style === 'slide', leap = c.style === 'leap';
      const a = this.shotSide * 0.38 + this.shotSide * t * 0.07; const d = slide ? 5 - Math.min(1, t / 3) * 0.8 : 4.6 - Math.min(1, t / 3) * 1.1;
      const dir = this.shotDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a);
      const anchor = slide ? this.shotAnchor : sp;
      pos.copy(anchor).addScaledVector(dir, d).setY(slide ? 0.7 : leap ? 0.85 : 1.15);
      look.set(s.pos.x, slide ? 0.85 : leap ? 1.35 : 1.25, s.pos.z);
      frame = slide ? 2.6 : 2.9; smooth = 0.35;
    } else {
      // round the huddle (and wider, with him, as they head back for the restart)
      const back = c.stage === 'back'; const a = this.shotSide * (0.95 + t * 0.12);
      const dir = this.shotDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a);
      pos.copy(sp).addScaledVector(dir, back ? 8.5 : 6.2).setY(back ? 3 : 2.3);
      look.set(s.pos.x, c.style === 'slide' && !back ? 0.8 : 1.05, s.pos.z);
      frame = back ? 5.5 : 4.2; smooth = 0.6;
    }
    pos.x = THREE.MathUtils.clamp(pos.x, -L, L); pos.z = THREE.MathUtils.clamp(pos.z, -W, W);
    // hand-held: the slight, slow drift of a camera on a shoulder
    const hh = shot === 3 ? 0.6 : 1;
    pos.x += Math.sin(time * 1.3) * 0.05 * hh; pos.y += Math.sin(time * 1.7 + 1) * 0.035 * hh; pos.z += Math.cos(time * 1.1) * 0.05 * hh;
    look.x += Math.sin(time * 0.9 + 2) * 0.03 * hh; look.y += Math.sin(time * 1.45) * 0.02 * hh;
    if (cut) this.rig.cutTo(pos, look); else this.rig.moveTo(dt, pos, look, smooth);
    // (the lens follows the real distance, so the framing holds through the push-ins and pans)
    this.rig.setZoom(lens(cam.position.distanceTo(look), frame));
    return true;
  }

  /** Play back the last goal: from a few seconds before it, side-on and following the ball, then (as the shot goes
   *  in) a cut to behind the goal in slow motion. `onEnd` runs when it finishes or is skipped. */
  startReplay(onEnd: () => void): boolean {
    const m = this.match; const goalT = m.lastGoalAt;
    const frames = this.rec.filter((f) => f.t >= goalT - 7 && f.t <= goalT + 1.8);
    if (frames.length < 30 || goalT < 0) return false;
    const t0 = Math.max(frames[0].t, goalT - 6);
    const gf = frames.reduce((a, f) => (Math.abs(f.t - goalT) < Math.abs(a.t - goalT) ? f : a));
    this.replay = { frames, tau: t0, t1: frames[frames.length - 1].t, goalT, side: Math.sign(gf.ball[0]) || 1, shot: -1, onEnd };
    this.reticle.visible = false; this.aimMark.visible = false; this.targetMark.visible = false; this.targetPointer.visible = false; this.cornerCam = null;
    for (const tg of this.tags) tg.sprite.visible = false; if (this.bar) this.bar.bg.visible = this.bar.fill.visible = false; if (this.shown) this.shown.sprite.visible = false;
    return true;
  }
  /** The goal being replayed (or the last one), for a highlight: its frames at REPLAY_FPS, who each recorded player
   *  is ([team, card id]), and the frame the ball went in. Null if there's no goal on the tape. */
  clip(fps: number): { frames: Array<{ t: number; ball: Float32Array; agents: Array<Float32Array | null> }>; players: Array<[0 | 1, string]>; goalFrame: number } | null {
    const goalT = this.replay?.goalT ?? this.match.lastGoalAt; if (goalT < 0) return null;
    const src = this.replay?.frames ?? this.rec.filter((f) => f.t >= goalT - 7 && f.t <= goalT + 1.8); if (src.length < 30) return null;
    // (resampled to an even rate: the tape is drawn frames, a thirtieth of a second apart give or take)
    const frames: Array<{ t: number; ball: Float32Array; agents: Array<Float32Array | null> }> = [];
    for (let t = src[0].t; t <= src[src.length - 1].t + 1e-6; t += 1 / fps) {
      let i = 0; while (i < src.length - 1 && src[i + 1].t <= t) i++;
      frames.push({ t: t - src[0].t, ball: src[i].ball, agents: src[i].agents });
    }
    const goalFrame = Math.min(frames.length - 1, Math.round((goalT - src[0].t) * fps));
    return { frames, players: this.recAgents.map((a) => [a.team as 0 | 1, a.card.id]), goalFrame };
  }
  /** Play a stored highlight (the highlights reel): `players` says which of this match's players each recorded one is
   *  ([team, card id]); anyone not in it stays out of shot. */
  playClip(frames: Array<{ t: number; ball: Float32Array; agents: Array<Float32Array | null> }>, players: Array<[0 | 1, string]>, goalFrame: number, onEnd: () => void) {
    const used = new Set<Agent>();
    this.recAgents = players.map(([team, id]) => { const a = this.match.agents.find((x) => x.team === team && x.card.id === id && !used.has(x)) ?? this.match.agents.find((x) => x.team === team && !used.has(x))!; used.add(a); return a; });
    for (const [a, h] of this.humanoids) if (!used.has(a)) h.root.visible = false;
    const goalT = frames[goalFrame].t;
    this.replay = { frames, tau: Math.max(frames[0].t, goalT - 6), t1: frames[frames.length - 1].t, goalT, side: Math.sign(frames[goalFrame].ball[0]) || 1, shot: -1, onEnd };
    this.reticle.visible = false; this.aimMark.visible = false; this.targetMark.visible = false; this.targetPointer.visible = false; this.cornerCam = null;
    for (const tg of this.tags) tg.sprite.visible = false; if (this.bar) this.bar.bg.visible = this.bar.fill.visible = false; if (this.shown) this.shown.sprite.visible = false;
  }
  /** Where the replay is, from its start (0) to its end (1), and whether the ball is in yet. */
  get replayProgress() { const r = this.replay; return r ? { k: (r.tau - r.frames[0].t) / Math.max(1e-3, r.t1 - r.frames[0].t), scored: r.tau >= r.goalT } : null; }
  /** End the replay now (skipped) and cut back to the match camera. */
  endReplay() {
    const r = this.replay; if (!r) return; this.replay = null;
    for (const h of this.humanoids.values()) h.root.visible = true;
    this.rig.snapBroadcast(new THREE.Vector3(this.match.ball.x, 0.1, this.match.ball.z));
    r.onEnd();
  }
  private playReplay(dt: number, time: number) {
    const r = this.replay!; const m = this.match;
    const rate = r.tau < r.goalT - 1.4 ? 1 : r.tau < r.goalT + 0.6 ? 0.4 : 0.75; // slow motion for the finish
    r.tau += dt * rate;
    if (r.tau >= r.t1) { this.endReplay(); return; }
    const F = r.frames; let i = 0; while (i < F.length - 2 && F[i + 1].t <= r.tau) i++;
    const A = F[i], B = F[i + 1]; const k = THREE.MathUtils.clamp((r.tau - A.t) / Math.max(1e-4, B.t - A.t), 0, 1);
    this.recAgents.forEach((a, j) => {
      const h = this.humanoids.get(a); const pa = A.agents[j], pb = B.agents[j]; if (!h) return;
      if (!pa || !pb) { h.root.visible = false; return; }
      h.root.visible = true;
      const x = pa[0] + (pb[0] - pa[0]) * k, z = pa[1] + (pb[1] - pa[1]) * k, ang = lerpAngle(pa[2], pb[2], k);
      h.place(x, z, Math.atan2(Math.cos(ang), Math.sin(ang)));
      unpackPose(pa, this.poseA); unpackPose(pb, this.poseB); h.applyPose(this.pose.lerp(this.poseA, this.poseB, k));
      h.setSelected(false, 0);
    });
    const bx = A.ball[0] + (B.ball[0] - A.ball[0]) * k, by = A.ball[1] + (B.ball[1] - A.ball[1]) * k, bz = A.ball[2] + (B.ball[2] - A.ball[2]) * k;
    const sp = Math.hypot(B.ball[0] - A.ball[0], B.ball[1] - A.ball[1], B.ball[2] - A.ball[2]) / Math.max(1e-3, B.t - A.t);
    if (sp > 0.3) spinBall(this.ball, this.spinAxis.set(B.ball[2] - A.ball[2], 0, -(B.ball[0] - A.ball[0])).normalize(), (sp * rate) / m.ball.radius, dt);
    this.ball.position.set(bx, by, bz); this.ballShadow.position.set(bx, 0.034, bz);
    this.reticle.visible = false; this.aimMark.visible = false; this.targetMark.visible = false; this.targetPointer.visible = false;
    // cameras: side-on and low, following the ball; then behind the goal for the finish
    const L = m.pitch.length, W = m.pitch.width; const sc = m.pitch.futsal ? 0.55 : 1;
    const ball = new THREE.Vector3(bx, by, bz);
    const shot = r.tau < r.goalT - 1.5 ? 0 : 1;
    let cam: THREE.Vector3, look: THREE.Vector3;
    if (shot === 0) { cam = new THREE.Vector3(bx - r.side * 9 * sc, 5.5 * sc + 1.5, Math.max(-W / 2 - 6, bz - 15 * sc)); look = ball.clone().setY(Math.max(0.6, by * 0.6)); }
    else { cam = new THREE.Vector3(r.side * (L / 2 + 10 * sc), 3.6 * sc + 1, THREE.MathUtils.clamp(bz * 0.35 + 3 * sc, -W / 2, W / 2)); look = ball.clone().setY(Math.max(0.8, by)); }
    if (shot !== r.shot) { r.shot = shot; this.rig.cutTo(cam, look); this.rig.setZoom(shot === 1 ? 0.7 : 0.8); }
    this.rig.moveTo(dt, cam, look, 0.25, shot === 1 ? 0.7 : 0.8);
    m.controlBasis = groundBasis(this.stage.camera);
    this.stadium.update(dt, time, this.stage.camera);
    this.weather.update(dt, this.stage.camera.position, time);
  }

  /** FIFA-style free kick: the camera cuts to just behind the ball, over the taker's shoulder, looking at goal (or the way
   *  he's facing for one that can only be played in), and stays on the strike for a moment before blending back. The
   *  human's aim shows as a marker on the goal. Returns false when the broadcast camera should run. */
  private freeKickCamera(dt: number, ball: THREE.Vector3): boolean {
    const m = this.match; const lf = m.lastFreeKick;
    // a penalty is framed like a direct free kick (behind the taker, looking at goal, the aim on the goal)
    const pen = m.penalty && m.penalty.stage !== 'struck' ? m.penalty : null;
    if (pen && m.setPiece?.kind === 'penalty' && this.penFk?.src !== pen) this.penFk = { src: pen, fk: { team: pen.team, pos: { ...m.setPiece.pos }, direct: true, aim: pen.aim, dir: { x: m.teams[pen.team].attackDir, z: 0 }, taker: pen.taker } };
    const fk = m.freeKick ?? (pen && this.penFk?.src === pen ? this.penFk.fk : null);
    const mine = (t: number) => m.humanTeam === t;
    const live = fk && m.humanTeam !== null && (fk.direct || mine(fk.team)) && (m.phase === 'restart' || m.phase === 'play') ? fk : null;
    const follow = !live && this.fkCam && lf && m.time - lf.at < 0.8 && m.phase === 'play';
    const human = live && live.taker === m.controlled && !m.autopilot;
    this.aimMark.visible = !!(human && live.direct);
    if (!live && !follow) {
      if (this.fkCam) { this.fkCam = null; this.rig.softBlend(1.4); }
      return false;
    }
    const L = m.pitch.length; const pos = live ? live.pos : lf!.pos; const team = live ? live.team : lf!.team;
    const gx = m.teams[team].attackDir * L / 2;
    const direct = live ? live.direct : lf!.direct;
    const fwd = direct ? new THREE.Vector3(gx - pos.x, 0, -pos.z).normalize() : new THREE.Vector3((live ? live.dir : lf!.dir).x, 0, (live ? live.dir : lf!.dir).z).normalize();
    const side = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const futsal = m.pitch.futsal;
    // over the shoulder on the side away from the taker's run-up, so he doesn't block the goal
    const tk = live && this.fkCam !== live ? live.taker.pos : null; if (tk) this.fkSide = 0; const lat = tk ? (tk.x - pos.x) * side.x + (tk.z - pos.z) * side.z : 0;
    const cam = new THREE.Vector3(pos.x, 0, pos.z).addScaledVector(fwd, futsal ? -4.5 : -6.2).addScaledVector(side, this.fkSide || (this.fkSide = lat > 0.2 ? -1.1 : 1.1)).setY(futsal ? 2.1 : 2.6);
    const look = direct ? new THREE.Vector3(gx, 1.0, (live ? live.aim.z : 0) * 0.35) : new THREE.Vector3(pos.x, 0.3, pos.z).addScaledVector(fwd, 22);
    if (follow) look.lerp(ball, 0.5); // after the strike: follow the ball
    if (live && this.fkCam !== live) { this.fkCam = live; this.rig.cutTo(cam, look); } // a new free kick: cut to it
    this.rig.moveTo(dt, cam, look, follow ? 0.45 : 0.3, direct ? 0.74 : 1);
    if (human && live.direct) {
      this.aimMark.position.set(gx + Math.sign(gx) * 0.05, live.aim.y, live.aim.z);
      this.aimMark.lookAt(this.stage.camera.position);
    }
    return true;
  }

  /** The middle of the picture at a corner: the near half of the penalty area (so the goal, the box and the taker's
   *  side of it are all in shot). */
  private cornerFocus(): THREE.Vector3 {
    const m = this.match; const b = m.ball; const { length: L, width: W, futsal } = m.pitch;
    return new THREE.Vector3(Math.sign(b.x || 1) * (L / 2 - (futsal ? 5 : 10)), 0.1, Math.sign(b.z || 1) * W * (futsal ? 0.12 : 0.16));
  }
  /** The corner camera (FIFA style), for a corner you take or defend: it cuts to a high seat behind the corner flag,
   *  looking across the goalmouth with the whole box in shot - the taker in the foreground, the marker for where the
   *  cross will land in the middle. The moment the corner is taken it blends smoothly back to the match camera you
   *  picked, so you can see the box and go after the cross with your runner. Returns false when the match camera
   *  should run. */
  private cornerCamera(dt: number, ball: THREE.Vector3): boolean {
    const m = this.match; const c = m.corner; const sp = m.setPiece;
    const pending = c && sp?.kind === 'corner' && m.humanTeam !== null && (m.phase === 'restart' || m.phase === 'play') ? c : null;
    if (pending && this.cornerCam?.plan !== pending) {
      const { length: L, width: W, futsal } = m.pitch; const k = futsal ? 0.42 : 1;
      const dx = Math.sign(sp!.pos.x) || 1, dz = Math.sign(sp!.pos.z) || 1; const gx = dx * L / 2;
      // (in the gap behind the touchline - over the front rows on the big pitch - and a little infield of the goal line)
      const cam = new THREE.Vector3(gx - dx * 3.5 * k, futsal ? 4.2 : 7, dz * (W / 2 + (futsal ? 5.5 : 14)));
      const look = new THREE.Vector3(gx - dx * 10.5 * k, 0.5, dz * W * 0.08);
      this.cornerCam = { plan: pending, taker: pending.taker, cam, look };
      this.rig.cutTo(cam, look);
    }
    const cc = this.cornerCam; if (!cc) return false;
    // taken: straight back to the match camera (swinging round the box) to play the other end of it
    if (!pending || this.cinematic) { this.cornerCam = null; if (!this.cinematic) this.rig.arcBack(1.3); return false; }
    const look = cc.look.clone();
    // lean a little toward where it's being aimed (the marker never leaves the picture)
    if (m.controlled === pending.taker && !m.autopilot) { look.x += (pending.aim.x - pending.home.x) * 0.25; look.z += (pending.aim.z - pending.home.z) * 0.12; }
    this.rig.moveTo(dt, cc.cam, look, 0.3, m.pitch.futsal ? 0.95 : 0.7);
    return true;
  }
  /** The gold set-piece target on the grass. At a corner you're taking: where the cross will land (it follows the
   *  stick and springs back to the penalty spot). At your throw-in: under the team-mate it's going to. */
  private updateTarget(dt: number, time: number) {
    const m = this.match; const me = m.controlled; const sp = m.setPiece; const al = m.alpha;
    let at: { x: number; z: number } | null = null; let size = 2.2; let high = 2.35;
    if (sp && me && sp.taker === me && !m.autopilot && m.humanTeam !== null && (m.phase === 'restart' || m.phase === 'play') && !this.cinematic) {
      if (sp.kind === 'corner' && m.corner?.taker === me) { at = m.corner.aim; size = m.pitch.futsal ? 2.2 : 3.4; }
      else if (sp.kind === 'throw' && m.throwPlan?.target) { const t = m.throwPlan.target; at = { x: t.prevPos.x + (t.pos.x - t.prevPos.x) * al, z: t.prevPos.z + (t.pos.z - t.prevPos.z) * al }; size = 2.0; high = 2.25; }
    }
    const want = at ? 1 : 0; this.targetAlpha += (want - this.targetAlpha) * Math.min(1, dt * (want ? 14 : 9));
    if (at) {
      const s = size * (1 + 0.06 * Math.sin(time * 6)); this.targetMark.position.set(at.x, 0.04, at.z); this.targetMark.scale.set(s, s, 1);
      this.targetPointer.position.set(at.x, high + 0.12 * Math.sin(time * 5), at.z); // (bobbing over the spot, clear of the heads)
    }
    (this.targetMark.material as THREE.MeshBasicMaterial).opacity = this.targetAlpha * 0.95; this.targetMark.visible = this.targetAlpha > 0.02;
    this.targetPointer.material.opacity = this.targetAlpha; this.targetPointer.visible = this.targetAlpha > 0.02;
  }

  /** Where (and how soon) a ball in the air will land, from a full simulation of its flight; the marker glides to
   *  it (snapping only for a new kick) and grows as the ball comes down. */
  private updateReticle(dt: number) {
    const m = this.match; const b = m.ball;
    let land = !b.owner && !b.held && m.phase === 'play' && (b.y > 0.7 || b.vy > 2.5) ? m.landing() : null;
    // a ball that has gone high is marked until it comes down (skimming balls don't need it)
    if (land && land.apex >= 1.4) this.highBall = b.lastTouchTime;
    if (land && this.highBall !== b.lastTouchTime) land = null;
    const want = land ? 1 : 0;
    this.reticleAlpha += (want - this.reticleAlpha) * Math.min(1, dt * (want ? 10 : 6));
    if (land) {
      const p = this.reticle.position; const fresh = this.reticleKey !== b.lastTouchTime || this.reticleAlpha < 0.05;
      const jump = Math.hypot(land.x - p.x, land.z - p.z);
      if (fresh || jump > 6) { p.x = land.x; p.z = land.z; } else { const k = 1 - Math.exp(-dt * 14); p.x += (land.x - p.x) * k; p.z += (land.z - p.z) * k; }
      this.reticleKey = b.lastTouchTime;
      const s = 1.3 + 1.0 * (1 - Math.min(1, land.t / 1.8)); // smaller while the ball is high and far off, growing as it drops
      this.reticleScale += (s - this.reticleScale) * Math.min(1, dt * 10);
      this.reticle.scale.set(this.reticleScale, this.reticleScale, 1);
    }
    (this.reticle.material as THREE.MeshBasicMaterial).opacity = this.reticleAlpha * 0.85; this.reticle.visible = this.reticleAlpha > 0.02;
  }

  private gkKit!: Array<ReturnType<typeof keeperKit>>; private shadowMode: boolean | 'light' = false;
  private addFigure(ag: Agent) {
    const t = this.match.teams[ag.team]; const kit = ag.isGK ? this.gkKit[t.index] : t.setup.kit;
    const hum = new Humanoid(ag.card, kit, ag.isGK ? `${t.setup.kitKey}:gk` : t.setup.kitKey, ag.isGK);
    hum.setShadowsReal(!!this.shadowMode, this.shadowMode === 'light');
    this.scene.add(hum.root); this.humanoids.set(ag, hum); return hum;
  }
  /** A substitution: the player in this place is someone else now (his own body, head and shirt name and number). */
  refreshFigure(ag: Agent) {
    const old = this.humanoids.get(ag); if (!old) return;
    const hum = this.addFigure(ag); hum.root.position.copy(old.root.position); hum.root.rotation.copy(old.root.rotation); hum.root.visible = old.root.visible;
    this.scene.remove(old.root); // (its geometry and materials are shared with the other players: nothing to free)
  }
  dispose() {
    this.stage.onStruggle = null;
    this.scene.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) { mesh.geometry?.dispose(); } });
  }
}
