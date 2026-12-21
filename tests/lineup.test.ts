import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, type TeamSetup } from '../src/game/match';
import { PITCH_11, PITCH_FUTSAL } from '../src/game/pitch';
import { formationById, FORMATIONS_11, FORMATIONS_FUTSAL } from '../src/game/tactics';
import { benchOf, defaultLineup, futsalFive, resolveLineup } from '../src/game/lineup';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const setup = (id: string, players: TeamSetup['players'], formation: string, ordered: boolean): TeamSetup => { const t = TEAM_BY_ID[id]; return { team: t, players, kit: t.home, kitKey: `${id}:h`, name: t.name, short: t.short, tactics: { formation }, ordered }; };
const match = (home: TeamSetup, futsal = false) => { const a = TEAM_BY_ID['mad-blancos']; const xi = startingXI(rosterOf(a.id));
  return new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: futsal ? 'futsal' : 'kickoff', humanTeam: 0, script: null, durationSec: 300, clockMinutes: 90, teams: [home, setup(a.id, futsal ? futsalFive(xi) : xi, futsal ? '1-2-1' : '4-3-3', false)] }); };

test('the usual line-up is exactly what the match fielded before line-ups could be set', () => {
  for (const [futsal, forms] of [[false, FORMATIONS_11], [true, FORMATIONS_FUTSAL]] as const) for (const f of forms) for (const id of ['lon-royals', 'nat-bra', 'tok-samurai']) {
    const xi = startingXI(rosterOf(id));
    const old = match(setup(id, futsal ? futsalFive(xi) : xi, f.id, false), futsal).teams[0].agents.map((a) => `${a.role}:${a.card.id}`);
    const lu = defaultLineup(id, futsal, f.id);
    const now = match(setup(id, lu, f.id, true), futsal).teams[0].agents.map((a) => `${a.role}:${a.card.id}`);
    assert.deepEqual(now.slice().sort(), old.slice().sort(), `${id} ${f.id}`);
  }
});

test('an ordered line-up starts every player in the slot he was put in', () => {
  const f = formationById('3-5-2', false); const lu = defaultLineup('lon-royals', false, f.id).slice();
  const bench = benchOf('lon-royals', lu); lu[9] = bench[0]; const t = lu[1]; lu[1] = lu[10]; lu[10] = t; // (a sub on up front; a centre-back and a striker swapped)
  const m = match(setup('lon-royals', lu, f.id, true));
  m.teams[0].agents.forEach((a, i) => { assert.equal(a.card.id, lu[i].id); assert.equal(a.role, f.slots[i].role); assert.deepEqual(a.home, { x: f.slots[i].x, z: f.slots[i].z }); });
  assert.ok(m.teams[0].agents[0].isGK && m.teams[0].agents.filter((a) => a.isGK).length === 1);
});

test('a saved line-up: kept for its formation, refitted (same players) for another, dropped if it no longer fits the squad', () => {
  const lu = defaultLineup('nat-esp', false, '4-3-3').slice(); const sub = benchOf('nat-esp', lu)[0]; lu[3] = sub;
  const saved = { f: '4-3-3', ids: lu.map((c) => c.id) };
  assert.deepEqual(resolveLineup('nat-esp', false, '4-3-3', saved).map((c) => c.id), saved.ids);
  for (const f of FORMATIONS_11) {
    const r = resolveLineup('nat-esp', false, f.id, saved);
    assert.equal(r.length, 11); assert.deepEqual(r.map((c) => c.id).sort(), saved.ids.slice().sort(), `${f.id}: the same eleven`);
    assert.equal(r[0].id, lu[0].id, `${f.id}: the keeper stays in goal`);
  }
  const usual = defaultLineup('nat-esp', false, '4-4-2').map((c) => c.id);
  assert.deepEqual(resolveLineup('nat-esp', false, '4-4-2', { f: '4-3-3', ids: [...saved.ids.slice(0, 10), 'nope:1'] }).map((c) => c.id), usual, 'a card not in the squad');
  assert.deepEqual(resolveLineup('nat-esp', false, '4-4-2', { f: '4-3-3', ids: [...saved.ids.slice(0, 10), saved.ids[0]] }).map((c) => c.id), usual, 'a player twice');
  assert.deepEqual(resolveLineup('nat-esp', false, '4-4-2', { f: '4-3-3', ids: saved.ids.slice(0, 10) }).map((c) => c.id), usual, 'one short');
  // futsal: five, from the whole squad
  const five = defaultLineup('lon-royals', true, '2-2'); assert.equal(five.length, 5);
  assert.equal(benchOf('lon-royals', five).length, rosterOf('lon-royals').length - 5);
});
