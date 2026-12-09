import * as THREE from 'three';
import type { Screen } from '../app/router';
import type { GameMode } from '@shared/types';
import { app } from '../main';
import { state } from '../app/state';
import { rounds, testOutcome } from '../app/platform';
import type { OpenRound } from '../app/rounds';
import { botStrengthFor, scriptFor, standingFor, type Standing } from '@shared/pickone';
import type { RoundScript } from '@shared/types';
import { el, button, topbar, teamPicker, betPanel, tacticsPanel } from '../ui/components';
import { teamTactics, TACTIC_OPTIONS, formationById } from '../game/tactics';
import { crestSvg } from '../ui/crest';
import { Showcase } from '../render/showcase';
import { TEAM_BY_ID, rosterOf, startingXI, type Team, type Kit } from '@shared/teams';
import { focus } from '../ui/focus';
import { SURFACES, randomSurface, type SurfaceId } from '../game/surface';

/** Resolve the conditions preference to a surface for one match. */
export function resolveSurface(futsal: boolean): SurfaceId {
  if (futsal) return 'court';
  return state.conditions === 'random' ? randomSurface() : (state.conditions as SurfaceId);
}

/** Pitch-conditions chips (outdoor modes). */
export function conditionsPanel(): HTMLElement {
  const p = el('div', 'panel col');
  p.appendChild(el('div', 'label', 'Conditions'));
  const row = el('div', 'league-tabs');
  const opts: Array<[string, string]> = [['random', 'Random'], ['dry', 'Dry'], ['firm', 'Firm'], ['wet', 'Rain'], ['snow', 'Snow']];
  const hint = el('div', 'small muted');
  const render = () => {
    row.innerHTML = '';
    for (const [id, label] of opts) { const b = el('button', `chip${state.conditions === id ? ' active' : ''}`, label); b.setAttribute('data-focus', ''); b.addEventListener('click', () => { state.conditions = id; state.saveTeams(); render(); }); row.appendChild(b); }
    const s = state.conditions === 'random' ? null : SURFACES[state.conditions as SurfaceId];
    hint.textContent = s ? ({ dry: 'True bounce, firm passing.', firm: 'Hard ground: the ball bounces higher and runs on.', wet: 'Slick surface: passes zip and skid, slides go further, footing is looser.', snow: 'Heavy ball: it dies on landing and rolls short; players struggle to turn.', court: '' } as Record<string, string>)[s.id] : 'Weather is drawn at kick-off.';
  };
  render(); p.append(row, hint); return p;
}

export function kitClash(a: Kit, b: Kit): boolean {
  const ca = new THREE.Color(a.primary), cb = new THREE.Color(b.primary);
  return Math.hypot(ca.r - cb.r, ca.g - cb.g, ca.b - cb.b) < 0.45;
}
/** Home wears home; away switches to its change kit on a clash. */
export function pickKits(home: Team, away: Team): [Kit, Kit] { return [home.home, kitClash(home.home, away.home) ? away.away : away.home]; }

/** Team selection + stake for Kick Off and Futsal. */
export class SetupScreen implements Screen {
  private showcase: Showcase | null = null;
  private refreshBet: () => void = () => {};
  private off: (() => void) | null = null;
  constructor(private mode: 'kickoff' | 'futsal') {}

