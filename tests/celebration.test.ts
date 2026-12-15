import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import { generateMatchScript } from '../shared/script';
import { Rng } from '../shared/rng';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

function goal(style: string) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const script = generateMatchScript(new Rng('celeb-' + style), 'kickoff', 'draw', 2, 0.6);
  const hx = startingXI(rosterOf(home.id)), ax = startingXI(rosterOf(away.id));
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script, durationSec: script.durationSec, clockMinutes: 90,
    teams: [{ team: home, players: hx, kit: home.home, kitKey: home.id + ':h', name: home.name, short: home.short }, { team: away, players: ax, kit: away.home, kitKey: away.id + ':h', name: away.name, short: away.short }] });
  for (let i = 0; i < 120; i++) m.update(1 / 60);
  const t = m.teams[0]; const st = t.agents.find((a) => a.role === 'ST') ?? t.agents[10];
  st.pos = { x: t.attackDir * 40, z: 6 }; st.prevPos = { ...st.pos }; st.vel = { x: t.attackDir * 6, z: -1 }; st.action = null;
  m.ball.owner = null; m.ball.lastTouch = st; m.ball.lastTouchTeam = 0; m.ball.lastTouchTime = m.time;
  m.scoreGoal(0); const c = m.celebration!; c.style = style as typeof c.style; st.action!.data.style = style;
  return { m, st };
}

test('every celebration plays through: run, finale, huddle, back for the restart', () => {
  for (const style of ['slide', 'pump', 'leap', 'plane', 'sky', 'ear', 'badge', 'wide']) {
    const { m, st } = goal(style); const stages = new Set<string>(); let maxTurn = 0;
    for (let i = 0; i < 60 * 9 && m.phase === 'goal'; i++) {
      m.update(1 / 60); if (m.celebration) stages.add(m.celebration.stage);
      for (const a of m.agents) {
        assert.ok(Number.isFinite(a.pos.x) && Number.isFinite(a.pos.z), `${style}: positions finite`);
        if (a.action?.type !== 'celebrate' || !a.motion) continue;
        const p = a.motion.pose.q, q = a.motion.prev.q;
        for (let b = 1; b < p.length; b++) maxTurn = Math.max(maxTurn, 2 * Math.acos(Math.min(1, Math.abs(p[b].dot(q[b])))));
      }
    }
    assert.notEqual(m.phase, 'goal', `${style}: the celebration ends`);
    for (const s of ['run', 'finale', 'mob']) assert.ok(stages.has(s), `${style}: reaches ${s}`);
    // no joint snaps: every limb moves less than ~20 degrees a frame (a sprinting leg's swing)
    assert.ok(maxTurn < 0.35, `${style}: smooth (max ${(maxTurn * 57.3).toFixed(1)} deg/frame)`);
    void st;
  }
});

test('the celebration can be skipped, but not by a press as the ball goes in', () => {
  const { m } = goal('pump');
  m.update(1 / 60); m.skipCelebration(); assert.ok(m.phaseTimer > 7, 'an instant press is ignored');
  for (let i = 0; i < 90; i++) m.update(1 / 60);
  m.skipCelebration(); for (let i = 0; i < 10; i++) m.update(1 / 60);
  assert.notEqual(m.phase, 'goal', 'skipped on to the restart');
});
