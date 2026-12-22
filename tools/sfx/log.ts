/** The sounds a stretch of a headless match would play (for tools/sfx/demo.py): JSON lines of
 *  {t, name, gain, pan, rate, lowpass, delay}. Usage: npx tsx tools/sfx/log.ts <surface> <seconds> [seed] */
import { Match } from '../../src/game/match';
import { PITCH_11, PITCH_FUTSAL } from '../../src/game/pitch';
import type { SurfaceId } from '../../src/game/surface';
import { TEAM_BY_ID, rosterOf, startingXI } from '../../shared/teams';
import { PitchSfx } from '../../src/app/pitchSfx';
import { whistleKind } from './whistles';

const surface = (process.argv[2] ?? 'dry') as SurfaceId; const secs = Number(process.argv[3] ?? 20); let s = Number(process.argv[4] ?? 7);
Math.random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
const futsal = surface === 'court';
const home = TEAM_BY_ID['lon-royals'], away = TEAM_BY_ID['mad-blancos'];
const xi = (id: string) => { const r = startingXI(rosterOf(id)); return futsal ? r.slice(0, 5) : r; };
const m = new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: futsal ? 'futsal' : 'kickoff', humanTeam: null, script: null, durationSec: 600, clockMinutes: 90, surface,
  teams: [{ team: home, players: xi(home.id), kit: home.home, kitKey: 'h', name: home.name, short: home.short }, { team: away, players: xi(away.id), kit: away.home, kitKey: 'a', name: away.name, short: away.short }] } as any);
let t = 0; const out: string[] = [];
const sfx = new PitchSfx(m, { play: (name, o = {}) => { out.push(JSON.stringify({ t: +t.toFixed(3), name, ...o })); return 0.2; }, has: () => true }, () => ({ x: 0, y: 22, z: futsal ? 30 : 58, rx: 1, rz: 0 }));
m.on((e) => { const w = whistleKind(e); if (w) out.push(JSON.stringify({ t: +t.toFixed(3), name: w, gain: 0.2 })); });
for (let i = 0; i < secs * 30; i++) { m.update(1 / 30); sfx.update(1 / 30); t += 1 / 30; }
console.log(out.join('\n'));
