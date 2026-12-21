import type { Screen } from '../app/router';
import type { FreeKickScript, PlayerCard } from '@shared/types';
import { scriptFor, standingFor, type Standing } from '@shared/pickone';
import { app } from '../main';
import { state, isTouchDevice } from '../app/state';
import { rounds, money, testOutcome } from '../app/platform';
import type { OpenRound } from '../app/rounds';
import { audio } from '../app/audio';
import { el, button, topbar, betPanel, futCard, teamVars, teamBlock } from '../ui/components';
import { Showcase } from '../render/showcase';
import { FreeKickGame, type FKSide } from '../freekick/freekick';
import { TEAM_BY_ID, rosterOf, startingXI, TEAMS, ALL_TEAMS, allPlayers, playerById } from '@shared/teams';
import { pickKits, resolveSurface, accentOf } from './setup';
import { input } from '../input/input';
import { focus } from '../ui/focus';
import { showResults } from '../ui/results';
import { crestSvg } from '../ui/crest';

/** How well he strikes a dead ball, for the list: mostly his shooting, some of his passing. */
export const fkSkill = (c: PlayerCard) => Math.round(c.attrs.shooting * 0.65 + c.attrs.passing * 0.35);
/** Everyone who could take one (no keepers), best first. */
const TAKERS: PlayerCard[] = allPlayers().filter((c) => c.position !== 'GK').sort((a, b) => fkSkill(b) - fkSkill(a) || b.rating - a.rating);

function side(teamId: string, kit: any, kitKey: string, taker?: PlayerCard): FKSide {
  const team = TEAM_BY_ID[teamId]; const xi = startingXI(rosterOf(teamId));
  const out = xi.slice(1);
  const kicker = taker && taker.teamId === teamId ? taker : out.slice().sort((a, b) => b.attrs.shooting - a.attrs.shooting)[0];
  return { team, kit, kitKey, kicker, keeper: xi[0], wall: out.filter((p) => p.id !== kicker.id).sort((a, b) => b.attrs.physical - a.attrs.physical) };
}

/** Free Kick duel: pick your taker, stake → set-piece showdown → settlement. */
export class FreeKickScreen implements Screen {
  private root!: HTMLElement;
  private game: FreeKickGame | null = null;
  private showcase: Showcase | null = null;
  private hud: HTMLElement | null = null;
  private round: OpenRound | null = null; private script: FreeKickScript | null = null;
  private off: (() => void) | null = null;
  private ended = false;
  private refreshBet: () => void = () => {};

  /** Your taker: the one chosen, or (nobody chosen yet) the best striker of the ball at the club you last played as. */
  private taker(): PlayerCard {
    const c = state.fkPlayerId ? playerById(state.fkPlayerId) : undefined;
    return c && c.position !== 'GK' ? c : rosterOf(state.homeTeamId).filter((x) => x.position !== 'GK').sort((a, b) => fkSkill(b) - fkSkill(a))[0];
  }
  private rival(): string { const mine = this.taker().teamId; return state.awayTeamId !== mine ? state.awayTeamId : TEAMS.find((t) => t.id !== mine)!.id; }

