import * as THREE from 'three';
import type { PlayerCard } from '@shared/types';
import type { Kit } from '@shared/teams';
import { Humanoid, juggleBallHeight } from './humanoid';
import { makeBallMesh } from './matchView';
import type { Stage } from './scene';

/** Menu backdrop: footballers in kit doing idle / juggling animations under studio lights. */
export class Showcase {
  scene = new THREE.Scene();
  private models: Array<{ h: Humanoid; mode: 'idle' | 'juggle'; offset: number }> = [];
  private balls: THREE.Mesh[] = [];
  private floor: THREE.Mesh;
  private orbit = 0;
  /** The camera: how far out it circles, and the height it looks at (lower puts the players higher in the picture). */
  radius = 6.4; lookY = 0.95;
  private rim: THREE.DirectionalLight; private ring: THREE.Mesh;
  constructor(private stage: Stage, accent = '#1557ff') {
    // a dark studio floor under a coloured back light: the players (and their kits) are the colour in the picture
    this.scene.background = new THREE.Color(0x050919);
    this.scene.fog = new THREE.Fog(0x050919, 10, 34);
    const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x0b1a33, 1.1); this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.6); key.position.set(4, 8, 6); key.castShadow = stage.quality === 'high';
    key.shadow.mapSize.set(1024, 1024); key.shadow.camera.left = -8; key.shadow.camera.right = 8; key.shadow.camera.top = 8; key.shadow.camera.bottom = -8;
    this.scene.add(key);
    this.rim = new THREE.DirectionalLight(new THREE.Color(accent), 2.6); this.rim.position.set(-6, 5, -6); this.scene.add(this.rim);
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(14, 48), new THREE.MeshStandardMaterial({ color: 0x0b1436, roughness: 0.62, metalness: 0.15 }));
    this.floor.rotation.x = -Math.PI / 2; this.floor.receiveShadow = true; this.scene.add(this.floor);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 2.74, 72), new THREE.MeshBasicMaterial({ color: new THREE.Color(accent), transparent: true, opacity: 0.9 }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.01; this.scene.add(this.ring);
    const outer = new THREE.Mesh(new THREE.RingGeometry(3.3, 3.34, 72), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = 0.01; this.scene.add(outer);
  }
  /** The colour of the back light and the ring on the floor (a team's colour, say). */
  setAccent(color: string) { this.rim.color.set(color); (this.ring.material as THREE.MeshBasicMaterial).color.set(color); }
  setPlayers(cards: Array<{ card: PlayerCard; kit: Kit; kitKey: string; keeper?: boolean }>) {
    for (const m of this.models) this.scene.remove(m.h.root);
    for (const b of this.balls) this.scene.remove(b);
    this.models = []; this.balls = [];
    const n = cards.length;
    cards.forEach((c, i) => {
      const h = new Humanoid(c.card, c.kit, c.kitKey, c.keeper);
      h.setShadowsReal(this.stage.quality === 'high');
      const x = (i - (n - 1) / 2) * 1.6;
      h.root.position.set(x, 0, 0); h.root.rotation.y = -x * 0.15;
      this.scene.add(h.root);
      const mode = i === Math.floor(n / 2) ? 'juggle' : 'idle';
      this.models.push({ h, mode, offset: Math.random() * 10 });
      if (mode === 'juggle') { const b = makeBallMesh(); this.scene.add(b); this.balls.push(b); b.position.set(x + Math.sin(-x * 0.15) * 0.4, 0.5, 0.45); }
    });
  }
  /** `lookX`: where the camera looks along the line of players (negative puts them to the right of the picture). */
  frame(dt: number, time: number, cameraSide = 0.35, lookX = 0) {
    this.orbit += dt * 0.08;
    for (const m of this.models) m.h.puppetUpdate(dt, { state: m.mode, time: time + m.offset });
    for (let i = 0; i < this.balls.length; i++) {
      const juggler = this.models.find((m) => m.mode === 'juggle'); if (!juggler) continue;
      const b = this.balls[i]; const t = time + juggler.offset; const r = juggler.h.root;
      b.position.set(r.position.x + Math.sin(r.rotation.y) * 0.36, juggleBallHeight(t) * juggler.h.scale, r.position.z + Math.cos(r.rotation.y) * 0.36);
      b.rotation.x += dt * 6; b.rotation.z += dt * 1.5;
    }
    const cam = this.stage.camera;
    const r = this.radius, a = Math.sin(this.orbit) * 0.5 + cameraSide;
    cam.position.set(Math.sin(a) * r + lookX * 0.6, 1.9 + Math.sin(this.orbit * 0.7) * 0.2, Math.cos(a) * r);
    cam.lookAt(lookX, this.lookY, 0);
  }
}
