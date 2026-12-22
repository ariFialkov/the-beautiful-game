import './styles/fonts.css';
import './styles/base.css';
import './styles/menu.css';
import './styles/fut.css';
import './styles/hud.css';
import './styles/highlights.css';
import { Router } from './app/router';
import { Stage } from './render/scene';
import { loadPlayerModels } from './render/models';
import { initPortraits } from './render/portraits';
import { state } from './app/state';
import { rounds, money, debug, openDevPanel } from './app/platform';
import type { RoundError } from './app/rounds';
import { audio, type UiSound } from './app/audio';
import { Sfx } from './app/sfx';
import { music } from './app/music';
import { mountRadio } from './ui/radio';
import { HighlightsScreen } from './screens/highlights';
import { input } from './input/input';
import { focus } from './ui/focus';
import { el, button } from './ui/components';
import { HomeScreen } from './screens/home';
import { SetupScreen } from './screens/setup';
import { MatchScreen } from './screens/match';
import { FutScreen } from './screens/fut';
import { FreeKickScreen } from './screens/freekick';
import { SettingsScreen } from './screens/settings';

class App {
  stage!: Stage;
  router!: Router;
  ui!: HTMLElement;
}
export const app = new App();

async function boot() {
  const rootEl = document.getElementById('app')!;
  const loading = el('div', 'loading', `<div><div>The <b>Beautiful</b><br/>Game</div><div class="bar"><i></i></div></div>`);
  rootEl.appendChild(loading);
  // the player models, before anything with a player in it is built (without them, players keep the procedural look)
  const bar = loading.querySelector<HTMLElement>('.bar i');
  await loadPlayerModels('models/', (f) => { if (bar) { bar.style.animation = 'none'; bar.style.width = `${Math.round(f * 100)}%`; } });
  app.stage = new Stage(rootEl);
  initPortraits(app.stage);
  app.ui = el('div'); app.ui.id = 'ui'; rootEl.appendChild(app.ui);
  app.router = new Router(app.ui);
  // the menu music's now-playing pill (over every screen; it shows itself only while the music plays)
  const radio = mountRadio(rootEl);
  state.subscribe(() => { music.setEnabled(state.settings.music); radio(); });
  app.router.register('home', () => new HomeScreen());
  app.router.register('kickoff', () => new SetupScreen('kickoff'));
  app.router.register('futsal', () => new SetupScreen('futsal'));
  app.router.register('match', () => new MatchScreen());
  app.router.register('fut', () => new FutScreen());
  app.router.register('freekick', () => new FreeKickScreen());
  app.router.register('settings', () => new SettingsScreen());
  app.router.register('highlights', () => new HighlightsScreen());

  // Input: poll once per frame; menus navigate with the pad/keyboard.
  app.stage.preFrame = () => input.update();
  input.onNav((e) => {
    if (!input.menuMode) return;
    if (e === 'accept') focus.activate(); // (the click it makes has its sound, below)
    else if (e === 'back') { if (focus.back()) audio.ui('back'); }
    else if (e === 'pause') { /* handled by screens */ }
    else focus.move(e);
  });
  // Every press of something pressable makes a sound - a select, or a switch's toggle - unless its own handler has
  // made a more particular one (a card turned, a refusal); and the mouse moving onto anything the pad's cursor can
  // land on ticks, as the cursor does. (Elements can name their sound, or none, with data-sfx.)
  document.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('button, a, [data-focus], [role=button]'); if (!t || t.hasAttribute('disabled')) return;
    const kind = t.dataset.sfx ?? (t.classList.contains('toggle') ? 'toggle' : 'select'); if (kind === 'none') return;
    const before = audio.uiCount; setTimeout(() => { if (audio.uiCount === before) audio.ui(kind as UiSound); }, 0);
  }, true);
  let hovered: Element | null = null;
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const t = (e.target as HTMLElement | null)?.closest('[data-focus]') ?? null; if (t === hovered) return;
    hovered = t; if (t && !t.hasAttribute('disabled')) audio.ui('move');
  });
  // Unlock audio + keep settings applied on first interaction.
  const unlock = () => { audio.unlock(); audio.setEnabled(state.settings.sound); void Sfx.load(); music.setEnabled(state.settings.music); music.setActive(app.router.name !== 'match'); music.start(); };
  window.addEventListener('pointerdown', unlock, { once: true }); window.addEventListener('keydown', unlock, { once: true });
  audio.setEnabled(state.settings.sound);

  // The platform session: the balance, the prices and every round come from it. The menus open straight away;
  // nothing can be played until it is connected (and if it can't be, the gate below says why).
  gate(rootEl);
  rounds.connect().then(() => { void openDevPanel(); }, () => { /* (shown by the gate) */ });

  // PWA service worker
  // (only for the game opened on its own: inside the platform's frame there's nothing to install, and a sandboxed frame
  // can refuse service workers outright)
  let framed = true; try { framed = window.top !== window.self; } catch { /* (a cross-origin parent: framed) */ }
  if (!framed && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    const reg = () => { try { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((e) => console.warn('sw', e)); } catch (e) { console.warn('sw', e); } };
    if (document.readyState === 'complete') reg(); else window.addEventListener('load', reg);
  }
  loading.remove();
  // Opt-in debug handle for automated browser checks: open the game with ?debug in the URL.
  if (debug) { (window as any).__tbg = app; (window as any).__tbgInput = input; (window as any).__tbgRounds = rounds; (window as any).__tbgAudio = audio; (window as any).__tbgSfx = Sfx; (window as any).__tbgMusic = music; }
  app.router.go('home');
  // Keep the balance fresh when returning to the game.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void rounds.refresh(); });
}

