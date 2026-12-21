import type { PlayerCard } from '@shared/types';
import { rosterOf, startingXI } from '@shared/teams';
import { FORMATION_433, FORMATION_FUTSAL } from './pitch';
import { fitSlots, formationById } from './tactics';

/** A side's starting line-up: who plays in each slot of its formation.
 *
 *  The match takes the players in that order and puts each in his slot (`ordered` on the team setup), so what you set
 *  up on the pitch in the menu is exactly what kicks off. A line-up you've edited is saved with the formation it was
 *  made for; under another formation the same players are refitted to its slots the way the match refits a side when
 *  its formation changes mid-game (each to the nearest slot that suits where he was playing). */

/** The five of a futsal side, from its XI: the keeper, a centre-back, both wingers and the striker. */
export function futsalFive(xi: PlayerCard[]): PlayerCard[] { return [xi[0], xi[2], xi[8], xi[10], xi[9]]; }

/** What's kept for a side whose line-up has been changed: the formation it was set for, and a card id per slot. */
export interface SavedLineup { f: string; ids: string[] }

/** The template a default line-up comes in (the 4-3-3 the squad is picked for, or the futsal five's diamond). */
const template = (futsal: boolean) => (futsal ? FORMATION_FUTSAL : FORMATION_433);

/** Players in one formation's slot order, moved to another formation's: each to the slot that suits him best. */
export function refit(cards: PlayerCard[], from: Array<{ role: string; x: number; z: number }>, toId: string, futsal: boolean): PlayerCard[] {
  const to = formationById(toId, futsal).slots;
  if (cards.length !== to.length || from.length !== to.length) return cards.slice();
  const fit = fitSlots(from.map((s) => ({ x: s.x, z: s.z })), from.map((s) => s.role), to);
  const out = new Array<PlayerCard>(to.length);
  cards.forEach((c, i) => { out[fit[i]] = c; });
  return out.every(Boolean) ? out : cards.slice();
}

/** The side's usual line-up: its best XI (or five), in the formation's slot order. */
export function defaultLineup(teamId: string, futsal: boolean, formationId: string): PlayerCard[] {
  const xi = startingXI(rosterOf(teamId)); const players = futsal ? futsalFive(xi) : xi;
  return refit(players, template(futsal), formationId, futsal);
}

/** The line-up a side will play: the saved one if it's still good (every card in the squad, nobody twice, one per slot),
 *  refitted if it was set for another formation; otherwise the usual one. */
export function resolveLineup(teamId: string, futsal: boolean, formationId: string, saved?: SavedLineup | null): PlayerCard[] {
  const squad = rosterOf(teamId); const n = formationById(formationId, futsal).slots.length;
  if (saved && saved.ids.length === n && new Set(saved.ids).size === n) {
    const cards = saved.ids.map((id) => squad.find((c) => c.id === id));
    if (cards.every((c): c is PlayerCard => !!c)) {
      const f = formationById(saved.f, futsal);
      return f.id === formationById(formationId, futsal).id ? cards : refit(cards, f.slots, formationId, futsal);
    }
  }
  return defaultLineup(teamId, futsal, formationId);
}

/** Everyone in the squad who isn't in the line-up, best first. */
export function benchOf(teamId: string, lineup: PlayerCard[]): PlayerCard[] {
  const inXI = new Set(lineup.map((c) => c.id));
  return rosterOf(teamId).filter((c) => !inXI.has(c.id)).sort((a, b) => b.rating - a.rating);
}

const RELATED: Record<string, string[]> = {
  GK: [], CB: ['CDM', 'RB', 'LB'], LB: ['LW', 'CB', 'LM'], RB: ['RW', 'CB', 'RM'], CDM: ['CM', 'CB'], CM: ['CDM', 'CAM'], CAM: ['CM', 'ST', 'LW', 'RW'],
  LM: ['LW', 'LB', 'CM'], RM: ['RW', 'RB', 'CM'], LW: ['LM', 'ST', 'CAM'], RW: ['RM', 'ST', 'CAM'], ST: ['LW', 'RW', 'CAM'],
};
/** How well a player's own position suits a formation role: 2 his own (a wing-back counts as a full-back), 1 a related
 *  one, 0 not at all. */
export function positionFits(role: string, position: string): 0 | 1 | 2 {
  const r = role === 'RWB' ? 'RB' : role === 'LWB' ? 'LB' : role;
  return r === position ? 2 : RELATED[r]?.includes(position) ? 1 : 0;
}
