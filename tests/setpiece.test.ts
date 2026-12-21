import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/game/match';
import { PITCH_11, v2 } from '../src/game/pitch';
import { TEAM_BY_ID, rosterOf, startingXI } from '../shared/teams';

const btn = (down = false, justPressed = false, justReleased = false) => ({ down, justPressed, justReleased });
const pad = (o: Record<string, any> = {}) => ({ move: { x: 0, y: 0 }, sprint: btn(), pass: btn(), shoot: btn(), through: btn(), lob: btn(), switch: btn(), slide: btn(), finesse: btn(), shield: btn(), aim: { x: 0, y: 0 }, ...o }) as any;

function match(human: number | null) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const m = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: human, script: null, durationSec: 3000, clockMinutes: 90,
    teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: startingXI(rosterOf(away.id)), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] });
  for (let i = 0; i < 30; i++) m.update(1 / 60, human === null ? undefined : pad());
  return m;
}
/** A free kick to the home side, `dist` m from goal and `z` across. The camera sits behind the taker (as in the game). */
function freeKick(m: Match, dist: number, z: number) {
  const at = m.teams[0].attackDir;
  (m as any).restart('freekick', 0, { x: at * (52.5 - dist), z });
  m.controlBasis = { right: { x: 0, z: at }, forward: { x: at, z: 0 } };
  return m.freeKick!;
}

test('free kick: a full wall close in, a short one wide, none when it can only be passed', () => {
  const m = match(null); const fk = freeKick(m, 19, -3);
  assert.ok(fk.direct, 'a shooting chance');
  assert.equal(fk.wall.length, 5);
  const gx = m.teams[0].attackDir * 52.5;
  for (const p of fk.wallSpots) {
    assert.ok(v2.dist(p, fk.pos) >= 9.15, 'the wall is the full distance away');
    assert.ok(Math.abs(p.x - fk.pos.x) < Math.abs(gx - fk.pos.x), 'between the ball and the goal');
  }
  for (const a of fk.wall) assert.ok(v2.dist(a.pos, fk.pos) >= 9.15 && a.team === 1);
  // the wall covers the near post; the keeper shades to the other side
  assert.equal(fk.nearSide, -1);
  assert.ok(fk.keeperZ > 0.4, `keeper at z ${fk.keeperZ}`);
  assert.equal(freeKick(match(null), 28, 2).wall.length, 3);
  const far = freeKick(match(null), 55, 10);
  assert.ok(!far.direct && far.wall.length === 0, 'a free kick from deep: no wall');
});

test('free kick: the human lines it up at leisure, aims, draws spin in the run-up and strikes it; the wall jumps', () => {
  const m = match(0); const fk = freeKick(m, 22, 3);
  const taker = fk.taker; assert.equal(m.controlled, taker);
  // nothing happens on its own: no auto-pilot, no kick
  for (let i = 0; i < 60 * 6; i++) m.update(1 / 60, pad());
  assert.ok(m.freeKick && !m.autopilot && m.ball.owner === taker, 'still waiting for the taker');
  // the stick moves the aim across the goal (to the right of the screen, and up)
  const z0 = fk.aim.z, y0 = fk.aim.y;
  for (let i = 0; i < 20; i++) m.update(1 / 60, pad({ move: { x: 1, y: 0.5 } }));
  const right = m.stickToWorld(1, 0);
  assert.ok((fk.aim.z - z0) * Math.sign(right.z) > 0.6 && fk.aim.y > y0 + 0.2, 'aim moved right and up');
  // hold shoot for power, then release
  for (let i = 0; i < 36; i++) m.update(1 / 60, pad({ shoot: btn(true, i === 0) }));
  assert.equal(m.charge?.kind, 'fk');
  m.update(1 / 60, pad({ shoot: btn(false, false, true) }));
  // the run-up: long enough to draw spin on it (down, round the right-hand side, up: curl to the left)
  assert.equal(fk.stage, 'runup');
  for (const [x, y] of [[0, -1], [0.7, -0.7], [1, 0], [0.7, 0.7], [0, 1], [0, 0]]) for (let i = 0; i < 4; i++) m.update(1 / 60, pad({ aim: { x, y } }));
  assert.equal(fk.spin.spin.kind, 'curlL');
  assert.ok(!(m.ball.lastTouch === taker && !m.ball.owner), 'not struck yet: still in the run-up');
  let struck = false, jumped = false; const t0 = m.time;
  for (let i = 0; i < 150 && !struck; i++) { m.update(1 / 60, pad()); struck = m.ball.lastTouch === taker && !m.ball.owner; }
  assert.ok(m.time - t0 > 0.6, 'a measured run-up');
  assert.ok(struck, 'the taker steps up and strikes it');
  assert.equal(m.freeKick, null, 'the free kick is over once it is struck');
  for (const w of fk.wall) jumped ||= w.action?.type === 'header';
  assert.ok(jumped, 'the wall jumps');
  assert.ok(m.ball.inFlightShot, 'a shot at goal');
});

