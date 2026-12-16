import type { SkillMove } from './skills';
import { v2, type V2 } from './pitch';
import { diveArc, diveDropTime, type Agent } from './player';
import type { Match, TeamState } from './match';

const rnd = () => Math.random(); // (looked up each call, so tests can seed it)

/** Team block: the defensive line and the block's length and width follow the ball. Compact and narrow without
 *  the ball, long and wide with it. Each player keeps his line (defence, midfield, attack) and his lane. */
export function shapeTarget(m: Match, team: TeamState, a: Agent): V2 {
  const { length: L, width: W, futsal } = m.pitch;
  const dir = team.attackDir; const ball = m.ball;
  const inPoss = m.possessionTeam === team.index;
  const tac = team.tactics; const ment = mentalityOf(m, team);
  const ownGoal = -dir * L / 2;
  const ballAdv = (ball.x - ownGoal) * dir;                       // how far up the pitch the ball is, from our goal
  // mentality: the whole block sits higher (and longer, more bodies forward) or deeper; pressing sets the line out of
  // possession (a high press squeezes up behind the ball, dropping off sits off it)
  const pressK = tac.pressing === 'high' ? -1 : tac.pressing === 'low' ? 1 : 0;
  const block = ((inPoss ? (futsal ? 0.5 : 0.46) : (futsal ? 0.38 : 0.32)) + (inPoss ? ment * 0.025 : 0)) * L;
  const behind = (inPoss ? (futsal ? 0.4 : 0.39) - ment * 0.03 : (futsal ? 0.22 : 0.27) + pressK * 0.045 - ment * 0.015) * L;
  const top = (inPoss ? 0.56 : tac.pressing === 'low' ? 0.42 : tac.pressing === 'high' ? 0.6 : 0.56) * L;
  const line = Math.max(0.1 * L, Math.min(top, ballAdv - behind)); // the back line's distance from our goal
  const back = futsal ? -0.45 : -0.62, front = futsal ? 0.4 : 0.4;
  let rel = Math.max(0, Math.min(1, (a.home.x - back) / (front - back)));
  // full-backs and wing-backs bomb on with the ball in an attacking side (and stay home in a defensive one)
  if (inPoss && ['RB', 'LB', 'RWB', 'LWB'].includes(a.role)) rel = Math.max(0, Math.min(1.05, rel + (a.role.endsWith('WB') ? 0.08 : 0) + ment * 0.07));
  const x = ownGoal + dir * (line + rel * block);
  const spread = inPoss ? (tac.width === 'wide' ? 0.97 : tac.width === 'narrow' ? 0.72 : 0.86) : (tac.width === 'wide' ? 0.64 : tac.width === 'narrow' ? 0.54 : 0.6);
  const z = a.home.z * (W / 2) * spread + ball.z * (inPoss ? 0.2 : 0.38);
  const lim = L / 2 - 2;
  return { x: Math.max(-lim, Math.min(lim, x)), z: Math.max(-W / 2 + 1.5, Math.min(W / 2 - 1.5, z)) };
}

/** A side's mentality right now: as set, but a bot side chasing the game late on throws men forward, and one
 *  protecting a lead late on sits in. */
export function mentalityOf(m: Match, team: TeamState): number {
  let k: number = team.tactics.mentality;
  if (m.humanTeam !== team.index) {
    const diff = team.score - m.opponentsOf(team.index).score; const f = m.frac;
    if (diff < 0 && f > 0.62) k += f > 0.82 ? 2 : 1; else if (diff > 0 && f > 0.75) k -= 1;
  }
  return Math.max(-2, Math.min(2, k));
}

/** Where a receiver should take a pass: the reachable point on the ball's path that costs least, counting the time
 *  and the turn away from his run (a sprinting player keeps his stride rather than doubling back). `prefer` is the
 *  direction he wants to go (the stick, for a human). */
export function receivePoint(m: Match, a: Agent, maxY: number, prefer?: V2 | null): { p: V2; t: number } {
  const path = m.predicted(); const sp = a.maxSpeed * 0.92; const speed = a.speed();
  // the way he's facing/running: turning his back on it costs (more at pace)
  const run = prefer && v2.len(prefer) > 0.2 ? v2.norm(prefer) : speed > 3 ? v2.norm(a.vel) : a.heading;
  const k = prefer ? 0.6 : 0.3 + 0.3 * Math.min(1, speed / 5);
  const opp = m.opponentsOf(a.team).agents;
  const bs = Math.hypot(m.ball.vx, m.ball.vz); const bdir = bs > 0.5 ? { x: m.ball.vx / bs, z: m.ball.vz / bs } : { x: 0, z: 0 };
  // (a run is a run - he's being sent that way, or is going at pace: the step or two a standing man takes getting
  // under it is not one to be kept up. Counted as one, each step moved the place he'd "be anyway" on ahead of him, and
  // he walked away down the line of a ball played to his feet)
  const going = prefer && v2.len(prefer) > 0.2 ? 1 : Math.max(0, Math.min(1, (speed - 2.2) / 1.5));
  const va = Math.min(0, v2.dot(a.vel, bdir)); const against = v2.scale(bdir, va); const side = v2.scale(v2.sub(a.vel, against), going);
  let best: { p: V2; t: number } | null = null; let bc = Infinity;
  for (const q of path) {
    if (q.t < 0.08 || q.y > maxY) continue;
    const p = { x: q.x, z: q.z }; const d = v2.dist(a.pos, p);
    if (d > sp * q.t + 0.7) continue;
    const turn = run && d > 0.8 ? Math.acos(Math.max(-1, Math.min(1, v2.dot(v2.scale(v2.sub(p, a.pos), 1 / d), run)))) : 0;
    // He takes it where he would be anyway: a standing man lets a good pass come to him (a step to get in line, no
    // walking up the pitch to meet it), a runner takes it on his run. He only comes to the ball when he has to: when
    // an opponent would get to that spot first, or the ball won't get that far.
    // (momentum toward the ball itself doesn't count as a run to be kept up: he checks his stride and lets it come)
    const T = Math.min(q.t, 1.2); const Ta = Math.min(T, 0.25);
    const dev = Math.hypot(p.x - (a.pos.x + side.x * T + against.x * Ta), p.z - (a.pos.z + side.z * T + against.z * Ta));
    let threat = 0;
    for (const o of opp) { const to = v2.dist(o.pos, p) / (o.maxSpeed * 0.9) + (o.isGK ? 0.5 : 0.25); if (to < q.t + 0.15) threat = Math.max(threat, 2.5 + (q.t - to)); }
    const slow = Math.hypot(q.vx, q.vz) < 2.5 ? 1.5 : 0; // (it has all but stopped by there: meet it sooner)
    const cost = dev * 0.4 + q.t * 0.15 + turn * k * Math.min(1, d / 2) + threat + slow;
    if (cost < bc) { bc = cost; best = { p, t: q.t }; }
  }
  if (best) return best;
  const last = path[path.length - 1]; return { p: { x: last.x, z: last.z }, t: last.t };
}

/** Where a receiver takes a ball that's in the air. A long pass is brought down: he waits where it drops to his
 *  feet or thigh (walking in under it only means meeting it head-high and mistiming it). He goes and attacks it in the
 *  air - a header, a volley - when it's a cross into the box, or when an opponent is close enough to challenge. */
export function receiveInAir(m: Match, a: Agent, prefer?: V2 | null): { p: V2; t: number } {
  const { length: L, boxDepth, boxWidth, futsal } = m.pitch; const gx = m.teams[a.team].attackDir * L / 2;
  const inBox = Math.abs(a.pos.x - gx) < boxDepth + 3 && Math.abs(a.pos.z) < boxWidth / 2 + 2;
  if (inBox || futsal) return receivePoint(m, a, 2.3, prefer);
  const low = receivePoint(m, a, 1.05, prefer);
  for (const o of m.opponentsOf(a.team).agents) if (!o.isGK && v2.dist(o.pos, low.p) < 3.5 + o.speed() * 0.4) return receivePoint(m, a, 2.3, prefer); // contested: win it in the air
  return low;
}

/** Time for a player to reach the ball along its predicted path, and where. */
function interceptPlan(m: Match, a: Agent, maxY: number): { p: V2; t: number } {
  const b = m.ball; const path = m.predicted(); const speed = a.maxSpeed * 0.92;
  if (b.owner && !b.held) { const p = { x: b.x, z: b.z }; return { p, t: v2.dist(a.pos, p) / speed }; }
  for (const q of path) { if (q.y > maxY) continue; const d = v2.dist(a.pos, { x: q.x, z: q.z }); if (d <= speed * q.t + 0.5) return { p: { x: q.x, z: q.z }, t: Math.max(q.t, d / speed) }; }
  const last = path[path.length - 1]; const p = { x: last.x, z: last.z }; return { p, t: last.t + v2.dist(a.pos, p) / speed };
}

const lastPresser = new WeakMap<TeamState, Agent>();

/** Earliest point on the predicted ball path this player can reach, at a playable height. */
export function interceptPoint(m: Match, a: Agent, maxY = 1.2): V2 {
  const b = m.ball;
  if (b.owner && !b.held) return { x: b.x, z: b.z };
  const path = m.predicted();
  const speed = a.maxSpeed * 0.92;
  for (const p of path) {
    if (p.y > maxY) continue;
    if (v2.dist(a.pos, { x: p.x, z: p.z }) <= speed * p.t + 0.5) return { x: p.x, z: p.z };
  }
  const last = path[path.length - 1]; return { x: last.x, z: last.z };
}

function nearestOpponent(m: Match, a: Agent): { agent: Agent | null; dist: number } {
  let best: Agent | null = null; let bd = Infinity;
  for (const o of m.teams[a.team === 0 ? 1 : 0].agents) { const d = v2.dist(o.pos, a.pos); if (d < bd) { bd = d; best = o; } }
  return { agent: best, dist: bd };
}

function laneOpen(from: V2, to: V2, opponents: Agent[], tol = 1.6): number {
  const d = v2.sub(to, from); const len = v2.len(d); if (len < 0.1) return 1;
  const n = v2.scale(d, 1 / len);
  let worst = 1;
  for (const o of opponents) {
    const r = v2.sub(o.pos, from); const t = v2.dot(r, n);
    if (t < 0.2 || t > len - 0.3) continue;
    const perp = Math.abs(r.x * n.z - r.z * n.x);
    worst = Math.min(worst, Math.max(0, (perp - tol * 0.5) / tol));
  }
  return worst;
}

function bestTeammate(m: Match, team: TeamState, a: Agent, filter: (t: Agent) => boolean, score: (t: Agent) => number): Agent | null {
  let best: Agent | null = null; let bs = -Infinity;
  for (const t of team.agents) { if (t === a || !filter(t)) continue; const s = score(t); if (s > bs) { bs = s; best = t; } }
  return best;
}

/** How good a team-mate is as the target of a restart pass: free of a marker, a clear lane, a sensible distance. */
function restartScore(m: Match, team: TeamState, a: Agent, t: Agent, opp: Agent[]): number {
  const d = v2.dist(t.pos, a.pos); const free = Math.min(8, nearestOpponent(m, t).dist);
  const lane = laneOpen(a.pos, t.pos, opp, 2 + d * 0.06);
  const ideal = m.pitch.futsal ? 7 : 15;
  return free * 1.2 * (0.25 + 0.75 * lane) - Math.abs(d - ideal) * 0.12 + ((t.pos.x - a.pos.x) * team.attackDir) * 0.03 + (lane < 0.5 ? -4 : 0);
}

