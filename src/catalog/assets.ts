import * as THREE from 'three';
import { TEAMS, ALL_TEAMS, TEAM_BY_ID, rosterOf, startingXI, type Kit, type KitPattern, type Team } from '@shared/teams';
import type { PlayerCard } from '@shared/types';
import { Humanoid, juggleBallHeight, setHumanoidQuality, BONE_NAMES, SKIN } from '../render/humanoid';
import { makeBallMesh, reticleTexture, cardTexture, nameTagTexture, aimTexture, nameTagText, targetTexture, pointerTexture } from '../render/matchView';
import { Stadium } from '../render/stadium';
import { HEADS, headFor } from '../render/models';
import { Turf } from '../render/turf';
import type { MarkKind } from '../render/marks';
import { pitchTexture, keeperKit, shirtWrapTexture, KEEPER_COLORS } from '../render/kits';
import { rollerzBoard, ROLLERZ } from '../render/ads';
import { WeatherFx } from '../render/weather';
import { makeLighting } from '../render/scene';
import { Showcase } from '../render/showcase';
import { Body, PARENT, BONES } from '../game/skeleton';
import { PITCH_11, PITCH_FUTSAL, CAGE_BOARD, CAGE_GAP, CAGE_HEIGHT, type PitchSpec } from '../game/pitch';
import { crestSvg } from '../ui/crest';

export const CATEGORIES = ['Players', 'Kits', 'Teams', 'Ball', 'Stadium', 'Pitch', 'Markers & HUD', 'Weather & lighting', 'Audio'] as const;
export type Category = (typeof CATEGORIES)[number];
export const KINDS = ['mesh', 'instanced mesh', 'texture', 'sprite', 'particles', 'custom shader', 'rig', 'lights', 'animated', 'audio'] as const;
export type Kind = (typeof KINDS)[number];
export const MODES = ['11-a-side', 'futsal', 'free kicks', 'menus'] as const;
export type Mode = (typeof MODES)[number];

export interface Option { key: string; label: string; values: Array<{ value: string; label: string }>; default?: string; }
export interface Built {
  object: THREE.Object3D;
  /** studio: neutral lights (and a floor unless `floor` is false). day / night: the match lighting. own: the asset lights itself. */
  env: 'studio' | 'day' | 'night' | 'own';
  background?: number; floor?: boolean | number;
  update?: (dt: number, t: number, camera: THREE.PerspectiveCamera) => void;
  bounds?: THREE.Box3; view?: [number, number, number]; zoom?: number;
  extraTextures?: Array<{ label: string; texture: THREE.Texture }>;
}
export interface Table { title: string; head: string[]; rows: string[][]; note?: string; }
export interface AssetDef {
  id: string; name: string; category: Category; kinds: Kind[]; modes: Mode[];
  summary: string; description: string[]; facts: Array<[string, string]>; reskin: string[];
  source: Array<{ file: string; find: string; label: string; lines?: number }>;
  tags: string[]; swatches?: Array<{ label: string; color: string }>; tables?: Table[]; html?: string;
  options?: Option[]; build: (o: Record<string, string>) => Built;
}

// ---------------------------------------------------------------- helpers
const yes = (v: string | undefined) => v === 'on' || v === 'yes' || v === 'true';
const teamOptions = (): Option => ({ key: 'team', label: 'Team', values: TEAMS.map((t) => ({ value: t.id, label: t.name })) });
const vals = (...v: Array<string | [string, string]>) => v.map((x) => (typeof x === 'string' ? { value: x, label: x } : { value: x[0], label: x[1] }));
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
const m2 = (n: number) => (Math.round(n * 100) / 100).toString();

/** A card off a team's first eleven (a striker or the goalkeeper), with any of its looks swapped. */
function cardOf(teamId: string, keeper = false, look: Partial<PlayerCard['look']> = {}, number?: number): PlayerCard {
  const xi = startingXI(rosterOf(teamId)); const c = xi.find((p) => (keeper ? p.position === 'GK' : p.position === 'ST')) ?? xi[keeper ? 0 : 9];
  return { ...c, look: { ...c.look, ...look }, number: number ?? c.number };
}
let serial = 0;
function figure(card: PlayerCard, kit: Kit, keeper = false, realShadows = true): Humanoid {
  const h = new Humanoid(card, kit, `catalog:${serial++}`, keeper); h.setShadowsReal(realShadows); return h;
}
type Pose = 'idle' | 'ready' | 'run' | 'juggle' | 'kick' | 'dive' | 'plane' | 'pump' | 'slide' | 'leap';
const CELEBRATION: Record<string, number> = { plane: 0, pump: 1, slide: 2, leap: 3 };
/** Drive a figure the way the menus and free kicks do (the game's own motion system), plus the ball it plays with. */
function drive(group: THREE.Group, h: Humanoid, pose: Pose): { update: (dt: number, t: number) => void; bounds?: THREE.Box3 } {
  const ball = pose === 'juggle' || pose === 'kick' ? makeBallMesh() : null; if (ball) group.add(ball);
  const settle = (prm: Parameters<Humanoid['puppetUpdate']>[1]) => { for (let i = 0; i < 40; i++) h.puppetUpdate(1 / 60, prm); };
  switch (pose) {
    case 'run': {
      const R = 2.4, w = 2.2;
      const place = (t: number) => { h.root.position.set(Math.sin(t * w) * R, 0, Math.cos(t * w) * R); h.root.rotation.y = t * w + Math.PI / 2; };
      place(0); for (let i = 0; i < 60; i++) { place(i / 60); h.puppetUpdate(1 / 60, { state: 'run' }); }
      return { update: (dt, t) => { place(t + 1); h.puppetUpdate(dt, { state: 'run' }); }, bounds: box(-3, 0, -3, 3, 1.95, 3) };
    }
    case 'juggle': return { update: (dt, t) => { h.puppetUpdate(dt, { state: 'juggle', time: t }); ball!.position.set(0, juggleBallHeight(t) * h.scale, 0.36); ball!.rotation.x += dt * 6; }, bounds: box(-0.6, 0, -0.5, 0.6, 1.95, 0.8) };
    case 'kick': {
      const at = { x: -0.16, y: 0.11, z: 0.62 }; settle({ state: 'idle', ball: at });
      return { update: (dt, t) => {
        const u = t % 2.4;
        if (u > 0.5 && u < 1.1) h.puppetUpdate(dt, { state: 'kick', t: u - 0.5, duration: 0.6, strike: 0.17, contact: at, dir: { x: 0, z: 1 }, kind: 'shoot', side: 'R', ball: at });
        else h.puppetUpdate(dt, { state: 'idle', ball: at });
        const f = u - 0.67; ball!.position.set(at.x, f > 0 && f < 0.9 ? at.y + f * 2.2 - f * f * 2.2 : at.y, f > 0 && f < 0.9 ? at.z + f * 16 : at.z); ball!.visible = !(f > 0.9);
      }, bounds: box(-0.8, 0, -0.6, 0.8, 1.95, 1.6) };
    }
    case 'dive': {
      settle({ state: 'keeperReady' });
      return { update: (dt, t) => {
        const u = t % 2.6; const side = Math.floor(t / 2.6) % 2 ? -1 : 1;
        if (u > 0.6 && u < 1.85) h.puppetUpdate(dt, { state: 'dive', t: u - 0.6, duration: 1.25, diveSide: side, hands: { x: side * 2, y: 1.3, z: 0.3 } });
        else h.puppetUpdate(dt, { state: 'keeperReady' });
      }, bounds: box(-2.2, 0, -0.8, 2.2, 2.2, 0.9) };
    }
    case 'plane': case 'pump': case 'slide': case 'leap': { const style = CELEBRATION[pose]; settle({ state: 'celebrate', t: 1, style }); return { update: (dt, t) => h.puppetUpdate(dt, { state: 'celebrate', t: 1 + t, style }), bounds: box(-1, 0, -1, 1, 2.3, 1) }; }
    case 'ready': settle({ state: 'keeperReady' }); return { update: (dt) => h.puppetUpdate(dt, { state: 'keeperReady' }) };
    default: settle({ state: 'idle' }); return { update: (dt) => h.puppetUpdate(dt, { state: 'idle' }) };
  }
}
/** Figures standing in a row, each idling. */
function lineup(figs: Humanoid[], gap = 0.95): Built {
  const g = new THREE.Group(); const ups: Array<(dt: number, t: number) => void> = [];
  figs.forEach((h, i) => { h.root.position.x = (i - (figs.length - 1) / 2) * gap; g.add(h.root); ups.push(drive(g, h, h.keeper ? 'ready' : 'idle').update); });
  const half = ((figs.length - 1) * gap) / 2 + (figs.some((h) => h.keeper) ? 0.95 : 0.55);
  return { object: g, env: 'studio', update: (dt, t) => ups.forEach((u) => u(dt, t)), view: [0.25, 0.22, 1], bounds: box(-half, 0, -0.4, half, 2.04, 0.4) };
}
/** Lift the objects with one of these names out of a built stadium (so the catalog shows the game's own geometry). */
function pieces(st: Stadium, names: string[], limit = Infinity): THREE.Group {
  const out = new THREE.Group(); const found: THREE.Object3D[] = [];
  st.group.traverse((o) => { if (names.includes(o.name) && !found.some((f) => { let p: THREE.Object3D | null = o.parent; while (p) { if (p === f) return true; p = p.parent; } return false; })) found.push(o); });
  st.group.updateMatrixWorld(true);
  for (const o of found.slice(0, limit)) { o.updateMatrixWorld(true); const w = o.matrixWorld.clone(); o.removeFromParent(); w.decompose(o.position, o.quaternion, o.scale); out.add(o); }
  return out;
}
/** The match's grey ground under a lifted-out piece of the stadium, so it doesn't float in the sky. */
function backdrop(g: THREE.Group, spec: PitchSpec): THREE.Group {
  const d = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshLambertMaterial({ color: 0x5c6670 })); d.name = '(preview ground)'; d.userData.helper = true; d.rotation.x = -Math.PI / 2; d.position.y = -0.05; d.receiveShadow = true; g.add(d);
  const p = new THREE.Mesh(new THREE.PlaneGeometry(spec.length, spec.width), new THREE.MeshLambertMaterial({ color: spec.futsal ? 0x2b6cb0 : 0x2f8f3f })); p.name = '(preview pitch)'; p.userData.helper = true; p.rotation.x = -Math.PI / 2; g.add(p);
  return g;
}
const around = (spec: PitchSpec, h: number) => box(-spec.length / 2 - 24, 0, -spec.width / 2 - 26, spec.length / 2 + 24, h, spec.width / 2 + 22);
const flat = (tex: THREE.Texture, w: number, h: number, opts: Partial<THREE.MeshBasicMaterialParameters> = {}) => new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, ...opts }));
const kitSwatches = (k: Kit, label: string) => [{ label: `${label} shirt`, color: k.primary }, { label: `${label} trim`, color: k.secondary }, { label: `${label} shorts`, color: k.shorts }, { label: `${label} socks`, color: k.socks }];
const HOME = 'lon-royals', AWAY = 'mad-blancos';
const PATTERNS: KitPattern[] = ['solid', 'stripes', 'hoops', 'sash', 'halves', 'pinstripe', 'chevron'];

const SRC = {
  humanoid: { file: 'src/render/humanoid.ts', find: 'export class Humanoid', label: 'Humanoid: every body part, in order', lines: 70 },
  skeleton: { file: 'src/game/skeleton.ts', find: 'export const B = {', label: 'Bones, proportions and colliders', lines: 55 },
  kitPattern: { file: 'src/render/kits.ts', find: 'export function drawPattern', label: 'Kit patterns', lines: 18 },
  shirtWrap: { file: 'src/render/kits.ts', find: 'export function shirtWrapTexture', label: 'Shirt texture (name, number, crest patch)', lines: 20 },
  keeperKit: { file: 'src/render/kits.ts', find: 'export const KEEPER_COLORS', label: 'Goalkeeper colours', lines: 8 },
  teams: { file: 'shared/teams.ts', find: 'export const TEAMS', label: 'Team records (kits, crest, stadium)', lines: 8 },
  ball: { file: 'src/render/matchView.ts', find: 'export function ballTexture', label: 'Ball texture and mesh', lines: 34 },
  stadium: { file: 'src/render/stadium.ts', find: 'export class Stadium', label: 'Stadium', lines: 40 },
  goal: { file: 'src/render/stadium.ts', find: 'private buildGoal', label: 'Goal frame and net', lines: 19 },
  stands: { file: 'src/render/stadium.ts', find: 'private buildStands', label: 'Stands, roof and crowd', lines: 58 },
  boards: { file: 'src/render/stadium.ts', find: 'private buildAdBoards', label: 'Perimeter boards', lines: 30 },
  ads: { file: 'src/render/ads.ts', find: 'export function rollerzBoard', label: 'Rollerz board art', lines: 16 },
  floods: { file: 'src/render/stadium.ts', find: 'private buildFloodlights', label: 'Floodlights', lines: 13 },
  turf: { file: 'src/render/turf.ts', find: 'export class Turf', label: 'Turf (surface, blades, trails)', lines: 60 },
  pitchTex: { file: 'src/render/kits.ts', find: 'export function pitchTexture', label: 'Pitch paint: stripes, wear and markings', lines: 40 },
  reticle: { file: 'src/render/matchView.ts', find: 'export function reticleTexture', label: 'Landing marker texture', lines: 10 },
  cards: { file: 'src/render/matchView.ts', find: 'export function cardTexture', label: 'Card texture', lines: 11 },
  tags: { file: 'src/render/matchView.ts', find: 'export function nameTagTexture', label: 'Name tag texture', lines: 16 },
  aim: { file: 'src/render/matchView.ts', find: 'export function aimTexture', label: 'Aim marker texture', lines: 10 },
  target: { file: 'src/render/matchView.ts', find: 'export function targetTexture', label: 'Set-piece target and pointer textures', lines: 18 },
  targetUse: { file: 'src/render/matchView.ts', find: 'private updateTarget', label: 'Where the target is placed (corners, throw-ins)', lines: 40 },
  view: { file: 'src/render/matchView.ts', find: 'constructor(private stage: Stage, public match: Match, night: boolean)', label: 'Match scene set-up (weather tints, markers)', lines: 40 },
  weather: { file: 'src/render/weather.ts', find: 'export class WeatherFx', label: 'Rain and snow', lines: 26 },
  lighting: { file: 'src/render/scene.ts', find: 'export function makeLighting', label: 'Match lighting', lines: 22 },
  showcase: { file: 'src/render/showcase.ts', find: 'export class Showcase', label: 'Menu stage', lines: 24 },
  fk: { file: 'src/freekick/freekick.ts', find: 'this.aimMarker = new THREE.Mesh', label: 'Free-kick mode markers', lines: 3 },
} as const;

const NO_FILES = 'Nothing is loaded from a model or image file: the geometry and textures are generated in code when the scene is built. Reskinning means changing that code, or swapping it for a loader that returns the same shape of object.';