  mount(root: HTMLElement) {
    const sc = new Showcase(app.stage); this.showcase = sc;
    app.stage.setScene(sc.scene, (dt, t) => sc.frame(dt, t, 0.6));
    const screen = el('div', 'screen screen-dim');
    screen.appendChild(topbar(this.mode === 'futsal' ? 'Futsal' : 'Kick Off', () => app.router.go('home')));
    const layout = el('div', 'setup-layout');
    const teamsPane = el('div', 'teams-pane col');
    const side = el('div', 'side-pane');
    let picking: 'home' | 'away' | 'tactics' = 'home';
    const futsal = this.mode === 'futsal';
    const tabs = el('div', 'tabs');
    const renderTabs = () => {
      tabs.innerHTML = '';
      for (const [k, label] of [['home', 'Your team'], ['away', 'Opponent'], ['tactics', 'Tactics']] as const) { const b = el('button', `chip${picking === k ? ' active' : ''}`, label); b.setAttribute('data-focus', ''); b.addEventListener('click', () => { picking = k; renderTabs(); renderPicker(); }); tabs.appendChild(b); }
    };
    const pickerHolder = el('div');
    const renderPicker = () => {
      pickerHolder.innerHTML = '';
      if (picking === 'tactics') { const pn = el('div', 'panel'); pn.appendChild(tacticsPanel(futsal, () => state.tacticsFor(futsal), (t) => state.saveTactics(futsal, t))); pickerHolder.appendChild(pn); return; }
      const sel = picking === 'home' ? state.homeTeamId : state.awayTeamId;
      pickerHolder.appendChild(teamPicker(sel, (id) => { if (picking === 'home') state.homeTeamId = id; else state.awayTeamId = id; if (state.homeTeamId === state.awayTeamId) state.awayTeamId = Object.keys(TEAM_BY_ID).find((k) => k !== id)!; state.saveTeams(); renderVersus(); this.refreshBet(); this.updateShowcase(); }, picking === 'home' ? state.awayTeamId : state.homeTeamId));
    };
    renderTabs(); renderPicker();
    teamsPane.append(tabs, pickerHolder);
    const versus = el('div', 'panel versus');
    const renderVersus = () => {
      const h = TEAM_BY_ID[state.homeTeamId], a = TEAM_BY_ID[state.awayTeamId];
      versus.innerHTML = `<div class="slot">${crestSvg(h, 64)}<div class="name">${h.name}</div><div class="muted small">${h.stadium.name}</div><span class="rating">${h.rating}</span></div><div class="vs">VS</div><div class="slot">${crestSvg(a, 64)}<div class="name">${a.name}</div><div class="muted small">${a.league}</div><div class="muted small opp-tactics">${oppTactics(a)}</div><span class="rating">${a.rating}</span></div>`;
    };
    const oppTactics = (a: Team) => { const t = teamTactics(a.id, a.rating, futsal); const lab = (k: keyof typeof TACTIC_OPTIONS, v: string) => TACTIC_OPTIONS[k].find((o) => o.id === v)?.label ?? v; return `${formationById(t.formation, futsal).label} · ${lab('pressing', t.pressing)} · ${lab('buildUp', t.buildUp)}`; };
    renderVersus();
    // The price follows the matchup: back the favourites and a win pays less, back the underdogs and it pays more.
    const standing = (): Standing => standingFor(TEAM_BY_ID[state.homeTeamId].rating, TEAM_BY_ID[state.awayTeamId].rating);
    const bet = betPanel({
      standing, draws: this.mode !== 'futsal', startLabel: this.mode === 'futsal' ? 'Play Futsal' : 'Kick Off',
      onStart: async (stake, st) => {
        bet.setError(''); bet.setBusy(true);
        try {
          const home = TEAM_BY_ID[state.homeTeamId], away = TEAM_BY_ID[state.awayTeamId];
          const round = await rounds.play(this.mode, stake, st, testOutcome(st));
          const script = scriptFor(this.mode, { roundId: round.roundId, hit: round.hit, odds: round.price.odds }, st, botStrengthFor(home.rating, away.rating));
          app.router.go('match', { mode: this.mode, round, script, homeTeamId: home.id, awayTeamId: away.id, surface: resolveSurface(this.mode === 'futsal') });
        } catch (e: any) { bet.setError(e.message ?? 'Could not start the round'); bet.setBusy(false); }
      },
    });
    this.refreshBet = bet.refresh;
    side.append(versus);
    if (this.mode !== 'futsal') side.append(conditionsPanel());
    side.append(bet.el);
    layout.append(teamsPane, side);
    screen.appendChild(layout);
    root.appendChild(screen);
    focus.setRoot(screen); focus.onBack = () => app.router.go('home');
    // (the session opening, or the balance changing, changes what can be played)
    let was = rounds.status; this.off = state.subscribe(() => { if (rounds.status !== was) { was = rounds.status; this.refreshBet(); } });
    this.updateShowcase();
  }
  private updateShowcase() {
    if (!this.showcase) return;
    const t = TEAM_BY_ID[state.homeTeamId];
    const xi = startingXI(rosterOf(t.id)).slice(1).sort((a, b) => b.rating - a.rating).slice(0, 3);
    this.showcase.setPlayers(xi.map((card) => ({ card, kit: t.home, kitKey: `${t.id}:h` })));
  }
  unmount() { this.off?.(); this.off = null; app.stage.setScene(null, null); this.showcase = null; }
}

export type MatchParams = { mode: GameMode; round: OpenRound; script: RoundScript; homeTeamId?: string; awayTeamId?: string; homeSquad?: any[]; awaySquad?: any[]; clubName?: string; homeKit?: Kit; awayKit?: Kit; chemistry?: number; surface?: SurfaceId };