/** Set-piece taker decisions. */
function setPieceDecision(m: Match, team: TeamState, a: Agent, skill: number): boolean {
  const sp = m.setPiece; if (!sp || sp.taker !== a) return false;
  const opp = m.opponentsOf(team.index).agents;
  const { length: L, goalWidth, boxDepth } = m.pitch;
  const goal = { x: team.attackDir * L / 2, z: 0 };
  const dGoal = v2.dist(a.pos, goal);
  const corner = () => (rnd() < 0.5 ? -1 : 1) * goalWidth * (0.28 + rnd() * 0.14);
  switch (sp.kind) {
    case 'penalty': {
      // a moment over the ball first, then a corner
      if (m.penalty && m.penalty.taker === a && m.time < m.penalty.aiAt) return true;
      const z = corner(); m.startKick(a, 'shoot', 0.7 + rnd() * 0.2, v2.norm(v2.sub({ x: goal.x, z }, a.pos)), { botSkill: skill, target: { x: goal.x, z, y: 0.4 + rnd() * 1.4 } }); return true;
    }
    case 'freekick': {
      // lined up like a real one: a pause over the ball, then (in range) a strike that clears the wall
      const fk = m.freeKick;
      if (fk && fk.taker === a) {
        if (m.time < fk.aiAt) return true;
        if (fk.direct && rnd() < 0.85 && m.aiFreeKick(a, skill)) return true;
      } else if (dGoal < (m.pitch.futsal ? 14 : 29) && Math.abs(a.pos.z) < 22) { const z = corner(); m.startKick(a, 'shoot', 0.75, v2.norm(v2.sub({ x: goal.x, z }, a.pos)), { finesse: true, botSkill: skill, target: { x: goal.x, z, y: 1.4 + rnd() * 0.7 } }); return true; }
      break;
    }
    case 'corner': {
      const c = m.corner;
      if (c && c.taker === a) {
        if (m.time < c.aiAt) return true; // (the box is set; a moment to pick his man)
        // now and then it's played short; otherwise whipped in to one of the runs: the near post, the middle and the far
        // post most often, the penalty spot or the back post now and then - the better in the air, the likelier
        if (m.pitch.futsal && c.edge && rnd() < 0.7) { m.startKick(a, 'pass', 0.9, v2.norm(v2.sub(c.edge.pos, a.pos)), { targetAgent: c.edge, botSkill: skill }); return true; } // (futsal: rolled back for a strike)
        if (c.short && rnd() < 0.12) { m.startKick(a, 'pass', 0.45, v2.norm(v2.sub(c.short.pos, a.pos)), { targetAgent: c.short, botSkill: skill }); return true; }
        const w = [0.32, 0.3, 0.24, 0.09, 0.05]; const runs = [...c.runs.entries()];
        let tot = 0; const ws = runs.map(([r], i) => { const x = (w[i] ?? 0.05) * (0.5 + r.card.attrs.physical / 99); tot += x; return x; });
        let u = rnd() * tot; let pick = runs[0];
        for (let i = 0; i < runs.length; i++) { u -= ws[i]; if (u <= 0) { pick = runs[i]; break; } }
        if (pick) {
          const [r, run] = pick; const miss = (1 - skill) * 2.2; // (a worse delivery lands further from the zone)
          const to = { x: run.to.x + (rnd() - 0.5) * miss, z: run.to.z + (rnd() - 0.5) * miss * 1.4 };
          m.startKick(a, m.pitch.futsal ? 'pass' : 'lob', m.pitch.futsal ? 0.5 : 0.35 + rnd() * 0.35, v2.norm(v2.sub(to, a.pos)), { targetAgent: r, botSkill: skill, deliver: to });
          return true;
        }
      }
      const target = bestTeammate(m, team, a, (t) => !t.isGK && Math.abs(t.pos.x - goal.x) < boxDepth + 3, (t) => t.card.attrs.physical + rnd() * 30);
      if (target && rnd() < 0.8) { m.startKick(a, m.pitch.futsal ? 'pass' : 'lob', 0.75, v2.norm(v2.sub(target.pos, a.pos)), { targetAgent: target, botSkill: skill }); return true; }
      break;
    }
    case 'throw': {
      const target = bestTeammate(m, team, a, (t) => !t.isGK && v2.dist(t.pos, a.pos) < m.throwRange(a), (t) => restartScore(m, team, a, t, opp) - v2.dist(t.pos, a.pos) * 0.05);
      if (target) { m.startKick(a, v2.dist(target.pos, a.pos) > 16 && !m.pitch.futsal ? 'lob' : 'pass', 0.6, v2.norm(v2.sub(target.pos, a.pos)), { targetAgent: target, botSkill: skill }); return true; }
      break;
    }
    case 'kickoff': {
      const target = bestTeammate(m, team, a, (t) => !t.isGK && v2.dist(t.pos, a.pos) < 18, (t) => -v2.dist(t.pos, a.pos));
      if (target) { m.startKick(a, 'pass', 0.5, v2.norm(v2.sub(target.pos, a.pos)), { targetAgent: target, botSkill: skill }); return true; }
      break;
    }
  }
  // Any other restart (or no better option): play it to the most available team-mate. A set-piece taker may not dribble.
  const target = bestTeammate(m, team, a, (t) => !t.isGK || sp.kind === 'goalkick', (t) => restartScore(m, team, a, t, opp));
  // (on his own out there - sudden death down to one a side: there's nobody to give it to)
  if (!target && !a.isGK && !team.agents.some((t) => t !== a && !t.isGK)) { m.setPiece = null; return false; } // (he plays on himself)
  if (target) { const d = v2.dist(target.pos, a.pos); m.startKick(a, d > 24 && !m.pitch.futsal ? 'lob' : 'pass', 0.65, v2.norm(v2.sub(target.pos, a.pos)), { targetAgent: target, botSkill: skill }); return true; }
  m.startKick(a, m.pitch.futsal ? 'pass' : 'lob', 0.8, { x: team.attackDir, z: 0 }, { clear: true, botSkill: skill });
  void opp;
  return true;
}

/** Decide and execute for the player on the ball. */
function onBall(m: Match, team: TeamState, a: Agent, skill: number) {
  if (setPieceDecision(m, team, a, skill)) return;
  const { length: L, futsal, goalWidth } = m.pitch;
  const dir = team.attackDir;
  const goal = { x: dir * L / 2, z: 0 };
  const dGoal = v2.dist(a.pos, goal);
  const opp = m.opponentsOf(team.index).agents;
  const pressure = nearestOpponent(m, a);
  const mods = m.mods;
  const appetite = mods.shotAppetite[team.index];
  const push = mods.pushTeam === team.index ? mods.pushLevel : 0;

  // Under pressure deep in our own half: get rid of it.
  const ownGoalDist = v2.dist(a.pos, { x: -goal.x, z: 0 });
  if (pressure.dist < 1.8 && ownGoalDist < (futsal ? 8 : 22) && rnd() < 0.55) {
    m.startKick(a, futsal ? 'pass' : 'lob', 0.9, v2.norm({ x: dir, z: Math.sign(a.pos.z || 1) * 0.5 }), { clear: true, botSkill: skill });
    return;
  }
  // Pushing for a goal, the attack is built quickly and cleanly (forward passes, runners, players going at the
  // defence) and finished from a good position, not hit hopefully from distance.
  // (a side pushing for a goal works it into a good position rather than hitting it from range)
  const range = push > 0 ? (mods.forced ? (futsal ? 15 : 25) : futsal ? 13 : 21) : (futsal ? 15 : 27) + mentalityOf(m, team) * (futsal ? 0.6 : 1.5); // (overdue: a strike from the edge of the box too; an attacking side shoots on sight)
  let shoot = 0; let takeItOn = false;
  if (dGoal < range && (m.mods.goalAllowed[team.index] || dGoal > (futsal ? 7 : 11))) { // (no close-range shots that couldn't count)
    const angle = Math.abs(Math.atan2(a.pos.z, Math.abs(goal.x - a.pos.x) + 0.1));
    const lane = laneOpen(a.pos, goal, opp.filter((o) => !o.isGK), 2.2); // (the keeper is there to be beaten, not a blocker)
    shoot = (1 - dGoal / range) * (1 - angle / 1.4) * (0.35 + lane * 0.65) * (0.5 + skill * 0.6) * appetite;
    if (dGoal < range * 0.65 && lane > 0.3) shoot += 0.3;
    // (pushing for a goal he wants a finish that really beats the keeper - a corner he can't get to from where he is -
    // and works closer or squarer for it when there's none on; with a man on him he gets it away anyway)
    const mouth = goalWidth * Math.abs(goal.x - a.pos.x) / Math.max(1, dGoal); // (how much goal he can see: nothing much from near the byline)
    const beat = push > 0 ? m.bestShot(a.pos, team.index).margin : 0; const on = (beat > -0.25 || pressure.dist < 2.2) && mouth > (futsal ? 1.1 : 2.2);
    if (push > 0.5 && dGoal < (futsal ? 14 : 22) && lane > (futsal ? 0.15 : 0.25) && on) shoot = Math.max(shoot, 0.8 + (1 - dGoal / range));
    if (mods.forced && push > 0 && dGoal < range * (futsal ? 1 : 0.8) && on) shoot = Math.max(shoot, 0.7 + (1 - dGoal / range));
    if (push > 0.3 && !on) shoot *= 0.45;
    if (push > 0.3 && beat > 0.2 && lane > 0.3 && on) { shoot = Math.max(shoot, 1.3 + push); takeItOn = true; }
    if (pressure.dist < 1.6) shoot *= 1.3;
    // pushing for a goal and in a real shooting position (in or around the box, a sight of goal): he takes it on
    if (push > 0.3 && dGoal < (futsal ? 11 : 17) && angle < 0.9 && lane > 0.3) { shoot = Math.max(shoot, 1.3 + push); takeItOn = true; }
  }
  // (the other side is overdue its goal and one here couldn't count: he has a go from distance rather than keep the ball)
  if (mods.forced && mods.pushTeam === 1 - team.index && !mods.goalAllowed[team.index] && dGoal > (futsal ? 7 : 11) && dGoal < (futsal ? 17 : 30) && Math.abs(a.pos.z) < Math.abs(goal.x - a.pos.x) * 1.4) shoot = Math.max(shoot, 1.2);
  const build = team.tactics.buildUp;
  let bestPass: { agent: Agent; score: number; kind: 'pass' | 'through' | 'lob' } | null = null;
  for (const t of team.agents) {
    if (t === a || t.isGK) continue;
    if (m.inOffsidePosition(t)) continue; // (the flag would go up)
    const d = v2.dist(t.pos, a.pos);
    if (d < 4 || d > (futsal ? 22 : 40)) continue;
    const forward = ((t.pos.x - a.pos.x) * dir) / d;
    const lane = laneOpen(a.pos, t.pos, opp, 1.8);
    const tOpp = nearestOpponent(m, t).dist;
    const openness = Math.min(1, tOpp / 6);
    // build-up: short passing keeps it on the floor to feet and recycles it; direct looks forward and long early
    const fw = build === 'short' ? 0.38 : build === 'direct' ? 0.68 : 0.5;
    const long = build === 'short' ? 0.35 : build === 'direct' ? 0.02 : 0.2;
    let score = 0.25 + forward * fw + lane * 0.45 + openness * 0.35 - (d > 25 ? long : 0) - (forward < -0.3 ? (build === 'short' ? 0.15 : 0.3) : 0) - (lane < 0.35 ? 0.5 : 0) + (build === 'short' && d < 15 ? 0.08 : 0);
    let kind: 'pass' | 'through' | 'lob' = 'pass';
    const tGoal = v2.dist(t.pos, goal);
    if (forward > (build === 'direct' ? 0.5 : 0.6) && tOpp > 3 && tGoal < dGoal - 6) { kind = rnd() < (build === 'direct' ? 0.7 : build === 'short' ? 0.3 : 0.5) ? 'through' : 'pass'; score += 0.15 + push * 0.4 + (build === 'direct' ? 0.1 : 0); }
    // pushing for a goal: the ball is moved quickly into a team-mate in a shooting position (a cut-back, a ball into
    // the box, a through ball in behind) rather than carried there
    if (push > 0 && tGoal < (futsal ? 10 : 18) && tGoal < dGoal - 4 && tOpp > 2.2 && lane > 0.5) score += 0.35 + push * 0.5;
    // ...and only into a clear lane, to a man with a yard of space: the passing is clean, nothing is forced through
    if (push > 0) score -= push * ((1 - lane) * 0.9 + (tOpp < 2.5 ? 0.6 : 0));
    if (lane < (build === 'short' ? 0.2 : 0.3) && d > 14 && !futsal) { kind = 'lob'; score += 0.15; }
    // crosses from wide areas into the box (futsal is played on the floor)
    if (!futsal && Math.abs(a.pos.z) > m.pitch.width * 0.25 && Math.abs(a.pos.x - goal.x) < (futsal ? 10 : 25) && Math.abs(t.pos.x - goal.x) < m.pitch.boxDepth + 2 && Math.abs(t.pos.z) < m.pitch.boxWidth / 2) { kind = 'lob'; score += 0.25 + push * 0.3; }
    score *= 0.6 + skill * 0.5;
    if (!bestPass || score > bestPass.score) bestPass = { agent: t, score, kind };
  }
  // a skilful dribbler closed down tries a move on the defender (away from him)
  if (!(mods.forced && push > 0) && pressure.agent && pressure.dist < (futsal ? 2.2 : 3.2) && rnd() < (futsal ? 0.08 : 0.1) * a.skill.dribble) { // (not while a goal is being forced: then it's quick and direct)
    const p = pressure.agent; const rel = { f: (p.pos.x - a.pos.x) * a.heading.x + (p.pos.z - a.pos.z) * a.heading.z, r: (p.pos.x - a.pos.x) * -a.heading.z + (p.pos.z - a.pos.z) * a.heading.x };
    const toward = rel.r >= 0 ? 1 : -1; const u = rnd();
    const pick: [SkillMove, number] = rel.f > 0.5 && u < 0.25 ? ['dragback', 1] : u < 0.5 ? ['feint', toward] : u < 0.8 ? ['stepover', toward] : ['roulette', -toward];
    if (m.startSkill(a, pick[0], pick[1])) return;
  }
  const ahead = { x: a.pos.x + dir * 6, z: a.pos.z };
  let spaceAhead = 8; for (const o of opp) spaceAhead = Math.min(spaceAhead, v2.dist(o.pos, ahead));
  const dribble = 0.5 + a.skill.dribble * 0.3 - (pressure.dist < 2.2 ? 0.4 : 0) + (spaceAhead > 5 ? 0.25 : spaceAhead < 2.5 ? -0.2 : 0) + (dGoal > 45 ? 0.05 : 0) + push * (spaceAhead > 7 ? 0.12 : -0.25);
  // (in a shooting spot while pushing, only a team-mate clearly better placed gets the ball instead)
  const better = bestPass && v2.dist(bestPass.agent.pos, goal) < dGoal - 5;
  const options: Array<[string, number]> = [['shoot', shoot], ['pass', (bestPass?.score ?? 0) * (pressure.dist < 3 ? 1.2 : 0.9) * (takeItOn && !better ? 0.35 : 1)], ['dribble', dribble]];
  options.sort((x, y) => y[1] - x[1]);
  const pick = options[0][0];
  if (pick === 'shoot' && shoot > 0.25) {
    const z = (rnd() < 0.5 ? -1 : 1) * goalWidth * (0.25 + rnd() * 0.17);
    const power = push > 0.5 ? 0.85 + rnd() * 0.12 : 0.6 + rnd() * 0.35; // (a side that needs it hits it properly)
    m.startKick(a, 'shoot', power, v2.norm(v2.sub({ x: goal.x, z }, a.pos)), { finesse: dGoal > 16 && rnd() < 0.5, botSkill: skill, target: { x: goal.x, z } });
    return;
  }
  if (pick === 'pass' && bestPass && bestPass.score > 0.45) {
    m.startKick(a, bestPass.kind, 0.6, v2.norm(v2.sub(bestPass.agent.pos, a.pos)), { targetAgent: bestPass.agent, botSkill: skill });
    return;
  }
  // (he carries it at the front of the goal, not at the goal line: from out wide that's a run in across the box, and
  // once he's level with the box he cuts inside rather than running it out of play)
  const deep = futsal ? 4.5 : 9; const inside = Math.abs(goal.x - a.pos.x) < deep + 1.5;
  let want = v2.norm(v2.sub(inside ? { x: goal.x - dir * deep, z: Math.sign(a.pos.z) * Math.min(Math.abs(a.pos.z) * 0.3, goalWidth / 2) } : { x: goal.x - dir * deep, z: a.pos.z * 0.3 }, a.pos));
  if (!Number.isFinite(want.x) || (want.x === 0 && want.z === 0)) want = { x: dir, z: 0 };
  if (pressure.agent && pressure.dist < 4) {
    const away = v2.norm(v2.sub(a.pos, pressure.agent.pos));
    const side = { x: -want.z, z: want.x };
    const s = v2.dot(side, away) >= 0 ? 1 : -1;
    want = v2.norm(v2.add(want, v2.scale(side, 0.9 * s)));
  }
  const tgt = v2.add(a.pos, v2.scale(want, 6)); const edge = 1.5;
  a.ai.target = { x: Math.max(-L / 2 + edge, Math.min(L / 2 - edge, tgt.x)), z: Math.max(-m.pitch.width / 2 + edge, Math.min(m.pitch.width / 2 - edge, tgt.z)) };
  a.ai.mode = 'dribble';
  a.intent.sprint = pressure.dist > 2.5 || push > 0.3;
}

