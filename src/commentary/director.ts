import type { Match, MatchEvent } from '../game/match';
import type { Agent } from '../game/player';

/** The two voices: L calls the play (the lead), C is the co-commentator who reads the game. */
export type Who = 'L' | 'C';
/** How a line comes in after the one before it (written into lines.txt for the exchanges): `gap` seconds after it
 *  ends (negative: over its last moments, the way a reply comes without missing a beat), or `cut` in that fraction of
 *  the way through it, the first voice giving way. */
export type Cue = { gap: number } | { cut: number };
/** One clip in a sprite: which file, byte offset and length, seconds. */
export interface Clip { who: Who; file: string; o: number; n: number; d: number; cue?: Cue }
/** One utterance: clips one after another, each `gap` seconds after the one before ends (negative: overlapping it);
 *  `cut`: this one cuts in, and the one before fades out under it. */
export interface Part { clip: Clip; gap: number; cut?: boolean }
/** How a player's name is said: in passing as he gets the ball (the voice carrying on), called out (the scorer), or
 *  leading straight into what he does ("Zimmermann... shoots!"). */
export type NameForm = 'passing' | 'call' | 'lead';

/** When each part of an utterance starts, and when the whole of it ends (seconds from its start). */
export function timeline(parts: Part[]): { start: number[]; end: number } {
  const start: number[] = [];
  parts.forEach((p, i) => start.push(i === 0 ? 0 : Math.max(0, start[i - 1] + parts[i - 1].clip.d + p.gap)));
  // (a part cut in on stops where the cut comes, after its fade)
  const end = Math.max(...parts.map((p, i) => parts[i + 1]?.cut ? Math.min(start[i] + p.clip.d, start[i + 1] + CUT_FADE) : start[i] + p.clip.d));
  return { start, end };
}
/** How long a voice that's cut in on takes to fade away (seconds). */
export const CUT_FADE = 0.15;
/** The gap before a part, by its cue: a cut is turned into the (negative) gap that starts it that far into the last. */
function cued(prev: Clip, cue: Cue): { gap: number; cut?: boolean } {
  return 'cut' in cue ? { gap: -(1 - cue.cut) * prev.d, cut: true } : { gap: cue.gap };
}

/** What the director can say: the line bank, and the names of the players and teams on the pitch. */
export interface Bank {
  lines(cat: string): Clip[];
  name(a: Agent, form: NameForm): Clip | null;
  team(teamId: string, as: 'home' | 'away'): Clip | null;
}
/** Plays utterances. The director keeps its own timeline from the clip lengths, so this only has to make sound. */
export interface Voice { play(parts: Part[]): void; stop(): void }

interface Item { parts: Part[]; prio: number; at: number; until: number; group?: string; jump: number }

/** The most a reaction comes in over the end of what the other voice is saying (seconds). */
const OVERLAP = 0.25;
/** Priorities: what may cut in on what. A goal (5) stops anything; the run of play (1) waits for silence. */
const P = { name: 1, minor: 2, colour: 2.6, lull: 0.8, setpiece: 3, chance: 4, big: 4.5, goal: 5 };

/**
 * The commentary box. It hears the match's events, and watches the play (who's on the ball, breaks, the clock),
 * and decides who says what and when: the lead calls the action as it happens (dropping a call if the moment has
 * passed), the co-commentator follows up on the bigger moments and fills the lulls with the lead, and nothing is
 * said twice in a row. They talk like two people in a booth: one picks up quickly from the other, the co-commentator
 * often coming in over the end of the lead's call, and in the exchanges they hand over, finish each other's sentences
 * and cut in. A voice never talks over itself; a bigger moment cuts in on a smaller.
 */
