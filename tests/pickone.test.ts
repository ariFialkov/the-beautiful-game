import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_OPTIONS, RATING_GAP, RoundDataError, STANDINGS, botStrengthFor, matchWon, optionsOfPreset, quote, readOutcome, scriptFor, standingFor, validOptions, winAmount } from '../shared/pickone';
import { TEAMS } from '../shared/teams';
import { EXTRA_TIME_SHARE } from '../shared/script';
import type { FreeKickScript, MatchScript } from '../shared/types';

// The `weighted` preset exactly as the testing platform publishes it (measured: session.presets.weighted).
const WEIGHTED = { weights: [5, 3, 2], rtp: 0.95 };
const options = optionsOfPreset(WEIGHTED)!;
const round = (backed: number, winner: number, stake: number, over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  playAmount: stake, totalWinAmount: backed === winner ? Math.round(stake * options[backed].odds) : 0,
  data: { backed, winner, hit: backed === winner, odds: options[backed].odds, options, params: { probabilities: [0.5, 0.3, 0.2], rtp: 0.95 }, ...over }, ...top,
});

test('the preset is read into three prices that each return the published RTP', () => {
  assert.equal(options.length, ENGINE_OPTIONS);
  assert.ok(validOptions(options));
  assert.deepEqual(options.map((o) => +o.p.toFixed(6)), [0.5, 0.3, 0.2]);
  assert.deepEqual(options.map((o) => +o.odds.toFixed(4)), [1.9, 3.1667, 4.75]);
  for (const o of options) assert.ok(Math.abs(o.p * o.odds - 0.95) < 1e-12, 'every price has the same return');
  // the same preset as the round reports it (probabilities), and the equal-chance presets
  assert.deepEqual(optionsOfPreset({ probabilities: [0.5, 0.3, 0.2], rtp: 0.95 })!.map((o) => +o.odds.toFixed(4)), [1.9, 3.1667, 4.75]);
  assert.deepEqual(optionsOfPreset({ n: 2, rtp: 0.95 }), [{ p: 0.5, odds: 1.9 }, { p: 0.5, odds: 1.9 }]);
});

test('parameters in a shape the game does not know are never quoted from', () => {
  for (const bad of [null, undefined, 3, 'weighted', {}, { rtp: 0.95 }, { weights: [5, 3, 2] }, { weights: [5, 3, 2], rtp: 1.2 }, { weights: [5, 0, 2], rtp: 0.95 }, { weights: [5, '3', 2], rtp: 0.95 }, { weights: [1], rtp: 0.95 }, { n: 9, rtp: 0.95 }, { n: 2.5, rtp: 0.95 }, { weights: [1, 1, 1, 1, 1, 1], rtp: 0.9 }])
    assert.equal(optionsOfPreset(bad), null, JSON.stringify(bad));
  assert.ok(!validOptions([{ p: 0.5, odds: 1.9 }, { p: 0.6, odds: 1.9 }]), 'chances must add up to one');
  assert.ok(!validOptions([{ p: 0.5, odds: 1.9 }, { p: 0.5, odds: 0 }]), 'every option pays something');
  assert.ok(!validOptions([{ p: 1, odds: 0.95 }]));
});

test('the matchup picks the price: favourites short, underdogs long', () => {
  assert.equal(standingFor(88, 73), 'favourite'); assert.equal(standingFor(73, 88), 'underdog'); assert.equal(standingFor(80, 80), 'even');
  assert.equal(standingFor(80 + RATING_GAP, 80), 'favourite'); assert.equal(standingFor(80 + RATING_GAP - 1, 80), 'even');
  assert.equal(standingFor(80, 80 + RATING_GAP), 'underdog'); assert.equal(standingFor(80, 80 + RATING_GAP - 1), 'even');
  const q = STANDINGS.map((s) => quote(options, s));
  assert.deepEqual(q.map((x) => x.choice), ['option1', 'option2', 'option3']);
  assert.ok(q[0].odds < q[1].odds && q[1].odds < q[2].odds && q[0].p > q[1].p && q[1].p > q[2].p);
  // every pairing of the real teams gets a price, and all three prices are in use
  const seen = new Set<string>();
  for (const a of TEAMS) for (const b of TEAMS) if (a !== b) seen.add(standingFor(a.rating, b.rating));
  assert.deepEqual([...seen].sort(), ['even', 'favourite', 'underdog']);
  assert.throws(() => quote(options.slice(0, 2), 'underdog'));
});

test('a win is the amount times the odds, to the nearest minor unit (as the platform pays it)', () => {
  // measured on the testing platform: 100 @ option2 paid 317, 200 paid 633, 100 @ option3 paid 475, 200 @ option1 paid 380
  assert.equal(winAmount(100, options[1].odds), 317); assert.equal(winAmount(200, options[1].odds), 633);
  assert.equal(winAmount(100, options[2].odds), 475); assert.equal(winAmount(200, options[0].odds), 380);
  for (const stake of [100, 200, 500, 1000, 2500, 5000, 10000]) for (const o of options) assert.ok(Number.isInteger(winAmount(stake, o.odds)));
});

