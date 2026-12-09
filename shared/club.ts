import { Rng } from './rng';
import { allPlayers, rosterOf, startingXI, STARTING_XI_433 } from './teams';
import type { FutClub, PackType, PlayerCard } from './types';

/** Your Ultimate Team club: the cards you own, your XI, and the club coins that buy packs.
 *
 *  None of this touches the platform balance or any round's result. Club coins are a currency of the game's own
 *  (earned by playing matches, spent on packs), kept with the club on this device; cards change how your team looks
 *  and feels, never what a round pays. */

export const FUT_SLOTS = ['GK', 'RB', 'CB1', 'CB2', 'LB', 'CDM', 'CM1', 'CM2', 'RW', 'ST', 'LW'];
export const PACKS: Record<PackType, { price: number; label: string }> = {
  bronze: { price: 400, label: 'Bronze Pack' },
  silver: { price: 1200, label: 'Silver Pack' },
  gold: { price: 3500, label: 'Gold Pack' },
  elite: { price: 9000, label: 'Elite Pack' },
};
/** Coins a new club starts with, and what every finished match adds (whatever the result or the amount played). */
export const STARTING_COINS = 10000;
export const MATCH_COINS = 250;
/** How far a rival squad's rating may sit from yours, either way. */
export const RIVAL_SPREAD = 8;

export interface ClubRecord { club: FutClub; coins: number }
export interface ClubStore { load(): ClubRecord | null; save(r: ClubRecord): void }

export class Club {
  private rec: ClubRecord;
  constructor(private id: string, private store: ClubStore, private seed: () => string) {
    const saved = store.load();
    this.rec = saved && saved.club && Array.isArray(saved.club.cards) && saved.club.squad ? { club: saved.club, coins: Number.isFinite(saved.coins) ? Math.max(0, Math.floor(saved.coins)) : STARTING_COINS } : { club: starterClub(id), coins: STARTING_COINS };
    if (!saved) store.save(this.rec);
  }
  get club(): FutClub { return this.rec.club; }
  get coins(): number { return this.rec.coins; }

  saveSquad(squad: Record<string, string | null>, clubName?: string): FutClub {
    const owned = new Set(this.rec.club.cards);
    for (const [slot, id] of Object.entries(squad)) if (id !== null && !owned.has(id)) throw new Error(`card ${id} not owned (slot ${slot})`);
    const dup = new Set<string>();
    for (const id of Object.values(squad)) { if (id === null) continue; if (dup.has(id)) throw new Error('duplicate card in squad'); dup.add(id); }
    this.rec.club.squad = squad;
    if (clubName) this.rec.club.clubName = clubName.slice(0, 24);
    this.store.save(this.rec);
    return this.rec.club;
  }

  openPack(type: PackType): PlayerCard[] {
    const pack = PACKS[type];
    if (!pack) throw new Error('unknown pack');
    if (this.rec.coins < pack.price) throw new Error('Not enough club coins: play a match to earn more.');
    this.rec.coins -= pack.price;
    const pool = allPlayers();
    const rng = new Rng(this.seed());
    const draw = (min: number, max: number) => rng.pick(pool.filter((c) => c.rating >= min && c.rating <= max));
    const spec: Record<PackType, Array<[number, number]>> = {
      bronze: [[55, 68], [55, 70], [55, 72]],
      silver: [[64, 76], [66, 78], [66, 78], [70, 80]],
      gold: [[74, 84], [75, 84], [75, 85], [78, 86], [80, 92]],
      elite: [[80, 86], [82, 88], [82, 90], [84, 92], [86, 95]],
    };
    const cards = spec[type].map(([lo, hi]) => draw(lo, hi));
    for (const c of cards) if (!this.rec.club.cards.includes(c.id)) this.rec.club.cards.push(c.id);
    this.store.save(this.rec);
    return cards;
  }

  /** A finished match adds its coins. */
  matchPlayed(): number { this.rec.coins += MATCH_COINS; this.store.save(this.rec); return MATCH_COINS; }

  /** The cards in the XI (slots left empty are skipped). */
  squadCards(): PlayerCard[] { return Object.values(this.rec.club.squad).filter((x): x is string => !!x).map(cardById).filter((x): x is PlayerCard => !!x); }
  squadRating(): number { const own = this.squadCards(); return own.length ? own.reduce((s, c) => s + c.rating, 0) / own.length : 70; }

  /** A rival Ultimate Team: sometimes weaker than yours, sometimes stronger, sometimes a match for it (up to
   *  `RIVAL_SPREAD` rating points either way), so the price of a match moves with the draw. */
  opponentSquad(seed: string): PlayerCard[] {
    const rng = new Rng(`opp:${seed}`);
    const target = this.squadRating() + rng.range(-RIVAL_SPREAD, RIVAL_SPREAD);
    const pool = allPlayers();
    // players around that level, one picked at random for each position: the band widens until every position is covered
    const need = new Map<string, number>(); for (const pos of STARTING_XI_433) need.set(pos, (need.get(pos) ?? 0) + 1);
    let near: PlayerCard[] = [];
    for (let band = 2; band <= 45; band++) { near = pool.filter((c) => Math.abs(c.rating - target) <= band); if ([...need].every(([pos, n]) => near.filter((c) => c.position === pos).length >= n)) break; }
    const taken = new Set<string>();
    const xi = STARTING_XI_433.map((pos) => { const cands = near.filter((c) => c.position === pos && !taken.has(c.id)); if (!cands.length) return null; const pick = rng.pick(cands); taken.add(pick.id); return pick; });
    return xi.every((c): c is PlayerCard => !!c) ? xi : startingXI(pool);
  }
}

export function starterClub(playerId: string): FutClub {
  const pool = allPlayers().filter((c) => c.rating >= 56 && c.rating <= 70);
  const rng = new Rng(`starter:${playerId}`);
  const want = ['GK', 'RB', 'CB', 'CB', 'LB', 'CDM', 'CM', 'CAM', 'RW', 'ST', 'LW'];
  const squad: Record<string, string | null> = {}; const xi: PlayerCard[] = [];
  FUT_SLOTS.forEach((s, i) => { const cands = pool.filter((c) => c.position === want[i] && !xi.includes(c)); const pick = cands.length ? rng.pick(cands) : rng.pick(pool.filter((c) => !xi.includes(c))); xi.push(pick); squad[s] = pick.id; });
  return { playerId, cards: xi.map((c) => c.id), squad, formation: '4-3-3', clubName: 'My Club' };
}

export function cardById(id: string): PlayerCard | undefined { const teamId = id.split(':')[0]; return rosterOf(teamId)?.find((c) => c.id === id); }
export const squadAverage = (cards: PlayerCard[]): number => (cards.length ? cards.reduce((s, c) => s + c.rating, 0) / cards.length : 70);
