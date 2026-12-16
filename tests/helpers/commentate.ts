// A whole match with the commentary box listening (for tests and for reading transcripts).
import { readFileSync } from 'node:fs';
import { Match } from '../../src/game/match';
import { PITCH_11, PITCH_FUTSAL } from '../../src/game/pitch';
import { generateMatchScript } from '../../shared/script';
import { Rng } from '../../shared/rng';
import { TEAM_BY_ID, rosterOf, startingXI } from '../../shared/teams';
const futsalFive = (xi: ReturnType<typeof startingXI>) => [xi[0], xi[2], xi[8], xi[10], xi[9]];
import { CommentaryDirector, timeline, type Part, type Voice } from '../../src/commentary/director';
import { CommentaryVoices, type Manifest } from '../../src/commentary/voices';

export const manifest = JSON.parse(readFileSync(new URL('../../public/commentary/manifest.json', import.meta.url), 'utf8')) as Manifest;

/** A whole match with the commentary box listening: what was said, when, and what it was. */
export function commentate(mode: 'kickoff' | 'futsal', seed: string, minutes = 0) {
  // the simulation's own dice (Math.random) seeded too, so a seed is always the same match
  const rnd = Math.random; const dice = new Rng(seed + 'm'); Math.random = () => dice.next();
  try { return run(mode, seed, minutes); } finally { Math.random = rnd; }
}
function run(mode: 'kickoff' | 'futsal', seed: string, minutes: number) {
  const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
  const script = generateMatchScript(new Rng(seed), mode, 'win', 2, 0.6);
  const futsal = mode === 'futsal'; const hx = startingXI(rosterOf(home.id)), ax = startingXI(rosterOf(away.id));
  const m = new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode, humanTeam: null, script, durationSec: minutes ? minutes * 60 : script.durationSec, clockMinutes: futsal ? 40 : 90,
    teams: [{ team: home, players: futsal ? futsalFive(hx) : hx, kit: home.home, kitKey: home.id + ':h', name: home.name, short: home.short },
      { team: away, players: futsal ? futsalFive(ax) : ax, kit: away.home, kitKey: away.id + ':h', name: away.name, short: away.short }] });
  // every clip labelled with what it is, so the log reads as a transcript
  const bank = CommentaryVoices.fromManifest(manifest); const label = new Map<string, string>();
  for (const cat of Object.keys(manifest.lines)) for (const c of bank.lines(cat)) label.set(`${c.file}@${c.o}`, cat);
  for (const a of m.agents) for (const form of ['passing', 'call', 'lead'] as const) { const c = bank.name(a, form); if (c) label.set(`${c.file}@${c.o}`, `name:${a.card.shortName}${form === 'passing' ? '' : form === 'call' ? '!' : '...'}`); }
  for (const id of [home.id, away.id]) for (const as of ['home', 'away'] as const) { const c = bank.team(id, as); if (c) label.set(`${c.file}@${c.o}`, `team:${id}`); }
  let t = 0; const said: { t: number; len: number; first: string; last: string; parts: Part[]; what: string[]; keys: string[]; who: string; stoppedAt?: number }[] = []; const goals: number[] = [];
  const voice: Voice = {
    play(parts: Part[]) { said.push({ t, len: timeline(parts).end, first: parts[0].clip.who, last: parts[parts.length - 1].clip.who, parts, what: parts.map((p) => label.get(`${p.clip.file}@${p.clip.o}`) ?? '?'), keys: parts.map((p) => `${p.clip.file}@${p.clip.o}`), who: parts.map((p) => p.clip.who).join('') }); },
    stop() { const last = said[said.length - 1]; if (last && last.t + last.len > t && last.stoppedAt === undefined) last.stoppedAt = t; },
  };
  const rng = new Rng(seed + 'c'); const d = new CommentaryDirector(m, bank, voice, () => rng.next());
  d.intro(home.id, away.id, futsal);
  let afterGoal = false;
  m.on((e) => {
    if (e.type === 'goal') { goals.push(t); afterGoal = true; }
    if (e.type === 'kickoff' && afterGoal) {
      // the instant replay: the match waits while it plays
      afterGoal = false; d.replay(); for (let i = 0; i < 60 * 8; i++) { t += 1 / 60; d.update(1 / 60); } d.replayEnd();
    }
  });
  const dt = 1 / 60;
  while (!m.ended && t < 60 * 30) { m.update(dt); t += dt; d.update(dt); }
  for (let i = 0; i < 600; i++) { t += dt; d.update(dt); }
  d.dispose();
  return { said, goals, t, m };
}