test('free kick: curl bends the ball the way it is set (round the wall) and it still finds the aim', () => {
  for (const curl of [1, -1]) {
    const m = match(0); const fk = freeKick(m, 24, 0);
    for (const w of fk.wall) { w.pos = { x: w.pos.x, z: 30 }; w.prevPos = { ...w.pos }; } // (out of the way)
    const gk = m.teams[1].agents[0]; gk.pos = { x: 0, z: -30 }; gk.prevPos = { ...gk.pos };
    for (let i = 0; i < 70; i++) m.update(1 / 60, pad());
    const taker = fk.taker; const at = m.teams[0].attackDir;
    m.takeFreeKickShot(taker, 0.6, 2.2, 1.5, curl);
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i < 60 * 3; i++) {
      m.update(1 / 60, pad()); const b = m.ball;
      if (b.lastTouch === taker && !b.owner) pts.push({ x: b.x, z: b.z });
      if (pts.length && Math.abs(b.x) > 52.5) break;
    }
    assert.ok(pts.length > 10 && Math.abs(pts[pts.length - 1].x) > 52.5, 'the strike reaches the goal line');
    const s0 = pts[0], s1 = pts[pts.length - 1];
    assert.ok(Math.abs(s1.z - 2.2) < 1.2, `curl ${curl}: crossed at z ${s1.z.toFixed(2)} (aimed 2.2)`);
    // the arc's side of the straight line: a ball bending to the taker's right bows out to his left
    const chord = v2.norm(v2.sub(s1, s0)); const rightOf = { x: -chord.z, z: chord.x }; void at;
    let bow = 0; for (const p of pts) { const off = (p.x - s0.x) * rightOf.x + (p.z - s0.z) * rightOf.z; if (Math.abs(off) > Math.abs(bow)) bow = off; }
    assert.ok(Math.abs(bow) > 0.4, `it bends (${bow.toFixed(2)} m)`);
    assert.equal(Math.sign(bow), -curl, `curl ${curl} bows ${bow.toFixed(2)} m`);
  }
});

test('free kick: a bot taker lines it up, then strikes over or round the wall', () => {
  // (seeded: ten kicks is a small sample, and an unlucky run of them could fall under the bar by chance)
  const random = Math.random; let rs = 20261221; Math.random = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  try {
  let cleared = 0, shots = 0, waited = true;
  for (let k = 0; k < 10; k++) {
    const m = match(null); const fk = freeKick(m, 18 + (k % 4) * 3, (k % 5) - 2); const wall = fk.wall.slice(); const t0 = m.time;
    let kickAt = -1, hitWall = false;
    for (let i = 0; i < 60 * 7; i++) {
      m.update(1 / 60); const b = m.ball;
      if (kickAt < 0 && m.lastFreeKick) kickAt = m.time - t0;
      if (kickAt > 0 && wall.includes(b.lastTouch as any)) hitWall = true;
      if (kickAt > 0 && (Math.abs(b.x) > 52.6 || b.lastTouch?.isGK)) break;
    }
    if (kickAt > 0 && kickAt < 2.5) waited = false;
    if (kickAt > 0 && m.lastFreeKick?.direct) { shots++; if (!hitWall) cleared++; } // (a bot may play it short instead)
  }
  assert.ok(waited, 'the taker takes a moment over it');
  console.log(`  cleared the wall ${cleared}/${shots}`);
  assert.ok(shots >= 5 && cleared >= shots * 0.8, `cleared the wall ${cleared}/${shots}`);
  } finally { Math.random = random; }
});

