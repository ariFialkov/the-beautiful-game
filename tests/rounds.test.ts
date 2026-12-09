import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rounds, RoundError, type Sdk, type RoundsHooks } from '../src/app/rounds';

/** A stand-in for the platform, behaving as the testing environment was measured to: the amount is taken at play,
 *  the win is paid at collect, one round open at a time, a collect is safe to repeat. */
const WEIGHTS = [0.5, 0.3, 0.2], RTP = 0.95;
const OPTIONS = WEIGHTS.map((p) => ({ p, odds: RTP / p }));
const AMOUNTS = [100, 200, 500, 1000, 2500, 5000, 10000];
const apiError = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(code), { code, ...extra });

class FakePlatform {
  Engines = { PICK_ONE: 'pick-one' };
  calls: string[] = [];
  logs: Array<{ level: string; event: string; data: any }> = [];
  scores: any[] = [];
  balance = 1_000_000;
  preset = 'coin';
  presets: Record<string, unknown> = { coin: { n: 2, rtp: RTP }, weighted: { weights: [5, 3, 2], rtp: RTP } };
  resume: { roundId: string; nextAction: string } | undefined;
  /** What the engine draws next. */
  winner = 0;
  /** Errors to throw from the next calls of a method. */
  fail: Record<string, unknown[]> = {};
  /** Changes made to the next play result before it is returned (a platform gone wrong). */
  tamper: ((r: any) => void) | null = null;
  rounds = new Map<string, { win: number; paid: boolean; result: any }>();
  open: string | null = null;
  handlers: Record<string, (msg: any) => void> = {};
  inits = 0; lastPlay: any = null; n = 0;
  private trip(name: string) { this.calls.push(name); const q = this.fail[name]; if (q?.length) throw q.shift(); }

  init = async (cfg: any) => { this.trip('init'); if (this.inits++) throw new Error('init called twice'); this.handlers = cfg.platformEvents ?? {}; assert.equal(cfg.engineId, 'pick-one'); };
  openGame = async () => {
    this.trip('openGame');
    return { sessionId: 's1', balance: this.balance, currency: { code: 'eur', prefix: '€', precision: 2, grouping: ',', decimal: '.' }, engineId: 'pick-one', mode: 'demo', resume: this.resume,
      choices: [1, 2, 3, 4, 5].map((i) => ({ choice: `option${i}`, playAmounts: AMOUNTS, minPlayAmount: 100, maxPlayAmount: 10000, defaultPlayAmount: 200 })), defaultChoice: 'option1', presets: this.presets, defaultPreset: 'coin', preset: this.preset } as any;
  };
  setPreset = async (name: string) => { this.trip('setPreset'); if (this.open) throw apiError('ROUND_OPEN'); this.preset = name; return {} as any; };
  getPlayAmounts = () => AMOUNTS;
  play = async (amount: number, opts: any) => {
    this.trip('play'); this.lastPlay = { amount, ...opts };
    assert.equal(this.preset, 'weighted', 'played on the weighted preset');
    if (this.open) throw apiError('ROUND_OPEN');
    const backed = Number(String(opts.choice).slice(6)) - 1;
    const winner = opts.cheat === 'WIN' ? backed : opts.cheat === 'LOSE' ? (backed + 1) % 3 : this.winner;
    const hit = winner === backed; const win = hit ? Math.round(amount * OPTIONS[backed].odds) : 0;
    this.balance -= amount;
    const roundId = `round-${++this.n}`;
    const result = { roundId, balance: this.balance, playAmount: amount, totalWinAmount: win, nextAction: 'collect', data: { backed, winner, hit, odds: OPTIONS[backed].odds, options: OPTIONS, params: { probabilities: WEIGHTS, rtp: RTP } } };
    this.rounds.set(roundId, { win, paid: false, result }); this.open = roundId;
    const out = JSON.parse(JSON.stringify(result)); this.tamper?.(out); this.tamper = null;
    return out;
  };
  collect = async (roundId: string) => {
    this.trip('collect');
    const r = this.rounds.get(roundId); if (!r) throw apiError('VALIDATION_FAILED');
    if (!r.paid) { r.paid = true; this.balance += r.win; if (this.open === roundId) this.open = null; }
    return { balance: this.balance, result: r.result };
  };
  getCheats = async () => { this.trip('getCheats'); return { cheats: { option1: ['WIN', 'LOSE'], option2: ['WIN', 'LOSE'], option3: ['WIN', 'LOSE'] } }; };
  getPlayer = async () => { this.trip('getPlayer'); return { balance: this.balance, currency: {} as any, sessionId: 's1' }; };
  getSessionContext = () => ({ engineId: 'pick-one', lobbyUrl: 'https://lobby.example/', exitTarget: 'parent' }) as any;
  log = Object.assign((level: string, event: string, data: any) => { this.logs.push({ level, event, data }); }, { score: (s: any) => { this.scores.push(s); } });
  events(name: string) { return this.logs.filter((l) => l.event === name); }
}
class FakeRagency {
  version = 'test'; updates: any[] = []; reports: any[] = []; ok = true; logging = false;
  updateWin = (u: any) => { this.updates.push(u); };
  reportResult = (r: any) => { this.reports.push(r); return { ok: this.ok } as any; };
  setLogging = (on: boolean) => { this.logging = on; };
}
function setup(hooks: RoundsHooks = {}, prepare?: (p: FakePlatform) => void) {
  const platform = new FakePlatform(); const ragency = new FakeRagency(); prepare?.(platform);
  const rounds = new Rounds(platform as unknown as Sdk, ragency as any, hooks);
  return { platform, ragency, rounds };
}
const rejectsWith = async (p: Promise<unknown>, trouble: string) => { await assert.rejects(p, (e: unknown) => { assert.ok(e instanceof RoundError, `a RoundError, got ${e}`); assert.equal(e.trouble, trouble, e.message); return true; }); };

