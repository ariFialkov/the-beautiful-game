import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
import { CrowdDirector, type CrowdSink } from '../src/app/crowdDirector';

const CHANTS: CrowdSink['chants'] = {
  offside: { about: 'player', when: ['any'], slots: [{ slot: 'P4' }] }, wanker: { about: 'player', when: ['any'], slots: [{ slot: 'P2' }, { slot: 'P2' }] },
  willy: { about: 'player', when: ['any'], slots: [{ slot: 'P4' }] }, score: { about: 'player', when: ['winning'], slots: [{ slot: 'P2' }, { slot: 'P2' }, { slot: 'P2' }] },
  shit: { about: 'team', when: ['any'], slots: [] }, whoareya: { about: 'team', when: ['early'], slots: [] }, cheating: { about: 'team', when: ['foul-against'], slots: [{ slot: 'T2' }, { slot: 'T2' }] },
  referee: { about: 'ref', when: ['card-against'], slots: [] }, notsinging: { about: 'team', when: ['goal-for'], slots: [] }, easy: { about: 'team', when: ['comfortable'], slots: [] },
  sneaking: { about: 'team', when: ['late-winning'], slots: [] }, sitdown: { about: 'team', when: ['any'], slots: [] }, goalkick: { about: 'keeper', when: ['goalkick-against'], slots: [] },
  comeon: { about: 'own', when: ['any'], slots: [{ slot: 'T2', own: true }, { slot: 'T2', own: true }] },
};
class Recorder implements CrowdSink {
  shots: Array<{ kind: string; gain: number; at: number; distant?: boolean }> = []; sung: Array<{ id: string; player?: string; teamId: string; at: number }> = [];
  beds = { calm: 0, roar: 0, boo: 0 }; t = 0; until = 0; known = new Set<string>();
  chants = CHANTS;
  setBeds(calm: number, roar: number, boo: number) { this.beds = { calm, roar, boo }; }
  shot(kind: any, gain = 1, _d = 0, o: { distant?: boolean } = {}) { this.shots.push({ kind, gain, at: this.t, distant: o.distant }); }
  async chant(id: string, names: { teamId: string; own: string; player?: string }) { this.sung.push({ id, ...names, at: this.t }); this.until = this.t + 8; return true; }
  chanting() { return this.t < this.until; }
  hasTeam() { return true; }
  hasPlayer(_t: string, card: string) { return this.known.has(card); }
}
function setup() {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 600, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  const r = new Recorder(); for (const a of m.teams[1].agents.slice(0, 3)) r.known.add(a.card.id);
  const d = new CrowdDirector(m, r, 0);
  const run = (secs: number) => { for (let i = 0; i < secs * 30; i++) { m.update(1 / 30); r.t += 1 / 30; d.update(1 / 30); } };
  return { m, r, d, run };
}

test('crowd: the ground sings in the lulls, one chant at a time, naming only opposition players it knows who are on', () => {
  const random = Math.random; let s = 20261222; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  try {
    const { m, r, run } = setup(); run(240);
    console.log(`  4 minutes of play: ${r.sung.length} chants (${r.sung.map((c) => c.id).join(', ')}), ${r.shots.length} reactions`);
    assert.ok(r.sung.length >= 2 && r.sung.length <= 8, `${r.sung.length} chants in 4 minutes`);
    for (let i = 1; i < r.sung.length; i++) assert.ok(r.sung[i].at - r.sung[i - 1].at >= 8, 'no chant over another');
    const away = new Set(m.teams[1].agents.map((a) => a.card.id));
    for (const c of r.sung) { assert.equal(c.teamId, 'mad-blancos'); assert.equal(c.own, 'lon-royals'); if (c.player) assert.ok(away.has(c.player) && r.known.has(c.player), `${c.id} names ${c.player}`); }
  } finally { Math.random = random; }
});

test('crowd: a home goal is a roar and the roar bed swells; an away goal a distant cheer and a hush; fouls on the home side are booed', () => {
  const random = Math.random; let sd = 20261223; Math.random = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  try {
  const { m, r, run } = setup(); run(5);
  (m as any).emit({ type: 'goal', team: 0, scorer: m.teams[0].agents[9] }); run(1);
  assert.ok(r.shots.some((s) => s.kind === 'goal' && !s.distant), 'the home roar'); assert.ok(r.beds.roar > 0.5, `roar bed ${r.beds.roar.toFixed(2)}`);
  run(30); assert.ok(r.sung.some((c) => c.id === 'notsinging' || c.id === 'easy' || c.id === 'score'), `a chant to rub it in (${r.sung.map((c) => c.id)})`);
  r.shots = []; (m as any).emit({ type: 'goal', team: 1, scorer: m.teams[1].agents[9] }); run(1);
  assert.ok(r.shots.some((s) => s.kind === 'goal' && s.distant), 'the away end cheers, far off');
  assert.ok(r.beds.calm < 0.7, `the ground goes quiet (${r.beds.calm.toFixed(2)})`);
  r.shots = []; (m as any).emit({ type: 'foul', by: m.teams[1].agents[5], on: m.teams[0].agents[8], penalty: false, card: 'yellow' }); run(1);
  assert.ok(r.shots.some((s) => s.kind === 'boo') && r.shots.some((s) => s.kind === 'whistles'), 'booed and whistled');
  r.shots = []; (m as any).emit({ type: 'kick', kind: 'shoot', power: 1, agent: m.teams[0].agents[9] }); run(1); (m as any).emit({ type: 'out', kind: 'goalkick' }); run(0.2);
  assert.ok(r.shots.some((s) => s.kind === 'ooh' || s.kind === 'huuu'), 'a home shot just wide: ooh');
  } finally { Math.random = random; }
});

test('crowd: the roar follows the danger, louder as the home side gets close to goal', () => {
  const { m, r, d, run } = setup(); run(3);
  const b = m.ball; const at = m.teams[0].attackDir; const att = m.teams[0].agents[9];
  const roarAt = (x: number) => {
    for (let i = 0; i < 90; i++) { att.pos = { x, z: 0 }; b.x = x + at * 0.3; b.z = 0; b.owner = att; b.lastTouchTeam = 0; (m as any).phase = 'play'; d.update(1 / 30); }
    return r.beds.roar;
  };
  const lv = [0, 25, 40, 48].map((u) => roarAt(at * u));
  console.log(`  roar with the home side on the ball at the halfway line, 27 m, 12 m and 4.5 m out: ${lv.map((v) => v.toFixed(2)).join(', ')}`);
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i] >= lv[i - 1], 'louder the closer');
  assert.ok(lv[0] < 0.05 && lv[3] > 0.6, 'quiet in midfield, roaring in the box');
});