  mount(root: HTMLElement) {
    this.root = root;
    const sc = new Showcase(app.stage, '#ff2147'); this.showcase = sc; sc.radius = 5.2; sc.lookY = 0.42;
    app.stage.setScene(sc.scene, (dt, t) => sc.frame(dt, t, -0.45, window.innerWidth > window.innerHeight ? -1.15 : 0));
    const screen = el('div', 'screen screen-dim fksel');
    const back = () => app.router.go('home');
    screen.appendChild(topbar('Free Kick', back, 'Choose your taker'));
    const layout = el('div', 'fk-layout');
    const list = el('div', 'fk-list col'); const filters = el('div', 'league-tabs fk-filters'); const grid = el('div', 'fk-cards');
    const hero = el('div', 'fk-hero');
    let filter = 'top'; // 'top', or a team id
    const choose = (c: PlayerCard) => { state.fkPlayerId = c.id; state.saveTeams(); audio.ui(); renderGrid(); renderHero(); this.refreshBet(); this.updateShowcase(); };
    const renderFilters = () => {
      filters.innerHTML = '';
      const chip = (id: string, html: string, title = '') => { const b = el('button', `chip${filter === id ? ' active' : ''}${id === 'top' ? '' : ' crest-chip'}`, html); b.setAttribute('data-focus', ''); if (title) b.title = title; b.addEventListener('click', () => { filter = id; renderFilters(); renderGrid(); }); filters.appendChild(b); };
      chip('top', 'Best takers');
      for (const t of TEAMS) chip(t.id, `${crestSvg(t, 22)}<span>${t.short}</span>`, t.name);
    };
    const renderGrid = () => {
      grid.innerHTML = ''; const cur = this.taker().id;
      const cards = filter === 'top' ? TAKERS.slice(0, 24) : TAKERS.filter((c) => c.teamId === filter);
      for (const c of cards) {
        const cm = futCard(c, { size: 'md', onClick: () => choose(c) });
        if (c.id === cur) { cm.classList.add('picked'); cm.setAttribute('data-focus', 'default'); }
        cm.appendChild(el('div', 'fk-badge', `<b>${fkSkill(c)}</b>FK`));
        grid.appendChild(cm);
      }
      focus.ensure();
    };
    const renderHero = () => {
      const c = this.taker(); const t = TEAM_BY_ID[c.teamId]; const r = TEAM_BY_ID[this.rival()];
      hero.setAttribute('style', teamVars(t));
      const bar = (k: string, v: number) => `<div class="line"><span>${k}</span><i><em style="width:${Math.max(6, Math.min(100, (v - 40) * 1.75))}%"></em></i><b>${Math.round(v)}</b></div>`;
      hero.innerHTML = `<div class="fk-who"><div class="fk-num">${c.number}</div><div><div class="fk-name">${c.name}</div><div class="fk-club">${crestSvg(t, 26)}<span>${t.name} · ${c.position} · ${c.nationality}</span></div></div></div>
        <div class="fk-bars">${bar('Free kicks', fkSkill(c))}${bar('Shooting', c.attrs.shooting)}${bar('Passing', c.attrs.passing)}</div>
        <div class="fk-rival"><span class="label">Rival</span></div>
        <p class="small fk-how">You shoot first, their taker answers. Score when they miss and the duel is yours; both score or both miss and it goes again.</p>`;
      const rv = hero.querySelector('.fk-rival')!;
      const step = (d: number) => { const ids = ALL_TEAMS.map((x) => x.id).filter((id) => id !== c.teamId); const i = ids.indexOf(this.rival()); state.awayTeamId = ids[(i + d + ids.length) % ids.length]; state.saveTeams(); audio.ui(); renderHero(); this.refreshBet(); };
      const prev = el('button', 'arrow prev'); prev.setAttribute('data-focus', ''); prev.addEventListener('click', () => step(-1));
      const next = el('button', 'arrow next'); next.setAttribute('data-focus', ''); next.addEventListener('click', () => step(1));
      const tag = el('div', 'fk-rival-team', `${crestSvg(r, 30)}<span>${r.name}</span><b>${r.rating}</b>`); tag.setAttribute('style', teamVars(r));
      rv.append(prev, tag, next);
    };
    filters.addEventListener('wheel', (e) => { filters.scrollLeft += e.deltaY || e.deltaX; }, { passive: true });
    list.append(filters, grid); layout.append(list, hero);
    // (the price follows the two sides, as in a match: a stronger rival is a longer price)
    const standing = (): Standing => standingFor(TEAM_BY_ID[this.taker().teamId].rating, TEAM_BY_ID[this.rival()].rating);
    const bet = betPanel({
      standing, startLabel: 'Take the kick',
      onStart: async (stake, st) => {
        bet.setError(''); bet.setBusy(true);
        try {
          const mine = this.taker(); const opp = this.rival();
          const round = await rounds.play('freekick', stake, st, testOutcome(st));
          this.round = round; this.script = scriptFor('freekick', { roundId: round.roundId, hit: round.hit, odds: round.price.odds }) as FreeKickScript;
          this.startDuel(this.script, mine.teamId, opp, mine);
        } catch (e: any) { bet.setError(e.message ?? 'Could not start'); bet.setBusy(false); }
      },
    });
    this.refreshBet = bet.refresh;
    let was = rounds.status; this.off = state.subscribe(() => { if (rounds.status !== was) { was = rounds.status; bet.refresh(); } });
    screen.append(layout, bet.el); root.appendChild(screen);
    renderFilters(); renderGrid(); renderHero();
    focus.setRoot(screen); focus.onBack = back;
    this.updateShowcase();
  }
  private updateShowcase() {
    if (!this.showcase) return; const c = this.taker(); const t = TEAM_BY_ID[c.teamId];
    this.showcase.setAccent(accentOf(t)); this.showcase.setPlayers([{ card: c, kit: t.home, kitKey: `${t.id}:h` }]);
  }

