import { Rng } from './rng';
import { generateFreeKickScript, generateMatchScript } from './script';
import type { GameMode, MatchTier, RoundScript } from './types';

/** How a round of this game maps onto the platform's Pick One math engine.
 *
 *  The math lives on the platform: the game sends an amount and one option, the engine draws an option, and the round
 *  pays `amount × odds` when the option backed is the one drawn and nothing otherwise. This file holds the game's side
 *  of that: which option a matchup backs, what the game may show for it, and the match it plays out for a yes or a no.
 *  It draws nothing that decides a payout. Pure (no DOM, no SDK), so it runs under the tests as is. */

/** The Pick One preset this game plays: three options drawn in the proportions 5 : 3 : 2, so three prices. */
export const PRESET = 'weighted';
export const ENGINE_OPTIONS = 3;

/** Where your side stands in the matchup. Each standing backs one option of the preset. */
export type Standing = 'favourite' | 'even' | 'underdog';
export const STANDINGS: Standing[] = ['favourite', 'even', 'underdog'];
const OPTION_OF: Record<Standing, number> = { favourite: 0, even: 1, underdog: 2 };
export const STANDING_LABEL: Record<Standing, string> = { favourite: 'Favourites', even: 'Evenly matched', underdog: 'Underdogs' };

export interface PickOneOption { p: number; odds: number }
/** A price the game quotes before the round is played: the option it backs, its chance and what it pays. */
export interface Price { standing: Standing; index: number; choice: string; p: number; odds: number }

