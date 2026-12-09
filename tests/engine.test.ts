import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateMatchScript, generateFreeKickScript } from '../shared/script';
import { Rng } from '../shared/rng';
import { TEAMS, rosterOf, startingXI } from '../shared/teams';
import type { MatchTier } from '../shared/types';

test('match scripts always end with the tier result', () => {
  const tiers: MatchTier[] = ['loss', 'draw', 'win', 'otwin'];
  let ot = 0;
  for (let i = 0; i < 500; i++) for (const tier of tiers) for (const mode of ['kickoff', 'futsal'] as const) {
    const s = generateMatchScript(new Rng(`m${i}${tier}${mode}`), mode, tier, 2, 0.5);
    const { home, away } = s.finalScore;
    if (tier === 'loss') assert.ok(away > home);
    if (tier === 'draw') assert.equal(home, away);
    if (tier === 'win') assert.ok(home > away && home - away < 3);
    if (tier === 'otwin') assert.ok(s.overtime?.side === 'home' && home === away + 1, 'a win after regulation is by the golden goal');
    if (tier === 'draw') assert.ok(!s.overtime);
    if (s.overtime) {
      // level in regulation; the golden goal is extra, scheduled in overtime rather than as a timed event
      ot++; assert.ok(s.overtime.at > 0 && s.overtime.at < (mode === 'futsal' ? 50 : 75), 'the golden goal is due in time to come');
      const regHome = home - (s.overtime.side === 'home' ? 1 : 0), regAway = away - (s.overtime.side === 'away' ? 1 : 0);
      assert.equal(regHome, regAway, 'level after regulation');
    }
    assert.equal(s.events.length, home + away - (s.overtime ? 1 : 0));
    assert.equal(s.events.filter((e) => e.side === 'home').length, home - (s.overtime?.side === 'home' ? 1 : 0));
    for (let k = 1; k < s.events.length; k++) assert.ok(s.events[k].t >= s.events[k - 1].t);
  }
  assert.ok(ot > 1000, 'decided after regulation: every otwin, and some defeats, in both modes');
});

test('free kick decision trees are decisive and consistent with the tier', () => {
  for (let i = 0; i < 500; i++) for (const tier of ['loss', 'win'] as const) {
    const s = generateFreeKickScript(new Rng(`fk${i}${tier}`), tier, 1.92);
    const last = s.rounds[s.rounds.length - 1];
    for (const r of s.rounds) {
      if (tier === 'loss') { assert.equal(r.ifPlayerScores, 'score'); assert.ok(!r.goalMagnet); if (r.keeperWall) assert.equal(r.ifPlayerMisses, 'score'); }
      else { assert.equal(r.ifPlayerScores, 'miss'); assert.equal(r.ifPlayerMisses, 'miss'); assert.ok(!r.keeperWall); }
    }
    if (tier === 'loss') assert.ok(last.keeperWall && last.ifPlayerMisses === 'score');
    else assert.ok(last.goalMagnet);
  }
});

test('rosters are deterministic and well formed', () => {
  for (const t of TEAMS) {
    const r = rosterOf(t.id);
    assert.equal(r.length, 18);
    assert.deepEqual(r.map((p) => p.name), rosterOf(t.id).map((p) => p.name));
    const xi = startingXI(r);
    assert.equal(xi.length, 11);
    assert.equal(new Set(xi.map((p) => p.id)).size, 11);
    assert.equal(xi[0].position, 'GK');
  }
});