// ---------------------------------------------------------------- the catalog
function playerAsset(keeper: boolean): AssetDef {
  const b = new Body(1, 1);
  return {
    id: keeper ? 'goalkeeper' : 'outfield-player', name: keeper ? 'Goalkeeper' : 'Outfield player', category: 'Players', kinds: ['mesh', 'rig', 'animated', 'texture'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: keeper ? 'The modelled goalkeeper: long sleeves and gloves, skinned to the 22-bone skeleton, in a keeper-coloured kit.' : 'The modelled footballer: one skinned body on the 22-bone skeleton, the team kit painted on, and one of six heads.',
    description: [
      'Every player in the game is one class, Humanoid, on the shared skeleton. The body is a modelled mesh (public/models: body-outfield or body-goalkeeper) skinned to the game’s own 22 bones, so the simulation animates it directly; the head is one of six modelled heads, carried by the head bone. Each comes in a lighter version for low quality.',
      'The kit is painted on in the shader: where the model’s texture is white kit, it takes the team’s colours by the bones each vertex follows (torso: the game’s shirt wrap texture with name and number; arms: sleeves; hips and thighs: shorts; shins: socks; the keeper’s hands: gloves in the kit’s trim colour). Bare skin on the body is tinted to the head’s tone.',
      'The head is picked by the card’s skin tone (light to dark), varied by hair style and shirt number among the heads of that tone. If the models can’t be loaded the figure falls back to the procedural one (primitives, one mesh per body part).',
      keeper ? 'The goalkeeper uses its own body model (long sleeves, gloves) and a solid keeper colour chosen to clash with neither side.' : 'Height (1.72–1.94 m) scales the whole figure; build (0.9–1.1) widens the hips, shoulders, torso and thighs only. Skin, hair style, hair colour and boots come from the card’s look.',
      'Poses come from the game’s procedural motion system (no animation clips): the simulation computes bone rotations every frame and the figure copies them. Use the Pose control in the viewer to see the same system the menus and free kicks use.',
    ],
    facts: [
      ['Height', '1.72–1.94 m (card look.height); the reference figure is 1.80 m'], ['Build', '0.90–1.10 (card look.build)'], ['Bones', `${BONES} (see Skeleton and hit volumes)`],
      ['Meshes', 'One skinned body + one head + blob shadow + selection ring (the procedural fallback: 35–36 rigid parts)'],
      ['Files', keeper ? 'public/models/body-goalkeeper.json (glTF; low quality: -lo), plus a head' : 'public/models/body-outfield.json (glTF; low quality: -lo), plus a head-*.json'],
      ['Shading', 'High quality: MeshStandardMaterial, roughness 0.72, metalness 0. Low quality (phones): MeshLambertMaterial and the lighter models'],
      ['Textures', 'The model’s own texture (body and head), plus the shirt wrap texture per player (name + number) read by the kit shader'],
      ['Shadows', 'High quality: real shadow maps. Low quality: a flat blob (circle r 0.42 m, 32% black)'],
      ['Facing', '+Z forward, +Y up; "L" is the player’s own left (+X)'],
    ],
    reskin: [
      NO_FILES,
      'The models are glTF binaries (meshopt-compressed) listed in public/models/manifest.json, with the body’s joint positions. Vertices are skinned to bone indices in the game’s own order (pelvis 0 … toeR 21); the game writes one quaternion per bone plus a pelvis position every frame via Humanoid.applyPose.',
      'Proportions are gameplay: the skeleton takes its proportions from the outfield model’s joints (src/game/modelJoints.ts), and ball contacts, tackles and saves are tested against capsule hit volumes on the same bones (Body.colliders). A new body with different proportions means regenerating those joints, which changes how the game plays.',
      'Colours are parameters, not art: the kit is painted from the team record (only what’s white in the model’s texture is recoloured). A reskin that needs per-team art should key off kit.primary / secondary / pattern.',
      'The shirt texture wraps a cylinder: u = 0 is the chest, u = 0.5 the back. See Shirt wrap texture for the layout.',
    ],
    source: [SRC.humanoid, SRC.skeleton, SRC.shirtWrap, ...(keeper ? [SRC.keeperKit] : [])],
    tags: ['character', 'humanoid', 'body', 'kit', keeper ? 'gloves' : 'boots', keeper ? 'keeper' : 'striker', 'skinned', 'model'],
    tables: [{ title: 'Limb lengths (× height / 1.8)', head: ['Segment', 'Metres at 1.80 m'], rows: [['Pelvis height', m2(b.pelvisHeight)], ['Thigh', m2(b.thigh)], ['Shin', m2(b.shin)], ['Ankle height', m2(b.ankleHeight)], ['Upper arm', m2(b.upperArm)], ['Forearm', m2(b.foreArm)], ['Hip half-width', m2(b.hipHalf)]] }],
    options: [
      teamOptions(), { key: 'kit', label: 'Kit', values: keeper ? vals(['auto', 'Keeper (auto colour)'], ...KEEPER_COLORS.map((c, i): [string, string] => [String(i), `Keeper ${c}`])) : vals(['home', 'Home'], ['away', 'Away']) },
      { key: 'pose', label: 'Pose', values: keeper ? vals(['ready', 'Ready stance'], ['dive', 'Dive (left, right)'], ['idle', 'Idle'], ['run', 'Run']) : vals(['idle', 'Idle'], ['run', 'Run'], ['juggle', 'Juggle'], ['kick', 'Shot'], ['plane', 'Celebration: plane'], ['pump', 'Celebration: fist pump'], ['slide', 'Celebration: knee slide'], ['leap', 'Celebration: leap']) },
      { key: 'head', label: 'Head', default: 'quiff-tan', values: HEADS.map((h) => ({ value: h, label: h })) },
      { key: 'height', label: 'Height', values: vals(['1.82', '1.82 m'], ['1.72', '1.72 m (shortest)'], ['1.94', '1.94 m (tallest)']) },
      { key: 'build', label: 'Build', values: vals(['1', '1.00'], ['0.9', '0.90 (slight)'], ['1.1', '1.10 (heavy)']) },
      { key: 'shading', label: 'Shading', values: vals(['high', 'High (PBR)'], ['low', 'Low (Lambert)']) },
    ],
    build: (o) => {
      const team = TEAM_BY_ID[o.team] ?? TEAM_BY_ID[HOME]; const k = headCard(o.head ?? 'quiff-tan');
      const card = cardOf(team.id, keeper, { skin: k.skin, hair: k.hair, hairColor: 1, height: +(o.height ?? 1.82), build: +(o.build ?? 1) }, k.number);
      let kit: Kit = o.kit === 'away' ? team.away : team.home;
      if (keeper) { kit = keeperKit(team.home, team.away); if (o.kit && o.kit !== 'auto') kit = { ...kit, primary: KEEPER_COLORS[+o.kit], socks: KEEPER_COLORS[+o.kit] }; }
      setHumanoidQuality(o.shading !== 'low'); const h = figure(card, kit, keeper); setHumanoidQuality(true);
      const g = new THREE.Group(); g.add(h.root); const d = drive(g, h, (o.pose ?? (keeper ? 'ready' : 'idle')) as Pose);
      return { object: g, env: 'studio', update: d.update, bounds: d.bounds ?? box(-0.55, 0, -0.4, 0.55, 1.95, 0.4), view: [0.45, 0.2, 1] };
    },
  };
}

function rigAsset(): AssetDef {
  const b = new Body(1, 1);
  return {
    id: 'skeleton', name: 'Skeleton and hit volumes', category: 'Players', kinds: ['rig'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: 'The 22-bone rig every figure is drawn on, and the 16 capsule volumes the ball and tackles are tested against.',
    description: [
      'Bones are plain transforms in a fixed hierarchy; a pose is 22 local rotations plus the pelvis position. Offsets below are for the 1.80 m reference figure: multiply by height / 1.8 (and x by build where noted in the code).',
      'The translucent capsules are the gameplay hit volumes. First touches, shots, blocks, saves and fouls are resolved against these, on the animated pose, not against the drawn meshes.',
    ],
    facts: [['Bones', String(BONES)], ['Hit volumes', `${b.colliders.length} capsules`], ['Root', 'pelvis, 1.00 × h above the ground at rest'], ['Axes', '+Y up, +Z forward, L = +X'], ['Pose data', '22 quaternions + pelvis vector (Pose in skeleton.ts)']],
    reskin: [
      'A replacement character must expose these 22 bones by name with the same parenting. Bone names are set on the scene graph (pelvis, spine1, … toeR), so a loader can match on them.',
      'Rest pose: arms hang straight down (not a T-pose), legs straight, feet pointing +Z. Bind a skinned mesh in this pose or bake the offset.',
      'Do not change limb lengths or collider radii for looks: they are what makes foot-to-ball contact line up. If a reskin needs different proportions, Body is the single place to change them.',
    ],
    source: [SRC.skeleton, { file: 'src/render/humanoid.ts', find: 'applyPose(p: Pose)', label: 'How a pose is applied to the figure', lines: 5 }],
    tags: ['bones', 'rig', 'colliders', 'capsules', 'hierarchy', 'pose', 'animation'],
    tables: [
      { title: 'Bones', head: ['#', 'Name', 'Parent', 'Rest offset from parent (m, at 1.80 m)'], rows: BONE_NAMES.map((n, i) => [String(i), n, PARENT[i] < 0 ? '(root)' : BONE_NAMES[PARENT[i]], `${m2(b.offsets[i].x)}, ${m2(b.offsets[i].y)}, ${m2(b.offsets[i].z)}`]) },
      { title: 'Hit volumes (capsules)', head: ['Bone', 'Part', 'Radius (m)', 'Length (m)'], rows: b.colliders.map((c) => [BONE_NAMES[c.bone], c.part + (c.side ? ` ${c.side}` : ''), m2(c.r), m2(Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]))]) },
    ],
    options: [{ key: 'volumes', label: 'Hit volumes', values: vals(['on', 'Shown'], ['off', 'Hidden']) }, { key: 'body', label: 'Body', values: vals(['ghost', 'Ghosted figure'], ['off', 'Hidden']) }],
    build: (o) => {
      const g = new THREE.Group(); const world: THREE.Vector3[] = [];
      for (let i = 0; i < BONES; i++) world[i] = b.offsets[i].clone().add(PARENT[i] < 0 ? new THREE.Vector3() : world[PARENT[i]]);
      const joint = new THREE.MeshBasicMaterial({ color: 0x19f5a4 }); const pts: number[] = [];
      for (let i = 0; i < BONES; i++) { const s = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), joint); s.name = `joint:${BONE_NAMES[i]}`; s.position.copy(world[i]); g.add(s); if (PARENT[i] >= 0) pts.push(...world[PARENT[i]].toArray(), ...world[i].toArray()); }
      const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffffff })); lines.name = 'bones'; g.add(lines);
      if (o.volumes !== 'off') {
        const cm = new THREE.MeshBasicMaterial({ color: 0xff8a3d, transparent: true, opacity: 0.18, depthWrite: false });
        for (const c of b.colliders) {
          const a = new THREE.Vector3(...c.a).add(world[c.bone]), e = new THREE.Vector3(...c.b).add(world[c.bone]); const len = a.distanceTo(e);
          const m = new THREE.Mesh(new THREE.CapsuleGeometry(c.r, len, 4, 10), cm); m.name = `volume:${c.part}`; m.position.copy(a).add(e).multiplyScalar(0.5);
          m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), e.clone().sub(a).normalize()); g.add(m);
        }
      }
      if (o.body !== 'off') {
        const ghost = new THREE.MeshBasicMaterial({ color: 0x8fa3c4, transparent: true, opacity: 0.1, depthWrite: false });
        const h = figure(cardOf(HOME, false, { height: 1.8, build: 1 }), TEAM_BY_ID[HOME].home, false, false); h.root.userData.helper = true; h.root.traverse((x) => { const me = x as THREE.Mesh; if (me.isMesh) { if (x.name === 'blob-shadow' || x.name === 'select-ring') x.visible = false; else { me.material = ghost; me.castShadow = false; } } });
        g.add(h.root);
      }
      return { object: g, env: 'studio', floor: false, bounds: box(-0.5, 0, -0.3, 0.5, 1.95, 0.3), view: [0.5, 0.15, 1] };
    },
  };
}

/** A card look (skin, hair) and shirt number that get the given head. */
function headCard(head: string): { skin: number; hair: number; number: number } {
  for (let skin = 0; skin < 6; skin++) for (let hair = 0; hair < 6; hair++) for (let number = 2; number < 12; number++) if (headFor(skin, hair, number) === head) return { skin, hair, number };
  return { skin: 2, hair: 2, number: 8 };
}

