import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Club, DUPLICATE_COINS, FUT_SLOTS, MATCH_COINS, MAX_UNOPENED, PACKS, RIVAL_SPREAD, STARTER_PACKS, STARTING_COINS, squadAverage, type ClubRecord } from '../shared/club';
import { allPlayers } from '../shared/teams';
import { autoPlace, bestSpot, slotValue, SLOTS_433 } from '../src/fut/chemistry';
import { standingFor } from '../shared/pickone';

const mem = () => { let rec: ClubRecord | null = null; return { load: () => (rec ? JSON.parse(JSON.stringify(rec)) as ClubRecord : null), save: (r: ClubRecord) => { rec = JSON.parse(JSON.stringify(r)); } }; };
let n = 0; const seed = () => `seed${n++}`;

test('a new club has a full XI and its starting coins, and is kept', () => {
  const store = mem(); const c = new Club('p1', store, seed);
  assert.equal(c.coins, STARTING_COINS);
  assert.equal(c.squadCards().length, FUT_SLOTS.length);
  assert.ok(c.squadRating() > 50 && c.squadRating() < 99);
  const again = new Club('p1', store, seed);
  assert.deepEqual(again.club, c.club); assert.equal(again.coins, c.coins);
});

test('a new club has packs waiting; opening one adds its cards and takes it off the row', () => {
  const store = mem(); const c = new Club('p2', store, seed);
  assert.deepEqual(c.packs, STARTER_PACKS);
  const before = c.club.cards.length; const at = c.packs.indexOf('gold');
  const got = c.openPack(at);
  assert.equal(got.type, 'gold'); assert.equal(got.cards.length, 5); assert.equal(new Set(got.cards.map((x) => x.id)).size, 5, 'no card twice in a pack');
  assert.equal(c.packs.length, STARTER_PACKS.length - 1); assert.ok(!c.packs.includes('gold'));
  assert.equal(c.club.cards.length, before + got.fresh.filter(Boolean).length); assert.ok(got.cards.every((x) => c.club.cards.includes(x.id)));
  assert.equal(c.coins, STARTING_COINS + got.fresh.filter((f) => !f).length * DUPLICATE_COINS, 'opening is free; a duplicate becomes coins');
  assert.throws(() => c.openPack(99), /no such pack/);
  assert.deepEqual(new Club('p2', store, seed).packs, c.packs, 'unopened packs are kept');
});

test('packs are bought with club coins and refused when the coins run out; a match adds coins and a pack', () => {
  const store = mem(); const c = new Club('p2b', store, seed);
  c.buyPack('bronze');
  assert.equal(c.coins, STARTING_COINS - PACKS.bronze.price); assert.equal(c.packs[c.packs.length - 1], 'bronze');
  assert.throws(() => c.buyPack('elite'), /club coins/);
  assert.equal(c.coins, STARTING_COINS - PACKS.bronze.price, 'a refused pack costs nothing');
  const n0 = c.packs.length; const got = c.matchPlayed();
  assert.equal(got.coins, MATCH_COINS); assert.ok(got.pack && got.pack in PACKS); assert.equal(c.packs.length, n0 + 1);
  assert.equal(c.coins, STARTING_COINS - PACKS.bronze.price + MATCH_COINS);
  assert.equal(new Club('p2b', store, seed).coins, c.coins, 'coins are kept');
  // the row never grows past its limit: coins still come, the pack doesn't
  while (c.packs.length < MAX_UNOPENED) c.matchPlayed();
  assert.equal(c.matchPlayed().pack, null); assert.equal(c.packs.length, MAX_UNOPENED);
  assert.throws(() => c.buyPack('bronze'), /Open some/);
  // every kind turns up from matches, bronze the most
  const seen: Record<string, number> = {}; const d = new Club('p2c', mem(), seed);
  for (let i = 0; i < 400; i++) { const p = d.matchPlayed().pack!; seen[p] = (seen[p] ?? 0) + 1; d.openPack(d.packs.length - 1); }
  assert.ok(seen.bronze > seen.silver && seen.silver > seen.gold && seen.gold > (seen.elite ?? 0), JSON.stringify(seen));
});

test('a club saved before packs were kept unopened is given the starter packs once', () => {
  const old = new Club('p2d', mem(), seed); const rec = { club: old.club, coins: 777 } as ClubRecord;
  let saved: ClubRecord | null = null; const c = new Club('p2d', { load: () => rec, save: (r) => { saved = JSON.parse(JSON.stringify(r)); } }, seed);
  assert.deepEqual(c.packs, STARTER_PACKS); assert.equal(c.coins, 777); assert.deepEqual(saved!.packs, STARTER_PACKS);
});