test('connecting opens the session, moves to the weighted preset and reads its three prices', async () => {
  const { platform, rounds } = setup();
  assert.equal(rounds.status, 'idle'); assert.equal(rounds.price('even'), null);
  await rounds.connect();
  assert.deepEqual(platform.calls, ['init', 'openGame', 'setPreset']);
  assert.equal(platform.preset, 'weighted'); assert.ok(rounds.ready && rounds.demo);
  assert.equal(rounds.balance, 1_000_000); assert.equal(rounds.money(123456), '€1,234.56');
  assert.deepEqual(rounds.amounts(), AMOUNTS); assert.equal(rounds.defaultAmount(), 200); assert.equal(rounds.rtp, 0.95);
  assert.deepEqual(['favourite', 'even', 'underdog'].map((s) => rounds.price(s as any)!.choice), ['option1', 'option2', 'option3']);
  assert.equal(rounds.cheats, null, 'test outcomes are not even asked for outside a debug run');
  await rounds.connect(); assert.equal(platform.inits, 1, 'connecting again does nothing');
});

test('without the platform there is no game: nothing is made up in its place', async () => {
  const rounds = new Rounds(null, null);
  await rejectsWith(rounds.connect(), 'unavailable');
  assert.equal(rounds.status, 'failed'); assert.equal(rounds.balance, 0); assert.deepEqual(rounds.amounts(), []);
  await rejectsWith(rounds.play('kickoff', 200, 'even'), 'connection');
});

test('a failed connection can be tried again without starting the SDK twice', async () => {
  const { platform, rounds } = setup({}, (p) => { p.fail.openGame = [apiError('OPEN_TIMEOUT')]; });
  await rejectsWith(rounds.connect(), 'connection');
  assert.equal(rounds.status, 'failed'); assert.equal(rounds.failure?.code, 'OPEN_TIMEOUT');
  await rounds.connect();
  assert.equal(platform.inits, 1); assert.ok(rounds.ready); assert.equal(rounds.failure, null);
  // (a bridge that never became ready is the one case where init itself is retried)
  const b = setup({}, (p) => { p.fail.init = [apiError('BRIDGE_READY_TIMEOUT')]; });
  await rejectsWith(b.rounds.connect(), 'connection'); await b.rounds.connect(); assert.ok(b.rounds.ready);
});

test('a preset the game does not know is refused rather than guessed at', async () => {
  await rejectsWith(setup({}, (p) => { delete p.presets.weighted; }).rounds.connect(), 'unavailable');
  await rejectsWith(setup({}, (p) => { p.presets.weighted = { shape: 'new' }; }).rounds.connect(), 'unavailable');
  await rejectsWith(setup({}, (p) => { p.presets.weighted = { weights: [5, 5], rtp: 0.95 }; }).rounds.connect(), 'unavailable');
});