  private startDuel(script: FreeKickScript, homeId: string, awayId: string, taker?: PlayerCard) {
    this.root.innerHTML = ''; this.showcase = null;
    const home = TEAM_BY_ID[homeId], away = TEAM_BY_ID[awayId];
    const [hk, ak] = pickKits(home, away);
    const game = new FreeKickGame(app.stage, script, side(homeId, hk, `${homeId}:${hk === home.home ? 'h' : 'a'}`, taker), side(awayId, ak, `${awayId}:${ak === away.home ? 'h' : 'a'}`), Math.random() < 0.7, resolveSurface(false));
    this.game = game;
    input.menuMode = false; audio.unlock(); audio.startCrowd(); audio.crowdLevel(0.12);
    const hud = el('div', 'hud fk-hud'); this.hud = hud;
    hud.innerHTML = `<div class="stake-tag"><span>Stake<b>${money(this.round!.stake)}</b></span><span>Win pays<b>${money(this.round!.toWin)}</b></span></div>
      <div class="scoreboard">${teamBlock(home, hk, home.short, 'home')}<div class="sb-score"><span class="pips you"></span><i></i><span class="pips them"></span></div>${teamBlock(away, ak, away.short, 'away')}</div>
      <div class="reticle"></div><div class="banner"></div><div class="toast"></div><div class="power"><i></i></div><div class="controls-hint"></div>
      <div class="pen-panel fk-meters"><div class="fk-curl"><i></i></div><div class="fk-curl-label">Curl</div><div class="pen-timing"><span class="green"></span><i></i></div></div>
      <div class="aimpad"></div>
      <div class="curl"><button class="tbtn" data-c="-1">Curl ◀</button><button class="tbtn" data-c="1">Curl ▶</button></div>
      <button class="tbtn shootbtn">Shoot</button>
      <div class="pausebtn"></div>`;
    hud.querySelector('.pausebtn')!.appendChild(button('✕', 'small', () => this.finish(true)));
    this.root.appendChild(hud);
    const touch = isTouchDevice();
    // (dragging on the pad is a stick: the further from where the finger went down, the further out the aim - and it
    // springs back to the middle when the finger lifts)
    const aimpad = hud.querySelector<HTMLElement>('.aimpad')!; let drag: { id: number; x: number; y: number } | null = null;
    aimpad.addEventListener('pointerdown', (e) => { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; aimpad.setPointerCapture(e.pointerId); });
    aimpad.addEventListener('pointermove', (e) => { if (!drag || e.pointerId !== drag.id) return; const c = (v: number) => Math.max(-1, Math.min(1, v / 90)); game.touchStick = { x: c(e.clientX - drag.x), y: c(drag.y - e.clientY) }; });
    const endDrag = (e: PointerEvent) => { if (drag && e.pointerId === drag.id) { drag = null; game.touchStick = { x: 0, y: 0 }; } };
    aimpad.addEventListener('pointerup', endDrag); aimpad.addEventListener('pointercancel', endDrag);
    const shoot = hud.querySelector<HTMLElement>('.shootbtn')!;
    shoot.addEventListener('pointerdown', (e) => { e.preventDefault(); shoot.classList.add('pressed'); input.setTouchButton('shoot', true); });
    const up = () => { shoot.classList.remove('pressed'); input.setTouchButton('shoot', false); };
    shoot.addEventListener('pointerup', up); shoot.addEventListener('pointercancel', up); shoot.addEventListener('pointerleave', up);
    for (const b of Array.from(hud.querySelectorAll<HTMLElement>('.curl .tbtn'))) {
      const v = Number(b.dataset.c); b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.classList.add('pressed'); input.touchCurl = v; });
      const rel = () => { b.classList.remove('pressed'); input.touchCurl = 0; }; b.addEventListener('pointerup', rel); b.addEventListener('pointercancel', rel); b.addEventListener('pointerleave', rel);
    }
    if (!touch) { (hud.querySelector('.curl') as HTMLElement).style.display = 'none'; shoot.style.display = 'none'; }
    const banner = hud.querySelector<HTMLElement>('.banner')!; const toast = hud.querySelector<HTMLElement>('.toast')!; const power = hud.querySelector<HTMLElement>('.power')!; const reticle = hud.querySelector<HTMLElement>('.reticle')!;
    let bannerT = 0, toastT = 0; let shownLead: number | null = null;
    const showBanner = (h: string, s: number) => { banner.innerHTML = h; banner.classList.add('show'); bannerT = s; };
    const showToast = (t: string) => { toast.textContent = t; toast.classList.add('show'); toastT = 2; };
    const pips = () => {
      const you = hud.querySelector('.pips.you')!, them = hud.querySelector('.pips.them')!;
      you.innerHTML = game.results.map((r) => `<span class="pip ${r.player ? 'goal' : 'miss'}"></span>`).join('') + '<span class="pip"></span>';
      them.innerHTML = game.results.map((r, i) => `<span class="pip ${i < game.results.length - 1 || game.phase === 'botResult' || game.phase === 'end' ? (r.bot ? 'goal' : 'miss') : ''}"></span>`).join('') + '<span class="pip"></span>';
    };
    game.on((e) => {
      switch (e.type) {
        case 'kick': audio.kick(0.9); break;
        case 'timing': showToast(e.result === 'green' ? 'Green timing!' : e.result === 'good' ? 'Good timing' : 'Poor timing'); break;
        case 'goal': showBanner(e.who === 'player' ? 'GOAL!<small>Top class</small>' : 'THEY SCORE<small>Rival levels it</small>', 2); audio.goal(); if (e.who === 'player' && state.settings.vibration && navigator.vibrate) navigator.vibrate(100); break;
        case 'miss': showBanner(e.who === 'player' ? 'MISS<small>' + e.how + '</small>' : 'RIVAL MISSES<small>' + e.how + '</small>', 2); if (e.how === 'post' || e.how === 'bar') audio.post(); else if (e.how === 'saved') { audio.crowdLevel(0.4); setTimeout(() => audio.crowdLevel(0), 1500); } break;
        case 'phase': if (e.phase === 'aim') showToast(`Round ${game.round + 1} · your kick`); if (e.phase === 'botThink') showToast('Rival steps up…'); pips(); break;
        case 'end': showBanner(e.won ? 'YOU WIN<small>Duel over</small>' : 'DEFEAT<small>Duel over</small>', 3); setTimeout(() => this.finish(false), 2600); break;
      }
    });
    showBanner(`<span>${home.short}<i>v</i>${away.short}</span><small>${Math.round(script.situation.distance)} m · ${script.situation.wallSize}-man wall</small>`, 2.2);
    app.stage.setScene(game.scene, (dt, t) => {
      game.update(dt, input, t);
      const a = game.aimScreen(); reticle.style.left = `${a.x}px`; reticle.style.top = `${a.y}px`; reticle.style.display = game.phase === 'aim' || game.phase === 'runup' ? 'block' : 'none';
      const meters = hud.querySelector('.fk-meters') as HTMLElement; meters.classList.toggle('show', game.phase === 'aim' || game.phase === 'runup');
      (meters.querySelector('.fk-curl i') as HTMLElement).style.left = `${50 + game.curl * 50}%`;
      const tm = game.timingBar(); const bar = meters.querySelector('.pen-timing') as HTMLElement; bar.style.visibility = tm ? 'visible' : 'hidden';
      if (tm) { (bar.querySelector('i') as HTMLElement).style.left = `${tm.progress * 100}%`; const g = bar.querySelector('.green') as HTMLElement; g.style.left = `${tm.green[0] * 100}%`; g.style.width = `${(tm.green[1] - tm.green[0]) * 100}%`; }
      if (game.charging) { power.classList.add('show'); (power.firstElementChild as HTMLElement).style.width = `${game.power * 100}%`; } else power.classList.remove('show');
      const hint = hud.querySelector('.controls-hint')!; const txt = game.phase === 'aim' || game.phase === 'runup' ? (touch ? 'Drag to aim (springs back) · Curl buttons · Hold Shoot for power, tap again as he strikes it' : 'Aim: WASD / left stick · Curl: arrows / right stick, or U / O, L1 / R1 (all spring back) · Hold L / ○ for power, press again as he strikes it') : ''; if (hint.textContent !== txt) hint.textContent = txt;
      const cur = hud.querySelector('.curl')!; cur.querySelectorAll('.tbtn').forEach((b, i) => (b as HTMLElement).style.opacity = (i === 0 ? game.curl < -0.2 : game.curl > 0.2) ? '1' : '0.6');
      if (bannerT > 0) { bannerT -= dt; if (bannerT <= 0) banner.classList.remove('show'); }
      if (toastT > 0) { toastT -= dt; if (toastT <= 0) toast.classList.remove('show'); }
      // how the duel stands, told to the platform whenever it changes (ahead: the round would pay)
      if (!this.ended && this.round) { const lead = game.results.filter((r) => r.player).length - game.results.filter((r) => r.bot).length; if (lead !== shownLead) { shownLead = lead; rounds.show(this.round.roundId, lead > 0, lead); } }
      if (input.pause.justPressed) this.finish(true);
    });
  }

  private finish(early: boolean) {
    if (this.ended || !this.round || !this.script) return; this.ended = true; input.menuMode = true; audio.stopCrowd();
    const g = this.game!;
    const you = g.results.filter((r) => r.player).length, them = g.results.filter((r) => r.bot).length;
    // What the game shows: the duel as it ended (or, leaving early, the result it was heading to).
    const won = early ? this.script.tier === 'win' : g.won === true;
    const detail = early ? 'Settled early at the scheduled result' : `${you} – ${them} after ${g.results.length} round${g.results.length === 1 ? '' : 's'}`;
    showResults(this.root, { title: won ? 'Duel won' : 'Duel lost', detail, round: this.round, won, score: early ? (won ? 1 : -1) : you - them, again: () => app.router.go('freekick', undefined, true) });
  }
  unmount() { this.off?.(); this.off = null; input.menuMode = true; audio.stopCrowd(); app.stage.setScene(null, null); }
}
