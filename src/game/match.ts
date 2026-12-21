import type { MatchScript, PlayerCard } from '@shared/types';
import type { Kit, Team } from '@shared/teams';
import { Ball, BallBody, BALL_R, G, passForTime, passSpeedFor, passTimeFor, predictLanding, predictPath, predictRest, rollAt, rollTime, rollOut, GROUND_LOFTS, solveKick, spinVector, type GoalFrame, type PathPoint, type V3 } from './ball';
import { Agent } from './player';
import { CAGE_BOARD, CAGE_GAP, FORMATION_433, FORMATION_FUTSAL, v2, type PitchSpec, type V2 } from './pitch';
import { fitSlots, formationById, normalizeTactics, type Tactics } from './tactics';
import { positionFits } from './lineup';
import { Director, FREE_PLAY, OVERRUN_LIMIT, type Modifiers } from './director';
import { updateTeamAI, interceptPoint, receivePoint, receiveInAir, keeperSavePlan } from './ai';
import { SURFACES, type Surface, type SurfaceId } from './surface';
import { Motion } from './motion';
import { SKILLS, SkillStick, skillExit, skillFrame, type SkillMove } from './skills';
import { pointSegment, segmentSegment, type Capsule, type Side } from './skeleton';
import { SpinGesture, spinStrike } from './spinGesture';
import type { InputManager } from '../input/input';

/** `ordered`: the players are already in the order of the side's formation slots (a line-up set up in the menu), and
 *  each starts in his slot; otherwise they come in the 4-3-3 (or futsal) template's order and are fitted to the
 *  formation. */
export interface TeamSetup { team: Team; players: PlayerCard[]; kit: Kit; kitKey: string; name: string; short: string; tactics?: Partial<Tactics>; ordered?: boolean; /** The substitutes. */ bench?: PlayerCard[]; }
export interface MatchOptions {
  pitch: PitchSpec;
  mode: 'kickoff' | 'futsal' | 'fut';
  teams: [TeamSetup, TeamSetup];
  humanTeam: number | null;
  script: MatchScript | null;
  durationSec: number;
  clockMinutes: number;
  surface?: SurfaceId;
}
export type KickKind = 'pass' | 'through' | 'lob' | 'shoot';
export type Phase = 'kickoff' | 'play' | 'dead' | 'goal' | 'restart' | 'halftime' | 'fulltime';
/** Controller settings: how much the game helps passes and shots, and when it switches player for you. */
export interface ControlPrefs { pass: 'assisted' | 'semi'; shot: 'assisted' | 'semi'; switching: 'auto' | 'air' | 'manual'; }

/** The scorer's celebration: a knee slide, a double fist pump and roar, a jump and punch at the sky, the aeroplane
 *  run, pointing to the sky, a hand cupped to the ear at the fans, a thump of the badge, or arms spread wide. */
export type CelebStyle = 'slide' | 'pump' | 'leap' | 'plane' | 'sky' | 'ear' | 'badge' | 'wide';
export type SetPieceKind = 'kickoff' | 'throw' | 'corner' | 'goalkick' | 'freekick' | 'penalty';
/** An in-match free kick, set up FIFA style: a wall sized by the danger, the keeper shading off it, and the taker
 *  lining it up (an aim point on the goal for a shooting chance, a direction for one that can only be played in). */
export interface FreeKick {
  team: number; taker: Agent; pos: V2;
  /** Close and central enough to shoot from. */
  direct: boolean;
  wall: Agent[]; wallSpots: V2[];
  /** The side of the goal the wall covers (the near post): +1 / -1 in z. */
  nearSide: number;
  /** Direct: where on the goal plane the taker is aiming (z across, y up). */
  aim: { z: number; y: number };
  /** Indirect: the direction the taker is facing to play it. */
  dir: V2;
  /** Your direct free kick's spin, put on with the right stick (the arrow keys, the touch spin pad) between the first
   *  press of shoot and the strike: curl either way, topspin, backspin or a knuckleball (see `SpinGesture`). */
  spin: SpinGesture;
  /** Your direct free kick: aiming, or in the run-up after the power is set (the second press is timed to the strike). */
  stage?: 'aim' | 'runup'; releasedAt?: number; pressAt?: number;
  /** Where the defending keeper stands. */
  keeperZ: number;
  /** When a bot taker strikes it. */
  aiAt: number;
}
/** Who stands where at a corner. `runs` are the attackers' starting spots and the zones they attack when it's
 *  delivered; `marks` pairs each defender with the man he picks up (or a zone: a post, the six-yard line). */
export interface CornerPlan {
  team: number; near: number; taker: Agent;
  runs: Map<Agent, { from: V2; to: V2 }>; zonal: Map<Agent, V2>; marks: Map<Agent, Agent>;
  /** The short option, if one goes out to the taker. */
  short: Agent | null; edge: Agent | null;
  /** Taking it yourself: where the cross is to land (`aim`, moved with the stick, springing back to `home` - the
   *  penalty spot), and whether the short man (`shortFrom`: where he waits) has been called to the ball. */
  aim: V2; home: V2; called: boolean; shortFrom: V2 | null;
  /** When a bot takes it; when the runs start; until when the box holds its shape after the delivery. */
  aiAt: number; runAt: number; until: number;
}
export type MatchEvent =
  | { type: 'goal'; team: number; scorer: Agent | null; forced?: boolean; ownGoal?: Agent }
  | { type: 'post'; bar: boolean } | { type: 'save'; keeper: Agent; caught: boolean } | { type: 'kickoff'; half: number } | { type: 'halftime' } | { type: 'fulltime' } | { type: 'overtime'; size: number }
  | { type: 'out'; kind: 'throw' | 'corner' | 'goalkick' } | { type: 'kick'; kind: KickKind; power: number; agent: Agent }
  | { type: 'tackle'; success: boolean; agent: Agent } | { type: 'switch'; agent: Agent } | { type: 'cornerCall'; agent: Agent; called: boolean } | { type: 'touch'; agent: Agent; heavy: boolean }
  | { type: 'foul'; by: Agent; on: Agent; penalty: boolean; card: 'yellow' | 'red' | null; secondYellow?: boolean; advantage?: boolean } | { type: 'advantage'; team: number; by: Agent; on: Agent; penalty: boolean } | { type: 'setpiece'; kind: SetPieceKind; team: number } | { type: 'header'; agent: Agent } | { type: 'skill'; agent: Agent; move: SkillMove } | { type: 'penaltyTiming'; result: 'green' | 'good' | 'poor'; fk?: boolean } | { type: 'board'; speed: number } | { type: 'offside'; agent: Agent }
  | { type: 'addedTime'; half: number; minutes: number } | { type: 'extratime' } | { type: 'shootout'; first: number }
  | { type: 'sub'; team: number; agent: Agent; off: PlayerCard; on: PlayerCard }
  | { type: 'shootoutKick'; team: number; scored: boolean; taker: Agent } | { type: 'shootoutEnd'; winner: number; home: number; away: number };

/** Substitutions a side may make in 11-a-side (futsal subs roll, without a limit). */
export const MAX_SUBS = 5;
/** A direct free kick's topspin with none put on it: struck clean, like a shot, it dips a little. */
export const FK_TOP = 18;
/** Seconds from releasing shoot (the power set) to the strike of your direct free kick: the run-up, long enough to put
 *  spin on it with the right stick and then time the second press. */
export const FK_RUNUP = 1.25;

export class TeamState {
  score = 0; agents: Agent[] = []; kickoffs = 0;
  /** Players sent off. */
  reds = 0;
  /** Formation and team instructions (see tactics.ts). */
  tactics: Tactics;
  /** Substitutions: who's on the bench (and, in futsal, how rested each is), who has been taken off for good
   *  (11-a-side: a man taken off can't come back; futsal subs roll, so he goes back on the bench), how many have been
   *  made of the most allowed, and the ones asked for that are waiting for their moment. */
  bench: PlayerCard[]; off: PlayerCard[] = []; benchEnergy = new Map<string, number>();
  subsMade = 0; readonly maxSubs: number; pendingSubs: Array<{ agent: Agent; card: PlayerCard }> = []; lastSub = -1;
  constructor(public index: number, public attackDir: 1 | -1, public setup: TeamSetup, futsal = false) {
    this.tactics = normalizeTactics(setup.tactics, futsal);
    this.bench = (setup.bench ?? []).filter((c) => !setup.players.some((p) => p.id === c.id));
    this.maxSubs = futsal ? Infinity : MAX_SUBS;
  }
  /** Substitutions that can still be asked for (the ones waiting count). */
  subsLeft() { return this.maxSubs - this.subsMade - this.pendingSubs.length; }
}

/** Fixed simulation step. Rendering interpolates between steps (see `alpha`). */
export const STEP = 1 / 120;

/** Skill strikes (the skill modifier held with pass or shoot): which one is played depends on where the ball is
 *  relative to him as he meets it. In the air: overhead (a bicycle kick), behind him (a scorpion) or in front or to the
 *  side (a scissor kick). On the ground: one coming in to him is turned with a touch and released; at his feet, aimed
 *  ahead it's struck with the outside of the boot (trivela), across him a rabona (also a loose ball just behind him),
 *  and behind him a backheel. */
export type Special = 'bicycle' | 'scissor' | 'scorpion' | 'rabona' | 'trivela' | 'backheel' | 'turn';
export const SPECIALS: readonly Special[] = ['bicycle', 'scissor', 'scorpion', 'rabona', 'trivela', 'backheel', 'turn'];
/** How long each goes on after the strike (seconds): on the floor and back up from the acrobatic ones. */
export const SPECIAL_AFTER: Record<Special, number> = { bicycle: 1.55, scissor: 1.15, scorpion: 1.2, rabona: 0.32, trivela: 0.32, backheel: 0.32, turn: 0.32 }; // (the ground ones as long as an ordinary strike)
/** What each costs: pace (shots), the aiming error (× the usual, plus an extra spread in radians), and a dip. */
export const SPECIAL_STRIKE: Record<Special, { pace: number; err: number; extra: number; dip?: boolean }> = {
  bicycle: { pace: 0.92, err: 1.6, extra: 0.035, dip: true }, scissor: { pace: 1, err: 1.3, extra: 0.02 }, scorpion: { pace: 0.75, err: 1.8, extra: 0.05 },
  rabona: { pace: 0.88, err: 1.25, extra: 0.02 }, trivela: { pace: 1, err: 1.1, extra: 0.012 }, backheel: { pace: 0.6, err: 1.3, extra: 0.03 }, turn: { pace: 1, err: 1, extra: 0 },
};

export class Match {
  ball = new Ball();
  agents: Agent[] = [];
  teams: [TeamState, TeamState];
  pitch: PitchSpec;
  surface: Surface;
  goals: GoalFrame[];
  time = 0;
  clock = 0;
  phase: Phase = 'kickoff';
  phaseTimer = 0;
  /** A corner, set up FIFA style: attackers in the box, defenders marking them and on the near post. */
  corner: CornerPlan | null = null;
  /** The human's last pass and its intended receiver, who is helped to the ball (the ball itself flies untouched). */
  passAssist: { passer: Agent; receiver: Agent; aim: V2; until: number; lofted: boolean; spot: V2 | null; run: V2 | null } | null = null;
  /** The controlled player is being steered by the receive assist this step (his first touch then takes it on, or settles it). */
  private receiveAssisting = false;
  /** The air-ball magnet (FIFA style) is on: your man is drawn under a loose high ball. (Off only to measure it.) */
  airMagnetOn = true;
  /** How long the stick has been pushed hard (the air magnet lets go of a man you're steering hard elsewhere). */
  private airHold = 0;
  /** Your man is being drawn under a high ball (for tests and the HUD). */
  airMagnetActive = false;
  /** The human's stick this frame (world space). */
  private stick: V2 = { x: 0, z: 0 };
  private restartAt = 0;
  half = 1;
  possessionTeam = -1;
  controlled: Agent | null = null;
  director: Director | null = null;
  mods: Modifiers = { ...FREE_PLAY, speedMul: [1, 1], keeper: ['normal', 'normal'], goalAllowed: [true, true], shotAppetite: [1, 1], ownGoal: [0, 0] };
  teamSpeedBonus: [number, number] = [1, 1];
  charge: { kind: 'shoot' | 'pass' | 'lob' | 'fk' | 'through' | 'pen'; t: number; low?: boolean } | null = null;
  /** A penalty (FIFA style): aim cursor on the goal (springs back to the middle), power, the timed second press, and
   *  the defending keeper's chosen dive. Null otherwise. */
  penalty: { team: number; taker: Agent; aim: { z: number; y: number }; stage: 'aim' | 'runup' | 'struck'; power: number; releasedAt: number; pressAt: number; strikeAt: number;
    guess: { z: number; y: number } | null; aiAt: number; result?: 'green' | 'good' | 'poor' } | null = null;
  /** The free kick being lined up (null otherwise); cleared the moment it is taken. */
  freeKick: FreeKick | null = null;
  /** When the last free kick was struck, and from where (the renderer follows it with the free-kick camera briefly). */
  lastFreeKick: { at: number; team: number; direct: boolean; dir: V2; pos: V2 } | null = null;
  /** Futsal sudden-death overtime (null until it starts): 3v3, then 2v2 after 15 s, then 1v1 after 30 s. */
  overtime: { start: number; size: number; at: number } | null = null;
  /** Players sent off the court as overtime shrinks the teams: they walk to the touchline and watch. */
  benched: Agent[] = [];
  /** The human's controller settings (set by the match screen). */
  controls: ControlPrefs = { pass: 'assisted', shot: 'assisted', switching: 'auto' };
  /** A quick tap of shoot waits a moment for a second press (double tap, then hold = low driven shot). */
  private shotTap: { at: number; power: number; finesse: boolean } | null = null;
  ended = false;
  stoppage = false;
  /** Added time announced for each half (in match minutes; -1 until the board goes up). */
  added: [number, number] = [-1, -1];
  /** Extra time (when the result is still open at the end of the 90): from/to, as fractions of regulation. */
  extraTime: { start: number; end: number } | null = null;
  /** A penalty shootout: the scripted winner, who kicks first, every kick so far, the order of takers, and the kick
   *  being taken (its result is recorded once: in, saved, wide, or the time for it is up). */
  shootout: { winner: number; first: number; kicks: Array<{ team: number; scored: boolean }>; order: [Agent[], Agent[]]; live: { team: number; taker: Agent; struck: number } | null; done: boolean } | null = null;
  lastSwitch = 0;
  idleTime = 0;
  autopilot = false;
  /** Camera-relative control axes, set by the renderer each frame so stick directions match the screen. */
  controlBasis = { right: { x: -1, z: 0 }, forward: { x: 0, z: 1 } };
  setPiece: { kind: SetPieceKind; team: number; taker: Agent; pos: V2; walk?: { spot: V2; face: V2 } } | null = null;
  /** Render interpolation factor between the previous and current fixed step. */
  alpha = 1;
  lastScorer: Agent | null = null;
  lastScorerTeam: number | null = null;
  private acc = 0;
  private pendingRestart: (() => void) | null = null;
  private lastConceded = 0;
  private listeners = new Set<(e: MatchEvent) => void>();
  private firstKickoff = 0;
  private paused = false;
  private pathCache: { step: number; path: PathPoint[] } | null = null;
  private stepCount = 0;

  constructor(public opts: MatchOptions) {
    this.pitch = opts.pitch;
    this.surface = SURFACES[opts.surface ?? (opts.pitch.futsal ? 'court' : 'dry')];
    this.ball.surface = this.surface;
    const { length: L, width: W, goalWidth, goalHeight, futsal } = this.pitch;
    this.goals = [1, -1].map((s) => ({ lineX: (s * L) / 2, side: s as 1 | -1, halfW: goalWidth / 2, height: goalHeight, depth: futsal ? 1.0 : 2.2 }));
    // futsal is played in a cage: boards along the lines with a fence above, open only at the goal mouths - the ball
    // never goes out, and the walls are there to play off
    if (futsal) this.ball.cage = { hx: L / 2 + CAGE_GAP, hz: W / 2 + CAGE_GAP, gapHalf: goalWidth / 2 + 0.06, gapTop: goalHeight, board: CAGE_BOARD };
    this.teams = [new TeamState(0, 1, opts.teams[0], futsal), new TeamState(1, -1, opts.teams[1], futsal)];
    for (const t of this.teams) {
      const own = t.setup.ordered ? formationById(t.tactics.formation, futsal).slots : null;
      const formation = own ?? (futsal ? FORMATION_FUTSAL : FORMATION_433);
      t.setup.players.slice(0, formation.length).forEach((card, i) => {
        const a = new Agent(card, t.index, i);
        a.home = { x: formation[i].x, z: formation[i].z }; a.role = formation[i].role; a.isGK = i === 0;
        a.motion = new Motion(a);
        t.agents.push(a); this.agents.push(a);
      });
      if (!own) this.applyFormation(t);
    }
    if (opts.script) { this.director = new Director(opts.script, this); this.mods = this.director.mods; }
    this.firstKickoff = Math.random() < 0.5 ? 0 : 1;
    this.kickoff(this.firstKickoff, true);
  }

  /** Change a side's tactics (live: the players drift to their new spots). */
  setTactics(teamIdx: number, t: Partial<Tactics>) {
    const team = this.teams[teamIdx]; const prev = team.tactics.formation;
    team.tactics = normalizeTactics({ ...team.tactics, ...t }, this.pitch.futsal);
    if (team.tactics.formation !== prev) this.applyFormation(team);
  }
  /** Put a side's players in its formation's slots (each to the slot nearest his old one that suits his position). */
  private applyFormation(team: TeamState) {
    const f = formationById(team.tactics.formation, this.pitch.futsal);
    const ags = team.agents; if (ags.length !== f.slots.length) return;
    const fit = fitSlots(ags.map((a) => a.home), ags.map((a) => (a.isGK ? 'GK' : a.role)), f.slots);
    ags.forEach((a, i) => { const sl = f.slots[fit[i]]; if (!sl) return; a.home = { x: sl.x, z: sl.z }; a.role = sl.role; });
  }