// ---------------------------------------------------------------- penalties
function penaltyMatch(human: number | null) {
  const m = match(human); const at = m.teams[0].attackDir;
  (m as any).restart('penalty', 0, { x: at * (52.5 - 11), z: 0 });
  m.controlBasis = { right: { x: 0, z: at }, forward: { x: at, z: 0 } };
  return { m, at, pen: m.penalty! };
}
test('penalty: you aim (the cursor springs back to the middle), hold for power, and a well-timed second press puts it where you aimed', () => {
  let greens = 0, goals = 0;
  // (the keeper still saves some well-placed kicks, mostly when he guesses the right way: about 27% of them, measured
  // over 240. Seeded, so it's the rate and not the luck of one run that decides: unseeded, 24 kicks at that rate fall
  // short of the bar below in about one run in 14)
  const N = 24; const random = Math.random; let seed = 20261216; Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  try {
  for (let k = 0; k < N; k++) {
    const { m, pen } = penaltyMatch(0);
    for (let i = 0; i < 60 * 3 && m.phase !== 'play'; i++) m.update(1 / 60, pad());
    // the cursor follows the stick, then comes back when it's let go
    for (let i = 0; i < 30; i++) m.update(1 / 60, pad({ move: { x: 1, y: 0 } }));
    assert.ok(Math.abs(pen.aim.z) > 3, 'the cursor went to the side');
    for (let i = 0; i < 40; i++) m.update(1 / 60, pad());
    assert.ok(Math.abs(pen.aim.z) < 0.4, 'and sprang back to the middle');
    // aim bottom right, hold for power, release, then the second press timed to the strike
    const aimIn = { x: 0.85, y: -0.6 };
    for (let i = 0; i < 30; i++) m.update(1 / 60, pad({ move: aimIn, shoot: btn(true, i === 0) }));
    m.update(1 / 60, pad({ move: aimIn, shoot: btn(false, false, true) }));
    assert.equal(pen.stage, 'runup');
    let pressed = false, scored = false; m.on((e) => { if (e.type === 'goal' && e.team === 0) scored = true; });
    for (let i = 0; i < 60 * 3; i++) {
      const tm = m.penaltyTiming(); const now = !pressed && tm && tm.progress >= (tm.green[0] + tm.green[1]) / 2;
      m.update(1 / 60, pad({ move: aimIn, shoot: btn(!!now, !!now) })); if (now) pressed = true;
      if (scored) break;
    }
    if (pen.result === 'green') greens++; if (scored) goals++;
  }
  } finally { Math.random = random; }
  console.log(`  ${greens}/${N} green, ${goals}/${N} scored`);
  assert.ok(greens >= N * 2 / 3, 'pressing on the green zone is green timing');
  assert.ok(goals >= N * 0.6, `well-taken penalties go in (${goals}/${N})`);
});
test("penalty: facing one, the stick picks the keeper's dive", () => {
  const { m, pen, at } = penaltyMatch(1); // (the human defends)
  const gk = m.teams[1].agents[0];
  for (let i = 0; i < 60 * 6 && pen.stage !== 'struck'; i++) m.update(1 / 60, pad({ move: { x: -1, y: 0 } }));
  assert.equal(pen.stage, 'struck', 'the bot took it');
  const z0 = gk.pos.z; for (let i = 0; i < 30; i++) m.update(1 / 60, pad({ move: { x: -1, y: 0 } }));
  const right = m.stickToWorld(1, 0); void at;
  assert.ok((gk.pos.z - z0) * Math.sign(right.z) < -0.8, `the keeper went the way chosen (moved ${(gk.pos.z - z0).toFixed(2)})`);
});