/** How long each defender has been at close quarters with the carrier (patience before he steps in). */
const engaged = new WeakMap<Agent, { t: number; last: number }>();

/** Is this defender goal-side of the ball (between it and the goal he defends)? Metres he is ahead of it on that line. */
function goalSide(m: Match, team: TeamState, a: Agent, bp: V2): number {
  const ownGoal = { x: -team.attackDir * m.pitch.length / 2, z: 0 };
  return v2.dot(v2.sub(a.pos, bp), v2.norm(v2.sub(ownGoal, bp)));
}

/** Defending the man on the ball, the way a defender does it:
 *   - closing down: a sprint at where he's going (goal-side of it), not at where he is;
 *   - at close quarters with a carrier who's waiting or turning: jockey, show him away from goal, and step in when the
 *     ball is exposed or patience runs out (sooner for a pressing side and a better defender);
 *   - against a runner: no backing off at jockey pace while he flies past - the defender holds his ground on the line
 *     and steps into the tackle as the ball arrives;
 *   - beaten: turn and chase to get goal-side again, and challenge from the side when level (a slide if it's on).
 *  `second` is the next man (the barrier behind the first): the same, a little more patient.
 *  Poor timing gives away fouls. */
function press(m: Match, team: TeamState, a: Agent, carrier: Agent, skill: number, dt: number, second = false): V2 {
  const b = m.ball; const bp = { x: b.x, z: b.z }; const futsal = m.pitch.futsal;
  const ownGoal = { x: -team.attackDir * m.pitch.length / 2, z: 0 };
  const toGoal = v2.norm(v2.sub(ownGoal, bp));
  const cs = carrier.speed(); const cdir = cs > 1 ? v2.scale(carrier.vel, 1 / cs) : carrier.heading;
  const bd = v2.dist(a.pos, bp); const ahead = goalSide(m, team, a, bp);
  const lapse = m.mods.pushTeam !== null && m.mods.pushTeam !== team.index ? m.mods.defenseLapse : 0;
  const high = team.tactics.pressing === 'high';
  a.intent.face = v2.sub(bp, a.pos); a.intent.jockey = false;
  const st = engaged.get(a) ?? { t: 0, last: -9 }; if (m.time - st.last > 0.6) st.t = 0; // (a fresh engagement)
  if (bd < (futsal ? 3 : 4.5)) st.t += dt; st.last = m.time; engaged.set(a, st);
  const bias = Math.max(-1, Math.min(1, m.mods.tackleBias * (team.index === 0 ? 1 : -1)));
  const timing = Math.max(0.05, Math.min(1, skill + bias * 0.3));
  let spot: V2;
  const running = cs > 4.2 && v2.dot(cdir, toGoal) > 0.2; // coming at our goal with the ball at pace
  if (ahead < -0.4) {
    // beaten: get back goal-side of him (a point on his way to goal), at full tilt
    spot = v2.add(v2.add(bp, v2.scale(cdir, Math.min(6, 1.5 + cs * 0.5))), v2.scale(toGoal, 2.5));
    a.intent.sprint = true; a.intent.face = null;
  } else if (bd > (futsal ? 4 : 6.5)) {
    // closing down: at where he'll be when I get there, a stride goal-side of it
    const tc = Math.min(1.4, bd / (a.maxSpeed + Math.max(0, cs * v2.dot(cdir, v2.norm(v2.sub(a.pos, bp))))));
    spot = v2.add(v2.add(bp, v2.scale(carrier.vel, tc * 0.85)), v2.scale(toGoal, 1.6));
    a.intent.sprint = bd > (futsal ? 6 : 9) || high; a.intent.face = null;
  } else if (running) {
    // he's running at me: stand in his way (on his line, a touch goal-side) and meet the ball as it arrives
    const along = Math.max(0.2, v2.dot(v2.sub(a.pos, bp), cdir));
    spot = v2.add(bp, v2.scale(cdir, Math.max(0.6, along - 1.2)));
    a.intent.sprint = false;
  } else {
    // at close quarters: goal-side, a yard and a half off, shading him away from the middle; then step in
    const out = { x: 0, z: Math.sign(bp.z || 1) * 0.35 };
    const hold = v2.add(bp, v2.scale(v2.norm(v2.add(toGoal, v2.scale(out, -1 * (Math.abs(bp.z) < 6 ? 0 : 1)))), futsal ? 1.2 : 1.5));
    const patience = (second ? 1.1 : 0.55) + (1 - timing) * 0.7 - (high ? 0.25 : 0) + (team.tactics.pressing === 'low' ? 0.35 : 0);
    const stepIn = st.t > patience;
    spot = stepIn ? v2.add(bp, v2.scale(cdir, cs * 0.15)) : hold;
    a.intent.jockey = !stepIn && v2.dist(a.pos, hold) < 3; a.intent.sprint = false;
  }
  if (lapse > 0) { a.intent.sprint = false; if (rnd() < lapse) spot = v2.add(spot, v2.scale(toGoal, 2.5 * lapse)); }
  // he has only just taken a pass: get tight, but he can't be robbed before he's had his touch
  if (m.settling(carrier)) { st.t = Math.min(st.t, 0.15); return spot; }
  if (!a.busy() && a.tackleCooldown <= 0 && a.stunned <= 0 && m.phase === 'play' && !(lapse > 0.5 && rnd() < lapse)) {
    const exposed = v2.dist(carrier.pos, bp) > 0.6;
    const facing = v2.dot(a.heading, v2.norm(v2.sub(bp, a.pos))) > 0.35;
    // a clear line to the ball: the carrier's legs are not between the tackler and the ball
    const seg = v2.sub(bp, a.pos); const segL = Math.max(0.01, v2.len(seg)); const rel = v2.sub(carrier.pos, a.pos);
    const along = Math.max(0, Math.min(segL, v2.dot(rel, seg) / segL));
    const clear = v2.dist(carrier.pos, v2.add(a.pos, v2.scale(seg, along / segL))) > 0.45;
    // where the ball will be when the boot gets there (a runner brings it to him)
    const soon = { x: b.x + b.vx * 0.22, z: b.z + b.vz * 0.22 }; const bdSoon = v2.dist(a.pos, soon);
    const reach = 1.15 + timing * 0.25;
    const fromBehind = v2.dot(cdir, v2.norm(v2.sub(a.pos, carrier.pos))) < -0.55; // (straight through the back of him: a foul)
    const rate = (2 + 6 * timing) * (second ? 0.8 : 1);
    if (clear && facing && !fromBehind && (bd < reach || bdSoon < reach) && (exposed || running || st.t > 0.5) && rnd() < rate * dt) m.tackle(a, 'tackle');
    else if (exposed && clear && !fromBehind && ahead < 0.8 && bd > 1.5 && bd < 3.0 && cs > 3.5 && rnd() < (0.5 + 1.6 * timing) * dt) m.tackle(a, 'slide'); // level or just beaten: the slide from the side
    else if (exposed && clear && facing && bd > 1.3 && bd < 2.4 && rnd() < (0.15 + 0.6 * timing) * dt && !fromBehind) m.tackle(a, 'slide');
    else if (!exposed && bd < 0.95 && rnd() < (1 - timing) * 0.35 * dt) m.tackle(a, 'tackle'); // mistimed
  }
  return spot;
}

/* ------------------------------ attacking movement ------------------------------ */
/** What an attacker is doing off the ball: a move chosen for the situation and kept up for a few seconds. */
export type AttackMove = 'near' | 'far' | 'spot' | 'edge' | 'under' | 'drop' | 'behind' | 'pull' | 'pin' | 'wide' | 'inside' | 'pocket' | 'overlap';
const moves = new WeakMap<Agent, { kind: AttackMove | null; until: number; phase: string; k: number }>();
/** (For tests and the debug overlay.) */
export function attackMoveOf(a: Agent, now: number): AttackMove | null { const mv = moves.get(a); return mv && mv.until > now ? mv.kind : null; }