test('a new card goes where it improves the XI most; whoever it replaces is tried elsewhere, then benched', () => {
  const pool = allPlayers(); const by = (pos: string, lo: number, hi: number, not: string[] = []) => pool.find((p) => p.position === pos && p.rating >= lo && p.rating <= hi && !not.includes(p.id))!;
  const c = new Club('p2e', mem(), seed); const squad = { ...c.club.squad }; const cards = new Map(pool.map((p) => [p.id, p]));
  const old = cards.get(squad.ST!)!;
  // a much better striker: straight in at striker
  const st = by('ST', 88, 99); const moves = autoPlace(squad, cards, st);
  assert.equal(moves[0].card, st.id); assert.equal(moves[0].to, 'ST'); assert.equal(squad.ST, st.id);
  assert.equal(moves[moves.length - 1].to, null, 'the chain ends with somebody on the bench');
  assert.equal(new Set(Object.values(squad)).size, 11, 'nobody is in two slots');
  assert.ok(moves.some((m) => m.card === old.id), 'the striker he replaced was moved');
  // a keeper only ever goes in goal; a weak card is a sub
  const gk = by('GK', 88, 99); assert.equal(bestSpot(squad, cards, gk), 'GK');
  const weak = { ...by('CM', 50, 99), id: 'test:weak', rating: 40 }; cards.set(weak.id, weak); assert.equal(bestSpot(squad, cards, weak), null, 'a poor midfielder is a sub');
  // an empty slot is filled before anyone is replaced
  squad.LB = null; const lb = by('LB', 0, 99, Object.values(squad) as string[]); assert.equal(bestSpot(squad, cards, lb), 'LB');
  // out of position costs: a great striker is not put at centre-back over a decent centre-back
  const s2 = { ...c.club.squad }; const good = by('ST', 80, 84, Object.values(s2) as string[]);
  const spot = bestSpot(s2, cards, good); assert.ok(spot === 'ST' || spot === 'RW' || spot === 'LW' || spot === 'CM2', `striker to ${spot}`);
  assert.ok(slotValue(SLOTS_433.find((x) => x.id === 'CB1')!, good) < good.rating - 5);
});

test('a squad can only hold cards the club owns, once each', () => {
  const c = new Club('p3', mem(), seed);
  const squad = { ...c.club.squad };
  assert.throws(() => c.saveSquad({ ...squad, ST: 'not-a-card' }), /not owned/);
  const ids = Object.values(squad).filter((x): x is string => !!x);
  assert.throws(() => c.saveSquad({ ...squad, ST: ids[0], GK: ids[0] }), /duplicate/);
  assert.equal(c.saveSquad(squad, 'A very long club name that goes on and on').clubName.length, 24);
});

test('a rival squad is a full XI around your own rating, and not always on the same side of it', () => {
  const c = new Club('p4', mem(), seed);
  const rival = c.opponentSquad('x');
  assert.equal(rival.length, 11); assert.equal(rival[0].position, 'GK'); assert.equal(new Set(rival.map((p) => p.id)).size, 11);
  assert.deepEqual(c.opponentSquad('x').map((p) => p.id), rival.map((p) => p.id), 'the same seed gives the same rival');
  const standings = new Set<string>();
  for (let i = 0; i < 200; i++) { const r = c.opponentSquad(`s${i}`); assert.ok(Math.abs(squadAverage(r) - c.squadRating()) <= RIVAL_SPREAD + 3, `rival ${squadAverage(r)} v ${c.squadRating()}`); standings.add(standingFor(c.squadRating(), squadAverage(r))); }
  assert.ok(standings.size >= 2, 'the price of an Ultimate Team match moves with the rival drawn');
});

test('a damaged record falls back to a fresh club rather than breaking the game', () => {
  const c = new Club('p5', { load: () => ({ club: null as any, coins: NaN }), save: () => {} }, seed);
  assert.equal(c.coins, STARTING_COINS); assert.equal(c.squadCards().length, FUT_SLOTS.length);
  const d = new Club('p6', { load: () => ({ club: new Club('p6', mem(), seed).club, coins: -50.5 }), save: () => {} }, seed);
  assert.equal(d.coins, 0);
});
