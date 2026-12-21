// Prints every team and its players (for generate.py): the crowd sings about the opposition by name.
import { ALL_TEAMS, NATIONAL_TEAMS, rosterOf } from '../../shared/teams';
const nations = new Set(NATIONAL_TEAMS.map((t) => t.id));
console.log(JSON.stringify(ALL_TEAMS.map((t) => ({ id: t.id, name: t.name, nation: nations.has(t.id), players: rosterOf(t.id).map((p) => ({ id: p.id, name: p.name, short: p.shortName, pos: p.position, rating: p.rating })) }))));