/** Rating points between the sides before one of them is the favourite. */
export const RATING_GAP = 4;
export function standingFor(yourRating: number, theirRating: number): Standing {
  const d = yourRating - theirRating;
  return d >= RATING_GAP ? 'favourite' : d <= -RATING_GAP ? 'underdog' : 'even';
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The options of a preset, from the parameters the engine publishes for it (`session.presets[name]`): how likely each
 *  is and what it pays. Null when the parameters aren't in a shape this game knows, so nothing is quoted from a guess. */
export function optionsOfPreset(params: unknown): PickOneOption[] | null {
  if (!params || typeof params !== 'object') return null;
  const o = params as Record<string, unknown>;
  const rtp = o.rtp;
  if (!num(rtp) || rtp <= 0 || rtp > 1) return null;
  let weights: number[] | null = null;
  if (Array.isArray(o.probabilities) && o.probabilities.every(num)) weights = o.probabilities as number[];
  else if (Array.isArray(o.weights) && o.weights.every(num)) weights = o.weights as number[];
  else if (num(o.n) && Number.isInteger(o.n) && o.n >= 2 && o.n <= 5) weights = Array(o.n).fill(1);
  if (!weights || weights.length < 2 || weights.length > 5 || weights.some((w) => w <= 0)) return null;
  const total = weights.reduce((s, w) => s + w, 0);
  return weights.map((w) => ({ p: w / total, odds: rtp / (w / total) }));
}

/** Are these usable options: chances that add up to one, and every one paying something? */
export function validOptions(options: unknown): options is PickOneOption[] {
  if (!Array.isArray(options) || options.length < 2 || options.length > 5) return false;
  let total = 0;
  for (const o of options) { if (!o || !num(o.p) || !num(o.odds) || o.p <= 0 || o.p >= 1 || o.odds <= 0) return false; total += o.p; }
  return Math.abs(total - 1) < 1e-6;
}

/** The price for a standing. */
export function quote(options: PickOneOption[], standing: Standing): Price {
  const index = OPTION_OF[standing];
  const o = options[index];
  if (!o) throw new Error(`the preset has no option ${index + 1}`);
  return { standing, index, choice: `option${index + 1}`, p: o.p, odds: o.odds };
}

/** What a win pays, in whole minor units: the amount played times the odds, rounded to the nearest unit. This is the
 *  game's own sum (it is what the game shows and reports); the platform's figure is checked against it. */
export function winAmount(stake: number, odds: number): number { return Math.round(stake * odds); }

/** The round as the engine returned it, once checked. */
export interface Outcome { hit: boolean; backed: number; winner: number; odds: number; options: PickOneOption[]; win: number }

export class RoundDataError extends Error {}

/** Check a play result against what was asked for, and refuse anything that doesn't add up. The game plays a match out
 *  to this result and shows a payout for it, so a result it can't vouch for is never shown as a match. */
export function readOutcome(result: { playAmount?: unknown; totalWinAmount?: unknown; data?: unknown }, price: Price, stake: number): Outcome {
  const bad = (why: string): never => { throw new RoundDataError(why); };
  const d = result.data as Record<string, unknown> | null | undefined;
  if (!d || typeof d !== 'object') return bad('the round has no data');
  const { hit, backed, winner, odds, options } = d as { hit: unknown; backed: unknown; winner: unknown; odds: unknown; options: unknown };
  if (typeof hit !== 'boolean') return bad('no yes or no in the round');
  if (!num(backed) || !Number.isInteger(backed) || backed !== price.index) return bad('the round backs a different option');
  if (!validOptions(options)) return bad('the round lists no usable options');
  if (!num(winner) || !Number.isInteger(winner) || winner < 0 || winner >= options.length) return bad('the option drawn is not one of the round\'s');
  if (hit !== (winner === backed)) return bad('the yes or no does not match the option drawn');
  if (!num(odds) || odds <= 0) return bad('the round has no odds');
  if (Math.abs(options[backed].odds - odds) > 1e-9) return bad('the odds are not those of the option backed');
  if (result.playAmount !== stake) return bad('the round was played for a different amount');
  const win = result.totalWinAmount;
  if (!num(win) || !Number.isInteger(win) || win < 0) return bad('the round has no win amount');
  if (hit ? win <= 0 : win !== 0) return bad('the win does not match the yes or no');
  return { hit, backed, winner, odds, options, win };
}

/* ------------------------------ the match that is played out ------------------------------ */

/** Of the rounds that don't pay in 11-a-side, the share shown as a draw (you backed your side to win, so a draw pays
 *  nothing, as it does on a match-result bet). Presentation only: a draw and a defeat pay the same. */
export const DRAW_SHARE: Record<Standing, number> = { favourite: 0.5, even: 0.43, underdog: 0.31 };
/** Of the futsal rounds that pay, the share won in sudden death rather than in normal time. */
export const SUDDEN_DEATH_WIN_SHARE = 0.25;

/** The result the match is steered to for a yes or a no. */
export function tierFor(mode: GameMode, hit: boolean, standing: Standing, rng: Rng): MatchTier {
  if (mode === 'freekick') return hit ? 'win' : 'loss';
  if (mode === 'futsal') return hit ? (rng.bool(SUDDEN_DEATH_WIN_SHARE) ? 'otwin' : 'win') : 'loss';
  return hit ? 'win' : rng.bool(DRAW_SHARE[standing]) ? 'draw' : 'loss';
}

/** How strong the opponents play when nothing is being steered (a feel, not a result). */
export function botStrengthFor(yourRating: number, theirRating: number): number {
  return Math.max(0.25, Math.min(0.9, 0.55 + ((theirRating - yourRating) / 20) * 0.5));
}

/** The script of the match (or free-kick duel) for a settled yes or no. Everything in it is drawn from the round's id,
 *  so the same round always plays out the same way, and none of it changes what the round pays. */
export function scriptFor(mode: GameMode, round: { roundId: string; hit: boolean; odds: number }, standing: Standing, botStrength = 0.55): RoundScript {
  const rng = new Rng(`round:${round.roundId}`);
  const tier = tierFor(mode, round.hit, standing, rng);
  const multiplier = round.hit ? round.odds : 0;
  if (mode === 'freekick') return generateFreeKickScript(rng, tier as 'win' | 'loss', multiplier);
  return generateMatchScript(rng, mode, tier, multiplier, botStrength);
}

/** Did your side win, by what the match itself shows at the end? The payout the game shows follows from this. */
export function matchWon(score: { home: number; away: number }, shootout?: { home: number; away: number } | null): boolean {
  if (score.home !== score.away) return score.home > score.away;
  return !!shootout && shootout.home > shootout.away;
}
