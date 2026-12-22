import assert from 'node:assert/strict';
import { Match } from '../../src/game/match';
import { PITCH_11 } from '../../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../../shared/teams';
import { Rng } from '../../shared/rng';
import { generateMatchScript } from '../../shared/script';
import { BONES, type HighlightMeta, type ReplayFrame } from '../../shared/highlights';

/** A headless match until its first goal, recorded the way the game's view records it (and thinned to 15 fps). */
export function goalReplay(seed = 'h1') {
  const random = Math.random; const dice = new Rng(seed + 'm'); Math.random = () => dice.next();
  try {
    const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
    const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: generateMatchScript(new Rng(seed), 'kickoff', 'win', 2, 0.6), durationSec: 600, clockMinutes: 90,
      teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
    const rec: ReplayFrame[] = []; let t = 0; let goalAt = -1;
    m.on((e) => { if (e.type === 'goal' && goalAt < 0) goalAt = t; });
    for (let i = 0; i < 30 * 600 && !(goalAt >= 0 && t > goalAt + 2); i++) {
      m.update(1 / 30); t += 1 / 30;
      if (i % 2 === 0) rec.push({ t, ball: [m.ball.x, m.ball.y, m.ball.z], agents: m.agents.map((a) => {
        const p = new Float32Array(6 + BONES * 4); const pose = a.motion!.pose;
        p[0] = a.pos.x; p[1] = a.pos.z; p[2] = Math.atan2(a.heading.z, a.heading.x); p[3] = pose.pelvis.x; p[4] = pose.pelvis.y; p[5] = pose.pelvis.z;
        pose.q.forEach((q, j) => { p[6 + j * 4] = q.x; p[7 + j * 4] = q.y; p[8 + j * 4] = q.z; p[9 + j * 4] = q.w; }); return p;
      }) });
    }
    assert.ok(goalAt > 0, 'a goal');
    const frames = rec.filter((f) => f.t >= goalAt - 7 && f.t <= goalAt + 1.8);
    const goalFrame = frames.reduce((b, f, i) => (Math.abs(f.t - goalAt) < Math.abs(frames[b].t - goalAt) ? i : b), 0);
    const meta: HighlightMeta = { v: 1, mode: 'kickoff', surface: 'dry', pitch: [m.pitch.length, m.pitch.width], teams: [home.id, away.id], kits: ['h', 'h'],
      players: m.agents.map((a) => [a.team as 0 | 1, a.card.id]), scorer: m.lastScorer?.card.id ?? null, scorerTeam: (m.lastScorerTeam ?? 0) as 0 | 1,
      minute: 12, score: [m.teams[0].score, m.teams[1].score], goalFrame };
    return { meta, frames };
  } finally { Math.random = random; }
}

