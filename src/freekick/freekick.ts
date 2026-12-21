import * as THREE from 'three';
import type { FreeKickScript, FreeKickRoundPlan, PlayerCard, MissStyle, ShotStyle } from '@shared/types';
import type { Kit, Team } from '@shared/teams';
import { Ball, BallBody, BALL_R, solveKick, type GoalFrame, type V3 } from '../game/ball';
import { SURFACES, type SurfaceId } from '../game/surface';
import { SpinGesture, spinStrike } from '../game/spinGesture';

/** A strike: launch velocity and spin, and for a knuckleball its wobble (the seed fixes it, so a preview of the
 *  flight is the flight). */
interface Launch { v: V3; w: V3; knuckle?: number; seed?: number }
/** A clean free kick's topspin with none put on it (as in the match). */
const FK_TOP = 18;
import { PITCH_11 } from '../game/pitch';
import { Stadium } from '../render/stadium';
import { makeLighting, type Stage } from '../render/scene';
import { Humanoid } from '../render/humanoid';
import { setPlayerModelsLow } from '../render/models';
import { makeBallMesh, spinBall } from '../render/matchView';
import { keeperKit } from '../render/kits';
import type { InputManager } from '../input/input';

export type FKPhase = 'intro' | 'aim' | 'runup' | 'flight' | 'result' | 'botThink' | 'botFlight' | 'botResult' | 'end';
export interface FKSide { team: Team; kit: Kit; kitKey: string; kicker: PlayerCard; keeper: PlayerCard; wall: PlayerCard[]; }
export type FKEvent = { type: 'kick'; power: number } | { type: 'goal'; who: 'player' | 'bot' } | { type: 'miss'; who: 'player' | 'bot'; how: string } | { type: 'end'; won: boolean } | { type: 'phase'; phase: FKPhase } | { type: 'timing'; result: 'green' | 'good' | 'poor' };

const G = 9.81;

/** Turn-based free-kick duel. The player kicks first; the bot answers according to the server's reactive plan. */
export class FreeKickGame {
  scene = new THREE.Scene();
  ball = new Ball();
  phase: FKPhase = 'intro';
  phaseTimer = 2.2;
  round = 0;
  results: Array<{ player: boolean; bot: boolean }> = [];
  aim = { z: 0, y: 1.4 };        // target point on the goal plane (metres)
  /** Your spin, drawn with the right stick (arrow keys, the touch spin pad) from the first press of shoot to the strike. */
  spin = new SpinGesture();
  /** A touch drag held on the aim pad, as a stick (-1..1): the aim follows it and springs back when it's let go. */
  touchStick = { x: 0, y: 0 };
  /** The second press in the run-up (seconds after the release), and how it was timed to the strike. */
  pressAt = -1; timing: 'green' | 'good' | 'poor' | null = null;
  power = 0; charging = false;
  won: boolean | null = null;
  lastOutcome: { who: 'player' | 'bot'; goal: boolean; how: string } | null = null;
  private pitch = PITCH_11;
  private stadium: Stadium;
  private kicker: Humanoid; private botKicker: Humanoid; private keeper: Humanoid; private botKeeper: Humanoid;
  private wall: Humanoid[] = []; private botWall: Humanoid[] = [];
  private ballMesh: THREE.Mesh; private ballShadow: THREE.Mesh;
  private ballPos0: THREE.Vector3;
  private goalDir: THREE.Vector3;
  private keeperState = { x: 0, z: 0, diveT: -1, diveDir: 0, diveTarget: { z: 0, y: 1 }, reach: 1.6, save: false };
  private wallJump = 0;
  private kickAnim = -1; private kickWho: 'player' | 'bot' = 'player';
  private pendingLaunch: Launch | null = null;
  private shotResolved = false;
  private resolveTimer = 0;
  /** What this shot must do to keep the duel on its scripted course (null = up to the player). */
  private must: 'score' | 'miss' | null = null;
  private mustTarget = { z: 0, y: 1.5 };
  private flightTime = 0;
  private listeners = new Set<(e: FKEvent) => void>();
  private camPos = new THREE.Vector3(); private camLook = new THREE.Vector3();
  private sun: THREE.DirectionalLight;
  private magnetActive = false;
  private aimMarker: THREE.Mesh;

  private goalFrame: GoalFrame;

