import type { Match, MatchEvent } from '../game/match';
import type { Agent } from '../game/player';
import type { ShotKind } from './crowdSound';

/** What the director drives (CrowdSound; a recorder in the tests). */
export interface CrowdSink {
  setBeds(calm: number, roar: number, boo: number, ease?: number): void;
  shot(kind: ShotKind, gain?: number, delay?: number, opts?: { distant?: boolean; minGap?: number }): unknown;
  chant(id: string, names: { teamId: string; own: string; player?: string }, gain?: number): Promise<boolean>;
  chanting(): boolean;
  readonly chants: Record<string, { about: string; when: string[]; slots: { slot: string; own?: boolean }[] }>;
  hasTeam(teamId: string): boolean;
  hasPlayer(teamId: string, cardId: string): boolean;
}

/**
 * The crowd's mood, from the match. The ground is the home side's: its fans fill it, and the away fans have an end.
 *  - The roar grows with the danger: the ball near goal, more for the home side attacking (the away end is heard
 *    when its side is on the attack, further off).
 *  - A goal for the home side is a roar, then a cheer that carries on; for the away side, a distant cheer from their
 *    end and a hush over the rest.
 *  - A near miss (wide, the woodwork, a save) is an "ooh"; a save by the home keeper is applauded.
 *  - A foul on a home player is booed and whistled, more for a card; time-wasting by the away side is booed.
 *  - In between, the home end sings: at the other lot by name (their keeper, their best players), at the referee, or
 *    for its own side, picked for the moment (winning, losing, late on, after a goal or a foul).
 */
export class CrowdDirector {
  private danger = 0; private celebrate = 0; private hush = 0; private boo = 0;
  private t = 0; private nextChant = 18 + Math.random() * 14; private recent: string[] = [];
  private lastShot: { team: number; t: number } | null = null;
  private moment: { kind: string; t: number; agent?: Agent | null } | null = null;
  private holdT = 0; private goalChant = -1;
  private home: string; private away: string;

  constructor(private m: Match, private sink: CrowdSink, private homeSide = 0) {
    this.home = m.teams[homeSide].setup.team.id; this.away = m.teams[1 - homeSide].setup.team.id;
    m.on((e) => this.event(e));
  }