test('a round left open by a reload is collected before anything else', async () => {
  const { platform, rounds } = setup({}, (p) => { p.balance = 999_800; p.rounds.set('old', { win: 380, paid: false, result: { totalWinAmount: 380 } }); p.open = 'old'; p.resume = { roundId: 'old', nextAction: 'collect' }; });
  await rounds.connect();
  assert.deepEqual(platform.calls, ['init', 'openGame', 'collect', 'setPreset'], 'collected first: a preset change is refused while a round is open');
  assert.deepEqual(rounds.recovered, { roundId: 'old', paid: 380 }); assert.equal(rounds.balance, 1_000_180);
  assert.equal(platform.events('round_recovered').length, 1);
});

test('a round: play takes the amount, the match is reported as shown, collect pays the win', async () => {
  let changes = 0;
  const { platform, ragency, rounds } = setup({ onChange: () => changes++ });
  await rounds.connect();
  platform.winner = 1;
  const r = await rounds.play('kickoff', 200, 'even');
  assert.deepEqual(platform.lastPlay, { amount: 200, choice: 'option2' }, 'the amount and the option, nothing else');
  assert.equal(r.hit, true); assert.equal(r.win, 633); assert.equal(r.toWin, 633); assert.equal(rounds.balance, 999_800);
  rounds.show(r.roundId, false, 0); rounds.show(r.roundId, true, 1);
  assert.deepEqual(ragency.updates, [{ roundId: r.roundId, winAmount: 0, score: 0 }, { roundId: r.roundId, winAmount: 633, score: 1 }]);
  const before = changes;
  const s = await rounds.settle(r.roundId, true, 1);
  assert.deepEqual(ragency.reports, [{ roundId: r.roundId, winAmount: 633, score: 1 }], 'reported once, as a whole amount, before collect');
  assert.deepEqual(s, { roundId: r.roundId, mode: 'kickoff', stake: 200, odds: OPTIONS[1].odds, paid: 633, shownWin: 633, consistent: true, balance: 1_000_433 });
  assert.equal(rounds.balance, 1_000_433); assert.equal(rounds.open, null); assert.ok(changes > before);
  assert.deepEqual(platform.scores, [{ score: 1, playAmount: 200, winAmount: 633, roundId: r.roundId, roundIndex: 1 }]);
  assert.equal(platform.events('round_collected').length, 1); assert.equal(platform.events('result_mismatch').length, 0);
  rounds.show(r.roundId, true, 2); assert.equal(ragency.updates.length, 2, 'nothing is shown for a round that is over');
});

test('a round that does not pay: nothing is shown or reported as won', async () => {
  const { platform, ragency, rounds } = setup(); await rounds.connect();
  platform.winner = 0;
  const r = await rounds.play('futsal', 500, 'underdog');
  assert.equal(platform.lastPlay.choice, 'option3'); assert.equal(r.hit, false); assert.equal(r.win, 0); assert.equal(r.toWin, 2375);
  const s = await rounds.settle(r.roundId, false, -2);
  assert.deepEqual(ragency.reports, [{ roundId: r.roundId, winAmount: 0, score: -2 }]);
  assert.equal(s.paid, 0); assert.ok(s.consistent); assert.equal(rounds.balance, 999_500);
});

test('amounts that are not on offer, or more than the balance, never reach the platform', async () => {
  const { platform, rounds } = setup({}, (p) => { p.balance = 150; }); await rounds.connect();
  for (const bad of [0, -100, 150, 1.5, NaN, 99999999]) await rejectsWith(rounds.play('kickoff', bad, 'even'), 'invalid');
  await rejectsWith(rounds.play('kickoff', 200, 'even'), 'funds');
  assert.ok(!platform.calls.includes('play'));
  assert.equal((await rounds.play('kickoff', 100, 'favourite')).stake, 100);
});