test('cards: a second yellow is a red, the player walks off and his side plays a man down', () => {
  const m = match(1); const events: any[] = []; m.on((e) => events.push(e));
  const by = m.teams[1].agents.find((a) => !a.isGK)!; const on = m.teams[0].agents.find((a) => !a.isGK)!;
  const n = m.teams[1].agents.length; const rnd = Math.random; Math.random = () => 0.5;
  try {
    m.setControlled(by);
    on.pos = { x: 0, z: 5 }; on.heading = { x: 1, z: 0 }; // midfield: not the last man
    (m as any).foul(by, on, true, { x: 1, z: 0 });
    assert.equal(events.filter((e) => e.type === 'foul').at(-1).card, 'yellow');
    assert.equal(by.yellow, 1); assert.equal(m.teams[1].agents.length, n);
    for (let i = 0; i < 200; i++) m.update(1 / 60, pad());
    on.pos = { x: 0, z: 5 }; on.heading = { x: 1, z: 0 };
    (m as any).foul(by, on, true, { x: 1, z: 0 });
    const e = events.filter((x) => x.type === 'foul').at(-1);
    assert.equal(e.card, 'red'); assert.ok(e.secondYellow);
    assert.equal(m.teams[1].reds, 1); assert.equal(m.teams[1].agents.length, n - 1);
    assert.ok(!m.agents.includes(by) && m.benched.includes(by));
    assert.notEqual(m.controlled, by, 'control moves to a teammate');
    assert.equal(m.controlled!.team, 1);
  } finally { Math.random = rnd; }
  for (let i = 0; i < 600; i++) m.update(1 / 60, pad());
  assert.ok(Math.abs(by.pos.z) > m.pitch.width / 2, 'off the pitch');
});

test('a ball the keeper catches stays his: a team-mate shaping to take it does not end up holding it', () => {
  const m = match(0); const b = m.ball;
  const gk = m.teams[0].agents.find((a) => a.isGK)!; const def = m.teams[0].agents.find((a) => !a.isGK)!;
  const gx = -m.teams[0].attackDir * 52.5;
  gk.pos = { x: gx * 0.9, z: 0 }; def.pos = { x: gx * 0.9 + m.teams[0].attackDir * 0.8, z: 0.3 };
  b.reset(gk.pos.x + m.teams[0].attackDir * 0.4, 0.2); b.y = 0.9;
  def.startAction('trap', 0.4, 1, { side: 'R', contact: { x: b.x, y: b.y, z: b.z }, tc: 0.05, part: 'chest', done: false });
  (m as any).keeperHands(gk);
  for (let i = 0; i < 30; i++) m.update(1 / 60, pad());
  assert.ok(b.owner === gk || !b.held, 'nobody but the keeper has it in his hands');
  // and if it ever happens, it is dropped to his feet and playable
  b.owner = def; b.held = true;
  m.update(1 / 60, pad());
  assert.equal(b.held, false); assert.ok(b.y < 0.3);
});

test('offside: a team-mate beyond the second-last defender when it is played is flagged when he touches it; one level is not', () => {
  const m = match(0); const events: any[] = []; m.on((e) => events.push(e));
  (m as any).phase = 'play'; (m as any).setPiece = null;
  const dir = m.teams[0].attackDir; const [passer, fwd] = m.teams[0].agents.filter((a) => !a.isGK);
  passer.pos = { x: dir * 5, z: 0 }; m.ball.reset(passer.pos.x + dir * 0.4, 0);
  const line = m.offsideLine(0);
  fwd.pos = { x: dir * (line - 1), z: 4 };
  (m as any).markOffside(passer, 'through', false);
  assert.ok(!m.offsideWatch?.marks.has(fwd), 'level/behind: onside');
  fwd.pos = { x: dir * (line + 3), z: 4 };
  assert.ok(m.inOffsidePosition(fwd));
  (m as any).markOffside(passer, 'through', false);
  assert.ok(m.offsideWatch?.marks.has(fwd));
  (m as any).markOffside(passer, 'through', true); // (a throw-in, goal kick or corner)
  assert.equal(m.offsideWatch, null);
  (m as any).markOffside(passer, 'through', false);
  m.ball.lastTouch = fwd; m.ball.lastTouchTeam = 0; m.ball.lastTouchTime = m.time + 0.01;
  (m as any).checkOffside();
  assert.equal(events.at(-1)?.type, 'offside'); assert.equal(m.phase, 'dead');
  // the AI keeps its runners on the line
  const ai = match(null); (ai as any).phase = 'play';
  for (let i = 0; i < 600; i++) ai.update(1 / 60);
  for (const t of [0, 1]) {
    const dirT = ai.teams[t].attackDir; const ln = ai.offsideLine(t);
    const off = ai.teams[t].agents.filter((a) => !a.isGK && a.pos.x * dirT > ln + 2.5 && a.ai.mode === 'shape');
    assert.ok(off.length === 0, `team ${t}: ${off.length} loitering offside`);
  }
});

