import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11 } from '../src/game/pitch';
import type { SurfaceId } from '../src/game/surface';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';
import { PitchSfx, type SfxSink } from '../src/app/pitchSfx';
import type { PlayOpts } from '../src/app/sfx';

class Recorder implements SfxSink {
  played: Array<{ name: string } & PlayOpts> = [];
  play(name: string, o: PlayOpts = {}) { this.played.push({ name, ...o }); return 0.2; }
  has() { return true; }
  count(name: string) { return this.played.filter((p) => p.name === name).length; }
}
function run(surface: SurfaceId, secs: number, also?: (m: Match, sfx: PitchSfx) => void) {
  const random = Math.random; let s = 4242; Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  try {
    const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
    const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 600, clockMinutes: 90, surface,
      teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
    const r = new Recorder();
    const sfx = new PitchSfx(m, r, () => ({ x: 0, y: 25, z: 60, rx: 1, rz: 0 }));
    for (let i = 0; i < secs * 30; i++) { m.update(1 / 30); sfx.update(1 / 30); }
    also?.(m, sfx);
    sfx.dispose();
    return r;
  } finally { Math.random = random; }
}

test('pitch sound: kicks, touches, footsteps and bounces on grass, subtle and placed', () => {
  const r = run('dry', 90);
  assert.ok(r.count('kick') >= 15, `kicks ${r.count('kick')}`);
  assert.ok(r.count('touch') >= 5, `touches ${r.count('touch')}`);
  assert.ok(r.count('bounce') >= 3, `bounces ${r.count('bounce')}`);
  const steps = r.count('step.grass');
  // a texture of footsteps near the ball, held to a budget (not every foot of twenty-two players)
  assert.ok(steps > 200 && steps < 90 * 15, `steps ${steps}`);
  for (const p of r.played) {
    assert.ok((p.gain ?? 1) <= 0.65, `${p.name} too loud: ${p.gain}`);
    assert.ok(Math.abs(p.pan ?? 0) <= 0.8, `${p.name} pan ${p.pan}`);
  }
  assert.equal(r.count('step.snow') + r.count('step.court') + r.count('kick.hall'), 0);
});

test('pitch sound: the surface picks the kit (snow is muffled; the hall has its own floor)', () => {
  const snow = run('snow', 40);
  assert.ok(snow.count('step.snow') > 50, `snow steps ${snow.count('step.snow')}`);
  assert.equal(snow.count('step.grass'), 0);
  assert.ok(snow.played.filter((p) => p.name !== 'post').every((p) => p.lowpass && p.lowpass < 6000), 'snow muffles');
  const court = run('court', 40);
  assert.ok(court.count('step.court') > 50 && court.count('kick.hall') > 3, `court ${court.count('step.court')} ${court.count('kick.hall')}`);
  assert.equal(court.count('kick') + court.count('step.grass'), 0);
});

test('pitch sound: a shot is struck harder than a pass is played', () => {
  const r = run('dry', 1, (m, sfx) => {
    const a = m.teams[0].agents[9]; m.ball.x = a.pos.x; m.ball.z = a.pos.z;
    (m as any).emit({ type: 'kick', kind: 'pass', power: 0.3, agent: a });
    sfx.update(0.1);
    (m as any).emit({ type: 'kick', kind: 'shoot', power: 1, agent: m.teams[0].agents[10] });
  });
  const k = r.played.filter((p) => p.name === 'kick'); const pass = k[k.length - 2], shot = k[k.length - 1];
  assert.ok(shot.gain! > pass.gain! * 1.5 && shot.rate! < pass.rate! + 0.02, `pass ${pass.gain} shot ${shot.gain}`);
});