export class CommentaryDirector {
  private t = 0;
  /** The box is talking until then (director time). */
  private busyUntil = 0; private lastWho: Who = 'L'; private currentPrio = 0;
  private queue: Item[] = [];
  private recent = new Map<string, number[]>();
  /** Which category (and which of its lines) a picked clip is, so it's remembered when it's actually said. */
  private origin = new Map<Clip, [string, number]>();
  private cool = new Map<string, number>();
  private lastSpoke = 0; private lastLine = 0; private lastExchange = -30;
  private usedExchanges = new Set<string>();
  private lastOwner: Agent | null = null; private named = new Map<Agent, number>();
  private poss: { team: number; x0: number; t0: number; broke: boolean } | null = null;
  private lastShot: { team: number; t: number } | null = null;
  private lastPenalty = -99; private lastSave = -99;
  private goalsBy = new Map<Agent, number>();
  private kickoffs = 0; private lateSaid = false; private restartDue = false; private restartPending = false; private inReplay = false; private introAt = -1;
  private off: (() => void) | null;

  constructor(private m: Match, private bank: Bank, private voice: Voice, private rand: () => number = Math.random) {
    this.off = m.on((e) => this.hear(e));
  }
  dispose() { this.off?.(); this.off = null; this.voice.stop(); this.queue = []; }

  /** Is anything being said (or about to be)? */
  get talking() { return this.t < this.busyUntil; }

  /* ------------------------------------------------ the timeline ------------------------------------------------ */
  update(dt: number) {
    this.t += dt;
    if (!this.inReplay) this.watch();
    if (this.t < this.busyUntil - OVERLAP) return;
    this.queue = this.queue.filter((q) => q.until >= this.t);
    // the most important thing waiting whose moment has come (ties: first in), when its turn comes
    let best: Item | null = null;
    for (const q of this.queue) if (q.at <= this.t && (!best || q.prio > best.prio)) best = q;
    if (!best) return;
    if (this.t < this.busyUntil + (best.prio >= P.goal ? 0 : this.turn(best))) return;
    this.queue.splice(this.queue.indexOf(best), 1);
    this.start(best);
  }
  /** How soon after the last voice stops the next comes in (negative: over its end). The same voice takes a breath;
   *  the other picks up quickly, as people talking do (a tenth to a third of a second), and a reaction from the
   *  co-commentator to what the lead has just called often comes in over its last moment. */
  private turn(q: Item) {
    if (q.parts[0].clip.who === this.lastWho) return 0.18 + q.jump * 0.14;
    const reaction = q.parts[0].clip.who === 'C' && q.prio >= P.colour && q.prio < P.chance && this.currentPrio >= P.minor;
    return reaction ? -OVERLAP + q.jump * 0.35 : 0.1 + q.jump * 0.22;
  }
  private start(q: Item) {
    this.voice.play(q.parts);
    for (const p of q.parts) { const o = this.origin.get(p.clip); if (o) this.heard(...o); }
    const len = timeline(q.parts).end;
    this.busyUntil = this.t + len; this.lastSpoke = this.busyUntil; this.currentPrio = q.prio;
    if (q.prio > P.name) this.lastLine = this.busyUntil; // (a passing name isn't talk: the lulls are judged without them)
    this.lastWho = q.parts[q.parts.length - 1].clip.who;
  }
  /** Queue an utterance: said from `delay` seconds on, dropped if it hasn't started within `fresh` seconds. A big
   *  enough moment cuts off whatever is being said. */
  private say(parts: (Clip | null)[], prio: number, fresh: number, delay = 0, group?: string) {
    const clips = parts.filter((c): c is Clip => !!c); if (!clips.length) return false;
    // within an utterance: a line's own cue, else the same voice runs straight on (a name into what he does), and
    // the other voice picks up after a quick beat
    const ps: Part[] = clips.map((clip, i) => i === 0 ? { clip, gap: 0 }
      : clip.cue ? { clip, ...cued(clips[i - 1], clip.cue) }
      : { clip, gap: clips[i - 1].who === clip.who ? 0.03 : 0.1 + this.rand() * 0.2 });
    const at = this.t + delay;
    this.queue.push({ parts: ps, prio, at, until: at + fresh, group, jump: this.rand() });
    // (cut in, unless what's being said is about to finish anyway)
    if (prio >= P.chance && this.busyUntil - this.t > 0.4 && this.currentPrio < prio && delay === 0) { this.voice.stop(); this.busyUntil = this.t; }
    return true;
  }
  /** A line from a category: not one of the last few said from it, nor one already waiting to be said. (Lines are
   *  remembered when they're said, not when they're picked: a pick can be dropped, its moment passed, and the lines
   *  never heard mustn't push the one last heard out of the memory.) */
  private pick(cat: string): Clip | null {
    const all = this.bank.lines(cat); if (!all.length) return null;
    const rec = this.recent.get(cat) ?? []; const queued = new Set(this.queue.flatMap((q) => q.parts.map((p) => p.clip)));
    const idx = all.map((_, i) => i); let free = idx.filter((i) => !rec.includes(i) && !queued.has(all[i]));
    if (!free.length) free = idx.filter((i) => !rec.includes(i));
    const i = free[Math.floor(this.rand() * free.length)] ?? 0;
    this.origin.set(all[i], [cat, i]);
    return all[i];
  }
  private heard(cat: string, i: number) {
    const all = this.bank.lines(cat); const rec = (this.recent.get(cat) ?? []).filter((j) => j !== i); const keep = Math.min(all.length - 1, 3);
    rec.push(i); while (rec.length > keep) rec.shift(); this.recent.set(cat, rec);
  }
  /** Not more often than every `sec` seconds (true: go ahead, and start the clock again). */
  private ready(key: string, sec: number) {
    if ((this.cool.get(key) ?? -99) > this.t) return false;
    this.cool.set(key, this.t + sec); return true;
  }
  private chance(p: number) { return this.rand() < p; }
  private clearBelow(prio: number) { this.queue = this.queue.filter((q) => q.prio >= prio); }

