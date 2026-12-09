import type { Currency, GameSession, PickOneRound } from '@rollerz/types';
import type { RagencyApi } from '@rollerz/ragency';
import { formatAmount } from '@rollerz/framework';
import { ENGINE_OPTIONS, PRESET, RoundDataError, optionsOfPreset, quote, readOutcome, validOptions, winAmount, type PickOneOption, type Price, type Standing } from '@shared/pickone';
import type { GameMode } from '@shared/types';

/** The game's one door to the platform: the session, the balance and every round.
 *
 *  All the money and all the maths are the platform's. A round is: play (the amount is taken and the engine answers
 *  yes or no), the match is played out to that answer, the game reports what it showed, and collect pays the win.
 *  Nothing here decides a result or moves a balance by itself, and there is no fallback that could: without the
 *  platform there is no round.
 *
 *  The SDK and Ragency are handed in (they are globals from script tags in the page), so the whole flow runs under the
 *  tests against a stand-in. */

/** The parts of `window.RollerzSDK` the game uses. */
export type Sdk = Pick<typeof RollerzSDK, 'init' | 'openGame' | 'setPreset' | 'getPlayAmounts' | 'play' | 'collect' | 'getCheats' | 'getPlayer' | 'getSessionContext' | 'log' | 'Engines'>;

export type Status = 'idle' | 'connecting' | 'ready' | 'ended' | 'failed';
/** Why a call didn't go through, in terms of what the player can do about it. */
export type Trouble =
  | 'ended'        // the session is over: back to the lobby (or relaunch)
  | 'blocked'      // not available from here: nothing to retry
  | 'elsewhere'    // the game is open in another window
  | 'reload'       // the platform can't say what the last call did: reload, the round is recovered on open
  | 'connection'   // didn't reach the platform: safe to try again
  | 'busy'         // another call is still running: try again in a moment
  | 'unavailable'  // the platform, the engine or its preset isn't there
  | 'funds'        // not enough balance for that amount
  | 'invalid';     // the game was asked for something that isn't on offer, or was handed something it can't vouch for

export class RoundError extends Error {
  lobbyUrl?: string; exitTarget?: 'self' | 'parent'; code?: string;
  constructor(public trouble: Trouble, message: string) { super(message); this.name = 'RoundError'; }
}

const SESSION_END = ['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING'];
const TROUBLE_OF: Record<string, Trouble> = {
  BLOCKED_TERRITORY: 'blocked', LAUNCH_KEY_IN_USE: 'elsewhere', RECOVER_REQUIRED: 'reload', CLIENT_TIMEOUT: 'reload',
  BRIDGE_READY_TIMEOUT: 'connection', BRIDGE_NOT_READY: 'connection', OPEN_TIMEOUT: 'connection', PLAY_IN_PROGRESS: 'busy',
  ENGINE_NOT_AVAILABLE: 'unavailable', ROUND_OPEN: 'reload',
};
const HINT: Partial<Record<Trouble, string>> = {
  ended: 'Your session has ended.',
  reload: 'Please reload the game. If a round was in play it is settled when the game opens again.',
  elsewhere: 'The game is already open in another window: keep playing there.',
  connection: 'Could not reach the game platform. Check your connection and try again.',
  busy: 'One moment: the last request is still being answered.',
};

/** A round between its play and its collect. */
export interface OpenRound {
  roundId: string;
  mode: GameMode;
  /** The amount played, in minor units. */
  stake: number;
  /** The price it was played at (the odds are the round's own, from the engine). */
  price: Price;
  /** The engine's answer. The match is played out to it; the player sees it as the match unfolds. */
  hit: boolean;
  /** What the platform says the round pays (collect pays it). */
  win: number;
  /** What a win is worth by the game's own sum: the figure the game shows. */
  toWin: number;
  /** Set once the result has been reported as played out (a retried collect doesn't report it twice). */
  reported: boolean;
  /** The last win the game told Ragency it was showing. */
  shown: number | null;
}

export interface Settlement {
  roundId: string; mode: GameMode; stake: number; odds: number;
  /** What the round paid. */
  paid: number;
  /** What the game showed for it, from its own state. */
  shownWin: number;
  /** Whether the two agree (they always should; a round where they don't is logged and flagged). */
  consistent: boolean;
  balance: number;
}

export interface RoundsHooks {
  /** Balance, status or session changed. */
  onChange?: () => void;
  /** The platform muted or unmuted the game. */
  onMute?: (muted: boolean) => void;
  /** The session is over (the platform closed the game, or it expired). */
  onEnded?: (e: RoundError) => void;
  /** Console logging of the SDK and of Ragency (development only). */
  debug?: boolean;
}