/** Off-the-ball intelligence in the attacking half. The team keeps its shape, and on top of it each attacker reads the
 *  situation and picks a move, the way forwards do:
 *   - a cross is on (the ball wide in the final third): the striker attacks the near post, the far winger the back
 *     post, the number ten arrives late on the penalty spot, a midfielder holds the edge of the box for the cut-back
 *     or the clearance, the near-side man stays under the ball for the pass back; they hold their runs a few yards out
 *     and go as the cross is shaped;
 *   - the ball central in front of the box: the striker comes short to feet and opens up when the carrier is under
 *     pressure, spins in behind off the last defender's shoulder when he has time, or pulls wide to take his marker
 *     with him and open the middle; wingers hold the width or dart inside the full-back; the ten finds the pocket
 *     between the lines; a full-back overlaps;
 *   - building up: the striker pins the back line or drops to link, the wingers stay high and wide.
 *  Runs in behind are held on the offside line until the pass is played. */
function attackMove(m: Match, team: TeamState, a: Agent, carrier: Agent | null, shape: V2): { t: V2; sprint: boolean; face: V2 | null } | null {
  if (!carrier || carrier.team !== team.index || a === carrier || m.setPiece || m.phase !== 'play') return null;
  const { length: L, width: W, boxWidth, futsal } = m.pitch; const dir = team.attackDir; const gx = dir * L / 2;
  // a through ball is being wound up for him: he goes now, flat out, up to the last defender's shoulder (and straight
  // on the moment it's played)
  if (m.runFor.agent === a && m.time < m.runFor.until && carrier === m.controlled) {
    const lineX = futsal ? 99 : m.offsideLine(team.index) - 0.4; const ahead = Math.min(lineX, a.pos.x * dir + 12);
    const goalward = Math.abs(a.pos.z) > 6 ? -Math.sign(a.pos.z) * 2.5 : 0; // (bending his run in toward goal)
    return { t: { x: Math.max(-L / 2 + 2, Math.min(L / 2 - 2, ahead * dir)), z: a.pos.z + goalward }, sprint: true, face: null };
  }
  const ball = m.ball; const toLine = (gx - ball.x) * dir;
  if (toLine > L * (futsal ? 0.62 : 0.52)) return null;
  const role = a.role; const k = futsal ? 0.42 : 1;
  const winger = ['RW', 'LW', 'RM', 'LM'].includes(role), fb = ['RB', 'LB', 'RWB', 'LWB'].includes(role), mid = role === 'CM' || role === 'CAM';
  if (!(role === 'ST' || winger || mid || fb)) return null;
  if (futsal && role !== 'ST' && !winger) return null;
  const bs = Math.sign(ball.z || 1); const mySide = Math.sign(a.home.z) || (a.index % 2 ? 1 : -1);
  const wideBall = Math.abs(ball.z) > boxWidth / 2 - 5 * k; const final = toLine < 36 * k;
  const phase = final ? (wideBall ? 'cross' : 'central') : 'build';
  const now = m.time; let mv = moves.get(a);
  const opp = m.opponentsOf(team.index).agents;
  let press = 99; for (const o of opp) press = Math.min(press, v2.dist(o.pos, carrier.pos));
  if (!mv || now > mv.until || mv.phase !== phase) {
    const r = rnd(); let kind: AttackMove | null = null;
    if (phase === 'cross') {
      if (role === 'ST') kind = team.agents.some((x) => x !== a && x.role === 'ST' && moves.get(x)?.kind === 'near' && (moves.get(x)?.until ?? 0) > now) ? 'far' : 'near';
      else if (winger) kind = mySide === bs ? 'under' : 'far';
      else if (role === 'CAM') kind = 'spot';
      else if (mid) kind = team.agents.some((x) => x !== a && moves.get(x)?.kind === 'edge' && (moves.get(x)?.until ?? 0) > now) ? null : 'edge';
      else if (fb && mySide === bs && mentalityOf(m, team) >= 0 && (carrier.pos.x - a.pos.x) * dir < 14) kind = r < 0.5 ? 'overlap' : 'under';
    } else if (phase === 'central') {
      if (role === 'ST') kind = press < 3 ? (r < 0.7 ? 'drop' : 'pull') : r < 0.45 ? 'behind' : r < 0.7 ? 'pull' : 'drop';
      // (he varies his game: never the same move twice running)
      if (role === 'ST' && mv && mv.phase === phase && mv.kind === kind) kind = kind === 'drop' ? 'pull' : kind === 'pull' ? (press < 3 ? 'drop' : 'behind') : 'drop';
      else if (winger) kind = r < 0.5 ? 'wide' : 'inside';
      else if (role === 'CAM') kind = r < 0.7 ? 'pocket' : 'spot';
      else if (mid) kind = r < 0.3 ? 'edge' : null;
      else if (fb && mentalityOf(m, team) >= 0 && Math.abs(carrier.pos.z - a.pos.z) < 18 && r < 0.45) kind = 'overlap';
    } else {
      if (role === 'ST') kind = r < 0.55 ? 'pin' : 'drop';
      else if (winger) kind = r < 0.75 ? 'wide' : 'inside';
      else if (role === 'CAM') kind = 'pocket';
    }
    mv = { kind, until: now + (kind ? 2.2 + rnd() * 2.2 : 1.5), phase, k: rnd() }; moves.set(a, mv); // (no move: hold the shape, and think again shortly)
  }
  if (!mv.kind) return null;
  const line = m.offsideLine(team.index); // (along our attacking direction)
  const at = (back: number, z: number): V2 => ({ x: gx - dir * back * k, z: z * k });
  const onside = (p: V2): V2 => (futsal || p.x * dir <= line - 0.5 ? p : { x: (line - 0.5) * dir, z: p.z });
  const go = carrier.pendingKick !== null || toLine < 11 * k || (carrier === m.controlled && m.charge?.kind === 'lob'); // the delivery is coming (he's shaping to cross, or is at the byline): attack it
  const lim = (p: V2): V2 => ({ x: Math.max(-L / 2 + 2, Math.min(L / 2 - 2, p.x)), z: Math.max(-W / 2 + 1.5, Math.min(W / 2 - 1.5, p.z)) });
  let t: V2; let sprint = false; let face: V2 | null = null;
  switch (mv.kind) {
    case 'near': t = go ? at(5, bs * 3.2) : at(11.5, bs * 5.5); sprint = go; break;
    case 'far': t = go ? at(5.5, -bs * 4) : at(12, -bs * 8); sprint = go; break;
    case 'spot': t = go ? at(10.5, bs * 0.5) : at(17.5, -bs * 1.5); sprint = go; break;
    case 'edge': t = at(20, bs * 3 + (mv.k - 0.5) * 6); face = v2.sub({ x: ball.x, z: ball.z }, a.pos); break;
    case 'under': t = lim({ x: carrier.pos.x - dir * 7 * k, z: carrier.pos.z - bs * 6 * k }); face = v2.sub(carrier.pos, a.pos); break;
    case 'drop': {
      // short to feet, on the half-turn: a few yards off the carrier's line to goal, back to goal
      const from = { x: Math.min(shape.x * dir, line - 1) * dir, z: shape.z * 0.5 + carrier.pos.z * 0.25 };
      const v = v2.sub(from, carrier.pos); const d = v2.len(v); t = v2.add(carrier.pos, v2.scale(v2.norm(v), Math.max(8 * k, Math.min(15 * k, d - 7 * k))));
      face = v2.sub(carrier.pos, a.pos); sprint = v2.dist(a.pos, t) > 7; break;
    }
    case 'behind': {
      // off the last defender's shoulder, never standing still on it: he drops a few yards short, then goes again at
      // the line, so that more often than not he's arriving there at pace when the pass is played
      const cyc = (now * 0.9 + a.index * 0.37) % 3; const z = a.pos.z * 0.8 + Math.sin(now * 0.7 + a.index) * 3 * k;
      if (cyc < 1.0) { t = { x: (line - 6 * k) * dir, z }; face = v2.sub({ x: ball.x, z: ball.z }, a.pos); }
      else { t = onside({ x: (line + 7) * dir, z }); sprint = cyc < 2.2; }
      break;
    }
    case 'pull': t = onside({ x: (line - 0.5) * dir, z: -bs * (boxWidth / 2 + 1) * k }); break;
    case 'pin': t = onside({ x: line * dir, z: shape.z * 0.6 }); break;
    case 'wide': t = onside({ x: Math.max(shape.x * dir, line - 3) * dir, z: mySide * (W / 2 - 3) }); break;
    case 'inside': t = onside({ x: (line + 6) * dir, z: mySide * (boxWidth / 2 - 9) * k }); sprint = false; break;
    case 'pocket': t = onside({ x: Math.max(shape.x * dir, line - 9 * k) * dir, z: ball.z * 0.45 + (mv.k - 0.5) * 12 * k }); face = v2.sub({ x: ball.x, z: ball.z }, a.pos); break;
    case 'overlap': t = lim({ x: Math.min((carrier.pos.x * dir + 10 * k), L / 2 - 5) * dir, z: mySide * (W / 2 - 2.5) }); sprint = true; break;
    default: return null;
  }
  return { t: lim(t), sprint, face };
}

/** A side set to drop off doesn't engage a carrier in his own half: it holds its shape and waits. */
function dropOff(m: Match, team: TeamState, carrier: Agent): boolean {
  if (team.tactics.pressing !== 'low' || m.setPiece) return false;
  const fromOurGoal = (carrier.pos.x + team.attackDir * m.pitch.length / 2) * team.attackDir;
  return fromOurGoal > m.pitch.length * 0.55;
}