  on(fn: (e: MatchEvent) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(e: MatchEvent) { for (const l of this.listeners) l(e); }
  get frac() { return this.clock / this.opts.durationSec; }
  get humanTeam() { return this.opts.humanTeam; }
  setPaused(p: boolean) { this.paused = p; }
  get isPaused() { return this.paused; }
  opponentsOf(team: number) { return this.teams[team === 0 ? 1 : 0]; }

  clockText(): { text: string; stoppage: boolean; board?: number } {
    if (this.shootout) return { text: 'PENS', stoppage: true };
    if (this.extraTime) {
      const mins = this.opts.clockMinutes; const shown = Math.min(this.frac * mins, mins + 30 * (mins / 90) * 1);
      const m = Math.floor(shown), s = Math.floor((shown - m) * 60);
      return { text: `${m}:${String(s).padStart(2, '0')}`, stoppage: true };
    }
    if (this.overtime) { const el = Math.max(0, this.clock - this.overtime.start); return { text: `SD ${this.overtime.size}v${this.overtime.size} ${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')}`, stoppage: true }; }
    const mins = this.opts.clockMinutes; const f = this.frac;
    const halfLen = mins / 2;
    const shown = this.half === 1 ? Math.min(f * mins, halfLen) : Math.min(f * mins, mins);
    const m = Math.floor(shown), s = Math.floor((shown - Math.floor(shown)) * 60);
    const over = this.half === 1 ? f * mins - halfLen : f * mins - mins;
    const text = over > 0.02 ? `${this.half === 1 ? halfLen : mins}'+${Math.max(1, Math.ceil(over))}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const board = this.added[this.half - 1]; // (the fourth official's board, once it's gone up)
    return { text, stoppage: over > 0.02, board: board >= 0 && over > -0.02 ? board : undefined };
  }

  /** Where a ball in the air will first come down (cached per step): for the landing marker. */
  landing(): { x: number; z: number; t: number; apex: number } | null {
    if (this.landCache?.step === this.stepCount) return this.landCache.land;
    const land = this.ball.held || this.ball.owner ? null : predictLanding(this.ball);
    this.landCache = { step: this.stepCount, land }; return land;
  }
  private landCache: { step: number; land: { x: number; z: number; t: number; apex: number } | null } | null = null;

  /** Predicted free flight of the ball (cached per step), used by AI interception, keepers and the director. */
  predicted(): PathPoint[] {
    if (this.pathCache?.step === this.stepCount) return this.pathCache.path;
    const path = this.ball.held ? [{ t: 0, x: this.ball.x, y: this.ball.y, z: this.ball.z, vx: 0, vz: 0 }] : predictPath(this.ball, 4.5, 1 / 30, true); // (as the players read it: a knuckleball's wobble can't be seen coming) (as far ahead as the longest ball is played: a through ball rolled 40 m is still on its way after three seconds)
    this.pathCache = { step: this.stepCount, path }; return path;
  }

  /* ------------------------------ set pieces ------------------------------ */
  kickoff(teamIdx: number, initial = false) {
    const t = this.teams[teamIdx]; this.celebration = null; this.corner = null;
    const { length: L, width: W } = this.pitch;
    this.ball.reset(0, 0);
    for (const team of this.teams) for (const a of team.agents) {
      let x = (a.home.x - 1) / 2 * (L / 2) * 0.9;
      x = Math.min(-1.5, x) * team.attackDir;
      const z = a.home.z * (W / 2) * 0.8;
      a.pos = { x, z }; a.prevPos = { x, z }; a.vel = { x: 0, z: 0 }; a.heading = { x: team.attackDir, z: 0 }; a.action = null; a.pendingKick = null; a.hasBall = false; a.cooldown = 0; a.stunned = 0;
      a.intent = { move: { x: 0, z: 0 }, sprint: false };
    }
    const taker = t.agents[t.agents.length - 1 - (this.pitch.futsal ? 0 : 1)] ?? t.agents[t.agents.length - 1];
    taker.pos = { x: -0.5 * t.attackDir, z: 0 }; taker.prevPos = { ...taker.pos };
    const helper = t.agents[t.agents.length - 1] !== taker ? t.agents[t.agents.length - 1] : t.agents.length > 2 ? t.agents[t.agents.length - 2] : taker; // (futsal: the other forward)
    // (the team-mate the first pass goes to: square of the ball, a few yards off, so a soft pass gets to him cleanly)
    if (helper !== taker) { helper.pos = { x: -0.9 * t.attackDir, z: this.pitch.futsal ? 3.2 : 4.2 }; helper.prevPos = { ...helper.pos }; helper.heading = v2.norm({ x: t.attackDir, z: -1.2 }); }
    this.kickoffHelper = helper !== taker ? helper : null;
    // the other side starts outside the centre circle, in its own half
    const R = this.centreCircle + 0.4;
    for (const a of this.opponentsOf(teamIdx).agents) {
      const d = Math.hypot(a.pos.x, a.pos.z);
      if (d < R) { const k = d > 0.5 ? R / d : 1; a.pos = d > 0.5 ? { x: a.pos.x * k, z: a.pos.z * k } : { x: -this.opponentsOf(teamIdx).attackDir * R, z: 0 }; a.prevPos = { ...a.pos }; }
    }
    this.setPiece = { kind: 'kickoff', team: teamIdx, taker, pos: { x: 0, z: 0 } };
    this.phase = 'kickoff'; this.phaseTimer = initial ? 1.8 : 1.2; this.kickoffAt = this.time;
    this.kickoffPass = this.kickoffHelper ? { passedAt: -1, whistle: this.time + this.phaseTimer, taker, to: this.kickoffHelper } : null;
    this.possessionTeam = teamIdx; t.kickoffs++;
    if (this.humanTeam !== null) this.setControlled(this.humanTeam === teamIdx ? taker : this.closestToBall(this.humanTeam));
    this.emit({ type: 'kickoff', half: this.half });
  }

  private restart(kind: SetPieceKind, teamIdx: number, pos: V2, preferred?: Agent) {
    const t = this.teams[teamIdx]; const opp = this.opponentsOf(teamIdx);
    const { length: L, boxDepth, boxWidth } = this.pitch;
    this.ball.reset(pos.x, pos.z);
    let taker: Agent;
    if (kind === 'goalkick') taker = t.agents[0];
    else if (kind === 'penalty') taker = preferred && this.shootout ? preferred : t.agents.filter((a) => !a.isGK).sort((p, q) => q.skill.shoot - p.skill.shoot)[0];
    else if (kind === 'freekick' && this.freeKickDanger(teamIdx, pos).direct) taker = t.agents.filter((a) => !a.isGK).sort((p, q) => q.skill.shoot - p.skill.shoot)[0]; // the dead-ball specialist
    else taker = preferred && !preferred.isGK ? preferred : t.agents.filter((a) => !a.isGK).sort((p, q) => v2.dist(p.pos, pos) - v2.dist(q.pos, pos))[0];
    // (a keeper who is down after a save finishes getting up: nobody is stood back on his feet)
    for (const a of this.agents) { a.hasBall = false; if (!(a.isGK && a.action?.type === 'dive')) a.action = null; a.pendingKick = null; a.stunned = 0; }
    this.freeKick = null;
    // Face the ball toward goal for shots, otherwise into the pitch.
    const goalX = t.attackDir * L / 2;
    const into = kind === 'penalty' || kind === 'freekick' ? v2.norm({ x: goalX - pos.x, z: -pos.z }) : kind === 'throw' ? { x: 0, z: -Math.sign(pos.z) } : kind === 'corner' ? v2.norm({ x: -Math.sign(pos.x) * 0.4, z: -Math.sign(pos.z) }) : { x: t.attackDir, z: 0 };
    // (a goal kick: the keeper goes and gets to the ball on his own feet; the restart waits for him)
    const spot = v2.sub(pos, v2.scale(into, kind === 'throw' ? 0.3 : 0.55)); const walk = kind === 'goalkick' && v2.dist(taker.pos, spot) > 0.4;
    if (!walk) { taker.pos = spot; taker.prevPos = { ...taker.pos }; taker.vel = { x: 0, z: 0 }; taker.heading = into; }
    // Opponents give the ball room: they jog out of the restricted zone during the restart phase (see applyPhaseConstraints).
    if (kind === 'penalty') for (const a of opp.agents) if (a.isGK) { a.pos = { x: -opp.attackDir * (L / 2 - 0.3), z: 0 }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; }
    if (kind === 'penalty') {
      const lineX = -opp.attackDir * L / 2; const edge = lineX + opp.attackDir * (boxDepth + 1);
      for (const a of this.agents) {
        if (a === taker || (a.isGK && a.team === opp.index)) continue;
        if (Math.abs(a.pos.x - lineX) < boxDepth + 1 && Math.abs(a.pos.z) < boxWidth / 2 + 1) { a.pos = { x: edge, z: a.pos.z }; a.prevPos = { ...a.pos }; }
      }
    }
    this.setPiece = { kind, team: teamIdx, taker, pos, walk: walk ? { spot, face: into } : undefined };
    this.corner = null; this.throwPlan = null;
    if (kind === 'throw') this.setupThrow(teamIdx, pos, taker);
    if (kind === 'freekick') this.setupFreeKick(teamIdx, pos, taker);
    this.penalty = null;
    if (kind === 'penalty') {
      // a run-up: the taker stands a few strides back, a little to one side
      const side = Math.random() < 0.5 ? 1 : -1; taker.pos = v2.add(pos, v2.add(v2.scale(into, -2.3), { x: -into.z * side * 0.8, z: into.x * side * 0.8 })); taker.prevPos = { ...taker.pos }; taker.heading = into;
      this.penalty = { team: teamIdx, taker, aim: { z: 0, y: 1.0 }, stage: 'aim', power: 0, releasedAt: -1, pressAt: -1, strikeAt: -1, guess: null, aiAt: this.time + 2.6 };
    }
    this.phase = 'restart'; this.phaseTimer = kind === 'penalty' ? 1.8 : kind === 'goalkick' ? 1.2 : 1.0; this.restartAt = this.time;
    this.possessionTeam = teamIdx;
    if (this.humanTeam === teamIdx && (!taker.isGK || kind === 'goalkick')) this.setControlled(taker); // (goal kicks too: you take them with the keeper)
    else if (this.humanTeam !== null && this.humanTeam !== teamIdx) this.setControlled(this.closestToBall(this.humanTeam));
    if (kind === 'corner') this.setupCorner(teamIdx, pos, taker);
    this.emit({ type: 'setpiece', kind, team: teamIdx });
  }

  /* ------------------------------ throw-ins ------------------------------ */
  /** A throw-in, taken properly: team-mates come to offer themselves - one up the line, one inside, one behind the
   *  ball, and one further infield for the long one. `target` is who the human's throw is going to (he is marked on
   *  the pitch), `long` whether it's being wound up as a long throw. */
  throwPlan: { team: number; taker: Agent; offers: Map<Agent, V2>; target: Agent | null; long: boolean } | null = null;
  private setupThrow(teamIdx: number, pos: V2, taker: Agent) {
    const t = this.teams[teamIdx]; const { length: L, width: W, futsal } = this.pitch; const k = futsal ? 0.5 : 1;
    const up = t.attackDir; const inz = -Math.sign(pos.z) || 1;
    const lim = (p: V2): V2 => ({ x: Math.max(-L / 2 + 2, Math.min(L / 2 - 2, p.x)), z: Math.max(-W / 2 + 1.5, Math.min(W / 2 - 1.5, p.z)) });
    const spots = [lim({ x: pos.x + up * 9 * k, z: pos.z + inz * 3 * k }), lim({ x: pos.x + up * 2 * k, z: pos.z + inz * 9 * k }), lim({ x: pos.x - up * 9 * k, z: pos.z + inz * 3.5 * k }), lim({ x: pos.x + up * 8 * k, z: pos.z + inz * 17 * k })];
    const pool = t.agents.filter((a) => !a.isGK && a !== taker && !a.sentOff && !this.benched.includes(a));
    const offers = new Map<Agent, V2>();
    // (the three short options always come - whoever is nearest each spot; the deeper one only if a man is in the area)
    spots.forEach((s, i) => { const c = pool.filter((a) => !offers.has(a) && (i < 3 || v2.dist(a.pos, s) < 34 * k)).sort((p, q) => v2.dist(p.pos, s) - v2.dist(q.pos, s))[0]; if (c) offers.set(c, s); });
    this.throwPlan = { team: teamIdx, taker, offers, target: null, long: false };
  }
  /** Where a team-mate offers himself for a throw-in (null when there isn't one on, or he has no part in it). */
  throwSpot(a: Agent): V2 | null {
    const p = this.throwPlan; if (!p) return null;
    if (this.setPiece?.kind !== 'throw' || this.setPiece.taker !== p.taker) { this.throwPlan = null; return null; }
    return p.offers.get(a) ?? null;
  }
  /** How far he can throw it: 17 m for a slight player, 25 m for a big man with a long throw. */
  throwRange(a: Agent): number { return this.pitch.futsal ? 12 : 17 + 8 * (a.card.attrs.physical / 99); }
  /** Who a throw-in goes to: a team-mate within reach, the nearest to where the stick points (`dir` null: the best
   *  option on). `power` (how long the button has been held) prefers the nearer or the further man on that line. */
  pickThrowTarget(a: Agent, dir: V2 | null, long: boolean, power?: number): Agent | null {
    const t = this.teams[a.team]; const opp = this.opponentsOf(a.team).agents; const R = this.throwRange(a) + 1.5;
    const cands: Array<{ m: Agent; ang: number; s: number }> = [];
    for (const m of t.agents) {
      if (m === a || m.sentOff || this.benched.includes(m)) continue;
      const d = v2.sub(m.pos, a.pos); const dist = v2.len(d); if (dist < 2.5 || dist > R) continue;
      const ang = dir ? Math.acos(Math.max(-1, Math.min(1, v2.dot(v2.scale(d, 1 / dist), dir)))) : 0;
      if (dir && ang > 1.5) continue;
      if (m.isGK && (!dir || ang > 0.35)) continue; // (back to the keeper only when you aim at him)
      let marked = 6; for (const o of opp) marked = Math.min(marked, v2.dist(o.pos, m.pos));
      const want = power === undefined ? null : long ? 12 + (R - 12) * power : 4 + 14 * power;
      // (the power, as with passes: how far off what it asks for, as a share of it)
      const s = -ang * 2.5 + marked * 0.09 - (want === null ? dist * (long ? -0.02 : 0.035) : Math.min(3, Math.abs(dist - want) / (3 + 0.35 * want)) * 1.1)
        + (dir ? 0 : (m.pos.x - a.pos.x) * t.attackDir * 0.012) + (this.throwPlan?.offers.has(m) ? 0.25 : 0);
      cands.push({ m, ang, s });
    }
    if (!cands.length) return null;
    const a0 = Math.min(...cands.map((c) => c.ang)); const win = this.coarseAim && a === this.controlled ? 0.4 : 0.22;
    let best: { m: Agent; ang: number; s: number } | null = null; for (const c of cands) { if (c.ang > a0 + win) continue; if (!best || c.s > best.s) best = c; }
    return best ? best.m : null;
  }
  /** Taking a throw-in yourself: the stick turns him and picks who it's for (the nearest man that way; let go of it
   *  and it's the best option on), and that man is marked. Pass (or through) throws it to his feet - held longer, to a
   *  man further off on the same line. Cross or shoot is the long throw, hurled high and as far as he can that way. */
  private throwInput(input: InputManager, dt: number, me: Agent, move: V2) {
    const sp = this.setPiece!; const plan = this.throwPlan ?? (this.throwPlan = { team: me.team, taker: me, offers: new Map(), target: null, long: false });
    me.intent.move = { x: 0, z: 0 }; me.intent.sprint = false; this.stick = { x: 0, z: 0 };
    // (winding up: it's going where it was asked to, and he faces that way through the throw)
    if (me.pendingKick || me.action?.type === 'kick') {
      // (a man on the move is thrown to where he'll be: the thrower turns with him as he winds up)
      const tg = plan.target; const lead = tg ? v2.add(tg.pos, v2.scale(tg.vel, Math.min(1.5, v2.dist(tg.pos, me.pos) / 11) * 0.9)) : null;
      const dk = lead ? v2.norm(v2.sub(lead, me.pos)) : me.pendingKick?.dir ?? me.action?.data?.dir; if (dk) me.intent.face = dk; this.charge = null; return;
    }
    // the stick: never off the pitch (pointing out of play slides along the line)
    const inz = -Math.sign(sp.pos.z) || 1;
    let dir: V2 | null = v2.len(move) > 0.25 ? v2.norm(move) : null;
    if (dir && dir.z * inz < 0.1) dir = v2.norm({ x: Math.sign(dir.x) || this.teams[me.team].attackDir, z: inz * 0.1 });
    for (const k of ['pass', 'through', 'lob', 'shoot'] as const) if (input[k].down) { if (!this.charge || this.charge.kind !== k) this.charge = { kind: k, t: 0 }; else this.charge.t += dt; }
    const c = this.charge; const p = c ? Math.min(1, c.t / (c.kind === 'pass' ? 0.5 : c.kind === 'through' ? 0.6 : c.kind === 'lob' ? 0.7 : 0.9)) : 0; // (as the power bar shows it)
    const long = !!c && (c.kind === 'lob' || c.kind === 'shoot');
    const target = this.pickThrowTarget(me, dir, long, c || dir ? p : undefined);
    plan.target = target; plan.long = long;
    const to = target ? v2.sub(target.pos, me.pos) : dir;
    if (to && v2.len(to) > 0.1) me.intent.face = v2.norm(to); // he turns to whoever it's for
    const rel = input.pass.justReleased ? 'pass' : input.through.justReleased ? 'through' : input.lob.justReleased ? 'lob' : input.shoot.justReleased ? 'shoot' : null;
    if (rel && this.phase === 'play' && this.ball.owner === me && !me.busy() && !me.pendingKick) {
      const lng = rel === 'lob' || rel === 'shoot'; const tg = this.pickThrowTarget(me, dir, lng, p);
      const d = tg ? v2.norm(v2.sub(tg.pos, me.pos)) : dir ?? { x: 0, z: inz };
      this.startKick(me, lng ? 'lob' : 'pass', p, d, { targetAgent: tg ?? undefined }); plan.target = tg; plan.long = lng;
    }
    if (rel || (!input.pass.down && !input.through.down && !input.lob.down && !input.shoot.down)) this.charge = null;
  }

  /* ------------------------------ corners ------------------------------ */
  /** Set a corner up the way it's played: the big men go up into the box (near post, the middle, far post, the penalty
   *  spot, one deep at the back post), one waits on the edge for the knock-down, one goes short; a couple stay back.
   *  The defenders put a man on the near post and two along the six-yard line, mark the rest man for man (goal-side),
   *  pick up the edge, and leave one up for the break. Everyone is placed straight away (the camera cuts to it). */
  private setupCorner(teamIdx: number, pos: V2, taker: Agent) {
    const t = this.teams[teamIdx]; const opp = this.opponentsOf(teamIdx); const futsal = this.pitch.futsal;
    const { length: L, width: W, goalWidth: gw } = this.pitch; const dir = t.attackDir; const gx = dir * L / 2;
    const s = Math.sign(pos.z) || 1;
    const at = (back: number, z: number): V2 => ({ x: gx - dir * back, z });
    const DEF = ['CB', 'RB', 'LB', 'RWB', 'LWB'];
    const aerial = (a: Agent) => a.card.attrs.physical + (a.role === 'CB' ? 14 : a.role === 'ST' ? 10 : 0) - (a.role === 'RW' || a.role === 'LW' ? 6 : 0);
    const pool = t.agents.filter((a) => !a.isGK && a !== taker && !a.sentOff).sort((p, q) => aerial(q) - aerial(p));
    const runs = new Map<Agent, { from: V2; to: V2 }>();
    // runners: [start spot, the zone attacked] - near post, the middle, far post, the penalty spot, the back post
    const lanes: Array<[V2, V2]> = futsal
      ? [[at(5, s * 2.5), at(2.2, s * 1.2)], [at(5.5, -s * 2.2), at(2.6, -s * 1.0)]]
      : [[at(11, s * 4), at(5.5, s * 2.6)], [at(12.5, -s * 1), at(7.5, s * 0.3)], [at(9, -s * 7), at(5.8, -s * 3.2)], [at(15, -s * 3), at(11, -s * 0.8)], [at(12, -s * 11), at(8.5, -s * 6.5)]];
    let defUp = 0;
    for (const a of pool) {
      if (runs.size >= lanes.length) break;
      if (DEF.includes(a.role) && a.role !== 'CB') continue; // (the full-backs stay back)
      if (a.role === 'CB' && ++defUp > (futsal ? 0 : 2)) continue;
      const [from, to] = lanes[runs.size]; runs.set(a, { from, to });
    }
    const rest = pool.filter((a) => !runs.has(a));
    const edge = (futsal ? rest : rest.filter((a) => !DEF.includes(a.role))).sort((p, q) => q.skill.shoot - p.skill.shoot)[0] ?? null; // (futsal: the shooter at the top of the area, for the ball rolled back)
    const shortMan = futsal ? null : rest.filter((a) => a !== edge && !DEF.includes(a.role)).sort((p, q) => v2.dist(p.pos, pos) - v2.dist(q.pos, pos))[0] ?? null;
    const place = (a: Agent, p: V2, face: V2) => { a.pos = { ...p }; a.prevPos = { ...p }; a.vel = { x: 0, z: 0 }; a.heading = v2.norm(v2.sub(face, p)); a.action = null; a.intent = { move: { x: 0, z: 0 }, sprint: false }; };
    const ball = { x: pos.x, z: pos.z };
    for (const [a, r] of runs) place(a, r.from, ball);
    if (edge) place(edge, at(futsal ? 8.5 : 20, futsal ? -s * 1 : s * 2), ball);
    if (shortMan) place(shortMan, { x: gx - dir * 9, z: s * (W / 2 - 7) }, ball);
    // the defenders: posts and zones first, then a marker per runner, then the edge, then one up front
    const zonal = new Map<Agent, V2>(); const marks = new Map<Agent, Agent>();
    const dpool = opp.agents.filter((a) => !a.isGK && !a.sentOff);
    const take = (p: V2, pick: (a: Agent) => number) => { const c = dpool.filter((a) => !zonal.has(a) && ![...marks.keys()].includes(a)).sort((p2, q) => pick(q) - pick(p2))[0]; return c; };
    const zones: V2[] = futsal ? [at(0.5, s * (gw / 2 - 0.3))] : [at(0.9, s * (gw / 2 + 0.5)), at(5.5, s * 1.8), at(5.5, -s * 1.8)];
    for (const z of zones) { const d = take(z, (a) => a.card.attrs.physical * 0.5 + a.card.attrs.defending * 0.5 - v2.dist(a.home, { x: -1, z: 0 })); if (d) { zonal.set(d, z); place(d, z, ball); } }
    for (const [r, run] of runs) {
      const d = take(run.from, (a) => a.card.attrs.defending + a.card.attrs.physical * 0.6); if (!d) break;
      marks.set(d, r); place(d, v2.add(run.from, v2.scale(v2.norm(v2.sub({ x: gx, z: 0 }, run.from)), 1.0)), ball);
    }
    if (edge) { const d = take(edge.pos, (a) => a.card.attrs.pace + a.card.attrs.defending * 0.5); if (d) { marks.set(d, edge); place(d, v2.add(edge.pos, v2.scale(v2.norm(v2.sub({ x: gx, z: 0 }, edge.pos)), futsal ? 3.2 : 2)), ball); } }
    if (shortMan) { const d = take(shortMan.pos, (a) => a.card.attrs.pace); if (d) { const p = v2.add(ball, v2.scale(v2.norm(v2.sub(shortMan.pos, ball)), 9.4)); marks.set(d, shortMan); place(d, p, ball); } }
    // whoever's left: the outlet for the counter, up near halfway
    for (const d of dpool) if (!zonal.has(d) && !marks.has(d) && d !== this.controlled) { const p = { x: -dir * (futsal ? 2 : 6), z: (d.home.z || 0.2) * W * 0.25 }; place(d, p, ball); }
    // the defending keeper on his line, a step toward the near post
    // (if he's nearby - he has usually just turned it behind - he gets there on his own feet)
    const k = opp.agents.find((a) => a.isGK); if (k && v2.dist(k.pos, at(0.9, -s * 0.5)) > 9) place(k, at(0.9, -s * 0.5), ball); // (the keeper: in the middle of his goal, a step off the line, toward the far post where the corner is heading)
    const now = this.time;
    const human = this.humanTeam === teamIdx;
    const home = at(futsal ? 6 : 11, 0); // (the penalty spot)
    this.corner = { team: teamIdx, near: s, taker, runs, zonal, marks, short: shortMan, edge, aiAt: now + 2.2, runAt: human ? Infinity : now + 1.75, until: Infinity,
      aim: { ...home }, home, called: false, shortFrom: shortMan ? { ...shortMan.pos } : null };
    // defending it yourself: you start on the man marking their most dangerous runner (in the middle)
    if (this.humanTeam === opp.index) { const mid = [...runs.keys()][1] ?? [...runs.keys()][0]; const mk = [...marks.entries()].find(([, r]) => r === mid)?.[0]; if (mk) this.setControlled(mk); }
  }

  /** Where a player wants to be while a corner is on (null when it isn't, or he has no part in it). */
  cornerSpot(a: Agent): { t: V2; sprint: boolean } | null {
    const c = this.corner; if (!c) return null;
    if (this.time > c.until || (this.ball.owner && this.ball.owner !== c.taker)) { this.corner = null; return null; }
    const gx = this.teams[c.team].attackDir * this.pitch.length / 2; const goal = { x: gx, z: 0 };
    const run = c.runs.get(a);
    if (run) { const go = this.time >= c.runAt || (!!this.charge && c.taker === this.controlled) || c.taker.pendingKick !== null; return { t: go ? run.to : run.from, sprint: go }; }
    // the man who comes short: out to the taker when he's called, and back to his place when he's sent away again
    const sm = c.short ?? c.edge;
    if (a === sm && this.setPiece && (c.called || c.shortFrom)) {
      const ball = { x: this.ball.x, z: this.ball.z }; const from = c.shortFrom ?? a.pos;
      if (c.called) { const u = v2.norm(v2.sub(from, ball)); return { t: v2.add(ball, v2.scale(u, this.pitch.futsal ? 3 : 4.5)), sprint: true }; }
      if (a === c.short) return { t: from, sprint: false };
    }
    if (a === c.edge) return { t: a === sm && c.shortFrom ? c.shortFrom : a.pos, sprint: false };
    const z = c.zonal.get(a); if (z) return { t: z, sprint: false };
    const man = c.marks.get(a);
    if (man) { const p = v2.add(man.pos, v2.scale(v2.norm(v2.sub(goal, man.pos)), man === c.short ? 0 : 0.9)); return { t: man === c.short ? v2.add(this.setPiece ? { x: this.ball.x, z: this.ball.z } : man.pos, v2.scale(v2.norm(v2.sub(man.pos, { x: this.ball.x, z: this.ball.z })), this.setPiece ? 9.4 : 1.5)) : p, sprint: this.time >= c.runAt }; }
    return null;
  }

  /** Taking a corner yourself (FIFA style). The stick moves the marker where the cross is to land - anywhere in the
   *  box, and it springs back to the penalty spot when the stick is let go. Cross (or shoot): the longer it's held,
   *  the flatter and harder it's driven in (a tap floats it), exactly as with a cross in open play; the runner
   *  nearest the marker attacks it, and he's yours as it's struck. LB / L1 (or through) calls the short man out to
   *  the ball - again to send him back - and pass rolls it to him along the ground. */
  private cornerInput(input: InputManager, dt: number, me: Agent) {
    const c = this.corner!; const { length: L, width: W, futsal } = this.pitch;
    me.intent.move = { x: 0, z: 0 }; me.intent.sprint = false; this.stick = { x: 0, z: 0 };
    if (me.pendingKick || me.action?.type === 'kick') { this.charge = null; return; } // (on his way to strike it)
    // the marker: pulled out to where the stick points, back to the spot when it's let go
    const st = this.stickToWorld(input.move.x, input.move.y);
    const rx = futsal ? 4.5 : 9.5, rz = futsal ? 7 : 15;
    const want = { x: Math.max(-L / 2 + 1.5, Math.min(L / 2 - 1.5, c.home.x + st.x * rx)), z: Math.max(-W / 2 + 4, Math.min(W / 2 - 4, c.home.z + st.z * rz)) };
    const off = v2.sub(want, c.aim); const ol = v2.len(off);
    // (keys are all-or-nothing, so on a keyboard it walks out at a steady pace - hold a direction and cross when it's
    // where you want it; a stick places it by how far it's pushed)
    if (this.coarseAim && v2.len(st) > 0.2) { const step = (futsal ? 6 : 11) * dt; c.aim = ol <= step ? want : v2.add(c.aim, v2.scale(off, step / ol)); }
    else { const k = 1 - Math.exp(-dt * 6); c.aim = v2.add(c.aim, v2.scale(off, k)); }
    me.intent.face = v2.norm(v2.sub(c.aim, me.pos));
    const sm = c.short ?? c.edge;
    if ((input.loft?.justPressed || input.through.justPressed) && sm) { if (!c.shortFrom) c.shortFrom = { ...sm.pos }; c.called = !c.called; this.emit({ type: 'cornerCall', agent: sm, called: c.called }); }
    for (const b of ['lob', 'shoot', 'pass'] as const) if (input[b].down) { if (!this.charge || this.charge.kind !== b) this.charge = { kind: b, t: 0 }; else this.charge.t += dt; }
    const ch = this.charge; const live = this.phase === 'play' && this.ball.owner === me && !me.busy();
    const rel = input.lob.justReleased ? 'lob' : input.shoot.justReleased ? 'shoot' : input.pass.justReleased ? 'pass' : null;
    if (rel && live) {
      if (rel === 'pass') {
        // along the ground to the short man (or, with nobody short, whoever is best placed toward the marker)
        const to = sm ?? this.pickPassTarget(me, v2.norm(v2.sub(c.aim, me.pos)), false, false);
        if (to) this.startKick(me, 'pass', Math.min(1, Math.max(0.2, ch?.t ?? 0.2) / 0.5), v2.norm(v2.sub(to.pos, me.pos)), { targetAgent: to });
      } else {
        const p = Math.min(1, Math.max(0.15, ch?.t ?? 0.15) / (rel === 'shoot' ? 0.9 : 0.7)); const aim = { ...c.aim };
        // whoever is making the run nearest the marker attacks it (the others keep to their own runs); with no run
        // near it, the team-mate closest to where it's going
        let who: Agent | null = null; let bd = futsal ? 5 : 8;
        for (const [r, run] of c.runs) { const d = Math.min(v2.dist(run.to, aim), v2.dist(r.pos, aim)); if (d < bd) { bd = d; who = r; } }
        if (who) c.runs.get(who)!.to = aim;
        else { let nd = Infinity; for (const m of this.teams[c.team].agents) { if (m === me || m.isGK) continue; const d = v2.dist(m.pos, aim); if (d < nd) { nd = d; who = m; } } }
        this.startKick(me, 'lob', p, v2.norm(v2.sub(aim, me.pos)), { targetAgent: who ?? undefined, deliver: aim });
      }
    }
    if (rel || (!input.lob.down && !input.shoot.down && !input.pass.down)) this.charge = null;
  }

  setControlled(a: Agent | null) {
    if (this.controlled === a) return;
    if (this.controlled) this.controlled.isHuman = false;
    this.controlled = a;
    if (a) { a.isHuman = true; a.intent = { move: { x: 0, z: 0 }, sprint: false }; this.lastSwitch = this.time; this.emit({ type: 'switch', agent: a }); }
  }
  closestToBall(teamIdx: number, exclude?: Agent | null): Agent {
    const t = this.teams[teamIdx]; const bp = { x: this.ball.x, z: this.ball.z };
    const wall = this.freeKick?.wall ?? [];
    const pool = t.agents.filter((a) => !a.isGK && a !== exclude && !wall.includes(a));
    return (pool.length ? pool : t.agents.filter((a) => !a.isGK && a !== exclude)).sort((p, q) => v2.dist(p.pos, bp) - v2.dist(q.pos, bp))[0];
  }

  /* ------------------------------ free kicks ------------------------------ */
  /** How dangerous a free kick is: a shooting chance (direct) or not, and how many players the defending side puts in
   *  the wall (a full five close in and central, fewer further out or at an angle, none for one that can only be passed). */
  freeKickDanger(teamIdx: number, pos: V2): { direct: boolean; wall: number } {
    const t = this.teams[teamIdx]; const { length: L, goalWidth: gw, futsal } = this.pitch;
    const gx = t.attackDir * L / 2; const dx = Math.abs(gx - pos.x); const dist = Math.hypot(dx, pos.z);
    const ang = Math.atan2(Math.max(0, Math.abs(pos.z) - gw / 2), dx); // how far outside the line of the posts
    const k = futsal ? 0.45 : 1;
    const direct = dist < 33 * k && dx > 5 * k && ang < 0.9;
    let wall = 0;
    if (direct) { wall = futsal ? (dist < 11 ? 3 : 2) : dist < 21 ? 5 : dist < 25 ? 4 : dist < 29 ? 3 : 2; if (ang > 0.45) wall = Math.max(1, wall - 2); }
    else if (dist < 40 * k && dx < 30 * k) wall = futsal ? 1 : 2; // a crossing position: a short wall
    return { direct, wall };
  }

  private setupFreeKick(teamIdx: number, pos: V2, taker: Agent) {
    const t = this.teams[teamIdx]; const opp = this.opponentsOf(teamIdx);
    const { length: L, goalWidth: gw } = this.pitch;
    const { direct, wall: n } = this.freeKickDanger(teamIdx, pos);
    const gx = t.attackDir * L / 2;
    const s = pos.z > 0.4 ? 1 : pos.z < -0.4 ? -1 : Math.random() < 0.5 ? 1 : -1; // the near post
    // The wall: its end man lines up just outside the near post at the full distance; the rest stand shoulder to shoulder
    // across toward the far post.
    const room = this.setPieceRoom('freekick') + 0.15;
    const toGoal = v2.norm({ x: gx - pos.x, z: -pos.z });
    let perp = { x: -toGoal.z, z: toGoal.x }; if (perp.z * -s < 0) perp = v2.scale(perp, -1);
    const edge = v2.add(pos, v2.scale(v2.norm({ x: gx - pos.x, z: s * (gw / 2 + 0.3) - pos.z }), room));
    const spots: V2[] = [];
    for (let i = 0; i < n; i++) { const p = v2.add(edge, v2.scale(perp, 0.6 * i)); spots.push(v2.add(pos, v2.scale(v2.norm(v2.sub(p, pos)), room))); }
    const centre = spots.length ? v2.scale(spots.reduce((a, b) => v2.add(a, b), { x: 0, z: 0 }), 1 / spots.length) : pos;
    const humanDefends = this.humanTeam === opp.index;
    const cands = opp.agents.filter((a) => !a.isGK && !(humanDefends && a === this.controlled)).sort((p, q) => v2.dist(p.pos, centre) - v2.dist(q.pos, centre));
    const wall = cands.slice(0, n);
    // they're placed in the wall straight away (the camera cuts to the taker meanwhile)
    wall.forEach((a, i) => {
      a.pos = { ...spots[i] }; a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; a.heading = v2.norm(v2.sub(pos, a.pos)); a.action = null;
    });
    // a run-up for a shot: the taker stands a few strides back, off to one side
    if (direct) {
      const side = Math.random() < 0.5 ? 1 : -1; const back = v2.add(v2.scale(toGoal, -2.6), v2.scale({ x: -toGoal.z, z: toGoal.x }, side * 1.1));
      taker.pos = v2.add(pos, back); taker.prevPos = { ...taker.pos }; taker.heading = toGoal;
    }
    this.freeKick = {
      team: teamIdx, taker, pos: { ...pos }, direct, wall, wallSpots: spots, nearSide: s,
      aim: { z: 0, y: 1.3 }, dir: toGoal, spin: new SpinGesture(), // (the target springs back to the middle of the goal)
      keeperZ: direct ? -s * gw * (n >= 3 ? 0.13 : 0.06) : 0,
      aiAt: this.time + (direct ? 2.5 : 1.6),
    };
  }

  /** Where the taker is aiming: at the aim point on the goal (direct), or the chosen direction. */
  freeKickAimDir(fk: FreeKick): V2 {
    if (!fk.direct) return fk.dir;
    const gx = this.teams[fk.team].attackDir * this.pitch.length / 2;
    return v2.norm({ x: gx - fk.pos.x, z: fk.aim.z - fk.pos.z });
  }

  /** Strike a free kick at a point on the goal plane: power sets the pace, curl (+ bends to the taker's right) takes it
   *  round the wall, topspin dips it over, and a knuckleball wobbles. */
  takeFreeKickShot(a: Agent, power: number, z: number, y: number, curl: number, botSkill?: number, top = FK_TOP, knuckle = 0) {
    const gx = this.teams[a.team].attackDir * (this.pitch.length / 2 + 0.2);
    const dir = v2.norm({ x: gx - this.ball.x, z: z - this.ball.z });
    this.startKick(a, 'shoot', power, dir, { fk: { z, y, curl, top, knuckle, speed: this.freeKickSpeed(power, Math.hypot(gx - this.ball.x, z - this.ball.z)) }, botSkill });
  }

  /** Your free kick's spin as struck: the gesture's curl is as you see it on screen (a curl to the left bends to the
   *  left of the picture), turned into side spin for the solver (+ to the taker's right). */
  freeKickSpin(fk: FreeKick): { curl: number; top: number; knuckle: number } {
    const gx = this.teams[fk.team].attackDir * this.pitch.length / 2; const f = v2.norm({ x: gx - fk.pos.x, z: fk.aim.z - fk.pos.z });
    const scr = this.stickToWorld(1, 0); const facing = Math.sign(scr.x * -f.z + scr.z * f.x) || 1; // (+1: screen right is his right)
    const s = spinStrike(fk.spin.spin, FK_TOP); return { ...s, curl: s.curl * facing };
  }
  /** For the HUD: your free kick's run-up - how far through it, and where the green zone is. */
  freeKickTiming(): { progress: number; green: [number, number] } | null {
    const fk = this.freeKick; if (!fk || fk.stage !== 'runup' || fk.releasedAt === undefined) return null;
    return this.strikeTiming(fk.taker, fk.releasedAt, FK_RUNUP);
  }
  /** Free-kick pace for a power and the distance to goal: struck like a shot, harder the further out it is so it
   *  doesn't have to be looped up there (a futsal court is small: slower, so it can get up and down again). */
  freeKickSpeed(power: number, dist = 20) { return this.pitch.futsal ? Math.min(26, 9 + 0.45 * dist + power * 11) : Math.min(34, 10 + 0.5 * dist + power * 12); }

  /** Simulate a free-kick strike: does it clear the wall (over it, or bent round it), and where does it cross the goal line? */
  freeKickFlight(fk: FreeKick, v: V3, w: V3, margin = 0): { clears: boolean; z: number; y: number } {
    const bb = new BallBody(); bb.surface = this.surface;
    bb.x = this.ball.x; bb.y = BALL_R; bb.z = this.ball.z; bb.vx = v.x; bb.vy = v.y; bb.vz = v.z; bb.wx = w.x; bb.wy = w.y; bb.wz = w.z;
    const gx = this.teams[fk.team].attackDir * this.pitch.length / 2;
    const toGoal = v2.norm({ x: gx - fk.pos.x, z: -fk.pos.z }); const perp = { x: -toGoal.z, z: toGoal.x };
    let lo = Infinity, hi = -Infinity, wd = 0;
    for (const p of fk.wallSpots) { const r = v2.sub(p, fk.pos); const l = v2.dot(r, perp); lo = Math.min(lo, l); hi = Math.max(hi, l); wd = v2.dot(r, toGoal); }
    let clears = fk.wallSpots.length === 0, passedWall = clears;
    for (let t = 0; t < 4; t += 1 / 120) {
      const px = bb.x; bb.integrate(1 / 120);
      const r = { x: bb.x - fk.pos.x, z: bb.z - fk.pos.z };
      if (!passedWall && v2.dot(r, toGoal) >= wd) { passedWall = true; const l = v2.dot(r, perp); clears = bb.y > (this.pitch.futsal ? 2.3 : 2.45) + margin || l < lo - 0.45 - margin * 2 || l > hi + 0.45 + margin * 2; }
      if ((bb.x - gx) * Math.sign(gx) >= 0 && (px - gx) * Math.sign(gx) < 0) return { clears, z: bb.z, y: bb.y };
    }
    return { clears, z: 99, y: 99 };
  }

  /** A bot's direct free kick: over or round the wall into a corner, chosen from strikes that actually clear it. */
  aiFreeKick(a: Agent, skill: number): boolean {
    const fk = this.freeKick!; const { goalWidth: gw, goalHeight: gh } = this.pitch; const s = fk.nearSide;
    const gx = this.teams[a.team].attackDir * (this.pitch.length / 2 + 0.2); const from = { x: this.ball.x, y: BALL_R, z: this.ball.z };
    let pick: { z: number; y: number; curl: number; power: number; top: number; knuckle: number } | null = null;
    const dist = Math.hypot(gx - from.x, from.z);
    for (let i = 0; i < 28 && !pick; i++) {
      const far = Math.random() < 0.7; // usually the keeper's far side, now and then over the wall to the near post
      const z = (far ? -s : s) * (gw / 2 - 0.5 - Math.random() * 0.6), y = far ? 0.9 + Math.random() * 1.3 : 1.8 + Math.random() * 0.4;
      let curl = (Math.random() < 0.8 ? 1 : -1) * Math.sign(-s * (this.teams[a.team].attackDir) || 1) * (0.3 + Math.random() * 0.7) * (far ? 1 : -1);
      // now and then the other spins: a dipping one over the wall, or a knuckleball from range
      const style = Math.random(); let top = FK_TOP, knuckle = 0;
      if (style < 0.2 && !far) { top = FK_TOP + 26; curl *= 0.3; }
      else if (style > 0.8 && dist > 24) { top = 1; curl = 0; knuckle = 1; }
      const power = 0.4 + Math.random() * 0.45;
      const sol = solveKick(from, { x: gx, y, z }, this.freeKickSpeed(power, Math.hypot(gx - from.x, z - from.z)), curl * 55, top, this.surface);
      const f = this.freeKickFlight(fk, sol.v, sol.w, knuckle ? 0.45 : 0.2); // (room for the strike's error, and a knuckleball's wobble)
      if (f.clears && Math.abs(f.z) < gw / 2 - (knuckle ? 0.6 : 0.25) && f.y < gh - (knuckle ? 0.4 : 0.15) && f.y > 0.15) pick = { z, y, curl, power, top, knuckle };
    }
    if (!pick) return false; // no way past the wall: play it short instead
    this.takeFreeKickShot(a, pick.power, pick.z, pick.y, pick.curl, skill, pick.top, pick.knuckle);
    return true;
  }

  /** The human lining up a free kick: the stick moves the aim (on the goal for a shooting chance, otherwise the direction),
   *  shoot is held for power and released to start the run-up, the right stick puts spin on it meanwhile, and shoot
   *  again, timed to the strike, decides how true it goes; pass, through ball and cross play it short. */
  private freeKickInput(input: InputManager, dt: number) {
    const fk = this.freeKick!; const me = fk.taker; const b = this.ball; const { goalWidth: gw, goalHeight: gh } = this.pitch;
    me.intent.move = { x: 0, z: 0 }; me.intent.sprint = false; me.intent.jockey = false;
    // the spin: drawn with the right stick from the first press of shoot until he strikes it
    if (fk.direct && (fk.stage === 'runup' || input.shoot.down || this.charge?.kind === 'fk')) {
      if (input.shoot.justPressed && fk.stage !== 'runup') fk.spin.reset();
      fk.spin.feed(input.aim?.x ?? 0, input.aim?.y ?? 0);
    }
    const st = input.move; const held = Math.hypot(st.x, st.y) > 0.2;
    if (fk.direct) {
      // the target: elastic, as a penalty's - pulled out from the middle of the goal by the stick, back when it's let go
      const r = this.stickToWorld(1, 0); const sz = Math.abs(r.z) > 0.3 ? Math.sign(r.z) : this.teams[fk.team].attackDir; // screen right, across the goal
      const tz = st.x * sz * (gw / 2 + 1.2), ty = Math.max(0.15, Math.min(gh + 0.9, 1.3 + st.y * (gh / 2 + 0.6)));
      const k = 1 - Math.exp(-dt * 7); fk.aim.z += (tz - fk.aim.z) * k; fk.aim.y += (ty - fk.aim.y) * k;
    } else if (held) {
      const w = v2.norm(this.stickToWorld(st.x, st.y));
      fk.dir = v2.norm(v2.add(fk.dir, v2.scale(v2.sub(w, fk.dir), 1 - Math.exp(-dt * 5))));
    }
    const aim = this.freeKickAimDir(fk); me.intent.face = aim;
    // the run-up: the second press, timed to the strike (the aim and the curl are read as he strikes it)
    if (fk.stage === 'runup') { if (input.shoot.justPressed && (fk.pressAt ?? -1) < 0) fk.pressAt = this.time; this.charge = null; return; }
    if (this.phase !== 'play' || b.owner !== me || me.busy() || me.pendingKick) { if (!me.pendingKick) this.charge = null; return; }
    if (input.shoot.down) { if (!this.charge || this.charge.kind !== 'fk') this.charge = { kind: 'fk', t: 0 }; else this.charge.t += dt; }
    if (input.pass.down) { if (!this.charge || this.charge.kind !== 'pass') this.charge = { kind: 'pass', t: 0 }; else this.charge.t += dt; }
    if (input.lob.down) { if (!this.charge || this.charge.kind !== 'lob') this.charge = { kind: 'lob', t: 0 }; else this.charge.t += dt; }
    // the direction for a short one: the stick if it's held (indirect: the chosen direction), else where he's aiming
    const passDir = !fk.direct ? fk.dir : held ? v2.norm(this.stickToWorld(st.x, st.y)) : aim;
    const c = this.charge;
    if (c?.kind === 'fk' && (input.shoot.justReleased || c.t >= 1.15)) {
      const p = Math.max(0.12, Math.min(1, c.t / 1.0)); this.charge = null;
      if (fk.direct) { fk.stage = 'runup'; fk.releasedAt = this.time; fk.pressAt = -1; this.takeFreeKickShot(me, p, fk.aim.z, fk.aim.y, 0); }
      else this.startKick(me, 'shoot', p, aim, {});
    } else if (input.pass.justReleased) { const p = Math.min(1, Math.max(0.2, c?.t ?? 0.2) / 0.5); this.startKick(me, 'pass', p, passDir, { targetAgent: this.pickPassTarget(me, passDir, false, false, p) ?? undefined }); this.charge = null; }
    else if (input.through.justPressed) this.startKick(me, 'through', 0.7, passDir, { targetAgent: this.pickPassTarget(me, passDir, true) ?? undefined });
    else if (input.lob.justReleased) { const p = Math.min(1, Math.max(0.15, c?.t ?? 0.15) / 0.7); this.startKick(me, 'lob', p, passDir, { targetAgent: this.pickPassTarget(me, passDir, false, true, p) ?? undefined }); this.charge = null; }
    if (!input.shoot.down && !input.pass.down && !input.lob.down && !input.shoot.justReleased) this.charge = null;
  }

  /* ------------------------------ main loop ------------------------------ */
  /** Advance by a frame: input is read once, then the simulation runs in fixed steps. */
  update(dt: number, input?: InputManager) {
    if (this.ended || this.paused) return;
    if (input) this.coarseAim = input.lastSource === 'keyboard';
    // your keeper in possession (a catch, a back pass, a goal kick): you take him over
    if (this.humanTeam !== null && (this.phase === 'play' || this.phase === 'restart')) {
      const gk = this.teams[this.humanTeam].agents.find((a) => a.isGK);
      if (gk && this.ball.owner === gk && this.controlled !== gk) this.setControlled(gk);
    }
    if (input && this.controlled && this.humanTeam !== null) this.handleHuman(input, dt);
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP && !this.ended) { this.step(STEP); this.acc -= STEP; }
    this.alpha = this.acc / STEP;
  }

  private step(h: number) {
    this.stepCount++;
    if (this.freeKick && (this.setPiece?.kind !== 'freekick' || this.setPiece.taker !== this.freeKick.taker)) this.freeKick = null;
    if (this.penalty && ((this.penalty.stage === 'struck' && this.time - this.penalty.strikeAt > 2.5) || this.phase === 'kickoff' || (this.phase === 'dead' && this.penalty.stage !== 'struck'))) this.penalty = null;
    this.time += h;
    if (this.phase === 'play' || this.phase === 'restart' || this.phase === 'dead') this.clock += h;
    this.director?.update(h);

    if (this.phaseTimer > 0) {
      this.phaseTimer -= h;
      if (this.phaseTimer <= 0) {
        if (this.phase === 'restart' && !this.restartClear()) this.phaseTimer = STEP; // wait for the opponents to retreat
        else if (this.phase === 'kickoff' || this.phase === 'restart') { this.phase = 'play'; if (this.setPiece) this.giveControl(this.setPiece.taker); }
        else if (this.phase === 'dead') { const r = this.pendingRestart; this.pendingRestart = null; r?.(); }
        else if (this.phase === 'goal') { if (this.lastPlay) this.lastPlay.done = true; if (this.overtime || (this.extraTime && !this.level())) this.fullTime(); else this.kickoff(this.lastConceded); } // golden goal (a goal in the last play: the whistle at the kick-off)
        else if (this.phase === 'halftime') { if (this.extraTime) this.kickoff(this.firstKickoff); else { this.half = 2; this.kickoff(this.firstKickoff === 0 ? 1 : 0); } }
      }
    }
    for (const a of this.agents) { a.intent.steer = null; a.intent.boost = false; }
    this.kickoffPassStep();
    this.advantageStep();
    for (const t of this.teams) updateTeamAI(this, t, h);
    if (this.shootout) this.shootoutPositions();
    this.applyPhaseConstraints();
    if (this.phase === 'goal') this.applyCelebration();
    if (this.phase === 'play') { this.updatePendingKicks(); this.dribbleAssist(); this.scheduleTouch(); this.anticipate(); this.flairHold(); }

    this.driveSkills(h);
    for (const a of this.agents) {
      const mul = this.mods.speedMul[a.team] * this.teamSpeedBonus[a.team] * (this.phase === 'dead' || (this.phase === 'goal' && !this.celebration) ? 0.55 : 1);
      a.update(h, mul, this.surface.grip);
      const lim = { x: this.pitch.length / 2 + 3, z: this.pitch.width / 2 + 3 };
      a.pos.x = Math.max(-lim.x, Math.min(lim.x, a.pos.x)); a.pos.z = Math.max(-lim.z, Math.min(lim.z, a.pos.z));
    }
    // Animate every body (IK targets track the ball), then resolve contacts against those limbs.
    this.updateActionTargets();
    const ballPos = { x: this.ball.x, y: this.ball.y, z: this.ball.z };
    for (const a of this.agents) a.motion!.update(h, ballPos);
    if (this.phase === 'play' || this.phase === 'restart') { const sc = 330 / Math.max(60, this.opts.durationSec); for (const a of this.agents) a.tire(h, sc); } // (stamina: a full match's worth whatever its real length)
    this.updateSubs(h);
    for (const a of this.benched) { // sent off for sudden death: walk to the touchline and stand watching
      const d = v2.sub(a.ai.target, a.pos); const l = v2.len(d);
      a.intent.move = l > 0.4 ? v2.scale(v2.norm(d), Math.min(1, l / 2) * 0.8) : { x: 0, z: 0 }; a.intent.sprint = false; a.intent.steer = null;
      a.intent.face = l <= 0.4 ? v2.sub(ballPos, a.pos) : null; a.update(h, 1, this.surface.grip); a.motion!.update(h, ballPos);
    }
    this.resolveActions();
    if (this.phase === 'play') { this.updateOwnership(); this.collideBodies(); }
    this.holdBall();
    this.director?.steer(h);
    this.skillBall(h);
    this.expirePassAssist();
    const ev = this.ball.update(h, this.goals);
    if (ev === 'board') { if (this.ball.speed3() > 2.5) this.emit({ type: 'board', speed: this.ball.speed3() }); }
    else if (ev === 'post' || ev === 'bar') { this.emit({ type: 'post', bar: ev === 'bar' }); if (this.ball.inFlightShot) this.ball.inFlightShot = null; }
    if (this.shootout) this.watchShootout();
    if (this.phase === 'play') this.checkOffside();
    this.trackTouches();
    if (this.phase === 'play') this.checkBounds();
    this.separateAgents();
    if (this.ball.cage) this.keepInCage();
    // (chasing his own knock-on he is running, not carrying it)
    for (const a of this.agents) a.hasBall = this.ball.owner === a && !this.chasingKnock(a);
    if (this.ball.owner) this.possessionTeam = this.ball.owner.team;
    this.updateClockPhases();
  }

  /** The centre circle's radius (kick-offs). */
  get centreCircle() { return this.pitch.futsal ? 3 : 9.15; }
  private kickoffHelper: Agent | null = null;
  /** The kick-off's first pass (FIFA style): nobody moves until the taker has rolled a soft pass square to the
   *  team-mate alongside him, and that man stays put until he has it. Then it's open play. */
  kickoffPass: { passedAt: number; whistle: number; taker: Agent; to: Agent | null } | null = null;
  /** Seconds after the kick-off is set that the first pass goes by itself if you haven't played it (a bot taker plays
   *  it a moment after the whistle). */
  static KICKOFF_AUTO = 5;

  /** Play the kick-off's first pass: soft, along the ground, straight to the team-mate alongside. */
  playKickoffPass() {
    const sp = this.setPiece; const kp = this.kickoffPass; if (!sp || sp.kind !== 'kickoff' || !kp || kp.passedAt >= 0) return;
    const t = sp.taker; const h = kp.to;
    if (this.phase === 'kickoff') { this.phase = 'play'; this.phaseTimer = 0; }
    if (this.ball.owner !== t) this.giveControl(t);
    kp.passedAt = this.time;
    if (!h) { this.kickoffPass = null; return; } // (nobody to pass to: he plays on himself)
    this.startKick(t, 'pass', 0.3, v2.norm(v2.sub(h.pos, { x: this.ball.x, z: this.ball.z })), { targetAgent: h, kickoff: true });
  }

  /** The kick-off pass: due (from the bot taker, or by itself), and over once the man it's for has it. */
  private kickoffPassStep() {
    const kp = this.kickoffPass; if (!kp) return;
    const sp = this.setPiece; const b = this.ball; const h = kp.to;
    if (kp.passedAt < 0) {
      if (!sp || sp.kind !== 'kickoff') { this.kickoffPass = null; return; }
      const human = this.humanTeam === sp.team;
      if (this.time >= (human ? this.kickoffAt + Match.KICKOFF_AUTO : kp.whistle + 0.5)) this.playKickoffPass();
      return;
    }
    // (he has it, someone else touched it, or it never got there: open play)
    if (!h || b.owner === h || (b.lastTouch && b.lastTouch !== h && b.lastTouch !== kp.taker) || this.time - kp.passedAt > 3.5) this.kickoffPass = null;
  }
  private kickoffAt = 0;

  /** Radius opponents must keep from the ball at a set piece. */
  setPieceRoom(kind: SetPieceKind): number {
    const f = this.pitch.futsal;
    switch (kind) { case 'kickoff': return 0; case 'throw': return f ? 4 : 3; case 'goalkick': return f ? 5 : 12; default: return f ? 5 : 9.15; }
  }
  /** Is a point inside the area the defending side must vacate (ball radius, plus the box for goal kicks and penalties)? */
  inSetPieceZone(p: V2, margin = 0): boolean { return v2.dist(this.clearOfSetPiece(p, margin), p) > 1e-3; }
  /** The nearest point to p outside that area. */
  clearOfSetPiece(p: V2, margin = 0): V2 {
    const sp = this.setPiece; if (!sp) return p;
    let q = { ...p };
    const box = sp.kind === 'goalkick' || sp.kind === 'penalty';
    for (let it = 0; it < 3; it++) {
      const r = this.setPieceRoom(sp.kind) + margin; const d = v2.sub(q, sp.pos); const dl = v2.len(d);
      if (r > 0 && dl < r) {
        const t = this.teams[sp.team]; const out = dl > 0.1 ? v2.norm(d) : { x: -t.attackDir * (sp.kind === 'goalkick' ? -1 : 1), z: 0 };
        q = v2.add(sp.pos, v2.scale(out, r));
        // near a touchline or the corner flag the radial way out leaves the pitch: slide round the circle back onto it
        const lx = this.pitch.length / 2 - 0.5, lz = this.pitch.width / 2 - 0.5;
        if (Math.abs(q.z) > lz) { const z = Math.sign(q.z) * lz; const h = Math.sqrt(Math.max(0, r * r - (z - sp.pos.z) ** 2)); const c = [sp.pos.x + h, sp.pos.x - h].filter((x) => Math.abs(x) <= lx); q = { x: c.length ? c.reduce((a, b) => (Math.abs(b - p.x) < Math.abs(a - p.x) ? b : a)) : q.x, z }; }
        if (Math.abs(q.x) > lx) { const x = Math.sign(q.x) * lx; const h = Math.sqrt(Math.max(0, r * r - (x - sp.pos.x) ** 2)); const c = [sp.pos.z + h, sp.pos.z - h].filter((z) => Math.abs(z) <= lz); q = { x, z: c.length ? c.reduce((a, b) => (Math.abs(b - p.z) < Math.abs(a - p.z) ? b : a)) : q.z }; }
      }
      if (box) {
        const { length: L, boxDepth, boxWidth } = this.pitch;
        const dir = sp.kind === 'goalkick' ? this.teams[sp.team].attackDir : -this.teams[sp.team].attackDir; // pointing out of the box
        const lineX = -dir * L / 2; const depth = (q.x - lineX) * dir; const m = margin + (sp.kind === 'goalkick' ? 1 : 0.5);
        if (depth < boxDepth + m && Math.abs(q.z) < boxWidth / 2 + m) {
          const front = boxDepth + m - depth, side = boxWidth / 2 + m - Math.abs(q.z);
          if (front <= side) q = { x: lineX + dir * (boxDepth + m), z: q.z }; else q = { x: q.x, z: Math.sign(q.z || 1) * (boxWidth / 2 + m) };
        }
      }
    }
    return q;
  }
  /** Everyone who must be clear of the ball at this restart is. Stragglers are moved after a few seconds. */
  private restartClear(): boolean {
    const sp = this.setPiece; if (!sp) return true;
    const late = this.time - this.restartAt > 3.2;
    let clear = true;
    if (sp.walk) {
      const d = v2.dist(sp.taker.pos, sp.walk.spot);
      if (d > 0.3 && this.time - this.restartAt < 8) clear = false; else sp.walk = undefined;
    }
    for (const a of this.agents) {
      if (a === sp.taker || (sp.kind === 'penalty' && a.isGK && a.team !== sp.team)) continue;
      if (a.team === sp.team && sp.kind !== 'penalty') continue;
      if (this.freeKick?.wall.includes(a)) continue;
      if (!this.inSetPieceZone(a.pos, -0.3)) continue;
      if (late) { a.pos = this.clearOfSetPiece(a.pos, 0.2); a.prevPos = { ...a.pos }; a.vel = { x: 0, z: 0 }; } else clear = false;
    }
    return clear;
  }

  /** The keeper with the ball in his hands in open play, if any: the other side gives him room (see keeperRoom). */
  keeperWithBall(): Agent | null {
    const b = this.ball; const k = b.owner;
    return b.held && k?.isGK && this.phase === 'play' && !this.setPiece && !this.penalty && !this.shootout ? k : null;
  }
  /** The nearest point to p outside keeper k's penalty area, by `margin` (a point already outside comes back as is). */
  outOfKeeperBox(k: Agent, p: V2, margin = 0): V2 {
    const { length: L, boxDepth, boxWidth } = this.pitch; const dir = this.teams[k.team].attackDir; // (pointing out of his box)
    const depth = (p.x + dir * L / 2) * dir; const m = margin;
    if (depth >= boxDepth + m || Math.abs(p.z) >= boxWidth / 2 + m) return p;
    const front = boxDepth + m - depth, side = boxWidth / 2 + m - Math.abs(p.z);
    return front <= side ? { x: -dir * L / 2 + dir * (boxDepth + m), z: p.z } : { x: p.x, z: Math.sign(p.z || 1) * (boxWidth / 2 + m) };
  }
  /** The keeper has it in his hands: nobody on the other side may be in his area. Anyone in it when he takes it jogs out
   *  (no sprinting back in to close him down), and nobody walks back in until he has let it go. Both sides, and the
   *  player you control too. */
  private keeperRoom() {
    const k = this.keeperWithBall(); if (!k) return;
    const ball = { x: this.ball.x, z: this.ball.z };
    for (const a of this.agents) {
      if (a.team === k.team || a.busy()) continue;
      const inside = v2.dist(this.outOfKeeperBox(k, a.pos, 0), a.pos) > 1e-3;
      const out = v2.sub(this.outOfKeeperBox(k, a.pos, 0.8), a.pos); const ol = v2.len(out);
      if (inside) {
        a.intent.move = ol > 0.05 ? v2.scale(v2.norm(out), 0.55) : { x: 0, z: 0 }; a.intent.sprint = false; a.intent.steer = null; a.intent.jockey = false;
        a.intent.face = v2.sub(ball, a.pos);
      } else if (ol > 1e-3 && a.intent.move) {
        // on the edge of it: anything heading back in is taken out of his run
        const n = v2.norm(out); const inward = v2.dot(a.intent.move, n);
        if (inward < 0) a.intent.move = v2.sub(a.intent.move, v2.scale(n, inward));
      }
    }
  }

  /** Kick-offs and restarts: everyone holds position, the taker waits at the ball, opponents keep their distance. */
  private applyPhaseConstraints() {
    if (this.phase === 'kickoff' || this.phase === 'halftime') { for (const a of this.agents) { a.intent.move = { x: 0, z: 0 }; a.intent.sprint = false; } return; }
    this.keeperRoom();
    // the kick-off pass on its way: the man it's for stays where he is and lets it come to him
    { const kp = this.kickoffPass; const h = kp?.to;
      if (kp && kp.passedAt >= 0 && h && this.ball.owner !== h && !h.busy()) { h.intent.move = { x: 0, z: 0 }; h.intent.steer = { x: 0, z: 0 }; h.intent.sprint = false; h.intent.jockey = false; h.intent.face = v2.sub({ x: this.ball.x, z: this.ball.z }, h.pos); } }
    const sp = this.setPiece;
    if (!sp || (this.phase !== 'restart' && this.phase !== 'play')) return;
    if (this.phase === 'restart') {
      const wk = sp.walk; const to = wk ? v2.sub(wk.spot, sp.taker.pos) : null; const l = to ? v2.len(to) : 0;
      sp.taker.intent.steer = to && l > 0.12 ? v2.scale(v2.norm(to), Math.min(1, 0.25 + l / 2.5)) : { x: 0, z: 0 };
      if (wk) { sp.taker.intent.sprint = false; sp.taker.intent.jockey = false; sp.taker.intent.face = l < 1.5 ? wk.face : null; }
    }
    else if (sp.taker === this.ball.owner) { if (!sp.taker.pendingKick) sp.taker.intent.steer = { x: 0, z: 0 }; }
    if (sp.kind === 'kickoff') {
      // nobody moves (and the other side stays out of the circle) until the ball is played
      for (const a of this.agents) {
        if (a === sp.taker || a.isGK) { if (a === sp.taker && !a.pendingKick && a.action?.type !== 'kick') { a.intent.steer = { x: 0, z: 0 }; a.intent.move = { x: 0, z: 0 }; } continue; }
        a.intent.move = { x: 0, z: 0 }; a.intent.sprint = false; a.intent.steer = null; a.intent.face = v2.sub({ x: this.ball.x, z: this.ball.z }, a.pos);
      }
      return;
    }
    const fk = this.freeKick;
    if (fk) fk.wall.forEach((a, i) => {
      // the wall holds its line, facing the ball, until it's struck
      if (a.busy()) return;
      const d = v2.sub(fk.wallSpots[i], a.pos); const l = v2.len(d);
      a.intent.move = l > 0.12 ? v2.scale(v2.norm(d), Math.min(1, l * 1.5)) : { x: 0, z: 0 }; a.intent.sprint = false; a.intent.steer = null; a.intent.jockey = false;
      a.intent.face = v2.sub({ x: this.ball.x, z: this.ball.z }, a.pos);
    });
    for (const a of this.agents) {
      if (a === sp.taker || fk?.wall.includes(a)) continue;
      if (sp.kind === 'penalty' && a.isGK && a.team !== sp.team) { a.intent.move = { x: 0, z: (this.ball.z * 0.2 - a.pos.z) }; continue; }
      if (a.team === sp.team && sp.kind !== 'penalty') continue;
      // Anyone inside the restricted area heads straight out of it (and may not walk back in until the ball is played).
      if (this.inSetPieceZone(a.pos, 0.6)) {
        const out = v2.sub(this.clearOfSetPiece(a.pos, 1.2), a.pos); const ol = v2.len(out);
        const inward = a.intent.move ? v2.dot(a.intent.move, out) < 0.2 * v2.len(a.intent.move) * ol : true;
        if (this.phase === 'restart' || inward || this.inSetPieceZone(a.pos, 0)) { a.intent.move = ol > 0.05 ? v2.norm(out) : { x: 0, z: 0 }; a.intent.sprint = ol > 5; a.intent.face = v2.sub({ x: this.ball.x, z: this.ball.z }, a.pos); }
      }
    }
  }

  /** Time's up, but the whistle waits for the last play: the side on the ball when the added time ran out (or with a
   *  set piece to take) keeps it until an opponent actually has it - he controls it, the keeper gathers it, or the
   *  other side is given the restart (a goal kick, a throw, a free kick, the kick-off after a goal). A touch, a block or
   *  a clearance that nobody brings under control doesn't end it; a corner, free kick or penalty is played out, and a
   *  goal ends it. A side that just keeps the ball gets `LAST_PLAY_MAX` of the match's length (about half a minute of
   *  a full match) before the referee loses patience. */
  lastPlay: { team: number; at: number; done: boolean } | null = null;
  static LAST_PLAY_MAX = 0.09;
  private lastPlayOver(): boolean {
    const lp = this.lastPlay ?? (this.lastPlay = { team: this.possessionTeam, at: this.time, done: false });
    if (lp.team < 0 || this.possessionTeam !== lp.team || this.time - lp.at > Math.max(8, Match.LAST_PLAY_MAX * this.opts.durationSec)) lp.done = true;
    return lp.done;
  }
  /** The whistle goes with a set piece pending (the other side's restart): nothing of it carries over the break. */
  private clearRestart() {
    this.pendingRestart = null; this.freeKick = null; this.corner = null; this.throwPlan = null; this.kickoffPass = null; this.advantage = null;
    if (!this.shootout) this.penalty = null;
    for (const a of this.agents) { a.pendingKick = null; if (a.action?.type === 'kick') a.action = null; }
  }

  private updateClockPhases() {
    if (this.phase !== 'play' && this.phase !== 'restart' && this.phase !== 'dead' && !(this.lastPlay && this.phase === 'kickoff')) return;
    if (this.shootout) return;
    const f = this.frac;
    const pending = this.director ? !this.director.done : false;
    const perMin = 1 / this.opts.clockMinutes;
    if (this.half === 1 && f >= 0.5 && (this.phase === 'play' || this.added[0] >= 0)) {
      // the board goes up: a minute or three (one more if an attack is building), and the half ends once they're played
      // and the side on the ball has lost it (the last play) - or a moment later if a forced goal is still on
      if (this.added[0] < 0) { this.added[0] = 1 + Math.floor(Math.random() * (this.pitch.futsal ? 2 : 3)) + (this.director?.pushing ? 1 : 0); this.emit({ type: 'addedTime', half: 1, minutes: this.added[0] }); }
      const end = 0.5 + this.added[0] * perMin;
      if (f >= end && this.lastPlayOver() && (!this.director?.pushing || f >= end + 1.5 * perMin)) {
        this.clearRestart(); this.lastPlay = null;
        this.phase = 'halftime'; this.phaseTimer = 3; this.setPiece = null;
        for (const t of this.teams) t.attackDir = (t.attackDir === 1 ? -1 : 1);
        this.ball.owner = null; this.ball.held = false; for (const a of this.agents) a.energy = Math.min(1, a.energy + 0.15); this.emit({ type: 'halftime' }); this.stoppage = false; return; // (a breather at the break)
      }
      this.stoppage = true;
    }
    if (this.overtime) {
      // sudden death: shrink the teams as it goes on; the scripted golden goal ends it (failsafe if it stalls)
      const el = this.clock - this.overtime.start; const size = el < 15 ? 3 : el < 30 ? 2 : 1;
      if (size < this.overtime.size && this.phase === 'play') this.shrinkTo(size);
      // a golden goal that won't come: level, it goes to penalties (anything else, the failsafe)
      if (pending && el > this.overtime.at + 45 && this.phase === 'play') { if (this.level()) this.startShootout(); else this.awardRemaining(); }
      return;
    }
    if (this.extraTime) {
      // golden-goal extra time: the first goal wins it. Still level late on, both defences shut up shop (no late goals)
      // and it goes to penalties.
      const et = this.extraTime; const owed = this.level() && (this.needsWinner() || this.director?.goldenGoalSide != null);
      if (this.director) this.director.locked = owed && f >= et.end - 6 * perMin;
      if (f >= et.end && this.lastPlayOver()) {
        if (this.director) this.director.locked = false; this.clearRestart();
        if (owed) this.startShootout();
        else if (!this.director || this.director.inRange()) this.fullTime();
        else this.awardRemaining();
      }
      return;
    }
    if (this.half === 2 && f >= 1) {
      // the board: two to five minutes (one more if the result is still open), played in full; then it's over - or, if
      // the result is still open, extra time (sudden death in futsal)
      if (this.added[1] < 0) { this.added[1] = this.pitch.futsal ? 1 + Math.floor(Math.random() * 2) + (pending ? 1 : 0) : Math.min(6, 2 + Math.floor(Math.random() * 4) + (pending ? 1 : 0)); this.emit({ type: 'addedTime', half: 2, minutes: this.added[1] }); }
      this.stoppage = true;
      if (f >= 1 + this.added[1] * perMin && this.lastPlayOver()) {
        const ot = this.opts.script?.overtime;
        if (ot && this.level()) { this.clearRestart(); if (this.pitch.futsal) this.startOvertime(ot); else this.startExtraTime(ot); return; }
        if (!this.director || this.director.inRange()) { this.clearRestart(); this.fullTime(); return; }
        if (this.phase !== 'play') return; // (playing on for the result: the rest waits for the ball to be in play)
        // level and the result needs a winner: extra time. Anything else (a goal still owed either way) plays on a little
        // longer, as referees do, and goes to extra time if that makes it level - the failsafe only as a last resort
        if (this.level() && this.needsWinner()) { this.unresolved(); return; }
        // (still a goal short after a few more minutes: extra time to find it, rather than one out of nowhere)
        if (f >= 1 + (this.added[1] + 6) * perMin || f >= OVERRUN_LIMIT) this.unresolved();
      }
    }
  }
  private level() { return this.teams[0].score === this.teams[1].score; }
  /** The drawn result needs a winner (it's a win or a defeat, not a draw). */
  private needsWinner() { const d = this.director; return !!d && (d.lo >= 1 || d.hi <= -1); }
  /** Full time and the result isn't there yet: extra time (sudden death in futsal), never a goal out of nowhere. */
  private unresolved() {
    const d = this.director!;
    if (this.pitch.futsal) {
      if (this.level() && this.needsWinner()) { this.startOvertime({ side: d.lo >= 1 ? 'home' : 'away', at: 6 + Math.random() * 22 }); return; }
      this.awardRemaining(); return; // (rare: futsal has no extra time)
    }
    // (a match meant to go to extra time that isn't level: already won by the right side, it's over; otherwise the
    // goals that level it are awarded, and extra time is played)
    const ot = this.opts.script?.overtime;
    if (ot && !this.level()) { if (Math.sign(this.teams[0].score - this.teams[1].score) === (ot.side === 'home' ? 1 : -1)) this.fullTime(); else this.awardRemaining(); return; }
    this.startExtraTime(ot ?? null);
  }
  /** Level after 90 minutes: 30 minutes of golden-goal extra time (the first goal wins it), then penalties. A scripted
   *  golden goal (`ot`) belongs to its side and comes around its time; otherwise it's the side the result needs. */
  private startExtraTime(ot: { side: 'home' | 'away'; at: number } | null) {
    const perMin = 1 / this.opts.clockMinutes;
    this.extraTime = { start: this.frac, end: this.frac + 30 * perMin }; this.stoppage = false; this.lastPlay = null;
    this.phase = 'halftime'; this.phaseTimer = 3; this.setPiece = null; this.ball.owner = null; this.ball.held = false;
    for (const a of this.agents) a.energy = Math.min(1, a.energy + 0.08);
    if (ot) this.director?.startOvertime(ot.side === 'home' ? 0 : 1, (this.clock + ot.at) / this.opts.durationSec);
    this.emit({ type: 'extratime' });
  }

  /* ------------------------------ penalty shootout ------------------------------ */
  private startShootout() {
    const d = this.director; const need = d?.neededGoals() ?? [];
    const winner = need.length ? need[0] : d && d.hi <= -1 ? 1 : d && d.lo >= 1 ? 0 : Math.random() < 0.5 ? 0 : 1;
    // (everyone taken off during sudden death comes back on for it; the outfield players take the kicks, best first)
    for (const a of this.benched) { this.teams[a.team].agents.push(a); this.agents.push(a); }
    this.benched = [];
    const order = this.teams.map((t) => { const out = t.agents.filter((a) => !a.isGK).sort((p, q) => q.skill.shoot - p.skill.shoot); return out.length ? out : t.agents.slice(); }) as [Agent[], Agent[]];
    const first = Math.random() < 0.5 ? 0 : 1;
    this.shootout = { winner, first, kicks: [], order, live: null, done: false };
    if (this.director) this.director.locked = false;
    this.stoppage = false; this.setPiece = null; this.penalty = null; this.ball.owner = null; this.ball.held = false;
    this.emit({ type: 'shootout', first });
    this.deadBall(2.6, () => this.nextShootoutKick());
  }
  /** Goals and kicks taken so far, per team. */
  shootoutTally() {
    const so = this.shootout!; const t = [{ taken: 0, scored: 0 }, { taken: 0, scored: 0 }];
    for (const k of so.kicks) { t[k.team].taken++; if (k.scored) t[k.team].scored++; }
    return t;
  }
  /** Is the shootout decided? (Five each, then sudden death round by round.) */
  private shootoutWinner(): number | null {
    const t = this.shootoutTally();
    for (const a of [0, 1]) { const b = 1 - a; if (t[a].taken <= 5 && t[b].taken <= 5 && t[a].scored > t[b].scored + (5 - t[b].taken)) return a; }
    if (t[0].taken === t[1].taken && t[0].taken >= 5 && t[0].scored !== t[1].scored) return t[0].scored > t[1].scored ? 0 : 1;
    return null;
  }
  /** The rig: the side meant to lose only scores if that still leaves the scripted winner able to win it. */
  shootoutAllows(team: number): boolean {
    const so = this.shootout; if (!so || team === so.winner) return true;
    const t = this.shootoutTally(); const W = t[so.winner], L = t[team]; const ls = L.scored + 1, lt = L.taken + 1;
    // (in the first five it may score while the winner, scoring the rest of its own, would still finish ahead; once it
    // goes to sudden death its kicks are the ones that are kept out)
    if (lt <= 5 && W.taken <= 5) return ls < W.scored + (5 - W.taken);
    return false;
  }
  private nextShootoutKick() {
    const so = this.shootout!; const w = this.shootoutWinner();
    if (w !== null) { const t = this.shootoutTally(); so.done = true; this.emit({ type: 'shootoutEnd', winner: w, home: t[0].scored, away: t[1].scored }); this.fullTime(); return; }
    const team = so.kicks.length % 2 === 0 ? so.first : 1 - so.first;
    const n = so.kicks.filter((k) => k.team === team).length; const list = so.order[team]; const taker = list[n % list.length];
    // every kick at the same end: the kicking side attacks it
    this.teams[team].attackDir = 1; this.teams[1 - team].attackDir = -1;
    const L = this.pitch.length; this.restart('penalty', team, { x: L / 2 - (this.pitch.futsal ? 6 : 11), z: 0 }, taker);
    so.live = { team, taker, struck: -1 };
  }
  /** Everyone not in this kick waits: outfield players arm in arm on the halfway line, the other keeper by the box. */
  private shootoutPositions() {
    const so = this.shootout!; const live = so.live; const pen = this.penalty; const { length: L, boxDepth, boxWidth } = this.pitch;
    const kickTeam = live?.team ?? -1; let i = [0, 0];
    for (const a of this.agents) {
      if (live && a === live.taker && !(pen && pen.stage === 'struck')) continue;
      if (a.isGK && kickTeam >= 0 && a.team !== kickTeam) continue; // (the keeper facing the kick)
      const spot = a.isGK ? { x: L / 2 - boxDepth - 2, z: (boxWidth / 2 + 3) * (a.team === 0 ? 1 : -1) } : { x: (a.team === 0 ? -1.2 : 1.2), z: (i[a.team]++ - 4.5) * 1.1 };
      const d = v2.sub(spot, a.pos); const l = v2.len(d);
      a.intent.move = l > 0.4 ? v2.scale(v2.norm(d), Math.min(1, l / 3) * 0.7) : { x: 0, z: 0 }; a.intent.sprint = false; a.intent.steer = null; a.intent.jockey = false;
      a.intent.face = l <= 0.4 ? { x: 1, z: 0 } : null;
    }
  }
  private recordShootoutKick(scored: boolean) {
    const so = this.shootout!; const live = so.live; if (!live) return;
    so.live = null; so.kicks.push({ team: live.team, scored });
    this.emit({ type: 'shootoutKick', team: live.team, scored, taker: live.taker });
    this.deadBall(1.8, () => this.nextShootoutKick());
  }
  /** Watching the kick: in, or saved/missed (held, out, or its moment has passed - no rebounds in a shootout). */
  private watchShootout() {
    const so = this.shootout; if (!so?.live || this.phase !== 'play') return;
    const pen = this.penalty;
    if (so.live.struck < 0) { if (pen && pen.stage === 'struck' && pen.taker === so.live.taker) so.live.struck = this.time; else return; }
    const b = this.ball; const keeper = this.opponentsOf(so.live.team).agents.find((a) => a.isGK);
    if ((b.held && b.owner === keeper) || this.time - so.live.struck > 1.7 || (b.speed() < 0.4 && this.time - so.live.struck > 0.6)) this.recordShootoutKick(false);
  }

  /** Level after regulation (futsal): sudden death, starting 3v3; the golden goal is now the director's next event. */
  private startOvertime(ot: { side: 'home' | 'away'; at: number }) {
    this.overtime = { start: this.clock, size: 4, at: ot.at }; this.stoppage = false; this.lastPlay = null;
    this.director?.startOvertime(ot.side === 'home' ? 0 : 1, (this.clock + ot.at) / this.opts.durationSec);
    this.shrinkTo(3);
    this.kickoff(this.firstKickoff);
  }

  /** Take players off until each side has `size` outfield players (+ keeper): those furthest from the ball go, never the
   *  player you control or whoever has the ball. */
  private shrinkTo(size: number) {
    if (!this.overtime) return;
    const bp = { x: this.ball.x, z: this.ball.z }; const W = this.pitch.width;
    for (const t of this.teams) {
      let outfield = t.agents.filter((a) => !a.isGK);
      while (outfield.length > size) {
        const cands = outfield.filter((a) => a !== this.controlled && a !== this.ball.owner && a !== this.setPiece?.taker);
        const a = (cands.length ? cands : outfield).slice().sort((p, q) => v2.dist(q.pos, bp) - v2.dist(p.pos, bp))[0];
        t.agents = t.agents.filter((x) => x !== a); this.agents = this.agents.filter((x) => x !== a);
        a.action = null; a.pendingKick = null; a.hasBall = false; a.isHuman = false;
        const k = this.benched.filter((x) => x.team === t.index).length;
        a.ai.target = { x: (t.index === 0 ? -1 : 1) * (2.5 + k * 1.3), z: W / 2 + 1.4 }; // the bench, far touchline
        this.benched.push(a);
        outfield = t.agents.filter((x) => !x.isGK);
      }
    }
    this.overtime.size = size;
    this.emit({ type: 'overtime', size });
  }

  private fullTime() { this.phase = 'fulltime'; this.ended = true; this.ball.owner = null; this.emit({ type: 'fulltime' }); }

  /** Failsafe: the human has stalled the match past the stoppage limit; the remaining scripted goals are awarded. */
  private awardRemaining() {
    const d = this.director!;
    for (const team of d.neededGoals()) {
      const t = this.teams[team]; t.score++; d.onGoal(team);
      this.emit({ type: 'goal', team, scorer: t.agents[t.agents.length - 1], forced: true });
    }
    // level after the regulation goals: sudden death is still played (it has its own failsafe)
    const ot = this.opts.script?.overtime;
    if (ot && !this.overtime && !this.extraTime && this.teams[0].score === this.teams[1].score) { if (this.pitch.futsal) this.startOvertime(ot); else this.startExtraTime(ot); return; }
    this.fullTime();
  }

  /** Give a player control of a (stationary) ball, e.g. a set-piece taker. */
  private giveControl(a: Agent) {
    const b = this.ball;
    b.held = a.isGK && this.setPiece?.kind !== 'goalkick' && this.inOwnBox(a, b.x, b.z);
    b.owner = a; b.lastTouch = a; b.lastTouchTeam = a.team; this.possessionTeam = a.team;
    a.ai.nextDecision = this.time + (this.setPiece?.kind === 'kickoff' ? (this.kickoffPass ? 30 : 0.1) : 0.35 + Math.random() * 0.3); // (a kick-off is the soft first pass, played for him)
    this.aimUpfield(a);
  }

  /** Default carry direction for an AI player who has just won the ball: toward the opponents' goal. */
  private aimUpfield(a: Agent) {
    const gx = this.teams[a.team].attackDir * this.pitch.length / 2;
    a.ai.mode = 'dribble'; a.ai.target = { x: a.pos.x + Math.sign(gx - a.pos.x) * 6, z: a.pos.z * 0.85 };
    if (this.aiDriven(a)) a.intent.move = v2.norm(v2.sub(a.ai.target, a.pos));
  }

  /* ------------------------------ human control ------------------------------ */
  stickToWorld(x: number, y: number): V2 {
    const { right, forward } = this.controlBasis;
    return { x: right.x * x + forward.x * y, z: right.z * x + forward.z * y };
  }
  aiDriven(a: Agent) { return !a.isHuman || this.autopilot; }

  private handleHuman(input: InputManager, dt: number) {
    const me = this.controlled!; const team = this.teams[this.humanTeam!];
    const move = this.stickToWorld(input.move.x, input.move.y);
    const active = v2.len(move) > 0.1 || input.sprint.down || input.pass.down || input.shoot.down || input.through.down || input.lob.down || input.switch.down || !!input.loft?.down || input.slide.down;
    this.idleTime = active ? 0 : this.idleTime + dt;
    this.autopilot = this.idleTime > (this.freeKick?.taker === me ? 20 : this.setPiece?.taker === me && this.setPiece.kind === 'corner' ? 12 : this.setPiece?.taker === me && this.setPiece.kind === 'throw' ? 6 : 2.0); // a free kick can be lined up at leisure (and a corner or a throw gets a moment)
    if (this.autopilot) { this.charge = null; this.shotTap = null; this.flairHeld = false; return; }
    this.flairHeld = !!input.flair?.down;
    if (input.pass.justPressed || input.shoot.justPressed) { const me0 = this.controlled; if (me0) this.pressRun = { dir: me0.speed() > 1.5 ? v2.norm(me0.vel) : { ...me0.heading }, at: this.time }; }
    if (this.shotTap && this.time - this.shotTap.at > 0.6) this.shotTap = null;
    me.intent.move = move; me.intent.sprint = input.sprint.down; me.intent.face = null; me.intent.jockey = false; this.stick = move;
    // Going for a loose ball (the stick roughly at it): he's drawn onto the line it's travelling, to where he can meet
    // it, as a bot runs to it - not to where it is now, to watch it bounce past
    { const b = this.ball; const bp = { x: b.x, z: b.z }; const dB = v2.dist(me.pos, bp); const ml = v2.len(move);
      if (!b.owner && !b.held && this.phase === 'play' && ml > 0.3 && dB > 0.6 && dB < 7 && b.speed3() > 1.5 && !(b.lastTouchTeam === me.team && me.ai.expectBall > this.time)) {
        const to = v2.scale(v2.sub(bp, me.pos), 1 / dB);
        if (v2.dot(v2.scale(move, 1 / ml), to) > 0.5) {
          const ti = v2.sub(interceptPoint(this, me, 1.6), me.pos);
          if (v2.len(ti) > 0.2) me.intent.move = v2.scale(v2.norm(v2.add(v2.scale(move, 0.35 / ml), v2.scale(v2.norm(ti), 0.65))), ml);
        }
      } }
    // Kick-off: any kick button plays the soft first pass (from just after the whistle is set; it goes by itself after
    // a few seconds anyway), and until it's played he doesn't move
    if (this.kickoffPass && this.kickoffPass.passedAt < 0 && this.kickoffPass.taker === me && this.setPiece?.kind === 'kickoff') {
      me.intent.move = { x: 0, z: 0 }; me.intent.sprint = false;
      if (this.time - this.kickoffAt > 0.45 && (input.pass.justPressed || input.shoot.justPressed || input.lob.justPressed || input.through.justPressed)) this.playKickoffPass();
      this.charge = null; return;
    }
    if (this.phase !== 'play' && this.phase !== 'restart') return;
    if (this.freeKick?.taker === me) { this.freeKickInput(input, dt); return; }
    if (this.penalty) { if (this.penaltyInput(input, dt, me)) return; }
    if (this.shootout) { me.intent.move = { x: 0, z: 0 }; return; } // (in a shootout you take your kicks and pick your keeper's dive; nothing else)
    if (this.setPiece?.kind === 'throw' && this.setPiece.taker === me && !this.pitch.futsal) { this.throwInput(input, dt, me, move); return; }
    if (this.setPiece?.kind === 'corner' && this.setPiece.taker === me && this.corner?.taker === me) { this.cornerInput(input, dt, me); return; }
    const b = this.ball; const bp = { x: b.x, z: b.z };
    // Receive assist: a pass is on its way to you. With the stick neutral, or still held the way the pass was aimed,
    // you come to meet it; a new direction on the stick takes over.
    const pa = this.passAssist; this.receiveAssisting = false;
    // An underhit pass: once he can see it won't reach where he's running, the receiver turns and comes back to meet it
    // (whatever the stick says), rather than running on while it dies behind him.
    const stickAway = pa !== null && v2.len(move) > 0.2 && v2.dot(v2.norm(move), pa.aim) <= 0.5; // the stick isn't along the pass
    const rpRescue = stickAway && pa && !b.owner ? receivePoint(this, me, pa.lofted ? 2.3 : 1.5, move) : null;
    const stickWins = rpRescue !== null && !(v2.dist(rpRescue.p, me.pos) > 0.5 && v2.dot(v2.norm(v2.sub(rpRescue.p, me.pos)), v2.norm(move)) > 0.35);
    if (!b.owner && pa && pa.receiver === me && b.lastTouch === pa.passer && this.time - b.lastTouchTime > 0.3 && stickWins && this.passFallsShort(me)) {
      const meet = interceptPoint(this, me, pa.lofted ? 2.3 : 1.5); const to = v2.sub(meet, me.pos);
      me.intent.move = v2.len(to) > 0.3 ? v2.norm(to) : { x: 0, z: 0 }; me.intent.sprint = v2.len(to) > 2; me.intent.face = null;
      this.receiveAssisting = true;
    } else if (!b.owner && b.lastTouchTeam === me.team && (me.ai.expectBall > this.time || pa?.receiver === me)) {
      const stillAiming = pa !== null && pa.receiver === me && v2.len(move) > 0.2 && v2.dot(v2.norm(move), pa.aim) > 0.5;
      // running on with the stick: the reception point is chosen along his run, and he's helped onto it unless the
      // stick points well away from it
      const held = v2.len(move) > 0.2 && !stillAiming;
      const runDir = pa && pa.receiver === me && pa.run ? pa.run : null;
      const rp = pa?.lofted ? receiveInAir(this, me, held ? move : runDir) : receivePoint(this, me, 1.5, held ? move : runDir);
      const onLine = held && v2.dist(rp.p, me.pos) > 0.5 && v2.dot(v2.norm(v2.sub(rp.p, me.pos)), v2.norm(move)) > 0.35;
      // ...and as it arrives (the last 0.8 s - long enough that he hasn't been walked off its line) he takes it whatever the stick says: the stick then decides which
      // way his first touch goes, not whether he gets the ball
      const arriving = !pa?.lofted && pa?.receiver === me && rp.t < 0.8 && v2.dist(rp.p, me.pos) < 3.5 && !(input.sprint.down && v2.len(move) > 0.2 && v2.dot(v2.norm(move), v2.norm(v2.sub(rp.p, me.pos))) < -0.5);
      // ...and asking for a first-time pass or shot (the button down, or already queued) is asking him to meet it: the
      // stick is then where it's to go, not where he's to run
      const firstTime = this.phase === 'play' && (this.queued?.agent === me || !!me.pendingKick || input.shoot.down || input.pass.down || input.through.down || input.lob.down) && !(input.sprint.down && v2.len(move) > 0.2 && v2.dist(rp.p, me.pos) > 0.5 && v2.dot(v2.norm(move), v2.norm(v2.sub(rp.p, me.pos))) < -0.5);
      if (v2.len(move) < 0.2 || stillAiming || onLine || arriving || firstTime) {
        // a through ball is run onto (to the spot it was played into); anything else is met
        // a dying pass is met, at pace, wherever it has got to (no waiting at the spot for it to creep in)
        const dying = pa?.receiver === me && this.time - b.lastTouchTime > 0.3 && this.passFallsShort(me);
        const through = !dying && pa && pa.receiver === me && pa.spot && pa.run;
        // through ball: get to the spot (easing off if early), and run on once the ball is nearly there
        const ballNear = through && v2.dist(bp, me.pos) < 4 + v2.len(me.vel) * 0.3;
        // (...and once he's got to where it was played, or gone past it, he takes it like any other pass: where the
        // ball really is, not where it was meant to be)
        const arrived = through && pa!.spot && (v2.dist(me.pos, pa!.spot) < 2 || v2.dot(v2.sub(me.pos, pa!.spot), pa!.run!) > 0);
        const toSpot = through && !ballNear && !arrived;
        // through balls: run for the spot where the ball will actually be (the point of its real path nearest the planned
        // one), and if early keep jogging on along the line so the ball catches him in stride
        let spot = pa?.spot ?? null;
        // (only once its path can be seen to get there: until then, the spot it was played to)
        if (toSpot && spot) { const planned = spot; let bd = 4; for (const q of this.predicted()) { if (q.y > 1.2) continue; const d = Math.hypot(q.x - planned.x, q.z - planned.z); if (d < bd) { bd = d; spot = { x: q.x, z: q.z }; } } }
        const atSpot = toSpot && v2.dist(me.pos, spot!) < 2 && !this.passFallsShort(me);
        let meet = dying ? interceptPoint(this, me, pa?.lofted ? 2.3 : 1.5) : toSpot ? (atSpot ? v2.add(me.pos, v2.scale(pa!.run!, 3)) : spot!) : rp.p;
        { const lx = this.pitch.length / 2 - 1, lz = this.pitch.width / 2 - 1; meet = { x: Math.max(-lx, Math.min(lx, meet.x)), z: Math.max(-lz, Math.min(lz, meet.z)) }; } // (never runs off the pitch for it)
        // Shaping to hit it first time: he gets to where he can strike it the way it's to go (behind the ball on that
        // line), not just onto its path - at once, since a pass a yard off him leaves no time to spare.
        let strikeAt: V2 | null = null;
        if (firstTime && !dying && !toSpot && !pa?.lofted && b.speed() > 3) {
          const dir = me.pendingKick?.dir ?? (this.queued?.agent === me ? this.queued.dir : v2.len(move) > 0.2 ? v2.norm(move) : me.heading);
          strikeAt = this.meetPoint(me, dir); if (strikeAt) meet = strikeAt;
        }
        const to = v2.sub(meet, me.pos); const tl = v2.len(to);
        // a ball in the air: timed to get there a beat early and attack it (waiting under a good one, hurrying to a loose one)
        const air = !!pa?.lofted && !toSpot;
        // (a through ball is run onto flat out: it's been played to be ahead of him all the way, so there is nothing to
        // wait for - only if he does get to it early does he ease to let it come)
        const ease = dying ? 1 : toSpot ? (atSpot ? 0.7 : 1) : Math.max(air ? 0.3 : 0.25, Math.min(1, tl / Math.max(0.15, rp.t - (air ? 0.3 : 0.12)) / me.maxSpeed));
        if (strikeAt && tl > 0.12) { me.intent.move = v2.scale(v2.norm(to), Math.min(1, tl / 0.6 + 0.3)); me.intent.sprint = tl > 1; if (tl < 2.5) me.intent.face = me.heading; }
        else if (tl > (air ? (rp.t < 0.45 ? 1.1 : 0.35) : 0.3)) { me.intent.move = v2.scale(v2.norm(to), ease); me.intent.sprint = dying ? tl > 2 : toSpot ? !atSpot : ease > 0.68; if (tl < 2.5) me.intent.face = me.heading; } else { me.intent.move = { x: 0, z: 0 }; me.intent.face = pa?.run ?? null; }
        this.receiveAssisting = true;
      }
    }
    if (!this.receiveAssisting) this.airMagnet(input, me, move, dt); else this.airHold = 0;
    const dBall = v2.dist(me.pos, bp);
    if (me.isGK) {
      // done with it: control goes back to an outfield player
      if (b.owner !== me && this.setPiece?.taker !== me && !(pa?.receiver === me) && !(b.lastTouchTeam === me.team && me.ai.expectBall > this.time) && !me.pendingKick && !(me.action?.type === 'kick' && !me.action.fired)) { this.setControlled(this.closestToBall(me.team)); return; }
      if (b.owner === me && b.held && this.phase === 'play') { this.keeperInput(input, dt, move); return; }
    }
    // On the ball, or close enough to a loose ball to strike it first time.
    const canKick = (b.owner === me && !b.held) || (!b.owner && dBall < 2.6 && b.y < 1.4);
    const aimDir = v2.len(move) > 0.2 ? v2.norm(move) : me.heading;
    // First time (FIFA style): a pass on its way to you can be played on before it arrives - press pass, through ball,
    // cross or shoot early and it's queued, then struck first time the moment the ball gets there (one-twos, one-timers).
    const incoming = !b.owner && b.lastTouchTeam === me.team && b.lastTouch !== me && (pa?.receiver === me || me.ai.expectBall > this.time);
    // Still holding the button as the ball gets to him (winding up a shot, or a press in the last moment before it
    // arrives): it's played first time with what has been wound up so far - no touch to control it first. While the
    // button is down he is shaping to strike it, so he doesn't kill it either.
    const comingToMe = !b.owner && this.phase === 'play' && !(b.lastTouch === me && this.time - b.lastTouchTime < 0.5) && (incoming || dBall < 2.6);
    const heldKind: KickKind | null = this.heldDone ? null : input.shoot.down ? 'shoot' : input.pass.down ? 'pass' : input.through.down ? 'through' : input.lob.down ? 'lob' : null;
    if (heldKind && comingToMe && !me.isGK && !me.pendingKick && !me.busy() && me.action?.type !== 'kick') {
      this.firstHold = { agent: me, until: this.time + 0.15 };
      if (!this.queued) {
        const closing = ((me.pos.x - b.x) * b.vx + (me.pos.z - b.z) * b.vz) / Math.max(0.1, dBall);
        const eta = closing > 0.5 ? dBall / closing : Infinity;
        const high = this.ballAt(Math.max(0, Math.min(eta, 1.5))).y > 1.25; // (a header or a volley: it has to be shaped for sooner)
        if (eta < (high ? 0.45 : heldKind === 'shoot' ? 0.27 : 0.23) || dBall < 1.5) {
          const t = this.charge?.kind === heldKind ? this.charge.t : 0; const loftMod = !!input.loft?.down; const at = this.time;
          this.queued = heldKind === 'shoot' ? { agent: me, kind: 'shoot', power: Math.min(1, Math.max(0.42, t / 0.9)), dir: aimDir, finesse: input.finesse.down && !loftMod, chip: loftMod, at }
            : heldKind === 'pass' ? { agent: me, kind: 'pass', power: Math.min(1, Math.max(0.2, t) / 0.5), dir: aimDir, driven: input.finesse.down, at }
            : heldKind === 'through' ? { agent: me, kind: 'through', power: Math.min(1, Math.max(0.15, t) / 0.6), dir: aimDir, lofted: loftMod, at }
            : { agent: me, kind: 'lob', power: Math.min(1, Math.max(0.15, t) / 0.7), dir: aimDir, at };
          if (this.queued && this.flairHeld && (heldKind === 'shoot' || heldKind === 'pass')) { this.queued.flair = true; this.queued.face0 = { ...me.heading }; }
          this.heldDone = heldKind; this.charge = null; // (the rest of this press is spent: letting go does nothing more)
        }
      }
    }
    const q = this.queued;
    if (q) {
      if (q.agent !== me || this.time - q.at > 3 || (b.owner && b.owner !== me) || b.lastTouchTeam !== me.team || this.phase !== 'play') this.queued = null;
      else if (!me.busy() && !me.pendingKick) {
        const closing = ((me.pos.x - b.x) * b.vx + (me.pos.z - b.z) * b.vz) / Math.max(0.1, dBall);
        const eta = b.owner === me ? 0 : closing > 0.5 ? dBall / closing : Infinity;
        if (b.owner === me || (!q.settle && (dBall < 2.4 || eta < 0.5))) { // (`settle`: it couldn't be met first time, so once he has it)
          this.queued = null;
          // a ball arriving above waist height is headed (or volleyed, a little lower) - the press decides what with it
          const arr = this.ballAt(Math.max(0, Math.min(eta, 1.5)));
          if (b.owner !== me && arr.y > 1.25 && !q.flair) this.headerIntent = { agent: me, q, until: this.time + 1.5 }; // (with flair: an overhead kick, not a header)
          else this.playQueued(me, q);
          return;
        }
      }
    }
    // (a press that has already been played first time: nothing more comes of it, whoever you now control)
    if (this.heldDone) { const bt = input[this.heldDone === 'shoot' ? 'shoot' : this.heldDone === 'pass' ? 'pass' : this.heldDone === 'through' ? 'through' : 'lob']; if (bt.down || bt.justReleased) { this.charge = null; if (!bt.down) this.heldDone = null; return; } this.heldDone = null; }
    // double tap (pass or through ball): the pass just asked for becomes a bounce pass (played with a hop over legs)
    if ((input.pass.justPressed || input.through.justPressed) && this.phase === 'play' && this.makeBounce(me, input.pass.justPressed ? 'pass' : 'through')) {
      if (input.pass.justPressed) this.swallowPass = true; else this.swallowThrough = true; this.charge = null; return;
    }
    if (this.swallowPass) { if (!input.pass.down) this.swallowPass = false; this.charge = null; if (incoming || canKick) return; }
    if (this.swallowThrough) { if (!input.through.down) this.swallowThrough = false; this.charge = null; if (incoming || canKick) return; }
    const lobMod = !!input.loft?.down; // LB / L1 (Q), or the touch Loft toggle
    if (incoming && !canKick && this.phase === 'play') {
      if (input.shoot.down) { if (!this.charge || this.charge.kind !== 'shoot') this.charge = { kind: 'shoot', t: 0 }; else this.charge.t += dt; }
      if (input.pass.down) { if (!this.charge || this.charge.kind !== 'pass') this.charge = { kind: 'pass', t: 0 }; else this.charge.t += dt; }
      if (input.lob.down) { if (!this.charge || this.charge.kind !== 'lob') this.charge = { kind: 'lob', t: 0 }; else this.charge.t += dt; }
      if (input.through.down) { if (!this.charge || this.charge.kind !== 'through') this.charge = { kind: 'through', t: 0 }; else this.charge.t += dt; }
      const c = this.charge; const at = this.time;
      if (input.shoot.justReleased) this.queued = { agent: me, kind: 'shoot', power: Math.min(1, Math.max(0.22, c?.t ?? 0.3) / 0.9), dir: aimDir, finesse: input.finesse.down && !lobMod, chip: lobMod, at };
      else if (input.pass.justReleased) this.queued = { agent: me, kind: 'pass', power: Math.min(1, Math.max(0.2, c?.t ?? 0.2) / 0.5), dir: aimDir, driven: input.finesse.down, at };
      else if (input.through.justReleased) this.queued = { agent: me, kind: 'through', power: Math.min(1, Math.max(0.15, c?.t ?? 0.15) / 0.6), dir: aimDir, lofted: lobMod, at };
      else if (input.lob.justReleased) this.queued = { agent: me, kind: 'lob', power: Math.min(1, Math.max(0.15, c?.t ?? 0.15) / 0.7), dir: aimDir, at };
      if (this.queued && this.flairHeld && (this.queued.kind === 'shoot' || this.queued.kind === 'pass')) { this.queued.flair = true; this.queued.face0 = { ...me.heading }; }
      // a press arriving just as he's already rising to a header still decides it
      const ha = me.action; if (this.queued && ha?.type === 'header' && !ha.data?.done) { ha.data.intent = this.queued; ha.data.control = false; this.queued = null; }
      if (!input.shoot.down && !input.pass.down && !input.lob.down && !input.through.down) this.charge = null;
      return; // (no tackling your own team-mate's pass)
    }
    // the skill stick (right stick / arrow keys / a swipe): read relative to where he's facing
    if (b.owner === me && !b.held && this.phase === 'play') {
      const ra = input.aim ?? { x: 0, y: 0 }; const w = Math.hypot(ra.x, ra.y) > 0.05 ? this.stickToWorld(ra.x, ra.y) : null;
      const rel = w ? { f: w.x * me.heading.x + w.z * me.heading.z, r: w.x * -me.heading.z + w.z * me.heading.x } : null;
      const sk = this.skillStick.update(rel, this.time);
      if (sk) {
        const act = me.action;
        const chain = act?.type === 'skill' && act.data.move === 'roll' && sk.move === 'roll' && act.data.side === sk.side && act.t / act.duration > 0.75;
        if (chain || !me.busy() || (sk.move === 'knock' && me.action?.type === 'touch')) { this.startSkill(me, sk.move, sk.side); this.charge = null; return; }
      }
      if (me.action?.type === 'skill') return; // (mid-move)
    }
    if (canKick && this.phase === 'play') {
      // Shooting (FIFA style): hold and release for a power shot; hold finesse (RB/R1) for a curled finesse shot;
      // tap shoot twice and hold the second press for a low driven shot.
      if (input.shoot.justPressed && this.shotTap && this.time - this.shotTap.at < 0.3) { this.shotTap = null; this.charge = { kind: 'shoot', t: 0, low: true }; }
      else if (input.shoot.down) { if (!this.charge || this.charge.kind !== 'shoot') this.charge = { kind: 'shoot', t: 0 }; else this.charge.t += dt; }
      if (input.pass.down) { if (!this.charge || this.charge.kind !== 'pass') this.charge = { kind: 'pass', t: 0 }; else this.charge.t += dt; }
      if (input.lob.down) { if (!this.charge || this.charge.kind !== 'lob') this.charge = { kind: 'lob', t: 0 }; else this.charge.t += dt; }
      if (input.through.down) { if (!this.charge || this.charge.kind !== 'through') this.charge = { kind: 'through', t: 0 }; else this.charge.t += dt; }
      // winding up a through ball: the man it's for sees it coming and goes (held on the offside line until it's played)
      if (input.through.down && this.charge?.kind === 'through' && this.time >= this.runFor.next) {
        const who = this.pickPassTarget(me, aimDir, true, !!input.loft?.down, Math.min(1, Math.max(0.15, this.charge.t) / 0.6));
        this.runFor = { agent: who && !who.isGK ? who : null, until: this.time + 0.5, next: this.time + 0.12 };
      }
      const throwIn = this.setPiece?.kind === 'throw';
      if (input.shoot.justReleased && !me.busy()) {
        const held = this.charge?.t ?? 0.3; const low = !!this.charge?.low; const p = Math.min(1, Math.max(0.22, held) / 0.9);
        if (me.isGK) { this.startKick(me, 'lob', p, aimDir, { punt: true, targetAgent: this.pickPassTarget(me, aimDir, false, true, p) ?? undefined }); this.shotTap = null; } // the keeper boots it
        else if (lobMod && !throwIn) { this.startKick(me, 'shoot', p, aimDir, { chip: true }); this.shotTap = null; } // LB + shoot: a chip
        else if (!low && !throwIn && held < 0.16) this.shotTap = { at: this.time, power: p, finesse: input.finesse.down }; // maybe the first of a double tap
        else { this.startKick(me, throwIn ? 'pass' : 'shoot', p, aimDir, { finesse: input.finesse.down && !low, low, neutral: v2.len(move) < 0.2 }); this.shotTap = null; }
        this.charge = null;
      }
      else if (this.shotTap && !input.shoot.down && this.time - this.shotTap.at >= 0.3 && !me.busy()) { const t = this.shotTap; this.shotTap = null; this.startKick(me, 'shoot', t.power, aimDir, { finesse: t.finesse || input.finesse.down, neutral: v2.len(move) < 0.2 }); }
      // the receiver is locked in on release: whoever is best placed in the direction of the stick
      // (RB + pass: a driven pass, fizzed along the floor)
      else if (input.pass.justReleased && !me.busy()) { const p = Math.min(1, Math.max(0.2, this.charge?.t ?? 0.2) / 0.5); this.startKick(me, 'pass', p, aimDir, { targetAgent: this.pickPassTarget(me, aimDir, false, false, p) ?? undefined, driven: input.finesse.down }); this.charge = null; }
      // (LB + through ball: lofted over the top into the runner's path)
      else if (input.through.justReleased && !me.busy()) { const p = Math.min(1, Math.max(0.15, this.charge?.t ?? 0.15) / 0.6); this.startKick(me, 'through', p, aimDir, { targetAgent: this.pickPassTarget(me, aimDir, true, lobMod, p) ?? undefined, lofted: lobMod }); this.charge = null; }
      else if (input.lob.justReleased && !me.busy()) { const p = Math.min(1, Math.max(0.15, this.charge?.t ?? 0.15) / 0.7); this.startKick(me, 'lob', p, aimDir, { targetAgent: this.pickPassTarget(me, aimDir, false, true, p) ?? undefined }); this.charge = null; }
      if (input.shield.down && b.owner === me) { me.intent.sprint = false; me.intent.move = v2.scale(move, 0.35); me.intent.jockey = true; }
      if (!input.shoot.down && !input.pass.down && !input.lob.down && !input.through.down) this.charge = null;
      return;
    }
    this.charge = null;
    if (this.phase !== 'play') return;
    const opponentHasIt = b.owner && b.owner.team !== me.team;
    if (input.pass.down && v2.len(move) < 0.2 && opponentHasIt) {
      // Contain: shadow the carrier goal-side, facing the ball.
      const ownGoal = { x: -team.attackDir * this.pitch.length / 2, z: 0 };
      const spot = v2.add(bp, v2.scale(v2.norm(v2.sub(ownGoal, bp)), 1.4));
      const d = v2.sub(spot, me.pos); me.intent.move = v2.len(d) > 0.3 ? v2.scale(v2.norm(d), Math.min(1, v2.len(d))) : { x: 0, z: 0 };
      me.intent.face = v2.sub(bp, me.pos); me.intent.jockey = v2.len(d) < 3;
    }
    if (input.shoot.justPressed) this.tackle(me, 'tackle');
    if (input.lob.justPressed || input.slide.justPressed) this.tackle(me, 'slide'); // cross button slides when defending
    const ourPass = !b.owner && b.lastTouchTeam === team.index && (this.passAssist !== null || this.time - b.lastTouchTime < 1.5); // our own pass on its way
    // switch player: LB on a pad; on a keyboard the pass key does it when defending (held, the new man contains)
    const kbSwitch = !!input.passKey && input.pass.justPressed && (opponentHasIt || (!b.owner && !ourPass));
    if (input.switch.justPressed || kbSwitch) this.setControlled(this.closestToBall(team.index, me));
    // Auto switching: to whoever is clearly closer to the ball (Auto), only for balls in the air (Air balls), or never (Manual).
    const sw = this.controls.switching;
    if (sw !== 'manual' && !ourPass && this.time - this.lastSwitch > 0.7 && (!b.owner || b.owner.team !== team.index) && !me.busy() && (sw === 'auto' || (!b.owner && b.y > 1.5))) {
      const c = this.closestToBall(team.index);
      if (c !== me && v2.dist(c.pos, bp) + 3 < dBall) this.setControlled(c);
    }
  }

  /** The keeper with the ball in his hands: walk with it (inside the box), then roll it out (pass), throw it overarm
   *  (cross), drop-kick it upfield (shoot, held for distance) or drop it at his feet to play it (through ball). */
  private keeperInput(input: InputManager, dt: number, move: V2) {
    const me = this.controlled!; const b = this.ball;
    const aimDir = v2.len(move) > 0.2 ? v2.norm(move) : me.heading;
    const ahead = v2.add(me.pos, v2.scale(move, 1.2));
    me.intent.move = this.inOwnBox(me, ahead.x, ahead.z) ? v2.scale(move, 0.85) : { x: 0, z: 0 }; me.intent.sprint = false;
    if (me.busy() || me.pendingKick) return;
    for (const k of ['pass', 'lob', 'shoot'] as const) if ((input as any)[k].down) { if (!this.charge || this.charge.kind !== k) this.charge = { kind: k, t: 0 }; else this.charge.t += dt; }
    const c = this.charge;
    // In his hands (FIFA style): pass throws it, accurately (rolled out to a man close by, thrown overarm to one further
    // off); cross drop-kicks it to whoever (or wherever) he's aiming; shoot boots it as far as he can, to about halfway;
    // through ball drops it at his feet, to play like an outfield player.
    if (input.pass.justReleased) {
      const p = Math.min(1, Math.max(0.2, c?.t ?? 0.2) / 0.5); const tgt = this.pickPassTarget(me, aimDir, false, false, p);
      const far = !!tgt && v2.dist(tgt.pos, me.pos) > 18;
      this.startKick(me, far ? 'lob' : 'pass', far ? 0.6 : p, aimDir, { targetAgent: tgt ?? undefined, keeperThrow: far ? 'overarm' : 'roll', accurate: true }); this.charge = null;
    }
    else if (input.lob.justReleased) { const p = Math.min(1, Math.max(0.15, c?.t ?? 0.15) / 0.7); this.startKick(me, 'lob', p, aimDir, { targetAgent: this.pickPassTarget(me, aimDir, false, true, 0.3 + p * 0.4) ?? undefined, punt: true, dropKick: true }); this.charge = null; }
    else if (input.shoot.justReleased) { this.startKick(me, 'lob', 1, aimDir, { punt: true, boot: true }); this.charge = null; }
    else if (input.through.justPressed) {
      // drop it at his feet
      b.held = false; b.x = me.pos.x + me.heading.x * 0.45; b.z = me.pos.z + me.heading.z * 0.45; b.y = 0.6; b.vx = me.vel.x; b.vz = me.vel.z; b.vy = 0;
      b.lastTouch = me; b.lastTouchTeam = me.team; b.lastTouchTime = this.time;
    }
    if (!input.pass.down && !input.lob.down && !input.shoot.down) this.charge = null;
  }

  /* ------------------------------ skill moves ------------------------------ */
  private skillStick = new SkillStick();
  /** Start a skill move with the ball at his feet (see skills.ts). */
  startSkill(a: Agent, move: SkillMove, side: number): boolean {
    const b = this.ball;
    if (b.owner !== a || b.held || this.phase !== 'play' || v2.dist(a.pos, { x: b.x, z: b.z }) > 1.4) return false;
    // forward at pace: not a move but a real touch - the sprint knock-on (FIFA style), knocked well ahead into space
    // and chased; only from a standstill or a walk is it the short keyframed knock
    if (move === 'knock' && a.speed() > 2.5 && b.y < 0.45) { a.knockNext = this.time + 0.6; this.emit({ type: 'skill', agent: a, move }); return true; }
    const def = SKILLS[move]; a.pendingKick = null; a.action = null;
    const act = a.startAction('skill', def.dur, side, { move, side, ox: a.pos.x, oz: a.pos.z, hx: a.heading.x, hz: a.heading.z, released: false, vel: { ...a.vel } });
    // where the ball really is vs where the move expects it: eased out over the start, never snapped
    const k0 = skillFrame(act.data, 0).ball; act.data.bdx = b.x - k0.x; act.data.bdz = b.z - k0.z;
    this.emit({ type: 'skill', agent: a, move });
    return true;
  }
  /** Move bodies through their skill moves (with real velocities, so everything else sees them move). */
  private driveSkills(h: number) {
    for (const a of this.agents) {
      const act = a.action; if (act?.type !== 'skill') continue;
      const d = act.data; const u = Math.min(1, (act.t + h) / act.duration);
      const fr = skillFrame(d, u);
      d.vel = { x: (fr.body.x - a.pos.x) / h, z: (fr.body.z - a.pos.z) / h };
      // (knocked off the move's track - two of them at it on the same spot, a body in the way - he isn't snapped back
      // onto it in one step: that was 20 m/s and more, and he came out of the move still carrying it)
      { const sp = Math.hypot(d.vel.x, d.vel.z); if (sp > a.maxSpeed) { d.vel.x *= a.maxSpeed / sp; d.vel.z *= a.maxSpeed / sp; } }
      a.heading = fr.heading; a.intent.steer = null; a.intent.move = { x: 0, z: 0 };
    }
  }
  /** Carry the ball through a skill move, then release it with the move's touch. */
  private skillBall(h: number) {
    const b = this.ball;
    for (const a of this.agents) {
      const act = a.action; if (act?.type !== 'skill') continue;
      const d = act.data; if (d.released) continue;
      if (b.owner !== a || b.held) { d.released = true; continue; } // (lost it: tackled)
      const def = SKILLS[d.move as SkillMove]; const u = Math.min(1, (act.t + h) / act.duration);
      if (u >= def.release) {
        const v = skillExit(d); b.vx = v.x; b.vy = v.y; b.vz = v.z; b.wx = v.z / BALL_R; b.wy = 0; b.wz = -v.x / BALL_R; if (!v.y) b.setRolling();
        b.lastTouch = a; b.lastTouchTeam = a.team; b.lastTouchTime = this.time; a.touchCooldown = 0.2; d.released = true;
        continue;
      }
      const t = skillFrame(d, u).ball; const fade = 1 - Math.min(1, u / 0.22); const e = fade * fade * (3 - 2 * fade);
      t.x += (d.bdx ?? 0) * e; t.z += (d.bdz ?? 0) * e;
      b.vx = (t.x - b.x) / h; b.vz = (t.z - b.z) / h; b.vy = (t.y - b.y) / h + 9.81 * h * 0.5;
      b.wx = b.vz / BALL_R; b.wy = 0; b.wz = -b.vx / BALL_R;
    }
  }

  /** Penalties, FIFA style. Taking one: the stick moves an aim cursor on the goal that springs back to the middle when
   *  let go; hold shoot for power and release to start the run-up; press shoot again just as he's about to strike it -
   *  green timing is accurate, early or late isn't (and no press is worst). Facing one: hold the stick the way you want
   *  the keeper to dive (up for high, down for low), or leave it to stay big in the middle. Returns true if it used the input. */
  private penaltyInput(input: InputManager, dt: number, me: Agent): boolean {
    const pen = this.penalty!; const { goalWidth: gw, goalHeight: gh } = this.pitch;
    const r = this.stickToWorld(1, 0); const sz = Math.abs(r.z) > 0.3 ? Math.sign(r.z) : this.teams[pen.team].attackDir; // screen right, across the goal
    const st = input.move;
    if (pen.team !== this.humanTeam) {
      // defending: the dive (decided by where the stick is held when the ball is struck)
      pen.guess = Math.hypot(st.x, st.y) < 0.3 ? { z: 0, y: 1.0 } : { z: -this.teams[pen.team].attackDir * 0 + st.x * sz * (gw / 2 - 0.3), y: Math.max(0.3, Math.min(2.0, 1.0 + st.y * 0.9)) };
      return false;
    }
    if (pen.taker !== me || pen.stage === 'struck') return false;
    me.intent.move = { x: 0, z: 0 }; me.intent.sprint = false;
    // the cursor: pulled to where the stick points, and back to the middle when it's let go
    const tz = st.x * sz * (gw / 2 + 0.6), ty = 1.0 + st.y * (gh / 2 + 0.3);
    const k = 1 - Math.exp(-dt * 7); pen.aim.z += (tz - pen.aim.z) * k; pen.aim.y += (ty - pen.aim.y) * k;
    if (pen.stage === 'aim') {
      if (this.phase !== 'play' || this.ball.owner !== me) return true;
      if (input.shoot.down) { if (!this.charge || this.charge.kind !== 'pen') this.charge = { kind: 'pen', t: 0 }; else this.charge.t += dt; }
      if (input.shoot.justReleased && this.charge?.kind === 'pen') {
        pen.power = Math.max(0.15, Math.min(1, this.charge.t / 1.0)); pen.stage = 'runup'; pen.releasedAt = this.time; this.charge = null;
        const gx = this.teams[pen.team].attackDir * this.pitch.length / 2;
        this.startKick(me, 'shoot', pen.power, v2.norm({ x: gx - this.ball.x, z: pen.aim.z - this.ball.z }), { pen: true });
      }
      return true;
    }
    // the run-up: the second press, timed to the strike
    if (input.shoot.justPressed && pen.pressAt < 0) pen.pressAt = this.time;
    return true;
  }
  /** For the HUD: how far through the run-up (0..1) and where the green zone is. */
  penaltyTiming(): { progress: number; green: [number, number] } | null {
    const pen = this.penalty; if (!pen || pen.stage !== 'runup') return null;
    return this.strikeTiming(pen.taker, pen.releasedAt);
  }
  private strikeTiming(taker: Agent, releasedAt: number, runup = 0.7): { progress: number; green: [number, number] } {
    const act = taker.action; const strikeAt = act?.type === 'kick' ? this.time - act.t + (act.data.strike ?? 0.2) : releasedAt + runup;
    const total = Math.max(0.2, strikeAt - releasedAt);
    return { progress: Math.min(1, (this.time - releasedAt) / total), green: [Math.max(0, (total - 0.13) / total), Math.min(1, (total - 0.01) / total)] };
  }

  /** A first-time pass or shot queued while the ball was on its way. */
  queued: { agent: Agent; kind: KickKind; power: number; dir: V2; finesse?: boolean; chip?: boolean; driven?: boolean; lofted?: boolean; bounce?: boolean; at: number; settle?: boolean; flair?: boolean; face0?: V2 } | null = null;
  /** The skill modifier (LT / L2, H, or a touch button slid down) is held: a pass or shot is played with flair. */
  flairHeld = false;
  /** The way he was running when pass or shoot was pressed (a skill strike across him or behind is judged against it). */
  private pressRun: { dir: V2; at: number } | null = null;
  /** A queued action for a ball arriving at head height: the header (at goal, or on to a team-mate) it becomes. */
  headerIntent: { agent: Agent; q: NonNullable<Match['queued']>; until: number } | null = null;
  /** The release of a double-tapped pass is swallowed (the first tap's pass has become a bounce pass). */
  private swallowPass = false; private swallowThrough = false;
  /** The player is holding a pass or shoot button as the ball comes to him: he's shaping to hit it first time. */
  private firstHold: { agent: Agent; until: number } | null = null;
  /** A held press that has been played first time: the button it was on, until it's let go. */
  private heldDone: KickKind | null = null;
  /** The air-ball magnet: a loose ball in the air that your man is the one to deal with (a cross, a clearance, a
   *  deflection, a high bounce) draws him smoothly to where he can take it - walking or running so he's there a beat
   *  before it, then facing it. A light touch on the stick shades him a step to that side of where it comes down; the
   *  stick pushed hard and held takes him wherever it says, as without the magnet. */
  private airMagnet(input: InputManager, me: Agent, move: V2, dt: number) {
    this.airMagnetActive = false;
    const ml = v2.len(move);
    this.airHold = ml > 0.85 ? this.airHold + dt : Math.max(0, this.airHold - dt * 3);
    const b = this.ball;
    if (!this.airMagnetOn || this.phase !== 'play' || b.owner || b.held || me.isGK || me.busy() || me.pendingKick || me.action?.type === 'kick') return;
    if (b.inFlightShot || (b.lastTouch === me && this.time - b.lastTouchTime < 0.6)) return;
    const land = predictLanding(b); if (!land || land.t < 0.3 || (b.y < 0.9 && land.apex < 1.3)) return; // (in the air, and properly up)
    const rp = this.airReception(me); if (!rp) return;
    if (Math.abs(rp.p.x) > this.pitch.length / 2 - 0.3 || Math.abs(rp.p.z) > this.pitch.width / 2 - 0.3) return; // (going out: let it)
    const tl0 = v2.dist(me.pos, rp.p); if (rp.t < 0.2 || tl0 > 18) return;
    // his ball to deal with: nobody on his side is clearly better placed for it
    for (const a of this.teams[me.team].agents) if (a !== me && !a.isGK && !a.sentOff && v2.dist(a.pos, rp.p) < tl0 - 3 && tl0 > 4) return;
    // a hard push of the stick, held, takes over (eased out, not snapped)
    const w = 1 - Math.max(0, Math.min(1, (this.airHold - 0.15) / 0.3)); if (w <= 0) return;
    // a lighter touch shades him a step to that side of it
    const meet = ml > 0.2 ? v2.add(rp.p, v2.scale(move, 1.1 * Math.min(1, ml))) : rp.p;
    const to = v2.sub(meet, me.pos); const tl = v2.len(to);
    const cruise = me.maxSpeed * 0.7; const need = tl / Math.max(0.15, rp.t - 0.3); // (there a beat early)
    let want: V2 = { x: 0, z: 0 }; let sprint = input.sprint.down;
    if (tl > 0.3) { want = v2.scale(v2.norm(to), Math.max(0.2, Math.min(1, need / cruise))); sprint ||= need > cruise * 1.02; }
    me.intent.move = w >= 1 ? want : v2.add(v2.scale(want, w), v2.scale(move, 1 - w));
    me.intent.sprint = w > 0.5 ? sprint : input.sprint.down;
    if (tl < 3) { const tb = v2.sub({ x: b.x, z: b.z }, me.pos); if (v2.len(tb) > 0.3) me.intent.face = v2.norm(tb); }
    this.airMagnetActive = true;
  }

  /** Where a man gets under a ball in the air: the first place on its flight, as it comes down (or after it has
   *  bounced), low enough to head, chest or foot (2 m) that he can get to by the time it does. */
  airReception(me: Agent): { p: V2; t: number } | null {
    const sp = me.maxSpeed * 0.92; let prevY = Infinity, down = false;
    for (const q of this.predicted()) {
      if (q.y < prevY - 1e-4) down = true; prevY = q.y;
      if (q.t < 0.1 || !down || q.y > 2.0) continue;
      const p = { x: q.x, z: q.z }; if (v2.dist(me.pos, p) <= sp * q.t + 0.4) return { p, t: q.t };
    }
    return null;
  }

  /** Where he can be standing to strike a ball that's on its way first time, towards `dir`: the first place on its path
   *  he gets to (behind it, the way he'll hit it) by the time it does - or null, when it's going by out of his reach. */
  private meetPoint(a: Agent, dir: V2): V2 | null {
    for (const q of this.predicted()) {
      if (q.t < 0.08 || q.y > 1.2) continue; if (q.t > 1.3) break;
      const p = { x: q.x - dir.x * 0.42, z: q.z - dir.z * 0.42 };
      const from = v2.add(a.pos, v2.scale(a.vel, Math.min(q.t, 0.3) * 0.5));
      if (v2.dist(from, p) <= a.maxSpeed * 0.7 * q.t + 0.3) return p;
    }
    return null;
  }
  private playQueued(me: Agent, q: NonNullable<Match['queued']>) {
    // A ball going by out of his reach (played behind him, asked for too late) isn't swung at: he takes it down like
    // any other pass, and what was asked for is played with his next touch instead.
    const b = this.ball;
    if (!q.flair && b.owner !== me && b.speed() > 3 && v2.dist(me.pos, { x: b.x, z: b.z }) > 1.0 && !this.meetPoint(me, q.dir)) {
      this.queued = { ...q, at: this.time, settle: true }; this.firstHold = null; return;
    }
    // (if he had already shaped to control it, he hits it instead)
    if (me.action && (me.action.type === 'trap' || me.action.type === 'touch') && !me.action.data?.done) me.action = null;
    // the receiver is picked now, from where everyone is at the moment of the strike
    const opts = q.kind === 'shoot' ? { finesse: q.finesse, chip: q.chip, flair: q.flair, face0: q.face0 }
      : { targetAgent: this.pickPassTarget(me, q.dir, q.kind === 'through', q.kind === 'lob' || !!q.lofted, q.power) ?? undefined, driven: q.driven, lofted: q.lofted, bounce: q.bounce, flair: q.flair, face0: q.face0 };
    this.startKick(me, q.kind, q.power, q.dir, opts);
  }
  /** Double tap: turn the pass (or through ball) just asked for - not yet struck - into a bounce pass. */
  private makeBounce(me: Agent, kind: 'pass' | 'through'): boolean {
    const act = me.action;
    if (act?.type === 'kick' && !act.fired && act.data?.kind === kind && act.t < (act.data.strike ?? 0)) { act.data.bounce = true; return true; }
    const pk = me.pendingKick;
    if (pk && pk.kind === kind && this.time - pk.t0 < 0.35) { pk.opts.bounce = true; return true; }
    const q = this.queued;
    if (q && q.agent === me && q.kind === kind && this.time - q.at < 0.35) { q.bounce = true; return true; }
    return false;
  }

  /* ------------------------------ kicking ------------------------------ */
  /** Request a kick. The player takes it as soon as the ball is in reach (approaching it if needed). */
  startKick(a: Agent, kind: KickKind, power: number, dir: V2, opts: { targetAgent?: Agent; finesse?: boolean; low?: boolean; botSkill?: number; target?: { x: number; z: number; y?: number }; clear?: boolean; fk?: { z: number; y: number; curl: number; speed: number; top?: number; knuckle?: number }; chip?: boolean; driven?: boolean; lofted?: boolean; bounce?: boolean; keeperThrow?: 'roll' | 'overarm'; punt?: boolean; neutral?: boolean; pen?: boolean; deliver?: V2; kickoff?: boolean; flair?: boolean; face0?: V2; run0?: V2; accurate?: boolean; dropKick?: boolean; boot?: boolean }) {
    if (a.busy()) return;
    // (the skill modifier held as you press: a pass or shot with flair - not at a set piece, not from the hands)
    if ((kind === 'shoot' || kind === 'pass') && a === this.controlled && !this.autopilot && this.flairHeld && !opts.pen && !opts.fk && !opts.kickoff && !this.setPiece && !this.ball.held) opts = { face0: { ...a.heading }, run0: this.pressRun && this.time - this.pressRun.at < 0.8 ? this.pressRun.dir : undefined, ...opts, flair: true } as typeof opts;
    if (a === this.controlled) this.shotTap = null;
    a.pendingKick = { kind, power, dir, opts, t0: this.time };
    this.charge = null;
  }

  /** A ball struck to arrive at `to` with a given shape (launch angle `theta`): the pace that gives it, through the air
   *  with drag and spin, is searched for. */
  private shapedKick(from: V3, to: V3, theta: number, spin: number): { v: V3; w: V3; time: number } {
    const yaw = Math.atan2(to.z - from.z, to.x - from.x); const D = Math.max(1, Math.hypot(to.x - from.x, to.z - from.z));
    const w = spinVector(yaw, 0, spin); const s = new BallBody(); s.surface = this.surface;
    const fly = (sp: number): { y: number; t: number } => {
      s.x = from.x; s.y = Math.max(BALL_R, from.y); s.z = from.z; s.wx = w.x; s.wy = w.y; s.wz = w.z;
      s.vx = Math.cos(yaw) * Math.cos(theta) * sp; s.vz = Math.sin(yaw) * Math.cos(theta) * sp; s.vy = Math.sin(theta) * sp;
      let t = 0, pd = 0, py = s.y;
      while (t < 6) {
        const pvy = s.vy; py = s.y; s.integrate(1 / 120); t += 1 / 120;
        const d = Math.hypot(s.x - from.x, s.z - from.z);
        if (d >= D) { const k = (D - pd) / Math.max(1e-6, d - pd); return { y: py + (s.y - py) * k, t }; }
        if (pvy < 0 && s.vy >= 0 && t > 0.05) return { y: -1 - (D - d), t }; // came down short
        pd = d;
      }
      return { y: -99, t };
    };
    let lo = 2, hi = 42; let r = fly(hi);
    for (let it = 0; it < 20; it++) { const mid = (lo + hi) / 2; r = fly(mid); if (r.y < to.y) lo = mid; else hi = mid; }
    const sp = (lo + hi) / 2; r = fly(sp);
    return { v: { x: Math.cos(yaw) * Math.cos(theta) * sp, y: Math.sin(theta) * sp, z: Math.sin(yaw) * Math.cos(theta) * sp }, w, time: r.t };
  }

  /** A bounce pass from `from` to `aim`: struck low (about 10 degrees) with topspin, weighted so that after skipping it
   *  reaches the spot still at foot height and moving. Found by trying launch speeds on a copy of the ball. */
  private bouncePass(from: V3, aim: V2): { v: V3; w: V3 } {
    const s = new BallBody(); s.surface = this.surface; const yaw = Math.atan2(aim.z - from.z, aim.x - from.x); const D = Math.hypot(aim.x - from.x, aim.z - from.z);
    const pitch = 0.22; let best: { v: V3; w: V3; err: number } | null = null;
    for (let sp = 7; sp <= 32; sp += 0.75) {
      const v = { x: Math.cos(yaw) * Math.cos(pitch) * sp, y: Math.sin(pitch) * sp, z: Math.sin(yaw) * Math.cos(pitch) * sp }; const w = spinVector(yaw, 0, 9);
      s.x = from.x; s.y = Math.max(BALL_R, from.y); s.z = from.z; s.vx = v.x; s.vy = v.y; s.vz = v.z; s.wx = w.x; s.wy = w.y; s.wz = w.z;
      const path = predictPath(s, 3, 1 / 60); let reached = false;
      for (const p of path) { if (Math.hypot(p.x - from.x, p.z - from.z) >= D) { reached = true; const hv = Math.hypot(p.vx, p.vz); const err = (p.y > 0.7 ? p.y : 0) + Math.max(0, 5 - hv) * 0.3; if (!best || err < best.err) best = { v, w, err }; break; } }
      if (reached && best && best.err < 0.05) break;
    }
    return best ?? { v: { x: Math.cos(yaw) * 12, y: 2, z: Math.sin(yaw) * 12 }, w: { x: 0, y: 0, z: 0 } };
  }

  private ballLocal(a: Agent) {
    const r = v2.sub({ x: this.ball.x, z: this.ball.z }, a.pos);
    return { f: v2.dot(r, a.heading), lat: r.x * -a.heading.z + r.z * a.heading.x, d: v2.len(r) };
  }

  /** A skill strike asked for on a ball still on its way: he keeps facing the way he was (where the ball is relative to
   *  that decides which strike it is), and once it's nearly on him he holds his ground to meet it. */
  private flairHold() {
    const q = this.queued; const pk = this.controlled?.pendingKick;
    const a = q?.flair ? q.agent : pk?.opts.flair && !this.ball.owner ? this.controlled : null;
    if (!a || a.busy() || this.ball.owner === a) return;
    // (only for a ball coming in the air - which acrobatic strike it is depends on where it drops relative to him; one
    // along the ground he steps in to meet like any other, so the skill version is no slower to get away)
    let near = Infinity, high = false; for (const p of this.predicted()) { if (p.t > 0.7) break; const dd = Math.hypot(p.x - a.pos.x, p.z - a.pos.z); if (dd < near) { near = dd; high = p.y > 0.45; } }
    if (!high) return;
    const face = q?.flair ? q.face0 : pk?.opts.face0; if (face) a.intent.face = face;
    if (near < 1.4) a.intent.steer = { x: 0, z: 0 };
  }

  /** A skill strike: which one fits where the ball will be, relative to him, and when he meets it (`rel`: where the
   *  ball is from his body then, forward and to his right; he keeps it there as he goes up for it). */
  private planSpecial(a: Agent, pk: { kind: KickKind; dir: V2; t0: number; opts?: any }): { special: Special; strike: number; side: Side; contact: V3; face: V2; rel: { f: number; lat: number } } | null {
    const b = this.ball; const mine = b.owner === a; const hd = a.heading;
    // (off his feet, struck in the same time as the ordinary pass or shot would be: a skill strike is no slower to get away)
    const own = pk.kind === 'shoot' ? 0.2 : a === this.controlled && !this.autopilot ? 0.16 : 0.13;
    const sts: number[] = []; if (mine) sts.push(own); else for (let st = 0.09; st <= 0.6; st += 0.03) sts.push(st);
    const toMe = !mine ? ((a.pos.x - b.x) * b.vx + (a.pos.z - b.z) * b.vz) / Math.max(0.1, v2.dist(a.pos, { x: b.x, z: b.z })) : 0;
    for (const st of sts) {
      const c: V3 = mine ? { x: b.x + a.vel.x * st, y: b.y, z: b.z + a.vel.z * st } : this.ballAt(st);
      const ap = v2.add(a.pos, v2.scale(a.vel, st * 0.5)); const r = v2.sub({ x: c.x, z: c.z }, ap);
      const f = v2.dot(r, hd), lat = r.x * -hd.z + r.z * hd.x, d = v2.len(r);
      let special: Special | null = null;
      if (c.y > 0.45) {
        if (mine || d > 1.3) continue;
        if (c.y >= 1.25 && c.y <= 2.35 && f > -0.75 && f < 0.55 && Math.abs(lat) < 0.75) special = 'bicycle';
        else if (c.y <= 1.4 && f <= -0.2 && f > -1.1 && Math.abs(lat) < 0.8) special = 'scorpion';
        else if (c.y <= 1.55 && f > -0.2 && f < 1.1 && Math.abs(lat) < 1.1) special = 'scissor';
      } else {
        if (d > 1.1) continue;
        if (!mine && toMe > 2.5 && d < 1.0) special = 'turn';
        else if (f < -0.1) special = 'rabona';
        // (across him or behind him is judged against the way he's running - his momentum - since he turns to the stick at once)
        else if (mine || b.speed() < 3) { const run = pk.opts?.run0 ?? (a.speed() > 1.5 ? v2.norm(a.vel) : hd); const ang = Math.acos(Math.max(-1, Math.min(1, v2.dot(v2.norm(pk.dir), run)))); special = ang > 1.9 ? 'backheel' : ang > 0.6 ? 'rabona' : 'trivela'; }
      }
      if (!special) continue;
      return { special, strike: st, side: lat >= 0 ? 'R' : 'L', contact: c, face: { ...hd }, rel: { f, lat } };
    }
    return null;
  }

  private updatePendingKicks() {
    const b = this.ball;
    // Into a kick he steps to the ball: his body goes to where the standing foot can be beside it with the hips square
    // to where it's going - a ball that's rolled out to one side of him is met, not reached for.
    for (const a of this.agents) {
      const act = a.action; if (act?.type !== 'kick') continue; const d = act.data;
      if (d?.special) {
        // a skill strike: he keeps the ball where his body has to have it (overhead, behind, beside) until he meets it,
        // then he's on the floor or coming out of it - not running anywhere
        if (act.fired || !d.rel) { a.intent.steer = { x: 0, z: 0 }; a.intent.face = d.special === 'turn' ? d.dir : d.face; continue; }
        const fw = d.face, lf = { x: fw.z, z: -fw.x };
        const stand = { x: d.contact.x - fw.x * d.rel.f + lf.x * d.rel.lat, z: d.contact.z - fw.z * d.rel.f + lf.z * d.rel.lat };
        const to = v2.sub(stand, a.pos); const l = v2.len(to); const rem = Math.max(0.05, d.strike - act.t);
        a.intent.steer = l > 0.04 ? v2.scale(v2.norm(to), Math.min(1, l / rem / 3)) : { x: 0, z: 0 }; a.intent.face = d.special === 'turn' ? d.dir : d.face; // (the turn: swivelling onto it as it comes)
        continue;
      }
      if (act.fired) continue;
      if (!d || d.held || d.throwIn || d.keeperThrow || !d.contact || !d.dir) continue;
      const sg = d.side === 'L' ? 1 : -1; const left = { x: d.dir.z, z: -d.dir.x };
      const stand = { x: d.contact.x - d.dir.x * 0.22 - left.x * sg * 0.12, z: d.contact.z - d.dir.z * 0.22 - left.z * sg * 0.12 };
      const to = v2.sub(stand, a.pos); const l = v2.len(to); const rem = Math.max(0.05, d.strike - act.t);
      a.intent.steer = l > 0.04 ? v2.scale(v2.norm(to), Math.min(1, l / rem / 3)) : { x: 0, z: 0 };
      a.intent.face = d.dir;
    }
    for (const a of this.agents) {
      const pk = a.pendingKick; if (!pk) continue;
      const mine = b.owner === a;
      // (your direct free kick: a measured run-up, struck FK_RUNUP after the power is set)
      const fkr = this.freeKick; const fkAt = fkr?.taker === a && fkr.stage === 'runup' && fkr.releasedAt !== undefined ? fkr.releasedAt + FK_RUNUP : -1;
      if (a.legsBusy() || (b.owner && !mine) || this.time - pk.t0 > (fkAt > 0 ? FK_RUNUP + 1 : 1.4)) { a.pendingKick = null; continue; }
      if (a.action?.type === 'kick') continue;
      if (pk.opts.flair && !b.held) {
        const sp = this.planSpecial(a, pk);
        if (sp) { a.startAction('kick', sp.strike + SPECIAL_AFTER[sp.special], sp.side === 'R' ? 1 : -1, { ...pk.opts, ...pk, ...sp, held: false, dir: pk.dir }); continue; }
      }
      const held = mine && b.held;
      const throwing = a.throwHold; // (a throw-in: the full wind-up and heave)
      const full = throwing ? 0.42 : held ? 0.2 : pk.kind === 'shoot' ? 0.2 : pk.kind === 'lob' ? 0.18 : a === this.controlled && !this.autopilot ? 0.16 : 0.13; // (released off the turn: a quick, short swing)
      // (a taker stepping up to a placed ball strikes it from where he actually is, not where his run-up would carry him)
      const placed = mine && this.setPiece?.taker === a && b.speed() < 0.3;
      // where the ball and the player will be at the moment of the strike. A ball arriving first time that would be
      // past him by the end of a full swing is met with a shorter one (a stab, a flick on) rather than missed.
      let strike = full; let c = this.ballAt(strike); let f = 0, lat = 0, d = 0; let inReach = false;
      for (const st of !mine && !held && !throwing && b.speed() > 3 ? [full, full * 0.7, 0.09] : [full]) {
        strike = st; c = this.ballAt(st);
        const ap = placed ? v2.add(a.pos, v2.scale(a.vel, st * 0.2)) : v2.add(a.pos, v2.scale(a.vel, st * 0.6));
        const r = v2.sub({ x: c.x, z: c.z }, ap);
        f = v2.dot(r, a.heading); lat = r.x * -a.heading.z + r.z * a.heading.x; d = v2.len(r);
        inReach = held || throwing || (f > -0.05 && f < 0.95 && Math.abs(lat) < 0.6 && c.y < (pk.kind === 'shoot' ? 1.25 : 1.0) && d < 1.0);
        if (inReach) break;
      }
      // (a skill strike still to come on a ball not yet on him: he keeps meeting it rather than strike it plainly)
      if (inReach && pk.opts.flair && !mine && !held && this.time - pk.t0 < 0.6 && d > 0.7) inReach = false;
      if (fkAt > 0 && this.time + strike < fkAt - STEP / 2) inReach = false; // (not yet: still running up)
      if (inReach) {
        const side: Side = lat >= 0 ? 'R' : 'L'; // strike with the foot on the ball's side
        const relV = Math.hypot(b.vx - a.vel.x, b.vz - a.vel.z);
        if (mine && !held && relV > 2.5) { b.vx = a.vel.x * 0.9 + (b.vx - a.vel.x) * 0.3; b.vz = a.vel.z * 0.9 + (b.vz - a.vel.z) * 0.3; b.setRolling(); } // set touch
        a.startAction('kick', strike + 0.32, side === 'R' ? 1 : -1, { ...pk.opts, ...pk, strike, held, side, dir: pk.dir, contact: { x: c.x, y: c.y, z: c.z }, throwIn: throwing });
        a.intent.face = pk.dir;
      } else if (d < 4 && (!mine || this.setPiece?.taker === a || d > 1.0)) {
        // step up to the ball (set pieces) or meet it (first-time strikes). A ball travelling across him isn't chased
        // from behind: he gets to the first place on its path he can be standing when it arrives, behind it the way
        // he's going to hit it.
        let meet: V2 = { x: c.x - pk.dir.x * 0.45, z: c.z - pk.dir.z * 0.45 };
        if (!mine && b.speed() > 3) {
          const p = this.meetPoint(a, pk.dir);
          if (p) meet = p;
          else if (a === this.controlled && !this.autopilot && !pk.opts.clear && !this.setPiece) { // (see `playQueued`)
            a.pendingKick = null; this.firstHold = null;
            this.queued = { agent: a, kind: pk.kind, power: pk.power, dir: pk.dir, finesse: pk.opts.finesse, chip: pk.opts.chip, driven: pk.opts.driven, lofted: pk.opts.lofted, bounce: pk.opts.bounce, at: this.time, settle: true, flair: pk.opts.flair };
            continue;
          }
        }
        const to = v2.sub(meet, a.pos);
        // (a timed run-up gets there as it's due to strike it, at the pace that takes)
        const pace = fkAt > 0 ? Math.min(1, v2.len(to) / (Math.max(0.08, fkAt - full - this.time) * a.maxSpeed * 0.7) + 0.08) : Math.min(1, v2.len(to) + 0.3);
        a.intent.steer = v2.len(to) > 0.1 ? v2.scale(v2.norm(to), pace) : { x: 0, z: 0 };
        a.intent.face = pk.dir;
      }
    }
  }

  /** Where the ball will be in `t` seconds: carried at the dribbler's pace, or along its predicted flight. */
  ballAt(t: number): V3 {
    const b = this.ball;
    if (b.held && b.owner) return { x: b.x, y: b.y, z: b.z };
    if (t <= 0) return { x: b.x, y: b.y, z: b.z };
    const path = this.predicted();
    for (let i = 1; i < path.length; i++) if (path[i].t >= t) { const p = path[i - 1], q = path[i]; const k = (t - p.t) / (q.t - p.t || 1); return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k }; }
    const l = path[path.length - 1]; return { x: l.x, y: l.y, z: l.z };
  }

  /** Pass assistance: the team-mate the stick is pointing at. The angle off the aim dominates; among players at
   *  similar angles, nearer, unmarked players with a clear lane win. Through balls judge the angle to the space the
   *  runner is heading for; crosses favour players in the box. Beyond ~55° off (45° for lofted balls) there is no target
   *  and the ball goes into space. */
  /** Who a pass is for. The stick and the power bar decide together. The stick names the line: a team-mate well off
   *  it (more than about 11 degrees further off than the best-aimed man; wider on a keyboard, whose eight directions
   *  are coarse) is never the one. Between the men on that line the power says how far you meant it: a short ball on a
   *  line that also runs on to a man 30 m away is for the near man, a full-power one for the far man - an aim a few
   *  degrees out doesn't send a tap to someone three times as far away. Then how open each man is and the passing lane
   *  (a long ball through traffic is a risk a short one isn't). The cone is wide, so a rough aim still finds someone. */
  pickPassTarget(a: Agent, dir: V2, through: boolean, lofted = false, power?: number): Agent | null {
    const t = this.teams[a.team]; const opp = this.opponentsOf(a.team).agents;
    const L = this.pitch.length; const human = a === this.controlled;
    const semi = this.controls.pass === 'semi' && human; // semi-assisted: much closer to where you aim
    const cands: Array<{ m: Agent; ang: number; s: number }> = [];
    for (const m of t.agents) {
      if (m === a) continue;
      const fut = through ? this.throughPlan(a, m, dir, power, true).spot : v2.add(m.pos, v2.scale(m.vel, 0.4));
      const d = v2.sub(fut, a.pos); const dist = v2.len(d); if (dist < 3) continue;
      if (v2.dist(m.pos, a.pos) > this.passRange(a) + 8) continue; // (out of range: nobody can find him from here)
      // aiming at the player or at where he is going both count
      const angTo = (p: V2) => { const q = v2.sub(p, a.pos); const l = v2.len(q); return l < 0.1 ? Math.PI : Math.acos(Math.max(-1, Math.min(1, v2.dot(v2.scale(q, 1 / l), dir)))); };
      const ang = Math.min(angTo(m.pos), angTo(fut));
      if (ang > (semi ? 0.45 : lofted ? 0.8 : 0.95)) continue;
      if (m.isGK && (lofted || through || ang > 0.35)) continue; // (the keeper: the 12th man, only when you aim at him)
      const fwd = (m.pos.x - a.pos.x) * t.attackDir;
      let marked = 8; for (const o of opp) marked = Math.min(marked, v2.dist(o.pos, fut));
      let lane = 1;
      if (!lofted) for (const o of opp) { const r = v2.sub(o.pos, a.pos); const along = v2.dot(r, d) / dist; if (along < 0.5 || along > dist - 0.5) continue; const perp = Math.abs(r.x * d.z - r.z * d.x) / dist; lane = Math.min(lane, Math.max(0, (perp - 0.6) / 1.6)); }
      const inBox = Math.abs(m.pos.x - t.attackDir * L / 2) < this.pitch.boxDepth && Math.abs(m.pos.z) < this.pitch.boxWidth / 2;
      // how far the power asks for, and how far off this man is from that (as a share of it: 5 m out on a 10 m ball is
      // as wrong as 15 m out on a 40 m one)
      const want = power === undefined ? null : through ? 6 + 30 * power : lofted ? 10 + 45 * power : 4 + 34 * power;
      const reachD = through ? v2.dist(m.pos, a.pos) : dist;
      const depth = want === null ? 0 : Math.min(3, Math.abs(reachD - want) / (5 + 0.35 * want));
      const risk = lofted ? 0 : (1 - lane) * Math.min(1, dist / 30) * 0.5; // (a long ball through traffic)
      const sc = -ang * 7 - depth * 1.3 - (want === null ? dist * (lofted ? 0.002 : through ? 0.006 : 0.012) : 0) - (through ? Math.max(0, dist - 34) * 0.06 : 0) + Math.min(marked, 6) * (lofted ? 0.1 : 0.06) - (lofted && marked < 1.8 && !a.isGK ? 0.35 : 0) + lane * 0.4 - risk
        + (through ? Math.max(0, fwd) * 0.02 : 0) + (lofted && inBox ? 0.5 : 0) - (m.isGK ? 0.4 : 0);
      cands.push({ m, ang, s: sc });
    }
    if (!cands.length) return null;
    const a0 = Math.min(...cands.map((c) => c.ang));
    const win = semi ? 0.08 : this.coarseAim && human ? 0.35 : 0.2; // "the line": about 11 degrees either side on a stick
    let best = cands[0]; for (const c of cands) { if (c.ang > a0 + win) continue; if (best.ang > a0 + win || c.s > best.s) best = c; }
    return best.m;
  }
  /** The team-mate a through ball is being wound up for (he starts his run), refreshed while the button is held. */
  runFor: { agent: Agent | null; until: number; next: number } = { agent: null, until: 0, next: 0 };
  /** The last ball struck: what kind, when, by which side. */
  lastKick: { kind: KickKind; time: number; team: number } | null = null;
  /** How far a player can hit a pass and still put it where he means to: about the halfway line to the goal line for
   *  an average passer, a little more for the best and less for the poorest (futsal: most of the court). */
  passRange(a: Agent): number { return this.pitch.futsal ? this.pitch.length * 0.8 : 34 + 24 * a.skill.pass; }
  /** The aim comes from a keyboard (eight directions), so it's read more loosely than a stick. */
  coarseAim = false;

  /** A through ball: played into the space ahead of a runner so that it is there as he arrives and still running on,
   *  and he sprints onto it in his stride (never a ball he has to wait for, or one that comes up behind him).
   *  Candidate lines (a fan around his line to goal, bent toward the aim, crossing his run at several distances ahead
   *  of him), strikes (rolled, or clipped a foot or two off the turf: quick through the air past the defenders, then
   *  checking as it lands) and strike speeds are each played out against the surface: where the ball is at each moment,
   *  how far he can have run, and so where he takes it. A line counts if the ball is on his run by the time he is,
   *  stays on the pitch, and no defender (or keeper) can get there or cut it out first. Among those, the power says how
   *  far into the space to play it; then how kindly it's running as he reaches it, and the angle of his run, decide.
   *  `spot` is where he takes it; `loft` the launch angle. `quick` is a coarse search (enough to know who it's for). */
  throughPlan(a: Agent, m: Agent, aim: V2, power = 0.5, quick = false): { spot: V2; speed: number; time: number; run: V2; vMax: number; loft: number } {
    const team = this.teams[a.team]; const fwd = { x: team.attackDir, z: 0 }; const futsal = this.pitch.futsal; const k = futsal ? 0.5 : 1;
    let base = v2.norm(v2.add(fwd, v2.scale(aim, 0.5)));
    const ms = m.speed();
    if (ms > 3 && v2.dot(v2.norm(m.vel), fwd) > 0.2) base = v2.norm(v2.add(base, v2.norm(m.vel)));
    if (ms > 5 && v2.dot(v2.norm(m.vel), fwd) > 0.5) base = v2.norm(m.vel); // (at full tilt: straight down the line he's running)
    const from = { x: this.ball.x, z: this.ball.z }; const vs = Math.max(m.maxSpeed * 0.95, ms * 1.02); // a runner chasing a through ball sprints (as fast as he's already going)
    const opp = this.opponentsOf(a.team).agents; const S0 = this.surface;
    const baseAng = Math.atan2(base.z, base.x); const gxOpp = team.attackDir * this.pitch.length / 2;
    const inside = (p: V2) => Math.abs(p.x) < this.pitch.length / 2 - 0.9 && Math.abs(p.z) < this.pitch.width / 2 - 0.9;
    const vTop = (futsal ? 20 : 25) + 6 * a.skill.pass; // (the hardest he can hit it and keep it true)
    const want = (9 + 15 * power) * k; // how far into the space the power asks for
    type Plan = { spot: V2; speed: number; time: number; run: V2; vMax: number; loft: number; score: number };
    let best: Plan | null = null; let fallback: Plan | null = null;
    const lofts = futsal ? [0] : quick ? [0, 1] : [0, 1, 2];
    for (const da of quick ? [0, -0.3, 0.3] : [0, -0.3, 0.3, -0.6, 0.6]) {
      const run = { x: Math.cos(baseAng + da), z: Math.sin(baseAng + da) };
      const al = Math.max(0, v2.dot(m.vel, run)); // already moving that way: no wind-up
      // how far he can have run after t seconds: a moment to react and get up to speed, then flat out
      const lag = (al > 4 ? 0.08 : 0.22) + Math.max(0, vs - al) / m.accel * 0.6;
      const reach = (t: number) => Math.max(al * t * 0.6, vs * (t - lag));
      for (const L0 of quick ? [6, 12, 18] : ms > 5 ? [6, 9, 12, 16, 20, 25] : [5, 8, 11, 14, 18, 22]) {
        const L = L0 * k; const S = v2.add(m.pos, v2.scale(run, L)); if (!inside(S)) continue;
        const D = v2.dist(S, from); if (D < 3) continue; const u = v2.scale(v2.sub(S, from), 1 / D);
        const tR = lag + L / vs; // when he gets to that point of his run
        for (const li of lofts) for (let v0 = futsal ? 10 : 14; v0 <= vTop + 0.01; v0 += quick ? 4 : 1) {
          const tB = rollTime(v0, D, S0, li); if (tB < 0) continue; // when the ball gets there
          const early = tR - tB; // > 0: the ball is on his run before he is
          if (early < -0.6 || early > 1.6) continue;
          // it carries on along its line and he runs onto it: the first moment it's within a stride of him, ahead of him
          let tc = -1; let C = S; let vC = 0; let out = false;
          for (let t = Math.max(0.2, Math.min(tB, tR) - 0.25); t < tB + 3; t += 0.05) {
            const rb = rollAt(v0, t, S0, li); const P = v2.add(from, v2.scale(u, rb.d));
            if (!inside(P)) { out = true; break; }
            const dP = v2.dist(m.pos, P);
            if (dP <= reach(t) + 0.9 && v2.dot(v2.sub(P, m.pos), run) > Math.min(3, L * 0.5)) { tc = t; C = P; vC = rb.v; break; }
            if (rb.v < 0.5) { tc = t + Math.max(0, (dP - reach(t)) / vs); C = P; vC = 0; break; }
          }
          if (tc < 0 || out) continue;
          // the race: at every moment of the ball's journey, could a defender be where it is? (He has to see it, turn
          // and get going - half a second - and then he comes at full tilt; the keeper only comes for a ball in or
          // near his box.) The margin is how much time the nearest of them is short by.
          let margin = 3; const Dc = v2.dist(C, from);
          for (let t = 0.3; t <= tc + 0.001; t += 0.1) {
            const P = v2.add(from, v2.scale(u, Math.min(Dc, rollAt(v0, t, S0, li).d)));
            const nearBox = Math.abs(P.x - gxOpp) < this.pitch.boxDepth + 4 && Math.abs(P.z) < this.pitch.boxWidth / 2 + 3;
            for (const o of opp) {
              if (o.isGK && !nearBox) continue;
              margin = Math.min(margin, (o.isGK ? 0.6 : 0.5) + Math.max(0, v2.dist(o.pos, P) - 1.1) / (o.maxSpeed * 0.9) - t);
            }
          }
          const lead = v2.dist(m.pos, C);
          // (kindest: it's running on at a little under his pace as he gets to it, no more than a stride or two ahead)
          // (a ball a defender gets to is no pass at all: that outweighs how kindly it would have run for him)
          const score = Math.min(margin, 1.0) * 2.6 + Math.min(0, margin - 0.08) * 7 - Math.abs(lead - want) * 0.045 - Math.max(0, vC - (vs + 1)) * 0.08 - Math.max(0, vC - 14) * 0.35 - Math.max(0, 3 - vC) * 0.3
            - Math.max(0, Dc - 44 * k) * 0.08 - Math.abs(da) * (ms > 5 ? 2.6 : 0.8) + v2.dot(v2.sub(C, m.pos), fwd) * 0.03 - Math.max(0, tc - tR - 0.5) * 0.6 - (li ? 0.12 : 0) - Math.max(0, -early) * 1.5;
          const plan: Plan = { spot: C, speed: v0, time: tc, run: v2.norm(v2.sub(C, m.pos)), vMax: Infinity, loft: GROUND_LOFTS[li], score };
          if (early >= -0.2) { if (!best || score > best.score) best = plan; }
          else { const s2 = score + early * 3; if (!fallback || s2 > fallback.score) fallback = { ...plan, score: s2 }; } // (he'd be there before it: only if nothing better)
        }
      }
    }
    if (best) return best;
    if (fallback) return fallback;
    // nothing on at all (hemmed in on the line): a firm ball a few yards ahead of him
    const S = v2.add(m.pos, v2.scale(base, 6 * k)); const lim = { x: this.pitch.length / 2 - 2, z: this.pitch.width / 2 - 2 };
    const spot = { x: Math.max(-lim.x, Math.min(lim.x, S.x)), z: Math.max(-lim.z, Math.min(lim.z, S.z)) }; const D = v2.dist(spot, from);
    return { spot, speed: passSpeedFor(D, this.surface, 6), time: passTimeFor(D, this.surface, 6), run: base, vMax: Infinity, loft: 0 };
  }

  /** Will this pass stop short of where its receiver is heading? (Its predicted roll comes to rest behind him.) */
  passFallsShort(r: Agent): boolean {
    // once he has seen it won't get there, he has seen it (no dithering): latched until the ball is next touched
    const key = this.ball.lastTouchTime;
    if (this.shortLatch.get(r) === key) return true;
    const short = this.passFallsShortNow(r);
    if (short) this.shortLatch.set(r, key);
    return short;
  }
  private shortLatch = new WeakMap<Agent, number>();
  private passFallsShortNow(r: Agent): boolean {
    if (this.restCache?.step !== this.stepCount) this.restCache = { step: this.stepCount, rest: predictRest(this.ball) };
    const end = this.restCache.rest; const pa = this.passAssist;
    // a ball that gets to where he is (or will be on his run), still rolling well, is simply a good pass
    for (const q of this.predicted()) { if (q.t < 0.05 || q.y > 1.4) continue; const tt = Math.min(q.t, 1.5); if (Math.hypot(q.x - r.pos.x - r.vel.x * tt, q.z - r.pos.z - r.vel.z * tt) < (pa?.lofted ? 3 : 1.5) && Math.hypot(q.vx, q.vz) > 3.2) return false; }
    const heading = pa?.receiver === r && pa.run ? pa.run : r.speed() > 2 ? v2.norm(r.vel) : r.heading;
    const rel = v2.sub({ x: end.x, z: end.z }, r.pos);
    // (a man standing waiting for it isn't "going" anywhere: a ball that runs on past him is not one that fell short)
    const running = r.speed() > 2 || (pa?.receiver === r && !!pa.run);
    if (running && v2.len(rel) > 1.5 && v2.dot(rel, heading) < -0.5) return true; // it comes to rest behind where he's going
    // ...or it will have all but stopped by the time it gets to him (a ball still rolling well as it reaches him is a
    // good pass: he lets it come, however far away it was played from)
    const b = this.ball; const sp = Math.hypot(b.vx, b.vz);
    if (sp > 0.2 && b.y < 1.2) {
      let dm = Infinity, vAt = sp, tAt = 0;
      for (const q of this.predicted()) { const dq = Math.hypot(q.x - r.pos.x, q.z - r.pos.z); if (dq < dm) { dm = dq; vAt = Math.hypot(q.vx, q.vz); tAt = q.t; } }
      if (tAt > 0.35 && vAt < 3.2 && dm < 6) return true;
    }
    // ...or he's running on and it will never catch him: at the pace he's going, the ball stays behind him for its
    // whole predicted roll and ends up slower than him (a through ball that's lost its legs). He sees it and checks back.
    const rs = v2.len(r.vel);
    // (a through ball that still reaches the spot it was played to isn't lost: he eases onto it there)
    const reachesSpot = !!pa?.spot && pa.receiver === r && (!pa.run || v2.dot(v2.sub(r.pos, pa.spot), pa.run) < 1.5) // (until he's gone past it)
      && this.predicted().some((q) => q.y < 1.2 && Math.hypot(q.x - pa.spot!.x, q.z - pa.spot!.z) < 2.5 && q.t > 0.05 && (q.t <= 3 || Math.hypot(q.vx, q.vz) > 4)); // (a long one still on its way after three seconds gets there with pace on it; one that only trickles there has died)
    if (rs > 2 && b.y < 1.2 && !reachesSpot) {
      const u = v2.scale(r.vel, 1 / rs); let catches = false;
      for (const q of this.predicted()) { const lead = (q.x - r.pos.x - r.vel.x * q.t) * u.x + (q.z - r.pos.z - r.vel.z * q.t) * u.z; if (lead > -0.8) { catches = true; break; } }
      const last = this.predicted().at(-1);
      if (!catches && last && last.vx * u.x + last.vz * u.z < rs + 0.3) return true;
    }
    // ...or his run is taking him off the pitch before it gets there
    const { length: L, width: W } = this.pitch;
    if (rs > 1.5 && ((Math.abs(r.pos.x) > L / 2 - 2 && r.vel.x * r.pos.x > 0) || (Math.abs(r.pos.z) > W / 2 - 2 && r.vel.z * r.pos.z > 0)) && v2.dist(r.pos, { x: b.x, z: b.z }) > 2.5) return true;
    return false;
  }
  private restCache: { step: number; rest: { x: number; z: number; t: number } } | null = null;

  /** The pass is over once someone has the ball, anyone else touches it, or it has had its time. */
  private expirePassAssist() {
    const pa = this.passAssist; const b = this.ball;
    if (pa && (b.owner || b.lastTouch !== pa.passer || this.time > pa.until || this.phase !== 'play' || (b.speed() < 0.3 && this.time - b.lastTouchTime > 1))) this.passAssist = null;
  }

  private fireKick(a: Agent, d: any) {
    const b = this.ball; const kind: KickKind = d.kind; const team = this.teams[a.team]; const dir0: V2 = d.dir;
    if (d.special === 'turn') a.heading = { ...dir0 }; // (turn and release: one contact - he swivels onto it and plays it on, as quickly as a first-time ball)
    const human = a.isHuman && !this.autopilot; const skill = d.botSkill ?? 0.55;
    const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
    const throwIn = this.setPiece?.kind === 'throw' && this.setPiece.taker === a && !this.pitch.futsal; // futsal restarts with a kick-in
    const from: V3 = throwIn ? { x: b.x, y: Math.max(1.6, b.y), z: b.z } : d.keeperThrow === 'overarm' ? { x: a.pos.x + a.heading.x * 0.3, y: 2.1, z: a.pos.z + a.heading.z * 0.3 }
      : d.keeperThrow === 'roll' ? { x: a.pos.x + a.heading.x * 0.5, y: 0.25, z: a.pos.z + a.heading.z * 0.5 } : d.held ? { x: a.pos.x + a.heading.x * 0.35, y: d.dropKick ? 0.18 : d.punt ? 0.55 : 1.0, z: a.pos.z + a.heading.z * 0.35 } : { x: b.x, y: b.y, z: b.z };
    const sprinting = a.speed() > a.maxSpeed * 0.75;
    let v: V3; let w: V3; let yawErr = 0, pitchErr = 0; let knuckle = 0;
    if (kind === 'shoot' && d.pen && this.penalty) {
      // a penalty: struck at the cursor; the timing of the second press decides how true it goes
      const pen = this.penalty; const gx = team.attackDir * (this.pitch.length / 2 + 0.2); const { goalHeight: gh2 } = this.pitch;
      const diff = pen.pressAt < 0 ? 9 : pen.pressAt - (this.time - 0.06);
      pen.result = Math.abs(diff) < 0.07 ? 'green' : Math.abs(diff) < 0.17 ? 'good' : 'poor';
      const speed = 17 + d.power * 13; const tz = pen.aim.z, ty = Math.max(0.15, Math.min(gh2 + 0.8, pen.aim.y));
      const sol = solveKick(from, { x: gx, y: ty, z: tz }, speed, 0, 4, this.surface); v = sol.v; w = sol.w;
      const sigma = (0.018 + d.power * 0.012) * (1.25 - a.skill.shoot * 0.5) * (pen.result === 'green' ? 0.25 : pen.result === 'good' ? 1 : 2.4);
      yawErr = gauss() * sigma; pitchErr = gauss() * sigma * 0.5 + Math.max(0, d.power - 0.85) * 0.35 + (pen.result === 'poor' ? Math.abs(gauss()) * 0.03 : 0);
      b.inFlightShot = { team: a.team, target: { x: gx, y: ty, z: tz } };
      pen.stage = 'struck'; pen.strikeAt = this.time;
      this.emit({ type: 'penaltyTiming', result: pen.result });
    } else if (kind === 'shoot' && d.fk) {
      // A free kick: struck at the aim point with the chosen pace and curl (the solver finds the launch; the error grows
      // with power and curl, and an overhit one rises over the bar).
      const f = { ...(d.fk as { z: number; y: number; curl: number; speed: number; top?: number; knuckle?: number }) };
      const gx = team.attackDir * (this.pitch.length / 2 + 0.2);
      // yours: struck where the target is as he hits it, with the spin you've drawn, and the second press decides how true it goes
      const live = this.freeKick?.taker === a && this.freeKick.stage === 'runup' ? this.freeKick : null; let tk = 1;
      if (live && human) {
        f.z = live.aim.z; f.y = live.aim.y; const sp = this.freeKickSpin(live); f.curl = sp.curl; f.top = sp.top; f.knuckle = sp.knuckle;
        f.speed = this.freeKickSpeed(d.power, Math.hypot(gx - from.x, f.z - from.z));
        const pa = live.pressAt ?? -1; const diff = pa < 0 ? 9 : pa - (this.time - 0.06);
        const result = Math.abs(diff) < 0.07 ? 'green' : Math.abs(diff) < 0.17 ? 'good' : 'poor';
        tk = result === 'green' ? 0.3 : result === 'good' ? 1 : 2.2;
        this.emit({ type: 'penaltyTiming', result, fk: true });
      }
      const sol = solveKick(from, { x: gx, y: Math.max(0.15, f.y), z: f.z }, f.speed, f.curl * 55, f.top ?? FK_TOP, this.surface);
      v = sol.v; w = sol.w; knuckle = f.knuckle ?? 0;
      const over = Math.max(0, d.power - 0.82) / 0.18;
      const sigma = human ? (0.012 + d.power * 0.02 + Math.abs(f.curl) * 0.01) * (1.3 - a.skill.shoot * 0.6) * tk : 0.045 - skill * 0.03;
      yawErr = gauss() * sigma; pitchErr = gauss() * sigma * 0.6 + (human ? over * 0.03 : 0);
      b.inFlightShot = { team: a.team, target: { x: gx, y: f.y, z: f.z } };
    } else if (kind === 'shoot' && !throwIn) {
      // Three strikes (FIFA style): a clean, driven power shot (default); a curled finesse shot (finesse held), bending
      // in from outside the post; and a low driven shot (double tap) that skims along the turf.
      const { length: L, goalWidth: gw, goalHeight: gh } = this.pitch;
      const gx = team.attackDir * (L / 2 + 0.3);
      const power = d.power as number;
      const style: 'power' | 'finesse' | 'low' | 'chip' = d.chip ? 'chip' : d.finesse ? 'finesse' : d.low ? 'low' : 'power';
      let zHit: number;
      // in front of goal (inside ~20 m) a shot anywhere near the goal is kept on target: a sitter is a sitter
      const toGoalDir = v2.norm({ x: gx - a.pos.x, z: -a.pos.z }); const close = Math.hypot(gx - a.pos.x, a.pos.z) < 20;
      const gkA = this.opponentsOf(a.team).agents.find((k) => k.isGK); const kp = gkA ? gkA.pos : { x: gx, z: 0 };
      // the corner on a side of the keeper, and the corner with the widest angle past him from where the shot is struck
      const cornerOn = (sg: number) => sg * (gw / 2 - 0.45);
      const angPast = (tz: number) => { const t = v2.norm({ x: gx - from.x, z: tz - from.z }), k = v2.norm({ x: kp.x - from.x, z: kp.z - from.z }); return Math.acos(Math.max(-1, Math.min(1, v2.dot(t, k)))); };
      const sideOf = (tz: number) => { const t = { x: gx - from.x, z: tz - from.z }, k = { x: kp.x - from.x, z: kp.z - from.z }; return Math.sign(k.x * t.z - k.z * t.x) || 1; };
      const bestCorner = angPast(cornerOn(1)) > angPast(cornerOn(-1)) ? cornerOn(1) : cornerOn(-1);
      if (d.target) zHit = d.target.z;
      else if (human && close && d.neutral) zHit = bestCorner; // (no stick: the corner with the most room past the keeper)
      else if (dir0.x * team.attackDir > 0.15 || (human && close && v2.dot(dir0, toGoalDir) > 0.25)) {
        zHit = dir0.x * team.attackDir > 0.05 ? a.pos.z + (dir0.z / dir0.x) * (gx - a.pos.x) : Math.sign(dir0.z || 1) * gw;
        const edge = gw / 2 - (style === 'finesse' ? 0.55 : 0.4);
        if (Math.abs(zHit) > edge) zHit = Math.sign(zHit) * (edge + (Math.abs(zHit) - edge) * (human ? (close ? 0 : this.controls.shot === 'semi' ? 0.7 : 0.25) : 0.1)); // aim assist (less on semi)
        if (style === 'finesse' && human && Math.abs(zHit) < edge) zHit = Math.sign(zHit || 1) * Math.min(edge, Math.abs(zHit) + gw * 0.18); // finesse: toward the corner
        if (human) {
          // assisted placement (FIFA style): the stick says which side of the keeper; the shot is drawn toward that corner
          const sideAim = sideOf(zHit); const corner = [cornerOn(1), cornerOn(-1)].find((c) => sideOf(c) === sideAim) ?? bestCorner;
          const pull = this.controls.shot === 'semi' ? (close ? 0.3 : 0.15) : close ? 0.65 : 0.35;
          zHit += (corner - zHit) * pull;
        }
      } else zHit = a.pos.z + dir0.z * 20;
      const push = this.mods.pushTeam === a.team ? this.mods.pushLevel : 0;
      let yHit = d.target?.y ?? (style === 'low' ? 0.2 + power * 0.25 : style === 'finesse' ? 0.6 + power * 0.8 : 0.35 + power * 1.05);
      if (!human && yHit > gh - 0.3) yHit = gh - 0.3 - Math.random() * 0.8;
      // A side being pushed for a goal picks its spot well: the corner away from the keeper (the side the shot was
      // already going, if that's open), low or just under the bar, and strikes it cleanly. Decided now; the flight is free.
      const assist = this.director?.shotAssist(a.team) ?? 0;
      if (assist > 0 && (dir0.x * team.attackDir > 0.2 || !human)) {
        const keeper = this.opponentsOf(a.team).agents.find((k) => k.isGK);
        const kz = keeper ? keeper.pos.z : 0; const open = Math.sign(zHit - kz) || (kz > 0 ? -1 : 1);
        const side = Math.abs(zHit - kz) > 1.2 && Math.abs(zHit) < gw / 2 ? Math.sign(zHit) || open : open;
        // (the player's shot keeps the side it was going; a bot picks whichever corner leaves the keeper furthest away)
        const pick = this.bestShot(from, a.team, 27, human ? side : 0);
        zHit += (pick.z - zHit) * assist; if (assist > 0.6) yHit = pick.y;
      }
      // (from range it's hit harder: a strike from 28 m and more carries 8% more pace than one from the edge of the box)
      const longK = Math.max(0, Math.min(1, (Math.hypot(gx - from.x, zHit - from.z) - 14) / 14));
      const speed = (style === 'low' ? 19 + power * 11 : style === 'finesse' ? 20 + power * 7 : 21 + power * 12) * (1 + longK * 0.08);
      // curl for the finesse shot: back in toward the goal, against the run if he's cutting across, else from outside the post
      const toGoal = v2.norm({ x: gx - from.x, z: zHit - from.z }); const left = { x: -toGoal.z, z: toGoal.x };
      let side = gauss() * (style === 'power' ? 1.5 : 1);
      if (style === 'finesse') {
        const lat = a.vel.z; const want = Math.abs(lat) > 2 ? -Math.sign(lat) : -Math.sign(zHit || 1); // lateral (z) direction to bend toward
        side = Math.sign(left.z * want || 1) * (22 + power * 12);
      } else if (!human && d.finesse) side = Math.sign(left.z * -Math.sign(zHit || 1) || 1) * 35;
      const top = style === 'low' ? 10 + power * 12 : style === 'finesse' ? 4 : 2 + power * 5;
      if (style === 'chip') {
        // a chip: scooped up over the keeper with backspin, dropping under the bar (more power = further, and too much
        // sails over)
        // (lofted just enough: steep from close in, flatter the further out, so it's over the keeper and coming down
        // before he can get back - not a balloon he can wait under)
        const D = Math.hypot(gx - from.x, zHit - from.z);
        const theta = Math.max(0.42, Math.min(0.78, 0.78 - (D - 6) * 0.02));
        const yT = 1.5;
        const sol = this.shapedKick(from, { x: gx, y: yT, z: zHit }, theta, -14);
        v = sol.v; w = sol.w; if (power > 0.75) { const k = 1 + (power - 0.75) * 0.22; v = { x: v.x * k, y: v.y * k, z: v.z * k }; }
        yHit = yT;
      } else if (style === 'low' && !d.target) {
        // low driven: struck flat with topspin so it skims and skids along the turf rather than arcing to a height
        const yaw = Math.atan2(zHit - from.z, gx - from.x); const pitch = 0.035 + (1 - power) * 0.03 - Math.max(0, from.y - BALL_R) * 0.05;
        v = { x: Math.cos(yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: Math.sin(yaw) * Math.cos(pitch) * speed };
        w = spinVector(yaw, side, top);
      } else {
        const sol = solveKick(from, { x: gx, y: Math.max(0.12, yHit), z: zHit }, speed, side, top, this.surface);
        v = sol.v; w = sol.w;
      }
      let sigma = human ? (0.075 - a.skill.shoot * 0.05) * (0.55 + power * 0.7) * (sprinting ? 1.2 : 1) * (style === 'finesse' ? 0.85 : 1) * (this.controls.shot === 'semi' ? 1.3 : 1) : 0.13 - skill * 0.1;
      if (this.mods.goalAllowed[a.team] && push > 0) sigma *= 1 - push * 0.85;
      if (assist > 0) sigma *= 1 - 0.9 * assist;
      // a clean strike: the error is mostly in direction, very little in height (no skied shots from a good contact)
      yawErr = gauss() * sigma; pitchErr = gauss() * sigma * (human ? (style === 'low' ? 0.15 : style === 'chip' ? 0.2 : 0.3) : 0.6);
      b.inFlightShot = { team: a.team, target: { x: gx, y: yHit, z: zHit } };
    } else {
      const through = kind === 'through';
      const loftThrough = through && !!d.lofted; // LB + through: over the top
      const lofted = kind === 'lob' || throwIn || (d.held && kind !== 'pass') || loftThrough;
      const range = this.passRange(a); const rangeKick = range;
      const longThrow = throwIn && kind === 'lob'; const reach = throwIn ? this.throwRange(a) : 0;
      const target: Agent | null = d.targetAgent ?? (d.clear || d.boot ? null : throwIn ? this.pickThrowTarget(a, dir0, longThrow) : this.pickPassTarget(a, dir0, through, lofted));
      d.inAir = lofted;
      d.passTarget = target;
      let aim: V2; let tFlight = 1;
      // Ground passes to a team-mate: the power bar sets how firmly it arrives (a soft 5 m/s to a zipped 12 m/s);
      // it always reaches him. (Quantised so the pass tables are shared.)
      const semi = human && this.controls.pass === 'semi';
      // (firm by default; a driven pass - RB - fizzes in at 13-18 m/s)
      // Crisp by default: a tap is already a firm pass to feet (about 14 m/s as it gets there), a held one is zipped; a
      // driven pass (RB) fizzes in. Very short ones are taken off a little so they can be controlled.
      const firm = (semi ? 2 + 15 * d.power : d.driven ? 20 + 5 * d.power : 12 + 7 * d.power);
      const near = d.targetAgent ? Math.max(0.78, Math.min(1, 0.7 + v2.dist(d.targetAgent.pos, a.pos) / 28)) : 1;
      const arrive = d.kickoff ? 4 : human && !through && !lofted && (d.targetAgent || !d.clear) ? Math.round(firm * near * 2) / 2 : 10; // (the kick-off pass: rolled softly to him)
      let throughSpeed = 0;
      let throughMax = Infinity; let throughLoft = 0;
      if (target && through) { const tp = this.throughPlan(a, target, dir0, d.power); aim = tp.spot; tFlight = tp.time; throughSpeed = loftThrough ? 0 : tp.speed; throughMax = tp.vMax; throughLoft = tp.loft; d.spot = tp.spot; d.run = tp.run; target.ai.expectBall = this.time + Math.min(4, tFlight + 1.4); }
      else if (target) {
        // lead the receiver: iterate the meeting point against the ball's travel time
        aim = target.pos;
        for (let k = 0; k < 5; k++) {
          const dd = v2.dist(aim, { x: from.x, z: from.z });
          tFlight = lofted ? Math.sqrt((2 * Math.max(4, dd)) / G) * 1.15 : passTimeFor(dd * (through ? 1.1 : 1), this.surface, arrive);
          aim = v2.add(target.pos, v2.scale(target.vel, Math.min(tFlight, 2.2) * (through || target.speed() > 2.5 ? 1 : 0.75)));
          if (through) aim = v2.add(aim, { x: team.attackDir * Math.min(8, 3 + dd * 0.15), z: 0 });
        }
        if (!lofted && !through && target.speed() > 1.5) {
          // ...but never into a marker: if an opponent is nearer the spot he's led to than he is, it's played shorter
          // (to his feet, on the side away from the man) so it's his ball
          const opps = this.opponentsOf(a.team).agents; const full = aim;
          for (const f of [1, 0.6, 0.3, 0]) {
            const q = v2.lerp(target.pos, full, f); let ok = true;
            for (const o of opps) { const od = v2.dist(o.pos, q); if (od < 2.2 && od < v2.dist(target.pos, q) + 0.8) { ok = false; break; } }
            aim = q; if (ok) break;
          }
        }
        if (d.deliver) aim = d.deliver; // (a corner: into the zone he's attacking, not where he is now)
        target.ai.expectBall = this.time + Math.min(3.5, tFlight + 0.9);
      } else aim = v2.add(a.pos, v2.scale(dir0, throwIn ? (longThrow ? reach * (0.75 + 0.25 * d.power) : human ? 6 + 10 * d.power : 8) : d.clear ? 45 : d.boot ? Math.min(62, Math.max(46, Math.abs(a.pos.x) + 4)) : d.punt ? 32 + d.power * 33 : d.keeperThrow === 'overarm' ? 18 + d.power * 16 : human ? (lofted ? 18 + d.power * (range - 18) : d.driven ? 20 + d.power * 30 : 8 + d.power * 40) : 12 + d.power * 16));
      const lim = { x: this.pitch.length / 2 + 2, z: this.pitch.width / 2 + 2 };
      // nobody can hit it further than his range: a ball asked to go beyond it comes down at full stretch, short
      const inRange = (p: V2): V2 => { if (d.clear || d.punt || d.keeperThrow) return p; const range = throwIn ? reach : rangeKick; const dd = v2.dist(p, { x: from.x, z: from.z }); return dd > range ? v2.add({ x: from.x, z: from.z }, v2.scale(v2.sub(p, { x: from.x, z: from.z }), range / dd)) : p; };
      aim = inRange(aim);
      aim = { x: Math.max(-lim.x, Math.min(lim.x, aim.x)), z: Math.max(-lim.z, Math.min(lim.z, aim.z)) };
      const dist = Math.max(2, v2.dist(aim, { x: from.x, z: from.z }));
      if (lofted) {
        const crossIntoBox = target && Math.abs(aim.x - team.attackDir * this.pitch.length / 2) < this.pitch.boxDepth + 2;
        // Crosses and lofted passes are driven: flatter and faster the more power (the longer the button is held).
        // crosses are driven (flatter, harder with power); a lofted pass to feet is floated so it can be brought down
        // the button decides the shape: a tap floats it in high, a long hold drives it in flat and hard
        // (a long ball is hit flatter: a 50 m pass is a raking diagonal that's there in two and a half seconds, not a
        // balloon - the tap/hold shape still shows, within that)
        const longK = Math.max(0, Math.min(1, (dist - 24) / 26));
        let theta = throwIn ? (longThrow ? 0.62 : Math.max(0.3, Math.min(0.55, 0.24 + dist * 0.017))) : d.keeperThrow ? 0.22 + 0.12 * (1 - d.power) : d.dropKick ? 0.4 - 0.1 * d.power : d.boot ? 0.66 : d.punt ? 0.62 - 0.12 * d.power : d.clear ? 0.72 : loftThrough ? 0.5 - 0.1 * longK : crossIntoBox ? 0.66 - 0.38 * d.power : (0.78 - 0.42 * d.power) * (1 - longK) + (0.5 - 0.14 * d.power) * longK;
        const yT = crossIntoBox ? 1.3 : throwIn ? 0.3 : d.clear ? BALL_R : 0.35; d.cross = !!crossIntoBox; // (to feet: it lands there, not bounces there)
        // the landing spot follows the stick a little (within a couple of metres of the team-mate)
        const nudge = (p: V2) => { if (!human || !target || loftThrough) return p; const dd = v2.dist(p, { x: from.x, z: from.z }); const sp = v2.add({ x: from.x, z: from.z }, v2.scale(dir0, dd)); const off = v2.scale(v2.sub(sp, p), 0.2); const l = v2.len(off); return l > 2.2 ? v2.add(p, v2.scale(off, 2.2 / l)) : v2.add(p, off); };
        const solve = (p: V2) => {
          const dd = Math.max(2, v2.dist(p, { x: from.x, z: from.z })); const spin = throwIn ? 0 : -18 + 12 * d.power;
          const vac = Math.sqrt((G * dd) / Math.sin(2 * theta));
          if (throwIn) {
            // a throw: lobbed up and out of the hands on an arc that drops it at him (a short one tossed, a long one
            // hurled high) - never harder than he can throw, so one asked to go too far comes down short
            const s = this.shapedKick(from, { x: p.x, y: yT, z: p.z }, theta, -3); const sp = Math.hypot(s.v.x, s.v.y, s.v.z);
            const vmax = this.pitch.futsal ? 12 : 13.5 + 3.5 * (a.card.attrs.physical / 99);
            return sp > vmax ? { ...s, v: { x: s.v.x * vmax / sp, y: s.v.y * vmax / sp, z: s.v.z * vmax / sp } } : s;
          }
          if (d.clear) return solveKick(from, { x: p.x, y: yT, z: p.z }, Math.min(33, Math.max(9, vac * 1.15)), 0, spin, this.surface, theta);
          return this.shapedKick(from, { x: p.x, y: yT, z: p.z }, theta, spin);
        };
        let sol = solve(aim);
        if (target && throwIn) {
          // a throw to a man on the move: to where he'll be when it gets there (its real time in the air, not a guess)
          for (let it = 0; it < 2; it++) {
            const q = inRange(v2.add(target.pos, v2.scale(target.vel, Math.min(sol.time, 2) * 0.9)));
            aim = { x: Math.max(-lim.x + 3, Math.min(lim.x - 3, q.x)), z: Math.max(-lim.z + 3, Math.min(lim.z - 3, q.z)) }; sol = solve(aim);
          }
          tFlight = sol.time; target.ai.expectBall = this.time + Math.min(3.5, tFlight + 0.9);
        } else if (target && !throwIn && !loftThrough) {
          // re-lead the receiver with the real flight time of this trajectory
          // aimed where he is, with a little allowance for where he's going (his run then adjusts to it: he waits for a
          // good ball and comes to a loose one) - not thrown far ahead of a runner who may check his stride
          // aimed where he'll be when it comes down: a man on the move is led by the ball's real time in the air (he's
          // then steered onto the exact spot), a man waiting gets it to feet. In the box, where runs are checked and
          // changed, the lead is shorter: at him, with an allowance for his momentum.
          const leadAt = (time: number): V2 => { const k = crossIntoBox ? 0.5 : 0.9; let mom = v2.scale(target.vel, Math.min(time, 3.2) * k); const ml = v2.len(mom); const cap = crossIntoBox ? 5 : 24; if (ml > cap) mom = v2.scale(mom, cap / ml); return v2.add(target.pos, mom); };
          for (let it = 0; it < (d.deliver ? 1 : 3); it++) {
            const lead = d.deliver ?? leadAt(sol.time); const q = inRange(lead);
            aim = nudge({ x: Math.max(-lim.x + 3, Math.min(lim.x - 3, q.x)), z: Math.max(-lim.z + 3, Math.min(lim.z - 3, q.z)) });
            sol = solve(aim);
          }
          tFlight = sol.time; target.ai.expectBall = this.time + Math.min(4.5, tFlight + 0.9);
        } else if (loftThrough && target) {
          // over the top: dropped into his path where he'll be when it comes down (led by the ball's real hang time)
          const run = (d.run as V2 | undefined) ?? (target.speed() > 2 ? v2.norm(target.vel) : { x: team.attackDir, z: 0 });
          const vs = Math.max(target.maxSpeed * 0.92, target.speed());
          sol = solve(inRange(v2.add(target.pos, v2.scale(run, 6))));
          for (let k = 0; k < 4; k++) {
            // (led by its time in the air, but no further than he could sensibly be asked to chase, or than it can be hit)
            const lead = inRange(v2.add(target.pos, v2.scale(run, Math.min(26, vs * (sol.time + 0.1)))));
            aim = { x: Math.max(-lim.x + 4, Math.min(lim.x - 4, lead.x)), z: Math.max(-lim.z + 3, Math.min(lim.z - 3, lead.z)) }; sol = solve(aim);
          }
          d.spot = aim; tFlight = sol.time; target.ai.expectBall = this.time + Math.min(4, tFlight + 1.4);
        }
        v = sol.v; w = sol.w;
      } else {
        // Human passes: the power bar sets the pace (a soft pass still reaches its man, a full one fizzes across the pitch).
        const needed = passSpeedFor(dist * (through ? 1.1 : 1), this.surface, arrive);
        // Passes to a team-mate are weighted for him (the bar sets the arrival pace, above). Into space the pace is the
        // power bar alone.
        const speed = throughSpeed > 0 ? Math.min(throughMax, throughSpeed) : human // (a through ball's pace is worked out for the run; the power chose how far into the space)
          ? (target ? Math.max(6, Math.min(31, needed)) : 6 + d.power * 25)
          : Math.max(6, Math.min(30, needed * (0.92 + d.power * 0.16)));
        const yaw = Math.atan2(aim.z - from.z, aim.x - from.x);
        if (d.bounce) {
          // the bounce pass (double tap): clipped low so it hops over legs and skips on to its man
          const bs = this.bouncePass(from, aim); v = bs.v; w = bs.w;
        } else if (!d.driven && !through && target && dist > 29 && !this.pitch.futsal) {
          // a long pass along the ground would die before it got there: beyond about 30 m it's clipped low instead, a
          // few feet off the turf for most of the way, landing short of him and running on to his feet - firm, and there
          // in about two seconds even at full range
          const clip = (p: V2) => { const q = { x: from.x + (p.x - from.x) * 0.72, y: 0.14, z: from.z + (p.z - from.z) * 0.72 }; const cap = 24 + 5 * d.power; for (let th = 0.08; th <= 0.4; th += 0.03) { const s2 = this.shapedKick(from, q, th, 6); if (Math.hypot(s2.v.x, s2.v.y, s2.v.z) <= cap || th > 0.37) return { ...s2, time: s2.time * 1.32 }; } return this.shapedKick(from, q, 0.4, 6); };
          let sol = clip(aim);
          for (let it = 0; it < 2; it++) { const lead = inRange(v2.add(target.pos, v2.scale(target.vel, Math.min(sol.time, 3) * (target.speed() > 2.5 ? 0.95 : 0.75)))); aim = { x: Math.max(-lim.x + 2, Math.min(lim.x - 2, lead.x)), z: Math.max(-lim.z + 2, Math.min(lim.z - 2, lead.z)) }; sol = clip(aim); }
          target.ai.expectBall = this.time + Math.min(4.5, sol.time + 0.9);
          v = sol.v; w = sol.w; tFlight = sol.time; d.inAir = false;
        } else if (d.driven && (dist > 26 || needed > 27)) {
          // a long driven pass: struck low and hard so it skims through the air (never above about a metre) and gets
          // there quickly at knee height - a rolling ball would die long before. The flattest launch whose pace stays
          // realistic, then the receiver led with its real flight time.
          let sol = null as null | { v: V3; w: V3; time: number };
          // (it lands about 60% of the way and skids on with its topspin, like a real driven ball off the turf)
          const skim = (p: V2) => { const q = { x: from.x + (p.x - from.x) * 0.6, y: 0.14, z: from.z + (p.z - from.z) * 0.6 }; for (let th = 0.04; th <= 0.24; th += 0.02) { const s2 = this.shapedKick(from, q, th, 12); if (Math.hypot(s2.v.x, s2.v.y, s2.v.z) <= 33 || th > 0.23) return { ...s2, time: s2.time * 1.5 }; } return this.shapedKick(from, q, 0.24, 12); };
          sol = skim(aim);
          if (target) { const lead = v2.add(target.pos, v2.scale(target.vel, Math.min(sol.time, 2) * (target.speed() > 2.5 ? 1 : 0.75))); aim = { x: Math.max(-lim.x, Math.min(lim.x, lead.x)), z: Math.max(-lim.z, Math.min(lim.z, lead.z)) }; sol = skim(aim); target.ai.expectBall = this.time + Math.min(3, sol.time + 0.8); }
          v = sol.v; w = sol.w; tFlight = sol.time;
        } else if (throughSpeed > 0 && throughLoft > 0) {
          // a clipped through ball: a foot or two off the turf (exactly as it was planned)
          v = { x: Math.cos(yaw) * Math.cos(throughLoft) * speed, y: Math.sin(throughLoft) * speed, z: Math.sin(yaw) * Math.cos(throughLoft) * speed };
          w = { x: 0, y: 0, z: 0 };
        } else {
          v = { x: Math.cos(yaw) * speed, y: dist > 30 && throughSpeed <= 0 ? 1.2 : 0, z: Math.sin(yaw) * speed };
          w = { x: v.z / BALL_R, y: 0, z: -v.x / BALL_R };
        }
      }
      // a clean strike: assisted passing is a touch more accurate (the trajectory is solved for the receiver's run)
      const sigma = (human ? (semi ? 0.025 + (1 - a.skill.pass) * 0.03 : 0.016 + (1 - a.skill.pass) * 0.022) : 0.11 - skill * 0.09) * (d.driven ? 1.35 : 1) * (d.accurate ? 0.3 : d.boot ? 2 : 1); // (a keeper's throw goes where he means it; a boot upfield is only roughly aimed)
      yawErr = d.kickoff ? 0 : gauss() * sigma * (sprinting ? 1.3 : 1); pitchErr = lofted && !d.kickoff ? gauss() * sigma * 0.5 : 0;
      b.inFlightShot = null; d.flight = tFlight;
    }
    // A skill strike: what it costs in pace and accuracy (the acrobatic ones most), and the outside-of-the-boot curl
    if (d.special && (kind === 'shoot' || kind === 'pass')) {
      const k = SPECIAL_STRIKE[d.special as Special]; const shot = kind === 'shoot';
      const flair = 1.25 - 0.5 * (shot ? a.skill.shoot : a.skill.pass); // (a gifted player pulls it off more cleanly)
      if (shot || !d.passTarget) { v = { x: v.x * k.pace, y: v.y * k.pace + (k.dip && shot ? -0.6 : 0), z: v.z * k.pace }; } // (a pass to a team-mate is still weighted to reach him)
      yawErr = yawErr * k.err * flair + gauss() * k.extra * flair; pitchErr = pitchErr * k.err + gauss() * k.extra * 0.5 * flair;
      if (d.special === 'trivela' || d.special === 'rabona') {
        // outside of the boot (trivela) curls away from the kicking foot; a rabona, struck from behind the standing leg,
        // bends in across him (aimed off a touch the other way, so it comes back)
        const curl = (d.special === 'trivela' ? 1 : -0.6) * (d.side === 'L' ? -1 : 1) * (shot ? 26 : 14);
        w = { x: w.x, y: w.y - curl, z: w.z }; yawErr += -Math.sign(curl) * (shot ? 0.045 : 0.025);
      }
    }
    // Apply strike error by rotating the launch velocity.
    const hs = Math.hypot(v.x, v.z), sp = Math.hypot(hs, v.y);
    const yaw = Math.atan2(v.z, v.x) + yawErr, pitch = Math.atan2(v.y, hs) + pitchErr;
    const nv = { x: Math.cos(yaw) * Math.cos(pitch) * sp, y: Math.sin(pitch) * sp, z: Math.sin(yaw) * Math.cos(pitch) * sp };
    if (d.held || throwIn) { b.x = from.x; b.y = from.y; b.z = from.z; b.held = false; }
    b.strike(nv, w, a, this.time);
    if (knuckle > 0) { b.knuckle = knuckle; b.knuckleSeed = Math.random(); b.knuckleT = 0; } // (a knuckleball: next to no spin, and it wobbles)
    // the human takes over the intended receiver straight away (FIFA-style pass switching)
    if (human && kind !== 'shoot' && d.passTarget && this.humanTeam === a.team) {
      this.setControlled(d.passTarget);
      this.passAssist = { passer: a, receiver: d.passTarget, aim: dir0, until: this.time + 8 /* lives until someone touches it or it stops */, lofted: !!d.inAir && (!throwIn || kind === 'lob'), spot: d.spot ?? null, run: d.run ?? null };
    }
    a.hasBall = false; a.cooldown = 0.3; a.pendingKick = null;
    const fk = this.freeKick;
    if (fk && fk.taker === a) {
      if (kind === 'shoot') for (const p of fk.wall) if (!p.busy()) p.startAction('header', 0.62, 1, { wall: true, done: true }); // the wall jumps
      this.lastFreeKick = { at: this.time, team: fk.team, direct: fk.direct, dir: this.freeKickAimDir(fk), pos: fk.pos };
      this.freeKick = null;
    }
    // (no offside from a throw-in, goal kick or corner)
    this.markOffside(a, kind, throwIn || (this.setPiece?.taker === a && (this.setPiece.kind === 'goalkick' || this.setPiece.kind === 'corner' || this.setPiece.kind === 'throw')));
    if (this.setPiece?.taker === a) { this.setPiece = null; this.throwPlan = null; }
    // a corner delivered: the runs go in now, and the box holds its shape a moment for the knock-down
    if (this.corner && this.corner.taker === a && this.corner.until === Infinity) { this.corner.until = this.time + 2.6; this.corner.runAt = Math.min(this.corner.runAt, this.time); }
    if (this.penalty && this.penalty.taker === a) {
      this.penalty.stage = 'struck'; if (this.penalty.strikeAt < 0) this.penalty.strikeAt = this.time;
      this.lastFreeKick = { at: this.time, team: a.team, direct: true, dir: dir0, pos: { x: from.x, z: from.z } }; // (the camera stays on the kick a moment)
    }
    this.lastKick = { kind, time: this.time, team: a.team };
    this.emit({ type: 'kick', kind, power: d.power, agent: a });
  }

  /* ------------------------------ tackles & fouls ------------------------------ */
  /** Start a tackle aimed at where the ball will be. Returns false if the player is still committed to a previous one. */
  tackle(a: Agent, kind: 'tackle' | 'slide'): boolean {
    if (a.busy() || a.stunned > 0 || a.tackleCooldown > 0 || a.isGK) return false;
    const b = this.ball; const lead = kind === 'slide' ? 0.3 : 0.2;
    const tgt = { x: b.x + b.vx * lead, z: b.z + b.vz * lead };
    let dir = v2.norm(v2.sub(tgt, a.pos)); if (v2.len(dir) < 0.5) dir = a.heading;
    a.heading = dir;
    const lat = (tgt.x - a.pos.x) * -dir.z + (tgt.z - a.pos.z) * dir.x; const side: Side = lat >= 0 ? 'R' : 'L';
    const contact = { x: tgt.x, y: b.y, z: tgt.z };
    if (kind === 'slide') {
      a.startAction('slide', 1.35, 1, { dir, side, contact, speed: Math.max(a.speed(), 5.5) + 2.5, slideFactor: this.surface.slide, ball: false, foul: false });
      a.tackleCooldown = 1.9;
    } else {
      a.startAction('tackle', 0.62, 1, { dir, side, contact, ball: false, foul: false });
      a.tackleCooldown = 1.0;
    }
    a.pendingKick = null;
    return true;
  }

  /** Keep each action's IK target on the ball (where it will be at the planned contact moment). */
  private updateActionTargets() {
    for (const a of this.agents) {
      const act = a.action; if (!act || !act.data) continue; const d = act.data;
      switch (act.type) {
        case 'kick': if (!act.fired) { d.contact = d.held ? { x: this.ball.x, y: this.ball.y, z: this.ball.z } : this.ballAt(Math.max(0, d.strike - act.t)); } break;
        case 'touch': case 'trap': case 'header': if (!d.done && d.contact) d.contact = this.ballAt(Math.max(0, d.tc - act.t)); break;
        case 'tackle': case 'slide': if (!d.ball) { const c = this.ballAt(0.08); if (Math.hypot(c.x - a.pos.x, c.z - a.pos.z) < 2.2) d.contact = c; } break;
      }
    }
  }

  private resolveActions() {
    const b = this.ball;
    for (const a of this.agents) {
      const act = a.action; if (!act) continue; const d = act.data ?? {};
      const m = a.motion!;
      if (act.type === 'kick' && !act.fired && act.t >= d.strike - 0.03) {
        // The kick lands when the boot reaches the ball (a short assist window covers small misses).
        const fp = m.footPoint(d.side);
        const dist = Math.hypot(fp.x - b.x, fp.y - b.y, fp.z - b.z);
        const owns = !b.owner || b.owner === a;
        if (d.special && owns && !b.held && (dist < BALL_R + 0.22 || (act.t >= d.strike && dist < 0.8))) { act.fired = true; this.fireKick(a, d); } // (a skill strike: the boot is where it was planned to be)
        else if (d.special && act.t > d.strike + 0.1) { act.fired = true; a.pendingKick = null; } // (it got away from him: an air shot)
        else if (d.special) { /* waiting for the moment */ }
        else if ((d.held || d.throwIn) && b.owner === a && act.t >= d.strike) { act.fired = true; this.fireKick(a, d); }
        else if (owns && !b.held && dist < BALL_R + 0.12) { act.fired = true; this.fireKick(a, d); }
        else if (act.t > d.strike + 0.06) { act.fired = true; if (owns && !b.held && dist < 0.5) this.fireKick(a, d); else a.pendingKick = null; }
      }
      // (a ball in the keeper's hands is his: a planned touch on it is off)
      if ((act.type === 'touch' || act.type === 'trap' || act.type === 'header') && !d.done && b.held && b.owner !== a) d.done = true;
      // a keeper shaping to take it with his hands: wherever it meets him counts - his hands or arms take it, his
      // body or legs block it (it never passes through him because his hands weren't quite there)
      if (act.type === 'trap' && d.part === 'hands' && !d.done && !b.held && a.isGK) {
        const hit = m.colliders().find((c) => pointSegment(b.x, b.y, b.z, c).d < c.r + BALL_R);
        if (hit) {
          d.done = true;
          if (hit.part === 'hand' || hit.part === 'arm') this.keeperHands(a);
          else if (b.lastTouchTeam !== a.team && b.speed3() > 7) this.keeperContact(a, this.mods.keeper[a.team] === 'wall', true);
        }
      }
      if ((act.type === 'touch' || act.type === 'trap' || act.type === 'header') && !d.done && d.contact && act.t >= d.tc - 0.04) {
        const pt = act.type === 'header' ? m.headPoint() : d.part === 'hands' ? m.handPoint('L').lerp(m.handPoint('R'), 0.5) : d.part === 'thigh' ? m.rig.pos(d.side === 'L' ? 15 : 19) : d.part === 'chest' ? m.rig.point(3, 0, 0.1, 0.12) : m.footPoint(d.side);
        let dist = Math.hypot(pt.x - b.x, pt.y - b.y, pt.z - b.z);
        // (a ball going across him at pace covers a good few inches a frame: the hands meet it anywhere along that)
        if (d.part === 'hands') { const sx = b.x - b.px, sy = b.y - b.py, sz = b.z - b.pz; const L2 = sx * sx + sy * sy + sz * sz; if (L2 > 1e-6) { const u = Math.max(0, Math.min(1, ((pt.x - b.px) * sx + (pt.y - b.py) * sy + (pt.z - b.pz) * sz) / L2)); dist = Math.min(dist, Math.hypot(pt.x - b.px - sx * u, pt.y - b.py - sy * u, pt.z - b.pz - sz * u)); } }
        // (a pass played to him is his to take: his touch has more margin than a ball he's merely near, so a ball
        // dropping in at pace is killed rather than skipping through)
        const reach = act.type === 'header' ? 0.22 : d.part === 'hands' ? 0.2 : d.meant ? 0.3 : 0.13;
        const late = act.t > d.tc + 0.07;
        // (...and if it arrives between the part he shaped to use and the next - too high for the foot, too low for the
        // chest - it still hits him: he gets his body behind a ball that's played to him, it doesn't pass through him)
        const body = !!d.meant && act.type === 'trap' && Math.hypot(a.pos.x - b.x, a.pos.z - b.z) < 0.5 && b.y < 1.55;
        if (dist < BALL_R + reach || body || (late && dist < (d.meant ? 0.8 : 0.45))) {
          d.done = true;
          if (act.type === 'touch') this.applyTouch(a, d.side);
          else if (act.type === 'header') this.doHeader(a);
          else if (d.part === 'hands') this.keeperHands(a);
          else this.firstTouch(a);
        } else if (late) d.done = true; // missed it
      }
      if ((act.type === 'tackle' || act.type === 'slide') && this.phase === 'play') this.resolveTackle(a);
      if (act.type === 'dive') this.resolveDive(a);
    }
  }

  private legCaps(a: Agent, side?: Side): Capsule[] {
    return a.motion!.colliders().filter((c) => (c.part === 'foot' || c.part === 'shin' || c.part === 'thigh') && (!side || c.side === side));
  }

  private resolveTackle(a: Agent) {
    const act = a.action!; const d = act.data; const b = this.ball;
    const slide = act.type === 'slide';
    const [t0, t1] = slide ? [0.06, 0.72] : [0.1, 0.4];
    if (act.t < t0) return;
    if (act.t > t1) { if (!d.ball && !d.foul && !d.missed) { d.missed = true; if (!slide) a.stunned = 0.35; } return; }
    const leading = this.legCaps(a, d.side).filter((c) => c.part !== 'thigh' || slide);
    // The ball first: a clean contact with the boot (or shin) wins it.
    const hitBall = !d.ball && !b.held && leading.some((c) => pointSegment(b.x, b.y, b.z, c).d < c.r + BALL_R + 0.02);
    if (hitBall) {
      d.ball = true;
      const prev = b.owner;
      const side = { x: -d.dir.z, z: d.dir.x }; const s = Math.random() < 0.5 ? -1 : 1;
      if (slide) {
        const speed = Math.max(3, a.speed() * 0.6 + 2.5);
        const kd = v2.norm(v2.add(d.dir, v2.scale(side, s * (0.4 + Math.random() * 0.5))));
        b.strike({ x: kd.x * speed, y: 0.4, z: kd.z * speed }, { x: 0, y: 0, z: 0 }, a, this.time);
        a.cooldown = 0.4;
      } else {
        const kd = v2.norm(v2.add(v2.scale(d.dir, -0.6), v2.scale(side, s * 0.8)));
        b.strike({ x: kd.x * 2.2 + a.vel.x * 0.3, y: 0, z: kd.z * 2.2 + a.vel.z * 0.3 }, { x: 0, y: 0, z: 0 }, a, this.time);
        b.setRolling(); b.owner = a; a.touchCooldown = 0.2; a.cooldown = 0;
      }
      b.inFlightShot = null;
      if (prev && prev !== a) { prev.touchCooldown = 0.5; prev.cooldown = 0.5; prev.pendingKick = null; prev.stunned = 0.3; }
      this.emit({ type: 'tackle', success: true, agent: a });
      return;
    }
    // Legs before ball: the extended tackling boot (and lower shin) genuinely hits an opponent's lower leg.
    // Brushing legs while standing side by side is not a foul. After the ball, a slide can still take the man (no foul).
    if (d.foul || act.t < (slide ? 0.12 : 0.15)) return;
    const strikers = this.legCaps(a, d.side).filter((c) => c.part === 'foot' || c.part === 'shin').map((c) => c.part === 'shin' ? { ...c, ax: (c.ax + c.bx) / 2, ay: (c.ay + c.by) / 2, az: (c.az + c.bz) / 2 } : c);
    for (const o of this.opponentsOf(a.team).agents) {
      if (o.isGK && this.ball.held) continue;
      if (o.action?.type === 'fallen') continue;
      if (v2.dist(o.pos, a.pos) > 2.6) continue;
      const theirs = this.legCaps(o).filter((c) => c.part !== 'thigh');
      const contact = strikers.some((c) => theirs.some((t) => segmentSegment(c, t) < (c.r + t.r) * 0.8));
      if (contact) {
        if (d.ball) { if (slide && Math.random() < 0.5) o.startAction('fallen', 1.1, 1, { dir: v2.norm(o.vel) }); d.foul = true; return; }
        d.foul = true; this.foul(a, o, slide, d.dir);
        return;
      }
    }
  }

  private foul(by: Agent, on: Agent, slide: boolean, dir: V2) {
    on.startAction('fallen', 1.4, 1, { dir: v2.len(on.vel) > 0.5 ? v2.norm(on.vel) : dir });
    on.pendingKick = null;
    const victimTeam = this.teams[on.team]; const spot = { x: on.pos.x, z: on.pos.z };
    const { length: L, boxDepth, boxWidth } = this.pitch;
    const goalX = victimTeam.attackDir * L / 2;
    const penalty = Math.abs(spot.x - goalX) < boxDepth && Math.abs(spot.z) < boxWidth / 2;
    const fromBehind = v2.dot(dir, on.heading) > 0.5;
    // the last man (nobody but the keeper between the attacker and goal) bringing someone down through on goal
    const defenders = this.teams[by.team].agents.filter((a) => !a.isGK && a !== by);
    const lastMan = defenders.every((d) => (d.pos.x - on.pos.x) * victimTeam.attackDir < 0) && Math.abs(on.pos.x - goalX) < L * 0.4;
    let card: 'yellow' | 'red' | null = null; let secondYellow = false;
    if (slide && lastMan && (fromBehind || Math.random() < 0.6)) card = 'red';
    else if (slide && fromBehind && Math.random() < 0.08) card = 'red'; // (reckless)
    else if ((slide && (fromBehind || Math.random() < 0.3)) || (!slide && fromBehind && Math.random() < 0.15)) { card = 'yellow'; by.yellow++; if (by.yellow >= 2) { card = 'red'; secondYellow = true; } }
    if (card === 'red' && by.isGK) { card = 'yellow'; secondYellow = false; } // (keepers aren't sent off here: no spare keeper)
    if (card === 'red' && !defenders.length) { card = 'yellow'; secondYellow = false; } // (nor a side's only outfield player - sudden death at one a side)
    const lim = { x: L / 2 - 1, z: this.pitch.width / 2 - 1 };
    const pos = penalty ? { x: goalX - victimTeam.attackDir * (this.pitch.futsal ? 6 : 11), z: 0 } : { x: Math.max(-lim.x, Math.min(lim.x, spot.x)), z: Math.max(-lim.z, Math.min(lim.z, spot.z)) };
    const f = { by, on, penalty, card, secondYellow, pos };
    // Advantage: if the side fouled is better off playing on (the pass or shot is already away, a team-mate has it, or
    // one is first to the ball he lost), the referee lets it go and waits to see; if nothing comes of it, it's brought
    // back. A red-card foul only waits on a shot that's already on its way; in the box, only on a shot or a team-mate
    // on the ball, and anything but a goal is still a penalty.
    if (!this.shootout && this.phase === 'play' && this.advantageFor(f)) {
      this.advantage = { ...f, team: on.team, at: this.time, until: this.time + (penalty ? 1.4 : Match.ADVANTAGE) };
      this.emit({ type: 'advantage', team: on.team, by, on, penalty });
      return;
    }
    this.callFoul(f);
  }

  /** A foul being waited on (advantage played): it's brought back if nothing comes of it by `until`. */
  advantage: { by: Agent; on: Agent; penalty: boolean; card: 'yellow' | 'red' | null; secondYellow: boolean; pos: V2; team: number; at: number; until: number } | null = null;
  /** How long (s) the referee waits to see whether the advantage comes to anything. */
  static ADVANTAGE = 1.6;

  /** The whistle for a foul: the card, and the free kick or penalty from where it happened. */
  private callFoul(f: { by: Agent; on: Agent; penalty: boolean; card: 'yellow' | 'red' | null; secondYellow: boolean; pos: V2 }) {
    this.advantage = null;
    this.emit({ type: 'foul', by: f.by, on: f.on, penalty: f.penalty, card: f.card, secondYellow: f.secondYellow });
    if (f.card === 'red') this.sendOff(f.by);
    this.deadBall(1.3, () => this.restart(f.penalty ? 'penalty' : 'freekick', f.on.team, f.pos, f.on));
  }

  /** Is the side fouled better off playing on? */
  private advantageFor(f: { by: Agent; on: Agent; penalty: boolean; card: 'yellow' | 'red' | null }): boolean {
    const b = this.ball; const mine = f.on.team;
    const shot = b.inFlightShot?.team === mine;
    // (the pass or shot he - or a team-mate - has just played, on its way)
    const away = shot || (!b.owner && !b.held && b.lastTouchTeam === mine && this.time - b.lastTouchTime < 0.7 && b.speed() > 5);
    const kept = !!b.owner && b.owner.team === mine && b.owner !== f.on && b.owner.action?.type !== 'fallen';
    if (f.card === 'red') return shot;
    if (f.penalty) return shot || kept;
    if (away || kept) return true;
    // the ball he lost as he went down: a team-mate is first to it
    if (b.owner === f.on || (!b.owner && b.lastTouch === f.on)) {
      const bp = { x: b.x, z: b.z };
      const mate = Math.min(...this.teams[mine].agents.filter((a) => a !== f.on && !a.isGK).map((a) => v2.dist(a.pos, bp)));
      const opp = Math.min(...this.opponentsOf(mine).agents.filter((a) => a !== f.by).map((a) => v2.dist(a.pos, bp)));
      return mate < 5 && mate < opp - 1;
    }
    return false;
  }

  /** Advantage being played: confirmed when the side fouled has kept the ball (or got its pass or shot away) when the
   *  referee has seen enough, brought back as soon as the side that fouled touches it (or the ball goes dead). */
  private advantageStep() {
    const a = this.advantage; if (!a) return;
    if (this.phase !== 'play') { if (this.phase !== 'dead') this.advantage = null; return; }
    const b = this.ball;
    // (outside the box a shot is the advantage paid off, whatever becomes of it)
    if (!a.penalty && b.inFlightShot?.team === a.team && b.lastTouchTime >= a.at - 0.7) { this.confirmAdvantage(); return; }
    if (b.lastTouchTeam === a.by.team && b.lastTouchTime > a.at + 1e-6) { this.callFoul(a); return; }
    if (this.time < a.until) return;
    if (a.penalty) {
      // in the box only a goal settles it: a shot still on its way is waited for (it's a penalty otherwise)
      if (b.inFlightShot?.team === a.team && this.time < a.at + 4) return;
      this.callFoul(a); return;
    }
    const kept = (!!b.owner && b.owner.team === a.team && b.owner !== a.on && b.owner.action?.type !== 'fallen')
      || (!b.owner && b.lastTouchTeam === a.team && b.lastTouch !== a.on && b.lastTouchTime > a.at && b.speed() > 4)
      || b.inFlightShot?.team === a.team;
    if (kept) this.confirmAdvantage(); else this.callFoul(a);
  }

  /** The advantage has been played: play goes on, and any card is shown now. */
  private confirmAdvantage() {
    const a = this.advantage; if (!a) return; this.advantage = null;
    if (a.card) this.emit({ type: 'foul', by: a.by, on: a.on, penalty: false, card: a.card, secondYellow: a.secondYellow, advantage: true });
    if (a.card === 'red') this.sendOff(a.by);
  }

  /* ------------------------------ offside ------------------------------ */
  /** Team-mates of a passer who were offside when the ball was played (judged at that moment, as the assistant does). */
  offsideWatch: { passer: Agent; at: number; marks: Set<Agent> } | null = null;
  /** How far up the pitch (along `team`'s attack) the offside line is: the second-last opponent, or the ball if further. */
  offsideLine(teamIdx: number): number {
    const dir = this.teams[teamIdx].attackDir;
    const xs = this.opponentsOf(teamIdx).agents.map((o) => o.pos.x * dir).sort((p, q) => q - p);
    return Math.max(0, xs.length > 1 ? xs[1] : xs[0] ?? 0, this.ball.x * dir);
  }
  inOffsidePosition(a: Agent): boolean {
    if (this.pitch.futsal || a.isGK) return false;
    return a.pos.x * this.teams[a.team].attackDir > this.offsideLine(a.team) + 0.15;
  }
  private markOffside(a: Agent, kind: KickKind, exempt: boolean) {
    this.offsideWatch = null;
    if (this.pitch.futsal || kind === 'shoot' || exempt) return;
    const marks = new Set(this.teams[a.team].agents.filter((t) => t !== a && this.inOffsidePosition(t)));
    if (marks.size) this.offsideWatch = { passer: a, at: this.time, marks };
  }
  /** The flag goes up when a player who was offside when it was played is the next to touch the ball. */
  private checkOffside() {
    const w = this.offsideWatch; if (!w) return;
    const b = this.ball;
    if (this.phase !== 'play' || this.time - w.at > 8) { this.offsideWatch = null; return; }
    if (b.lastTouchTime <= w.at + 1e-6 || b.lastTouch === w.passer) return;
    this.offsideWatch = null;
    const who = b.lastTouch;
    if (!who || !w.marks.has(who)) return;
    this.emit({ type: 'offside', agent: who });
    const lim = { x: this.pitch.length / 2 - 1, z: this.pitch.width / 2 - 1 };
    const pos = { x: Math.max(-lim.x, Math.min(lim.x, who.pos.x)), z: Math.max(-lim.z, Math.min(lim.z, who.pos.z)) };
    b.vx *= 0.3; b.vz *= 0.3;
    this.deadBall(1.2, () => this.restart('freekick', 1 - who.team, pos));
  }

  /* ------------------------------ own goals ------------------------------ */
  /** A defender's touch in his own box that goes toward his own net - only while the director has the other side owed
   *  an overdue goal (`mods.ownGoal`), and never the keeper's. The touch itself is real (it leaves his boot, head or
   *  shin toward the far side of the goal from his keeper); nothing is done in flight, and the keeper plays it like
   *  any other ball coming at him. */
  private ownGoalTouch(a: Agent): boolean {
    const p = this.mods.ownGoal[a.team]; if (!(p > 0) || a.isGK) return false;
    if (a === this.controlled && !this.autopilot) return false; // (the player you control never puts it in his own net for you)
    if (this.phase !== 'play') return false;
    const { length: L, goalWidth, boxDepth, boxWidth } = this.pitch; const b = this.ball;
    const dir = this.teams[a.team].attackDir; const gx = -dir * L / 2;
    if (Math.abs(b.x - gx) > boxDepth + 2 || Math.abs(b.z) > boxWidth / 2 + 2 || Math.abs(b.x - gx) < 0.6) return false;
    if (Math.random() >= p) return false;
    const k = this.teams[a.team].agents.find((x) => x.isGK);
    const kz = k ? k.pos.z : 0; const side = Math.abs(kz) > 0.4 ? -Math.sign(kz) : (Math.random() < 0.5 ? -1 : 1);
    const target = { x: gx - dir * 0.4, y: 0.25 + Math.random() * 0.8, z: side * (goalWidth / 2 - 0.55 - Math.random() * 0.6) };
    const d = Math.hypot(target.x - b.x, target.z - b.z);
    const vin = b.speed3(); // (a deflection keeps the ball's own pace, more or less: it isn't struck)
    const sol = solveKick({ x: b.x, y: b.y, z: b.z }, target, Math.max(7, Math.min(16, vin * 0.55 + 3 + d * 0.3)), 0, 0, this.surface);
    b.strike(sol.v, { x: 0, y: 0, z: 0 }, a, this.time); if (b.y < 0.3 && sol.v.y < 1) b.setRolling();
    b.inFlightShot = { team: 1 - a.team, target: { x: gx, y: target.y, z: target.z } };
    a.cooldown = Math.max(a.cooldown, 0.4); a.stunned = Math.max(a.stunned, 0.4); a.pendingKick = null;
    this.ogAt = this.time; // (his keeper reads it like any other ball coming at him, from where he happens to be)
    this.emit({ type: 'touch', agent: a, heavy: true });
    return true;
  }

  /* ------------------------------ substitutions ------------------------------ */
  /** Ask for a substitution: `card` (from the bench) on for `agent`. In 11-a-side it's made at the next stoppage, as the
   *  laws have it: the ball out of play, a foul or offside given, the kick-off after a goal, half time. Futsal subs fly:
   *  with the ball in play too, as soon as the man going off is out of the play. Returns why not, if it can't be made. */
  requestSub(teamIdx: number, agent: Agent, card: PlayerCard): string | null {
    const t = this.teams[teamIdx];
    if (this.shootout || this.ended) return 'No substitutions now.';
    if (!t.agents.includes(agent)) return 'He is not on the pitch.';
    if (!t.bench.some((c) => c.id === card.id)) return t.off.some((c) => c.id === card.id) ? 'He has already been taken off.' : 'He is not on the bench.';
    if (t.pendingSubs.some((p) => p.card.id === card.id)) return 'He is already coming on.';
    const was = t.pendingSubs.find((p) => p.agent === agent);
    if (was) { was.card = card; return null; } // (a different man for the same place)
    if (t.subsLeft() <= 0) return t.maxSubs === MAX_SUBS ? `All ${MAX_SUBS} substitutions are used.` : 'No substitutions left.';
    t.pendingSubs.push({ agent, card }); return null;
  }
  /** Call off a substitution that hasn't been made yet. */
  cancelSub(teamIdx: number, agent: Agent) { const t = this.teams[teamIdx]; t.pendingSubs = t.pendingSubs.filter((p) => p.agent !== agent); }
  /** Two outfield players change places in the shape (straight away). The keeper changes only by substitution. */
  swapPositions(teamIdx: number, a: Agent, b: Agent): string | null {
    const t = this.teams[teamIdx]; if (!t.agents.includes(a) || !t.agents.includes(b) || a === b) return 'Not on the pitch.';
    if (a.isGK || b.isGK) return 'The keeper changes only by substitution.';
    const h = a.home, r = a.role; a.home = b.home; a.role = b.role; b.home = h; b.role = r; return null;
  }
  /** Whether a waiting substitution can be made this moment. */
  private subNow(a: Agent): boolean {
    if (this.phase === 'dead' || this.phase === 'halftime') return true;
    if (this.phase === 'restart' || this.phase === 'kickoff') return a !== this.setPiece?.taker && a !== this.kickoffPass?.to && a !== this.penalty?.taker && !this.freeKick?.wall.includes(a) && a !== this.corner?.short;
    if (this.phase !== 'play' || !this.pitch.futsal) return false; // (11-a-side, the ball in play: it waits)
    // futsal subs fly, as the laws of futsal have them: on with the ball in play, once the man going off is out of it
    // (not on the ball or near it, not in a tackle or a kick, not about to be passed to)
    const b = this.ball;
    return b.owner !== a && !a.action && !a.pendingKick && Math.hypot(a.pos.x - b.x, a.pos.z - b.z) > 9 && this.passAssist?.receiver !== a && !(b.lastTouch === a && this.time - b.lastTouchTime < 1.5);
  }
  private subTimer = 0;
  private updateSubs(h: number) {
    const futsal = this.pitch.futsal; const sc = 330 / Math.max(60, this.opts.durationSec);
    // (off the court, they get their breath back: whatever's happening on it)
    if (futsal && !this.ended) for (const t of this.teams) for (const [id, e] of t.benchEnergy) if (e < 1) t.benchEnergy.set(id, Math.min(1, e + 0.004 * h * sc));
    if (this.shootout || this.phase === 'goal' || this.phase === 'fulltime') return;
    for (const t of this.teams) for (const p of t.pendingSubs.slice()) if (this.subNow(p.agent)) this.makeSub(t, p);
    // the bots make theirs as their legs go (from early in the second half; futsal: whenever someone's spent)
    if ((this.subTimer -= h) > 0) return; this.subTimer = 1;
    const perMin = 1 / this.opts.clockMinutes;
    for (const t of this.teams) {
      if (t.index === this.humanTeam || t.pendingSubs.length || !t.bench.length) continue;
      if (!futsal && this.frac < 0.55) continue;
      if (t.lastSub >= 0 && this.frac - t.lastSub < (futsal ? 1.5 : 3) * perMin) continue;
      const s = this.suggestSub(t.index); if (s) t.pendingSubs.push(s);
    }
  }
  private makeSub(t: TeamState, p: { agent: Agent; card: PlayerCard }) {
    t.pendingSubs = t.pendingSubs.filter((x) => x !== p);
    const a = p.agent; const off = a.card; const futsal = this.pitch.futsal;
    if (this.controlled === a && this.phase === 'play') { const other = t.agents.filter((x) => x !== a).sort((x, y) => Math.hypot(x.pos.x - this.ball.x, x.pos.z - this.ball.z) - Math.hypot(y.pos.x - this.ball.x, y.pos.z - this.ball.z))[0]; if (other) this.setControlled(other); }
    t.bench = t.bench.filter((c) => c.id !== p.card.id);
    if (futsal) { t.bench.push(off); t.benchEnergy.set(off.id, a.energy); } else t.off.push(off);
    a.substitute(p.card, t.benchEnergy.get(p.card.id) ?? 1); t.benchEnergy.delete(p.card.id);
    a.motion = new Motion(a);
    t.subsMade++; t.lastSub = this.frac;
    this.emit({ type: 'sub', team: t.index, agent: a, off, on: p.card });
  }
  /** The substitution the side most needs: its most tired outfield player (second half: below 56% of his energy; first
   *  half only if he's spent, below 42%; futsal, whose subs roll, below 58% at any time), for the bench player who
   *  suits his position best, if one does and is fresher. `skip`: players not to suggest again just now. */
  suggestSub(teamIdx: number, skip?: Set<Agent>): { agent: Agent; card: PlayerCard } | null {
    const t = this.teams[teamIdx]; if (this.shootout || this.ended || t.subsLeft() <= 0 || !t.bench.length) return null;
    const futsal = this.pitch.futsal; const limit = futsal ? 0.58 : this.frac >= 0.5 ? 0.56 : 0.42;
    const busy = new Set(t.pendingSubs.map((p) => p.agent)); const coming = new Set(t.pendingSubs.map((p) => p.card.id));
    const tired = t.agents.filter((a) => !a.isGK && !busy.has(a) && !skip?.has(a) && a.energy < limit).sort((a, b) => a.energy - b.energy);
    for (const a of tired) {
      const fresh = (c: PlayerCard) => t.benchEnergy.get(c.id) ?? 1;
      const best = t.bench.filter((c) => c.position !== 'GK' && !coming.has(c.id) && positionFits(a.role, c.position) > 0 && fresh(c) > a.energy + 0.25)
        .sort((x, y) => positionFits(a.role, y.position) * 8 + y.rating + fresh(y) * 10 - (positionFits(a.role, x.position) * 8 + x.rating + fresh(x) * 10))[0];
      if (best) return { agent: a, card: best };
    }
    return null;
  }

  /** Sent off: he walks off to the touchline and his side plays on a man down. */
  private sendOff(a: Agent) {
    const t = this.teams[a.team]; t.reds++; t.pendingSubs = t.pendingSubs.filter((p) => p.agent !== a);
    t.agents = t.agents.filter((x) => x !== a); this.agents = this.agents.filter((x) => x !== a);
    a.action = null; a.pendingKick = null; a.hasBall = false; a.isHuman = false; a.sentOff = true;
    if (this.ball.owner === a) { this.ball.owner = null; this.ball.held = false; }
    a.ai.target = { x: Math.max(-this.pitch.length / 2 + 2, Math.min(this.pitch.length / 2 - 2, a.pos.x)), z: Math.sign(a.pos.z || 1) * (this.pitch.width / 2 + 2.5) };
    this.benched.push(a);
    if (this.controlled === a) { this.controlled = null; this.setControlled(this.closestToBall(a.team)); }
  }

  private deadBall(seconds: number, then: () => void) {
    // (the ball going dead while an advantage is being played - out of play, offside - brings the foul back)
    if (this.advantage) { this.callFoul(this.advantage); return; }
    this.phase = 'dead'; this.phaseTimer = seconds; this.pendingRestart = then;
    this.ball.owner = null; this.ball.inFlightShot = null; this.setPiece = null;
    for (const a of this.agents) a.pendingKick = null;
  }

  /* ------------------------------ finishing ------------------------------ */
  /** By how much (metres) a clean strike at a spot in the goal would be beyond the keeper as it passes him, from what
   *  he can do: his reaction, how fast he can launch, his reach, and the time a low one takes to get down to.
   *  Positive: he can't get there. */
  shotMargin(from: V2, teamIdx: number, tz: number, ty: number, speed = 27): number {
    const k = this.opponentsOf(teamIdx).agents.find((a) => a.isGK); if (!k) return 9;
    const gx = this.teams[teamIdx].attackDir * this.pitch.length / 2; const dx = gx - from.x, dz = tz - from.z; const dist = Math.hypot(dx, dz) || 1e-6;
    // where it passes closest to him (not simply his plane: from out wide a ball at the near post comes straight to him)
    const f = Math.max(0.05, Math.min(1, ((k.pos.x - from.x) * dx + (k.pos.z - from.z) * dz) / (dist * dist)));
    const lat = Math.hypot(from.x + dx * f - k.pos.x, from.z + dz * f - k.pos.z);
    const t = dist * f / speed; const yk = BALL_R + (ty - BALL_R) * f;
    const p = keeperSavePlan(this, k, { t, y: yk, z: k.pos.z + lat }); const avail = Math.max(0, t - p.reaction - 0.06);
    const mouth = this.pitch.goalWidth * Math.abs(dx) / dist; // (how much goal there is to see from here)
    return p.travel - p.speed * avail + (yk < 0.5 && avail < 0.3 ? 0.3 : 0) + (yk > 1.9 ? (yk - 1.9) * 0.6 : 0) - Math.max(0, 1.6 - mouth) * 1.5;
  }
  /** The best-placed finish from here: the corner (low or just under the bar) that leaves the keeper furthest from it. */
  bestShot(from: V2, teamIdx: number, speed = 27, side = 0): { z: number; y: number; margin: number } {
    const { goalWidth: gw, goalHeight: gh } = this.pitch; let best = { z: 0, y: 0.35, margin: -Infinity };
    for (const sz of side ? [side] : [1, -1]) for (const y of [0.35, gh - 0.5]) {
      // (shots are aimed 0.3 m behind the line: from an angle it's the spot on the line that has to be inside the post)
      // and from a tight angle the ball needs that room square to its path, so the spot moves in from the post)
      const dx = Math.max(0.5, Math.abs(this.teams[teamIdx].attackDir * this.pitch.length / 2 - from.x));
      const sin = dx / Math.hypot(dx, from.z - sz * gw / 2); const zl = sz * Math.max(0, gw / 2 - Math.max(0.42, 0.3 / Math.max(0.1, sin)));
      const z = from.z + (zl - from.z) * (dx + 0.3) / dx; const margin = this.shotMargin(from, teamIdx, z, y, speed) + (y < 1 ? 0.1 : 0); // (low is the safer strike)
      if (margin > best.margin) best = { z, y, margin };
    }
    return best;
  }

  /* ------------------------------ keeper ------------------------------ */
  inOwnBox(a: Agent, x: number, z: number) {
    const { length: L, boxDepth, boxWidth } = this.pitch;
    const gx = -this.teams[a.team].attackDir * L / 2;
    return Math.abs(x - gx) < boxDepth + 0.5 && Math.abs(z) < boxWidth / 2 + 0.5;
  }

  /** Dives: the keeper's body sweeps from the feet toward outstretched hands; contact with the ball is a save. */
  private resolveDive(k: Agent) {
    const act = k.action!; const d = act.data; const b = this.ball;
    if (d.done || b.held || act.t < 0.04 || b.lastTouch === k && this.time - b.lastTouchTime < 0.3) return;
    // a save is exactly a contact: the ball meets his hands, arms, body, head or a trailing leg (no margin added)
    const hitPart = k.motion!.colliders().find((c) => pointSegment(b.x, b.y, b.z, c).d < c.r + BALL_R);
    if (!hitPart) return;
    d.done = true;
    // At full stretch a hard shot can be too much for his hands: he gets fingers to it and it carries on, a little
    // slower and a little off its line (which may still be enough to turn it onto a post or round it). The harder it's
    // hit and the further he's had to go, the likelier; good hands hold more. Never a shot that mustn't count.
    const sp = b.speed3(); const shooter = b.lastTouchTeam;
    if (hitPart.part === 'hand' && d.mode !== 'wall' && shooter >= 0 && shooter !== k.team && this.mods.goalAllowed[shooter]) {
      const handling = (k.card.attrs.reflexes + k.card.attrs.diving) / 198; const stretch = Math.max(0, Math.min(1, ((d.lat ?? 0) as number) / 1.8));
      const pushed = this.mods.pushTeam === shooter ? (this.mods.forced ? 0.42 : 0.16) : 0;
      const p = Math.max(0, Math.min(0.5, (sp - 15) / 30)) * (0.35 + 0.85 * stretch) * (1.35 - handling) * 1.6 + pushed * (0.4 + 0.6 * stretch);
      if (Math.random() < p) {
        const keep = 0.74 + Math.random() * 0.14; const away = Math.sign(b.z - k.pos.z) || 1;
        b.strike({ x: b.vx * keep, y: b.vy * keep + (Math.random() - 0.35) * 1.6, z: b.vz * keep + away * (0.3 + Math.random() * 1.3) }, { x: b.wx * 0.4, y: b.wy * 0.4, z: b.wz * 0.4 }, k, this.time);
        k.cooldown = Math.max(k.cooldown, 0.5); this.emit({ type: 'touch', agent: k, heavy: true });
        return;
      }
    }
    this.keeperContact(k, d.mode === 'wall', hitPart.part !== 'hand' && hitPart.part !== 'arm');
  }

  /** A keeper's hands meet a ball he went to collect. */
  private keeperHands(k: Agent) {
    const b = this.ball;
    if (b.speed3() > 7 && b.lastTouchTeam !== k.team) { this.keeperContact(k, this.mods.keeper[k.team] === 'wall'); return; }
    b.vx = b.vy = b.vz = 0; b.wx = b.wy = b.wz = 0; b.held = true; b.owner = k; k.keeperHold = 0;
    b.lastTouch = k; b.lastTouchTeam = k.team; b.lastTouchTime = this.time; b.inFlightShot = null;
    this.emit({ type: 'save', keeper: k, caught: true });
  }

  /** Catch or parry depending on pace and handling. */
  keeperContact(k: Agent, wall: boolean, blocked = false) {
    const b = this.ball; const sp = b.speed3();
    const handling = (k.card.attrs.reflexes + k.card.attrs.diving) / 198;
    // body/leg blocks are parried; hands hold what they can: slower shots, and better keepers hold harder ones
    const catchP = blocked ? 0 : sp < 13 ? 0.95 : Math.max(0.05, 0.95 - (sp - 13) / (14 + handling * 10)) + (wall ? 0.25 : 0);
    const caught = Math.random() < catchP;
    if (caught) {
      b.vx = b.vy = b.vz = 0; b.wx = b.wy = b.wz = 0; b.held = true; b.owner = k; k.keeperHold = 0;
      b.lastTouch = k; b.lastTouchTeam = k.team; b.lastTouchTime = this.time;
    } else {
      // Parry away from the goal mouth.
      const out = this.teams[k.team].attackDir;
      const lat = Math.sign(b.z - k.pos.z || (Math.random() - 0.5));
      b.strike({ x: out * (2 + Math.random() * 3), y: 2 + Math.random() * 3, z: lat * (4 + Math.random() * 5) }, { x: 0, y: 0, z: 0 }, k, this.time);
      k.cooldown = 0.5;
    }
    b.inFlightShot = null;
    this.emit({ type: 'save', keeper: k, caught });
  }

  private holdBall() {
    const b = this.ball;
    // a throw-in: the ball is in the thrower's hands, behind his head, until he lets it go
    const sp = this.setPiece; const thrower = sp?.kind === 'throw' && !this.pitch.futsal ? sp.taker : null;
    for (const a of this.agents) a.throwHold = a === thrower && !(a.action?.type === 'kick' && a.action.fired) && (this.phase === 'restart' || b.owner === a);
    if (thrower?.throwHold) {
      const m = thrower.motion!; const l = m.handPoint('L'), r = m.handPoint('R');
      b.x = (l.x + r.x) / 2; b.y = Math.max(BALL_R, (l.y + r.y) / 2 + 0.06); b.z = (l.z + r.z) / 2; b.vx = thrower.vel.x; b.vz = thrower.vel.z; b.vy = 0; b.wx = b.wy = b.wz = 0;
      b.px = b.x; b.py = b.y; b.pz = b.z;
      return;
    }
    const k = b.owner;
    // only a keeper holds the ball in his hands: anyone else who ends up with a 'held' ball has it at his feet
    if (b.held && (!k || !k.isGK)) { b.held = false; if (k) { b.x = k.pos.x + k.heading.x * 0.45; b.z = k.pos.z + k.heading.z * 0.45; b.y = BALL_R; b.vx = k.vel.x; b.vz = k.vel.z; b.vy = 0; b.px = b.x; b.py = b.y; b.pz = b.z; } }
    if (!b.held || !k) return;
    if (k.action?.type === 'kick' && k.action.fired) return;
    // It's in his hands: between them, wherever they are - at full stretch as he takes it in a dive, gathered to his
    // chest as he lands, in front of him as he stands with it. (It goes there at the pace of hands, never in a jump.)
    const mo = k.motion; let tx = k.pos.x + k.heading.x * 0.3, ty = 1.05, tz = k.pos.z + k.heading.z * 0.3;
    if (mo && k.action?.type !== 'kick') { const l = mo.handPoint('L'), r = mo.handPoint('R'); tx = (l.x + r.x) / 2 + k.heading.x * 0.05; ty = Math.max(BALL_R, (l.y + r.y) / 2 - 0.02); tz = (l.z + r.z) / 2 + k.heading.z * 0.05; }
    const dx = tx - (b.x + k.vel.x * STEP), dy = ty - b.y, dz = tz - (b.z + k.vel.z * STEP); const dl = Math.hypot(dx, dy, dz); const f = dl > 1e-6 ? Math.min(1, 7 * STEP / dl) : 1;
    b.x += k.vel.x * STEP + dx * f; b.y += dy * f; b.z += k.vel.z * STEP + dz * f;
    // (he keeps it in play: a ball he's holding doesn't drift over his own line with his hands)
    { const lim = this.pitch.length / 2 - BALL_R - 0.03; if (Math.abs(b.x) > lim && this.inOwnBox(k, Math.sign(b.x) * lim, b.z)) b.x = Math.sign(b.x) * lim; }
    b.vx = k.vel.x; b.vz = k.vel.z; b.vy = 0; b.wx = b.wy = b.wz = 0;
  }

  /* ------------------------------ dribbling & control ------------------------------ */
  /** Who controls the ball: the dribbler keeps it while it is near him and nobody is closer. */
  private updateOwnership() {
    const b = this.ball; const o = b.owner;
    if (!o || b.held || o.throwHold) return; // (a throw-in is held up in the hands)
    const d = v2.dist(o.pos, { x: b.x, z: b.z });
    if (d > (o.burstT > 0 && b.lastTouch === o ? 7 : 3.4) || (b.y > 1.6 && o.action?.type !== 'skill') || (o.legsBusy() && o.action?.type !== 'skill')) b.owner = null;
  }

  /** Running on to his own sprint knock-on: still "his" ball (steered on to it and collected), but not at his feet. */
  private chasingKnock(a: Agent) { return a.burstT > 0 && this.ball.lastTouch === a && v2.dist(a.pos, { x: this.ball.x, z: this.ball.z }) > 1.3; }

  /** The direction a player wants to take the ball. */
  // (where a player is going: his run, or his facing when he's still)
  private dirOf(a: Agent): V2 { return a.speed() > 1 ? v2.norm(a.vel) : a.heading; }
  private dribbleDir(a: Agent): V2 | null {
    if (a.pendingKick) return a.pendingKick.dir;
    const m = a.intent.move; return v2.len(m) > 0.15 ? v2.norm(m) : null;
  }

  /** Steer the dribbler to the ball: run round it to take the next touch in the direction he wants to go. */
  private dribbleAssist() {
    const b = this.ball; const o = b.owner;
    if (!o || b.held || o.legsBusy() || o.action?.type === 'kick') return;
    if (this.setPiece?.taker === o) return;
    const want = this.dribbleDir(o);
    const lead = 0.12;
    const bx = b.x + b.vx * lead, bz = b.z + b.vz * lead;
    const back = want ?? (b.speed() > 0.5 ? v2.norm({ x: b.vx, z: b.vz }) : o.heading);
    const spot = { x: bx - back.x * 0.38, z: bz - back.z * 0.38 };
    const to = v2.sub(spot, o.pos); const dl = v2.len(to);
    // Move WITH the ball: its velocity plus a firm pull onto his spot behind it, so he arrives there in step with it
    // rather than running through it (and stops with it when the stick is let go).
    // (stick let go: he eases up and stops with it)
    let vd = want ? v2.add({ x: b.vx, z: b.vz }, v2.scale(to, 4.5)) : v2.add({ x: b.vx * 0.5, z: b.vz * 0.5 }, v2.scale(to, 3));
    const mul = this.mods.speedMul[o.team] * this.teamSpeedBonus[o.team];
    // (after a knock-on he goes after it flat out, the burst included, and has it back once he's round it)
    const chase = this.chasingKnock(o); if (o.burstT > 0 && !chase && dl < 0.6) o.burstT = 0;
    const cap = chase ? o.maxSpeed * mul * 1.05 : o.maxSpeed * mul * 0.93 * (o.intent.sprint || dl > 0.9 ? 1 : 0.78);
    if (v2.len(vd) > cap) vd = v2.scale(v2.norm(vd), cap);
    const boost = v2.len(vd) > o.maxSpeed * mul * 0.93 * 0.7;
    const top = o.maxSpeed * mul * 0.93 * (o.intent.sprint || boost ? 1 : 0.7);
    o.intent.boost = boost; o.intent.steer = v2.len(vd) > 0.05 ? v2.scale(v2.norm(vd), Math.min(1, v2.len(vd) / top)) : { x: 0, z: 0 };
    // nearly round the ball: open the body to the way he wants to take it
    if (want && dl < 1.2) o.intent.face = want;
  }

  /** Dribbling: when the ball will be in front of the feet, plan a touch so the inside of the boot meets it. */
  private scheduleTouch() {
    const b = this.ball; const o = b.owner;
    if (!o || b.held || o.legsBusy() || b.y > 0.45 || o.pendingKick) return;
    if (this.setPiece?.taker === o) { b.vx *= 0.9; b.vz *= 0.9; return; }
    // (an ordinary touch already on its way can still be turned into a cut, below)
    const pendingTouch = o.action?.type === 'touch' && !o.action.data?.cut; // (or one finishing its follow-through)
    // a knock-on asked for: the next time the ball is in front of his feet he takes it (not waiting for the dribble's
    // own rhythm - its cooldown, or the ball to drop back to him)
    if (o.knockNext > this.time && !(o.action && (o.action.type !== 'touch' || o.action.data?.knock || o.action.data?.cut))) {
      const tk = 0.07; const ck = this.ballAt(tk); const pk = v2.add(o.pos, v2.scale(o.vel, tk));
      const rk = v2.sub({ x: ck.x, z: ck.z }, pk); const fk = v2.dot(rk, o.heading), lk = rk.x * -o.heading.z + rk.z * o.heading.x;
      if (fk > 0.05 && fk < 1.2 && Math.abs(lk) < 0.5) {
        const side: Side = Math.abs(lk) > 0.12 ? (lk > 0 ? 'R' : 'L') : (o.lastTouchFoot > 0 ? 'L' : 'R');
        o.startAction('touch', 0.22, side === 'R' ? 1 : -1, { side, tc: tk, contact: ck, done: false, knock: true }); o.touchCooldown = 0.12; return;
      }
    }
    if ((o.action && !pendingTouch) || (o.touchCooldown > 0 && !pendingTouch)) return;
    const tc = 0.09;
    const c = this.ballAt(tc); const ap = v2.add(o.pos, v2.scale(o.vel, tc));
    const r = v2.sub({ x: c.x, z: c.z }, ap); const f = v2.dot(r, o.heading), lat = r.x * -o.heading.z + r.z * o.heading.x;
    // a sharp change of direction: he plants and takes it the new way at once (inside or outside of the foot)
    const want0 = this.dribbleDir(o); const moving = Math.hypot(b.vx, b.vz) > 0.8 ? v2.norm({ x: b.vx, z: b.vz }) : o.heading;
    const cutting = !!want0 && v2.dot(want0, moving) < 0.75 && v2.len(r) < 1.0 && f > -0.25;
    if (pendingTouch && !cutting) return;
    // under his feet (after a sharp turn): a quick touch out in front, the way he wants to go
    if (!cutting && !o.action && o.touchCooldown <= 0 && v2.len(r) < 0.3) {
      const side: Side = lat >= 0 ? 'R' : 'L';
      o.startAction('touch', 0.2, side === 'R' ? 1 : -1, { side, tc: 0.05, contact: this.ballAt(0.05), done: false, out: true }); o.touchCooldown = 0.12; return;
    }
    if (cutting) {
      const side: Side = lat >= 0 ? 'R' : 'L';
      o.startAction('touch', 0.2, side === 'R' ? 1 : -1, { side, tc: 0.05, contact: this.ballAt(0.05), done: false, cut: true });
      o.touchCooldown = 0.1; o.agileT = 0.28; return;
    }
    // (catching up his own long touch, he stretches to take it a little sooner)
    if (!(f > 0.12 && f < (o.burstT > 0 && b.lastTouch === o ? 1.0 : 0.75) && Math.abs(lat) < 0.42)) return;
    // only touch it again once it has stopped running away from the feet
    const away = (b.vx - o.vel.x) * o.heading.x + (b.vz - o.vel.z) * o.heading.z;
    if (away > 0.35) return;
    const want = this.dribbleDir(o);
    const rel = Math.hypot(b.vx - o.vel.x, b.vz - o.vel.z);
    if (!want && rel < 0.4 && b.speed() < 0.4) return; // already under control (a still ball at his feet)
    // alternate feet, but use the foot on the ball's side when it is clearly to one side
    const side: Side = Math.abs(lat) > 0.12 ? (lat > 0 ? 'R' : 'L') : (o.lastTouchFoot > 0 ? 'L' : 'R');
    o.startAction('touch', 0.24, side === 'R' ? 1 : -1, { side, tc, contact: c, done: false });
    o.touchCooldown = 0.12;
  }

  /** The dribble touch itself: pushed ahead, further when sprinting and less precisely for weaker dribblers. */
  private applyTouch(o: Agent, side: Side) {
    const b = this.ball;
    if (b.owner !== o) return;
    const want = this.dribbleDir(o);
    const sp = o.speed(); const frac = Math.min(1, sp / o.maxSpeed);
    if (o.knockNext > this.time && sp > 2) {
      // the sprint knock-on: along his run (a little toward the stick), pushed 6-6.5 m/s quicker than he is going but
      // without topspin, so it skids and checks - a couple of metres clear and back on it in about 1.3 s, with a burst
      // to go after it; a weaker dribbler's is a touch less true
      o.knockNext = -1;
      const run = this.dirOf(o); const skill = o.skill.dribble;
      const err = (Math.random() + Math.random() - 1) * (0.02 + (1 - skill) * 0.06);
      const dir = v2.rot(want ? v2.norm(v2.add(v2.scale(run, 0.75), v2.scale(want, 0.25))) : run, err);
      const speed = sp + 6 + 0.5 * Math.random() - (o.intent.sprint ? 0 : 1);
      b.vx = dir.x * speed; b.vz = dir.z * speed; b.vy = 0; b.setRolling();
      b.wx = b.wy = b.wz = 0; // (pushed, not rolled: it skids and checks, so it's quickly his again)
      o.touchCooldown = 0.35; o.burstT = 1.6;
      o.lastTouchFoot = side === 'R' ? 1 : -1; b.lastTouch = o; b.lastTouchTeam = o.team; b.lastTouchTime = this.time;
      return;
    }
    if (want) {
      const sprint = o.intent.sprint; const skill = o.skill.dribble;
      const cutTouch = v2.dot(this.dirOf(o), want) < 0.75; // (taking it a new way: short and controlled)
      let knock = cutTouch ? 0.15 : sprint ? 0.45 + 0.9 * frac : 0.1 + 0.35 * frac;
      if (o.action?.data?.out) knock += 1.3; // (out from under his feet, back in front of him)
      knock *= 1.25 - skill * 0.5;
      if (o.intent.jockey) knock = 0.15;
      const err = (Math.random() + Math.random() - 1) * (0.03 + (1 - skill) * 0.1 + (sprint ? 0.04 : 0));
      // a hard cut at pace is taken slightly with the run and bent round (he can't stop dead), not dead square
      const run = this.dirOf(o); const sharp = v2.dot(run, want) < 0.3 && o.speed() > 3;
      const dir = v2.rot(sharp ? v2.norm(v2.add(want, v2.scale(run, 0.45 * Math.min(1, o.speed() / 7)))) : want, err);
      const along = Math.max(sp * Math.max(0, v2.dot(v2.norm(o.vel.x || o.vel.z ? o.vel : dir), dir)), 0.8);
      // weight the touch for the speed he is heading for, so he doesn't run over his own ball when accelerating
      const intended = o.maxSpeed * (sprint ? 1 : 0.7) * 0.93 * Math.min(1, v2.len(o.intent.move)) * 0.85;
      const speed = cutTouch ? Math.max(1.8, Math.min(intended * 0.6, Math.max(along, sp * 0.5) + 1)) + knock : Math.max(along, Math.min(intended, along + 1.2)) + knock;
      b.vx = dir.x * speed; b.vz = dir.z * speed; b.vy = 0; b.setRolling();
      o.touchCooldown = sprint ? 0.18 : 0.12;
      if (cutTouch) o.agileT = Math.max(o.agileT, 0.25);
    } else {
      b.vx = o.vel.x * 0.5; b.vz = o.vel.z * 0.5; b.setRolling(); // sole trap: keep it close
      o.touchCooldown = 0.22;
    }
    o.lastTouchFoot = side === 'R' ? 1 : -1;
    b.lastTouch = o; b.lastTouchTeam = o.team; b.lastTouchTime = this.time;
  }

  /** Receiving and intercepting: when the ball will come within reach, reach a foot, thigh, chest (or the head, or a
   *  keeper's hands) to the point where it will arrive. The contact itself happens when that limb meets the ball. */
  private anticipate() {
    const b = this.ball;
    if (b.held) return;
    if (this.setPiece && b.owner === this.setPiece.taker) return;
    const owner = b.owner; const bp = { x: b.x, z: b.z };
    if (owner && v2.dist(owner.pos, bp) < 1.3) return; // at his feet: you have to tackle for it
    const path = this.predicted();
    for (const a of this.agents) {
      if (a === owner || (owner && a.team === owner.team)) continue;
      if (a.action || a.cooldown > 0 || a.stunned > 0 || a.pendingKick) continue;
      if (this.queued?.agent === a && this.queued.flair) continue; // (he's going to meet it with a skill strike, not head or trap it)
      if (b.lastTouch === a && this.time - b.lastTouchTime < 0.25) continue;
      if (v2.dist(a.pos, bp) > 7) continue;
      if (this.lapses(a)) continue;
      // a team-mate lets a pass meant for someone else run through to him
      if (!owner && b.lastTouchTeam === a.team && b.lastTouch !== a && this.time - b.lastTouchTime < 3.5) {
        const meantFor = this.passAssist?.receiver ?? this.teams[a.team].agents.find((x) => x !== a && x.ai.expectBall > this.time);
        if (meantFor && meantFor !== a) continue;
      }
      // (his hands come up once he's seen it struck: a keeper's reaction time, like his dive)
      const kh = a.isGK ? (a.card.attrs.reflexes + a.card.attrs.diving) / 198 : 0; const km = this.mods.keeper[a.team];
      const seen = this.time - b.lastTouchTime >= Math.max(0.1, 0.25 - kh * 0.1 + (km === 'soft' ? 0.08 : km === 'wall' ? -0.05 : 0)) - 0.02 || b.speed3() < 12;
      const hands = a.isGK && this.inOwnBox(a, a.pos.x, a.pos.z) && !this.setPiece && b.lastTouchTeam !== a.team && seen;
      if (a.isGK && !seen && b.lastTouchTeam !== a.team) continue; // (not yet reacted: if it's at him it hits him)
      // the intended receiver of a pass stretches for it (pass assistance)
      const meant = (this.passAssist?.receiver === a) || (a.ai.expectBall > this.time && b.lastTouchTeam === a.team);
      // ...while an opponent needs a moment to react, and a fast ball is harder to cut out
      const opponent = b.lastTouchTeam !== a.team && !a.isGK;
      // (against a side being pushed for a goal, defenders read its passes a beat late and reach less for them: the
      // ball zips through the lines - the passing is what makes the goal)
      // The player you control is helped to the ball (FIFA's "magnetic" first touch): a loose, bouncing or awkward ball
      // he's on his way to is reached for a good deal further, higher and sooner than a bot would, and taken as surely
      // as a pass played to him.
      const mag = a === this.controlled && !this.autopilot && !a.isGK && !meant;
      const outplayed = (opponent && this.mods.pushTeam === b.lastTouchTeam ? this.mods.pushLevel : 0) * (mag ? 0.5 : 1);
      if (opponent && this.time - b.lastTouchTime < 0.16 + 0.3 * outplayed && v2.dist(a.pos, bp) > 2) continue;
      const rf = (meant ? 1.5 : opponent ? Math.max(0.7, Math.min(1, 1.25 - b.speed() / 40)) * (1 - 0.4 * outplayed) : 1) * (mag ? 1.45 : 1);
      // A long ball dropping to a man in space is brought down on the foot, thigh or chest: he doesn't step in to head
      // it when nobody is challenging him (in the box, or with a defender on him, he attacks it with his head).
      let headK = 1;
      if (meant && !a.isGK) {
        const gxA = this.teams[a.team].attackDir * this.pitch.length / 2;
        const boxA = Math.abs(a.pos.x - gxA) < this.pitch.boxDepth + 3 && Math.abs(a.pos.z) < this.pitch.boxWidth / 2 + 2;
        const pressed = this.opponentsOf(a.team).agents.some((o) => !o.isGK && v2.dist(o.pos, a.pos) < 3.5);
        const wanted = a === this.controlled && (this.headerIntent?.agent === a || this.queued?.agent === a);
        if (!boxA && !pressed && !wanted) headK = 0.3;
      }
      // scan the next 0.35 s of flight (with sub-samples) for the first point inside the reach envelope
      let plan: { t: number; x: number; y: number; z: number; part: string } | null = null;
      for (let i = 1; i < path.length && !plan; i++) {
        const p0 = path[i - 1], p1 = path[i]; if (p0.t > (mag ? 0.45 : 0.35)) break;
        for (let k = 1; k <= 4; k++) {
          const u = k / 4; const t = p0.t + (p1.t - p0.t) * u; if (t < 0.05) continue;
          const x = p0.x + (p1.x - p0.x) * u, y = p0.y + (p1.y - p0.y) * u, z = p0.z + (p1.z - p0.z) * u;
          const ax = a.pos.x + a.vel.x * t, az = a.pos.z + a.vel.z * t;
          const dh = Math.hypot(x - ax, z - az);
          if (hands && y < 2.45 && dh < 0.95) {
            // (he takes it in to him, hands in front of his body - not at the first moment it comes within arm's length)
            let best = { t, x, y, z, d: Math.abs(dh - 0.38) + Math.max(0, y - 2.25) };
            for (let j = i, kk = k + 1; j < path.length; j++, kk = 1) {
              const q0 = path[j - 1], q1 = path[j]; if (q0.t > t + 0.2) break; let worse = false;
              for (; kk <= 4; kk++) {
                const u2 = kk / 4; const t2 = q0.t + (q1.t - q0.t) * u2; const x2 = q0.x + (q1.x - q0.x) * u2, y2 = q0.y + (q1.y - q0.y) * u2, z2 = q0.z + (q1.z - q0.z) * u2;
                const d2 = Math.hypot(x2 - (a.pos.x + a.vel.x * t2), z2 - (a.pos.z + a.vel.z * t2));
                const sc = Math.abs(d2 - 0.38) + Math.max(0, y2 - 2.25);
                if (y2 < 2.45 && y2 > 0.05 && sc < best.d) best = { t: t2, x: x2, y: y2, z: z2, d: sc }; else if (sc > best.d + 0.1) { worse = true; break; }
              }
              if (worse) break;
            }
            plan = { t: best.t, x: best.x, y: best.y, z: best.z, part: 'hands' }; break;
          }
          if (!a.isGK && y >= 1.35 && y < 2.45 && dh < 0.55 * rf * headK && !(this.cushioned?.agent === a && this.time < this.cushioned.until)) { plan = { t, x, y, z, part: 'head' }; break; }
          // (a foot can stretch for it; a thigh or the chest has to be behind it - planning to take a dropping ball on
          // the thigh a yard in front of him only means missing it)
          const part = y < (mag ? 0.6 : 0.55) ? 'foot' : y < 1.0 ? 'thigh' : 'chest';
          const reachP = part === 'foot' ? 0.8 * rf : (part === 'thigh' ? 0.5 : 0.42) * Math.min(rf, mag ? 1.45 : 1.2);
          if (y < (mag ? 1.6 : 1.45) && dh < reachP) { plan = { t, x, y, z, part }; break; }
        }
      }
      if (!plan) continue;
      const lat = (plan.x - a.pos.x) * -a.heading.z + (plan.z - a.pos.z) * a.heading.x; const side: Side = lat >= 0 ? 'R' : 'L';
      const contact = { x: plan.x, y: plan.y, z: plan.z };
      // On your side, a ball in the air from your own team (a cross, a pass, a shot that's lost its legs) or dropping in
      // the attacking third is yours to play: control moves to whoever meets it, and he only heads or volleys it if
      // you press for it (nothing is finished for you).
      const goalX = this.teams[a.team].attackDir * this.pitch.length / 2;
      const yours = this.humanTeam === a.team && !this.autopilot && !a.isGK && ((plan.y > 0.55 && (b.lastTouchTeam === a.team || Math.abs(plan.x - goalX) < 30)) || b.inFlightShot?.team === a.team);
      if (yours && a !== this.controlled) {
        const prev = this.controlled; this.setControlled(a);
        if (this.queued && this.queued.agent === prev) this.queued.agent = a;
        if (this.headerIntent && this.headerIntent.agent === prev) this.headerIntent.agent = a;
      }
      if (plan.part === 'head') {
        // the player you control only heads it where you said (shoot: at goal, pass: on to a team-mate); with nothing
        // pressed he cushions it down to his feet
        const ctl = a === this.controlled && !this.autopilot;
        const hi = ctl && this.headerIntent?.agent === a && this.time < this.headerIntent.until ? this.headerIntent
          : ctl && this.queued?.agent === a && this.time - this.queued.at < 3 ? { q: this.queued } : null;
        // jump just as high as the ball needs, peaking at the moment of contact
        const jump = Math.max(0, Math.min(0.7, plan.y - a.motion!.headPoint().y + 0.04));
        a.startAction('header', Math.max(0.3, plan.t * 2), 1, { contact, tc: plan.t, done: false, jump, intent: hi?.q ?? null, control: ctl && !hi && (b.lastTouchTeam === a.team || yours) });
        if (hi) { this.headerIntent = null; if (this.queued === hi.q) this.queued = null; }
      }
      else if (this.firstHold?.agent === a && this.time < this.firstHold.until && a === this.controlled && !this.autopilot) { /* he's shaping to strike it first time: no touch to kill it */ }
      else a.startAction('trap', plan.t + 0.22, side === 'R' ? 1 : -1, { side, contact, tc: plan.t, part: plan.part, done: false, meant: meant || mag });
    }
  }

  /** Unplanned contacts: the ball rebounds off whichever limb it hits (shins, thighs, torso, arms, heads). */
  private collideBodies() {
    const b = this.ball;
    if (b.held) return;
    for (const a of this.agents) {
      if (Math.hypot(a.pos.x - b.x, a.pos.z - b.z) > 1.8 || b.y > 2.6) continue;
      if (b.lastTouch === a && this.time - b.lastTouchTime < 0.2) continue;
      const act = a.action;
      if (act && act.data && !act.data.done && !act.fired && ['kick', 'touch', 'trap', 'header', 'dive', 'tackle', 'slide'].includes(act.type)) continue; // a planned contact owns it
      const dribbling = b.owner === a;
      if (dribbling && act?.type === 'skill' && !act.data?.released) continue; // (the move has the ball)
      for (const c of a.motion!.colliders()) {
        if (dribbling && (c.part === 'foot' || c.part === 'shin' || (b.y < 0.35 && c.part !== 'arm' && c.part !== 'hand'))) continue; // the dribbler's own touches handle his legs
        const q = pointSegment(b.x, b.y, b.z, c);
        const minD = c.r + BALL_R;
        if (q.d >= minD || q.d < 1e-6) continue;
        const nx = (b.x - q.cx) / q.d, ny = (b.y - q.cy) / q.d, nz = (b.z - q.cz) / q.d;
        b.x = q.cx + nx * minD; b.y = Math.max(BALL_R, q.cy + ny * minD); b.z = q.cz + nz * minD;
        const rvx = b.vx - a.vel.x, rvy = b.vy, rvz = b.vz - a.vel.z; const vn = rvx * nx + rvy * ny + rvz * nz;
        // A pass meeting its intended receiver's leg or body before he'd shaped to take it is still his first touch
        // (no pinball rebound off a team-mate running onto it).
        const meant = !b.owner && b.lastTouchTeam === a.team && b.lastTouch !== a && (a.ai.expectBall > this.time || this.passAssist?.receiver === a);
        if (vn < 0 && meant && c.part !== 'head' && c.part !== 'arm' && c.part !== 'hand' && !a.isGK && a.stunned <= 0) { this.firstTouch(a); break; }
        // a shot that hits the keeper before he's moved for it is a block: it comes back off him, away from his goal
        if (vn < -6 && a.isGK && !b.owner && b.lastTouchTeam !== a.team && b.lastTouchTeam >= 0 && this.inOwnBox(a, b.x, b.z) && this.phase === 'play') { this.keeperContact(a, this.mods.keeper[a.team] === 'wall', true); break; }
        if (vn < 0) {
          const e = c.part === 'foot' ? 0.55 : c.part === 'head' ? 0.5 : c.part === 'shin' ? 0.45 : c.part === 'thigh' ? 0.4 : 0.3;
          b.vx -= (1 + e) * vn * nx; b.vy -= (1 + e) * vn * ny; b.vz -= (1 + e) * vn * nz;
          b.vx = a.vel.x + (b.vx - a.vel.x) * 0.9; b.vz = a.vel.z + (b.vz - a.vel.z) * 0.9;
          b.wx *= 0.4; b.wy *= 0.4; b.wz *= 0.4;
          if (!dribbling) { b.lastTouch = a; b.lastTouchTeam = a.team; b.lastTouchTime = this.time; b.inFlightShot = null; if (b.owner && b.owner !== a) b.owner = null; }
          if (-vn > 3) this.emit({ type: 'touch', agent: a, heavy: true });
        }
        break;
      }
    }
  }

  /** One roll per player per ball touch: does this defender switch off for this ball? (AI players only.) */
  lapses(a: Agent): boolean {
    const m = this.mods; const b = this.ball;
    if (m.defenseLapse <= 0 || m.pushTeam === null || a.team === m.pushTeam || b.lastTouchTeam !== m.pushTeam || a.isGK) return false;
    if (a.isHuman && !this.autopilot) return false;
    const key = b.lastTouchTime;
    if (a.ai.lapseKey !== key) { a.ai.lapseKey = key; a.ai.lapse = Math.random() < m.defenseLapse; }
    return a.ai.lapse;
  }

  /** Receiving: the first touch. It goes where the player is heading, and keeps his stride if he's running that way
   *  (a soft touch to settle it when he has to turn). A difficult ball (fast, bouncing, at pace) can be a heavy touch,
   *  a few metres ahead of him, but only a really hard one comes off him like a rebound. */
  private firstTouch(a: Agent) {
    const b = this.ball;
    if (b.held && b.owner !== a) return;
    if (this.ownGoalTouch(a)) return;
    const rel = Math.hypot(b.vx - a.vel.x, b.vy * 0.5, b.vz - a.vel.z);
    const teamSkill = a.team === 0 ? this.mods.homeAiSkill : this.mods.botSkill;
    const skill = a.isHuman && !this.autopilot ? a.skill.control : a.skill.control * (0.7 + 0.6 * teamSkill);
    if (rel > 27 + skill * 6 && Math.random() < 0.6) { this.deflect(a, 0.3); this.emit({ type: 'touch', agent: a, heavy: true }); return; }
    const want = this.touchDirection(a);
    const spd = v2.len(a.vel); const along = Math.max(0, v2.dot(want, a.vel));
    // in stride: the ball goes on just ahead of him at his pace; turning: a soft touch he can turn onto
    // (coming short, against the ball's direction, or back toward his own goal, he cushions it instead)
    const up = { x: this.teams[a.team].attackDir, z: 0 }; const bsp = Math.hypot(b.vx, b.vz);
    const against = bsp > 1 && (want.x * b.vx + want.z * b.vz) / bsp < -0.3;
    let s = along > 2 && !against && v2.dot(want, up) > -0.25 ? 0.4 + along * 0.95 : 1.1 + spd * 0.25;
    const sprinting = spd > a.maxSpeed * 0.75;
    // a pass from a team-mate, played to him, is taken cleanly: heavy touches are for balls he wasn't expecting, ones
    // dropping from height, and ones hit at him very hard
    const meant = b.lastTouchTeam === a.team && b.lastTouch !== a && (this.passAssist?.receiver === a || a.ai.expectBall > this.time);
    const heavyP = Math.max(0, Math.min(0.35, (rel - (meant ? 21 : 12)) / (34 + 24 * skill) + (b.y > 0.6 ? (b.y - 0.6) * 0.15 : 0) + (sprinting && !meant ? 0.05 : 0))) * (meant && a.isHuman && !this.autopilot ? 0.4 : 1);
    let dir = want; const heavy = Math.random() < heavyP;
    if (heavy) { s += 0.6 + Math.random() * 0.8; const e = (Math.random() - 0.5) * 0.5; dir = { x: want.x * Math.cos(e) - want.z * Math.sin(e), z: want.x * Math.sin(e) + want.z * Math.cos(e) }; }
    else if (spd < 3) {
      // taken at a stretch while standing: he draws it in to his feet (a touch that left it a yard away would be no
      // touch at all)
      const tgt = v2.add(a.pos, v2.scale(want, 0.42)); const to = v2.sub(tgt, { x: b.x, z: b.z }); const l = v2.len(to);
      if (Math.hypot(b.x - a.pos.x, b.z - a.pos.z) > 0.62 && l > 0.05) { dir = v2.scale(to, 1 / l); s = Math.min(3.6, l / 0.26); }
    }
    b.vx = dir.x * s; b.vz = dir.z * s; b.vy = Math.min(0, b.vy * 0.2); if (b.y < 0.3) b.setRolling(); else { b.wx = b.wy = b.wz = 0; }
    b.owner = heavy ? null : a; b.lastTouch = a; b.lastTouchTeam = a.team; b.lastTouchTime = this.time; b.inFlightShot = null;
    a.touchCooldown = heavy ? 0.3 : 0.18; a.ai.nextDecision = this.time + 0.25 + Math.random() * 0.25;
    if (meant && !heavy) this.received.set(a, this.time);
    // a side pushing for a goal plays at tempo: a touch to set it, then straight on with it (the shot, or the next pass)
    if (this.mods.pushTeam === a.team && this.mods.pushLevel > 0.3 && !heavy) a.ai.nextDecision = this.time + 0.1 + Math.random() * 0.1;
    // carry on the way the touch went (the next decision comes shortly)
    a.ai.mode = 'dribble'; a.ai.target = v2.add(a.pos, v2.scale(dir, 6)); a.ai.expectBall = 0;
    if (this.aiDriven(a)) { a.intent.move = dir; a.intent.face = null; }
    if (this.humanTeam === a.team && !a.isHuman && !a.isGK) this.setControlled(a);
    this.emit({ type: 'touch', agent: a, heavy });
  }

  /** When each player last took a pass cleanly: for a moment after, he has it under his body and can't be robbed of
   *  it straight away (time to play it on, or make a move). */
  private received = new WeakMap<Agent, number>();
  settling(a: Agent): boolean { const t = this.received.get(a); return t !== undefined && this.time - t < 0.7 && this.ball.owner === a; }

  /** Which way a receiver takes his first touch: the stick if the player is steering him; otherwise on along his run
   *  if he's running, or into the most open space upfield (never needlessly back toward his own goal). */
  private touchDirection(a: Agent): V2 {
    // the player's stick decides, if it's held (assisted or not)
    if (a === this.controlled && !this.autopilot && v2.len(this.stick) > 0.2) return v2.norm(this.stick);
    const pa = this.passAssist; if (pa?.run && pa.receiver === a) return pa.run;
    const team = this.teams[a.team]; const up = { x: team.attackDir, z: 0 };
    const spd = v2.len(a.vel); const runDir = spd > 2 ? v2.norm(a.vel) : a.heading;
    const opp = this.opponentsOf(a.team).agents;
    const cands: V2[] = [runDir, up, v2.norm({ x: up.x, z: 0.7 }), v2.norm({ x: up.x, z: -0.7 }), { x: 0, z: 1 }, { x: 0, z: -1 }];
    let best = runDir; let bs = -Infinity;
    for (const c of cands) {
      const probe = v2.add(a.pos, v2.scale(c, 3.5));
      let space = 6; for (const o of opp) space = Math.min(space, v2.dist(o.pos, probe));
      const turn = Math.acos(Math.max(-1, Math.min(1, v2.dot(c, runDir))));
      const lim = { x: this.pitch.length / 2 - 1.5, z: this.pitch.width / 2 - 1.5 };
      const out = Math.abs(probe.x) > lim.x || Math.abs(probe.z) > lim.z ? 4 : 0;
      const score = space * 0.5 + v2.dot(c, up) * 0.8 - turn * (0.4 + 0.25 * Math.min(spd, 8)) - out;
      if (score > bs) { bs = score; best = c; }
    }
    return best;
  }

  /** How many headers in a row the ball has had (each meeting the previous one in the air), and when the last was. */
  headerChain = 0; private lastHeaderAt = -1;
  /** A header cushioned down to his own feet: he lets it drop to them, rather than head it again on the way down. */
  private cushioned: { agent: Agent; until: number } | null = null;

  /** How well a header (or volley) is set to be struck toward `dir`, 0..1: momentum going that way, the ball met in
   *  front of him rather than reached for behind or out to the side, and not a ball already travelling the way he's
   *  sending it (that's only a flick on). Well set, it can be struck flat and hard; off balance, it loops. */
  airStrikeQuality(a: Agent, dir: V2): number {
    const b = this.ball; const cl = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const vin = Math.hypot(b.vx, b.vz); const along = vin > 1 ? (b.vx * dir.x + b.vz * dir.z) / vin : 0;
    const mom = cl((a.vel.x * dir.x + a.vel.z * dir.z) / 4, -1, 1);
    const rx = b.x - a.pos.x, rz = b.z - a.pos.z; const f = rx * dir.x + rz * dir.z, lat = Math.abs(rx * -dir.z + rz * dir.x);
    return cl(0.45 + 0.4 * mom + 0.15 * cl(f / 0.3, -1, 1) - 0.7 * Math.max(0, along - 0.3) - 0.6 * Math.max(0, lat - 0.45), 0, 1);
  }

  /** The head meets the ball: attackers in range go for goal, everyone else clears it. */
  private doHeader(a: Agent) {
    const b = this.ball; const team = this.teams[a.team];
    // (headed on from a header: the ball hasn't touched anything else since the last one)
    this.headerChain = this.lastHeaderAt >= 0 && b.lastTouchTime === this.lastHeaderAt && !b.held ? this.headerChain + 1 : 1;
    const done = () => { this.lastHeaderAt = b.lastTouchTime; this.emit({ type: 'header', agent: a }); };
    if (this.ownGoalTouch(a)) { done(); return; }
    const { length: L, goalWidth, goalHeight, boxDepth } = this.pitch;
    const gx = team.attackDir * L / 2;
    const attacking = Math.abs(a.pos.x - gx) < boxDepth + 4;
    const hd = a.action?.data ?? {};
    let v: V3;
    if (hd.control) {
      // cushioned down to his feet
      v = { x: a.heading.x * 1.3 + a.vel.x * 0.5, y: 1.1, z: a.heading.z * 1.3 + a.vel.z * 0.5 }; b.inFlightShot = null;
      b.strike(v, { x: 0, y: 0, z: 0 }, a, this.time); a.cooldown = 0.15; this.cushioned = { agent: a, until: this.time + 1 }; done(); return;
    }
    if (hd.intent) {
      const q = hd.intent as NonNullable<Match['queued']>;
      const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
      if (q.kind === 'shoot') {
        // a header at goal where the stick points, the press setting how hard (and a downward header bounces up nicely)
        let z = q.dir.x * team.attackDir > 0.15 ? a.pos.z + (q.dir.z / q.dir.x) * (gx - a.pos.x) : Math.sign(q.dir.z || 1) * goalWidth * 0.3;
        z = Math.max(-goalWidth / 2 + 0.3, Math.min(goalWidth / 2 - 0.3, z));
        const assist = this.director?.shotAssist(a.team) ?? 0;
        if (assist > 0) { const k = this.opponentsOf(a.team).agents.find((x) => x.isGK); const kz = k ? k.pos.z : 0; z += ((Math.sign(z - kz) || 1) * (goalWidth / 2 - 0.4) - z) * assist; }
        // how hard and flat: a header met running in, in front of him, is powered in on a line (the pace of a cross
        // helps); one reached for off balance, or flicked on, has only what the neck gives it, and loops
        const qa = this.airStrikeQuality(a, v2.norm({ x: gx - b.x, z: z - b.z }));
        const pace = 10 + q.power * 7 + (4 + q.power * 3) * qa + 3 * qa * Math.min(1, Math.hypot(b.vx, b.vz) / 20);
        const ty = Math.min(goalHeight - 0.4, 0.35 + (1 - q.power) * 0.9 - qa * (0.1 + (1 - q.power) * 0.4));
        const sol = solveKick({ x: b.x, y: b.y, z: b.z }, { x: gx + team.attackDir * 0.3, y: ty, z }, pace, 0, 0, this.surface);
        const err = gauss() * 0.06 * (1.35 - a.skill.shoot * 0.7) * (1.25 - 0.45 * qa) * (1 - 0.8 * assist); const c = Math.cos(err), sn = Math.sin(err);
        v = { x: sol.v.x * c - sol.v.z * sn, y: sol.v.y, z: sol.v.z * c + sol.v.x * sn }; b.inFlightShot = { team: a.team, target: { x: gx, y: 1, z } };
      } else {
        // a header on to a team-mate in the direction pressed
        const mate = this.pickPassTarget(a, q.dir, false, true);
        const to = mate ? v2.add(mate.pos, v2.scale(mate.vel, 0.6)) : v2.add({ x: b.x, z: b.z }, v2.scale(q.dir, 10));
        // (nodded down to his feet when he's close; looped over the top only when he's a long way off)
        const dd = Math.max(3, v2.dist(to, { x: b.x, z: b.z })); const sol = solveKick({ x: b.x, y: b.y, z: b.z }, { x: to.x, y: BALL_R, z: to.z }, Math.min(16, 6 + dd * 0.45), 0, 0, this.surface, dd > 16 ? 0.5 : undefined);
        v = sol.v; b.inFlightShot = null;
        if (mate) { mate.ai.expectBall = this.time + 2; if (this.humanTeam === a.team) { this.setControlled(mate); this.passAssist = { passer: a, receiver: mate, aim: q.dir, until: this.time + 6, lofted: true, spot: null, run: null }; } }
      }
      b.strike(v, { x: 0, y: 0, z: 0 }, a, this.time); a.cooldown = 0.3; done(); return;
    }
    const near = (r: number) => this.opponentsOf(a.team).agents.some((o) => v2.dist(o.pos, a.pos) < r);
    if (attacking) {
      const z = (Math.random() < 0.5 ? -1 : 1) * goalWidth * (0.2 + Math.random() * 0.2);
      const qa = this.airStrikeQuality(a, v2.norm({ x: gx - b.x, z: z - b.z }));
      const sol = solveKick({ x: b.x, y: b.y, z: b.z }, { x: gx + team.attackDir * 0.3, y: 0.6 + Math.random() * (1.2 - 0.7 * qa), z }, 12 + Math.random() * 3 + qa * 7, 0, 0, this.surface);
      v = sol.v; b.inFlightShot = { team: a.team, target: { x: gx, y: 1, z } };
    } else if (this.headerChain >= 2 && !a.isGK && !near(2.2)) {
      // Headed on to him from a header, with nobody on him: he takes it down rather than nod it on again (two bots
      // heading a dropping ball back and forth between them is a loop nobody can break into).
      v = { x: a.heading.x * 1.3 + a.vel.x * 0.5, y: 1.1, z: a.heading.z * 1.3 + a.vel.z * 0.5 }; b.inFlightShot = null;
      b.strike(v, { x: 0, y: 0, z: 0 }, a, this.time); a.cooldown = 0.15; this.cushioned = { agent: a, until: this.time + 1 }; done(); return;
    } else {
      const mate = this.headerChain >= 3 ? null : this.pickPassTarget(a, a.heading, false);
      const dm = mate ? v2.dist(mate.pos, a.pos) : Infinity;
      if (mate && dm < 18) {
        // nodded down into a team-mate's path, to his feet: not looped up for him to head on again
        const to = v2.add(mate.pos, v2.scale(mate.vel, 0.5)); const dd = Math.max(3, v2.dist(to, { x: b.x, z: b.z }));
        v = solveKick({ x: b.x, y: b.y, z: b.z }, { x: to.x, y: BALL_R, z: to.z }, Math.min(15, 6 + dd * 0.45), 0, 0, this.surface).v;
        mate.ai.expectBall = this.time + 2;
      } else {
        // cleared: up and away, long enough to get it out of there
        const aim = v2.norm({ x: team.attackDir, z: Math.sign(b.z || 1) * 0.6 });
        v = { x: aim.x * 14, y: 6.5, z: aim.z * 14 };
      }
      b.inFlightShot = null;
    }
    b.strike(v, { x: 0, y: 0, z: 0 }, a, this.time); a.cooldown = 0.3;
    done();
  }

  private deflect(a: Agent, restitution: number) {
    const b = this.ball;
    const n = v2.norm({ x: b.x - a.pos.x + (Math.random() - 0.5) * 0.6, z: b.z - a.pos.z + (Math.random() - 0.5) * 0.6 });
    const rel = Math.hypot(b.vx - a.vel.x, b.vz - a.vel.z);
    b.vx = n.x * rel * restitution + a.vel.x * 0.5; b.vz = n.z * rel * restitution + a.vel.z * 0.5; b.vy = Math.max(b.vy * 0.3, 0.6);
    b.wx = b.wy = b.wz = 0;
    b.lastTouch = a; b.lastTouchTeam = a.team; b.lastTouchTime = this.time; b.inFlightShot = null; b.owner = null;
    a.cooldown = 0.35;
  }

  /* ------------------------------ lines & goals ------------------------------ */
  private checkBounds() {
    const b = this.ball; const { length: L, width: W, goalWidth: gw, goalHeight: gh } = this.pitch;
    const r = b.radius;
    if (this.setPiece && b.owner === this.setPiece.taker) return; // ball placed for a throw/corner, not yet taken
    if (b.held && b.owner?.isGK && Math.abs(b.z) < W / 2) return; // (safely in the keeper's hands)
    if (Math.abs(b.x) > L / 2 + r) {
      const side = Math.sign(b.x) as 1 | -1;
      const scoring = this.teams.find((t) => t.attackDir === side)!;
      const defending = this.opponentsOf(scoring.index);
      const crossedInFrame = Math.abs(b.z) < gw / 2 && b.y < gh;
      if (crossedInFrame) {
        if (this.director && !this.director.allowGoal(scoring.index)) {
          // Failsafe (the director steers shots away long before this): knocked back off the line.
          this.failsafes++;
          if (b.owner) { b.owner.stunned = Math.max(b.owner.stunned, 0.6); b.owner = null; b.held = false; } // (a dribble into the net: it runs away from him)
          b.x = side * (L / 2 - r); b.vx = -side * Math.max(2, Math.abs(b.vx) * 0.4); b.vy = Math.max(1.5, b.vy); b.wx = b.wy = b.wz = 0;
          b.inFlightShot = null; b.lastTouchTeam = defending.index; this.emit({ type: 'post', bar: false });
          return;
        }
        if (this.shootout) { if (this.shootout.live) this.recordShootoutKick(true); else { this.ball.vx = this.ball.vz = 0; } return; } // (a shootout goal counts in the shootout)
        if (this.advantage) { if (this.advantage.team === scoring.index) this.confirmAdvantage(); else { this.callFoul(this.advantage); return; } } // (advantage played: the goal stands)
        this.scoreGoal(scoring.index);
        return;
      }
      if (this.shootout) { if (this.shootout.live) this.recordShootoutKick(false); else { this.ball.vx = this.ball.vz = 0; } return; }
      if (b.held || (b.cage && Math.abs(b.x) < b.cage.hx + 0.5)) return; // (in the cage: off the end wall, still in play)
      const lastAttack = b.lastTouchTeam === scoring.index;
      const zSide = Math.sign(b.z || 1);
      this.emit({ type: 'out', kind: lastAttack ? 'goalkick' : 'corner' });
      this.deadBall(1.1, () => lastAttack
        ? this.restart('goalkick', defending.index, { x: side * (L / 2 - (this.pitch.futsal ? 2.5 : 5.5)), z: zSide * (this.pitch.futsal ? 2 : 6) })
        : this.restart('corner', scoring.index, { x: side * (L / 2 - 0.4), z: zSide * (W / 2 - 0.4) }));
      return;
    }
    if (this.shootout && Math.abs(b.z) > W / 2 + r) { if (this.shootout.live) this.recordShootoutKick(false); return; }
    if (Math.abs(b.z) > W / 2 + r && !b.held && !(b.cage && Math.abs(b.z) < b.cage.hz + 0.5)) {
      const team = b.lastTouchTeam === 0 ? 1 : 0;
      const pos = { x: Math.max(-L / 2 + 1, Math.min(L / 2 - 1, b.x)), z: Math.sign(b.z) * (W / 2 - 0.15) };
      this.emit({ type: 'out', kind: 'throw' });
      this.deadBall(1.1, () => this.restart('throw', team, pos));
    }
  }

  /** Futsal: nobody walks through the walls (a keeper can step back into his goal). */
  private keepInCage() {
    const c = this.ball.cage!; const m = 0.28;
    for (const a of this.agents) {
      if (Math.abs(a.pos.z) > c.hz - m) { a.pos.z = Math.sign(a.pos.z) * (c.hz - m); if (a.vel.z * Math.sign(a.pos.z) > 0) a.vel.z = 0; }
      const lim = Math.abs(a.pos.z) < c.gapHalf - 0.3 ? c.hx + 0.7 : c.hx - m;
      if (Math.abs(a.pos.x) > lim) { a.pos.x = Math.sign(a.pos.x) * lim; if (a.vel.x * Math.sign(a.pos.x) > 0) a.vel.x = 0; }
    }
  }

  /** Each side's last touch, its last shot, and when it last had the ball under control (for crediting goals). */
  private lastBy: [{ a: Agent | null; t: number }, { a: Agent | null; t: number }] = [{ a: null, t: -10 }, { a: null, t: -10 }];
  private shotAt: [number, number] = [-10, -10]; private shotOn: [boolean, boolean] = [false, false];
  private ownedAt: [number, number] = [-10, -10]; private ogAt = -10;
  private trackTouches() {
    const b = this.ball; const lt = b.lastTouch;
    if (lt && (lt.team === 0 || lt.team === 1)) { const e = this.lastBy[lt.team]; e.a = lt; e.t = b.lastTouchTime; }
    if (b.owner) this.ownedAt[b.owner.team] = this.time;
    const sh = b.inFlightShot;
    if (sh && this.ogAt !== b.lastTouchTime) { this.shotAt[sh.team] = this.time; this.shotOn[sh.team] = !sh.target || (Math.abs(sh.target.z) < this.pitch.goalWidth / 2 + 0.2 && sh.target.y < this.pitch.goalHeight + 0.2); }
  }

  /** How often the goal-line failsafe has had to act (it shouldn't: a measure for tests). */
  failsafes = 0;

  private scoreGoal(teamIdx: number) {
    const t = this.teams[teamIdx];
    t.score++;
    this.director?.onGoal(teamIdx);
    // Whose goal: the last attacker to touch it. A shot that goes in off the keeper - through his hands, off his body,
    // a parry that drops over the line - or off a defender on its way in is still the shooter's goal. It's an own goal
    // only when the defending side really put it there: their own touch with no shot on target behind it.
    const lt = this.ball.lastTouch; const def = 1 - teamIdx; const att = this.lastBy[teamIdx];
    let scorer = lt && lt.team === teamIdx ? lt : null; let og: Agent | undefined;
    if (lt && lt.team === def) {
      const since = this.time - att.t; const free = this.ownedAt[def] < att.t; // (the defending side never had it under control since)
      const shot = this.shotAt[teamIdx] >= att.t - 0.05 && this.shotOn[teamIdx];
      const theirs = att.a && free && this.ogAt !== this.ball.lastTouchTime && (lt.isGK ? since < 6 : shot && since < 3.5);
      if (theirs) scorer = att.a; else if (this.time - this.ball.lastTouchTime < 4) og = lt;
    }
    this.phase = 'goal'; this.phaseTimer = Match.CELEBRATION; this.lastConceded = teamIdx === 0 ? 1 : 0; this.setPiece = null;
    this.ball.owner = null; this.ball.inFlightShot = null;
    for (const a of this.agents) { a.hasBall = false; a.pendingKick = null; if (a.action?.type === 'kick') a.action = null; }
    this.startCelebration(teamIdx, scorer);
    this.lastScorer = scorer; this.lastScorerTeam = teamIdx; this.lastGoalAt = this.time;
    this.emit({ type: 'goal', team: teamIdx, scorer, ownGoal: og });
  }

  /** The goal celebration, in four beats. The scorer wheels away and sprints off toward the fans at the nearer corner;
   *  his moment there (a knee slide, a fist-pumping roar, a jump and punch, the aeroplane, a point to the sky, a hand
   *  cupped to the ear, a thump of the badge, arms spread wide) faces back toward the pitch and the camera; his
   *  team-mates chase after him and close round him in a huddle, arms round each other; then they break up and jog
   *  back for the restart. The other side slumps. Any button skips to the replay (see skipCelebration). */
  static CELEBRATION = 8.2;
  celebration: { team: number; scorer: Agent | null; style: CelebStyle; spot: V2; t0: number; stage: 'run' | 'finale' | 'mob' | 'back'; finaleAt: number; mobAt: number; face: V2 } | null = null;
  lastGoalAt = -99;
  /** Cut the celebration short (a button pressed): on to the replay and the restart. */
  skipCelebration() { if (this.phase === 'goal' && this.celebration && this.time - this.celebration.t0 > 1.2 && this.phaseTimer > 0.05) this.phaseTimer = 0.05; }
  private startCelebration(team: number, scorer: Agent | null) {
    const { length: L, width: W } = this.pitch; const sc = this.pitch.futsal ? 0.45 : 1;
    const styles: CelebStyle[] = ['slide', 'pump', 'leap', 'plane', 'sky', 'ear', 'badge', 'wide'];
    let spot: V2 = { x: 0, z: 0 }; let style: CelebStyle = 'pump'; let face: V2 = { x: -this.teams[team].attackDir, z: 0 };
    if (scorer) {
      // off toward the fans at the nearer corner of that end: a good long run, but not the length of the touchline
      const end = this.teams[team].attackDir * L / 2; const zs = Math.sign(scorer.pos.z || (Math.random() - 0.5));
      const corner = { x: end - Math.sign(end) * 6 * sc, z: zs * (W / 2 - 3.5 * sc) };
      const to = v2.sub(corner, scorer.pos); const d = v2.len(to);
      spot = d > 18 * sc ? v2.add(scorer.pos, v2.scale(v2.norm(to), 18 * sc)) : corner;
      // (already out by the corner: along the line toward the halfway, in front of the stand)
      if (v2.dist(spot, scorer.pos) < 6 * sc) spot = { x: scorer.pos.x - Math.sign(end) * 9 * sc, z: zs * (W / 2 - 3.5 * sc) };
      style = styles[Math.floor(Math.random() * styles.length)];
      if (style === 'slide' && (v2.dist(spot, scorer.pos) < 8 * sc || this.surface.slide < 0.5)) style = 'pump'; // (a knee slide needs a run-up, and grass or a court to slide on)
      // the finale faces back in toward the pitch (and the camera), the fans behind him; a knee slide goes the way he ran
      face = v2.norm({ x: -Math.sign(end) * 0.8, z: -zs });
      scorer.action = null; scorer.pendingKick = null;
      scorer.startAction('celebrate', 30, Math.random() < 0.5 ? 1 : -1, { role: 'scorer', style, ft: -1 });
    }
    this.celebration = { team, scorer, style, spot, t0: this.time, stage: 'run', finaleAt: -1, mobAt: -1, face };
    let k = 0;
    for (const a of this.agents) {
      if (a === scorer) continue;
      if (a.action?.type === 'kick') a.action = null;
      if (a.action && a.action.type !== 'celebrate') continue; // (let a diving keeper land)
      const mine = a.team === team;
      // (the nearest team-mates get there first; a keeper celebrates on his own, a long way off)
      const far = scorer ? v2.dist(a.pos, scorer.pos) : 99;
      a.startAction('celebrate', 30, k++ % 2 ? 1 : -1, mine ? { role: a.isGK ? 'keeperJoy' : 'mate', slot: k, delay: 0.3 + Math.random() * 0.5 + Math.min(0.6, far / 60), near: false, hug: false }
        : { role: 'sad', variant: a.isGK ? 3 : Math.floor(Math.random() * 4) });
    }
  }

  private applyCelebration() {
    const c = this.celebration; if (!c) return;
    const el = this.time - c.t0; const s = c.scorer; const sc = this.pitch.futsal ? 0.6 : 1;
    // the beats: the run, his moment, the huddle, back to the halfway
    if (c.stage === 'finale' && this.time - c.finaleAt > (c.style === 'slide' ? 2.3 : 1.9)) { c.stage = 'mob'; c.mobAt = this.time; }
    if (c.stage === 'mob' && this.time - c.mobAt > 2.6) c.stage = 'back';
    const huddle = c.stage === 'mob' || (c.stage === 'finale' && this.time - c.finaleAt > 1.2);
    let close = 0;
    for (const a of this.agents) {
      a.intent.steer = null; a.intent.jockey = false;
      const act = a.action; const d = act?.type === 'celebrate' ? act.data : null;
      if (!d) { if (!a.busy()) a.intent.move = { x: 0, z: 0 }; continue; }
      const back = { x: -this.teams[a.team].attackDir * 6 * sc + (a.pos.x * 0.1), z: a.pos.z * 0.75 }; // (toward his own half, for the kick-off)
      if (d.role === 'scorer') {
        const to = v2.sub(c.spot, a.pos); const dist = v2.len(to);
        d.stage = c.stage; d.mobT = c.mobAt > 0 ? this.time - c.mobAt : -1;
        d.backT = c.stage === 'back' ? this.time - c.mobAt - 2.6 : -1;
        if (c.stage === 'run') {
          // wheeling away and off toward the fans
          a.intent.move = dist > 0.3 ? v2.norm(to) : { x: 0, z: 0 }; a.intent.sprint = true; a.intent.face = null;
          const trigger = c.style === 'slide' ? dist < 5.5 * sc && a.speed() > 4 : c.style === 'plane' ? dist < 1.2 : dist < 1.8 * sc;
          if (trigger || el > 3.4) {
            d.ft = act!.t; c.stage = 'finale'; c.finaleAt = this.time;
            if (c.style === 'slide') { const sp = Math.max(5.5, a.speed()); d.slideV = v2.scale(v2.norm(a.vel), sp); c.face = v2.norm(a.vel); }
          }
        } else if (c.stage === 'back') {
          const tb = v2.sub(back, a.pos); a.intent.move = v2.scale(v2.norm(tb), 0.42); a.intent.sprint = false; a.intent.face = null;
        } else {
          // his moment, on the spot, facing in (a knee slide carries on the way he ran)
          if (!d.slideV) { a.intent.move = { x: 0, z: 0 }; a.intent.sprint = false; a.intent.face = c.face; }
        }
      } else if (d.role === 'mate') {
        // chase after him, and close round him in a huddle: each to his own place, arms round the nearest
        if (!s || el < d.delay) { a.intent.move = { x: 0, z: 0 }; continue; }
        if (c.stage === 'back') { const tb = v2.sub(back, a.pos); a.intent.move = v2.scale(v2.norm(tb), 0.42); a.intent.sprint = false; a.intent.face = null; d.hug = false; d.near = false; continue; }
        // (round the back and sides of him: the side he faces - the camera's - is left open, so he's seen among them)
        const ring = huddle ? (d.slot <= 3 ? 0.68 : 1.25) : 2.2 + (d.slot % 3) * 0.6;
        const ang = Math.atan2(-c.face.z, -c.face.x) + (((d.slot * 0.618034) % 1) - 0.5) * 3.6;
        const spot = v2.add(s.pos, { x: Math.cos(ang) * ring, z: Math.sin(ang) * ring });
        const to = v2.sub(spot, a.pos); const dist = v2.len(to);
        a.intent.move = dist > 0.2 ? v2.scale(v2.norm(to), Math.min(1, dist / 2.5)) : { x: 0, z: 0 }; a.intent.sprint = dist > 5;
        d.near = v2.dist(a.pos, s.pos) < 2.6; d.hug = huddle && v2.dist(a.pos, s.pos) < 1.05;
        d.low = c.style === 'slide'; // (he's on his knees: they come down over him)
        if (d.hug) close++;
        a.intent.face = d.near ? v2.sub(s.pos, a.pos) : null;
        d.toward = { x: s.pos.x - a.pos.x, z: s.pos.z - a.pos.z };
      } else if (d.role === 'keeperJoy') {
        // the keeper celebrates at his end: a run out a few yards, then a punch of the air
        if (c.stage === 'back') { a.intent.move = { x: 0, z: 0 }; continue; }
        const own = { x: -this.teams[a.team].attackDir * (this.pitch.length / 2 - 10 * sc), z: 0 };
        const to = v2.sub(own, a.pos); a.intent.move = el > 0.4 && v2.len(to) > 1 ? v2.scale(v2.norm(to), 0.8) : { x: 0, z: 0 }; a.intent.sprint = false;
      } else {
        // the other side: a heavy walk back, standing with hands on head or hips, or down on their haunches
        if (a.isGK) { a.intent.move = { x: 0, z: 0 }; continue; }
        const home = { x: -this.teams[a.team].attackDir * 4, z: a.pos.z * 0.8 };
        const to = v2.sub(home, a.pos); const walk = (d.variant === 1 && el > 1.2) || c.stage === 'back';
        a.intent.move = walk ? v2.scale(v2.norm(to), 0.26) : { x: 0, z: 0 }; a.intent.sprint = false;
        a.intent.face = walk ? null : v2.sub(c.spot, a.pos);
      }
    }
    if (s?.action?.type === 'celebrate') {
      // (how many have him, and the two nearest of them: his arms go round them)
      const hug = this.agents.filter((a) => a.team === c.team && a !== s && a.action?.type === 'celebrate' && a.action.data.hug).sort((p, q) => v2.dist(p.pos, s.pos) - v2.dist(q.pos, s.pos));
      s.action.data.mob = close; s.action.data.hugAt = hug.slice(0, 2).filter((a, i, l) => i === 0 || v2.dist(a.pos, l[0].pos) > 0.6).map((a) => ({ x: a.pos.x, z: a.pos.z }));
    }
  }

  private separateAgents() {
    const n = this.agents.length;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = this.agents[i], b = this.agents[j];
      const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z; const d2 = dx * dx + dz * dz;
      const min = 0.62;
      if (d2 < min * min && d2 > 1e-6) {
        const d = Math.sqrt(d2); const push = (min - d) / 2; const nx = dx / d, nz = dz / d;
        // stronger players hold their ground
        const wa = 0.5 + (b.card.attrs.physical - a.card.attrs.physical) / 200;
        a.pos.x -= nx * push * 2 * wa; a.pos.z -= nz * push * 2 * wa; b.pos.x += nx * push * 2 * (1 - wa); b.pos.z += nz * push * 2 * (1 - wa);
        // (bodies feel it: how hard they came together, shared out by who is the stronger)
        const close = (a.vel.x - b.vel.x) * nx + (a.vel.z - b.vel.z) * nz;
        if (close > 0.8) { const k = close * 0.02; a.motion?.bump(-nx, -nz, k * 2 * wa * 60 * (1 / 120) * 12); b.motion?.bump(nx, nz, k * 2 * (1 - wa) * 60 * (1 / 120) * 12); }
      }
    }
  }
}

export { spinVector };
