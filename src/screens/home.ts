import type { Screen, ScreenName } from '../app/router';
import { app } from '../main';
import { el, button, walletBadge } from '../ui/components';
import { Match } from '../game/match';
import { PITCH_11 } from '../game/pitch';
import { MatchView } from '../render/matchView';
import { TEAMS, rosterOf, startingXI, type Team } from '@shared/teams';
import { crestSvg } from '../ui/crest';
import { pickKits } from './setup';
import { focus } from '../ui/focus';
import { randomSurface } from '../game/surface';
import { audio } from '../app/audio';

/** The modes, as tiles: sized by how often they're played (Kick Off the big one, top left; Settings the small square,
 *  bottom right). Each has a still and a short looped clip of the mode itself, which plays while the tile is the one
 *  under the cursor (mouse, pad or keys). */
const TILES: Array<{ id: string; go: ScreenName; title: string; tag: string; sub: string; ghost: string; c1: string; c2: string; clip?: string }> = [
  { id: 'ko', go: 'kickoff', title: 'Kick Off', tag: '11 v 11 · Classic match', sub: 'Pick two clubs and play it out', ghost: '11', c1: '#1557ff', c2: '#04124d', clip: 'ko' },
  { id: 'fut', go: 'fut', title: 'Ultimate Team', tag: 'Packs · Chemistry · Rivals', sub: 'Open packs, build your XI, beat a rival squad', ghost: 'UT', c1: '#ff2147', c2: '#4d0414', clip: 'fut' },
  { id: 'futsal', go: 'futsal', title: 'Futsal', tag: '5 v 5 · In the cage', sub: 'Fast five-a-side off the boards', ghost: '5', c1: '#12a6ff', c2: '#03244f', clip: 'futsal' },
  { id: 'fk', go: 'freekick', title: 'Free Kick', tag: 'Sudden-death duel', sub: 'Pick your taker, beat the wall', ghost: 'FK', c1: '#ff3d6e', c2: '#4a0522', clip: 'fk' },
  { id: 'set', go: 'settings', title: 'Settings', tag: '', sub: 'Controls · Camera · Fair play', ghost: '', c1: '#8fa3c8', c2: '#101a33' },
];
const GEAR = '<svg viewBox="0 0 100 100" aria-hidden="true"><path fill="currentColor" d="M43 4h14l3 13 8 3 11-7 10 10-7 11 3 8 13 3v14l-13 3-3 8 7 11-10 10-11-7-8 3-3 13H43l-3-13-8-3-11 7-10-10 7-11-3-8-13-3V43l13-3 3-8-7-11 10-10 11 7 8-3zm7 28a18 18 0 100 36 18 18 0 000-36z"/></svg>';

/** Main menu: the mode tiles over a league-highlights tape (an AI v AI match with broadcast cuts) under a colour wash. */
export class HomeScreen implements Screen {
  private match: Match | null = null;
  private view: MatchView | null = null;
  private live: HTMLElement | null = null;
  private timer = 0;

