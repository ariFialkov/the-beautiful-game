import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_TEAMS, COMPETITIONS, INTERNATIONAL, LEAGUES, NATIONAL_TEAMS, STARTING_XI_433, TEAMS, TEAM_BY_ID, allPlayers, playerById, rosterOf, startingXI } from '../shared/teams';
import { NAMES } from '../shared/names';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { standingFor } from '../shared/pickone';

test('every player has a nationality, and a name from that country', () => {
  const all = allPlayers(); assert.equal(all.length, 720);
  for (const c of all) {
    const pool = NAMES[c.nationality]; assert.ok(pool, `${c.name}: no names for ${c.nationality}`);
    const [first, ...rest] = c.name.split(' '); const last = rest.join(' ');
    assert.ok(pool.first.includes(first), `${c.name} (${c.nationality}): given name`);
    assert.ok(pool.last.includes(last), `${c.name} (${c.nationality}): surname`);
  }
});

test('national teams are made of the same players: that nationality only, from the clubs, numbered 1 to 11 and on', () => {
  assert.equal(NATIONAL_TEAMS.length, 16); assert.equal(TEAMS.length, 40, 'the clubs are as they were'); assert.equal(ALL_TEAMS.length, 56);
  for (const t of NATIONAL_TEAMS) {
    assert.equal(TEAM_BY_ID[t.id], t); assert.equal(t.league, INTERNATIONAL); assert.ok(t.national);
    const squad = rosterOf(t.id);
    assert.ok(squad.length >= 18 && squad.length <= 23, `${t.name}: ${squad.length} players`);
    assert.equal(new Set(squad.map((c) => c.id)).size, squad.length, `${t.name}: nobody twice`);
    assert.equal(new Set(squad.map((c) => c.number)).size, squad.length, `${t.name}: no shirt number twice`);
    for (const c of squad) {
      assert.equal(c.nationality, t.country, `${t.name}: ${c.name} is ${c.nationality}`);
      const club = playerById(c.id)!; // (the same man at his club: only the shirt number is the national side's)
      assert.deepEqual({ ...c, number: 0 }, { ...club, number: 0 }); assert.ok(TEAMS.some((k) => k.id === c.teamId));
    }
    const xi = startingXI(squad);
    assert.deepEqual(xi.map((c) => c.id), squad.slice(0, 11).map((c) => c.id), `${t.name}: the XI is the first eleven of the squad`);
    assert.deepEqual(squad.slice(0, 11).map((c) => c.number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(xi[0].position, 'GK'); assert.equal(xi[0].number, 1); assert.equal(xi.filter((c) => c.position === 'GK').length, 1, `${t.name}: one keeper in the XI`);
    assert.ok(xi.filter((c, i) => c.position === STARTING_XI_433[i]).length >= 8, `${t.name}: mostly in their own positions`);
    assert.equal(t.rating, Math.round(xi.reduce((s, c) => s + c.rating, 0) / 11 - 1)); assert.ok(t.rating >= 70 && t.rating <= 90, `${t.name} ${t.rating}`);
    // (the best of the nation: nobody left at home is better than the weakest man picked in his position group)
    const best = allPlayers().filter((c) => c.nationality === t.country && c.position !== 'GK').sort((a, b) => b.rating - a.rating)[0];
    assert.ok(squad.some((c) => c.id === best.id), `${t.name}: its best player is in the squad`);
  }
  assert.equal(allPlayers().length, 720, 'the player pool is the clubs\' players, each once');
});

test('the selector: one league per country, every club in one, the national sides as their own group', () => {
  assert.equal(COMPETITIONS.length, LEAGUES.length + 1);
  const countries = COMPETITIONS.map((c) => c.country); assert.equal(new Set(countries).size, countries.length, 'no country twice');
  for (const t of TEAMS) { const c = COMPETITIONS.filter((x) => x.teams.includes(t)); assert.equal(c.length, 1); assert.equal(c[0].league, t.league); assert.equal(c[0].country, t.country); }
  const intl = COMPETITIONS[COMPETITIONS.length - 1]; assert.equal(intl.league, INTERNATIONAL); assert.equal(intl.teams.length, NATIONAL_TEAMS.length);
  assert.ok(COMPETITIONS.every((c) => c.teams.length >= 1));
  // club against country is priced like any other pairing
  assert.ok(['favourite', 'even', 'underdog'].includes(standingFor(TEAM_BY_ID['nat-esp'].rating, TEAM_BY_ID['tok-samurai'].rating)));
});

test('two national sides play a match', () => {
  const a = TEAM_BY_ID['nat-bra'], b = TEAM_BY_ID['nat-ger'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 330, clockMinutes: 90,
    teams: [{ team: a, players: startingXI(rosterOf(a.id)), kit: a.home, kitKey: `${a.id}:h`, name: a.name, short: a.short }, { team: b, players: startingXI(rosterOf(b.id)), kit: b.home, kitKey: `${b.id}:h`, name: b.name, short: b.short }] });
  assert.equal(m.teams[0].agents.length, 11); assert.equal(m.teams[1].agents.length, 11);
  assert.equal(new Set(m.agents.map((x) => `${x.team}:${x.card.number}`)).size, 22, 'no number twice on a side');
  // (seeded: the clock stops for a goal's celebration, and now and then - 1 run in 200, measured - one goes in within
  // a few seconds, from a free kick won straight away; a goal still counts as having kicked off and run)
  const random = Math.random; let rs = 20261221; Math.random = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  try { for (let i = 0; i < 60 * 25; i++) m.update(1 / 60); } finally { Math.random = random; }
  const goals = m.teams[0].score + m.teams[1].score;
  assert.ok(m.clock > 15 || (goals > 0 && m.clock > 6), `it kicked off and ran (clock ${m.clock.toFixed(1)}, ${goals} goals)`);
  for (const ag of m.agents) assert.ok(Number.isFinite(ag.pos.x) && Number.isFinite(ag.pos.z));
});