  constructor(private stage: Stage, public script: FreeKickScript, public player: FKSide, public bot: FKSide, night = true, surface: SurfaceId = 'dry') {
    this.ball.surface = SURFACES[surface];
    this.goalFrame = { lineX: PITCH_11.length / 2, side: 1, halfW: PITCH_11.goalWidth / 2, height: PITCH_11.goalHeight, depth: 2.2 };
    this.stadium = new Stadium(this.pitch, player.team, bot.team, night, stage.quality === 'low');
    this.scene.add(this.stadium.group);
    this.sun = makeLighting(this.scene, night, stage.quality === 'high', 30).sun;
    const s = script.situation;
    const ang = (s.angleDeg * Math.PI) / 180;
    const L = this.pitch.length;
    this.ballPos0 = new THREE.Vector3(L / 2 - s.distance * Math.cos(ang), 0.11, s.distance * Math.sin(ang));
    this.goalDir = new THREE.Vector3(L / 2, 0, 0).sub(this.ballPos0).setY(0).normalize();
    const gk = [keeperKit(player.kit, bot.kit), keeperKit(bot.kit, player.kit)];
    setPlayerModelsLow(stage.quality === 'low');
    this.kicker = this.add(new Humanoid(player.kicker, player.kit, player.kitKey));
    this.botKicker = this.add(new Humanoid(bot.kicker, bot.kit, bot.kitKey));
    this.keeper = this.add(new Humanoid(bot.keeper, gk[1], `${bot.kitKey}:gk`, true));
    this.botKeeper = this.add(new Humanoid(player.keeper, gk[0], `${player.kitKey}:gk`, true));
    for (let i = 0; i < s.wallSize; i++) { this.wall.push(this.add(new Humanoid(bot.wall[i % bot.wall.length], bot.kit, bot.kitKey))); this.botWall.push(this.add(new Humanoid(player.wall[i % player.wall.length], player.kit, player.kitKey))); }
    this.ballMesh = makeBallMesh(); this.scene.add(this.ballMesh);
    this.ballShadow = new THREE.Mesh(new THREE.CircleGeometry(0.12, 12), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
    this.ballShadow.rotation.x = -Math.PI / 2; this.scene.add(this.ballShadow);
    this.aimMarker = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.24, 24), new THREE.MeshBasicMaterial({ color: 0x19f5a4, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    this.aimMarker.rotation.y = Math.PI / 2; this.scene.add(this.aimMarker);
    this.setupKick('player');
    this.camPos.copy(this.ballPos0).addScaledVector(this.goalDir, -9).setY(3.2); this.camLook.set(L / 2, 1.2, 0);
    stage.camera.position.copy(this.camPos); stage.camera.lookAt(this.camLook);
  }
  private add(h: Humanoid) { h.setShadowsReal(this.stage.quality === 'high'); this.scene.add(h.root); return h; }
  on(fn: (e: FKEvent) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit(e: FKEvent) { for (const l of this.listeners) l(e); }
  get plan(): FreeKickRoundPlan { return this.script.rounds[Math.min(this.round, this.script.rounds.length - 1)]; }
  get goalCenter() { return new THREE.Vector3(this.pitch.length / 2, 0, 0); }

  /** Place kicker, wall and keeper for whoever is kicking. The defending side belongs to the other team. */
  private setupKick(who: 'player' | 'bot') {
    this.kickWho = who;
    this.ball.reset(this.ballPos0.x, this.ballPos0.z); this.ball.y = this.ball.radius;
    const { goalWidth: gw, length: L } = this.pitch;
    const kicker = who === 'player' ? this.kicker : this.botKicker;
    const other = who === 'player' ? this.botKicker : this.kicker;
    const wall = who === 'player' ? this.wall : this.botWall;
    const hidden = who === 'player' ? this.botWall : this.wall;
    const keeper = who === 'player' ? this.keeper : this.botKeeper;
    const otherKeeper = who === 'player' ? this.botKeeper : this.keeper;
    const back = this.goalDir.clone().multiplyScalar(-1);
    kicker.root.position.copy(this.ballPos0).addScaledVector(back, who === 'player' ? 3.4 : 2.2).add(new THREE.Vector3(0, 0, -0.35)); kicker.root.position.y = 0;
    kicker.root.rotation.y = Math.atan2(this.goalDir.x, this.goalDir.z);
    other.root.position.set(-20, 0, 0); // bench
    otherKeeper.root.position.set(-25, 0, 3);
    // wall 9.15 m from the ball on the line to the near post
    const nearPostZ = Math.sign(this.ballPos0.z || 1) * gw / 2;
    const toPost = new THREE.Vector3(L / 2, 0, nearPostZ).sub(this.ballPos0).setY(0).normalize();
    const base = this.ballPos0.clone().addScaledVector(toPost, 9.15);
    const lateral = new THREE.Vector3(-toPost.z, 0, toPost.x);
    wall.forEach((h, i) => { const off = (i - (wall.length - 1) / 2) * 0.62 - Math.sign(this.ballPos0.z || 1) * 0.6; h.root.position.copy(base).addScaledVector(lateral, off); h.root.position.y = 0; h.root.rotation.y = Math.atan2(-toPost.x, -toPost.z); });
    hidden.forEach((h, i) => h.root.position.set(-30 - i, 0, -10));
    const kz = Math.max(-gw / 2 + 0.8, Math.min(gw / 2 - 0.8, this.ballPos0.z * 0.18 + this.script.situation.keeperBias * 1.4));
    this.keeperState = { x: L / 2 - 0.6, z: kz, diveT: -1, diveDir: 0, diveTarget: { z: 0, y: 1 }, reach: 1.6, save: false };
    keeper.root.position.set(L / 2 - 0.6, 0, kz); keeper.root.rotation.y = -Math.PI / 2;
    this.wallJump = 0; this.kickAnim = -1; this.pendingLaunch = null; this.shotResolved = false; this.flightTime = 0; this.magnetActive = false;
    this.aim = { z: 0, y: 1.3 }; this.spin.reset(); this.power = 0; this.charging = false; this.pressAt = -1; this.timing = null;
  }

  /** Launch toward (goal line, z, y) at `speed` with curl (-1..1, + bends right), using the shared physics solver.
   *  `sigma` adds strike error. */
  private launchFor(targetZ: number, targetY: number, speed: number, curl: number, sigma: number, top = 12, knuckle = 0): Launch {
    const sol = solveKick({ x: this.ballPos0.x, y: BALL_R, z: this.ballPos0.z }, { x: this.pitch.length / 2 + 0.2, y: targetY, z: targetZ }, speed, curl * 55, top, this.ball.surface);
    const g = () => (Math.random() * 2 - 1) * sigma;
    const hs = Math.hypot(sol.v.x, sol.v.z), sp = Math.hypot(hs, sol.v.y);
    const yaw = Math.atan2(sol.v.z, sol.v.x) + g() * 1.4, pitch = Math.atan2(sol.v.y, hs) + g();
    return { v: { x: Math.cos(yaw) * Math.cos(pitch) * sp, y: Math.sin(pitch) * sp, z: Math.sin(yaw) * Math.cos(pitch) * sp }, w: sol.w, knuckle, seed: Math.random() };
  }
  /** A fresh ball on the spot, struck with `l` (its knuckleball wobble too). */
  private launched(l: Launch): BallBody {
    const b = new BallBody(); b.surface = this.ball.surface;
    b.x = this.ballPos0.x; b.y = BALL_R; b.z = this.ballPos0.z; b.vx = l.v.x; b.vy = l.v.y; b.vz = l.v.z; b.wx = l.w.x; b.wy = l.w.y; b.wz = l.w.z;
    b.knuckle = l.knuckle ?? 0; b.knuckleSeed = l.seed ?? 0; b.knuckleT = 0;
    return b;
  }
  /** Free-kick pace (as in the match): struck like a shot, harder from further out. */
  private shotSpeed(power: number, targetZ: number) { const d = Math.hypot(this.pitch.length / 2 - this.ballPos0.x, targetZ - this.ballPos0.z); return Math.min(34, 10 + 0.5 * d + power * 12); }

  /** Full flight simulation with wall and woodwork (no keeper): does this strike end up in the net? */
  private wouldScore(l: Launch): boolean {
    const b = this.launched(l);
    const wall = this.kickWho === 'player' ? this.wall : this.botWall; const line = this.pitch.length / 2 + BALL_R;
    for (let t = 0; t < 4; t += 1 / 120) {
      const px = b.x; b.integrate(1 / 120, [this.goalFrame]);
      for (const w of wall) { const p = w.root.position; if (Math.abs(b.x - p.x) < 0.4 && Math.abs(b.z - p.z) < 0.45 && b.y < 2.35) return false; }
      if (px < line && b.x >= line) return Math.abs(b.z) < this.pitch.goalWidth / 2 && b.y < this.pitch.goalHeight;
      if (b.speed3() < 0.3 && t > 1) return false;
    }
    return false;
  }

  /** Simulate a launch: where it crosses the keeper's line, and whether it clears the wall. */
  private preview(l: Launch): { z: number; y: number; clearsWall: boolean } {
    const b = this.launched(l);
    const wall = this.kickWho === 'player' ? this.wall : this.botWall; let clears = true;
    for (let t = 0; t < 3 && b.x < this.pitch.length / 2 - 0.6; t += 1 / 120) {
      b.integrate(1 / 120);
      for (const w of wall) { const p = w.root.position; if (Math.abs(b.x - p.x) < 0.4 && Math.abs(b.z - p.z) < 0.45 && b.y < 2.35) clears = false; }
    }
    return { z: b.z, y: b.y, clearsWall: clears };
  }

  private startKick(who: 'player' | 'bot', launch: Launch, keeperPlan: { save: boolean; towardTargetZ: number; towardY: number; wrongWay?: boolean }) {
    this.pendingLaunch = launch; if (this.kickAnim < 0) this.kickAnim = 0; this.kickWho = who; // (the player's run-up is already under way)
    // The keeper reads the real flight, not the aim.
    const pv = this.preview(launch);
    this.keeperState.save = keeperPlan.save; this.keeperState.diveTarget = { z: pv.z, y: pv.y }; this.keeperState.diveT = -1; this.keeperState.diveDir = keeperPlan.wrongWay ? -1 : 1;
    this.emit({ type: 'kick', power: Math.hypot(launch.v.x, launch.v.y, launch.v.z) / 30 });
  }

  /** The human's kick: aim point, power and the spin drawn on it. */
  private playerShoot() {
    const plan = this.plan;
    const speed = this.shotSpeed(this.power, this.aim.z);
    // the spin: the camera is behind him, so a curl to the left of the picture is to his left (the solver's - side)
    const sp = spinStrike(this.spin.spin, FK_TOP); const top = sp.top, knuckle = sp.knuckle;
    // (the second press: green is true, early or late spreads it, and none at all is worst)
    const tk = this.timing === 'green' ? 0.3 : this.timing === 'good' ? 1 : 2.2;
    const sigma = (0.012 + this.power * 0.025 + Math.abs(sp.curl) * 0.01) * tk;
    let targetZ = this.aim.z, targetY = this.aim.y; const curl = sp.curl;
    if (plan.goalMagnet) {
      // scripted assist: nudge the aim inside the frame away from the keeper
      const gw = this.pitch.goalWidth; const away = this.keeperState.z >= 0 ? -1 : 1;
      targetZ = Math.abs(targetZ) < gw / 2 - 0.4 && Math.sign(targetZ) !== Math.sign(this.keeperState.z) ? targetZ : away * (gw / 2 - 0.7);
      targetY = Math.min(this.pitch.goalHeight - 0.5, Math.max(0.5, targetY));
      this.magnetActive = true;
    }
    let launch = this.launchFor(targetZ, targetY, speed, curl, plan.goalMagnet ? 0 : sigma, top, knuckle);
    if (plan.goalMagnet) {
      // scripted assist: find a version of this strike that clears the wall and finds the corner
      const gw = this.pitch.goalWidth, gh = this.pitch.goalHeight; const away = this.keeperState.z >= 0 ? -1 : 1;
      outer: for (const y of [targetY, 1.9, 2.05, 2.15]) for (const z of [targetZ, away * (gw / 2 - 0.6), away * (gw / 2 - 0.9)]) for (const c of [curl, -away * 0.8, away * 0.8]) {
        if (Math.abs(z) > gw / 2 - 0.4 || y > gh - 0.25) continue;
        const l = this.launchFor(z, y, Math.max(speed, 20), c, 0, c === curl ? top : FK_TOP, c === curl ? knuckle : 0); const pv = this.preview(l);
        if (pv.clearsWall && Math.abs(pv.z) < gw / 2 - 0.3 && pv.y < gh - 0.2 && this.wouldScore(l)) { launch = l; targetZ = z; targetY = y; break outer; }
      }
    }
    // keeper reaction: a wall keeper always gets there; a natural keeper has reach and bias
    const natural = !plan.keeperWall && !plan.goalMagnet;
    this.must = plan.goalMagnet ? 'score' : plan.keeperWall ? 'miss' : null; this.mustTarget = { z: targetZ, y: targetY };
    this.startKick('player', launch, { save: plan.keeperWall ? true : natural ? Math.random() < 0.5 + (Math.abs(targetZ) < 2 ? 0.3 : -0.15) + (targetY < 0.9 ? 0.1 : 0) : false, towardTargetZ: targetZ, towardY: targetY, wrongWay: plan.goalMagnet });
  }

  /** The bot's kick is fully determined by the plan and the player's result this round. */
  private botShoot(outcome: 'score' | 'miss', style: ShotStyle, miss: MissStyle) {
    const { goalWidth: gw, goalHeight: gh } = this.pitch;
    const kz = this.keeperState.z; const away = kz >= 0 ? -1 : 1;
    const speed = style === 'power' ? 28 : style === 'driven' ? 25 : style === 'chip' ? 17 : 22;
    const curl = style === 'curl' ? -away * 0.9 : style === 'chip' ? 0 : -away * 0.3;
    const top = style === 'chip' ? -10 : style === 'power' ? 25 : style === 'driven' ? 18 : 10;
    let tz = away * (gw / 2 - 0.6), ty = style === 'chip' ? gh - 0.4 : style === 'power' ? 0.9 : 1.7;
    let save = false;
    if (outcome === 'miss') {
      switch (miss) {
        case 'post': tz = away * (gw / 2 + 0.03); ty = 1.2; break;
        case 'bar': tz = away * 1.5; ty = gh + 0.04; break;
        case 'over': tz = away * 1; ty = gh + 0.9; break;
        case 'wide': tz = away * (gw / 2 + 0.8); ty = 1.4; break;
        case 'saved': tz = kz + away * 0.9; ty = 1.3; save = true; break;
        case 'wall': { tz = Math.sign(this.ballPos0.z || 1) * gw / 2 * 0.9; ty = 0.9; break; }
      }
    }
    // The bot's strike must produce the planned outcome under the real physics (wall, woodwork, net):
    // try the planned strike first, then nearby variations, and fall back to a sure miss or the cleanest finish.
    const wantGoal = outcome === 'score';
    const ok = (l: Launch) => (miss === 'saved' && !wantGoal) ? true : this.wouldScore(l) === wantGoal;
    let launch = this.launchFor(tz, ty, speed, curl, 0, top);
    if (!wantGoal && miss === 'wall') {
      // drive it straight into the wall
      const w = this.botWall[Math.floor(this.botWall.length / 2)]?.root.position;
      if (w) { const sol = solveKick({ x: this.ballPos0.x, y: BALL_R, z: this.ballPos0.z }, { x: w.x, y: 1.3, z: w.z }, 24, 0, 5, this.ball.surface); launch = { v: sol.v, w: sol.w }; }
    }
    if (!ok(launch)) {
      let found = false;
      const ys = wantGoal ? [ty, 1.9, 2.1, 1.6, 1.2] : [ty, ty + 0.2, gh + 0.6];
      const zs = wantGoal ? [tz, away * (gw / 2 - 0.5), away * (gw / 2 - 0.9), -away * (gw / 2 - 0.6)] : [tz, away * (gw / 2 + 0.9), away * (gw / 2 + 1.6)];
      search: for (const y of ys) for (const z of zs) for (const c of [curl, 0, -curl]) {
        const l = this.launchFor(z, y, wantGoal ? Math.max(speed, 21) : speed, c, 0, top);
        if (ok(l)) { launch = l; tz = z; ty = y; found = true; break search; }
      }
      if (!found && !wantGoal) { launch = this.launchFor(away * 6, 3.5, 24, 0, 0, top); tz = away * 6; ty = 3.5; }
    }
    this.must = wantGoal ? 'score' : 'miss'; this.mustTarget = { z: tz, y: ty };
    if (!wantGoal && this.wouldScore(launch)) save = true; // a planned miss that would go in: the keeper gets to it
    this.startKick('bot', launch, { save, towardTargetZ: tz, towardY: ty, wrongWay: wantGoal });
  }

  /* ------------------------------ update ------------------------------ */
  update(dt: number, input: InputManager, time: number) {
    const L = this.pitch.length;
    this.phaseTimer -= dt;
    switch (this.phase) {
      case 'intro': if (this.phaseTimer <= 0) this.setPhase('aim'); break;
      case 'aim': {
        this.steer(dt, input);
        // hold for power, release to start the run-up
        const btn = input.shoot.down || input.pass.down;
        if (btn && !this.charging) this.spin.reset(); // (the first press: from here to the strike, the right stick draws spin)
        if (btn) { this.charging = true; this.power = Math.min(1, this.power + dt / 1.1); this.spin.feed(input.aim?.x ?? 0, input.aim?.y ?? 0); }
        if ((btn && this.power >= 1) || (!btn && this.charging)) {
          this.power = Math.max(0.18, this.power); this.charging = false; this.pressAt = -1; this.timing = null;
          this.kickAnim = 0; this.kickWho = 'player'; this.setPhase('runup');
        }
        break;
      }
      case 'runup': {
        // still aiming (it springs back if let go) and drawing spin - and the second press, timed to the strike
        this.steer(dt, input); this.spin.feed(input.aim?.x ?? 0, input.aim?.y ?? 0);
        if ((input.shoot.justPressed || input.pass.justPressed) && this.pressAt < 0) this.pressAt = this.kickAnim;
        if (this.kickAnim + dt >= this.strikeAt) {
          const diff = this.pressAt < 0 ? 9 : this.pressAt - (this.strikeAt - 0.06);
          this.timing = Math.abs(diff) < 0.07 ? 'green' : Math.abs(diff) < 0.17 ? 'good' : 'poor';
          this.emit({ type: 'timing', result: this.timing });
          this.playerShoot(); this.setPhase('flight');
        }
        break;
      }
      case 'flight': case 'botFlight':
        this.updateFlight(dt);
        if (this.shotResolved) { this.resolveTimer -= dt; if (this.resolveTimer <= 0) this.setPhase(this.phase === 'flight' ? 'result' : 'botResult'); }
        break;
      case 'result': if (this.phaseTimer <= 0) { this.setupKick('bot'); this.setPhase('botThink'); } break;
      case 'botThink': if (this.phaseTimer <= 0) { const r = this.results[this.round]; const plan = this.plan; const outcome = r.player ? plan.ifPlayerScores : plan.ifPlayerMisses; this.botShoot(outcome, plan.botShot, plan.botMiss); this.setPhase('botFlight'); } break;
      case 'botResult': if (this.phaseTimer <= 0) this.resolveRound(); break;
      case 'end': break;
    }
    // kick animation + ball launch at the strike moment
    if (this.kickAnim >= 0) {
      this.kickAnim += dt;
      if (this.pendingLaunch && this.kickAnim >= this.strikeAt) {
        const l = this.pendingLaunch; this.ball.strike(l.v, l.w, null, 0); this.pendingLaunch = null; this.flightTime = 0; this.wallJump = 0.01;
        if (l.knuckle) { this.ball.knuckle = l.knuckle; this.ball.knuckleSeed = l.seed ?? 0; this.ball.knuckleT = 0; }
      }
      if (this.kickAnim > this.strikeAt + 0.8) this.kickAnim = -1;
    }
    if (this.wallJump > 0) this.wallJump += dt;
    this.render(dt, time, input);
  }

  /** Seconds from the release to the strike: your run-up (time to draw spin on it, then press again as he strikes it). */
  static readonly STRIKE = 1.2;
  /** The bot's run-up. */
  static readonly BOT_STRIKE = 0.42;
  private get strikeAt() { return this.kickWho === 'player' ? FreeKickGame.STRIKE : FreeKickGame.BOT_STRIKE; }
  /** For the HUD: how far through the run-up, and where the green zone is. */
  timingBar(): { progress: number; green: [number, number] } | null {
    if (this.phase !== 'runup') return null; const T = this.strikeAt;
    return { progress: Math.min(1, Math.max(0, this.kickAnim) / T), green: [(T - 0.13) / T, 1] };
  }
  /** The aim, elastic (as a penalty's): the stick pulls the target out from the middle of the goal and it springs back
   *  when let go. */
  private steer(dt: number, input: InputManager) {
    const { goalWidth: gw, goalHeight: gh } = this.pitch;
    const st = Math.hypot(this.touchStick.x, this.touchStick.y) > 0.02 ? this.touchStick : input.move;
    const tz = st.x * (gw / 2 + 1.2), ty = 1.3 + st.y * (gh / 2 + 0.6);
    const k = 1 - Math.exp(-dt * 7); this.aim.z += (tz - this.aim.z) * k; this.aim.y += (Math.max(0.3, Math.min(3.4, ty)) - this.aim.y) * k;
  }

  private setPhase(p: FKPhase) {
    this.phase = p;
    this.phaseTimer = p === 'result' || p === 'botResult' ? 2.6 : p === 'botThink' ? 2.4 : 0;
    this.emit({ type: 'phase', phase: p });
  }

  private updateFlight(dt: number) {
    const b = this.ball; const { length: L, goalWidth: gw, goalHeight: gh } = this.pitch;
    if (this.pendingLaunch) return; // still in the run-up
    this.flightTime += dt;
    // keeper reaction after a short delay
    const ks = this.keeperState;
    if (ks.diveT < 0 && this.flightTime > 0.25) { ks.diveT = 0; }
    if (ks.diveT >= 0) {
      ks.diveT += dt;
      // slide the keeper toward the dive target (or the wrong way)
      const tz = ks.save ? ks.diveTarget.z : ks.z + (ks.diveDir < 0 ? -Math.sign(ks.diveTarget.z - ks.z || 1) * 1.6 : Math.sign(ks.diveTarget.z - ks.z || 1) * 1.2);
      const k = 1 - Math.exp(-7 * dt); ks.z += (tz - ks.z) * k;
    }
    // Scripted guards: a shot that must score is nudged back on target late in its flight;
    // one that must not score is kept out by the keeper.
    if (!this.shotResolved && this.must === 'score' && b.vx > 3) {
      const dx = L / 2 + 0.3 - b.x; const t = dx / b.vx;
      if (dx > 0 && dx < 14 && t > 0.02) {
        const zAt = b.z + b.vz * t, yAt = b.y + b.vy * t - 4.9 * t * t;
        const tz = Math.max(-gw / 2 + 0.45, Math.min(gw / 2 - 0.45, zAt)), ty = Math.max(0.3, Math.min(gh - 0.35, yAt));
        if (tz !== zAt || ty !== yAt) { const k = 1 - Math.exp(-6 * dt); b.vz += ((tz - zAt) / t) * k; b.vy += ((ty - yAt) / t) * k; }
      }
    }
    if (!this.shotResolved && this.must === 'miss' && b.vx > 0 && b.x > L / 2 - 1.2 && Math.abs(b.z) < gw / 2 + 0.05 && b.y < gh + 0.05) {
      ks.z = b.z; ks.save = true; // last-ditch fingertips
    }
    // wall block
    const wallHumans = this.kickWho === 'player' ? this.wall : this.botWall;
    for (const w of (this.must === 'score' ? [] : wallHumans)) {
      const p = w.root.position; const jumpH = this.wallJump > 0 ? Math.sin(Math.min(Math.PI, this.wallJump * 5)) * 0.45 : 0;
      if (Math.abs(b.x - p.x) < 0.35 && Math.abs(b.z - p.z) < 0.4 && b.y < 1.9 + jumpH && b.y > jumpH * 0.8 && !this.shotResolved && Math.hypot(b.vx, b.vz) > 2) {
        b.vx = -b.vx * 0.3; b.vz = b.vz * 0.3 + (Math.random() - 0.5) * 3; b.vy = Math.abs(b.vy) * 0.3 + 1.5; b.wx = b.wy = b.wz = 0;
        this.resolve(false, 'wall'); break;
      }
    }
    // keeper save (hands near the ball while diving)
    if (!this.shotResolved && ks.save && this.must !== 'score' && b.x > L / 2 - 2.2 && b.x < L / 2 + 0.3 && Math.abs(b.z - ks.z) < 1.3 && b.y < 2.45) {
      b.vx = -Math.abs(b.vx) * 0.25; b.vz = (b.z - ks.z) * 3; b.vy = 2; b.wx = b.wy = b.wz = 0;
      this.resolve(false, 'saved');
    }
    // flight, woodwork and net (shared physics)
    const prevX = b.x;
    const ev = b.update(dt, [this.goalFrame]);
    const line = L / 2 + b.radius;
    if (!this.shotResolved) {
      if ((ev === 'post' || ev === 'bar') && this.must !== 'score') this.resolve(false, ev);
      else if (prevX < line && b.x >= line) {
        if (Math.abs(b.z) < gw / 2 && b.y < gh) this.resolve(true, 'goal');
        else this.resolve(false, b.y >= gh ? 'over' : 'wide');
      } else if (this.flightTime > 4 || (b.speed3() < 0.5 && this.flightTime > 1)) this.resolve(false, 'wide');
    }
  }

  private resolve(goal: boolean, how: string) {
    if (this.shotResolved) return;
    this.shotResolved = true;
    const who = this.kickWho;
    this.lastOutcome = { who, goal, how };
    if (who === 'player') { this.results[this.round] = { player: goal, bot: false }; }
    else { this.results[this.round].bot = goal; }
    this.emit(goal ? { type: 'goal', who } : { type: 'miss', who, how });
    if (goal) this.stadium.cheer(1, who === 'player' ? 0 : 1); else this.stadium.cheer(0.5);
    this.resolveTimer = 1.4;
  }

  private resolveRound() {
    const r = this.results[this.round];
    if (r.player && !r.bot) { this.won = true; this.setPhase('end'); this.emit({ type: 'end', won: true }); return; }
    if (!r.player && r.bot) { this.won = false; this.setPhase('end'); this.emit({ type: 'end', won: false }); return; }
    this.round++;
    if (this.round >= this.script.rounds.length) {
      // Cannot happen by construction (the last plan is decisive) but settle on the tier to be safe.
      this.won = this.script.tier === 'win'; this.setPhase('end'); this.emit({ type: 'end', won: this.won }); return;
    }
    this.setupKick('player'); this.setPhase('intro'); this.phaseTimer = 1.4;
  }

  /* ------------------------------ render ------------------------------ */
  private render(dt: number, time: number, input: InputManager) {
    const L = this.pitch.length; const b = this.ball;
    this.ballMesh.position.set(b.x, b.y, b.z);
    { const wl = Math.hypot(b.wx, b.wy, b.wz); if (wl > 0.01) spinBall(this.ballMesh, new THREE.Vector3(b.wx / wl, b.wy / wl, b.wz / wl), wl, dt); else spinBall(this.ballMesh, new THREE.Vector3(1, 0, 0), 0, dt); } // (its real spin: the curl you put on it)
    this.ballShadow.position.set(b.x, 0.015, b.z); const sh = Math.max(0.3, 1 - (b.y - b.radius) * 0.25); this.ballShadow.scale.set(sh, sh, 1);
    const kicker = this.kickWho === 'player' ? this.kicker : this.botKicker;
    const idle = this.kickWho === 'player' ? this.botKicker : this.kicker;
    const keeper = this.kickWho === 'player' ? this.keeper : this.botKeeper;
    const wall = this.kickWho === 'player' ? this.wall : this.botWall;
    // kicker: run-up then strike
    if (this.kickAnim >= 0) {
      const t = this.kickAnim; const T = this.strikeAt; const k0 = T - 0.17; // (the swing starts 0.17 s before the strike)
      const back = this.goalDir.clone().multiplyScalar(-1);
      // the run-up: a longer, measured one for yours (from further back), easing into the last stride
      const from = T > 0.6 ? 3.4 : 2.2; const u = Math.min(1, t / T); const runT = T > 0.6 ? u * (2 - u) * 0.15 + u * 0.85 : u;
      kicker.root.position.copy(this.ballPos0).addScaledVector(back, from - (from - 0.45) * runT).add(new THREE.Vector3(0, 0, -0.35 * (1 - runT * 0.5))); kicker.root.position.y = 0;
      const ballAt = { x: this.ballPos0.x, y: 0.11, z: this.ballPos0.z };
      kicker.puppetUpdate(dt, t < k0 ? { state: 'run', ball: ballAt } : { state: 'kick', t: t - k0, duration: 0.6, strike: 0.17, contact: ballAt, dir: { x: this.goalDir.x, z: this.goalDir.z }, kind: 'shoot', side: 'R', ball: ballAt });
    } else kicker.puppetUpdate(dt, { state: 'idle', ball: { x: b.x, y: b.y, z: b.z } });
    idle.puppetUpdate(dt, { state: 'idle', ball: { x: b.x, y: b.y, z: b.z } });
    const ks = this.keeperState;
    keeper.root.position.set(ks.x, 0, ks.z); keeper.root.rotation.y = -Math.PI / 2;
    if (ks.diveT >= 0) {
      // keeper faces -x, so +z is his left
      const toward = Math.sign(ks.diveTarget.z - ks.z) || 1; const side = ks.save ? toward : (ks.diveDir < 0 ? -toward : toward);
      const hands = ks.save ? { x: L / 2 - 0.6, y: Math.max(0.3, Math.min(2.3, ks.diveTarget.y)), z: ks.diveTarget.z } : { x: L / 2 - 0.6, y: 1.3, z: ks.z + side * 2 };
      keeper.puppetUpdate(dt, { state: 'dive', t: ks.diveT, duration: 1.25, diveSide: side, hands, ball: { x: b.x, y: b.y, z: b.z } });
    } else keeper.puppetUpdate(dt, { state: 'keeperReady', ball: { x: b.x, y: b.y, z: b.z } });
    for (const w of wall) { const jumpH = this.wallJump > 0 ? Math.sin(Math.min(Math.PI, this.wallJump * 5)) * 0.45 : 0; w.root.position.y = jumpH; w.puppetUpdate(dt, { state: 'idle', ball: { x: b.x, y: b.y, z: b.z } }); }
    // aim marker
    this.aimMarker.visible = this.phase === 'aim' || this.phase === 'runup';
    this.aimMarker.position.set(L / 2 - 0.05, this.aim.y, this.aim.z);
    (this.aimMarker.material as THREE.MeshBasicMaterial).color.setHex(this.charging ? 0xf7c948 : 0x19f5a4);
    // camera
    const cam = this.stage.camera;
    let want: THREE.Vector3; let look: THREE.Vector3;
    if (this.phase === 'aim' || this.phase === 'runup' || this.phase === 'intro' || this.phase === 'botThink') {
      const ballV = new THREE.Vector3(this.ballPos0.x, 0, this.ballPos0.z);
      const lateral = new THREE.Vector3(-this.goalDir.z, 0, this.goalDir.x);
      want = ballV.clone().addScaledVector(this.goalDir, -6.5).addScaledVector(lateral, 2.6).setY(2.3);
      look = new THREE.Vector3(L / 2 - 4, 1.2, this.phase === 'aim' || this.phase === 'runup' ? this.aim.z * 0.4 : 0);
    } else if (this.phase === 'end') {
      want = new THREE.Vector3(L / 2 - 10, 3, 6); look = new THREE.Vector3(L / 2 - 2, 1, 0);
    } else {
      // follow the flight from behind and to the side
      const bp = new THREE.Vector3(b.x, b.y, b.z);
      want = new THREE.Vector3(Math.min(b.x - 7, L / 2 - 9), 3.4 + Math.min(2, b.y * 0.4), b.z * 0.4 - 4);
      look = bp.clone().setY(Math.max(0.8, b.y));
    }
    const k = 1 - Math.exp(-(this.phase === 'flight' || this.phase === 'botFlight' ? 7 : 3) * dt);
    this.camPos.lerp(want, k); this.camLook.lerp(look, k);
    cam.position.copy(this.camPos); cam.lookAt(this.camLook);
    this.sun.target.position.set(L / 2 - 10, 0, 0); this.sun.position.set(L / 2 - 50, 70, -50); this.sun.target.updateMatrixWorld();
    this.stadium.update(dt, time, this.stage.camera);
    void input;
  }

  /** Screen-space position of the aim marker for the HUD reticle. */
  aimScreen(): { x: number; y: number } {
    const v = new THREE.Vector3(this.pitch.length / 2, this.aim.y, this.aim.z).project(this.stage.camera);
    return { x: (v.x + 1) / 2 * window.innerWidth, y: (1 - v.y) / 2 * window.innerHeight };
  }
}
