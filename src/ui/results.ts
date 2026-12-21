import type { GameMode } from '@shared/types';
import { el, button, oddsText } from './components';
import { focus } from './focus';
import { app } from '../main';
import { rounds, money, club, remember } from '../app/platform';
import { RoundError, type OpenRound } from '../app/rounds';
import { PACKS } from '@shared/club';

/** The end of a round: what the match showed, then the collect that pays it.
 *
 *  `won` and `score` are the game's own (who won the match on the pitch), and the win shown is worked out from them.
 *  That is what is reported as played out; collect then pays the round. If the collect doesn't get through, the round
 *  stays on screen with a way to try again (a repeated collect is safe), and nothing else can be started until it has. */
export function showResults(root: HTMLElement, o: { title: string; detail: string; round: OpenRound; won: boolean; score: number; note?: string; again: () => void }) {
  const { round } = o;
  const shown = o.won ? round.toWin : 0;
  const modal = el('div', 'modal'); const card = el('div', 'panel card col result-card');
  const hero = el('div', 'result-hero');
  const sub = `${oddsText(round.price.odds)} on a ${money(round.stake)} stake${o.note ? ` · ${o.note}` : ''}`;
  const paint = (amount: number, status: string, error = '') => {
    hero.className = `result-hero ${o.won ? 'won' : 'lost'}`; hero.innerHTML = `<h2>${o.title}</h2><div class="score">${o.detail}</div><div class="big ${amount > 0 ? '' : 'lose'}">${amount > 0 ? `+${money(amount)}` : 'No return'}</div><div class="muted small">${sub}</div><div class="muted small settle-status">${status}</div>${error ? `<div class="error">${error}</div>` : ''}`;
  };
  const row = el('div', 'row');
  const ref = el('div', 'muted small round-ref', `Round ${round.roundId}`);
  card.append(hero, row, ref); modal.appendChild(card); root.appendChild(modal);
  const home = () => app.router.go('home', undefined, true);
  const buttons = (...bs: HTMLButtonElement[]) => { row.innerHTML = ''; row.append(...bs); bs[0]?.setAttribute('data-focus', 'default'); focus.setRoot(card); };

  const settle = async () => {
    paint(shown, shown > 0 ? 'Paying out…' : 'Settling…'); buttons(); focus.onBack = null;
    try {
      const s = await rounds.settle(round.roundId, o.won, o.score);
      remember({ roundId: s.roundId, mode: s.mode as GameMode, stake: s.stake, paid: s.paid, odds: s.odds, at: Date.now() });
      let club$ = ''; try { const got = club().matchPlayed(); club$ = ` · Ultimate Team: +${got.coins} club coins${got.pack ? ` and a ${PACKS[got.pack].label.toLowerCase()} to open` : ''}`; } catch { /* (storage blocked) */ }
      paint(s.paid, `Balance ${money(s.balance)}${club$}`);
      buttons(button('Play again', 'primary', o.again), button('Home', '', home));
      focus.onBack = home;
    } catch (e) {
      const err = e instanceof RoundError ? e : new RoundError('invalid', (e as Error)?.message ?? 'Could not settle the round.');
      if (err.trouble === 'ended' || err.trouble === 'blocked') { paint(shown, '', `${err.message} This round is settled by the platform at its result.`); buttons(); return; } // (the session-ended notice takes over)
      if (err.trouble === 'reload' || err.trouble === 'elsewhere') { paint(shown, '', err.message); buttons(button('Reload', 'primary', () => location.reload())); return; }
      paint(shown, '', `The round has not been paid out yet. ${err.message}`);
      buttons(button('Try again', 'primary', () => { void settle(); }));
    }
  };
  void settle();
}