export class Rounds {
  status: Status = 'idle';
  session: GameSession | null = null;
  /** The balance as the platform last reported it, in minor units. */
  balance = 0;
  currency: Currency | null = null;
  /** The preset's options: what each standing is offered at. */
  options: PickOneOption[] = [];
  open: OpenRound | null = null;
  /** Why the session ended, once it has. */
  ended: RoundError | null = null;
  /** Why the last attempt to connect failed (cleared when one succeeds). */
  failure: RoundError | null = null;
  /** A round found unfinished when the game opened (a reload mid-match), settled there and then. */
  recovered: { roundId: string; paid: number | null } | null = null;
  /** Test outcomes per choice, where the server offers them (never in production). */
  cheats: Record<string, string[]> | null = null;
  /** Rounds settled on this page, for the round index on the score event. */
  private count = 0;
  private inited = false;
  private connecting: Promise<void> | null = null;
  private playing = false;
  private settling: Promise<Settlement> | null = null;

  constructor(private sdk: Sdk | null | undefined, private ragency: RagencyApi | null | undefined, private hooks: RoundsHooks = {}) {}

  get demo() { return this.session?.mode === 'demo'; }
  get ready() { return this.status === 'ready'; }

  /** An amount in minor units, as text in the session's own format. */
  money(amount: number): string { return this.currency ? formatAmount(amount, this.currency) : '…'; }

  /* ------------------------------ the session ------------------------------ */