  /* ------------------------------------------- what the match tells us ------------------------------------------- */
  private hear(e: MatchEvent) {
    const m = this.m;
    switch (e.type) {
      case 'kick': {
        if (e.kind === 'shoot') {
          this.lastShot = { team: e.agent.team, t: this.t };
          if (this.t - this.lastPenalty < 15) break; // (the penalty has its own build-up)
          const name = this.chance(0.7) ? this.bank.name(e.agent, 'lead') : null;
          this.say(name ? [name, this.pick('shot.tail')] : [this.pick('shot')], P.chance, 0.35);
        } else if (e.kind === 'through') { if (this.chance(0.35) && this.ready('through', 6)) this.say([this.pick('pass.through')], P.minor, 0.5); }
        else if (e.kind === 'lob') {
          const a = e.agent; const attackX = m.teams[a.team].attackDir * a.pos.x; const wide = Math.abs(a.pos.z) > m.pitch.width / 2 - 14;
          if (wide && attackX > m.pitch.length * 0.18) { if (this.chance(0.6) && this.ready('cross', 5)) this.say([this.pick('cross')], P.minor, 0.5); }
          else if (this.chance(0.15) && this.ready('lob', 10)) this.say([this.pick('pass.lob')], P.minor, 0.5);
        } else if (e.kind === 'pass' && this.chance(0.05) && this.ready('pass', 15)) this.say([this.pick('pass.good')], P.name, 0.6);
        break;
      }
      case 'header': {
        const a = e.agent; const goalX = m.teams[a.team].attackDir * m.pitch.length / 2;
        if (Math.abs(goalX - a.pos.x) < 22 && Math.abs(a.pos.z) < 16) {
          this.lastShot = { team: a.team, t: this.t };
          const name = this.chance(0.6) ? this.bank.name(a, 'lead') : null;
          this.say(name ? [name, this.pick('header.tail')] : [this.pick('header')], P.chance - 0.2, 0.4);
        }
        break;
      }
      case 'save': {
        this.lastShot = null; this.lastSave = this.t;
        if (this.t - this.lastPenalty < 15 && !m.shootout) { this.say([this.pick('penalty.saved')], P.big, 1); this.lastPenalty = -99; break; }
        if (m.shootout) break;
        this.say([this.pick(e.caught ? 'save.catch' : 'save.parry')], P.chance + 0.1, 0.9);
        if (this.chance(e.caught ? 0.35 : 0.6) && this.ready('colour.save', 20)) this.say([this.pick('save.colour')], P.colour, 4, 0.3);
        break;
      }
      case 'post':
        this.lastShot = null;
        this.say([this.pick(e.bar ? 'bar' : 'post')], P.chance + 0.2, 0.8);
        if (this.chance(0.65)) this.say([this.pick('post.colour')], P.colour, 4, 0.3);
        break;
      case 'out':
        if (e.kind === 'goalkick' && this.lastShot && this.t - this.lastShot.t < 4) {
          const pen = this.t - this.lastPenalty < 15;
          this.say([this.pick(pen ? 'penalty.missed' : 'miss')], P.chance, 1);
          if (!pen && this.chance(0.45) && this.ready('colour.miss', 25)) this.say([this.pick('miss.colour')], P.colour, 4, 0.3);
          this.cool.set('goalkick', this.t + 8);
        }
        this.lastShot = null;
        break;
      case 'setpiece': {
        if (e.kind === 'corner') { if (this.chance(0.7)) this.say([this.pick('corner')], P.minor, 2, 0.3); if (this.chance(0.25) && this.ready('colour.corner', 60)) this.say([this.pick('corner.colour')], P.minor, 4, 0.5); }
        else if (e.kind === 'goalkick') { if (this.chance(0.15) && this.ready('goalkick', 8)) this.say([this.pick('goalkick')], P.name, 1.5, 0.4); }
        else if (e.kind === 'throw') { if (!m.pitch.futsal && this.chance(0.05) && this.ready('throw', 30)) this.say([this.pick('throw')], P.name, 1.2, 0.3); }
        else if (e.kind === 'freekick') {
          const sp = m.setPiece; const goalX = m.teams[e.team].attackDir * m.pitch.length / 2;
          if (sp && Math.hypot(goalX - sp.pos.x, sp.pos.z) < 32) {
            this.say([this.pick('freekick')], P.setpiece, 3, 0.6);
            if (this.chance(0.5)) this.say([this.pick('freekick.colour')], P.colour, 5, 0.8);
          }
        } else if (e.kind === 'penalty' && !m.shootout) { this.lastPenalty = this.t; this.say([this.pick('penalty.step')], P.setpiece, 6, 2.4); }
        break;
      }
      case 'advantage': if (this.chance(0.9)) this.say([this.pick('advantage')], P.setpiece, 1); break;
      case 'foul': {
        if (e.advantage) { if (e.card) this.say([this.pick(e.card === 'red' ? (e.secondYellow ? 'card.second' : 'card.red') : 'card.yellow')], P.chance, 3, 0.4); break; } // (booked after the advantage was played)
        if (e.penalty) { this.clearBelow(P.big); this.say([this.pick('penalty')], P.big, 1.2); }
        if (e.card) {
          const cat = e.card === 'red' ? (e.secondYellow ? 'card.second' : 'card.red') : 'card.yellow';
          this.say([this.pick(cat)], P.chance, 3, e.penalty ? 0 : 0.4);
          if (this.chance(0.6)) this.say([this.pick(e.card === 'red' ? 'card.red.colour' : 'card.yellow.colour')], P.colour + 0.2, 5, 0.6);
        } else if (e.penalty) { if (this.chance(0.7)) this.say([this.pick('penalty.colour')], P.colour + 0.2, 5, 0.3); }
        else {
          if (this.chance(0.45)) this.say([this.pick('foul')], P.minor, 1);
          if (this.chance(0.25) && this.ready('colour.foul', 30)) this.say([this.pick('foul.colour')], P.colour, 4, 0.3);
        }
        break;
      }
      case 'offside':
        if (this.chance(0.85)) this.say([this.pick('offside')], P.setpiece, 1.5);
        if (this.chance(0.25) && this.ready('colour.offside', 60)) this.say([this.pick('offside.colour')], P.colour, 4, 0.3);
        break;
      case 'skill':
        if (this.chance(0.3) && this.ready('skill', 20)) {
          this.say([this.pick('skill')], P.minor + 0.3, 0.7);
          if (this.chance(0.35) && this.ready('colour.skill', 45)) this.say([this.pick('skill.colour')], P.colour, 4, 0.3);
        }
        break;
      case 'tackle':
        if (e.success && this.chance(0.35) && this.ready('tackle', 6)) {
          this.say([this.pick('tackle')], P.minor, 0.6);
          if (this.chance(0.12) && this.ready('colour.tackle', 60)) this.say([this.pick('tackle.colour')], P.colour, 4, 0.3);
        }
        break;
      case 'goal': this.goal(e); break;
      case 'kickoff': {
        this.kickoffs++; this.poss = null; this.lastOwner = null;
        // (after a goal: the replay usually runs first, and the restart is called when it's over - see replayEnd)
        if (this.restartDue) { this.restartDue = false; this.restartPending = true; if (!this.inReplay) this.restart(); }
        else if (this.kickoffs === 1) { if (!this.talking && !this.queue.length) this.say([this.pick('kickoff.first')], P.setpiece + 0.5, 2, 0.4); }
        else if (e.half === 2) this.say([this.pick('kickoff.second')], P.setpiece + 0.5, 3, 0.4);
        else if (e.half >= 3) this.say([this.pick('kickoff.extra')], P.setpiece + 0.5, 3, 0.4);
        break;
      }
      case 'halftime': {
        this.say([this.pick('halftime')], P.big, 3);
        const [h, a] = [m.teams[0].score, m.teams[1].score];
        this.say([this.pick(`halftime.colour.${h + a === 0 ? 'goalless' : h === a ? 'level' : h > a ? 'home' : 'away'}`) ?? this.pick('halftime.colour.any')], P.colour + 1, 8, 0.4);
        break;
      }
      case 'fulltime': {
        this.clearBelow(P.big); this.say([this.pick('fulltime')], P.big + 0.3, 3);
        const [h, a] = [m.teams[0].score, m.teams[1].score];
        if (!m.shootout) this.say([this.pick(Math.abs(h - a) >= 3 && this.chance(0.5) ? 'fulltime.colour.rout' : `fulltime.colour.${h === a ? 'draw' : h > a ? 'home' : 'away'}`)], P.big, 10, 0.5);
        break;
      }
      case 'addedTime': this.say([this.pick(`added.${Math.max(1, Math.min(6, Math.round(e.minutes)))}`)], P.setpiece, 6, 0.5); break;
      case 'extratime': this.say([this.pick('extratime')], P.big, 4); break;
      case 'shootout': this.say([this.pick('shootout')], P.big, 4); break;
      case 'shootoutKick':
        this.say([this.pick(e.scored ? 'shootout.scored' : this.t - this.lastSave < 2 ? 'shootout.saved' : 'shootout.missed')], P.chance, 1.5);
        break;
      case 'shootoutEnd': this.clearBelow(P.big); this.say([this.pick('shootout.end')], P.goal, 3, 0.3); break;
    }
  }