test('your side heads a cross only when you press: control moves to the man meeting it and he cushions it', () => {
  const m = match(0); (m as any).phase = 'play'; m.passAssist = null;
  const dir = m.teams[0].attackDir; const outs = m.teams[0].agents.filter((a) => !a.isGK);
  const mate = outs.find((a) => a !== m.controlled)!; const crosser = outs.find((a) => a !== mate)!;
  mate.pos = { x: dir * 40, z: 2 }; mate.vel = { x: 0, z: 0 }; mate.heading = { x: -dir, z: 0 }; mate.action = null; mate.cooldown = 0;
  for (const a of m.agents) if (a !== mate && a.team === 1) a.pos = { x: a.pos.x, z: -30 };
  const b = m.ball; b.reset(mate.pos.x - dir * 4, mate.pos.z); b.y = 1.9; b.vx = dir * 12; b.vy = 1.4; b.vz = 0;
  b.lastTouch = crosser; b.lastTouchTeam = 0; b.lastTouchTime = m.time; b.inFlightShot = null;
  (m as any).anticipate();
  assert.equal(m.controlled, mate, 'you take over the man meeting the cross');
  assert.equal(mate.action?.type, 'header');
  assert.equal(mate.action!.data.control, true, 'no press: cushioned, not headed at goal');
});

// ---------------------------------------------------------------- corners and throw-ins you take yourself
/** Nothing pressed, but a hand on the controller (so the side isn't handed to the auto-pilot while we wait). */
const idle = (o: Record<string, any> = {}) => pad({ sprint: btn(true), ...o });
/** A corner to the home side (the human's), on the side `zs`. The camera is the corner camera: behind the flag, looking
 *  across the box - so the stick's "up" is across the goalmouth, away from the taker. */
function corner(m: Match, zs: number) {
  const at = m.teams[0].attackDir;
  (m as any).restart('corner', 0, { x: at * 52.1, z: zs * 33.6 });
  m.controlBasis = { right: { x: zs * 1, z: 0 }, forward: { x: 0, z: -zs } };
  for (let i = 0; i < 60 * 6 && !(m.phase === 'play' && m.ball.owner === m.corner!.taker); i++) m.update(1 / 60, idle());
  return m.corner!;
}
/** Hold a button for `hold` s and let go; returns after the release frame. */
function press(m: Match, button: string, hold: number, move = { x: 0, y: 0 }, extra: Record<string, any> = {}) {
  const n = Math.max(1, Math.round(hold * 60));
  for (let i = 0; i < n; i++) m.update(1 / 60, pad({ move, [button]: btn(true, i === 0), ...extra }));
  m.update(1 / 60, pad({ move, [button]: btn(false, false, true), ...extra }));
}

