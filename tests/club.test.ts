import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Club, FUT_SLOTS, MATCH_COINS, PACKS, RIVAL_SPREAD, STARTING_COINS, squadAverage, type ClubRecord } from '../shared/club';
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

test('packs cost club coins, add their cards and are refused when the coins run out', () => {
  const store = mem(); const c = new Club('p2', store, seed);
  const before = c.club.cards.length;
  const cards = c.openPack('gold');
  assert.equal(cards.length, 5); assert.equal(c.coins, STARTING_COINS - PACKS.gold.price);
  assert.ok(c.club.cards.length >= before && cards.every((x) => c.club.cards.includes(x.id)));
  assert.throws(() => c.openPack('elite'), /club coins/);
  assert.equal(c.coins, STARTING_COINS - PACKS.gold.price, 'a refused pack costs nothing');
  assert.equal(c.matchPlayed(), MATCH_COINS); assert.equal(c.coins, STARTING_COINS - PACKS.gold.price + MATCH_COINS);
  assert.equal(new Club('p2', store, seed).coins, c.coins, 'coins are kept');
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