export function updateTeamAI(m: Match, team: TeamState, dt: number) {
  const ball = m.ball; const now = m.time;
  if (m.phase === 'kickoff' || m.phase === 'halftime' || m.phase === 'fulltime') return;
  for (const k of team.agents) if (k.isGK && m.aiDriven(k)) updateKeeper(m, team, k, dt);
  const skill = team.index === 0 ? m.mods.homeAiSkill : m.mods.botSkill;
  const opp = m.opponentsOf(team.index);
  const inPoss = m.possessionTeam === team.index;
  const sp = m.setPiece && m.setPiece.kind !== 'kickoff' && (m.phase === 'restart' || m.phase === 'play') ? m.setPiece : null;
  const carrier = sp ? sp.taker : ball.owner; // at a set piece the taker is treated as on the ball
  const ballPos: V2 = { x: ball.x, z: ball.z };
  const outfield = team.agents.filter((a) => !a.isGK);
  const ai = outfield.filter((a) => m.aiDriven(a));
  const loose = !carrier;
  const lofted = loose && ball.y > 1.2;
  const dead = m.phase === 'dead' || m.phase === 'goal';
  const futsal = m.pitch.futsal;
  const ownGoal = { x: -team.attackDir * m.pitch.length / 2, z: 0 };

  // ---- roles: one chaser for a loose ball (first to it, or the intended receiver), one presser, one cover ----
  let chaser: Agent | null = null; let chaserPlan: { p: V2; t: number } | null = null;
  // Reading a pass takes a moment: the side that didn't play it reacts after a short delay (sharper players sooner).
  // (a ball played in behind them takes longer to deal with: they're facing the play and have to turn)
  const behindThem = m.lastKick?.kind === 'through' && m.lastKick.team !== team.index && m.lastKick.time === ball.lastTouchTime ? 0.3 : 0;
  const reacting = loose && ball.lastTouchTeam !== team.index && now - ball.lastTouchTime < 0.22 + (1 - skill) * 0.18 + behindThem;
  if (loose && !dead && !reacting) {
    const receiver = ai.find((a) => a.ai.expectBall > now && ball.lastTouchTeam === team.index);
    // a pass meant for the player the human controls is his to collect: no AI team-mate goes for it
    const humanReceiver = ball.lastTouchTeam === team.index && outfield.some((a) => !m.aiDriven(a) && a.ai.expectBall > now);
    if (receiver) { chaser = receiver; chaserPlan = lofted ? receiveInAir(m, receiver) : receivePoint(m, receiver, 1.2); }
    else if (humanReceiver) { chaser = null; chaserPlan = null; }
    else for (const a of outfield) { const plan = interceptPlan(m, a, lofted ? 2.3 : 1.2); if (!chaserPlan || plan.t < chaserPlan.t) { chaser = a; chaserPlan = plan; } }
  }
  let presser: Agent | null = null, cover: Agent | null = null, second: Agent | null = null;
  // (the keeper with it in his hands is left alone: nobody presses him, and his area is out of bounds - see below)
  const keeperBall = m.keeperWithBall();
  if (carrier && carrier.team !== team.index && !dead && carrier !== keeperBall) {
    // the man to engage him: the nearest who is goal-side of the ball (someone he has already gone past only counts
    // if nobody else is near); the one before stays on him unless another is clearly better placed
    const cost = (p: Agent) => v2.dist(p.pos, carrier.pos) + (goalSide(m, team, p, ballPos) < -0.5 ? (futsal ? 4 : 7) : 0);
    const byDist = outfield.slice().sort((p, q) => cost(p) - cost(q));
    const prev = lastPresser.get(team);
    presser = prev && byDist.includes(prev) && cost(prev) < cost(byDist[0]) + 2 ? prev : byDist[0];
    lastPresser.set(team, presser);
    const goalSidePt = v2.add(ballPos, v2.scale(v2.norm(v2.sub(ownGoal, ballPos)), (futsal ? 4 : 7) * (team.tactics.pressing === 'high' ? 0.7 : 1)));
    cover = outfield.filter((a) => a !== presser && (futsal || a.home.x < 0.1)).sort((p, q) => v2.dist(p.pos, goalSidePt) - v2.dist(q.pos, goalSidePt))[0] ?? null;
    // a second man goes too once he's in our half (or anywhere, for a pressing side): whoever he has just beaten keeps
    // after him, otherwise the next nearest - so he is never met by one defender at a time
    const fromOurGoal = (carrier.pos.x + team.attackDir * m.pitch.length / 2) * team.attackDir;
    if (!sp && !dropOff(m, team, carrier) && (fromOurGoal < m.pitch.length * 0.6 || team.tactics.pressing === 'high')) {
      second = byDist.find((p) => p !== presser && p !== cover && v2.dist(p.pos, carrier.pos) < (futsal ? 7 : 12)) ?? null;
    }
  }
  const supporters = carrier && carrier.team === team.index ? outfield.filter((a) => a !== carrier).sort((p, q) => v2.dist(p.pos, carrier.pos) - v2.dist(q.pos, carrier.pos)).slice(0, 2) : [];

  // ---- zonal marking: each opponent picked up by at most one player, only within that player's zone ----
  const marks = new Map<Agent, Agent>();
  if (!inPoss && !loose && !dead) {
    const zone = (futsal ? 6 : 11) * (team.tactics.pressing === 'high' ? 1.25 : team.tactics.pressing === 'low' ? 0.85 : 1); // (a pressing side picks men up tighter, further from its shape)
    const pairs: Array<[number, Agent, Agent]> = [];
    for (const a of outfield) { if (a === presser || a === cover || a === second) continue; const sh = shapeTarget(m, team, a); for (const o of opp.agents) { if (o.isGK || o === carrier) continue; const d = v2.dist(o.pos, sh); if (d < zone) pairs.push([d, a, o]); } }
    pairs.sort((p, q) => p[0] - q[0]); const taken = new Set<Agent>();
    for (const [, a, o] of pairs) if (!marks.has(a) && !taken.has(o)) { marks.set(a, o); taken.add(o); }
  }

  // ---- targets ----
  const targets = new Map<Agent, { t: V2; sprint: boolean; fixed: boolean; arrive?: number; corner?: boolean }>();
  const faces = new Map<Agent, V2 | null>();
  for (const a of ai) {
    if (a.busy()) continue;
    if (carrier === a && !ball.held) continue;
    const shape = shapeTarget(m, team, a);
    let t: V2 = shape; let sprint = false; let fixed = false; a.ai.mode = 'shape';
    if (dead) { targets.set(a, { t: shape, sprint: false, fixed: false }); continue; }
    let arrive: number | undefined; let am: ReturnType<typeof attackMove> = null;
    if (a === chaser && chaserPlan) { t = chaserPlan.p; sprint = true; fixed = true; a.ai.mode = a.ai.expectBall > now ? 'receive' : 'chase'; if (a.ai.mode === 'receive') arrive = lofted ? Math.max(0.2, chaserPlan.t - 0.2) : chaserPlan.t; } // (a ball in the air: there a beat early, to attack it)
    else if (a === presser && carrier && sp) { t = m.clearOfSetPiece(v2.add(ballPos, v2.scale(v2.norm(v2.sub(ownGoal, ballPos)), 1)), 0.8); fixed = true; a.ai.mode = 'shape'; }
    else if (a === presser && carrier && dropOff(m, team, carrier)) {
      // dropping off: the nearest man shows him the way, a few yards off and goal-side, rather than diving in
      t = v2.add(ballPos, v2.scale(v2.norm(v2.sub(ownGoal, ballPos)), futsal ? 3.5 : 6)); fixed = true; a.ai.mode = 'press'; a.intent.face = v2.sub(ballPos, a.pos);
    }
    else if (a === presser && carrier) { t = press(m, team, a, carrier, skill, dt); sprint = a.intent.sprint || team.tactics.pressing === 'high'; fixed = true; a.ai.mode = 'press'; }
    else if (a === second && carrier) { t = press(m, team, a, carrier, skill, dt, true); sprint = !!a.intent.sprint; fixed = true; a.ai.mode = 'press'; }
    else if (a === cover && carrier && v2.dist(a.pos, ballPos) < (futsal ? 3.5 : 5) && presser && goalSide(m, team, presser, ballPos) < 0) { t = press(m, team, a, carrier, skill, dt); sprint = !!a.intent.sprint; fixed = true; a.ai.mode = 'press'; } // (the first man is beaten and he's on me: I go)
    else if (a === cover && carrier) { const gs = v2.add(ballPos, v2.scale(v2.norm(v2.sub(ownGoal, ballPos)), (futsal ? 4 : 7) * (team.tactics.pressing === 'high' ? 0.7 : 1))); t = v2.lerp(gs, { x: gs.x, z: gs.z * 0.7 }, 0.5); sprint = v2.dist(a.pos, t) > 8; fixed = true; a.ai.mode = 'cover'; }
    else if (marks.has(a)) {
      const o = marks.get(a)!; const spot = v2.add(o.pos, v2.scale(v2.norm(v2.sub(ownGoal, o.pos)), futsal ? 1.2 : 1.8));
      t = v2.lerp(shape, spot, 0.75); const off = v2.sub(t, shape); const lim = (futsal ? 6 : 11) * 0.8; if (v2.len(off) > lim) t = v2.add(shape, v2.scale(v2.norm(off), lim)); a.ai.mode = 'mark';
    } else if (inPoss && (am = attackMove(m, team, a, carrier, shape)) && (!supporters.includes(a) || ['ST', 'RW', 'LW', 'CAM'].includes(a.role) || am.sprint)) {
      // a forward's move for the situation (on top of the shape): see attackMove
      t = am.t; sprint = am.sprint || v2.dist(a.pos, t) > 12; fixed = true; a.ai.mode = 'run'; faces.set(a, am.face);
    } else if (inPoss && carrier && supporters.includes(a)) {
      // offer an angle: diagonal, at a passing distance, on this player's side of the carrier
      const side = a.home.z >= carrier.home.z ? 1 : -1; const d = futsal ? 6 : 13;
      const angled = { x: carrier.pos.x + team.attackDir * d * 0.55, z: carrier.pos.z + side * d * 0.8 };
      t = v2.lerp(shape, angled, 0.65); sprint = v2.dist(a.pos, t) > 10; a.ai.mode = 'support';
    }
    if (inPoss && m.mods.pushTeam === team.index && m.mods.pushLevel > 0.4 && ['ST', 'LW', 'RW', 'CAM', 'LM', 'RM'].includes(a.role) && !fixed) { t = { x: t.x + team.attackDir * 8, z: t.z }; sprint = true; }
    // a corner: everyone to his part in it (the box, the posts, his man), until the box breaks up after the delivery
    let corner = false;
    if (a !== chaser) { const cs = m.cornerSpot(a); if (cs) { t = cs.t; sprint = cs.sprint; fixed = true; corner = true; a.ai.mode = m.corner?.marks.has(a) ? 'mark' : 'shape'; } }
    // a throw-in: the men who offer themselves go to their spots (short up the line, inside, behind, and one further in)
    if (!corner && a !== chaser) { const ts = m.throwSpot(a); if (ts) { t = ts; sprint = v2.dist(a.pos, ts) > 5; fixed = true; a.ai.mode = 'support'; } }
    // a shooting free kick: the forwards and midfielders gather on the edge of the six-yard box for the rebound
    if (m.freeKick?.direct && m.freeKick.team === team.index && a !== m.freeKick.taker && a.home.x > -0.3) { const gx = team.attackDir * (m.pitch.length / 2 - (futsal ? 4 : 9)); t = { x: gx, z: a.home.z * (futsal ? 3 : 7) }; }
    targets.set(a, { t, sprint, fixed, arrive, corner });
  }
  // ---- spacing: teammates' spots push apart so nobody stacks up on the same patch ----
  const minSpace = futsal ? 4.5 : 9;
  const list = [...targets.entries()].filter(([, v]) => !v.fixed);
  const anchors = [...outfield.filter((a) => !targets.has(a) || targets.get(a)!.fixed).map((a) => (targets.get(a)?.t ?? a.pos))];
  for (let it = 0; it < 3; it++) {
    for (let i = 0; i < list.length; i++) {
      const ti = list[i][1].t;
      for (let k = i + 1; k < list.length; k++) { const tk = list[k][1].t; const d = v2.dist(ti, tk); if (d < minSpace && d > 1e-3) { const push = v2.scale(v2.norm(v2.sub(ti, tk)), (minSpace - d) / 2); list[i][1].t = v2.add(ti, push); list[k][1].t = v2.sub(tk, push); } }
      for (const an of anchors) { const d = v2.dist(list[i][1].t, an); if (d < minSpace * 0.8 && d > 1e-3) list[i][1].t = v2.add(list[i][1].t, v2.scale(v2.norm(v2.sub(list[i][1].t, an)), minSpace * 0.8 - d)); }
    }
  }
  // ---- set pieces: the defending side keeps out of the restricted area; the taker's team-mates give him space ----
  if (sp) {
    const own = sp.team === team.index;
    const clear = sp.kind === 'throw' ? (futsal ? 3 : 4) : futsal ? 4 : 9;
    for (const [a, v] of targets) {
      if (v.corner) continue; // (placed for the corner already)
      if (own) { const d = v2.sub(v.t, ballPos); const dl = v2.len(d); if (dl < clear && sp.kind !== 'corner') v.t = v2.add(ballPos, v2.scale(dl > 0.1 ? v2.norm(d) : { x: team.attackDir, z: 0 }, clear)); }
      else v.t = m.clearOfSetPiece(v.t, 1.5);
      v.sprint = v.sprint && !own; void a;
    }
  }
  // ---- their keeper has it in his hands: everyone keeps out of his area, and nobody runs at him ----
  // (and keeps a few yards off him as well, even where he has walked up to the edge of it)
  if (keeperBall && keeperBall.team !== team.index) {
    const room = futsal ? 5 : 9; const kp = keeperBall.pos;
    for (const [, v] of targets) {
      let t = m.outOfKeeperBox(keeperBall, v.t, 1.5);
      const d = v2.sub(t, kp); const dl = v2.len(d);
      if (dl < room) t = m.outOfKeeperBox(keeperBall, v2.add(kp, v2.scale(dl > 0.1 ? v2.norm(d) : { x: m.teams[keeperBall.team].attackDir, z: 0 }, room)), 1.5);
      v.t = t; v.sprint = false; v.fixed = false;
    }
  }
  // ---- stay onside: runs are held on the line (the second-last defender, or the ball) until the pass is played ----
  if (!futsal && !dead && sp?.kind !== 'corner' && !m.freeKick?.direct) {
    const line = m.offsideLine(team.index) - 0.6; const dir = team.attackDir;
    for (const [, v] of targets) if (!v.fixed && v.t.x * dir > line) v.t = { x: line * dir, z: v.t.z };
  }
  // ---- carriers decide; everyone else moves to their spot (jogging unless far away) ----
  for (const a of ai) {
    if (a.ai.mode !== 'press') { a.intent.face = null; a.intent.jockey = false; } // (press() has set a presser's facing and jockey)
    if (a.busy()) continue;
    if (carrier === a && !ball.held) {
      if (m.phase !== 'play' || a.pendingKick) continue;
      const pressed = nearestOpponent(m, a).dist < 1.6;
      // on the goal line in front of goal: a player puts it in (shoots) rather than walking it over the line
      const gxl = team.attackDir * m.pitch.length / 2;
      // (a side that mustn't score just now doesn't take it that close: it lays it back off instead - a goal that
      // can't count can't be made to miss from a yard out without it looking wrong)
      const allowed = m.mods.goalAllowed[team.index];
      if (!allowed && m.setPiece?.taker !== a && !m.shootout && Math.abs(gxl - a.pos.x) < 9 && Math.abs(a.pos.z) < m.pitch.boxWidth / 2 && !a.pendingKick) { // (a penalty is taken)
        const mate = team.agents.filter((t) => t !== a && !t.isGK).sort((p, q) => Math.abs(gxl - q.pos.x) - Math.abs(gxl - p.pos.x))[0];
        if (mate) { m.startKick(a, 'pass', 0.5, v2.norm(v2.sub(mate.pos, a.pos)), { targetAgent: mate, botSkill: skill }); continue; }
      }
      if (allowed && Math.abs(gxl - a.pos.x) < 3 && Math.abs(a.pos.z) < m.pitch.goalWidth / 2 + 1.5 && !a.pendingKick) {
        const z = (rnd() - 0.5) * m.pitch.goalWidth * 0.6; m.startKick(a, 'shoot', 0.6, v2.norm(v2.sub({ x: gxl, z }, a.pos)), { botSkill: skill, target: { x: gxl, z, y: 0.5 } }); continue;
      }
      if (now >= a.ai.nextDecision || (pressed && now >= a.ai.nextDecision - 0.35)) { a.ai.nextDecision = now + 0.3 + (1 - skill) * 0.3 + rnd() * 0.25; onBall(m, team, a, skill); }
      if (a.ai.mode === 'dribble' && !a.pendingKick) { const d = v2.sub(a.ai.target, a.pos); a.intent.move = v2.len(d) > 0.5 ? v2.norm(d) : { x: 0, z: 0 }; }
      continue;
    }
    const plan = targets.get(a); if (!plan) continue;
    if (dead) { const d = v2.sub(plan.t, a.pos); a.intent.move = v2.len(d) > 1 ? v2.scale(v2.norm(d), 0.5) : { x: 0, z: 0 }; a.intent.sprint = false; continue; }
    const lim = { x: m.pitch.length / 2 - 0.5, z: m.pitch.width / 2 - 0.5 };
    const target = { x: Math.max(-lim.x, Math.min(lim.x, plan.t.x)), z: Math.max(-lim.z, Math.min(lim.z, plan.t.z)) };
    const d = v2.sub(target, a.pos); const dl = v2.len(d);
    a.ai.target = target;
    if (a.ai.mode === 'press') { a.intent.move = dl > 0.3 ? v2.scale(v2.norm(d), Math.min(1, dl)) : { x: 0, z: 0 }; continue; } // press() set facing and jockey
    if (a.ai.mode === 'receive' && m.passFallsShort(a) && v2.dot(d, a.speed() > 2 ? a.vel : a.heading) < 0) {
      // the pass is dying short of him: go back for it at full speed
      a.intent.move = dl > 0.35 ? v2.norm(d) : { x: 0, z: 0 }; a.intent.sprint = dl > 2; a.intent.face = null;
      continue;
    }
    if (a.ai.mode === 'receive' && plan.arrive !== undefined) {
      // time the run to arrive with the ball (no dash there to stand and turn round); keep facing the way he's going
      const need = dl / Math.max(0.15, plan.arrive - 0.12);
      a.intent.move = dl > 0.35 ? v2.scale(v2.norm(d), Math.max(0.25, Math.min(1, need / a.maxSpeed))) : { x: 0, z: 0 };
      a.intent.sprint = need > a.maxSpeed * 0.68; a.intent.face = dl < 2.5 ? a.heading : null; // small adjustments: no turning round
      continue;
    }
    if (a.ai.mode === 'run') { a.intent.move = dl > 0.5 ? v2.scale(v2.norm(d), Math.min(1, dl / 2.5)) : { x: 0, z: 0 }; a.intent.sprint = plan.sprint && dl > 1.5; a.intent.face = dl < 4 ? faces.get(a) ?? null : null; continue; }
    if (dl < 0.6) { a.intent.move = { x: 0, z: 0 }; a.intent.face = v2.sub(ballPos, a.pos); }
    else { a.intent.move = v2.scale(v2.norm(d), Math.min(1, dl / 3)); if (!plan.fixed && dl < 6) a.intent.face = v2.sub(ballPos, a.pos); }
    a.intent.sprint = plan.sprint || dl > (plan.fixed ? 6 : 14);
  }
}