function lineupAsset(id: string, name: string, summary: string, description: string[], facts: Array<[string, string]>, swatches: Array<{ label: string; color: string }>, tags: string[], make: () => Humanoid[], category: Category = 'Players', source: AssetDef['source'] = [SRC.humanoid], reskin: string[] = []): AssetDef {
  return { id, name, category, kinds: ['mesh'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'], summary, description, facts, swatches, tags: [...tags, 'variants', 'palette'], source,
    reskin: reskin.length ? reskin : ['These are palette indices on the player card (look), not separate assets. Changing a hex value here recolours every player who uses that index; adding an entry needs the card generator’s range widened too (shared/teams.ts).'],
    build: () => lineup(make()) };
}

function teamAsset(t: Team): AssetDef {
  const gk = keeperKit(t.home, t.away);
  return {
    id: `team-${t.id}`, name: t.name, category: 'Teams', kinds: ['mesh', 'texture'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: `${t.national ? 'National side: its squad is the players of that nationality from the clubs' : `${t.league} · ${t.country}`}. Home ${t.home.pattern}, away ${t.away.pattern}.`,
    description: [`Home kit, away kit and goalkeeper as they appear in a match. A team is a data record: four colours and a pattern per kit, a crest, and a stadium seat colour${t.stadium.roof ? ' with roofed stands' : ' with open stands'}.`, 'The away kit is worn only when the two home kits clash. The keeper colour shown is the one picked against this team’s own two kits; in a match it is picked against the opponent’s too.'],
    facts: [['Team id', t.id], ['Short name', t.short], ['League', `${t.league} (${t.country})`], ['Home kit', `${t.home.pattern} · shirt ${t.home.primary} · trim ${t.home.secondary} · shorts ${t.home.shorts} · socks ${t.home.socks}`], ['Away kit', `${t.away.pattern} · shirt ${t.away.primary} · trim ${t.away.secondary} · shorts ${t.away.shorts} · socks ${t.away.socks}`], ['Keeper', `solid ${gk.primary}, black shorts`], ['Crest', `${t.crest.shape} with ${t.crest.icon} · ${t.crest.colors.join(' ')} (2D, menus and scoreboard only)`], ['Stadium', `${t.stadium.name} · ${t.stadium.capacity.toLocaleString()} · seats ${t.stadium.seats} · ${t.stadium.roof ? 'roofed' : 'open'}`]],
    reskin: ['Edit the record in shared/teams.ts: the kits, crest and stadium colours all follow from it. Nothing else in the game names this team’s colours.', 'The shirt carries a generic two-circle patch in the kit colours, not the club crest. To put the real crest on the shirt, draw it in shirtWrapTexture at u ≈ 0.1.'],
    source: [{ file: 'shared/teams.ts', find: `'${t.id}'`, label: 'This team’s record', lines: 3 }, SRC.kitPattern, SRC.shirtWrap],
    tags: [t.league, t.country, t.city, t.short, t.home.pattern, t.away.pattern, t.crest.icon, t.crest.shape, t.stadium.name, 'kit', t.national ? 'national team' : 'club'],
    swatches: [...kitSwatches(t.home, 'Home'), ...kitSwatches(t.away, 'Away'), { label: 'Keeper', color: gk.primary }, { label: 'Seats', color: t.stadium.seats }],
    html: `<div class="crest-row">${crestSvg(t, 72)}<span>${t.national ? 'Crest' : 'Club crest'} (SVG, generated from the record)</span></div>`,
    build: () => lineup([figure(cardOf(t.id), t.home), figure(cardOf(t.id, false, {}, 10), t.away), figure(cardOf(t.id, true), gk, true)]),
  };
}

function stadiumAsset(futsal: boolean): AssetDef {
  const spec = futsal ? PITCH_FUTSAL : PITCH_11; const tiers = futsal ? 3 : 6; const gap = futsal ? 6 : 10;
  return {
    id: futsal ? 'futsal-arena' : 'stadium', name: futsal ? 'Futsal arena (whole scene)' : 'Stadium (whole scene)', category: 'Stadium', kinds: ['mesh', 'instanced mesh', 'texture', 'animated', ...(futsal ? [] : ['custom shader' as Kind])], modes: futsal ? ['futsal'] : ['11-a-side', 'free kicks'],
    summary: futsal ? 'The indoor-size venue: blue court, three-tier stands, short floodlights, LED boards and two goals.' : 'Everything around a match: pitch, two goals, four stands with a crowd, LED boards and four floodlight masts.',
    description: ['One class, Stadium, builds the whole venue from the pitch size, the two teams and the time of day. The home team sets the seat colour, whether the stands are roofed, and what the boards say.', 'The parts are catalogued separately (goal, stands, crowd, boards, floodlights, pitch). The triangle and material totals here are what a match actually draws, before players.'],
    facts: [['Pitch', `${spec.length} × ${spec.width} m`], ['Stands', `4, ${tiers} tiers each, set ${gap} m back from the lines`], ['Footprint', futsal ? 'about 100 × 80 m with floodlights' : 'about 150 × 110 m with floodlights'], ['Detail levels', 'Low detail halves the crowd and drops the grass blades'], ['Ground', '600 × 600 m plane under everything; an apron 15 m beyond the lines']],
    reskin: [NO_FILES, 'Sizes that are gameplay: the pitch and goal dimensions (PitchSpec). Everything else (stands, roof, boards, floodlights) is scenery and can change freely, as long as it stays clear of the broadcast camera on the near touchline (the near stand is set 7 m further back for that reason).', 'Objects are named in the scene graph (ground, apron, turf, goal, stands, crowd, ad-board, floodlights), so a replacement can be swapped in part by part.'],
    source: [SRC.stadium, SRC.goal, SRC.stands, SRC.boards, SRC.floods], tags: ['venue', 'arena', 'environment', 'scene', 'crowd', 'stands'],
    options: [teamOptions(), { key: 'time', label: 'Time', values: vals(['day', 'Day'], ['night', 'Night']) }, { key: 'detail', label: 'Detail', values: vals(['high', 'High'], ['low', 'Low (phones)']) }, { key: 'crowd', label: 'Crowd', values: vals(['calm', 'Calm'], ['goal', 'Celebrating']) }],
    build: (o) => {
      const home = TEAM_BY_ID[o.team] ?? TEAM_BY_ID[HOME]; const away = TEAM_BY_ID[home.id === AWAY ? HOME : AWAY]; const night = o.time === 'night';
      const st = new Stadium(spec, home, away, night, o.detail === 'low'); const { length: L, width: W } = spec;
      return { object: st.group, env: night ? 'night' : 'day', update: (dt, t, cam) => { if (o.crowd === 'goal') st.cheer(1); st.update(dt, t, cam); }, bounds: box(-L / 2 - 26, 0, -W / 2 - 26, L / 2 + 26, futsal ? 17 : 41, W / 2 + 26), view: [0.32, 0.42, -1], zoom: 0.82,
        extraTextures: st.turf ? turfTextures(st.turf) : [] };
    },
  };
}
function turfTextures(turf: Turf): Array<{ label: string; texture: THREE.Texture }> {
  const u = (turf as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
  return [{ label: 'Blade detail noise (surface)', texture: u.uDetail.value as THREE.Texture }, { label: 'Blade mask (which blades stand at each layer)', texture: u.uBlade.value as THREE.Texture }, { label: 'Grass relief: normal (R, G) and height (B)', texture: u.uRelief.value as THREE.Texture }, { label: 'Trail map: where boots and the ball have brushed the grass (live)', texture: u.uTrail.value as THREE.Texture }];
}
/** The weather looks the match scene applies (see MatchView's constructor): pitch tint, pitch glow, sun, sky. */
const CONDITIONS: Record<string, { label: string; tint: [number, number, number]; glow?: [number, number, number]; sun: number; sky?: [number, number]; weather: string }> = {
  dry: { label: 'Dry', tint: [1, 1, 1], sun: 1, weather: 'none' },
  firm: { label: 'Firm, hot day', tint: [1.08, 1.02, 0.85], sun: 1.15, weather: 'firm' },
  rain: { label: 'Rain', tint: [0.72, 0.8, 0.74], sun: 0.55, sky: [0x5d6875, 0x0a0f18], weather: 'rain' },
  snow: { label: 'Snow', tint: [0.86, 0.88, 0.9], glow: [0.05, 0.055, 0.065], sun: 0.7, sky: [0xb9c4cf, 0x141a24], weather: 'snow' },
};

export function buildCatalog(): AssetDef[] {
  const list: AssetDef[] = [];
  const royals = TEAM_BY_ID[HOME];

  // ---- players
  list.push(playerAsset(false), playerAsset(true), rigAsset());
  list.push(lineupAsset('skin-tones', 'Skin tones (6)', 'The six skin colours a player card can carry.', ['The skin tone on the card (look.skin) picks the head, light to dark, and the body’s bare skin is tinted to match it. These hex values are the procedural figure’s skin colours.'], SKIN.map((c, i): [string, string] => [`Skin ${i}`, c]), SKIN.map((c, i) => ({ label: `Skin ${i}`, color: c })), ['skin', 'tone', 'colour'], () => SKIN.map((_, i) => figure(cardOf(HOME, false, { skin: i, hair: 2, hairColor: 0, height: 1.82, build: 1 }), royals.home))));
  list.push(lineupAsset('heads', 'Heads (6)', 'Six modelled heads, each with its own hair and skin tone.', ['A player’s head is picked by his card’s skin tone (look.skin, light to dark), and among the heads of that tone by hair style and shirt number. The body’s bare skin is tinted to the head’s tone. Files: public/models/head-*.json (glTF), each with a lighter -lo version.'], HEADS.map((h): [string, string] => [h, `head-${h}.glb`]), [], ['head', 'hair', 'face', 'model'], () => HEADS.map((h) => { const k = headCard(h); return figure(cardOf(HOME, false, { skin: k.skin, hair: k.hair, hairColor: 0, height: 1.82, build: 1 }, k.number), royals.home); }), 'Players', [SRC.humanoid], ['To add a head: add head-<name>.glb (and -lo) to public/models, run node tools/models/glb-to-json.mjs (it converts them and updates the manifest), and to HEADS and the skin-tone table in src/render/models.ts.']));
  list.push(lineupAsset('body-sizes', 'Height and build range', 'The smallest, a typical and the largest body the card generator produces.', ['Height scales every length. Build scales widths only: hips, shoulders, torso sections and thighs.'], [['Shortest, slight', '1.72 m · build 0.90'], ['Typical', '1.83 m · build 1.00'], ['Tallest, heavy', '1.94 m · build 1.10']], [], ['height', 'build', 'proportions', 'scale'], () => [[1.72, 0.9], [1.83, 1], [1.94, 1.1]].map(([height, build]) => figure(cardOf(HOME, false, { height, build, skin: 2, hair: 2 }), royals.home)), 'Players', [SRC.skeleton], ['A single modelled character can cover the range with a uniform scale (height / 1.8) and a width scale (build) on the torso and thighs, which is what the procedural figure does.']));

  // ---- kits
  list.push(lineupAsset('kit-patterns', 'Kit patterns (7)', 'Solid, stripes, hoops, sash, halves, pinstripe and chevron.', ['A kit is four colours and one of these patterns. The pattern is painted in the trim colour over the shirt colour, with a faint diagonal sheen, then wrapped twice around the torso.'], PATTERNS.map((p): [string, string] => [p, { solid: 'shirt colour only', stripes: '5 vertical bars per half-wrap', hoops: '5 horizontal bars', sash: 'diagonal band, top-left to bottom-right', halves: 'right half in trim', pinstripe: '6 thin vertical lines', chevron: 'one V across the chest' }[p]]), [], ['pattern', 'shirt', 'stripes', 'hoops', 'sash', 'halves', 'pinstripe', 'chevron'], () => PATTERNS.map((pattern) => figure(cardOf(HOME, false, { skin: 2, hair: 2 }), { primary: '#f4f4f4', secondary: '#1d3fb3', shorts: '#1d3fb3', socks: '#f4f4f4', pattern })), 'Kits', [SRC.kitPattern], ['Adding a pattern: add a case to drawPattern and the name to KitPattern in shared/teams.ts. To use painted shirt art instead, replace drawPattern with an image draw; the canvas is 256 × 256 per half-wrap.']));
  list.push(lineupAsset('keeper-colours', 'Goalkeeper colours (5)', 'Green, orange, yellow, purple and mint: the keeper wears whichever is furthest from both outfield kits.', ['Keeper kits are always solid, with black shorts and socks in the shirt colour. The pick is by colour distance from the home shirt, away shirt and home trim.'], KEEPER_COLORS.map((c, i): [string, string] => [`Keeper ${i}`, c]), KEEPER_COLORS.map((c, i) => ({ label: `Keeper ${i}`, color: c })), ['goalkeeper', 'gk', 'gloves'], () => KEEPER_COLORS.map((c) => figure(cardOf(HOME, true, { skin: 2 }), { primary: c, secondary: '#111111', shorts: '#111111', socks: c, pattern: 'solid' }, true)), 'Kits', [SRC.keeperKit], ['Add or change colours in KEEPER_COLORS. Keep at least three well apart in hue so one always clears both outfield kits.']));
  list.push({
    id: 'shirt-texture', name: 'Shirt wrap texture', category: 'Kits', kinds: ['texture'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: 'The 512 × 256 texture that wraps the torso: pattern, name, number and chest patch.',
    description: ['Drawn per player on a canvas and wrapped once around the torso cylinders. The left and right edges meet at the chest; the middle of the image is the player’s back.', 'Each player has two: this one (with name, number and patch) on the chest section, and a plain pattern-only one on the waist and ribs so the print is not repeated down the body.'],
    facts: [['Size', '512 × 256 px, sRGB, trilinear, anisotropy 2'], ['Mapping', 'u = 0 / 1 centre of chest · u = 0.5 centre of back · v = 1 top'], ['Back', 'Name (bold 24 px, max 12 letters) at 20% down; number (900 120 px) at 58% down'], ['Front', 'Patch: two circles (r 14 and 8 px) at u 0.1; small number (34 px) at u 0.9'], ['Ink', 'Black or white, whichever contrasts with the shirt colour'], ['Pattern', 'Tiled twice around the body (256 px per half)']],
    reskin: ['This is the one place a 2D artist can change the kit’s look without touching geometry. Fonts are system fonts (Arial Black); swap ctx.font for a licensed face loaded on the page.', 'A sponsor or the real club crest goes here: draw near u 0.0–0.15 for the left chest or across u 0.9–0.1 for a chest sponsor, remembering the seam is at the centre of the chest.', 'If the torso is replaced by a modelled shirt with its own UVs, keep the name and number as a separate decal texture so they stay per-player.'],
    source: [SRC.shirtWrap, SRC.kitPattern], tags: ['uv', 'shirt', 'number', 'name', 'canvas', 'decal', 'jersey'],
    options: [teamOptions(), { key: 'kit', label: 'Kit', values: vals(['home', 'Home'], ['away', 'Away']) }, { key: 'print', label: 'Print', values: vals(['on', 'Name and number (chest section)'], ['off', 'Plain (waist and ribs)']) }],
    build: (o) => { const t = TEAM_BY_ID[o.team] ?? royals; const c = cardOf(t.id); const tex = shirtWrapTexture(o.kit === 'away' ? t.away : t.home, `catalog-flat:${serial++}`, o.print === 'off' ? null : c.number, c.shortName); return { object: flat(tex, 2, 1), env: 'own', floor: false, view: [0, 0, 1], zoom: 0.8 }; },
  });

  // ---- teams
  for (const t of ALL_TEAMS) list.push(teamAsset(t));

  // ---- ball
  list.push({
    id: 'ball', name: 'Match ball', category: 'Ball', kinds: ['mesh', 'texture', 'animated'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: 'A size-5 ball: one sphere with a generated 12-pentagon panel texture. Orange in snow.',
    description: ['The classic black-pentagon ball. The texture is computed per pixel (12 pentagons on the vertices of an icosahedron, with seams and light shading) so the panels sit evenly on the sphere and its spin reads from any side.', 'In snow the material colour is set to orange (#ff8a3d), tinting the same texture. At very high spin the panels blur towards grey using the material’s emissive colour.'],
    facts: [['Radius', '0.11 m (also the physics radius)'], ['Mesh', 'SphereGeometry, 20 × 14 segments'], ['Material', 'MeshStandardMaterial, roughness 0.55, metalness 0'], ['Texture', '512 × 256 px, equirectangular, sRGB, anisotropy 4'], ['Colours', 'Leather #f6f6f2 · panels #161616 · seams #969696'], ['Shadow', 'Separate blob: circle r 0.12 m, 35% black (see Blob shadows)']],
    reskin: [NO_FILES, 'A new design is a new equirectangular texture: replace ballTexture() with an image and keep the sphere. A modelled ball must stay a 0.11 m sphere at the origin; the radius is used for bounces, rolling and contacts.', 'Keep a material with an emissive colour (the spin blur writes to it), and keep the pattern asymmetric enough that rotation is visible.', 'The snow ball is a colour multiply on the same material; a reskin with its own high-visibility texture should switch maps there instead.'],
    source: [SRC.ball, { file: 'src/render/matchView.ts', find: 'export function spinBall', label: 'Spin and blur', lines: 7 }], tags: ['football', 'soccer ball', 'sphere', 'pentagon', 'snow', 'orange', 'spin'],
    swatches: [{ label: 'Leather', color: '#f6f6f2' }, { label: 'Panels', color: '#161616' }, { label: 'Seams', color: '#969696' }, { label: 'Snow ball', color: '#ff8a3d' }],
    options: [{ key: 'variant', label: 'Variant', values: vals(['standard', 'Standard'], ['snow', 'Snow (orange)']) }, { key: 'spin', label: 'Motion', values: vals(['roll', 'Rolling'], ['still', 'Still'], ['fast', 'Fast spin (blur)']) }],
    build: (o) => {
      const b = makeBallMesh(); b.position.y = 0.11; if (o.variant === 'snow') (b.material as THREE.MeshStandardMaterial).color.set(0xff8a3d);
      const axis = new THREE.Vector3(1, 0.25, 0).normalize(); const rate = o.spin === 'still' ? 0 : o.spin === 'fast' ? 60 : 3; b.rotation.set(0.5, 0.8, 0);
      return { object: b, env: 'studio', update: (dt) => { const step = rate * dt; if (step) b.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, Math.min(step, 0.42))); (b.material as THREE.MeshStandardMaterial).emissive.setScalar(Math.max(0, Math.min(0.2, (step - 0.3) * 0.35))); }, view: [0.4, 0.35, 1], zoom: 0.85 };
    },
  });

  // ---- stadium
  list.push(stadiumAsset(false), stadiumAsset(true));
  list.push({
    id: 'goal', name: 'Goal', category: 'Stadium', kinds: ['mesh'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'White tube frame with back stays and a wireframe net. Two sizes: 7.32 × 2.44 m and the 3.6 × 2.1 m futsal goal.',
    description: ['Two posts and a crossbar (radius 0.06 m), two thinner stays running back from the top corners to two short back posts, and four net panels: back, top and two sides.', 'The net is not cloth: each panel is a subdivided plane drawn as white wireframe at 22% opacity, about three squares per metre. It does not move when the ball hits it.'],
    facts: [['11-a-side', `${PITCH_11.goalWidth} m wide × ${PITCH_11.goalHeight} m high × 2.2 m deep`], ['Futsal', `${PITCH_FUTSAL.goalWidth} m wide × ${PITCH_FUTSAL.goalHeight} m high × 1.0 m deep`], ['Posts and bar', 'Cylinders r 0.06 m, 8 sides, white Lambert'], ['Stays and back posts', 'r 0.036 m; the back posts stand 0.3 m lower than the bar'], ['Net', 'MeshBasicMaterial wireframe, white, opacity 0.22, double-sided, no depth write']],
    reskin: [NO_FILES, 'The mouth (width × height, on the goal line) and the 0.06 m post radius are physics: shots hit the posts and bar where they are drawn. The depth and the net are visual only.', 'A cloth-looking net can replace the wireframe planes with an alpha-tested mesh texture. The ball is stopped by invisible net planes at the same depth, so keep 2.2 m (1.0 m for futsal) or the ball will rest short of the net or poke through it.'],
    source: [SRC.goal], tags: ['goalposts', 'net', 'crossbar', 'frame', 'woodwork'],
    options: [{ key: 'size', label: 'Size', values: vals(['11', '11-a-side (7.32 × 2.44 m)'], ['futsal', 'Futsal (3.6 × 2.1 m)']) }],
    build: (o) => { const spec = o.size === 'futsal' ? PITCH_FUTSAL : PITCH_11; const st = new Stadium(spec, royals, TEAM_BY_ID[AWAY], false, true); const g = pieces(st, ['goal'], 1); g.position.x = spec.length / 2; return { object: g, env: 'studio', view: [0.75, 0.3, 1], bounds: box(-2.4, 0, -spec.goalWidth / 2 - 0.1, 0.1, spec.goalHeight + 0.1, spec.goalWidth / 2 + 0.1) }; },
  });
  list.push({
    id: 'stands', name: 'Stands and roof', category: 'Stadium', kinds: ['mesh'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'Four raked stands, one per side: rows of seats split into blocks by stairway aisles, with an optional flat roof on two pillars each.',
    description: ['Each stand is one extruded concrete profile: a front wall 0.9 m above the apron, then rows 0.75 m deep rising 0.5 m each (14 rows for 11-a-side, 7 for futsal), and a back wall. It is as long as its side of the pitch plus 10 m.', 'Along the back of every row runs a strip of seat backs (one plane per row and block, tiled with a seat drawn on a canvas in the team’s seat colour, alpha-tested). Every ~14 m a 1.2 m stairway aisle splits the seats into blocks. The crowd sits in these seats (see Crowd).', 'Roofed teams get a dark slab 6 m above the top row and a pillar at each end.'],
    facts: [['Rows', '0.75 m deep × 0.5 m rise; 14 (11-a-side) or 7 (futsal)'], ['Seats', '0.5 m apart along each row; aisles 1.2 m wide every ~14 m'], ['Concrete', '#6b7684 by day, #4a5566 at night'], ['Seat backs', '64 × 64 px canvas tile, one per 0.5 m'], ['Roof', 'Box 0.4 m thick, #2a3340; pillars 0.6 m square'], ['Placement', '10 m back from the lines (6 m futsal); the near-side stand a further 7 m for the camera']],
    reskin: [NO_FILES, 'Pure scenery: any stand shape works, provided the near-side stand stays low and far enough back that the broadcast camera (about 12 m up, 9 m behind the touchline) is not inside it.', 'The crowd’s seats are laid out in the same function, row by row: a new profile needs its rows (floor height and depth) to follow.'],
    source: [SRC.stands], tags: ['terraces', 'tiers', 'roof', 'concrete', 'seating', 'grandstand'],
    options: [{ key: 'pitch', label: 'Venue', values: vals(['11', '11-a-side (6 tiers)'], ['futsal', 'Futsal (3 tiers)']) }, { key: 'roof', label: 'Roof', values: vals(['on', 'Roofed'], ['off', 'Open']) }, { key: 'time', label: 'Time', values: vals(['day', 'Day'], ['night', 'Night']) }],
    build: (o) => { const spec = o.pitch === 'futsal' ? PITCH_FUTSAL : PITCH_11; const home = { ...royals, stadium: { ...royals.stadium, roof: o.roof !== 'off' } }; const st = new Stadium(spec, home, TEAM_BY_ID[AWAY], o.time === 'night', true); return { object: backdrop(pieces(st, ['stands']), spec), env: o.time === 'night' ? 'night' : 'day', bounds: around(spec, 16), view: [0.4, 0.5, -1], zoom: 0.8 }; },
  });
  list.push({
    id: 'crowd', name: 'Crowd', category: 'Stadium', kinds: ['instanced mesh', 'texture', 'custom shader', 'animated'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'Every seat filled with an impostor of the game’s own player models, in team colours or their own clothes, in one instanced draw. They sit, applaud, stand as an attack builds, and go up for their side’s goal.',
    description: ['The figures are drawn once at load into an atlas: the six modelled heads on the outfield body (kit painted white), in ten poses (sitting, leaning on the knees, applauding seated and standing, standing, arms up, a fist pump, hands on head) and ten in-betweens (the skeleton eased part way between two of them), each from four angles (front, 35° to either side, behind). A second atlas holds masks (shirt, arms, legs) and the light that fell on the figure.', 'Each fan is one quad, turned about the vertical to face the camera, showing the cell for his head, pose and the angle he is seen from. His shirt (a replica in his team’s colours, or his own), long or short sleeves, trousers, height and build are painted on in the shader, keeping the folds of the white kit he was drawn in. Each side’s fans have heads in the proportions of their own squad’s skin tones; the away fans have a section of the left-hand end.', 'Mood: seated, with some leaning forward and a few clapping; on their feet as an attack nears goal; applause after a save or the woodwork; after a goal, the scoring side’s fans up with arms raised, fists pumping and clapping (some hop), the others with hands on heads. Fans react at their own thresholds and after their own reaction times, so a crowd rises and settles in waves. Nobody jumps between poses: each fan steps through the drawn poses (sit, rising, rising, stand, arms halfway, arms up…) at his own pace, the shader cross-fading each drawing into the next; the steps are run on the CPU every frame.'],
    facts: [['Atlas', '20 poses (10 key, 10 in-between) × (6 heads × 4 angles): colour 1600 × 3840 px, masks half that (800 × 1920 and 400 × 960 on low quality), premultiplied, mipmapped'], ['Bake', 'Each strip drawn at twice the size into a 3200 × 320 target and averaged down; done once per session'], ['Animation', 'Per fan on the CPU (half the crowd each frame, in turn): a pose graph walked at his own pace (steps of 0.09–0.38 s), uploaded as two frames + blend + hop weight'], ['Draw calls', '1 (InstancedBufferGeometry, ~9,000 quads for 11-a-side)'], ['Shader', 'View and pose picked per fan in the vertex shader; alpha to coverage with MSAA, alpha test otherwise; fog and tone mapping as the scene'], ['Fallback', 'Coloured boxes if the player models or a renderer are unavailable']],
    reskin: [NO_FILES, 'New fans come from the player models themselves: change the heads or the body and the crowd follows. More poses are a line each in crowdPose (crowd.ts) plus the shader’s choice of frame.', 'Clothing colours are lists in stadium.ts (CASUAL, LEGS); the replica shirts use the teams’ kit colours.'],
    source: [{ file: 'src/render/crowd.ts', find: 'export function crowdAtlas', label: 'Bake the atlas', lines: 60 }, { file: 'src/render/crowd.ts', find: 'function crowdPose', label: 'Poses', lines: 40 }, { file: 'src/render/crowdMesh.ts', find: 'const VERT', label: 'Crowd shader', lines: 80 }, { file: 'src/render/stadium.ts', find: 'private buildCrowd', label: 'Seating the fans', lines: 30 }], tags: ['fans', 'spectators', 'supporters', 'audience', 'instancing', 'impostor', 'billboard', 'atlas'],
    options: [teamOptions(), { key: 'pitch', label: 'Venue', values: vals(['futsal', 'Futsal'], ['11', '11-a-side']) }, { key: 'mood', label: 'Mood', values: vals(['goal', 'Their goal'], ['despair', 'Conceded'], ['applause', 'Applause'], ['calm', 'Calm']) }, { key: 'detail', label: 'Detail', values: vals(['high', 'High'], ['low', 'Low (smaller atlas)']) }],
    build: (o) => { const spec = o.pitch === '11' ? PITCH_11 : PITCH_FUTSAL; const st = new Stadium(spec, TEAM_BY_ID[o.team] ?? royals, TEAM_BY_ID[AWAY], false, o.detail === 'low'); const g = backdrop(pieces(st, ['crowd']), spec);
      let set = false; const atlas = st.crowdMesh?.atlas;
      return { object: g, env: 'day', update: (dt, t) => { if (!set || t % 6 < dt) { set = true; if (o.mood === 'goal') st.cheer(1, 0); else if (o.mood === 'despair') st.cheer(1, 1); else if (o.mood === 'applause') st.cheer(0.8); } st.update(dt, t); }, bounds: around(spec, 10), view: [0.4, 0.5, -1], zoom: 0.8,
        extraTextures: atlas ? [{ label: 'Crowd atlas (colour, premultiplied)', texture: atlas.color }, { label: 'Crowd atlas (masks: shirt, arms, legs; light in alpha)', texture: atlas.mask }] : [] }; },
  });
  list.push({
    id: 'led-boards', name: 'LED perimeter boards', category: 'Stadium', kinds: ['mesh', 'texture', 'animated'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'Eighteen flat boards around the pitch that cycle between club messages and scrolling Rollerz logo art.',
    description: ['Each board is a single unlit plane 0.9 m high: six along each touchline and three behind each goal. Its texture is swapped on a 30-second loop: club ads with Rollerz on alternate boards, a full Rollerz takeover, the other alternation, then the whole perimeter in Rollerz pink.', 'Club ads are text on a flat colour (team names, league, stadium name, two slogans). The Rollerz art is the vector logo drawn twice per tile on one of three colour schemes; it scrolls sideways by moving the texture offset.'],
    facts: [['Board', `Plane, 0.9 m high · ${m2((PITCH_11.length + 4) / 6)} m long on the touchlines (11-a-side), ${m2((PITCH_11.width + 4) / 3)} m behind the goals`], ['Count', '18 (12 touchline + 6 goal-line)'], ['Offset', '3.5 m outside the touchlines, 5 m behind the goal lines, 0.05 m off the ground'], ['Art size', '1024 × 128 px (8 : 1), repeated along the board'], ['Material', 'MeshBasicMaterial (unlit, so it reads as an emitting screen)'], ['Scroll', '0.04 tiles per second'], ['Rollerz colours', `pink ${ROLLERZ.pink} · ink ${ROLLERZ.ink} · paper ${ROLLERZ.paper}`]],
    reskin: [NO_FILES, 'New sponsor art: draw an 8 : 1 tile that repeats cleanly left to right, as rollerzBoard does, and add it to the rotation in updateLeds. Images work as well as canvas drawing.', 'Keep the boards unlit and 0.9 m high: taller boards hide the far touchline from the broadcast camera.'],
    source: [SRC.boards, SRC.ads, { file: 'src/render/stadium.ts', find: 'private updateLeds', label: 'The 30-second rotation', lines: 10 }], tags: ['advertising', 'hoardings', 'sponsor', 'rollerz', 'logo', 'led', 'perimeter'],
    swatches: [{ label: 'Rollerz pink', color: ROLLERZ.pink }, { label: 'Rollerz ink', color: ROLLERZ.ink }, { label: 'Rollerz paper', color: ROLLERZ.paper }],
    options: [{ key: 'art', label: 'Showing', values: vals(['live', 'Live rotation'], ['dark', 'Rollerz dark'], ['light', 'Rollerz light'], ['pink', 'Rollerz pink']) }, teamOptions()],
    build: (o) => {
      const st = new Stadium(PITCH_FUTSAL, TEAM_BY_ID[o.team] ?? royals, TEAM_BY_ID[AWAY], false, true); const leds = (st as unknown as { leds: Array<{ own: THREE.Texture; led: THREE.Texture; alt: THREE.Texture }> }).leds;
      const extra = [...leds.slice(0, 6).map((l, i) => ({ label: `Club ad ${i + 1}`, texture: l.own })), ...(['dark', 'light', 'pink'] as const).map((s) => ({ label: `Rollerz, ${s} scheme`, texture: rollerzBoard(s, 7.67, 0.9) }))];
      const g = pieces(st, ['ad-board'], 3); const fixed = o.art && o.art !== 'live' ? rollerzBoard(o.art as 'dark' | 'light' | 'pink', 7.67, 0.9) : null;
      if (fixed) for (const m of g.children) { ((m as THREE.Mesh).material as THREE.MeshBasicMaterial).map = fixed; }
      return { object: g, env: 'studio', floor: 0x1c2a44, update: (dt, t) => { if (fixed) fixed.offset.x = (t * 0.04) % 1; else st.update(dt, t + 3); }, view: [0.55, 0.22, 1], zoom: 0.42, extraTextures: extra };
    },
  });
  list.push({
    id: 'floodlight', name: 'Floodlight mast', category: 'Stadium', kinds: ['mesh'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'A tapered pole with a lamp box on top, one at each corner. Scenery only: it casts no light.',
    description: ['Four masts stand outside the corners, 22 m beyond the goal lines and 20 m beyond the touchlines. The lamp box turns to face the centre spot and is an unlit colour: warm white at night, grey by day.', 'The actual light on the pitch comes from the match lighting rig (see Match lighting and sky), not from these.'],
    facts: [['Mast', 'Cylinder r 0.4 → 0.6 m, 8 sides, 38 m tall (14 m futsal), #3a4454'], ['Lamp box', 'Box 6 × 3 × 0.8 m'], ['Lamp colour', 'night #fff6d0 · day #9aa3ad (unlit)'], ['Count', '4']],
    reskin: [NO_FILES, 'Free to restyle: lattice masts, roof-mounted rigs, or none. To make the lamps glow at night, give the lamp material bloom or a sprite flare; there is no post-processing in the game today.'],
    source: [SRC.floods], tags: ['lights', 'pylon', 'tower', 'lamp', 'night'],
    options: [{ key: 'pitch', label: 'Venue', values: vals(['11', '11-a-side (38 m)'], ['futsal', 'Futsal (14 m)']) }, { key: 'time', label: 'Time', values: vals(['night', 'Night (lit)'], ['day', 'Day']) }],
    build: (o) => { const spec = o.pitch === 'futsal' ? PITCH_FUTSAL : PITCH_11; const st = new Stadium(spec, royals, TEAM_BY_ID[AWAY], o.time !== 'day', true); const g = new THREE.Group(); const [pole, head] = st.lights.children; g.add(pole, head); g.position.set(spec.length / 2 + 22, 0, spec.width / 2 + 20); return { object: g, env: 'studio', floor: false, view: [-0.6, 0.12, -1], zoom: 1.04 }; },
  });

  // ---- pitch
  list.push({
    id: 'grass-pitch', name: 'Grass pitch (turf)', category: 'Pitch', kinds: ['mesh', 'instanced mesh', 'custom shader', 'texture', 'animated'], modes: ['11-a-side', 'free kicks'],
    summary: 'The 105 × 68 m lawn: painted lines under a shader that adds mown stripes, blade relief, wind, and trails where boots and the ball have been.',
    description: ['Two layers. The surface is one quad carrying the painted pitch texture, with a fragment shader on top for fine blade detail, per-pixel relief, broad colour patches, a silvery haze at low angles, and mowing stripes that are light rather than paint (they brighten or darken with the viewing direction).', 'Up close (a camera below about 9.5 m), fourteen stacked layers ("shells") cover the ground ahead of the camera and draw a plush 4 cm cut of blades growing in tufts. They sway in the wind, lie flat where the trail map says they were trodden, and part around the nearest boots and the ball as they move. The trail map is a canvas the game stamps as players run, slide and fall and as the ball rolls; it recovers in about ten seconds on a dry day, about half a minute in the rain and minutes in snow. Finer marks are decals (see Pitch marks).', 'Weather lives in the same shader: standing water mirroring the sky in rain; in snow, a snow cover with the lines cleared, trampled to slush in the busiest lanes, glinting up close; yellowed on a firm, hot day.'],
    facts: [['Size', `${PITCH_11.length} × ${PITCH_11.width} m, y = 0`], ['Surface', '1 quad, MeshLambertMaterial + injected shader (5 parallax steps on high quality)'], ['Blades', 'InstancedMesh: 14 layers of a 44 × 44 m, 22 × 22 grid, scaled to the ground within 22 m of the camera; height 4 cm; high quality, camera below 9.5 m'], ['Paint', '2048 × 1326 px: 14 faint stripes, goalmouth and centre wear, white lines 0.12 m wide'], ['Trail map', '1024 px wide canvas (512 on low), about 10 cm per texel, re-uploaded every 8 frames'], ['Blade push', 'Up to 12 boots and the ball near the camera, as uniforms'], ['Generated maps', 'Detail noise 256², blade mask 256², relief normal + height 512²'], ['Stripe width', `${m2(PITCH_11.length / 14)} m (14 across the length)`]],
    reskin: [NO_FILES, 'The simplest reskin is the paint: pitchTexture() draws the base green, wear and all markings. Line positions are gameplay (they match the rules the simulation enforces), so restyle but do not move them.', 'Grass colour, stripe contrast and blade tint live in the shader chunks at the top of turf.ts (turfShade). The generated noise and relief maps can be replaced by authored tiling textures of the same sizes.', 'The trail effect needs the uTrail map to stay in pitch space (one texture over the whole pitch); a tiling ground material alone would lose it.'],
    source: [SRC.turf, SRC.pitchTex, { file: 'src/render/turf.ts', find: 'function reliefTexture', label: 'Grass relief map', lines: 12 }], tags: ['lawn', 'field', 'ground', 'grass', 'stripes', 'lines', 'markings', 'shells', 'wind', 'footprints'],
    options: [{ key: 'weather', label: 'Conditions', values: Object.entries(CONDITIONS).map(([k, c]) => ({ value: k, label: c.label })) }, { key: 'blades', label: 'Blades', values: vals(['14', 'On (high quality)'], ['0', 'Off (low quality)']) }],
    build: (o) => {
      const c = CONDITIONS[o.weather ?? 'dry'] ?? CONDITIONS.dry; const map = pitchTexture(PITCH_11.length, PITCH_11.width, false); const turf = new Turf(PITCH_11, map, c.weather, +(o.blades ?? 14));
      turf.base.color.setRGB(...c.tint); if (c.glow) turf.base.emissive.setRGB(...c.glow); turf.tint(turf.base.color, turf.base.emissive);
      return { object: turf.group, env: 'day', update: (dt, t, cam) => turf.update(dt, t, cam), bounds: box(-52.5, 0, -34, 52.5, 0.1, 34), view: [0.3, 0.6, -1], extraTextures: [{ label: 'Pitch paint (stripes, wear, markings)', texture: map }, ...turfTextures(turf)] };
    },
  });
  list.push({
    id: 'pitch-marks', name: 'Pitch marks (prints, skids, scuffs)', category: 'Pitch', kinds: ['instanced mesh', 'custom shader', 'texture', 'animated'], modes: ['11-a-side'],
    summary: 'Boot prints and slide grooves in snow, muddy skids in the rain, faint scuffs on a dry day: small decals that fade over their own lifetimes.',
    description: ['The trail map is about 10 cm a texel, too coarse for a boot print. These marks are flat quads from one instanced mesh (one draw call), each cut from a generated eight-tile atlas and stretched along the way the player or ball was going. A slide is one mark from start to finish, re-stretched as it goes on, cut from a whole-slide tile drawn pixel by pixel (tapered from the boot to the hips, ragged edges, banked sides, a heap at the front, clumps flung out); in snow there are two such tiles and either may be mirrored, so no two slides match. Each carries its birth time, lifetime, tile and strength; the shader fades it in over a few frames and out over the last two-thirds of its life. The ring is fixed size, the oldest mark going first.', 'Which marks a match makes depends on the weather: snow - a print every step, a groove behind the rolling ball, a dent where it lands, a groove ploughed by a slide or a fall (75-110 s); rain - one muddy gouge per slide, short skids on hard cuts and fast landings (about 2-3 min); dry and firm - a flattened streak for slides and falls, a pale scuff for hard cuts (7-10 s).', 'They lie on the blade tips (4.3 cm up) on high quality and just off the surface on low.'],
    facts: [['Atlas', '1024 × 128 px: print · skid · scuff · cleared lane · snow slide ×2 · wet slide · dry slide'], ['Print', '31 × 13 cm'], ['Capacity', 'snow 6000, rain 1500, dry 500 (half on low quality)'], ['Draw calls', '1']],
    reskin: [NO_FILES, 'Replace the atlas tiles (marksAtlas in marks.ts) with authored art of the same layout: each tile is drawn along +x, the direction of travel, and stretched to the mark\'s length and width. Lifetimes and sizes are in turf.ts (MARKING and Turf.mark).'],
    source: [{ file: 'src/render/marks.ts', find: 'export class Marks', label: 'Marks (instanced decals)', lines: 40 }, { file: 'src/render/marks.ts', find: 'export function marksAtlas', label: 'Marks atlas', lines: 30 }, { file: 'src/render/turf.ts', find: 'private mark(dt: number, m: Match)', label: 'Where the match makes them', lines: 50 }],
    tags: ['footprints', 'tracks', 'snow', 'rain', 'mud', 'skid', 'decals', 'scuff', 'slide tackle'],
    options: [{ key: 'weather', label: 'Conditions', values: vals(['snow', 'Snow'], ['rain', 'Rain'], ['dry', 'Dry']) }],
    build: (o) => {
      const c = CONDITIONS[o.weather ?? 'snow'] ?? CONDITIONS.snow; const turf = new Turf(PITCH_11, pitchTexture(PITCH_11.length, PITCH_11.width, false), c.weather, 0);
      turf.base.color.setRGB(...c.tint); if (c.glow) turf.base.emissive.setRGB(...c.glow); turf.tint(turf.base.color, turf.base.emissive);
      const mk = turf.marks; const forever = 1e9; const add = (k: MarkKind, x: number, z: number, dx: number, dz: number, len: number, wid: number, a = 0.9) => mk.add(k, x, z, dx, dz, len, wid, a, forever, -1);
      if (o.weather === 'rain') { add('gouge', -1, -0.6, 1, 0, 3.2, 0.7); add('skid', 0.8, 0.9, 1, 0.4, 0.7, 0.22, 0.75); add('skid', 2, -0.2, 0.3, 1, 0.6, 0.16, 0.5); }
      else if (o.weather === 'dry') { add('flat', -1, 0, 1, 0, 2.8, 0.55, 0.5); add('scuff', 1, 0.6, 1, 0.5, 0.5, 0.2, 0.32); add('scuff', 1.6, -0.8, 0.2, 1, 0.5, 0.2, 0.32); }
      else { for (let i = 0; i < 8; i++) add('print', -2.6 + i * 0.7, (i % 2 ? 0.11 : -0.11) - 0.9, 1, 0, 0.31, 0.13); for (let i = 0; i < 6; i++) add('clear', -2.5 + i * 0.5, 0.3, 1, 0, 0.56, 0.15, 0.55); add('slide', -0.6, 1.2, 1, 0.08, 3.4, 0.78); }
      return { object: turf.group, env: 'day', update: (dt, t, cam) => turf.update(dt, t, cam), bounds: box(-3, 0, -2, 3, 0.2, 2), view: [0.25, 0.8, -1], extraTextures: [{ label: 'Marks atlas: print · skid · scuff · cleared lane · snow slides · wet slide · dry slide', texture: mk.atlas }] };
    },
  });
  list.push({
    id: 'futsal-court', name: 'Futsal court', category: 'Pitch', kinds: ['mesh', 'texture'], modes: ['futsal'],
    summary: 'A flat blue 42 × 24 m court with white markings, on a dark navy apron.',
    description: ['One textured quad with a plain Lambert material: no grass shader, no trails. The texture is the same generator as the grass pitch with the futsal flag: blue floor, faint vertical banding, a 3 m centre circle, 6 m penalty areas and corner arcs.'],
    facts: [['Size', `${PITCH_FUTSAL.length} × ${PITCH_FUTSAL.width} m`], ['Floor', '#2b6cb0 with 4% white bands every 64 px'], ['Apron', '#1c2a44, 15 m beyond the lines'], ['Texture', '2048 × 1170 px, anisotropy 8'], ['Markings', 'Lines 0.12 m; centre circle r 3 m; area 6 × 16 m; penalty spot 6 m']],
    reskin: [NO_FILES, 'Swap the texture for a wood or sport-court floor freely; keep the markings where they are. A glossy court would need the material changed to MeshStandardMaterial with an environment map, which the scene does not have yet.'],
    source: [SRC.pitchTex, { file: 'src/render/stadium.ts', find: 'if (spec.futsal) {', label: 'Court quad', lines: 5 }], tags: ['indoor', 'floor', 'court', 'five-a-side', 'markings', 'lines'],
    build: () => { const st = new Stadium(PITCH_FUTSAL, royals, TEAM_BY_ID[AWAY], false, true); return { object: pieces(st, ['apron', 'court']), env: 'day', bounds: box(-24, 0, -15, 24, 0.1, 15), view: [0.3, 0.6, -1] }; },
  });

  list.push({
    id: 'futsal-cage', name: 'Futsal cage (boards and fence)', category: 'Pitch', kinds: ['mesh', 'texture'], modes: ['futsal'],
    summary: 'Solid boards along the futsal touchlines and goal lines with a chain-link fence above them: the ball plays off the walls and never goes out.',
    description: ['Cage-football style. Boards 1 m high stand just outside the lines (0.15 m), with a rail in the home side\'s colour, and a chain-link fence on posts every 3 m above them to 4.2 m. The goal-line walls stop at the posts, so the goal mouth is open, and the fence carries on over each goal from the crossbar up.', 'The fence is a 64 px diamond-link canvas texture, repeated every 18 cm and drawn half transparent, so the cameras outside the cage still see the court. In the physics (ball.ts, offCage) the boards return 62% of the ball\'s speed and the fence above them 30%; there are no kick-ins, corners or goal kicks, and players are kept inside the walls (the keeper can step back into his goal).'],
    facts: [['Boards', `${CAGE_BOARD} m high, ${CAGE_GAP} m outside the lines`], ['Fence', `to ${CAGE_HEIGHT} m, posts every ~3 m`], ['Rebound', 'boards 0.62 · fence 0.30'], ['Link texture', '64 × 64 px, repeat 0.18 m']],
    reskin: [NO_FILES, 'Swap the link texture (buildCage in stadium.ts) for any alpha-tested mesh; the board and rail are plain Lambert materials. Keep the wall positions: the ball physics uses the same CAGE_* constants from pitch.ts.'],
    source: [{ file: 'src/render/stadium.ts', find: 'private buildCage(', label: 'Cage build', lines: 40 }, { file: 'src/game/ball.ts', find: 'private offCage(', label: 'Ball off the walls', lines: 22 }],
    tags: ['walls', 'boards', 'fence', 'cage', 'indoor', 'rebound', 'five-a-side'],
    build: () => { const st = new Stadium(PITCH_FUTSAL, royals, TEAM_BY_ID[AWAY], false, true); return { object: pieces(st, ['apron', 'court', 'futsal-cage', 'goal']), env: 'day', bounds: box(-24, 0, -15, 24, 4.5, 15), view: [0.35, 0.55, -1] }; },
  });

  // ---- markers
  const marker = (id: string, name: string, summary: string, description: string[], facts: Array<[string, string]>, reskin: string[], source: AssetDef['source'], tags: string[], modes: Mode[], kinds: Kind[], build: AssetDef['build'], options?: Option[]): AssetDef => ({ id, name, category: 'Markers & HUD', kinds, modes, summary, description, facts, reskin, source, tags: [...tags, 'indicator', 'ui'], build, options });
  const patch = (g: THREE.Group, r: number) => { const d = new THREE.Mesh(new THREE.CircleGeometry(r, 48), new THREE.MeshLambertMaterial({ color: 0x2f8f3f })); d.name = '(preview grass)'; d.userData.helper = true; d.rotation.x = -Math.PI / 2; d.receiveShadow = true; g.add(d); };
  list.push(marker('landing-marker', 'Landing marker', 'A white ring with four ticks and a centre dot, laid on the grass where a ball in the air will come down.', ['Shown for lofted balls. It fades in, sits at the predicted landing point and shrinks as the ball drops onto it.'],
    [['Geometry', 'Plane 1 × 1 m, scaled about 1.3× and down with the ball’s height'], ['Texture', '256 × 256 px, white at 95% alpha, premultiplied'], ['Opacity', 'up to 0.85'], ['Height', '3.6 cm above the pitch (clear of the grass tips), polygon offset −2']],
    ['A new marker is a new 256² alpha texture; keep it readable at a glance from the broadcast camera, about 60 m away, against both grass and court blue.'], [SRC.reticle], ['reticle', 'target', 'landing', 'lob', 'cross'], ['11-a-side', 'futsal'], ['mesh', 'texture'],
    () => { const g = new THREE.Group(); patch(g, 1.6); const m = flat(reticleTexture(), 1.3, 1.3, { transparent: true, premultipliedAlpha: true, opacity: 0.85, depthWrite: false }); m.name = 'reticle'; m.rotation.x = -Math.PI / 2; m.position.y = 0.036; g.add(m); return { object: g, env: 'studio', floor: false, view: [0.2, 0.9, 1], zoom: 0.8 }; }));
  list.push(marker('free-kick-aim', 'Free-kick aim markers', 'The gold ring-and-dot that shows where a free kick or penalty is aimed, and the green ring used in Free Kick mode.', ['In matches the gold marker floats just in front of the goal plane at the aim point and is drawn over everything (no depth test) so the wall never hides it. Free Kick mode uses a simpler flat green ring.'],
    [['Match marker', 'Plane 1.1 × 1.1 m, 256² texture, gold #ffd23f with a soft black shadow'], ['Free Kick mode', 'RingGeometry r 0.16–0.24 m, 24 segments, #19f5a4 at 90%'], ['Draw order', 'renderOrder 3, depth test off']],
    ['Both must stay legible over the white net from 30 m: the gold marker’s dark halo is doing that work.'], [SRC.aim, SRC.fk], ['aim', 'target', 'crosshair', 'penalty', 'set piece'], ['11-a-side', 'free kicks'], ['mesh', 'texture'],
    () => { const g = new THREE.Group(); const net = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.8, 10, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.22 })); net.name = '(preview net)'; net.userData.helper = true; net.position.set(0, 0.9, -0.2); g.add(net);
      const a = flat(aimTexture(), 1.1, 1.1, { transparent: true, premultipliedAlpha: true, opacity: 0.95, depthWrite: false }); a.name = 'aim-mark (match)'; a.position.set(-0.75, 0.9, 0); g.add(a);
      const r = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.24, 24), new THREE.MeshBasicMaterial({ color: 0x19f5a4, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide })); r.name = 'aim-ring (Free Kick mode)'; r.position.set(0.9, 0.9, 0); g.add(r);
      return { object: g, env: 'own', floor: false, view: [0, 0, 1], zoom: 0.8 }; }));
  list.push(marker('set-piece-target', 'Set-piece target and pointer', 'A gold disc on the grass with a chevron floating over it: where your corner will land, or who your throw-in is for.', ['Taking a corner, the disc is the landing point of the cross: the stick moves it around the box and it springs back to the penalty spot. Taking a throw-in, it sits under the team-mate the throw is for. The pointer is drawn at a fixed size on screen, so it stays readable from the low camera behind the corner flag where the disc is seen almost edge-on.'],
    [['Disc', 'Plane 1 × 1 m, scaled to 3.4 m (corner), 2.2 m (futsal corner) or 2.0 m (throw-in)'], ['Disc texture', '256 × 256 px: translucent gold fill, a bold gold ring and a pale centre dot'], ['Pointer', 'Sprite, 128 × 128 px gold chevron, constant screen size (no size attenuation)'], ['Pointer height', '2.35 m over the corner target · 2.25 m over a throw-in receiver'], ['Height', '4 cm above the pitch, polygon offset −3, no depth write'], ['Hidden', 'in replays and whenever you are not the taker']],
    ['Keep the disc filled, not just an outline: from the corner camera it is viewed at a grazing angle and a thin ring disappears.', 'The pointer has to read against crowd, grass and kits alike; the dark edge around the gold is doing that work.'], [SRC.target, SRC.targetUse], ['target', 'corner', 'throw-in', 'cross', 'set piece', 'pointer'], ['11-a-side', 'futsal'], ['mesh', 'texture'],
    () => { const g = new THREE.Group(); patch(g, 2.6); const m = flat(targetTexture(), 3.4, 3.4, { transparent: true, premultipliedAlpha: true, opacity: 0.95, depthWrite: false }); m.name = 'target-mark'; m.rotation.x = -Math.PI / 2; m.position.y = 0.04; g.add(m);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: pointerTexture(), transparent: true, depthWrite: false })); sp.name = 'target-pointer'; sp.scale.setScalar(0.9); sp.position.y = 2.35; g.add(sp);
      return { object: g, env: 'studio', floor: false, view: [0.2, 0.55, 1], zoom: 0.8 }; }));
  list.push(marker('selection-and-shadows', 'Selection ring and blob shadows', 'The ring under the player you control, and the flat shadows used under players and the ball.', ['The ring is green for the player you control and gold when the game is steering him for you. Blob shadows replace real shadow maps on low quality; the ball always has one, so its height reads even in mid-air.'],
    [['Selection ring', 'RingGeometry r 0.55–0.70 m, 28 segments, 90% opacity'], ['Ring colours', 'you #19f5a4 · assisted #f7c948'], ['Player shadow', 'Circle r 0.42 m, black 32%'], ['Ball shadow', 'Circle r 0.12 m, black 35%'], ['Heights', '3.3–3.7 cm above the pitch, no depth write']],
    ['Flat colours and primitives: restyle as textured quads (a soft radial shadow, a patterned ring) with the same radii so they still sit under the feet.'], [{ file: 'src/render/humanoid.ts', find: '// blob shadow and selection ring', label: 'Player shadow and ring', lines: 5 }, { file: 'src/render/matchView.ts', find: 'this.ballShadow = new THREE.Mesh', label: 'Ball shadow', lines: 3 }], ['cursor', 'controlled player', 'shadow', 'ring'], ['11-a-side', 'futsal', 'free kicks'], ['mesh'],
    (o) => { const g = new THREE.Group(); patch(g, 1.6); const h = figure(cardOf(HOME), royals.home, false, false); h.setSelected(true, o.ring === 'assisted' ? 0xf7c948 : 0x19f5a4); g.add(h.root); const d = drive(g, h, 'idle');
      h.root.userData.helper = true; h.root.traverse((x) => { if (x.name === 'blob-shadow' || x.name === 'select-ring') x.userData.keep = true; });
      const b = makeBallMesh(); b.userData.helper = true; b.castShadow = false; b.position.set(0.95, 0.5, 0.3); g.add(b); const s = new THREE.Mesh(new THREE.CircleGeometry(0.12, 12), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false })); s.name = 'ball-shadow'; s.rotation.x = -Math.PI / 2; s.position.set(0.95, 0.034, 0.3); g.add(s);
      return { object: g, env: 'studio', floor: false, update: (dt, t) => { d.update(dt, t); b.position.y = 0.11 + Math.abs(Math.sin(t * 2.4)) * 0.7; }, bounds: box(-1.2, 0, -1, 1.4, 1.9, 1), view: [0.3, 0.55, 1] }; },
    [{ key: 'ring', label: 'Ring', values: vals(['you', 'You (green)'], ['assisted', 'Assisted (gold)']) }]));
  list.push(marker('referee-cards', 'Yellow and red cards', 'The card that pops up over a player who is booked or sent off.', ['A screen-sized sprite: it stays the same size on screen wherever the camera is. It spins up from below, sways for two seconds over the offender’s head and fades.'],
    [['Texture', '64 × 88 px: white rounded edge, diagonal gradient, gloss highlight'], ['Yellow', '#fff07a → #f0b800'], ['Red', '#ff5a5a → #b80c18'], ['On screen', 'Sprite scale 0.05 × 0.069 (fraction of view height), no size attenuation, no depth test'], ['Position', '2.4–2.9 m above the player']],
    ['A higher-resolution card texture drops straight in (keep the 64 : 88 proportion). A true 3D card would need the pop-up animation in updateCards moved from sprite rotation to a mesh.'], [SRC.cards, { file: 'src/render/matchView.ts', find: 'private updateCards', label: 'Pop-up animation', lines: 12 }], ['booking', 'caution', 'sending off', 'referee', 'foul'], ['11-a-side', 'futsal'], ['sprite', 'texture'],
    () => { const g = new THREE.Group(); (['yellow', 'red'] as const).forEach((k, i) => { const m = flat(cardTexture(k), 0.64, 0.88, { transparent: true }); m.name = `${k}-card`; m.position.x = (i - 0.5) * 0.9; m.rotation.z = (0.5 - i) * 0.12; g.add(m); }); return { object: g, env: 'own', floor: false, view: [0, 0, 1], zoom: 0.85 }; }));
  list.push(marker('name-tag', 'Name tag and stamina bar', 'The "F. Lastname" label over your player and the opponent on the ball, with a thin stamina bar under yours.', ['Text drawn to a canvas and shown as a screen-sized sprite. A booked player’s name turns yellow with a small tilted card in front of it. The stamina bar is two plain sprites: a dark track and a fill that goes green, yellow, then red.'],
    [['Texture', '512 × 64 px, medium 32 px system sans, soft shadow, no outline'], ['Tag on screen', 'Sprite scale 0.24 × 0.03, anchored bottom-centre 1.98 m above the pitch'], ['Text colour', 'white · booked #ffd21f'], ['Bar on screen', '0.055 × 0.0032; track #0a0f1c at 55%'], ['Bar fill', 'above 60% #3ddc84 · above 30% #ffd21f · below #ff5a4d']],
    ['The font is the page’s system stack (Inter if installed). For a branded face, load the web font before the first match and change g.font in nameTagTexture.'], [SRC.tags, { file: 'src/render/matchView.ts', find: '// stamina: a thin bar', label: 'Stamina bar', lines: 11 }], ['label', 'player name', 'energy', 'stamina', 'booked', 'text'], ['11-a-side', 'futsal'], ['sprite', 'texture'],
    (o) => { const g = new THREE.Group(); const c = cardOf(HOME); const m = flat(nameTagTexture(nameTagText(c.name), o.state === 'booked'), 2.4, 0.3, { transparent: true }); m.name = 'name-tag'; g.add(m);
      const e = o.energy === 'low' ? 0.2 : o.energy === 'mid' ? 0.45 : 0.85; const W = 0.55;
      const bg = new THREE.Mesh(new THREE.PlaneGeometry(W, 0.032), new THREE.MeshBasicMaterial({ color: 0x0a0f1c, transparent: true, opacity: 0.55 })); bg.name = 'stamina-track'; bg.position.y = -0.14; g.add(bg);
      const fill = new THREE.Mesh(new THREE.PlaneGeometry(W * e, 0.032), new THREE.MeshBasicMaterial({ color: e > 0.6 ? 0x3ddc84 : e > 0.3 ? 0xffd21f : 0xff5a4d })); fill.name = 'stamina-fill'; fill.position.set(-(W * (1 - e)) / 2, -0.14, 0.001); g.add(fill);
      return { object: g, env: 'own', floor: false, background: 0x2a7a37, view: [0, 0, 1], zoom: 0.55, bounds: box(-0.8, -0.3, 0, 0.8, 0.3, 0) }; },
    [{ key: 'state', label: 'Player', values: vals(['normal', 'Normal'], ['booked', 'Booked (yellow)']) }, { key: 'energy', label: 'Stamina', values: vals(['high', 'High'], ['mid', 'Tiring'], ['low', 'Spent']) }]));

  // ---- weather and lighting
  const fx = (kind: 'rain' | 'snow'): AssetDef => ({
    id: kind, name: kind === 'rain' ? 'Rain' : 'Snow', category: 'Weather & lighting', kinds: ['particles', 'animated'], modes: ['11-a-side', 'free kicks'],
    summary: kind === 'rain' ? 'Thousands of short falling streaks in a box that follows the camera.' : 'Slow drifting flakes in a box that follows the camera.',
    description: [kind === 'rain' ? 'Each drop is a line segment drawn from its position back along its velocity, so faster drops make longer streaks. All drops fall the same slanted way, 16–22 m/s.' : 'Each flake is a point sprite falling at 1.1–2 m/s with a small sideways sway. Snow also dusts the pitch, tints the blade tips white and turns the ball orange.', 'Particles live in a 70 × 32 × 60 m volume wrapped around the camera target, so the whole stadium appears to have weather while only this box is simulated. Positions are updated on the CPU each frame.'],
    facts: kind === 'rain' ? [['Primitive', 'LineSegments, 1 draw call'], ['Count', '3,200 (1,400 on low quality)'], ['Colour', '#aec3d8 at 38%, no depth write'], ['Streak', '3.5% of a second of travel (about 0.6–0.8 m)'], ['Volume', '70 × 32 × 60 m around the camera target']] : [['Primitive', 'Points, 1 draw call'], ['Count', '2,200 (900 on low quality)'], ['Colour', 'white at 90%, size 0.09 m'], ['Fall speed', '1.1–2.0 m/s with sway'], ['Volume', '70 × 32 × 60 m around the camera target']],
    reskin: [NO_FILES, kind === 'rain' ? 'For a richer look, swap the lines for textured streak quads or add splash sprites on the pitch; the count is the budget (it is updated on the CPU every frame).' : 'Points have no texture today, so flakes are squares when close. Giving PointsMaterial a soft round map is the cheapest improvement.'],
    source: [SRC.weather, SRC.view], tags: ['weather', 'vfx', 'effect', 'precipitation', kind === 'rain' ? 'wet' : 'winter'],
    options: [{ key: 'detail', label: 'Detail', values: vals(['high', 'High'], ['low', 'Low (phones)']) }],
    build: (o) => { const w = new WeatherFx(kind, o.detail === 'low'); const c = new THREE.Vector3(); w.update(0.016, c, 0); const g = new THREE.Group(); g.add(w.object!); w.object!.name = kind; let acc = 0; return { object: g, env: 'own', floor: false, background: kind === 'rain' ? 0x1a2230 : 0x27313f, update: (dt, t) => { acc = t; w.update(dt, c, acc); }, bounds: box(-22, 2, -19, 22, 26, 19), view: [0.2, 0.05, 1], zoom: 0.5 }; },
  });
  list.push(fx('rain'), fx('snow'));
  list.push({
    id: 'match-lighting', name: 'Match lighting and sky', category: 'Weather & lighting', kinds: ['lights'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'Four lights, a flat sky colour and fog, for day and night, re-tinted for rain, snow and hot days.',
    description: ['There is no sky dome or environment map: the sky is the scene’s background colour, with distance fog in the same colour. A hemisphere light, a shadow-casting sun, a fill light from the opposite side and a little ambient light do the rest.', 'Rain dims the sun to 55% under a grey sky and pulls the fog in; snow dims it to 70% under a pale sky; a firm, hot day lifts it 15%. Output is sRGB with ACES filmic tone mapping at exposure 1.05.'],
    facts: [['Sky', 'day #9fd3ff · night #060a14 · rain #5d6875 / #0a0f18 · snow #b9c4cf / #141a24'], ['Fog', 'linear 140–420 m (rain 60–260 m, snow 50–240 m)'], ['Sun', 'Directional from (−40, 70, −50): day white × 2.8 · night #fff2cc × 2.4'], ['Shadows', '2048² map, PCF, covering ±60 m (±30 m futsal); high quality only'], ['Renderer', 'sRGB output, ACES filmic tone mapping, exposure 1.05']],
    reskin: [NO_FILES, 'Materials are tuned to this rig: with ACES tone mapping, saturated kit colours come out slightly muted and whites roll off. Judge any new art under these lights (this viewer uses the same renderer settings), not in a DCC viewport.', 'A sky dome or HDRI would be a new feature; if one is added, the fog colour should follow it or the stands will fade to the wrong colour.'],
    source: [SRC.lighting, SRC.view, { file: 'src/render/scene.ts', find: 'this.renderer.outputColorSpace', label: 'Renderer settings', lines: 3 }], tags: ['sun', 'sky', 'fog', 'shadows', 'tone mapping', 'night', 'day', 'ambient', 'hemisphere'],
    swatches: [{ label: 'Day sky', color: '#9fd3ff' }, { label: 'Night sky', color: '#060a14' }, { label: 'Rain sky', color: '#5d6875' }, { label: 'Snow sky', color: '#b9c4cf' }, { label: 'Night sun', color: '#fff2cc' }],
    options: [{ key: 'time', label: 'Time', values: vals(['day', 'Day'], ['night', 'Night']) }, { key: 'weather', label: 'Conditions', values: Object.entries(CONDITIONS).map(([k, c]) => ({ value: k, label: c.label })) }],
    build: (o) => {
      const night = o.time === 'night'; const c = CONDITIONS[o.weather ?? 'dry'] ?? CONDITIONS.dry; const s = new THREE.Scene(); const { sun } = makeLighting(s, night, true, 8); sun.intensity *= c.sun;
      const sky = c.sky ? c.sky[night ? 1 : 0] : (s.background as THREE.Color).getHex(); s.fog = null; s.background = null;
      const ground = new THREE.Mesh(new THREE.CircleGeometry(7, 48), new THREE.MeshLambertMaterial({ color: new THREE.Color(0x2f8f3f).multiply(new THREE.Color(...c.tint)) })); ground.name = '(preview grass)'; ground.userData.helper = true; ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; s.add(ground);
      const h = figure(cardOf(HOME), royals.home); h.root.position.x = -0.5; s.add(h.root); const k = figure(cardOf(AWAY, false, {}, 7), TEAM_BY_ID[AWAY].home); k.root.position.x = 0.6; k.root.rotation.y = -0.4; s.add(k.root);
      const g = new THREE.Group(); const d1 = drive(g, h, 'idle'), d2 = drive(g, k, 'idle'); const b = makeBallMesh(); b.position.set(0.1, 0.11, 0.7); s.add(b); for (const x of [h.root, k.root, b]) x.userData.helper = true; if (o.weather === 'snow') (b.material as THREE.MeshStandardMaterial).color.set(0xff8a3d);
      return { object: s, env: 'own', floor: false, background: sky, update: (dt, t) => { d1.update(dt, t); d2.update(dt, t); }, bounds: box(-1.6, 0, -1, 1.6, 2, 1.2), view: [0.5, 0.3, 1] };
    },
  });
  list.push({
    id: 'menu-stage', name: 'Menu stage', category: 'Weather & lighting', kinds: ['lights', 'mesh', 'animated'], modes: ['menus'],
    summary: 'The backdrop behind the selection screens: players idling and juggling on a dark studio floor, lit from behind in a team colour.',
    description: ['A separate small scene from the match: a 14 m dark navy disc, a ring in the accent colour (the colour of the team on screen) with a faint white one outside it, a white key light with shadows and a coloured rim light from behind. The camera drifts slowly from side to side.', 'Team select stands each side\'s best player there; Free Kick shows the taker you picked. The middle player juggles a ball with the same motion system as a match; the others stand idle.'],
    facts: [['Background and fog', '#050919, fog 10–34 m'], ['Floor', 'Circle r 14 m, #0b1436, roughness 0.62, metalness 0.15'], ['Accent ring', 'r 2.6–2.74 m at 90% (default #1557ff, set per team); a white ring r 3.3 m at 25%'], ['Key light', 'white × 2.6 from (4, 8, 6), 1024² shadows'], ['Rim light', 'accent colour × 2.6 from (−6, 5, −6)'], ['Players', 'spaced 1.6 m apart, turned slightly inward']],
    reskin: [NO_FILES, 'This is the first thing a player sees, and the cheapest scene to dress: a modelled plinth, tunnel or dressing room would replace the disc and ring without touching gameplay.'],
    source: [SRC.showcase], tags: ['menu', 'backdrop', 'home screen', 'showcase', 'studio', 'juggling'],
    swatches: [{ label: 'Background', color: '#050919' }, { label: 'Floor', color: '#0b1436' }, { label: 'Accent', color: '#1557ff' }],
    options: [teamOptions()],
    build: (o) => {
      const t = TEAM_BY_ID[o.team] ?? royals; const cam = new THREE.PerspectiveCamera(); const sc = new Showcase({ quality: 'high', camera: cam } as never);
      const own = sc.scene.children.length;
      sc.setPlayers([{ card: cardOf(t.id, false, {}, 7), kit: t.home, kitKey: `catalog:${serial++}` }, { card: cardOf(t.id), kit: t.home, kitKey: `catalog:${serial++}` }, { card: cardOf(t.id, true), kit: keeperKit(t.home, t.away), kitKey: `catalog:${serial++}`, keeper: true }]);
      sc.scene.children.slice(own).forEach((x) => { x.userData.helper = true; }); // (the players and their ball are catalogued on their own)
      sc.scene.fog = null; sc.scene.background = null; for (let i = 0; i < 40; i++) sc.frame(1 / 60, i / 60);
      return { object: sc.scene, env: 'own', floor: false, background: 0x050919, update: (dt, t) => sc.frame(dt, t + 0.67), bounds: box(-2.6, 0, -1.2, 2.6, 2, 1.2), view: [0.3, 0.2, 1] };
    },
  });
  list.push({
    id: 'interface', name: 'Menus and HUD (interface)', category: 'Markers & HUD', kinds: ['texture', 'animated'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: 'The look of everything that isn\'t the pitch: the mode tiles and their clips, team and player select, Ultimate Team cards and packs, the scoreboard and the broadcast graphics.',
    description: [
      'One visual language throughout: deep navy, electric blue and hot red, white block capitals, hard-edged panels with one cut corner, and a team\'s own colours wherever that team is on screen (its side of team select, its block on the scoreboard, the band behind a goal call).',
      'The main menu is five tiles sized by how often they\'re used, over a live highlights match under a colour wash. Each mode tile has a still and a four-to-six-second looped clip recorded from the game itself; the clip plays while the tile is under the cursor.',
      'Player cards carry a portrait: the player\'s own 3D model (head, hair, build, club shirt) rendered once off-screen, head and shoulders, and kept as an image. Nothing is drawn by hand, so any change to a model or a kit changes the cards with it.',
      'The scoreboard gives each side a block of its shirt colour with its crest oversized behind the name (cropped by the block, faded into the colour, a hatch and dots over the top), the score between them in white block numerals with a glow, and the clock on a tab underneath.',
    ],
    facts: [['Typefaces', 'Big Shoulders Display 700–900 (headings, numerals, the scoreboard) and Barlow Semi Condensed 500–700 (text); both open-licence (OFL), served with the game'],
      ['Colours', 'navy #04060e–#121b3d, blue #1557ff, red #ff2147, gold #ffd23f for money and ratings'],
      ['Menu clips', 'public/menu: ko, fut, futsal, fk as H.264 MP4 (no audio) with a JPEG still each'],
      ['Portraits', '208 × 260 px WebP, rendered at twice that and scaled down; one per frame as cards appear'],
      ['Card tiers', 'bronze, silver, gold, elite (the card\'s rarity), each with its own face, trim and sheen'],
      ['Flags', '36 nationalities and a world flag, drawn as SVG from bands, crosses, discs and stars (arms and lettering left off)'],
      ['Packs', 'four foil wrappers in the tier colours; opening one is a CSS and Web Animations sequence (charge, burst, deal, turn, and a build-up for an 84+ card)']],
    reskin: ['Colours, typefaces and the cut-corner shape are variables at the top of src/styles/base.css.', 'Menu clips: replace the files in public/menu (same names). Any MP4 the browser can play works; keep them short and silent.',
      'Cards and packs: src/styles/fut.css (the tier gradients are the --face and --pk variables). A drawn or photographed portrait can replace the rendered one by returning its address from portrait() in src/render/portraits.ts.',
      'Scoreboard and broadcast graphics: src/styles/hud.css; what each shows is in src/screens/match.ts.', 'Flags: the descriptions in src/ui/flags.ts; an image per country could replace flagSvg().'],
    source: [{ file: 'src/styles/base.css', find: ':root {', label: 'Colours, type and shapes', lines: 30 }, { file: 'src/screens/home.ts', find: 'const TILES', label: 'The mode tiles', lines: 8 },
      { file: 'src/render/portraits.ts', find: 'function render(', label: 'Rendering a portrait', lines: 24 }, { file: 'src/styles/hud.css', find: '.hud .scoreboard {', label: 'The scoreboard', lines: 20 }],
    tags: ['ui', 'interface', 'menu', 'hud', 'scoreboard', 'cards', 'packs', 'fonts', 'clips', 'video', 'portrait'],
    swatches: [{ label: 'Navy', color: '#0a1024' }, { label: 'Blue', color: '#1557ff' }, { label: 'Red', color: '#ff2147' }, { label: 'Gold', color: '#ffd23f' }],
    html: `<div class="block"><h3>Menu clips</h3>${['ko', 'fut', 'futsal', 'fk'].map((c) => `<p>${{ ko: 'Kick Off', fut: 'Ultimate Team', futsal: 'Futsal', fk: 'Free Kick' }[c]}</p><video controls muted loop playsinline preload="none" poster="../menu/${c}.jpg" src="../menu/${c}.mp4" style="width:100%;max-width:420px"></video>`).join('')}</div>`,
    build: () => {
      // (a scoreboard-shaped plate in the two colours, to stand for it in the viewer)
      const g = new THREE.Group(); const plate = (w: number, x: number, c: number) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, 0.03), new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 })); m.position.set(x, 0.2, 0); return m; };
      g.add(plate(0.46, -0.37, 0x1557ff), plate(0.26, 0, 0x0a1024), plate(0.46, 0.37, 0xff2147));
      const tab = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.03), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 })); tab.position.set(0, 0.08, 0); g.add(tab);
      return { object: g, env: 'studio', bounds: box(-0.6, 0, -0.05, 0.6, 0.3, 0.05) };
    },
  });
  list.push({
    id: 'commentary', name: 'Match commentary (two voices)', category: 'Audio', kinds: ['audio'], modes: ['11-a-side', 'futsal'],
    summary: 'The broadcast booth: a lead commentator calling the play and a co-commentator reading the game, reacting to everything that happens on the pitch, naming the players.',
    description: [
      'Two voices trade like a television broadcast. The lead (lighter, quicker) calls the action as it happens: the man on the ball, the shot, the save, the goal and the score, the cards, the restarts. The co-commentator (deeper, measured) follows up on the bigger moments, talks you through the replay, and fills the lulls with the lead, from what the game is doing (early on, goalless, level, one side ahead, the closing stages).',
      'Every line is pre-recorded audio, made offline with Kokoro, an open-weight text-to-speech model, in two of its stock British voices (no real person’s voice is copied). Players are named through separate name clips, one set per team, so any line works with anyone, and every one of the 720 players can be called.',
      'Each line is given a delivery for its moment: the goal call is screamed (the voice up the best part of an octave, the vowel held), a shot or a save is called out, a through ball or a cross builds (rising, pressing on), a near miss is groaned (high, then falling away), the build-up to a penalty is tense, and the talk between them is conversational. The tune of every line is nudged a little differently, so no two sound alike.',
      'They talk like two people in a booth: one picks up quickly from the other, the co-commentator’s reaction often comes in over the end of the lead’s call, and in the lulls they hand over to each other by name, reply without missing a beat, finish each other’s sentences and now and then cut in. Names are said with the voice carrying on, or running straight into what the player does (“Zimmermann... shoots!”).',
      'In the game, a director decides who says what: a goal cuts in on anything, a call is dropped if its moment has passed, the same line never comes twice running, and the crowd dips under the voices.',
    ],
    facts: [['Voices', 'Lead (Neil Fairbank): Kokoro bm_george, with am_puck’s liveliness · co-commentator (Callum Hale): Kokoro bm_lewis, with 40% of am_echo’s timbre to clear its rasp'], ['Lines', '418, for 123 situations and 47 exchanges (five of them the two introducing themselves)'], ['Timing', 'Handovers between the voices in 0.1–0.3 s, reactions over the end of a call, and cues in lines.txt for the exchanges (overlaps, pauses, cut-ins)'], ['Names', '720 players × 3 deliveries (in passing, called out, leading into the action) + 40 teams'],
      ['Delivery', 'Ten (calm, warm, lively, excited, goal, build, tense, anguish, rue, gloom), reshaped from the synthesised speech with Praat’s PSOLA: pitch contour and timing move, the voice’s timbre stays'],
      ['Format', 'MP3, mono 24 kHz, 40 kb/s, packed as sprites (one per voice, one per team) with a JSON manifest of byte offsets'],
      ['Size', '24 MB in all (about 76 kb/s, VBR); a match loads about 8.8 MB (the two line sprites and the names of the teams on the pitch), decoded clip by clip as they’re said'], ['Setting', 'Settings → Commentary, and in the pause menu']],
    reskin: ['Lines: edit tools/commentary/lines.txt (category, voice, energy, text, and optionally a delivery) and run npm run commentary; only the changed lines are re-synthesised.',
      'Delivery: the presets are in tools/commentary/emotion.py, and which category gets which in EMOTION in generate.py.',
      'Voices: set VOICES in tools/commentary/generate.py to any Kokoro voice (or swap the synthesis for another model or recorded actors, as long as it writes the same manifest).',
      'Behaviour (when each line is said, how often, what cuts in on what) is in src/commentary/director.ts.'],
    source: [{ file: 'tools/commentary/lines.txt', find: '# --- before kick-off', label: 'The line bank', lines: 30 }, { file: 'src/commentary/director.ts', find: 'export class CommentaryDirector', label: 'The director: who says what, and when', lines: 40 },
      { file: 'tools/commentary/generate.py', find: 'VOICES = {', label: 'Voices and delivery by situation', lines: 24 },
      { file: 'tools/commentary/emotion.py', find: 'PRESETS = {', label: 'The deliveries', lines: 12 }],
    tags: ['audio', 'commentary', 'commentator', 'voice', 'speech', 'tts', 'broadcast'],
    html: `<div class="block"><h3>Listen</h3><p>Before kick-off: Neil Fairbank and Callum Hale introduce themselves</p><audio controls preload="none" src="../commentary/samples/intro.mp3"></audio><p>A passage of play</p><audio controls preload="none" src="../commentary/samples/play.mp3"></audio><p>A goal, and the replay</p><audio controls preload="none" src="../commentary/samples/goal.mp3"></audio><p>The two of them in a lull</p><audio controls preload="none" src="../commentary/samples/booth.mp3"></audio></div>`,
    build: () => {
      // (a broadcast microphone, to stand for it in the viewer)
      const g = new THREE.Group(); const dark = new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.5, metalness: 0.4 });
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.028, 0.26, 24), dark); handle.position.y = 0.13;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.06, 24, 16), new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.35, metalness: 0.8, wireframe: false })); head.position.y = 0.31;
      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.06, 0.09), new THREE.MeshStandardMaterial({ color: 0x19f5a4, roughness: 0.6 })); flag.position.y = 0.23;
      g.add(handle, head, flag);
      return { object: g, env: 'studio', bounds: box(-0.08, 0, -0.08, 0.08, 0.38, 0.08) };
    },
  });
  list.push({
    id: 'crowd-sound', name: 'Crowd sound and chants', category: 'Audio', kinds: ['audio'], modes: ['11-a-side', 'futsal', 'free kicks'],
    summary: 'The ground, from real football crowd recordings: a murmur, a roar that follows the danger, oohs, boos, applause and goal roars. Over it, terrace chants at the opposition by name, sung by a crowd of text-to-speech voices.',
    description: [
      'The stadium is made of real crowds from Freesound, all under licences that allow commercial use (credits below). Three beds loop under the match: a full ground’s murmur, a 60,000-strong roar mixed in as the ball nears goal, and booing for time-wasting. Each is read at two points half its length apart, one per ear, so the ground is wide. One-shots answer the play: goal roars, a near miss’s “ooh”, boos and whistles for a foul, applause for a save.',
      'In the lulls the home end sings: at the other side’s keeper and best players by name (“His dick is offside”, “He’s got a tiny willy”, “[name], you’re a wanker”), at their team (“Same old [team], always cheating”, “Who are ya?”), at the referee, or for its own side. After a home goal, “You’re not singing anymore”; their keeper’s goal kick, the rising “ooooh… you’re shit, aaah”.',
      'The chants are sung by forty voices: Kokoro text-to-speech voices (16 stock voices and blends, no real person’s), each syllable held on its note with Praat’s PSOLA, every performer a touch off in pitch and timing, then put far across a stadium (distance, effort, a long reverb). Names are sung separately and laid into each chant on the beat as it plays. The tunes are original.',
    ],
    facts: [['Beds', 'Murmur 80 s, roar 60 s, booing 30 s; seamless loops (3 s cross-fade), mono 48 kHz, 64 kb/s'], ['Reactions', '19 clips: goal ×3, cheer, ooh ×6, huuu, boo ×3, foul, whistles, applause ×4'],
      ['Chants', '14, at 120 bpm, 40 performers each; names for 56 teams (keeper, best forward, best player, and the team), one sprite per team'],
      ['Size', '10.8 MB in all; a match loads about 4.2 MB'], ['Credits', 'Sandermotions, felix.blume, craigsmith, PARROT_, FoolBoyMedia, Rosachoque, blaukreuz, cognito perceptu (CC0); Quistard (CC BY 3.0), Processaurus, avakas (CC BY 4.0): full list in the game under Settings → Credits']],
    reskin: ['Chants: edit tools/crowd/chants.py (syllables on a beat grid with notes, and name slots) and run npm run crowd; the sung syllables are cached.',
      'The stadium (distance, reverb, loudness) is tools/crowd/stadium.py, applied as the files are assembled, so it can be changed without singing again.',
      'Recordings: the cuts are in tools/crowd/generate.py (BEDS, SHOTS), the sources (with their licences) in tools/crowd/sources.json.',
      'Behaviour (what the crowd does when, which chant for which moment) is in src/app/crowdDirector.ts.'],
    source: [{ file: 'tools/crowd/chants.py', find: 'CHANTS = {', label: 'The chant book', lines: 40 }, { file: 'src/app/crowdDirector.ts', find: 'export class CrowdDirector', label: 'The director', lines: 40 },
      { file: 'tools/crowd/sing.py', find: 'def sing(', label: 'Singing a syllable', lines: 30 }, { file: 'tools/crowd/stadium.py', find: 'def stadium(', label: 'The stadium', lines: 20 }],
    tags: ['audio', 'crowd', 'fans', 'chants', 'singing', 'stadium', 'atmosphere', 'boo', 'cheer'],
    html: `<div class="block"><h3>Listen</h3><p>A passage of play: a chant with a name in it, the roar building into an “ooh”, a foul booed, a goal and the song after it</p><audio controls preload="none" src="../crowd/samples/demo.mp3"></audio><p>“His dick is offside”</p><audio controls preload="none" src="../crowd/samples/offside.mp3"></audio><p>Their keeper’s goal kick</p><audio controls preload="none" src="../crowd/samples/goalkick.mp3"></audio><p>“Same old Blancos, always cheating”</p><audio controls preload="none" src="../crowd/samples/cheating.mp3"></audio></div>`,
    build: () => {
      // (a megaphone, to stand for it in the viewer)
      const g = new THREE.Group(); const red = new THREE.MeshStandardMaterial({ color: 0xd2283c, roughness: 0.45 }); const white = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 });
      const horn = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.04, 0.32, 32, 1, true), red); horn.rotation.z = Math.PI / 2; horn.position.set(0.05, 0.18, 0);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.012, 12, 40), white); rim.rotation.y = Math.PI / 2; rim.position.set(-0.11, 0.18, 0);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.04), white); grip.position.set(0.12, 0.08, 0);
      g.add(horn, rim, grip);
      return { object: g, env: 'studio', bounds: box(-0.14, 0, -0.13, 0.22, 0.31, 0.13) };
    },
  });
  list.push({
    id: 'sound-effects', name: 'Sound effects', category: 'Audio', kinds: ['audio'], modes: ['11-a-side', 'futsal', 'free kicks', 'menus'],
    summary: 'The game itself, from real recordings: kicks, touches, headers, footsteps, slides, falls, the keeper’s gloves, bounces, the post, the whistle, rain. Placed on the pitch, in a kit for each surface, subtle under the crowd. And a clean designed set for the menus.',
    description: [
      'The pitch sounds are cut from field recordings on Freesound, all under licences that allow commercial use (credits below). Each recording’s hits are found by their onsets and trimmed to single clean ones, then levelled; the cleanest (over the background, and with a ball’s colour rather than a bump of wind) are kept, a few from each recording.',
      'In a match a pass, a shot, a first touch, a header, a slide, a fall, a dive, a catch or a parry, a bounce and every foot put down near the ball has its sound, quieter further from the ball and panned across the view. The surface picks the kit: grass; a soaked pitch with squelching steps, spray off the ball and light rain falling; snow, crunching and muffled; the futsal court’s hard floor, squeaking soles and the boards.',
      'The menus have their own designed sounds: a tick for each move of the cursor, a pluck for choosing and going back, a switch’s click, swooshes for panels and screens, a card’s flick, coins, a refusal, and a pack’s sparkle, chimes and boom.',
    ],
    facts: [['Pitch', '174 clips in 15 pools: kicks (grass, hall), touches, bounces (grass, court), steps (grass, wet, snow, court), squeaks, slides, bodies, catches, the post, the boards; the whistle short, long and full time'],
      ['Menus', '13 sounds: move, select, back, toggle, open, close, whoosh, card, reveal, boom, coins, chime, error'], ['Size', '1 MB in all, with a 26 s rain loop (mono 48 kHz mp3 sprites)'],
      ['Levels', 'Footsteps about 20 dB under the crowd; a kick’s peak about level with it'], ['Credits', '45 recordings: 43 CC0; Zabuhailo, 14GPanskaValaChristoffer (CC BY 4.0). Full list in the game under Settings → Credits']],
    reskin: ['Pools (which recordings, how long a hit, how many, how clean): POOLS in tools/sfx/generate.py; the sources and their licences in tools/sfx/sources.json. Run npm run sfx.',
      'The menu sounds are synthesised in ui_sounds() in tools/sfx/generate.py (notes, swooshes, a little room).',
      'Levels, the surface kits and what plays when are in src/app/pitchSfx.ts (LV, KITS).'],
    source: [{ file: 'src/app/pitchSfx.ts', find: 'export class PitchSfx', label: 'On the pitch', lines: 40 }, { file: 'tools/sfx/generate.py', find: 'POOLS = {', label: 'The pools', lines: 24 },
      { file: 'tools/sfx/generate.py', find: 'def ui_sounds(', label: 'The menu sounds', lines: 30 }],
    tags: ['audio', 'sfx', 'sound effects', 'kick', 'footsteps', 'whistle', 'rain', 'snow', 'ui', 'menu'],
    html: `<div class="block"><h3>Listen</h3><p>Eighteen seconds of a match on grass, as the game mixes it (with the crowd’s murmur under it)</p><audio controls preload="none" src="../sfx/samples/grass.mp3"></audio><p>In the rain</p><audio controls preload="none" src="../sfx/samples/rain.mp3"></audio><p>In the snow</p><audio controls preload="none" src="../sfx/samples/snow.mp3"></audio><p>Futsal, indoors</p><audio controls preload="none" src="../sfx/samples/futsal.mp3"></audio><p>The menus: moving, choosing, a switch, a panel, a card, going back, a refusal, coins, and a pack opened</p><audio controls preload="none" src="../sfx/samples/menus.mp3"></audio></div>`,
    build: () => {
      // (a whistle, to stand for them in the viewer)
      const g = new THREE.Group(); const metal = new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.25, metalness: 0.9 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.07, 32), metal); body.rotation.x = Math.PI / 2; body.position.set(0, 0.06, 0);
      const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.035, 0.05), metal); mouth.position.set(0.07, 0.085, 0);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.005, 8, 24), metal); ring.position.set(-0.07, 0.08, 0);
      g.add(body, mouth, ring);
      return { object: g, env: 'studio', bounds: box(-0.1, 0, -0.06, 0.13, 0.12, 0.06) };
    },
  });
  list.push({
    id: 'menu-music', name: 'Menu music', category: 'Audio', kinds: ['audio'], modes: ['menus'],
    summary: 'A shuffled playlist behind the menus, every song at the same loudness, with a now-playing pill (title, artist, skip) in the top bar.',
    description: [
      'Royalty-free songs play behind the menus in a random order, every song once before any repeats, and fade out for a match or a duel (the same song picks up where it left off after).',
      'Each song is levelled by its integrated loudness (EBU R128) with one fixed gain to -14 LUFS, so none is louder or quieter than the last; the mix itself is untouched.',
      'The radio pill in the top bar shows the song and its artist, how far in it is, and skips to the next one.',
    ],
    facts: [['Songs', '5: Everyday Is a Holiday (Queens of Ocean 11 · Brotheration Records), Pasos de Fuego and Samba do Coração da Cidade (Djovan), My Flow (Evgeny Bardyuzha), No Limit (VoiceEmpireRecords)'],
      ['Loudness', 'Came in at -9.0 to -13.6 LUFS; all now -14.4 LUFS (within 0.1 dB), peaks -1.5 dBTP or below'], ['Size', '12.8 MB, streamed one song at a time (128 kb/s stereo)']],
    reskin: ['Add or change songs: tools/music/playlist.json and tools/music/originals/, then npm run music.', 'The pill: src/ui/radio.ts and .radio in src/styles/base.css. The player (level, fades, shuffle): src/app/music.ts.'],
    source: [{ file: 'src/app/music.ts', find: 'class MenuMusic', label: 'The player', lines: 30 }, { file: 'tools/music/build.py', find: 'def main(', label: 'Levelling', lines: 20 }],
    tags: ['audio', 'music', 'playlist', 'radio', 'menu', 'loudness'],
    html: `<div class="block"><h3>Listen</h3><p>Pasos de Fuego, Djovan</p><audio controls preload="none" src="../music/pasos-de-fuego.mp3"></audio><p>My Flow, Evgeny Bardyuzha</p><audio controls preload="none" src="../music/my-flow.mp3"></audio></div>`,
    build: () => {
      // (a pair of headphones, to stand for it in the viewer)
      const g = new THREE.Group(); const dark = new THREE.MeshStandardMaterial({ color: 0x1b2340, roughness: 0.4 }); const blue = new THREE.MeshStandardMaterial({ color: 0x4a93ff, roughness: 0.35 });
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.012, 12, 40, Math.PI), dark); band.position.y = 0.12;
      for (const sx of [-1, 1]) { const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.035, 28), blue); cup.rotation.z = Math.PI / 2; cup.position.set(sx * 0.11, 0.1, 0); g.add(cup); }
      g.add(band);
      return { object: g, env: 'studio', bounds: box(-0.14, 0.05, -0.05, 0.14, 0.25, 0.05) };
    },
  });
  list.push({
    id: 'highlights-reel', name: 'Highlights of the day', category: 'Markers & HUD', kinds: ['animated'], modes: ['11-a-side', 'futsal', 'menus'],
    summary: 'Goals submitted from their replays (3 a day each), rated by an algorithm, and the day’s top three shown as a TV highlights reel; the dev can pick the three instead.',
    description: [
      'On a goal’s replay, ★ Submit highlight sends the recorded frames (the ball, every player’s place and pose: about 115 kB for an 11-a-side goal) and shows how many submissions are left today.',
      'Each goal is rated 1-100 from its replay alone: distance, power, bend, where it went in, a volley, header or chip, a dribble past players, and the move before it. The server rates it again itself.',
      'The reel: an opening sting, then No. 3 to No. 1, each a title card (kind of goal, scorer, fixture, minute, rating, the anonymous submitter) and the goal on the replay cameras under a caption. With ?debug, Choose the reel sets the three by hand.',
    ],
    facts: [['Limits', '3 a day per player (device), 8 per network address, 500 in all; kept 7 days'], ['Replay', '15 fps, places to 1 cm, joints to a byte per component, delta-coded and gzipped'],
      ['Storage', 'On the device: today’s submissions only (3 at most, under half a megabyte); an optional shared server is ready in server/highlights'], ['Manual mode', 'Needs the server’s ADMIN_KEY (a Cloudflare secret), entered on the dev’s device']],
    reskin: ['The rating’s weights: scoreReplay() in shared/highlights.ts (the server uses the same file).', 'Limits: HIGHLIGHTS in shared/highlights.ts. The reel’s look: src/styles/highlights.css.'],
    source: [{ file: 'shared/highlights.ts', find: 'export function scoreReplay', label: 'The rating', lines: 40 }, { file: 'server/highlights/src/worker.ts', find: 'async function submit', label: 'The server', lines: 24 }],
    tags: ['highlights', 'replay', 'reel', 'goal of the day', 'top 3', 'submit', 'ugc'],
    build: () => {
      // (a little trophy, to stand for it in the viewer)
      const g = new THREE.Group(); const gold = new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.3, metalness: 0.8 });
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.035, 0.1, 32, 1, true), gold); cup.position.y = 0.16;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.06, 12), gold); stem.position.y = 0.08;
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.03, 0.09), new THREE.MeshStandardMaterial({ color: 0x1b2340, roughness: 0.5 })); base.position.y = 0.035;
      g.add(cup, stem, base);
      return { object: g, env: 'studio', bounds: box(-0.08, 0.02, -0.08, 0.08, 0.22, 0.08) };
    },
  });
  return list;
}