test('corner: the marker starts on the penalty spot, follows the stick anywhere in the box and springs back when it is let go', () => {
  for (const zs of [1, -1]) {
    const m = match(0); const c = corner(m, zs); const at = m.teams[0].attackDir; const spot = { x: at * (52.5 - 11), z: 0 };
    assert.ok(v2.dist(c.aim, spot) < 0.05, 'it starts on the penalty spot');
    for (let i = 0; i < 45; i++) m.update(1 / 60, pad({ move: { x: 0, y: 1 } }));
    assert.ok(c.aim.z * -zs > 13 && Math.abs(c.aim.x - spot.x) < 0.5, `stick up: out to the far post (${c.aim.x.toFixed(1)}, ${c.aim.z.toFixed(1)})`);
    for (let i = 0; i < 45; i++) m.update(1 / 60, pad({ move: { x: 0, y: -0.5 } }));
    assert.ok(Math.abs(c.aim.z * zs - 7.5) < 0.6, `half a push toward the taker: half way to the near side (${c.aim.z.toFixed(1)})`);
    for (let i = 0; i < 45; i++) m.update(1 / 60, pad({ move: { x: 1, y: 0 } }));
    assert.ok(Math.abs(c.aim.x - spot.x) > 8 && Math.abs(c.aim.z) < 0.5, 'and along the box, toward the goal line or the edge of the area');
    assert.ok(Math.abs(c.aim.x) < 52.5 && Math.abs(c.aim.z) < 34, 'never off the pitch');
    for (let i = 0; i < 60; i++) m.update(1 / 60, idle());
    assert.ok(v2.dist(c.aim, spot) < 0.25, `let go: back on the penalty spot (${v2.dist(c.aim, spot).toFixed(2)} m off)`);
    assert.equal(m.corner?.taker, m.controlled, 'he waits over the ball while you aim');
    assert.ok(m.setPiece, 'nothing is played until you ask');
  }
});

test('corner: the longer cross is held the flatter it is driven, and it comes down on the marker', () => {
  const fly = (hold: number, stick: { x: number; y: number }) => {
    const m = match(0); const c = corner(m, 1); const tk = c.taker;
    for (let i = 0; i < 40; i++) m.update(1 / 60, pad({ move: stick }));
    press(m, 'lob', hold, stick); const aim = { ...c.aim };
    // its flight until someone gets to it: how high it went, and how close it came to the marker (and how high, and when)
    let apex = 0, at: { y: number; off: number; t: number } | null = null; let t0 = -1;
    for (let i = 0; i < 60 * 5; i++) {
      m.update(1 / 60, pad()); const b = m.ball;
      if (t0 < 0 && !b.owner && b.lastTouch === tk && b.speed() > 5) t0 = m.time;
      if (t0 < 0) continue;
      if (b.lastTouch !== tk || b.owner) break;
      apex = Math.max(apex, b.y); const off = Math.hypot(b.x - aim.x, b.z - aim.z);
      if (!at || off < at.off) at = { y: b.y, off, t: m.time - t0 };
    }
    assert.ok(t0 > 0 && at, 'the corner was taken');
    return { apex, at: at! };
  };
  // (aimed at the edge of the area on the taker's side, where nobody is standing to get in its way)
  const stick = { x: 0, y: -1 };
  const tap = fly(0.1, stick), mid = fly(0.4, stick), full = fly(0.7, stick);
  console.log(`  corner apex: tap ${tap.apex.toFixed(1)} m, half ${mid.apex.toFixed(1)} m, full ${full.apex.toFixed(1)} m; nearest the marker: ${[tap, mid, full].map((r) => `${r.at.off.toFixed(1)} m off at ${r.at.y.toFixed(1)} m after ${r.at.t.toFixed(1)} s`).join(' | ')}`);
  assert.ok(tap.apex > mid.apex + 0.6 && mid.apex > full.apex + 0.6, `a tap floats it, a hold drives it: ${tap.apex.toFixed(1)} > ${mid.apex.toFixed(1)} > ${full.apex.toFixed(1)}`);
  for (const r of [tap, mid, full]) { assert.ok(r.at.off < 2.5, `it comes down on the marker (${r.at.off.toFixed(1)} m off)`); assert.ok(r.at.y > 0.3 && r.at.y < 3, `at a height to be attacked (${r.at.y.toFixed(1)} m)`); }
  assert.ok(full.at.t < tap.at.t - 0.3, `and the driven one gets there sooner (${full.at.t.toFixed(1)} s against ${tap.at.t.toFixed(1)} s)`);
});

test('corner: the runner nearest the marker attacks it and is yours the moment it is struck', () => {
  const m = match(0); const c = corner(m, -1);
  press(m, 'lob', 0.3); const aim = { ...c.aim };
  let who: typeof c.taker | null = null;
  for (let i = 0; i < 40 && !who; i++) { m.update(1 / 60, pad()); if (m.controlled !== c.taker && !m.ball.owner) who = m.controlled; }
  assert.ok(who, 'control passes to the man it is meant for');
  assert.ok(c.runs.has(who!), 'one of the men making a run');
  assert.ok(v2.dist(c.runs.get(who!)!.to, aim) < 0.01, 'whose run now ends on the marker');
});