  private goal(e: Extract<MatchEvent, { type: 'goal' }>) {
    const m = this.m; this.queue = []; this.lastShot = null;
    if (this.talking) { this.voice.stop(); this.busyUntil = this.t; }
    const s = m.teams[e.team].score, o = m.teams[1 - e.team].score;
    if (m.shootout) return;
    if (e.ownGoal) {
      this.say([this.pick('goal.own')], P.goal, 2);
      this.say([this.pick('goal.own.colour')], P.big, 8, 0.4);
    } else {
      const sc = e.scorer; const n = sc ? (this.goalsBy.get(sc) ?? 0) + 1 : 0; if (sc) this.goalsBy.set(sc, n);
      this.say([this.pick('goal.call'), sc ? this.bank.name(sc, 'call') : null], P.goal, 2);
      const pen = this.t - this.lastPenalty < 15; this.lastPenalty = -99;
      const late = m.frac > 0.9 && (m.half >= 2);
      const ctx = n === 3 ? 'goal.hattrick' : pen ? 'goal.penalty' : late && s - o === 1 ? 'goal.late' : s === o ? 'goal.level'
        : s + o === 1 ? 'goal.opener' : s - o === 1 && o > 0 ? 'goal.lead' : s < o ? 'goal.back' : s - o >= 2 ? 'goal.extend' : n === 2 && this.chance(0.6) ? 'goal.brace' : null;
      if (ctx) this.say([this.pick(ctx)], P.goal - 0.1, 6, 0.15);
      this.say([this.pick('goal.colour')], P.big, 9, 0.5);
    }
    this.restartDue = true;
  }

