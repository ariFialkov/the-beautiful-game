import type { PlayerCard, Position } from '@shared/types';
import { TEAM_BY_ID } from '@shared/teams';

export interface Slot { id: string; pos: Position; x: number; y: number; links: string[]; }
/** 4-3-3 slots on a portrait pitch (x,y in %), with chemistry links between neighbours. */
export const SLOTS_433: Slot[] = [
  { id: 'GK', pos: 'GK', x: 50, y: 90, links: ['CB1', 'CB2'] },
  { id: 'RB', pos: 'RB', x: 85, y: 72, links: ['CB1', 'RW', 'CM1'] },
  { id: 'CB1', pos: 'CB', x: 63, y: 76, links: ['GK', 'RB', 'CB2', 'CDM'] },
  { id: 'CB2', pos: 'CB', x: 37, y: 76, links: ['GK', 'LB', 'CB1', 'CDM'] },
  { id: 'LB', pos: 'LB', x: 15, y: 72, links: ['CB2', 'LW', 'CM2'] },
  { id: 'CDM', pos: 'CDM', x: 50, y: 56, links: ['CB1', 'CB2', 'CM1', 'CM2'] },
  { id: 'CM1', pos: 'CM', x: 72, y: 46, links: ['CDM', 'RB', 'RW', 'ST'] },
  { id: 'CM2', pos: 'CAM', x: 28, y: 46, links: ['CDM', 'LB', 'LW', 'ST'] },
  { id: 'RW', pos: 'RW', x: 80, y: 22, links: ['CM1', 'ST', 'RB'] },
  { id: 'ST', pos: 'ST', x: 50, y: 14, links: ['RW', 'LW', 'CM1', 'CM2'] },
  { id: 'LW', pos: 'LW', x: 20, y: 22, links: ['CM2', 'ST', 'LB'] },
];
const RELATED: Record<Position, Position[]> = {
  GK: [], CB: ['CDM', 'RB', 'LB'], LB: ['LW', 'CB', 'LM'], RB: ['RW', 'CB', 'RM'], CDM: ['CM', 'CB'], CM: ['CDM', 'CAM'], CAM: ['CM', 'ST', 'LW', 'RW'],
  LM: ['LW', 'LB', 'CM'], RM: ['RW', 'RB', 'CM'], LW: ['LM', 'ST', 'CAM'], RW: ['RM', 'ST', 'CAM'], ST: ['LW', 'RW', 'CAM'],
};

export function positionFit(slot: Position, card: Position): number { return slot === card ? 1.5 : RELATED[slot].includes(card) ? 0.75 : 0; }

/** Per-slot chemistry (0..3) and team chemistry (0..100) plus average rating. */
export function chemistry(squad: Record<string, string | null>, cards: Map<string, PlayerCard>): { slots: Record<string, number>; team: number; rating: number } {
  const slots: Record<string, number> = {}; let total = 0; let ratingSum = 0; let n = 0;
  for (const s of SLOTS_433) {
    const id = squad[s.id]; const c = id ? cards.get(id) : undefined;
    if (!c) { slots[s.id] = 0; continue; }
    let v = positionFit(s.pos, c.position);
    for (const l of s.links) {
      const o = squad[l] ? cards.get(squad[l]!) : undefined; if (!o) continue;
      if (o.teamId === c.teamId) v += 0.6; else if (TEAM_BY_ID[o.teamId]?.league === TEAM_BY_ID[c.teamId]?.league) v += 0.3;
      if (o.nationality === c.nationality) v += 0.45;
    }
    v = Math.min(3, v); slots[s.id] = v; total += v; ratingSum += c.rating; n++;
  }
  return { slots, team: Math.round((total / 33) * 100), rating: n ? Math.round(ratingSum / n) : 0 };
}

/** How strongly two team-mates are linked: 2 the same club, 1 the same league or the same nation, 0 nothing shared. */
export function linkStrength(a: PlayerCard, b: PlayerCard): 0 | 1 | 2 {
  if (a.teamId === b.teamId) return 2;
  return TEAM_BY_ID[a.teamId]?.league === TEAM_BY_ID[b.teamId]?.league || a.nationality === b.nationality ? 1 : 0;
}
/** The pairs of slots joined by a chemistry line (each once). */
export const LINKS: Array<[string, string]> = (() => { const seen = new Set<string>(); const out: Array<[string, string]> = []; for (const s of SLOTS_433) for (const l of s.links) { const k = [s.id, l].sort().join('|'); if (!seen.has(k)) { seen.add(k); out.push([s.id, l]); } } return out; })();

/** What a player is worth in a slot: his rating, less for playing out of position (a little in a related position,
 *  a lot in an unrelated one, and an outfield player in goal or a keeper out of it hardly at all). */
export function slotValue(slot: Slot, c: PlayerCard): number {
  if ((slot.pos === 'GK') !== (c.position === 'GK')) return c.rating - 40;
  const fit = positionFit(slot.pos, c.position);
  return c.rating - (fit >= 1.5 ? 0 : fit > 0 ? 3 : 9);
}
/** Where a new card belongs. His own position first: the slot for it where he improves on whoever is there (or it's
 *  empty). Failing that a related position he'd improve, then any empty slot. Null if there's nowhere he makes the XI
 *  better (he's a sub). */
export function bestSpot(squad: Record<string, string | null>, cards: Map<string, PlayerCard>, c: PlayerCard): string | null {
  if (Object.values(squad).includes(c.id)) return null; // (already in the XI)
  const gainAt = (s: Slot) => { const id = squad[s.id]; const cur = id ? cards.get(id) : undefined; return slotValue(s, c) - (cur ? slotValue(s, cur) : -100); };
  const pick = (ok: (s: Slot) => boolean) => { let best: string | null = null; let gain = 1e-9; for (const s of SLOTS_433) { if (!ok(s)) continue; const g = gainAt(s); if (g > gain) { gain = g; best = s.id; } } return best; };
  const keeper = (s: Slot) => (s.pos === 'GK') === (c.position === 'GK');
  return pick((s) => positionFit(s.pos, c.position) >= 1.5) ?? pick((s) => keeper(s) && positionFit(s.pos, c.position) > 0) ?? pick((s) => keeper(s) && !squad[s.id]);
}
/** Put a new card where he belongs. Whoever he replaces is tried elsewhere in turn (a striker pushed out by a better
 *  one may still be the best winger), and whoever ends up without a slot is a sub. Returns the moves made, in order. */
export function autoPlace(squad: Record<string, string | null>, cards: Map<string, PlayerCard>, c: PlayerCard): Array<{ card: string; to: string | null }> {
  const moves: Array<{ card: string; to: string | null }> = []; let cur: PlayerCard | undefined = c;
  for (let i = 0; i < 6 && cur; i++) {
    const slot = bestSpot(squad, cards, cur);
    moves.push({ card: cur.id, to: slot });
    if (!slot) break;
    const out: string | null = squad[slot]; squad[slot] = cur.id;
    cur = out ? cards.get(out) : undefined;
  }
  return moves;
}