test('corner: LB / L1 calls the short man out to the ball (unmarked), and pass rolls it to his feet; again sends him back', () => {
  for (const zs of [1, -1]) {
    const m = match(0); const c = corner(m, zs); const sm = c.short!; assert.ok(sm, 'there is a short option');
    const d0 = v2.dist(sm.pos, c.taker.pos); assert.ok(d0 > 9, `he starts out of the way (${d0.toFixed(1)} m)`);
    m.update(1 / 60, pad({ loft: btn(true, true) })); assert.equal(c.called, true);
    for (let i = 0; i < 150; i++) m.update(1 / 60, idle());
    const d1 = v2.dist(sm.pos, c.taker.pos); assert.ok(d1 > 3 && d1 < 6.5, `he comes short (${d1.toFixed(1)} m from the taker)`);
    let near = 99; for (const o of m.teams[1].agents) near = Math.min(near, v2.dist(o.pos, sm.pos));
    assert.ok(near > 3, `and nobody can come with him: the defenders stay 9 m from the ball (nearest ${near.toFixed(1)} m)`);
    assert.ok(m.setPiece && c.taker === m.controlled, 'the corner is still yours to take');
    // sent back, then called again
    m.update(1 / 60, pad({ loft: btn(true, true) })); assert.equal(c.called, false);
    for (let i = 0; i < 150; i++) m.update(1 / 60, idle());
    assert.ok(v2.dist(sm.pos, c.taker.pos) > 9, 'sent back, he goes');
    m.update(1 / 60, pad({ through: btn(true, true) })); assert.equal(c.called, true, 'the through button calls him too (the touch "Short" button)');
    for (let i = 0; i < 150; i++) m.update(1 / 60, idle());
    // the ground pass
    press(m, 'pass', 0.1); let top = 0; let got = false;
    for (let i = 0; i < 120 && !got; i++) { m.update(1 / 60, pad()); if (!m.ball.owner) top = Math.max(top, m.ball.y); got = m.ball.owner === sm; }
    assert.ok(got, 'the pass reaches him'); assert.ok(top < 0.5, `along the ground (${top.toFixed(2)} m)`);
    assert.equal(m.controlled, sm, 'and he is yours');
  }
});

/** A throw-in to the home side (the human's), with the broadcast camera's stick axes. Waits for the men who come to
 *  offer themselves. */
function throwIn(m: Match, x: number, zs: number) {
  m.phase = 'play'; m.setPiece = null; for (let i = 0; i < 90; i++) m.update(1 / 60, idle());
  (m as any).restart('throw', 0, { x, z: zs * 34 });
  m.controlBasis = { right: { x: 1, z: 0 }, forward: { x: 0, z: 1 } };
  const tk = m.setPiece!.taker;
  for (let i = 0; i < 60 * 9; i++) { m.update(1 / 60, idle()); if (m.phase === 'play' && m.ball.owner === tk && [...m.throwPlan!.offers].every(([a, s]) => v2.dist(a.pos, s) < 1.5)) break; }
  return tk;
}