  mount(root: HTMLElement) {
    this.startTape();
    root.appendChild(el('div', 'tape', '<div class="tape-wash"></div><div class="tape-lines"></div><div class="tape-vignette"></div>'));
    const screen = el('div', 'screen home');
    const top = el('div', 'topbar');
    top.innerHTML = `<div class="logo"><i></i><span>The <b>Beautiful</b> Game</span></div><div class="spacer"></div>`;
    // the highlights of the day: the best three goals players have submitted from their replays
    const hl = button('<i>▶</i><span>Highlights</span>', 'small hl-open', () => app.router.go('highlights')); hl.title = 'Highlights of the day: the top 3 goals'; top.appendChild(hl);
    top.appendChild(walletBadge());
    screen.appendChild(top);
    const grid = el('div', 'tiles');
    const base = import.meta.env.BASE_URL;
    const tiles: HTMLElement[] = [];
    TILES.forEach((t, i) => {
      const b = el('button', `tile t-${t.id}`); b.setAttribute('data-focus', i === 0 ? 'default' : ''); b.setAttribute('style', `--c1:${t.c1};--c2:${t.c2};--i:${i}`);
      b.innerHTML = `<span class="tile-media">${t.clip ? `<img src="${base}menu/${t.clip}.jpg" alt="" draggable="false"/><video muted loop playsinline preload="none" src="${base}menu/${t.clip}.mp4"></video>` : `<span class="tile-icon">${GEAR}</span>`}</span>
        <span class="tile-wash"></span><span class="tile-ghost">${t.ghost}</span>
        <span class="tile-info">${t.tag ? `<span class="tile-tag">${t.tag}</span>` : ''}<span class="tile-title">${t.title}</span><span class="tile-sub">${t.sub}</span></span><span class="tile-go"></span>`;
      const img = b.querySelector('img'); img?.addEventListener('error', () => img.remove());
      b.addEventListener('click', () => app.router.go(t.go));
      // (the mouse moves the same cursor the pad and the keys do)
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') focus.set(b, false); });
      grid.appendChild(b); tiles.push(b);
    });
    screen.appendChild(grid);
    const foot = el('div', 'home-foot');
    foot.innerHTML = `<div class="live"><b>Live</b><span class="live-line"></span></div><div class="ticker"><span>${TEAMS.map((t) => `${t.name} <i>${t.league}</i>`).join('')}</span></div>`;
    this.live = foot.querySelector('.live-line'); screen.appendChild(foot);
    root.appendChild(screen);
    // the tile under the cursor comes forward and its clip plays; the rest step back
    let on: HTMLElement | null = null;
    const light = (t: HTMLElement | null) => {
      if (!t || !tiles.includes(t) || t === on) return;
      if (on) audio.ui();
      on = t; grid.classList.add('has-on');
      for (const x of tiles) {
        x.classList.toggle('on', x === t);
        const v = x.querySelector('video'); if (!v) continue;
        if (x === t) { v.play().then(() => v.classList.add('playing'), () => { /* (no clip: the still stays) */ }); } else { v.pause(); v.classList.remove('playing'); }
      }
    };
    focus.setRoot(screen); focus.onBack = null; focus.onChange = light; light(focus.element);
    this.timer = window.setInterval(() => this.updateScoreline(), 500);
    this.updateScoreline();
  }

  private startTape() {
    const pool = TEAMS.slice().sort(() => Math.random() - 0.5);
    const home: Team = pool[0], away: Team = pool[1];
    const kits = pickKits(home, away);
    const match = new Match({ pitch: PITCH_11, mode: 'kickoff', humanTeam: null, script: null, durationSec: 600, clockMinutes: 90, surface: randomSurface(),
      teams: [{ team: home, players: startingXI(rosterOf(home.id)), kit: kits[0], kitKey: `${home.id}:${kits[0] === home.home ? 'h' : 'a'}`, name: home.name, short: home.short },
        { team: away, players: startingXI(rosterOf(away.id)), kit: kits[1], kitKey: `${away.id}:${kits[1] === away.home ? 'h' : 'a'}`, name: away.name, short: away.short }] });
    // Highlights are more fun with goals: let both sides attack freely.
    match.mods.shotAppetite = [1.6, 1.6];
    const view = new MatchView(app.stage, match, Math.random() < 0.6);
    view.cinematic = true;
    this.match = match; this.view = view;
    app.stage.setScene(view.scene, (dt, time) => { match.update(dt); view.frame(dt, time); if (match.ended) { this.startTape(); } });
    app.stage.setFilter(true);
  }
  private shown = '';
  private updateScoreline() {
    if (!this.match || !this.live) return;
    const [h, a] = this.match.teams; const key = `${h.setup.short}${h.score}${a.score}${a.setup.short}`;
    if (key === this.shown) return; this.shown = key;
    this.live.innerHTML = `${crestSvg(h.setup.team, 20)}<span>${h.setup.short}</span><em>${h.score}–${a.score}</em><span>${a.setup.short}</span>${crestSvg(a.setup.team, 20)}`;
  }
  unmount() { clearInterval(this.timer); focus.onChange = null; app.stage.setFilter(false); app.stage.setScene(null, null); this.view?.dispose(); this.match = null; this.view = null; }
}