  private event(e: MatchEvent) {
    const s = this.sink, home = this.homeSide; const m = this.m;
    switch (e.type) {
      case 'goal': {
        this.lastShot = null;
        if (e.team === home) {
          s.shot('goal', 1, 0, { minGap: 0 }); s.shot('cheer', 0.55, 2.2, { minGap: 0 }); this.celebrate = 1; this.hush = 0;
          this.moment = { kind: 'goal-for', t: this.t }; this.goalChant = this.t + 12 + Math.random() * 4; this.nextChant = this.goalChant + 30;
        } else {
          s.shot('goal', 0.32, 0, { distant: true, minGap: 0 }); this.hush = 1; this.celebrate = 0;
          this.moment = { kind: 'goal-against', t: this.t }; this.nextChant = this.t + 25 + Math.random() * 15;
        }
        break;
      }
      case 'kick':
        if (e.kind === 'shoot') this.lastShot = { team: e.agent.team, t: this.t };
        break;
      case 'save':
        if (e.keeper.team === home) s.shot('applause', 0.75, 0.4); else this.ooh(0.95);
        this.lastShot = null; break;
      case 'post':
        if (this.lastShot?.team !== home && this.lastShot) s.shot('ooh', 0.35, 0, { distant: true }); else s.shot('huuu', 1);
        this.lastShot = null; break;
      case 'out':
        if (e.kind === 'goalkick' && this.lastShot && this.t - this.lastShot.t < 4) {
          if (this.lastShot.team === home) this.ooh(0.9); else { s.shot('ooh', 0.3, 0, { distant: true }); s.shot('applause', 0.35, 0.8); }
          this.lastShot = null;
        }
        // their keeper's goal kick: "ooooh... you're shit, aaah"
        if (e.kind === 'goalkick' && m.setPiece?.team !== home && Math.random() < 0.45 && !s.chanting() && this.t > 20) this.sing('goalkick');
        break;
      case 'foul': {
        const onHome = e.on.team === home;
        if (onHome) { s.shot('boo', e.card ? 1 : 0.8, 0.15); s.shot('whistles', 0.55, 0.5); this.boo = Math.max(this.boo, e.card ? 0.8 : 0.45); this.moment = { kind: 'foul-against', t: this.t, agent: e.by }; }
        else if (e.card) { s.shot('boo', 0.85, 0.3); this.boo = Math.max(this.boo, 0.6); this.moment = { kind: 'card-against', t: this.t, agent: e.by }; }
        else s.shot('foul', 0.5, 0.2);
        if (onHome && e.card) s.shot('applause', 0.4, 1.6);
        break;
      }
      case 'offside':
        if (e.agent.team !== home) { s.shot('applause', 0.3, 0.3); this.moment = { kind: 'offside', t: this.t, agent: e.agent }; if (Math.random() < 0.35 && !s.chanting()) this.sing('offside', e.agent); }
        else s.shot('boo', 0.45, 0.4);
        break;
      case 'kickoff': if (e.half === 1 || e.half === 2) s.shot('applause', 0.6, 0); break;
      case 'halftime': s.shot('applause', 0.55, 0.5); break;
      case 'fulltime': {
        const diff = m.teams[home].score - m.teams[1 - home].score;
        if (diff > 0) { s.shot('cheer', 1, 0.3); s.shot('applause', 0.8, 1); } else if (diff < 0) { s.shot('boo', 1, 0.6); this.boo = 0.8; } else s.shot('applause', 0.5, 0.5);
        break;
      }
    }
  }

  private ooh(gain: number) { this.sink.shot(Math.random() < 0.25 ? 'huuu' : 'ooh', gain); this.moment = { kind: 'miss', t: this.t }; }

  /** How dangerous it is, for each side's attack (0..1): the ball close to goal and central, more so with a man on it
   *  or a shot on its way. */
  private dangerOf(side: number): number {
    const m = this.m, b = m.ball; const at = m.teams[side].attackDir; const gx = at * m.pitch.length / 2;
    const d = Math.hypot(gx - b.x, b.z * 0.8); const near = Math.max(0, Math.min(1, (34 - d) / 24));
    const ours = b.owner ? b.owner.team === side : b.lastTouchTeam === side;
    return near * near * (ours ? 1 : 0.35) * (b.inFlightShot?.team === side ? 1.4 : 1);
  }

  update(dt: number) {
    this.t += dt; const m = this.m, s = this.sink, home = this.homeSide;
    if (m.phase === 'play' || m.phase === 'restart') {
      const dh = this.dangerOf(home), da = this.dangerOf(1 - home); const want = Math.max(dh, da * 0.6);
      this.danger += (want - this.danger) * Math.min(1, dt * (want > this.danger ? 2.5 : 0.8));
    } else this.danger += (0 - this.danger) * Math.min(1, dt);
    this.celebrate = Math.max(0, this.celebrate - dt / 14); this.hush = Math.max(0, this.hush - dt / 16);
    // time-wasting: their keeper sitting on the ball, or their restart dragging on
    const b = m.ball; const k = b.held && b.owner?.isGK && b.owner.team !== home;
    const slow = (k && m.phase === 'play') || (m.setPiece && m.setPiece.team !== home && m.phase === 'restart');
    this.holdT = slow ? this.holdT + dt : 0;
    if (this.holdT > 6) { this.boo = Math.min(0.7, this.boo + dt * 0.25); if (this.holdT > 7 && this.holdT - dt <= 7) s.shot('whistles', 0.6); }
    else this.boo = Math.max(0, this.boo - dt / 4);
    const calm = 0.8 + 0.25 * this.celebrate - 0.4 * this.hush + 0.1 * this.danger;
    const roar = Math.min(1.1, this.danger * 0.95 + this.celebrate * 0.9);
    s.setBeds(calm, roar, this.boo, 0.35);
    // after a home goal, always a song to rub it in (once the celebration's done)
    if (this.goalChant > 0 && this.t > this.goalChant && !s.chanting() && m.phase !== 'goal') {
      const diff = m.teams[home].score - m.teams[1 - home].score;
      if (this.sing(diff >= 2 && Math.random() < 0.6 ? 'easy' : 'notsinging')) this.goalChant = -1; else this.goalChant = this.t + 2;
    }
    // a chant, now and then, in a lull
    if (this.t > this.nextChant && this.danger < 0.25 && (m.phase === 'play' || m.phase === 'restart') && !s.chanting()) this.pickChant();
  }