test('throw-in: team-mates come to offer themselves, and the throw goes up and out to the man picked - never down into the turf', () => {
  let n = 0, reached = 0;
  for (const [x, zs] of [[10, 1], [-25, -1], [30, 1]] as const) for (const [button, hold] of [['pass', 0.1], ['pass', 0.45], ['lob', 0.6]] as const) {
    const m = match(0); const tk = throwIn(m, x, zs);
    const close = m.teams[0].agents.filter((a) => a !== tk && v2.dist(a.pos, tk.pos) < 13).length;
    assert.ok(close >= 2, `at least two come short for it (${close})`);
    press(m, button, hold); const to = m.throwPlan?.target ?? null; assert.ok(to, 'somebody is picked');
    const d0 = v2.dist(to!.pos, tk.pos); assert.ok(d0 <= m.throwRange(tk) + 1.5, `within a throw (${d0.toFixed(1)} m)`);
    let rel: { y: number; ang: number; sp: number; yaw: number; want: number; face: number } | null = null; let apex = 0; let got: typeof tk | null = null;
    for (let i = 0; i < 60 * 5 && !got; i++) {
      m.update(1 / 60, pad()); const b = m.ball;
      if (!rel && !b.owner && b.lastTouch === tk && !tk.throwHold) rel = { y: b.y, ang: Math.atan2(b.vy, Math.hypot(b.vx, b.vz)), sp: Math.hypot(b.vx, b.vy, b.vz), yaw: Math.atan2(b.vz, b.vx), want: Math.atan2(to!.pos.z - tk.pos.z, to!.pos.x - tk.pos.x), face: Math.atan2(tk.heading.z, tk.heading.x) };
      if (rel) { apex = Math.max(apex, b.y); if (b.owner) got = b.owner; }
    }
    assert.ok(rel, 'it is thrown');
    assert.ok(rel!.y > 1.75, `let go above the head (${rel!.y.toFixed(2)} m)`);
    assert.ok(rel!.ang > 0.2, `on an upward arc (${(rel!.ang * 180 / Math.PI).toFixed(0)} degrees)`);
    assert.ok(rel!.sp < 17.5, `no harder than a man can throw (${rel!.sp.toFixed(1)} m/s)`);
    assert.ok(apex > rel!.y + 0.3, 'it rises out of his hands');
    let dy = Math.abs(rel!.yaw - rel!.want); if (dy > Math.PI) dy = 2 * Math.PI - dy;
    assert.ok(dy < 0.35, `toward the man it's for (${(dy * 180 / Math.PI).toFixed(0)} degrees off)`);
    let df = Math.abs(rel!.face - rel!.yaw); if (df > Math.PI) df = 2 * Math.PI - df;
    assert.ok(df < 0.5, `and he is facing the way he throws it (${(df * 180 / Math.PI).toFixed(0)} degrees)`);
    n++; if (got && got.team === 0) reached++;
  }
  console.log(`  throw-ins: ${reached}/${n} reached a team-mate`);
  assert.ok(reached >= n * 0.6, `${reached}/${n} reached a team-mate`);
});

test('throw-in: the stick picks who it is for, holding the button picks the further man, and off the pitch is not an option', () => {
  const m = match(0); const tk = throwIn(m, 10, 1); const plan = m.throwPlan!;
  // each way along the line and straight infield: the man picked is the one that way
  const picked = new Set<unknown>();
  for (const stick of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: -1 }]) {
    for (let i = 0; i < 10; i++) m.update(1 / 60, pad({ move: stick }));
    const t = plan.target; if (!t) continue; picked.add(t);
    const w = m.stickToWorld(stick.x, stick.y); const to = v2.norm(v2.sub(t.pos, tk.pos));
    assert.ok(v2.dot(to, w) > 0.05, `the stick at (${stick.x}, ${stick.y}) picks a man that way`);
    assert.ok(v2.dot(tk.heading, to) > 0.9, 'and the thrower turns to him');
  }
  assert.ok(picked.size >= 2, 'different directions pick different men');
  // pointing off the pitch slides along the line instead
  for (let i = 0; i < 10; i++) m.update(1 / 60, pad({ move: { x: 0.3, y: 1 } }));
  if (plan.target) assert.ok(plan.target.pos.z < tk.pos.z, 'nobody out of play is picked');
  // stick let go: the best option on; holding pass prefers a man further off
  for (let i = 0; i < 10; i++) m.update(1 / 60, idle());
  const near = plan.target!; assert.ok(near, 'with the stick let go the best option is picked');
  for (let i = 0; i < 40; i++) m.update(1 / 60, pad({ lob: btn(true, i === 0) }));
  const far = plan.target!; assert.ok(plan.long, 'cross held: the long throw');
  assert.ok(v2.dist(far.pos, tk.pos) >= v2.dist(near.pos, tk.pos) - 0.5, 'and it looks for a man further off');
  assert.ok(m.setPiece, 'nothing is thrown until the button is let go');
});