  /* ------------------------------------------- what we see on the pitch ------------------------------------------ */
  private watch() {
    const m = this.m;
    if (m.phase !== 'play') { this.lastOwner = m.ball.owner; return; }
    const own = m.ball.owner;
    if (own && own !== this.lastOwner) {
      // a new possession: where it started, to spot a break
      if (!this.poss || this.poss.team !== own.team) this.poss = { team: own.team, x0: own.pos.x * m.teams[own.team].attackDir, t0: this.t, broke: false };
      // name the man on the ball, now and then, when there's a gap in the talk (more as it gets near goal)
      const attackX = m.teams[own.team].attackDir * own.pos.x;
      const quiet = !this.talking && this.t - this.lastSpoke > 0.7 && !this.queue.some((q) => q.at <= this.t + 0.3);
      if (quiet && !own.isGK && this.t - (this.named.get(own) ?? -99) > 7 && this.chance(attackX > m.pitch.length * 0.15 ? 0.6 : 0.35)) {
        if (this.say([this.bank.name(own, 'passing')], P.name, 0.45)) this.named.set(own, this.t);
      }
    }
    this.lastOwner = own;
    // a break: the ball carried or played 15 m+ forward within a few seconds of winning it, into their half
    const p = this.poss;
    if (p && !p.broke && own && own.team === p.team && this.t - p.t0 < 4) {
      const x = own.pos.x * m.teams[p.team].attackDir;
      if (x - p.x0 > 15 && x > 0 && this.ready('break', 25)) {
        p.broke = true;
        if (this.chance(0.6) && this.say([this.pick('break')], P.minor + 0.3, 0.6) && this.chance(0.3) && this.ready('colour.break', 60)) this.say([this.pick('break.colour')], P.colour, 3, 0.3);
      }
    }
    if (!this.lateSaid && m.half >= 2 && !m.shootout && m.frac > 0.88 && Math.abs(m.teams[0].score - m.teams[1].score) <= 1) {
      this.lateSaid = true; this.say([this.pick('late')], P.minor, 3);
    }
    // the lulls: the two of them talking about the game
    // (futsal never stops for long: a shorter lull will do there, or the two would hardly talk to each other)
    const fut = this.m.pitch.futsal;
    if (!this.talking && !this.queue.length && this.t - this.lastSpoke > 0.8 && this.t - this.lastLine > (fut ? 6 + this.rand() * 5 : 11 + this.rand() * 8) && this.t - this.lastExchange > (fut ? 20 : 26)) this.exchange();
  }