test('a result the game cannot vouch for is settled as it stands and never played out', async () => {
  for (const tamper of [(r: any) => { r.data.hit = !r.data.hit; }, (r: any) => { r.data.backed = 2; }, (r: any) => { r.totalWinAmount = 5; }, (r: any) => { delete r.data; }, (r: any) => { r.playAmount = 100; }]) {
    const { platform, ragency, rounds } = setup(); await rounds.connect();
    platform.winner = 1; platform.tamper = tamper;
    await rejectsWith(rounds.play('kickoff', 200, 'favourite'), 'invalid');
    assert.equal(rounds.open, null); assert.equal(platform.open, null, 'the round was collected');
    assert.equal(rounds.balance, platform.balance); assert.equal(platform.events('round_unreadable').length, 1);
    assert.equal(ragency.reports.length, 0);
    assert.ok((await rounds.play('kickoff', 200, 'favourite')).roundId, 'the next round plays');
  }
});

test('a collect that fails leaves the round open, and trying again does not report it twice', async () => {
  const { platform, ragency, rounds } = setup(); await rounds.connect();
  platform.winner = 0;
  const r = await rounds.play('freekick', 1000, 'favourite');
  platform.fail.collect = [apiError('CLIENT_TIMEOUT'), new Error('network down')];
  await rejectsWith(rounds.settle(r.roundId, true, 1), 'connection');
  assert.ok(rounds.open); assert.equal(rounds.balance, 999_000, 'nothing is added until the platform says so');
  await rejectsWith(rounds.settle(r.roundId, true, 1), 'invalid');
  const s = await rounds.settle(r.roundId, true, 1);
  assert.equal(ragency.reports.length, 1); assert.equal(s.paid, 1900); assert.equal(rounds.balance, 1_000_900);
  assert.equal(platform.calls.filter((c) => c === 'collect').length, 3);
});

test('two calls to settle the same round share one collect', async () => {
  const { platform, ragency, rounds } = setup(); await rounds.connect();
  platform.winner = 0; const r = await rounds.play('kickoff', 200, 'favourite');
  const [a, b] = await Promise.all([rounds.settle(r.roundId, true, 1), rounds.settle(r.roundId, true, 1)]);
  assert.equal(a, b); assert.equal(platform.calls.filter((c) => c === 'collect').length, 1); assert.equal(ragency.reports.length, 1);
  await rejectsWith(rounds.settle(r.roundId, true, 1), 'invalid');
});

test('what the platform pays is what is credited, even if the game showed something else', async () => {
  const { platform, ragency, rounds } = setup(); await rounds.connect();
  platform.winner = 1; // the engine says no for option1
  const r = await rounds.play('kickoff', 200, 'favourite');
  const s = await rounds.settle(r.roundId, true, 3); // (a match that somehow ended as a win)
  assert.equal(ragency.reports[0].winAmount, 380, 'the report is what the game showed, not a copy of the engine');
  assert.equal(s.paid, 0); assert.equal(s.consistent, false); assert.equal(rounds.balance, 999_800);
  assert.equal(platform.events('result_mismatch').length, 1);
});

test('one round at a time: a round left unsettled is ended at the engine\'s result before the next is played', async () => {
  const { platform, ragency, rounds } = setup(); await rounds.connect();
  platform.winner = 0; const first = await rounds.play('kickoff', 200, 'favourite');
  const both = [rounds.play('kickoff', 200, 'favourite'), rounds.play('kickoff', 200, 'favourite')];
  await rejectsWith(both[1], 'busy');
  const second = await both[0];
  assert.notEqual(second.roundId, first.roundId);
  assert.deepEqual(ragency.reports, [{ roundId: first.roundId, winAmount: 380, score: 1 }]);
  assert.equal(rounds.balance, 1_000_000 - 200 + 380 - 200);
  await rejectsWith(rounds.settle(first.roundId, true, 1), 'invalid');
});

