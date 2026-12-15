// Prints every team and player the commentators need to be able to name (for generate.py).
import { TEAMS, rosterOf } from '../../shared/teams';
console.log(JSON.stringify(TEAMS.map((t) => ({ id: t.id, name: t.name, players: rosterOf(t.id).map((p) => ({ id: p.id, name: p.shortName })) }))));