/** What a goalkeeper can do about a shot crossing his plane at `hit` (t seconds from now), from his attributes and
 *  mode: when he can react, how he gets across, and whether his hands can get there. Shared with the director (so it
 *  only interferes with shots the keeper genuinely can't reach) and the shooters (so they aim where he can't).
 *  He gets across the way a keeper does: set and stepping across while he reads it (`step` m/s), then a late, explosive
 *  dive (`launch` m/s sideways off the ground, half a second at most). `speed` is the ground that covers in the time he
 *  has, as an average rate. */
export function keeperSavePlan(m: Match, k: Agent, hit: { t: number; y: number; z: number }) {
  const mode = m.mods.keeper[k.team];
  const handling = (k.card.attrs.diving + k.card.attrs.reflexes) / 198;
  const reaction = Math.max(0.1, Math.min(0.34, 0.25 - handling * 0.1 + (mode === 'soft' ? 0.08 : mode === 'wall' ? -0.05 : 0)));
  const launch = 3.2 + handling * 0.9 + (mode === 'wall' ? 1.4 : mode === 'soft' ? -0.6 : 0);
  const step = 1.0 + handling * 0.5 + (mode === 'wall' ? 0.6 : mode === 'soft' ? -0.4 : 0);
  const lateral = hit.z - k.pos.z;
  // reach: arms at full stretch, less for balls up near the top corner or right at the feet when far out
  const reach = (Math.abs(lateral) < 0.6 ? 0.9 : 1.15) - Math.max(0, hit.y - 1.95) * 0.7;
  const available = Math.max(0, hit.t - reaction - 0.06); // reaction plus the push-off
  const travel = Math.max(0, Math.abs(lateral) - reach);
  const cover = step * Math.max(0, available - DIVE_MAX) + launch * Math.min(available, DIVE_MAX);
  const speed = available > 0 ? cover / available : launch;
  const reachable = hit.y < 2.5 && travel <= cover;
  return { reaction, speed, lateral, reach, travel, reachable, handling, mode, launch, step };
}

/** The shortest a dive can be and still get there: explosive sideways (`launch`), long enough to rise to a high ball
 *  and meet it at the top of his leap, or to get down to a low one. Seconds from push-off to the ball. */
export function diveNeeds(travel: number, ballY: number, lat: number, h: number, launch: number): number {
  const latN = Math.max(0.15, Math.min(1, lat / 1.2));
  // (the hips about a body-width below the ball; standing, they're at 0.9 of his height: the rise is a leap)
  const rise = Math.max(0, Math.min(0.4, ballY - (0.75 - 0.43 * latN) - 0.9 * h));
  const apex = rise > 0 ? 0.1 + Math.sqrt(rise / 4.9) : 0;
  const drop = ballY < 0.9 ? diveDropTime(ballY, lat, h) * 0.85 : 0;
  // (no dive is longer than about half a second: further than that, his feet have to get him across first)
  return Math.min(DIVE_MAX, Math.max(0.26, travel / launch + 0.06, apex, drop));
}
const DIVE_MAX = 0.5;