  /** The chant for the moment: weights for each, by the score, the clock and what's just happened. */
  private pickChant() {
    const m = this.m, home = this.homeSide; const diff = m.teams[home].score - m.teams[1 - home].score; const f = m.frac;
    const mom = this.moment && this.t - this.moment.t < 25 ? this.moment.kind : null;
    const w: Record<string, number> = {
      comeon: diff < 0 ? 2.5 : diff === 0 ? 1.4 : 0.7, whoareya: f < 0.25 ? 1.6 : 0.5, shit: 1, sitdown: 0.6, offside: 1.1, wanker: 1, willy: 1,
      score: diff > 0 ? 1.6 : 0, easy: diff >= 2 ? 2.4 : 0, sneaking: diff > 0 && f > 0.8 ? 2.6 : 0,
      notsinging: mom === 'goal-for' ? 5 : 0, cheating: mom === 'foul-against' || mom === 'card-for' ? 3 : 0, referee: mom === 'card-against' ? 4 : 0,
    };
    if (mom === 'goal-against') { w.comeon = 3; w.shit = 0; w.score = 0; }
    if (mom === 'miss') w.shit = 1.8;
    // (not the last two again, and the two before that less likely)
    this.recent.forEach((id, i) => { if (w[id]) w[id] *= i < 2 ? 0 : 0.3; });
    let total = 0; const ids = Object.keys(w).filter((id) => w[id] > 0 && this.sink.chants[id]); for (const id of ids) total += w[id];
    let u = Math.random() * total; let id = ids[0];
    for (const c of ids) { u -= w[c]; if (u <= 0) { id = c; break; } }
    const target = this.moment && this.t - this.moment.t < 25 ? this.moment.agent ?? null : null;
    this.sing(id, target && target.team !== home ? target : null);
    this.nextChant = this.t + 32 + Math.random() * 40;
  }

  /** Sing one: about a player (the one given, else one of the opposition the crowd knows by name who's on). */
  sing(id: string, who: Agent | null = null): boolean {
    const c = this.sink.chants[id]; if (!c) return false;
    const needsPlayer = c.slots.some((s) => s.slot !== 'T2');
    const needsTeam = c.slots.some((s) => s.slot === 'T2' && !s.own), needsOwn = c.slots.some((s) => s.slot === 'T2' && s.own);
    if ((needsTeam && !this.sink.hasTeam(this.away)) || (needsOwn && !this.sink.hasTeam(this.home))) return false;
    let player: string | undefined;
    if (needsPlayer) {
      const on = this.m.teams[1 - this.homeSide].agents.filter((a) => !a.sentOff && this.sink.hasPlayer(this.away, a.card.id));
      const pick = who && on.includes(who) ? who : id === 'goalkick' ? on.find((a) => a.isGK) : on[Math.floor(Math.random() * on.length)];
      if (!pick) return false; player = pick.card.id;
    }
    if (id === 'goalkick' && !needsPlayer && !this.m.teams[1 - this.homeSide].agents.some((a) => a.isGK)) return false;
    this.recent = [id, ...this.recent.filter((r) => r !== id)].slice(0, 4);
    void this.sink.chant(id, { teamId: this.away, own: this.home, player });
    return true;
  }
}
