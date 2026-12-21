import * as THREE from 'three';
import { rosterOf, type Team } from '@shared/teams';
import { pitchTexture, textTexture } from './kits';

import { CAGE_BOARD, CAGE_GAP, CAGE_HEIGHT, type PitchSpec } from '../game/pitch';
import type { Match } from '../game/match';
import { Turf } from './turf';
import { rollerzBoard } from './ads';
import { crowdAtlas, crowdRenderer } from './crowd';
import { CrowdMesh, type CrowdSeat } from './crowdMesh';
import { playerModels } from './models';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Fans' own clothes (shirts, jackets) and trousers. */
const CASUAL = ['#1d2a44', '#1b1b1d', '#3a3d44', '#8a8f99', '#e6e6e6', '#a8262d', '#5b6140', '#3c5a85', '#b9a37e', '#5a1f2b', '#24452f', '#7ea7d8', '#c56a2a'];
const LEGS = ['#2e4466', '#1f2c44', '#18181a', '#18181a', '#55585e', '#a3916d', '#3b3f47'];

/** A row of stadium seats (backs), tiled along each row: the stand's seat colour with shadowed gaps between. */
function seatTexture(color: string): THREE.Texture {
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64; const cx = cv.getContext('2d');
  if (cx && typeof cx.fillRect === 'function') {
    const c = new THREE.Color(color); const hex = (k: number) => `#${c.clone().multiplyScalar(k).getHexString()}`;
    cx.clearRect(0, 0, 64, 64);
    cx.fillStyle = hex(0.55); cx.fillRect(6, 10, 52, 54);
    const g = cx.createLinearGradient(0, 6, 0, 60); g.addColorStop(0, hex(1.15)); g.addColorStop(1, hex(0.8));
    cx.fillStyle = g; cx.beginPath(); cx.moveTo(10, 60); cx.lineTo(8, 14); cx.quadraticCurveTo(8, 4, 20, 4); cx.lineTo(44, 4); cx.quadraticCurveTo(56, 4, 56, 14); cx.lineTo(54, 60); cx.closePath(); cx.fill();
  }
  const t = new THREE.CanvasTexture(cv); t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export class Stadium {
  group = new THREE.Group();
  /** The crowd (the impostors; null if it's the fallback blocks). */
  crowdMesh: CrowdMesh | null = null;
  readonly lights: THREE.Group = Object.assign(new THREE.Group(), { name: 'floodlights' });
  pitchMaterial!: THREE.MeshLambertMaterial;
  /** Natural grass (11-a-side; futsal is played on a court). */
  turf: Turf | null = null;
  /** The LED perimeter boards: each cycles between its own ad and Rollerz (all together now and then, as a takeover). */
  private leds: Array<{ mat: THREE.MeshBasicMaterial; own: THREE.Texture; led: THREE.Texture; alt: THREE.Texture; i: number }> = [];
  private ledScroll = new Set<THREE.Texture>();
  private ledPhase = -1;

  constructor(public spec: PitchSpec, home: Team, away: Team, public night: boolean, lowDetail: boolean, weather = 'none') {
    const { length: L, width: W } = spec;
    // Pitch surface + surrounding grass apron
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshLambertMaterial({ color: night ? 0x1a2230 : 0x5c6670 }));
    ground.name = 'ground'; ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05; this.group.add(ground);
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(L + 30, W + 30), new THREE.MeshLambertMaterial({ color: spec.futsal ? 0x1c2a44 : weather === 'snow' ? 0xb8c0cc : weather === 'rain' ? 0x1f5a2a : 0x22622c }));
    apron.name = 'apron'; apron.rotation.x = -Math.PI / 2; apron.position.y = -0.02; apron.receiveShadow = true;
    this.group.add(apron);
    if (spec.futsal) {
      this.pitchMaterial = new THREE.MeshLambertMaterial({ map: pitchTexture(L, W, spec.futsal) });
      const pitch = new THREE.Mesh(new THREE.PlaneGeometry(L, W), this.pitchMaterial);
      pitch.name = 'court'; pitch.rotation.x = -Math.PI / 2; pitch.position.y = 0; pitch.receiveShadow = true;
      this.group.add(pitch);
    } else {
      this.turf = new Turf(spec, pitchTexture(L, W, false), weather, lowDetail ? 0 : 14);
      this.pitchMaterial = this.turf.base; this.group.add(this.turf.group);
    }

    for (const s of [-1, 1]) this.group.add(this.buildGoal(s));
    if (spec.futsal) this.group.add(this.buildCage(home));
    this.buildStands(home, away, lowDetail);
    this.buildAdBoards(home, away);
    this.buildFloodlights();
    this.group.add(this.lights);
  }

  /** Futsal's cage (cage-football style): solid boards along the touchlines and goal lines, open at the goal mouths,
   *  with a wire fence on posts above them. The ball plays off it (ball.ts, offCage). The fence is a see-through
   *  chain-link texture, so the cameras outside it still see the court. */
  private buildCage(home: Team): THREE.Group {
    const { length: L, width: W, goalWidth: gw, goalHeight: gh } = this.spec;
    const g = new THREE.Group(); g.name = 'futsal-cage';
    const hx = L / 2 + CAGE_GAP, hz = W / 2 + CAGE_GAP, T = 0.1, B = CAGE_BOARD, H = CAGE_HEIGHT;
    const board = new THREE.MeshLambertMaterial({ color: 0x14213a });
    const rail = new THREE.MeshLambertMaterial({ color: new THREE.Color(home.home.primary).lerp(new THREE.Color(0xffffff), 0.35) });
    const post = new THREE.MeshLambertMaterial({ color: 0x2a3344 });
    // chain link: a diamond mesh, alpha-tested so it reads as wire from any distance (mipmapped: it greys out far off)
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const cx = cv.getContext('2d');
    if (cx && typeof cx.stroke === 'function') { // (a bare test canvas draws nothing)
      cx.strokeStyle = 'rgba(205,214,228,0.95)'; cx.lineWidth = 3;
      cx.beginPath(); cx.moveTo(0, 32); cx.lineTo(32, 0); cx.lineTo(64, 32); cx.lineTo(32, 64); cx.closePath(); cx.stroke();
    }
    const link = new THREE.CanvasTexture(cv); link.wrapS = link.wrapT = THREE.RepeatWrapping; link.colorSpace = THREE.SRGBColorSpace; link.anisotropy = 4;
    const fence = (len: number) => {
      const t = link.clone(); t.repeat.set(len / 0.18, (H - B) / 0.18); t.needsUpdate = true;
      return new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
    };
    // one stretch of wall from (x0, z0) to (x1, z1): the board, its top rail, the fence above, posts along it
    const wall = (x0: number, z0: number, x1: number, z1: number, out: { x: number; z: number }, from = 0) => {
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.05) return; const mx = (x0 + x1) / 2 + out.x * T / 2, mz = (z0 + z1) / 2 + out.z * T / 2; const ry = Math.atan2(-(z1 - z0), x1 - x0);
      if (from < B) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(len, B - from, T), board); b.name = 'cage-board'; b.position.set(mx, from + (B - from) / 2, mz); b.rotation.y = ry; b.receiveShadow = true; g.add(b);
        const top = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, T + 0.04), rail); top.name = 'cage-rail'; top.position.set(mx, B, mz); top.rotation.y = ry; g.add(top);
      }
      const y0 = Math.max(B, from); const f = new THREE.Mesh(new THREE.PlaneGeometry(len, H - y0), fence(len)); f.name = 'cage-fence'; f.position.set(mx, (H + y0) / 2, mz); f.rotation.y = ry; f.renderOrder = 2; g.add(f);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.05), post); cap.name = 'cage-rail'; cap.position.set(mx, H, mz); cap.rotation.y = ry; g.add(cap);
      const n = Math.max(1, Math.round(len / 3));
      for (let i = 0; i <= n; i++) { const u = i / n; const p = new THREE.Mesh(new THREE.BoxGeometry(0.07, H - y0, 0.07), post); p.name = 'cage-post'; p.position.set(x0 + (x1 - x0) * u + out.x * T, (H + y0) / 2, z0 + (z1 - z0) * u + out.z * T); g.add(p); }
    };
    for (const s of [-1, 1]) {
      wall(-hx, s * hz, hx, s * hz, { x: 0, z: s });                                          // the touchline walls
      wall(s * hx, gw / 2 + 0.06, s * hx, hz, { x: s, z: 0 }); wall(s * hx, -hz, s * hx, -gw / 2 - 0.06, { x: s, z: 0 }); // the goal-line walls, either side of the goal
      wall(s * hx, -gw / 2 - 0.06, s * hx, gw / 2 + 0.06, { x: s, z: 0 }, gh);              // the fence over the goal
    }
    return g;
  }

  private buildGoal(side: number): THREE.Group {
    const { goalWidth: gw, goalHeight: gh, length: L } = this.spec;
    const g = new THREE.Group(); g.name = 'goal';
    const depth = this.spec.futsal ? 1.0 : 2.2;
    const post = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const r = 0.06;
    const mk = (name: string, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, rz = 0) => { const m = new THREE.Mesh(geo, post); m.name = name; m.position.set(x, y, z); m.rotation.set(rx, 0, rz); m.castShadow = true; g.add(m); };
    const postGeo = new THREE.CylinderGeometry(r, r, gh, 8), barGeo = new THREE.CylinderGeometry(r, r, gw + r * 2, 8), backGeo = new THREE.CylinderGeometry(r * 0.6, r * 0.6, depth, 6);
    const x = side * L / 2;
    mk('post', postGeo, x, gh / 2, -gw / 2); mk('post', postGeo, x, gh / 2, gw / 2); mk('crossbar', barGeo, x, gh, 0, Math.PI / 2);
    mk('net-stay', backGeo, x + side * depth / 2, gh - 0.3, -gw / 2, 0, Math.PI / 2); mk('net-stay', backGeo, x + side * depth / 2, gh - 0.3, gw / 2, 0, Math.PI / 2);
    mk('back-post', postGeo.clone().scale(0.6, (gh - 0.3) / gh, 0.6), x + side * depth, (gh - 0.3) / 2, -gw / 2); mk('back-post', postGeo.clone().scale(0.6, (gh - 0.3) / gh, 0.6), x + side * depth, (gh - 0.3) / 2, gw / 2);
    // Net: semi-transparent grid planes
    const net = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, wireframe: true, depthWrite: false });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(gw, gh - 0.3, Math.round(gw * 3), Math.round(gh * 3)), net); back.name = 'net-back'; back.position.set(x + side * depth, (gh - 0.3) / 2, 0); back.rotation.y = Math.PI / 2; g.add(back);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(depth, gw, 4, Math.round(gw * 3)), net); top.name = 'net-top'; top.position.set(x + side * depth / 2, gh - 0.15, 0); top.rotation.set(Math.PI / 2, 0, 0); g.add(top);
    for (const z of [-1, 1]) { const sd = new THREE.Mesh(new THREE.PlaneGeometry(depth, gh - 0.15, 4, 6), net); sd.name = 'net-side'; sd.position.set(x + side * depth / 2, (gh - 0.15) / 2, z * gw / 2); g.add(sd); }
    return g;
  }

  private buildStands(home: Team, away: Team, lowDetail: boolean) {
    const { length: L, width: W, futsal } = this.spec;
    const concrete = new THREE.MeshLambertMaterial({ color: this.night ? 0x4a5566 : 0x6b7684 });
    // raked rows: each a step of concrete with a row of seats along its back (rows of 0.75 m, rising 0.5 m)
    const rows = futsal ? 7 : 14, rise = 0.5, tread = 0.75, base = 0.9; // (base: the front wall above the apron)
    const gap = futsal ? 6 : 10;
    const standGroup = new THREE.Group(); standGroup.name = 'stands';
    const seats: CrowdSeat[] = [];
    const seatTex = seatTexture(home.stadium.seats);
    const seatMat = new THREE.MeshLambertMaterial({ map: seatTex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
    const profile = new THREE.Shape(); profile.moveTo(0, 0); profile.lineTo(0, base);
    for (let r = 0; r < rows; r++) { profile.lineTo(r * tread, base + r * rise); profile.lineTo((r + 1) * tread, base + r * rise); }
    const top = base + (rows - 1) * rise; profile.lineTo(rows * tread, top + 1.1); profile.lineTo(rows * tread + 0.3, top + 1.1); profile.lineTo(rows * tread + 0.3, 0); profile.lineTo(0, 0);
    let standNo = 0;
    const addStand = (len: number, cx: number, cz: number, rotY: number) => {
      const g = new THREE.Group(); g.name = 'stand'; const no = standNo++;
      const body = new THREE.ExtrudeGeometry(profile, { depth: len, bevelEnabled: false, steps: 1 });
      body.rotateY(-Math.PI / 2); body.translate(len / 2, 0, 0); // (the profile runs back from the pitch; extruded along the stand)
      const step = new THREE.Mesh(body, concrete); step.name = 'tier'; step.receiveShadow = true; g.add(step);
      // aisles: a stairway every ~14 m; the seats are blocks between them
      const blocks = Math.max(1, Math.round(len / 14)); const aisle = 1.2; const blockLen = (len - aisle * (blocks - 1)) / blocks;
      const backs: THREE.BufferGeometry[] = [];
      for (let b = 0; b < blocks; b++) {
        const x0 = -len / 2 + b * (blockLen + aisle);
        for (let r = 0; r < rows; r++) {
          const fy = base + r * rise, zb = (r + 1) * tread - 0.1;
          const back = new THREE.PlaneGeometry(blockLen, 0.5); back.translate(x0 + blockLen / 2, fy + 0.62, zb);
          const uv = back.getAttribute('uv') as THREE.BufferAttribute; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * blockLen / 0.5);
          backs.push(back);
          const perRow = Math.floor(blockLen / 0.5);
          for (let i = 0; i < perRow; i++) { // (every seat, on low quality too: there it's the atlas that's smaller)
            if (Math.random() < 0.07) continue; // (an empty seat)
            const lx = x0 + 0.25 + i * 0.5 + (Math.random() - 0.5) * 0.06, lz = zb - 0.24;
            const wx = cx + lx * Math.cos(rotY) + lz * Math.sin(rotY), wz = cz - lx * Math.sin(rotY) + lz * Math.cos(rotY);
            // the away fans: a section of the left-hand end
            const side: 0 | 1 = no === 3 && lx < -len * 0.1 ? 1 : 0;
            seats.push({ x: wx, y: fy, z: wz, yaw: rotY + Math.PI, side, depth: r / Math.max(1, rows - 1) });
          }
        }
      }
      const seatRows = new THREE.Mesh(mergeGeometries(backs), seatMat); seatRows.name = 'seat-rows'; g.add(seatRows);
      // roof
      if (home.stadium.roof) {
        const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2, 0.4, rows * tread + 3), new THREE.MeshLambertMaterial({ color: 0x2a3340 }));
        roof.name = 'roof'; roof.position.set(0, top + 6, rows * tread / 2 + 0.5); g.add(roof);
        for (const sx of [-1, 1]) { const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.6, top + 6, 0.6), concrete); pillar.name = 'roof-pillar'; pillar.position.set(sx * (len / 2 + 0.5), (top + 6) / 2, rows * tread + 0.6); g.add(pillar); }
      }
      g.position.set(cx, 0, cz); g.rotation.y = rotY;
      standGroup.add(g);
    };
    addStand(L + 10, 0, W / 2 + gap, 0);           // far side
    addStand(L + 10, 0, -W / 2 - gap - 7, Math.PI); // near side (camera side, set back so the broadcast camera clears it)
    addStand(W + 10, L / 2 + gap, 0, Math.PI / 2); // right end
    addStand(W + 10, -L / 2 - gap, 0, -Math.PI / 2); // left end
    this.group.add(standGroup);
    this.buildCrowd(seats, home, away, lowDetail);
  }

  /** The crowd: impostors of the player models (crowd.ts), in their team's colours or their own clothes. Without a
   *  renderer to draw them with (or the models), plain blocks in the seats. */
  private buildCrowd(seats: CrowdSeat[], home: Team, away: Team, lowDetail: boolean) {
    const r = crowdRenderer();
    if (r && playerModels()) {
      const atlas = crowdAtlas(r.renderer, lowDetail);
      const team = [home.home, away.home];
      // (each side's fans look like its own squad: the heads drawn in the proportions of its players' skin tones)
      const tones = [home, away].map((t) => { const w = [1, 1, 1, 1, 1, 1].map((x) => x * 0.15); for (const c of rosterOf(t.id)) w[Math.max(0, Math.min(5, c.look.skin))] += 1; return w; });
      const head = (side: number) => { const w = tones[side]; let u = Math.random() * w.reduce((a, b) => a + b, 0); for (let i = 0; i < w.length; i++) { u -= w[i]; if (u <= 0) return i; } return 0; };
      const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
      const col = (h: string) => new THREE.Color(h);
      const crowd = new CrowdMesh(atlas, seats, (s) => {
        const kit = team[s.side === 1 ? 1 : 0]; const u = Math.random();
        const replica = u < (s.side === 1 ? 0.75 : 0.62);
        const shirt = replica ? col(u < 0.47 ? kit.primary : kit.secondary) : col(pick(CASUAL));
        return { shirt, legs: col(pick(LEGS)), jacket: replica ? Math.random() < 0.12 : Math.random() < 0.55, variant: head(s.side === 1 ? 1 : 0),
          height: 0.93 + Math.random() * 0.13, width: 0.92 + Math.random() * 0.16 };
      }, { light: new THREE.Color(this.night ? 0xd4dcf0 : 0xfff6ea).multiplyScalar(this.night ? 0.95 : 1.05), msaa: r.msaa, roofShade: home.stadium.roof ? 0.38 : 0.12 });
      this.crowdMesh = crowd; this.group.add(crowd.mesh);
      return;
    }
    const n = seats.length;
    const geo = new THREE.BoxGeometry(0.4, 0.75, 0.3);
    const crowd = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n);
    const m = new THREE.Matrix4(); const color = new THREE.Color(); const kits = [home.home, away.home];
    seats.forEach((s, i) => { color.set(Math.random() < 0.6 ? kits[s.side === 1 ? 1 : 0].primary : pick(CASUAL)); m.makeRotationY(s.yaw); m.setPosition(s.x, s.y + 0.8, s.z); crowd.setMatrixAt(i, m); crowd.setColorAt(i, color); });
    crowd.instanceMatrix.needsUpdate = true; if (crowd.instanceColor) crowd.instanceColor.needsUpdate = true;
    crowd.name = 'crowd'; this.group.add(crowd);
    function pick<T>(a: T[]) { return a[Math.floor(Math.random() * a.length)]; }
  }

  private buildAdBoards(home: Team, away: Team) {
    const { length: L, width: W } = this.spec;
    const texts = [`${home.name.toUpperCase()}`, 'THE BEAUTIFUL GAME', `${away.name.toUpperCase()}`, home.league.toUpperCase(), 'PLAY · WIN · REPEAT', `${home.stadium.name.toUpperCase()}`];
    const colors = [[home.home.primary, home.home.secondary], ['#07101f', '#19f5a4'], [away.home.primary, away.home.secondary], ['#ffffff', '#111111'], ['#f7c948', '#2a1d00'], [home.home.secondary, home.home.primary]];
    const h = 0.9; let n = 0;
    const board = (len: number, k: number, x: number, z: number, rotY: number) => {
      const own = textTexture(texts[k], colors[k][0], colors[k][1], 1024, 128);
      const led = rollerzBoard((['dark', 'light'] as const)[n % 2], len, h), alt = rollerzBoard('pink', len, h); this.ledScroll.add(led); this.ledScroll.add(alt);
      const mat = new THREE.MeshBasicMaterial({ map: own });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, h), mat); m.name = 'ad-board'; m.position.set(x, h / 2 + 0.05, z); m.rotation.y = rotY; this.group.add(m);
      this.leds.push({ mat, own, led, alt, i: n++ });
    };
    const segs = 6; const segLen = (L + 4) / segs;
    for (const side of [-1, 1]) for (let i = 0; i < segs; i++) board(segLen, (i + (side > 0 ? 3 : 0)) % texts.length, -(L + 4) / 2 + segLen * (i + 0.5), side * (W / 2 + 3.5), side > 0 ? Math.PI : 0);
    for (const side of [-1, 1]) for (let i = 0; i < 3; i++) board((W + 4) / 3, (i + 2) % texts.length, side * (L / 2 + 5), -(W + 4) / 2 + (W + 4) / 3 * (i + 0.5), side > 0 ? -Math.PI / 2 : Math.PI / 2);
    this.updateLeds(0);
  }

  /** The LED boards' rotation: a 30 s loop - the clubs' own ads with Rollerz on every other board, a full Rollerz
   *  takeover, the other half, then the whole perimeter in Rollerz pink. The Rollerz art rolls along the boards. */
  private updateLeds(time: number) {
    for (const t of this.ledScroll) t.offset.x = (time * 0.04) % 1;
    const u = time % 30; const phase = u < 9 ? 0 : u < 15 ? 1 : u < 24 ? 2 : 3;
    if (phase === this.ledPhase) return; this.ledPhase = phase;
    for (const b of this.leds) {
      const map = phase === 1 ? b.led : phase === 3 ? b.alt : (b.i % 2 === (phase === 0 ? 0 : 1)) ? b.led : b.own;
      if (b.mat.map !== map) { b.mat.map = map; b.mat.needsUpdate = true; }
    }
  }

  private buildFloodlights() {
    const { length: L, width: W } = this.spec;
    const mast = new THREE.MeshLambertMaterial({ color: 0x3a4454 });
    const lamp = new THREE.MeshBasicMaterial({ color: this.night ? 0xfff6d0 : 0x9aa3ad });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const h = this.spec.futsal ? 14 : 38;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, h, 8), mast);
      pole.name = 'floodlight-mast'; pole.position.set(sx * (L / 2 + 22), h / 2, sz * (W / 2 + 20)); this.lights.add(pole);
      const head = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 0.8), lamp);
      head.name = 'floodlight-head'; head.position.set(sx * (L / 2 + 22), h + 1, sz * (W / 2 + 20)); head.lookAt(0, 0, 0); this.lights.add(head);
    }
  }

  /** The crowd's mood follows the match (see `cheer`, `tension`). The turf's wind, blades and trails too. */
  update(dt: number, time: number, camera?: THREE.Camera, match?: Match) {
    if (this.turf && camera) this.turf.update(dt, time, camera, match);
    this.updateLeds(time);
    this.crowdMesh?.update(dt, time);
  }
  /** A goal for `side` (0 home, 1 away: their fans up, the others' hands on heads), or with no side, applause. */
  cheer(level = 1, side?: 0 | 1) { if (side !== undefined && level >= 1) this.crowdMesh?.goal(side); else this.crowdMesh?.applaud(level); }
  /** How tense it is (an attack near goal, 0..1): fans get to their feet. */
  tension(level: number) { this.crowdMesh?.tension(level); }

}