/** Goalkeeper: arc positioning, reading the shot from the predicted ball path, diving with reaction time, distribution. */
export function updateKeeper(m: Match, team: TeamState, k: Agent, dt: number) {
  const ball = m.ball; const { length: L, goalWidth, goalHeight, boxDepth, futsal } = m.pitch;
  const dir = team.attackDir; const gx = -dir * L / 2;
  const mode = m.mods.keeper[team.index];
  const ballPos: V2 = { x: ball.x, z: ball.z };
  k.intent.face = null; k.intent.jockey = false;
  // down after a save with the ball still loose nearby: he scrambles up (the get-up runs half as long again as fast)
  { const act = k.action; if (act?.type === 'dive' && act.data && act.t > Math.max((act.data.flight ?? 0.3) + 0.1, act.data.arc?.tLand ?? 0) + 0.2 && !ball.held && ball.owner !== k && v2.dist(k.pos, ballPos) < 16 && m.phase === 'play') act.t += dt * 0.8; }
  if (k.busy()) return;
  if (m.phase === 'kickoff' || m.phase === 'goal') { k.intent.move = { x: 0, z: 0 }; return; }
  if (ball.owner === k) {
    k.intent.move = { x: 0, z: 0 }; k.keeperHold += dt;
    if (k.keeperHold > (ball.held ? 1.3 : 0.6) && !k.pendingKick && m.phase === 'play') {
      let best: Agent | null = null; let bs = -Infinity;
      const opp = m.opponentsOf(team.index).agents;
      for (const t of team.agents) { if (t === k) continue; const s = restartScore(m, team, k, t, opp); if (s > bs) { bs = s; best = t; } }
      if (best) { const d = v2.dist(best.pos, k.pos); m.startKick(k, d > 26 && !futsal ? 'lob' : 'pass', 0.75, v2.norm(v2.sub(best.pos, k.pos)), { targetAgent: best, botSkill: 0.8 }); }
      else if (k.keeperHold > 2.5) m.startKick(k, futsal ? 'pass' : 'lob', 0.9, { x: dir, z: 0 }, { clear: true, botSkill: 0.8 }); // (nobody to give it to: he clears it upfield)
    }
    return;
  }
  k.keeperHold = 0;
  // A penalty: keepers commit as it's struck - the human's chosen dive, or a guess
  const pen = m.penalty;
  if (pen && pen.team !== team.index && pen.stage === 'struck' && !k.ai.penDone && m.time - pen.strikeAt < 0.5) {
    k.ai.penDone = true;
    const human = m.humanTeam === team.index;
    // (a guess is a side and a height, not the exact spot: he dives into the area a penalty usually goes, so one placed
    // right into the corner beats him even when he picks the right side, and one closer in on his side is saved)
    const g0 = human && pen.guess ? pen.guess : rnd() < 0.2 ? { z: 0, y: 1.0 } : { z: (rnd() < 0.5 ? -1 : 1) * (goalWidth / 2 - 1.4), y: 0.4 + rnd() * 1.3 };
    let g = { z: Math.max(-(goalWidth / 2 - 1.3), Math.min(goalWidth / 2 - 1.3, g0.z)), y: g0.y };
    // a kick that mustn't go in (a shootout the other side must win): he reads it and goes the right way
    if (!human && !m.mods.goalAllowed[pen.team] || (!human && m.shootout && !m.shootoutAllows(pen.team))) {
      const path = m.predicted(); const planeX = k.pos.x;
      for (let i = 1; i < path.length; i++) { const a0 = path[i - 1], b0 = path[i]; if ((b0.x - planeX) * -dir >= 0 && (a0.x - planeX) * -dir < 0) { const f = (planeX - a0.x) / (b0.x - a0.x || 1e-6); g = { z: a0.z + (b0.z - a0.z) * f, y: Math.max(0.3, a0.y + (b0.y - a0.y) * f) }; break; } }
    }
    else if (!human && g0.z !== 0) {
      // Gone the right way, he can still get to a well-struck one: a keeper who picks the side reads the rest off the
      // taker's body. How often he gets across to the ball itself (and not just the spot he guessed) falls with the
      // pace on it and how far into the corner it is; a full-power kick right into the corner beats him almost always,
      // timing or not. (Where he can't reach, the dive still falls short: the physics decides the save.)
      const path = m.predicted(); const planeX = k.pos.x; let cross: { z: number; y: number } | null = null;
      for (let i = 1; i < path.length; i++) { const a0 = path[i - 1], b0 = path[i]; if ((b0.x - planeX) * -dir >= 0 && (a0.x - planeX) * -dir < 0) { const f = (planeX - a0.x) / (b0.x - a0.x || 1e-6); cross = { z: a0.z + (b0.z - a0.z) * f, y: Math.max(0.3, a0.y + (b0.y - a0.y) * f) }; break; } }
      if (cross && Math.sign(cross.z) === Math.sign(g0.z) && Math.abs(cross.z) < goalWidth / 2 + 0.1 && cross.y < goalHeight + 0.1) {
        const pk = Math.max(0, Math.min(1, (ball.speed3() - 17) / 13)); // (penalty pace: 17 m/s soft to 30 full)
        const corner = Math.max(0, Math.min(1, (Math.abs(cross.z) - (goalWidth / 2 - 1.3)) / 1.0));
        const pRead = Math.max(0.03, 0.9 - 0.45 * pk - 0.25 * corner - 0.25 * pk * corner);
        if (rnd() < pRead) g = { z: cross.z, y: cross.y };
      }
    }
    const lat = g.z - k.pos.z;
    if (Math.abs(lat) > 0.6) {
      const side = Math.sign(lat); const yawK = Math.atan2(k.heading.x, k.heading.z); const leftZ = -Math.sin(yawK);
      k.ai.dive = { side: Math.sign(side * leftZ) || 1, worldSide: side, mode: 'normal', flight: 0.42, vel: { x: 0, z: side * Math.min(5.5, Math.max(0, Math.abs(lat) - 0.85) / 0.42) }, hands: { x: gx + dir * 0.3, y: g.y, z: g.z }, high: g.y, lat: Math.abs(lat) }; // (the body goes to an arm's length short of it: the hands do the rest)
      k.ai.diveAt = m.time + 0.02; k.ai.shotKey = ball.lastTouchTime;
    } else { k.ai.shotKey = ball.lastTouchTime; k.intent.move = { x: 0, z: 0 }; return; } // stays big in the middle
  }
  if (!pen) k.ai.penDone = false;
  // Pending dive (reaction time elapsed?)
  if (k.ai.dive && m.time >= k.ai.diveAt) {
    const d = k.ai.dive; k.ai.dive = null;
    k.startAction('dive', diveTime(k, d), d.side, d);
    return;
  }
  // ---- reading a shot, the way a keeper sees it ----
  // He doesn't know where it's going the instant it's struck. After his reaction time he has a first read of it,
  // which sharpens as the ball comes (a shot from close in gives him less to go on than one from range). With time in
  // hand he side-steps across, set and facing it, and only dives when he has to, as late as he can and still get
  // there; if he's got across in time he simply takes it. (A shot that mustn't go in is read perfectly.)
  const toward = !ball.owner && !ball.held && ball.vx * -dir > 4 && m.phase === 'play';
  const shotKey = ball.lastTouchTime;
  if (k.ai.dive && k.ai.shotKey !== shotKey) k.ai.dive = null; // deflected before he went: read it again
  if (toward && k.ai.shotKey !== shotKey) {
    const path = m.predicted(); const planeX = k.pos.x;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if ((b.x - planeX) * -dir >= 0 && (a.x - planeX) * -dir < 0) {
        const f = (planeX - a.x) / (b.x - a.x || 1e-6);
        let t = a.t + (b.t - a.t) * f, y = a.y + (b.y - a.y) * f, z = a.z + (b.z - a.z) * f; let px = planeX;
        // off his line and it's going over him to dip under the bar: he takes it further back, where it comes down
        // into reach (back-pedalling as he goes across)
        // ...and one struck across him from an angle, wide of him as it passes but ending up inside the far post: he
        // goes back and across to where it's within reach rather than judging it where it's level with him
        let across = false;
        if (y <= 1.95 && Math.abs(z - k.pos.z) > 1.0 && Math.abs(k.pos.x - gx) > 0.6) {
          for (let j = i; j < path.length; j++) { const q = path[j]; if ((q.x - gx) * dir < 0) { across = Math.abs(q.z) < goalWidth / 2 + 0.2 && q.y < goalHeight + 0.2 && Math.abs(q.z - k.pos.z) < Math.abs(z - k.pos.z) - 0.4; break; } }
        }
        if (y > 1.95 || across) {
          const sp = keeperSavePlan(m, k, { t, y, z }).speed; let bestSlack = -Infinity;
          for (let j = i; j < path.length; j++) {
            const q = path[j]; if ((q.x - gx) * dir < 0.35) break; if (q.y > 2.3) continue;
            // (of the places he could meet it, the one that leaves him most time to spare: the further back, the lower
            // and later it is, but the further he has to go)
            const gapQ = Math.hypot(q.z - k.pos.z, q.x - k.pos.x); const reachQ = 1.15 - Math.max(0, q.y - 1.95) * 0.7;
            const slack = q.t - Math.max(0, gapQ - reachQ * 0.6) / sp;
            if (slack > bestSlack) { bestSlack = slack; t = q.t; y = q.y; z = q.z; px = q.x; }
          }
        }
        if (t > 1.8 || Math.abs(z) > goalWidth / 2 + 0.8 || y > goalHeight + 0.5) break;
        // (a ball that comes across him but isn't going in - a cross dropping into the box, one going wide - is no shot:
        // it's one to come and claim or to leave, not to dive at)
        { let onGoal = false; for (let j = i; j < path.length; j++) { const q = path[j]; if ((q.x - gx) * dir < 0) { onGoal = Math.abs(q.z) < goalWidth / 2 + 1 && q.y < goalHeight + 0.6; break; } } if (!onGoal) break; }
        let rd = reads.get(k);
        if (!rd || rd.key !== shotKey) {
          const handling = (k.card.attrs.diving + k.card.attrs.reflexes) / 198;
          const shooter = ball.lastTouchTeam ?? -1; const sure = mode === 'wall' || (shooter >= 0 && shooter !== team.index && !m.mods.goalAllowed[shooter]);
          const sigma = sure ? 0 : (0.14 + (1 - handling) * 0.45) * Math.min(1.3, ball.speed3() / 24);
          const g = () => (rnd() + rnd() + rnd() - 1.5) * 1.15;
          // (struck from range, the ball moves in the air - the bend on a curler, the late swerve and dip on one that's
          // hit hard - and he reads that late: how far it's from, for the rest of its flight)
          const long = sure ? 0 : Math.max(0, Math.min(1, (Math.hypot(ball.x - gx, ball.z) - 14) / 10)) * (1.15 - handling * 0.3);
          rd = { key: shotKey, seeAt: m.time + keeperSavePlan(m, k, { t, y, z }).reaction, ez: g() * sigma + g() * long * 0.55 * Math.min(1.3, ball.speed3() / 28), ey: g() * sigma * 0.5, long };
          reads.set(k, rd);
        }
        k.intent.face = v2.sub(ballPos, k.pos);
        if (m.time < rd.seeAt) { k.intent.move = { x: 0, z: 0 }; return; } // still reacting: set, weight on his toes
        const shrink = Math.min(1, t / 0.55); let ez = z + rd.ez * shrink; const ey = Math.max(0.2, Math.min(2.5, y + rd.ey * shrink));
        // (the bend: he sees the line it's on now, and how much it's going to come back only as it does)
        if (rd.long > 0 && Math.abs(ball.vx) > 1) { const zLin = ball.z + ball.vz * (px - ball.x) / ball.vx; ez += (zLin - z) * rd.long * 0.7 * Math.max(0, Math.min(1, (t - 0.1) / 0.5)); }
        // (he can misjudge how far across it is, never which side of him it's going)
        { const real = z - k.pos.z; if (Math.abs(real) > 0.3 && (ez - k.pos.z) * real < 0) ez = k.pos.z + Math.sign(real) * 0.15; }
        const plan = keeperSavePlan(m, k, { t, y: ey, z: ez });
        const lateral = ez - k.pos.z; const side = Math.sign(lateral) || 1; // (always toward the ball as he reads it)
        const back = px - k.pos.x; const gap = Math.hypot(lateral, back); // (how far he is from where he'll meet it)
        // close to him: shuffle across and take it with the hands (the anticipation step plans the catch)
        if (gap < (ey > 0.35 ? 0.85 : 0.55) && ey < 1.9) { k.intent.move = { x: Math.sign(back) * Math.min(1, Math.abs(back) * 2), z: Math.sign(lateral) * Math.min(1, Math.abs(lateral) * 2) }; k.intent.sprint = true; return; }
        const travel = Math.max(0, gap - plan.reach * 0.6);
        // He waits for it. A keeper doesn't go the instant he sees where it's going: he stays set, steps across, and
        // launches as late as he can and still get there, an explosive dive (a top corner from range is a leap timed to
        // meet it at the top of it, a low one a drop to get down behind it). Going early is what makes a dive look
        // floaty: a slow, long hang in the air.
        const need = diveNeeds(travel, ey, gap, k.card.look.height / 1.8, plan.launch);
        if (t > need + 0.05) {
          // time in hand: quick set steps across (and back) to it, facing it, weight forward
          // (more ground than a dive can cover: bigger, quicker steps)
          const stepF = Math.min(1, (plan.step / 3.4) * (travel > plan.launch * (DIVE_MAX - 0.06) ? 1.35 : 1) * Math.min(1, gap / 0.6));
          k.intent.move = v2.scale(v2.norm({ x: back, z: lateral }), stepF); k.intent.jockey = true; k.intent.sprint = false; return;
        }
        // (already shaping to take it with his hands: he stays with that, moving his feet - no late lunge on top of it)
        if (k.action?.type === 'trap' && k.action.data?.part === 'hands' && !k.action.data.done) { k.intent.move = v2.norm({ x: back, z: lateral }); k.intent.jockey = true; k.intent.sprint = false; return; }
        const flight = Math.max(0.12, Math.min(DIVE_MAX + 0.05, t - 0.02));
        const speed = Math.min(plan.launch, travel / Math.max(0.08, flight - 0.05)); // (he covers it in the flight, less the push-off)
        const go = gap < 0.05 ? { x: 0, z: side } : v2.norm({ x: back, z: lateral });
        const yawK = Math.atan2(k.heading.x, k.heading.z); const leftZ = -Math.sin(yawK);
        k.ai.shotKey = shotKey; // one dive per shot
        // (going back for it, he doesn't throw himself through his own goal: the backward part is what gets him to the line)
        const vel = v2.scale(go, speed); { const room = Math.max(0, (k.pos.x - gx) * dir) + 0.25; if (vel.x * dir < 0) vel.x = -dir * Math.min(Math.abs(vel.x), room / 0.65); }
        const dv = { side: Math.sign(side * leftZ) || 1, worldSide: side, mode, flight, vel, hands: { x: px, y: Math.max(0.25, Math.min(2.4, ey)), z: ez }, high: ey, lat: Math.abs(ez - k.pos.z) };
        k.startAction('dive', diveTime(k, dv), dv.side, dv);
        return;
      }
    }
  }
  if (k.ai.dive) { k.intent.move = { x: 0, z: 0 }; return; } // set, waiting for the moment to go
  let target: V2; let sprint = false; let set = false;
  const inBox = Math.abs(ball.x - gx) < boxDepth && Math.abs(ball.z) < m.pitch.boxWidth / 2;
  const looseBall = !ball.owner && ball.speed() < 9;
  const myDist = v2.dist(k.pos, ballPos);
  let closestOther = Infinity; for (const o of m.agents) if (o !== k) closestOther = Math.min(closestOther, v2.dist(o.pos, ballPos));
  const center = { x: gx + dir * 0.6, z: 0 };
  const carrier = ball.owner && ball.owner.team !== team.index ? ball.owner : null;
  const live = !ball.owner && !ball.held && !ball.inFlightShot && m.phase === 'play' && !m.setPiece && ball.lastTouchTeam !== team.index;
  const claim = live ? claimPoint(m, team, k) : null;
  const sweep = live && !claim ? sweepPoint(m, team, k) : null;
  // He reads the play a pass ahead: he sets himself for where the ball is going to be played from next (the man a
  // pass is going to, the head a cross is going to, the carrier a stride on), not where it is now.
  const threat = threatPoint(m, team, k, carrier);
  if (m.setPiece?.kind === 'penalty' && m.setPiece.team !== team.index) { target = { x: gx + dir * 0.3, z: 0 }; }
  else if (looseBall && inBox && myDist < closestOther + 1 && myDist < (futsal ? 6 : 10)) { target = interceptPoint(m, k, 2.2); k.ai.mode = 'collect'; sprint = true; }
  else if (claim) { target = claim; k.ai.mode = 'collect'; sprint = true; } // a cross he can get to first: he comes and takes it
  else if (sweep) { target = sweep; k.ai.mode = 'collect'; sprint = true; } // a ball played in behind that's his: off his line to sweep it up
  else if (threat.who && !m.setPiece && oneOnOne(m, team, k, threat.who, threat.p)) {
    // through on goal (or about to be, the ball on its way to him): off his line to narrow the angle, set as the
    // forward gets close, and down at his feet if the ball gets away from him
    const toBall = v2.sub(threat.p, center); const dist = v2.len(toBall);
    target = v2.add(center, v2.scale(v2.norm(toBall), Math.max(1, Math.min(futsal ? 4 : 8, dist - (futsal ? 4 : 7)))));
    const near = v2.dist(k.pos, threat.p); sprint = near > (futsal ? 7 : 11); set = near < (futsal ? 5 : 8) || threat.who.pendingKick !== null; k.ai.mode = 'guard';
    if (carrier && near < 2.1 && v2.dist(carrier.pos, ballPos) > 0.75 && m.inOwnBox(k, ball.x, ball.z) && mode !== 'soft' && !carrier.pendingKick) {
      const to = v2.norm(v2.sub(ballPos, k.pos)); const yawK = Math.atan2(k.heading.x, k.heading.z); const sideZ = Math.sign(to.z || 1); const leftZ = -Math.sin(yawK);
      // (down on his side across the ball, spread)
      const dv = { side: Math.sign(sideZ * leftZ) || 1, worldSide: sideZ, mode, flight: 0.26, vel: v2.scale(to, Math.min(5, near / 0.22)), hands: { x: ball.x, y: 0.25, z: ball.z }, high: 0.25, lat: 1.2 };
      k.startAction('dive', diveTime(k, dv), dv.side, dv);
      return;
    }
  }
  else {
    const T = threat.p; const dist = v2.len(v2.sub(T, center));
    // how far off his line: well out (sweeping) when play is at the other end, coming back as it nears, a few yards
    // out to cut the angle when it's in shooting range, back toward his line for a ball wide by the byline
    const byline = Math.abs(T.x - gx) < 8 && Math.abs(T.z) > goalWidth / 2 + 2;
    const crossing = !futsal && !byline && Math.abs(T.z) > m.pitch.boxWidth / 2 - 4 && Math.abs(T.x - gx) < 30;
    if (crossing) {
      // out wide in a crossing position: a yard or two off his line, about the middle of his goal (a shade to the near
      // side), open to the whole box, where he can come for the cross or get across for a header
      target = { x: gx + dir * 1.6, z: Math.sign(T.z) * 0.5 };
    } else {
      // squared up: on the line that splits the angle between the posts as the ball sees them, as far out along it
      // as the range calls for (from a tight angle that's the near post)
      const w = goalWidth / 2; const d1 = Math.hypot(gx - T.x, -w - T.z), d2 = Math.hypot(gx - T.x, w - T.z);
      const B = { x: gx, z: -w + 2 * w * d1 / (d1 + d2) }; const u = v2.norm(v2.sub(T, B));
      const out = futsal ? Math.min(2.5, Math.max(0.3, dist * 0.09)) : byline ? 0.5 : dist > 45 ? Math.min(9, 4.5 + (dist - 45) * 0.25) : Math.min(4.5, Math.max(0.6, dist * 0.11));
      target = v2.add(B, v2.scale(u, (out + (byline ? 0 : 0.6)) / Math.max(0.35, Math.abs(u.x))));
    }
    target.z = Math.max(-goalWidth / 2 + 0.3, Math.min(goalWidth / 2 - 0.3, target.z));
    k.ai.mode = 'guard';
    // someone is shaping to shoot: he gets set (stops, on his toes) rather than still walking when it's struck
    set = !!carrier && carrier.pendingKick?.kind === 'shoot' && dist < 35;
    // a free kick in range: set on the line, shaded to the side the wall doesn't cover
    if (m.freeKick?.direct && m.freeKick.team !== team.index) target = { x: gx + dir * 0.45, z: m.freeKick.keeperZ };
  }
  // shaping to take a ball in the air with his hands: he gets his body behind where he'll meet it (an arm's length
  // short of it, so it's caught in front of him), not still running to where he was going
  { const ta = k.action; const td = ta?.data;
    if (ta?.type === 'trap' && td?.part === 'hands' && !td.done && td.contact) {
      const cp = { x: td.contact.x, z: td.contact.z }; const left = Math.max(0.05, td.tc - ta.t);
      const off = v2.sub(k.pos, cp); const body = v2.add(cp, v2.scale(v2.norm(off), Math.min(0.38, v2.len(off))));
      const need = v2.sub(body, k.pos); const nl = v2.len(need);
      k.intent.face = v2.sub(cp, k.pos); k.intent.move = nl < 0.05 ? { x: 0, z: 0 } : v2.scale(v2.norm(need), Math.min(1, nl / (k.maxSpeed * left)));
      k.intent.sprint = nl > 1; k.intent.jockey = false; return;
    } }
  // he follows the play a beat behind it, and doesn't fidget for every yard the ball moves
  let gt = guards.get(k); if (!gt || k.ai.mode !== 'guard' || v2.dist(gt, target) > 6) gt = { ...target }; else gt = v2.lerp(gt, target, 1 - Math.exp(-dt / 0.16)); guards.set(k, gt);
  const d = v2.sub(gt, k.pos); const dl = v2.len(d); const dead = k.ai.mode === 'guard' ? 0.3 : 0.2;
  k.intent.face = v2.sub(ballPos, k.pos);
  if (set || dl < dead) { k.intent.move = { x: 0, z: 0 }; k.intent.sprint = false; return; }
  // (running to a spot to take the ball there, he eases up in time to arrive there and be set, not run through it)
  k.intent.move = v2.scale(v2.norm(d), Math.min(1, dl / 1.2, k.ai.mode === 'collect' ? Math.sqrt(2 * 9 * dl) / k.maxSpeed : 1));
  k.intent.jockey = k.ai.mode === 'guard' && dl < 2.5 && !sprint; // small adjustments are side-steps, facing the ball
  k.intent.sprint = sprint || dl > 3;
}

