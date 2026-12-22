import { createDevPanel } from '@rollerz/framework';
import { Rounds } from './rounds';
import { Club, STARTING_COINS, type ClubRecord } from '@shared/club';
import { state } from './state';
import { audio } from './audio';
import type { GameMode } from '@shared/types';
import type { Standing } from '@shared/pickone';

/** The page's connection to the Rollerz platform, and the few things the game keeps on the device itself. */

/** `?debug` in the address: SDK and Ragency console logging, the test-outcome panel (where the server offers test
 *  outcomes at all, which production never does) and the handles the automated browser checks use. */
export const debug = new URLSearchParams(location.search).has('debug');

/** Every round and the balance go through here. The SDK and Ragency are the globals the script tags in index.html
 *  define; if they didn't load there is no game to play (and no fallback that would invent one). */
export const rounds = new Rounds(window.RollerzSDK ?? null, window.ragency ?? null, {
  debug,
  onChange: () => state.emit(),
  onMute: (muted) => { audio.setMuted(muted); state.emit(); }, // (the radio hides while muted)
});
export const money = (amount: number) => rounds.money(amount);

/* ------------------------------ test outcomes (development) ------------------------------ */
let devPanel: { getCheat(choice: string): string | undefined } | null = null;
/** The platform's own panel for choosing the next round's result while testing. Only in a debug run, and only where
 *  the server answered with test outcomes (it never does in production, and never on a real launch). */
export function openDevPanel() {
  if (!debug || !rounds.cheats || devPanel) return;
  const cheats = Object.fromEntries(Object.entries(rounds.cheats).filter(([choice]) => rounds.options.some((_, i) => choice === `option${i + 1}`)));
  try { devPanel = createDevPanel({ cheats, position: 'bottom-left' }); } catch (e) { console.warn('[tbg] dev panel', e); }
}
/** The test outcome picked for the next round at this price, if any. Always undefined outside a debug run. */
export function testOutcome(standing: Standing): string | undefined {
  if (!debug || !rounds.cheats) return undefined;
  const forced = (window as any).__tbgCheat; // (set by the automated browser checks)
  if (typeof forced === 'string' && forced) return forced;
  const choice = rounds.price(standing)?.choice;
  return choice ? devPanel?.getCheat(choice) : undefined;
}

/* ------------------------------ kept on this device ------------------------------ */
// (In the platform's frame the browser may refuse storage altogether: everything here works without it.)
const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* (storage blocked) */ } };

function deviceId(): string {
  let id = read('tbg.playerId');
  if (!id) { id = 'p' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join(''); write('tbg.playerId', id); }
  return id;
}

let theClub: Club | null = null;
/** Your Ultimate Team club (cards, XI and club coins): the game's own, nothing to do with the platform balance. */
export function club(): Club {
  if (theClub) return theClub;
  const id = deviceId();
  theClub = new Club(id, {
    load: () => {
      try {
        const s = read('tbg.club'); if (s) return JSON.parse(s) as ClubRecord;
        // a club built before the game moved onto the platform: its cards and XI carry over
        const old = read('tbg.localStore'); const c = old ? JSON.parse(old)?.players?.[id]?.club : null;
        return c ? { club: c, coins: STARTING_COINS } : null;
      } catch { return null; }
    },
    save: (r) => write('tbg.club', JSON.stringify(r)),
  }, () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join(''));
  return theClub;
}

/** The rounds played on this device, newest first: for the list in Settings. A convenience, not a record of account:
 *  the platform's own history is the one that counts. */
export interface PlayedRound { roundId: string; mode: GameMode; stake: number; paid: number; odds: number; at: number }
export function history(): PlayedRound[] { try { const s = read('tbg.rounds'); const a = s ? JSON.parse(s) : []; return Array.isArray(a) ? a : []; } catch { return []; } }
export function remember(r: PlayedRound) { write('tbg.rounds', JSON.stringify([r, ...history()].slice(0, 20))); }