  private exchange() {
    const m = this.m; const [h, a] = [m.teams[0].score, m.teams[1].score];
    const tags = [m.half === 1 && m.frac < 0.15 ? 'early' : null, m.half >= 2 && m.frac > 0.8 ? 'late' : null,
      h + a === 0 && m.frac > 0.2 ? 'goalless' : null, h === a && h > 0 ? 'level' : null, h !== a ? 'leading' : null, 'general'].filter(Boolean) as string[];
    for (const tag of tags) {
      let groups = this.exchangeGroups(tag).filter((g) => !this.usedExchanges.has(g));
      if (!groups.length && tag === 'general') { for (const g of this.exchangeGroups(tag)) this.usedExchanges.delete(g); groups = this.exchangeGroups(tag); }
      if (!groups.length) continue;
      const g = groups[Math.floor(this.rand() * groups.length)]; this.usedExchanges.add(g);
      this.lastExchange = this.t;
      this.say(this.bank.lines(g), P.lull, 2, 0, 'exchange');
      return;
    }
  }
  private exchangeGroups(tag: string) { const out: string[] = []; for (let i = 1; i < 20; i++) if (this.bank.lines(`x.${tag}.${i}`).length) out.push(`x.${tag}.${i}`); return out; }

  /* ---------------------------------------------- from the screen ---------------------------------------------- */
  /** The match is about to start: the welcome (the two of them saying who they are), the two teams, and the
   *  co-commentator's view of it. */
  intro(homeId: string | null, awayId: string | null, futsal: boolean) {
    if (this.introAt >= 0) return; this.introAt = this.t;
    // usually the two of them introduce themselves (by name: Neil Fairbank and Callum Hale), then the lead names the
    // teams; otherwise the lead's own welcome
    const intros = this.exchangeGroups('intro');
    if (intros.length && this.chance(0.85)) {
      const g = intros[Math.floor(this.rand() * intros.length)];
      const teams = homeId && awayId ? [this.pick('intro.match'), this.bank.team(homeId, 'home'), this.bank.team(awayId, 'away')] : [];
      this.say([...this.bank.lines(g), ...teams, ...(futsal ? [this.pick('intro.futsal')] : teams.length ? [] : [this.pick('intro.after')])], P.setpiece + 0.6, 6);
      this.say([this.pick('intro.colour')], P.setpiece + 0.5, 14, 0.2);
      return;
    }
    this.say([this.pick('intro.open'), ...(homeId && awayId ? [this.bank.team(homeId, 'home'), this.bank.team(awayId, 'away')] : [])], P.setpiece + 0.6, 6);
    this.say([this.pick(futsal ? 'intro.futsal' : 'intro.after')], P.setpiece + 0.6, 8);
    this.say([this.pick('intro.colour')], P.setpiece + 0.5, 10, 0.2);
  }
  /** The instant replay: the lead hands over, and the co-commentator talks you through it. */
  replay() {
    // (whatever's being said finishes: the replay starts on the pictures, the talk follows)
    this.inReplay = true; if (this.queue.some((q) => q.group === 'restart')) this.restartPending = true; this.queue = [];
    if (this.chance(0.6)) this.say([this.pick('replay')], P.setpiece + 0.1, 4, 0.3);
    this.say([this.pick('replay.colour')], P.setpiece, 6, 0.4);
  }
  replayEnd() {
    this.inReplay = false; if (this.talking && this.currentPrio <= P.setpiece) { this.voice.stop(); this.busyUntil = this.t; }
    this.queue = [];
    if (this.restartPending) this.restart();
  }
  /** Back to the centre circle after a goal: the score, and (sometimes) the restart. */
  private restart() {
    this.restartPending = false; const [h, a] = [this.m.teams[0].score, this.m.teams[1].score];
    if (this.m.shootout) return;
    this.say([this.pick(h === a ? `score.${h}-${a}` : `score.${Math.max(h, a)}-${Math.min(h, a)}.${h > a ? 'h' : 'a'}`)], P.setpiece, 4, 0.3, 'restart');
    if (this.chance(0.35)) this.say([this.pick('kickoff.restart')], P.minor, 4, 0.4, 'restart');
  }
  /** Paused or leaving: silence now (what was waiting is dropped). */
  hush() { this.voice.stop(); this.busyUntil = this.t; this.queue = []; }
}