test('a round is read only when everything in it adds up', () => {
  const price = quote(options, 'even');
  const yes = readOutcome(round(1, 1, 200), price, 200);
  assert.deepEqual({ hit: yes.hit, win: yes.win, backed: yes.backed, winner: yes.winner }, { hit: true, win: 633, backed: 1, winner: 1 });
  const no = readOutcome(round(1, 0, 200), price, 200);
  assert.deepEqual({ hit: no.hit, win: no.win }, { hit: false, win: 0 });
  const refuses = (r: any, why: string) => assert.throws(() => readOutcome(r, price, 200), RoundDataError, why);
  refuses({ playAmount: 200, totalWinAmount: 0 }, 'no data');
  refuses(round(1, 1, 200, { hit: 'yes' }), 'hit must be a boolean');
  refuses(round(1, 1, 200, { hit: 1 }), 'hit must be a boolean');
  refuses(round(0, 0, 200), 'a different option was backed');
  refuses(round(1, 1, 200, { hit: false }), 'hit contradicts the option drawn');
  refuses(round(1, 0, 200, { hit: true }), 'hit contradicts the option drawn');
  refuses(round(1, 7, 200), 'winner out of range');
  refuses(round(1, 1.5, 200), 'winner not an index');
  refuses(round(1, 1, 200, { odds: 9 }), 'odds are not those of the option');
  refuses(round(1, 1, 200, { options: [{ p: 0.5, odds: 1.9 }] }), 'options unusable');
  refuses(round(1, 1, 500), 'played for a different amount');
  refuses(round(1, 1, 200, {}, { totalWinAmount: 0 }), 'a hit that pays nothing');
  refuses(round(1, 0, 200, {}, { totalWinAmount: 633 }), 'a miss that pays');
  refuses(round(1, 1, 200, {}, { totalWinAmount: 633.5 }), 'a win that is not whole units');
  refuses(round(1, 1, 200, {}, { totalWinAmount: '633' }), 'a win that is not a number');
  refuses(round(1, 0, 200, {}, { totalWinAmount: -1 }), 'a negative win');
});

test('the match played out always shows the engine\'s answer, and never ends level', () => {
  const after = { kickoff: [0, 0, 0, 0], futsal: [0, 0, 0, 0] } as Record<string, number[]>; // [wins after regulation, wins, defeats after regulation, defeats]
  for (let i = 0; i < 400; i++) for (const standing of STANDINGS) for (const hit of [true, false]) {
    const r = { roundId: `r-${i}-${standing}`, hit, odds: quote(options, standing).odds };
    for (const mode of ['kickoff', 'fut', 'futsal'] as const) {
      const s = scriptFor(mode, r, 0.5) as MatchScript;
      const { home, away } = s.finalScore;
      assert.notEqual(home, away, `${mode}: no match ends level`);
      assert.notEqual(s.tier, 'draw');
      if (hit) { assert.ok(home > away, `${mode}: a yes is a win`); assert.ok(s.tier === 'win' || s.tier === 'otwin'); assert.equal(s.multiplier, r.odds); assert.ok(matchWon(s.finalScore)); }
      else { assert.ok(home < away, `${mode}: a no is a defeat`); assert.equal(s.tier, 'loss'); assert.ok(!matchWon(s.finalScore)); assert.equal(s.multiplier, 0); }
      if (s.overtime) { assert.equal(s.overtime.side, hit ? 'home' : 'away', 'the golden goal goes to the winner'); assert.equal(Math.abs(home - away), 1, 'by one goal, after a level game'); }
      if (mode !== 'fut') after[mode][(hit ? 0 : 2) + (s.overtime ? 0 : 1)]++;
    }
    const fk = scriptFor('freekick', r) as FreeKickScript;
    assert.equal(fk.tier, hit ? 'win' : 'loss');
  }
  // the share settled after regulation is what the constants say, for wins and defeats alike
  for (const [mode, share] of [['kickoff', EXTRA_TIME_SHARE.full], ['futsal', EXTRA_TIME_SHARE.futsal]] as const) {
    const [ow, w, ol, l] = after[mode];
    assert.ok(Math.abs(ow / (ow + w) - share) < 0.05, `${mode} wins after regulation ${ow / (ow + w)}`);
    assert.ok(Math.abs(ol / (ol + l) - share) < 0.05, `${mode} defeats after regulation ${ol / (ol + l)}`);
  }
});

test('a round always plays out the same way, and its id decides nothing but the telling', () => {
  const r = { roundId: '3bf4f56d-17a8-493f-9da3-5e1080524ae5', hit: true, odds: 1.9 };
  assert.deepEqual(scriptFor('kickoff', r, 0.6), scriptFor('kickoff', r, 0.6));
  assert.deepEqual(scriptFor('freekick', r), scriptFor('freekick', r));
  // whatever the id, a yes stays a yes and a no stays a no
  for (let i = 0; i < 300; i++) { const s = scriptFor('kickoff', { roundId: `id${i}`, hit: false, odds: 1.9 }) as MatchScript; assert.ok(s.finalScore.home < s.finalScore.away); }
});

test('the result shown is read from the scoreline (and the shootout), not from the engine', () => {
  assert.ok(matchWon({ home: 2, away: 1 })); assert.ok(!matchWon({ home: 1, away: 2 })); assert.ok(!matchWon({ home: 1, away: 1 }));
  assert.ok(matchWon({ home: 1, away: 1 }, { home: 4, away: 3 })); assert.ok(!matchWon({ home: 1, away: 1 }, { home: 3, away: 4 })); assert.ok(!matchWon({ home: 0, away: 1 }, { home: 5, away: 0 }));
  assert.ok(botStrengthFor(88, 73) < botStrengthFor(80, 80) && botStrengthFor(80, 80) < botStrengthFor(73, 88));
  assert.ok(botStrengthFor(50, 99) <= 0.9 && botStrengthFor(99, 50) >= 0.25);
});