/** What the player sees when the platform can't be reached or the session is over: one overlay above everything,
 *  with the one thing that can be done about it. A round found unfinished on open gets a one-time notice. */
function gate(rootEl: HTMLElement) {
  const box = el('div', 'platform-gate hidden'); rootEl.appendChild(box);
  let shown: RoundError | null = null, noted = false;
  const leave = (err: RoundError) => { if (err.lobbyUrl) window.open(err.lobbyUrl, err.exitTarget === 'parent' ? '_parent' : '_self'); };
  const paint = () => {
    const err = rounds.ended ?? (rounds.status === 'failed' ? rounds.failure : null);
    if (err !== shown) {
      shown = err; box.innerHTML = ''; box.classList.toggle('hidden', !err);
      if (err) {
        const panel = el('div', 'panel col');
        panel.appendChild(el('div', 'label', rounds.ended ? 'Session ended' : 'Not connected'));
        panel.appendChild(el('p', '', err.message));
        const row = el('div', 'row');
        if (!rounds.ended && err.trouble !== 'elsewhere' && err.trouble !== 'reload' && err.trouble !== 'unavailable') row.appendChild(button('Try again', 'primary', () => { rounds.connect().then(() => { void openDevPanel(); }, () => {}); }));
        if (err.trouble === 'reload' || err.trouble === 'elsewhere' || (err.trouble === 'unavailable' && !rounds.ended)) row.appendChild(button('Reload', 'primary', () => location.reload()));
        if (err.lobbyUrl) row.appendChild(button('Back to lobby', '', () => leave(err)));
        if (row.childElementCount) panel.appendChild(row);
        box.appendChild(panel);
      }
    }
    if (rounds.recovered && !noted) {
      noted = true; const r = rounds.recovered;
      const note = el('div', 'platform-note', r.paid === null ? 'Your last round was finished for you.' : r.paid > 0 ? `Your last round was finished for you: it paid ${money(r.paid)}.` : 'Your last round was finished for you: it did not win.');
      rootEl.appendChild(note); window.setTimeout(() => note.remove(), 8000);
    }
  };
  state.subscribe(paint); paint();
}

boot();