  /** Start the SDK and open the session. Safe to call again after a failure; calls made while one is running share it. */
  connect(): Promise<void> {
    if (this.status === 'ready') return Promise.resolve();
    if (this.ended) return Promise.reject(this.ended);
    if (!this.connecting) {
      this.set('connecting');
      this.connecting = this.doConnect().then(() => { this.failure = null; this.set('ready'); }, (e) => { const err = this.wrap(e); this.failure = err; if (!this.ended) this.set('failed'); throw err; }).finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  private async doConnect() {
    const sdk = this.sdk;
    if (!sdk) throw new RoundError('unavailable', 'The game platform did not load. Check your connection and reload the game.');
    if (!this.inited) {
      await sdk.init({
        engineId: sdk.Engines.PICK_ONE,
        enableLogging: !!this.hooks.debug,
        platformEvents: {
          MUTE_CHANGED: (msg: any) => { try { this.hooks.onMute?.(!!msg?.payload?.muted); } catch { /* the game's own handler */ } },
          // (the SDK has already closed the session by the time this runs)
          GAME_CLOSE_REQUESTED: () => this.end(new RoundError('ended', 'The game was closed.')),
        },
      });
      this.inited = true;
      if (this.hooks.debug) this.ragency?.setLogging(true);
    }
    const session = await sdk.openGame();
    this.session = session; this.currency = session.currency; this.balance = session.balance;
    // A round left open by a reload: the result was fixed when it was played, so it is settled before anything else
    // (a new play, or a change of preset, is refused while one is open).
    if (session.resume?.roundId) {
      const got = await sdk.collect<PickOneRound>(session.resume.roundId);
      this.balance = got.balance;
      this.recovered = { roundId: session.resume.roundId, paid: got.result ? got.result.totalWinAmount : null };
      sdk.log('info', 'round_recovered', { round_id: session.resume.roundId, win_amount: got.result?.totalWinAmount ?? -1 });
    }
    if (!session.presets || !(PRESET in session.presets)) throw new RoundError('unavailable', 'This game\'s odds are not available on the platform right now.');
    if (session.preset !== PRESET) { await sdk.setPreset(PRESET); session.preset = PRESET; }
    const options = optionsOfPreset(session.presets[PRESET]);
    if (!options || options.length !== ENGINE_OPTIONS || !validOptions(options)) throw new RoundError('unavailable', 'This game\'s odds could not be read from the platform.');
    this.options = options;
    for (let i = 0; i < ENGINE_OPTIONS; i++) if (!(session.choices ?? []).some((c) => c.choice === `option${i + 1}` && c.playAmounts.length > 0)) throw new RoundError('unavailable', 'This game has nothing to play on the platform right now.');
    // Test outcomes, where the server has them (development and testing only): asked for only in a debug run.
    if (this.hooks.debug) { try { this.cheats = (await sdk.getCheats()).cheats; } catch { this.cheats = null; } }
  }

  /** The amounts on offer, in minor units (the same for every price). */
  amounts(): number[] { try { return this.sdk && this.session ? this.sdk.getPlayAmounts({ choice: 'option1' }) : []; } catch { return []; } }
  defaultAmount(): number { const a = this.amounts(); const d = this.session?.choices?.find((c) => c.choice === 'option1')?.defaultPlayAmount; return d !== undefined && a.includes(d) ? d : a[0] ?? 0; }
  /** The price your side is offered at, or null before the session is open. */
  price(standing: Standing): Price | null { return this.options.length ? quote(this.options, standing) : null; }
  /** The engine's return to player for the preset in play, as the platform publishes it. */
  get rtp(): number | null { const r = (this.session?.presets?.[PRESET] as { rtp?: unknown } | undefined)?.rtp; return typeof r === 'number' ? r : null; }

  /** Ask the platform for the balance again (coming back to the tab). Never throws. */
  async refresh(): Promise<void> {
    if (!this.ready || !this.sdk || this.playing || this.settling) return;
    try { const p = await this.sdk.getPlayer(); if (!this.playing && !this.settling) { this.balance = p.balance; this.changed(); } } catch (e) { this.wrap(e); }
  }

  /* ------------------------------ a round ------------------------------ */

  /** Play a round: the amount is taken and the engine answers. Resolves with the open round; the match is then played
   *  out to its answer and the round ended with `settle`. `cheat` is a test outcome (development only). */
  async play(mode: GameMode, stake: number, standing: Standing, cheat?: string): Promise<OpenRound> {
    const sdk = this.guard();
    if (this.playing || this.settling) throw new RoundError('busy', HINT.busy!);
    this.playing = true;
    try {
      // One round at a time: anything still open (a match left without settling) is settled first.
      if (this.open) await this.settleOpen();
      const price = quote(this.options, standing);
      if (!sdk.getPlayAmounts({ choice: price.choice }).includes(stake)) throw new RoundError('invalid', 'That amount is not available.');
      if (stake > this.balance) throw new RoundError('funds', 'Your balance is too low for that amount.');
      const result = await sdk.play<PickOneRound>(stake, cheat && this.cheats?.[price.choice]?.includes(cheat) ? { choice: price.choice, cheat } : { choice: price.choice });
      if (typeof result.balance === 'number') this.balance = result.balance;
      let outcome;
      try {
        if (typeof result.roundId !== 'string' || !result.roundId) throw new RoundDataError('the round has no id');
        outcome = readOutcome(result, price, stake);
      } catch (e) {
        // A result the game can't vouch for is never played out as a match: the round is ended at whatever it pays.
        sdk.log('error', 'round_unreadable', { round_id: String(result?.roundId ?? ''), reason: (e as Error).message });
        let paid: number | null = null;
        if (typeof result?.roundId === 'string' && result.roundId) { try { const got = await sdk.collect(result.roundId); this.balance = got.balance; paid = got.result?.totalWinAmount ?? null; } catch { /* settled when the game next opens */ } }
        this.changed();
        throw new RoundError('invalid', `That round could not be shown${paid !== null ? `, so it was settled as it stood: ${paid > 0 ? `it paid ${this.money(paid)}` : 'it paid nothing'}` : ''}. Please reload the game.`);
      }
      // (the engine's own figures are the round's; a quote that had drifted from them is put right for the next one)
      if (Math.abs(outcome.odds - price.odds) > 1e-9) { sdk.log('error', 'odds_changed', { round_id: result.roundId, quoted: price.odds, played: outcome.odds }); if (outcome.options.length === ENGINE_OPTIONS) this.options = outcome.options; }
      const toWin = winAmount(stake, outcome.odds);
      if (outcome.hit && outcome.win !== toWin) sdk.log('error', 'win_amount_differs', { round_id: result.roundId, engine: outcome.win, game: toWin });
      this.open = { roundId: result.roundId, mode, stake, price: { ...price, odds: outcome.odds, p: outcome.options[outcome.backed].p }, hit: outcome.hit, win: outcome.win, toWin, reported: false, shown: null };
      this.changed();
      return this.open;
    } catch (e) { throw this.wrap(e); } finally { this.playing = false; }
  }

  /** Tell Ragency what the game is showing now: what the round would pay as the match stands (`winning`: your side is
   *  ahead), with the goal difference as the score. Call it whenever the scoreline changes. */
  show(roundId: string, winning: boolean, score: number) {
    const o = this.open; if (!o || o.roundId !== roundId || o.reported) return;
    const win = winning ? o.toWin : 0;
    o.shown = win;
    try { this.ragency?.updateWin({ roundId, winAmount: win, score }); } catch { /* never the game's problem */ }
  }

  /** End the round once its result has been played out on screen. `won` is what the game itself showed (your side
   *  won the match), not a copy of the engine's answer: the win reported is worked out from that. Then collect pays
   *  the round. If collect fails the round stays open and this can be called again: nothing is reported twice. */
  settle(roundId: string, won: boolean, score: number): Promise<Settlement> {
    if (this.settling) return this.settling;
    const run = (async () => {
      const sdk = this.guard(); const o = this.open;
      if (!o || o.roundId !== roundId) throw new RoundError('invalid', 'That round is not open.');
      const shownWin = won ? o.toWin : 0;
      if (!o.reported) {
        o.reported = true; o.shown = shownWin;
        let ok = true;
        try { const rep = this.ragency?.reportResult({ roundId, winAmount: shownWin, score }); if (rep) ok = rep.ok; } catch { /* never the game's problem */ }
        if (won !== o.hit || !ok) sdk.log('error', 'result_mismatch', { round_id: roundId, mode: o.mode, shown_win: shownWin, engine_win: o.win });
      }
      const got = await sdk.collect<PickOneRound>(roundId);
      const paid = got.result ? got.result.totalWinAmount : o.win;
      this.balance = got.balance; this.open = null; this.count++;
      sdk.log.score({ score, playAmount: o.stake, winAmount: paid, roundId, roundIndex: this.count });
      sdk.log('info', 'round_collected', { round_id: roundId, mode: o.mode, standing: o.price.standing, play_amount: o.stake, win_amount: paid });
      this.changed();
      return { roundId, mode: o.mode, stake: o.stake, odds: o.price.odds, paid, shownWin, consistent: paid === shownWin, balance: got.balance };
    })().catch((e) => { throw this.wrap(e, true); }).finally(() => { this.settling = null; });
    this.settling = run;
    return run;
  }

  /** End a round nobody is watching any more, at the engine's result. */
  private async settleOpen() { const o = this.open; if (o) await this.settle(o.roundId, o.hit, o.hit ? 1 : -1); }

  /* ------------------------------ errors and endings ------------------------------ */

  private guard(): Sdk {
    if (this.ended) throw this.ended;
    if (!this.sdk || this.status !== 'ready') throw new RoundError('connection', 'The game is not connected to the platform yet.');
    return this.sdk;
  }

  /** Turn whatever a call rejected with into something the game can act on, and note a session that has ended. */
  private wrap(e: unknown, collecting = false): RoundError {
    if (e instanceof RoundError) return e;
    const any = e as { message?: string; code?: string; lobbyUrl?: string; exitTarget?: 'self' | 'parent'; balance?: number } | null;
    const code = typeof any?.code === 'string' ? any.code : undefined;
    // (a collect that got no answer is safe to send again; a play is not)
    const trouble: Trouble = code && SESSION_END.includes(code) ? 'ended' : collecting && code === 'CLIENT_TIMEOUT' ? 'connection' : (code && TROUBLE_OF[code]) || 'invalid';
    const said = typeof any?.message === 'string' && any.message ? any.message : 'Something went wrong.';
    const err = new RoundError(trouble, HINT[trouble] ? `${HINT[trouble]}${trouble === 'ended' || trouble === 'connection' ? '' : ` (${said})`}` : said);
    err.code = code; err.lobbyUrl = any?.lobbyUrl; err.exitTarget = any?.exitTarget;
    if (typeof any?.balance === 'number' && Number.isFinite(any.balance)) { this.balance = any.balance; this.changed(); }
    if (this.inited && this.sdk && trouble !== 'ended') { try { this.sdk.log('error', 'sdk_call_failed', { code: code ?? 'none', message: said.slice(0, 200) }); } catch { /* fire and forget */ } }
    if (trouble === 'ended' || trouble === 'blocked') this.end(err);
    return err;
  }

  /** The session is over: nothing more can be played on this page load. */
  private end(err: RoundError) {
    if (this.ended) return;
    if (!err.lobbyUrl && this.sdk) { try { const c = this.sdk.getSessionContext(); err.lobbyUrl = c.lobbyUrl; err.exitTarget = c.exitTarget; } catch { /* before init */ } }
    this.ended = err; this.status = 'ended';
    try { this.hooks.onEnded?.(err); } catch { /* the game's own handler */ }
    this.changed();
  }

  private set(s: Status) { if (this.status !== 'ended') { this.status = s; this.changed(); } }
  private changed() { try { this.hooks.onChange?.(); } catch { /* the game's own handler */ } }
}