/** How long a dive takes, push-off to back on his feet. */
function diveTime(k: Agent, d: any): number { const arc = diveArc(d, k.card.look.height / 1.8); return Math.max(1.1, Math.max(d.flight + 0.1, arc.tLand) + 0.5 + arc.flat * 0.65); }

const reads = new WeakMap<Agent, { key: number; seeAt: number; ez: number; ey: number; long: number }>();
const guards = new WeakMap<Agent, V2>();

/** Is the carrier (or the man the ball is on its way to, at `at`) through on goal: in front of it, close, with an
 *  angle to shoot, and nobody goal-side of him near enough to stop him? */
function oneOnOne(m: Match, team: TeamState, k: Agent, carrier: Agent, at: V2 = carrier.pos): boolean {
  const { length: L, boxWidth, goalWidth, futsal } = m.pitch; const gx = -team.attackDir * L / 2;
  const d = Math.abs(at.x - gx); if (d > (futsal ? 10 : 24) || Math.abs(at.z) > boxWidth / 2 - 2) return false;
  if (Math.abs(at.z) > goalWidth / 2 + 1 + d * 0.9) return false; // (by the byline at a tight angle: he guards his near post)
  if (carrier.vel.x * team.attackDir > -2.5 && d > (futsal ? 5 : 10)) return false; // (he isn't bearing down on goal)
  const bp = at === carrier.pos ? { x: m.ball.x, z: m.ball.z } : at;
  for (const t of team.agents) { if (t === k) continue; if (goalSide(m, team, t, bp) > 0.3 && v2.dist(t.pos, carrier.pos) < (futsal ? 3 : 5.5)) return false; }
  return true;
}

const claims = new WeakMap<Agent, number>();
/** A high ball into his area (a cross, a corner, a punt) that he can get to first: where he takes it. He looks all
 *  the way along its drop (a cross from wide is still out by the touchline as it starts to come down: it's where it
 *  comes down in his area that matters), and in his six-yard box it's his ball, traffic or not. */
function claimPoint(m: Match, team: TeamState, k: Agent): V2 | null {
  const { length: L, futsal } = m.pitch; if (futsal) return null;
  const gx = -team.attackDir * L / 2; const b = m.ball; if (b.y < 1.6 && b.vy <= 0) return null;
  const opp = m.opponentsOf(team.index).agents; let apex = false; let py = b.y;
  // (once he's called for it and gone, he keeps going: a keeper who comes has to come all the way)
  const committed = (claims.get(k) ?? -1) > m.time;
  // (he attacks it: the first place along the drop he can get to and take it, at the top of his reach, before an
  // attacker waiting under it can get his head to it lower down)
  const soft = m.mods.keeper[team.index] === 'soft';
  let best: V2 | null = null;
  for (const q of m.predicted()) {
    if (q.y < py) apex = true; py = q.y;
    if (!apex || q.y > 2.35 || q.t < (committed ? 0.02 : 0.25)) continue;
    if (q.y < 1.0) break;
    if (Math.abs(q.x - gx) > 11 || Math.abs(q.z) > 9.5) continue; // (not over his area: yet)
    const p = { x: q.x, z: q.z }; const d = v2.dist(k.pos, p); const mine = d / (k.maxSpeed * 0.85) + (committed ? 0 : 0.25);
    if (mine > q.t + (committed ? 0.15 : -0.05) || best) continue;
    // (dropping in his own patch, the six-yard box and the front of it up to about the penalty spot between the posts,
    // it's his ball if he can get there in time, traffic or not; a beatable keeper the script is letting a goal past
    // keeps to the six-yard box)
    const six = Math.abs(q.x - gx) < (soft ? 5.5 : 8) && Math.abs(q.z) < (soft ? 9.2 : m.pitch.goalWidth / 2 + 2.5);
    let theirs = Infinity; for (const o of opp) theirs = Math.min(theirs, v2.dist(o.pos, p) / (o.maxSpeed * 0.9) + 0.1);
    if (committed || six || theirs > q.t - 0.25 || d < 3.5) best = p; // (his patch, nobody will be under it, or it's on top of him)
  }
  if (best) claims.set(k, m.time + 0.3);
  return best;
}

/** A ball played in behind (a through ball, an overhit pass) running into his area or just outside it, that he can
 *  get to before any of them, and that no defender has covered: where he sweeps it up. */
function sweepPoint(m: Match, team: TeamState, k: Agent): V2 | null {
  const { length: L, boxDepth, boxWidth, futsal } = m.pitch; const gx = -team.attackDir * L / 2; const b = m.ball;
  if (Math.hypot(b.vx, b.vz) < 3) return null; // (a slow loose ball: collected as one)
  const reachX = boxDepth + (futsal ? 1 : 5), reachZ = boxWidth / 2 + (futsal ? 0.5 : 3);
  const opp = m.opponentsOf(team.index).agents.filter((o) => !o.isGK), mates = team.agents.filter((a) => a !== k);
  // (the first moment any of them could get to it, anywhere along its path)
  let theirs = Infinity;
  const path = m.predicted();
  for (const q of path) { if (q.y > 2.2) continue; for (const o of opp) if (v2.dist(o.pos, q) / (o.maxSpeed * 0.95) + 0.1 <= q.t) { theirs = q.t; break; } if (theirs < Infinity) break; }
  for (const q of path) {
    if (q.t >= theirs - 0.2) return null; // (they'd be there with him or first: he doesn't race them for it)
    if (q.y > 1.2 || Math.abs(q.x - gx) > reachX || Math.abs(q.z) > reachZ) continue;
    const p = { x: q.x, z: q.z }; if (v2.dist(k.pos, p) / (k.maxSpeed * 0.92) + 0.2 > q.t) continue;
    // (a defender who's already on it, out beyond the heart of the box, is left to it)
    let ours = Infinity; for (const a of mates) ours = Math.min(ours, v2.dist(a.pos, p) / (a.maxSpeed * 0.9));
    if (ours < q.t - 0.3 && Math.abs(q.x - gx) > boxDepth * 0.6) return null;
    return p;
  }
  return null;
}

/** Where the threat will come from: the carrier a stride on, or the man a loose ball is on its way to (the first of
 *  them who can get to it before one of ours), or else the ball. */
function threatPoint(m: Match, team: TeamState, k: Agent, carrier: Agent | null): { p: V2; who: Agent | null } {
  const b = m.ball; const here = { x: b.x, z: b.z };
  if (carrier) return { p: { x: b.x + carrier.vel.x * 0.25, z: b.z + carrier.vel.z * 0.25 }, who: carrier };
  if (b.owner || b.held || b.inFlightShot || Math.hypot(b.vx, b.vz) < 2) return { p: here, who: null };
  const opp = m.opponentsOf(team.index).agents, mates = team.agents;
  for (const q of m.predicted()) {
    if (q.y > 2.4) continue;
    let who: Agent | null = null, theirs = Infinity;
    for (const o of opp) { if (o.isGK) continue; const t = v2.dist(o.pos, q) / (o.maxSpeed * 0.9) + 0.15; if (t < theirs) { theirs = t; who = o; } }
    let ours = Infinity; for (const a of mates) { if (a === k || a.isGK) continue; ours = Math.min(ours, v2.dist(a.pos, q) / (a.maxSpeed * 0.9) + 0.15); }
    if (ours <= q.t + 0.05 && ours < theirs - 0.2) return { p: here, who: null }; // (one of ours gets to it first)
    if (theirs <= q.t + 0.05) return { p: { x: q.x, z: q.z }, who };
  }
  return { p: here, who: null };
}