test('test outcomes are sent only in a debug run, and only ones the server listed', async () => {
  const plain = setup(); await plain.rounds.connect(); plain.platform.winner = 1;
  const r = await plain.rounds.play('kickoff', 200, 'favourite', 'WIN');
  assert.deepEqual(plain.platform.lastPlay, { amount: 200, choice: 'option1' }); assert.equal(r.hit, false);
  const dbg = setup({ debug: true }); await dbg.rounds.connect(); dbg.platform.winner = 1;
  assert.ok(dbg.platform.calls.includes('getCheats')); assert.ok(dbg.ragency.logging);
  assert.equal((await dbg.rounds.play('kickoff', 200, 'favourite', 'WIN')).hit, true);
  assert.equal(dbg.platform.lastPlay.cheat, 'WIN');
  await dbg.rounds.settle(dbg.rounds.open!.roundId, true, 1);
  await dbg.rounds.play('kickoff', 200, 'favourite', 'WINNER_9');
  assert.equal(dbg.platform.lastPlay.cheat, undefined, 'an outcome the server did not list is not sent');
  // a server that offers none (production) is simply played straight
  const prod = setup({ debug: true }, (p) => { p.fail.getCheats = [apiError('FORBIDDEN')]; }); await prod.rounds.connect();
  assert.equal(prod.rounds.cheats, null); await prod.rounds.play('kickoff', 200, 'favourite', 'WIN'); assert.equal(prod.platform.lastPlay.cheat, undefined);
});

test('errors become something the player can act on', async () => {
  const cases: Array<[string, string, string]> = [['play', 'CLIENT_TIMEOUT', 'reload'], ['play', 'RECOVER_REQUIRED', 'reload'], ['play', 'ROUND_OPEN', 'reload'], ['play', 'PLAY_IN_PROGRESS', 'busy'], ['play', 'LAUNCH_KEY_IN_USE', 'elsewhere'], ['play', 'ENGINE_NOT_AVAILABLE', 'unavailable'], ['play', 'SOMETHING_NEW', 'invalid']];
  for (const [call, code, trouble] of cases) {
    const { platform, rounds } = setup(); await rounds.connect();
    platform.fail[call] = [apiError(code, { balance: 777 })];
    await rejectsWith(rounds.play('kickoff', 100, 'even'), trouble);
    assert.equal(rounds.balance, 777, 'a balance sent with an error is taken'); assert.equal(rounds.open, null);
    assert.equal(platform.events('sdk_call_failed').length, 1); assert.ok(rounds.ready, `${code} does not end the session`);
  }
});

test('a session that is over stays over, and says where the lobby is', async () => {
  for (const code of ['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING']) {
    let ended: RoundError | null = null;
    const { platform, rounds } = setup({ onEnded: (e) => { ended = e; } }); await rounds.connect();
    platform.fail.play = [apiError(code, { lobbyUrl: 'https://casino.example/lobby', exitTarget: 'self' })];
    await rejectsWith(rounds.play('kickoff', 200, 'even'), 'ended');
    assert.equal(rounds.status, 'ended'); assert.equal(ended, rounds.ended);
    assert.equal(rounds.ended!.lobbyUrl, 'https://casino.example/lobby'); assert.equal(rounds.ended!.exitTarget, 'self');
    const plays = platform.calls.filter((c) => c === 'play').length;
    await rejectsWith(rounds.play('kickoff', 200, 'even'), 'ended'); await rejectsWith(rounds.connect(), 'ended');
    assert.equal(platform.calls.filter((c) => c === 'play').length, plays, 'nothing more is sent');
  }
  const blocked = setup({}, (p) => { p.fail.openGame = [apiError('BLOCKED_TERRITORY')]; });
  await rejectsWith(blocked.rounds.connect(), 'blocked'); assert.equal(blocked.rounds.status, 'ended');
  assert.equal(blocked.rounds.ended!.lobbyUrl, 'https://lobby.example/', 'the lobby from the launch, when the error names none');
});

test('the platform can mute the game and close it', async () => {
  const muted: boolean[] = [];
  const { platform, rounds } = setup({ onMute: (m) => muted.push(m) }); await rounds.connect();
  platform.handlers.MUTE_CHANGED({ payload: { muted: true } }); platform.handlers.MUTE_CHANGED({ payload: { muted: false } });
  assert.deepEqual(muted, [true, false]);
  platform.handlers.GAME_CLOSE_REQUESTED({});
  assert.equal(rounds.status, 'ended'); await rejectsWith(rounds.play('kickoff', 200, 'even'), 'ended');
});

test('coming back to the game asks the platform for the balance', async () => {
  const { platform, rounds } = setup(); await rounds.connect();
  platform.balance = 42; await rounds.refresh(); assert.equal(rounds.balance, 42);
  platform.fail.getPlayer = [new Error('offline')]; platform.balance = 43; await rounds.refresh(); assert.equal(rounds.balance, 42, 'a failed refresh changes nothing and throws nothing');
});
