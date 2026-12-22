import * as THREE from 'three';
import type { Screen } from '../app/router';
import type { GameMode } from '@shared/types';
import { app } from '../main';
import { state } from '../app/state';
import { rounds, testOutcome } from '../app/platform';
import type { OpenRound } from '../app/rounds';
import { botStrengthFor, scriptFor, standingFor, STANDING_LABEL, type Standing } from '@shared/pickone';
import type { RoundScript, PlayerCard } from '@shared/types';
import { el, button, topbar, teamPicker, betPanel, tacticsPanel, futCard, teamVars } from '../ui/components';
import { audio } from '../app/audio';
import { lineupEditor } from '../ui/lineup';
import { benchOf } from '../game/lineup';
import { teamTactics, TACTIC_OPTIONS, formationById } from '../game/tactics';
import { crestSvg } from '../ui/crest';
import { Showcase } from '../render/showcase';
import { ALL_TEAMS, COMPETITIONS, TEAM_BY_ID, rosterOf, startingXI, type Team, type Kit } from '@shared/teams';
import { flagSvg } from '../ui/flags';
import { focus } from '../ui/focus';
import { SURFACES, randomSurface, type SurfaceId } from '../game/surface';

/** Resolve the conditions preference to a surface for one match. */
export function resolveSurface(futsal: boolean): SurfaceId {
  if (futsal) return 'court';
  return state.conditions === 'random' ? randomSurface() : (state.conditions as SurfaceId);
}

/** Pitch-conditions chips (outdoor modes). */
export function conditionsPanel(): HTMLElement {
  const p = el('div', 'col conditions');
  p.appendChild(el('div', 'label bar', 'Weather'));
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

/** A colour of the team's that shows on a dark screen (its shirt, unless that's black or near it). */
export function accentOf(t: Team): string {
  const lum = (h: string) => { const c = new THREE.Color(h); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
  return lum(t.home.primary) > 0.08 ? t.home.primary : lum(t.home.secondary) > 0.08 ? t.home.secondary : '#4a93ff';
}
/** Attack, midfield and defence of a line-up: the average rating of each line. */
export function lineRatings(xi: PlayerCard[]): { att: number; mid: number; def: number } {
  const avg = (ps: string[]) => { const l = xi.filter((c) => ps.includes(c.position)); return l.length ? Math.round(l.reduce((s, c) => s + c.rating, 0) / l.length) : 0; };
  return { att: avg(['ST', 'LW', 'RW', 'CAM']) || avg(['ST', 'LW', 'RW', 'CAM', 'CM']), mid: avg(['CM', 'CDM', 'CAM', 'LM', 'RM']) || avg(['CM', 'CDM', 'CAM', 'LM', 'RM', 'ST', 'LW', 'RW']), def: avg(['CB', 'LB', 'RB', 'GK']) };
}
const futsalOf = (xi: PlayerCard[]) => [xi[0], xi[2], xi[8], xi[10], xi[9]];

/** A modal sheet over a menu: a titled panel with whatever is put in it. Returns the way to close it. */
export function sheet(root: HTMLElement, title: string, body: HTMLElement, onClose: () => void, wide: boolean | 'xl' = false): () => void {
  const modal = el('div', 'modal sheet'); const card = el('div', `panel card col${wide === 'xl' ? ' wide xl' : wide ? ' wide' : ''}`);
  const head = el('div', 'row'); head.appendChild(el('h2', 'grow', title));
  const close = () => { modal.remove(); audio.ui('close'); onClose(); };
  audio.ui('open');
  head.appendChild(button('Done', 'small', close)); card.append(head, body); modal.appendChild(card); root.appendChild(modal);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) close(); });
  focus.setRoot(card); focus.onBack = close;
  return close;
}

/** Team select for Kick Off and Futsal: your side on the left, theirs on the right, in their colours, with the two
 *  best players standing between them; the stake and the start along the bottom. Futsal shows each side's five. */
export class SetupScreen implements Screen {
  private showcase: Showcase | null = null;
  private refreshBet: () => void = () => {};
  private off: (() => void) | null = null;
  constructor(private mode: 'kickoff' | 'futsal') {}

  mount(root: HTMLElement) {
    const futsal = this.mode === 'futsal';
    const sc = new Showcase(app.stage); this.showcase = sc;
    app.stage.setScene(sc.scene, (dt, t) => sc.frame(dt, t, 0));
    const screen = el('div', 'screen screen-dim select');
    const back = () => app.router.go('home');
    screen.appendChild(topbar(futsal ? 'Futsal' : 'Kick Off', back, futsal ? 'Five-a-side · Team select' : 'Team select'));
    const matchup = el('div', 'matchup');
    const sides = { home: el('div', 'side home'), away: el('div', 'side away') };
    const mid = el('div', 'versus');
    matchup.append(sides.home, mid, sides.away);
    const ids = ALL_TEAMS.map((t) => t.id);
    const compOf = (id: string) => COMPETITIONS.find((c) => c.teams.some((t) => t.id === id)) ?? COMPETITIONS[0];
    const lastIn = new Map<string, string>(); // (the team you were on in each league, for when you step back to it)
    const setTeam = (which: 'home' | 'away', id: string) => {
      const other = which === 'home' ? 'awayTeamId' : 'homeTeamId';
      if (which === 'home') state.homeTeamId = id; else state.awayTeamId = id;
      if (state[other] === id) state[other] = ids.find((k) => k !== id)!;
      lastIn.set(`${which}:${compOf(id).league}`, id);
      state.saveTeams(); render(); this.refreshBet(); this.updateShowcase();
    };
    /** The next team in the same league (the other side's team is skipped). */
    const cycle = (which: 'home' | 'away', d: number) => {
      const cur = which === 'home' ? state.homeTeamId : state.awayTeamId; const other = which === 'home' ? state.awayTeamId : state.homeTeamId;
      const list = compOf(cur).teams.map((t) => t.id).filter((id) => id !== other); if (list.length < 2) return;
      setTeam(which, list[(list.indexOf(cur) + d + list.length) % list.length]); audio.ui('card');
      focus.set(sides[which].querySelector<HTMLElement>(d < 0 ? '.side-main .arrow.prev' : '.side-main .arrow.next'), false); // (the cursor stays on the arrow)
    };
    /** The next country (its league), or the national sides: you land on the team you last had there, else its best. */
    const cycleLeague = (which: 'home' | 'away', d: number) => {
      const cur = which === 'home' ? state.homeTeamId : state.awayTeamId; const other = which === 'home' ? state.awayTeamId : state.homeTeamId;
      let i = COMPETITIONS.indexOf(compOf(cur)); let pick: string | undefined;
      for (let n = 0; n < COMPETITIONS.length && !pick; n++) {
        i = (i + d + COMPETITIONS.length) % COMPETITIONS.length; const c = COMPETITIONS[i];
        const was = lastIn.get(`${which}:${c.league}`);
        pick = was && was !== other ? was : c.teams.filter((t) => t.id !== other).sort((a, b) => b.rating - a.rating)[0]?.id;
      }
      if (!pick) return;
      setTeam(which, pick); audio.ui('select');
      focus.set(sides[which].querySelector<HTMLElement>(d < 0 ? '.side-league .arrow.prev' : '.side-league .arrow.next'), false);
    };
    const restore = () => { focus.setRoot(screen); focus.onBack = back; };
    const pick = (which: 'home' | 'away') => {
      let close = () => {};
      const picker = teamPicker(which === 'home' ? state.homeTeamId : state.awayTeamId, (id) => { setTeam(which, id); close(); }, which === 'home' ? state.awayTeamId : state.homeTeamId);
      close = sheet(root, which === 'home' ? 'Your team' : 'The opponent', picker, restore, true);
    };
    const renderSide = (which: 'home' | 'away') => {
      const t = TEAM_BY_ID[which === 'home' ? state.homeTeamId : state.awayTeamId]; const box = sides[which];
      const xi = startingXI(rosterOf(t.id)); const squad = which === 'home' ? state.lineupFor(t.id, futsal) : futsal ? futsalOf(xi) : xi; const lr = lineRatings(squad);
      box.setAttribute('style', teamVars(t)); box.innerHTML = '';
      box.appendChild(el('div', 'side-bg', crestSvg(t, 400)));
      // the top row: whose side this is, and the country (its league) or the national sides: a smaller selector over the team's
      const top = el('div', 'side-top'); top.appendChild(el('div', 'side-label', which === 'home' ? 'Your team' : 'Opponent')); box.appendChild(top);
      const comp = compOf(t.id); const lg = el('div', 'side-league');
      const lprev = el('button', 'arrow prev'); lprev.setAttribute('data-focus', ''); lprev.setAttribute('aria-label', 'Previous country'); lprev.addEventListener('click', () => cycleLeague(which, -1));
      const lnext = el('button', 'arrow next'); lnext.setAttribute('data-focus', ''); lnext.setAttribute('aria-label', 'Next country'); lnext.addEventListener('click', () => cycleLeague(which, 1));
      const plate = el('button', 'league-name', `${flagSvg(t.national ? t.country : comp.country, 22)}<span><b>${t.national ? 'International' : comp.country}</b><small>${t.national ? 'National teams' : comp.league}</small></span>`);
      plate.setAttribute('data-focus', ''); plate.setAttribute('aria-label', 'All countries and teams'); plate.addEventListener('click', () => pick(which));
      lg.append(lprev, plate, lnext);
      top.appendChild(lg);
      const main = el('div', 'side-main');
      const prev = el('button', 'arrow prev'); prev.setAttribute('data-focus', ''); prev.setAttribute('aria-label', 'Previous team'); prev.addEventListener('click', () => cycle(which, -1));
      const next = el('button', 'arrow next'); next.setAttribute('data-focus', ''); next.setAttribute('aria-label', 'Next team'); next.addEventListener('click', () => cycle(which, 1));
      const crest = el('button', 'side-crest', crestSvg(t, 150)); crest.setAttribute('data-focus', ''); crest.setAttribute('aria-label', 'Choose a team'); crest.addEventListener('click', () => pick(which));
      main.append(prev, crest, next); box.appendChild(main);
      const name = el('div', `side-name${t.name.length > 20 ? ' longer' : t.name.length > 15 ? ' long' : ''}`, `<span>${t.name}</span>`); name.dataset.ovr = String(t.rating); box.appendChild(name);
      box.appendChild(el('div', 'side-sub', which === 'home' ? `${t.stadium.name} · ${t.city}` : t.national ? `${t.city}` : `${t.city} · ${t.country}`));
      if (comp.teams.length < 2 || comp.teams.every((x) => x === t || x.id === (which === 'home' ? state.awayTeamId : state.homeTeamId))) { prev.disabled = true; next.disabled = true; }
      const stats = el('div', 'side-stats');
      stats.innerHTML = `<div class="ovr"><b>${t.rating}</b><span>OVR</span></div>` + ([['ATT', lr.att], ['MID', lr.mid], ['DEF', lr.def]] as const).map(([k, v]) => `<div class="line"><span>${k}</span><i><em style="width:${Math.max(8, Math.min(100, (v - 50) * 2.2))}%"></em></i><b>${v}</b></div>`).join('');
      box.appendChild(stats);
      const roster = el('div', `side-roster${futsal ? ' five' : ''}`);
      for (const c of futsal ? squad : squad.slice().sort((a, b) => b.rating - a.rating).slice(0, 5)) roster.appendChild(futCard(c, t.national ? { size: 'xs', kit: t.home, kitKey: `${t.id}:h` } : { size: 'xs' }));
      box.appendChild(roster);
      if (which === 'away') { const tt = teamTactics(t.id, t.rating, futsal); const lab = (k: keyof typeof TACTIC_OPTIONS, v: string) => TACTIC_OPTIONS[k].find((o) => o.id === v)?.label ?? v; box.appendChild(el('div', 'side-note', `${formationById(tt.formation, futsal).label} · ${lab('pressing', tt.pressing)} · ${lab('buildUp', tt.buildUp)}`)); }
      else box.appendChild(el('div', 'side-note', futsal ? 'Keeper and four outfield players' : `${formationById(state.tacticsFor(false).formation, false).label} · your tactics`));
    };
    const render = () => {
      renderSide('home'); renderSide('away');
      const st = standing();
      mid.innerHTML = `<div class="vs">VS</div><div class="standing ${st}">${STANDING_LABEL[st]}</div>`;
      focus.ensure();
    };
    // The price follows the matchup: back the favourites and a win pays less, back the underdogs and it pays more.
    const standing = (): Standing => standingFor(TEAM_BY_ID[state.homeTeamId].rating, TEAM_BY_ID[state.awayTeamId].rating);
    // your line-up, tactics and the weather, together: the XI on the pitch in your formation, the subs under it
    const settings = button('Lineup · Tactics', 'small blue', () => {
      const team = TEAM_BY_ID[state.homeTeamId]; const body = el('div', 'manage');
      const head = el('div', 'manage-head');
      const reset = button('Reset', 'small ghost', () => { state.saveLineup(team.id, futsal, null); editor.render(); paintHead(); });
      const paintHead = () => {
        const xi = state.lineupFor(team.id, futsal); const avg = Math.round(xi.reduce((n, c) => n + c.rating, 0) / xi.length);
        head.innerHTML = `${crestSvg(team, 40)}<div><b>${team.name}</b><span><i>${futsal ? 'Your five' : 'Your starting XI'} · </i>rated <em>${avg}</em></span></div>`; head.appendChild(reset);
      };
      const editor = lineupEditor({
        futsal, formation: () => state.tacticsFor(futsal).formation, kit: team.home, kitKey: `${team.id}:h`,
        get: () => state.lineupFor(team.id, futsal), set: (cards) => state.saveLineup(team.id, futsal, cards),
        bench: () => benchOf(team.id, state.lineupFor(team.id, futsal)), onChange: paintHead,
      });
      const side = el('div', 'manage-side'); paintHead();
      side.append(head, el('div', 'label bar', 'Tactics'), tacticsPanel(futsal, () => state.tacticsFor(futsal), (t) => { state.saveTactics(futsal, t); if (t.formation) { editor.render(); paintHead(); } }, false, true));
      if (!futsal) side.appendChild(conditionsPanel());
      body.append(editor.el, side);
      const close = sheet(root, 'Lineup & tactics', body, () => { editor.dispose(); restore(); render(); this.updateShowcase(); this.refreshBet(); }, 'xl');
      focus.onBack = () => { if (!editor.cancel()) close(); }; // (back drops a picked card first)
    });
    const bet = betPanel({
      standing, startLabel: futsal ? 'Play Futsal' : 'Kick Off', extra: [settings],
      onStart: async (stake, st) => {
        bet.setError(''); bet.setBusy(true);
        try {
          const home = TEAM_BY_ID[state.homeTeamId], away = TEAM_BY_ID[state.awayTeamId];
          const round = await rounds.play(this.mode, stake, st, testOutcome(st));
          const script = scriptFor(this.mode, { roundId: round.roundId, hit: round.hit, odds: round.price.odds }, botStrengthFor(home.rating, away.rating));
          app.router.go('match', { mode: this.mode, round, script, homeTeamId: home.id, awayTeamId: away.id, homeSquad: state.lineupFor(home.id, this.mode === 'futsal'), homeOrdered: true, surface: resolveSurface(this.mode === 'futsal') });
        } catch (e: any) { bet.setError(e.message ?? 'Could not start the round'); bet.setBusy(false); }
      },
    });
    this.refreshBet = bet.refresh;
    screen.append(matchup, bet.el);
    root.appendChild(screen);
    render(); restore();
    // (the session opening, or the balance changing, changes what can be played)
    let was = rounds.status; this.off = state.subscribe(() => { if (rounds.status !== was) { was = rounds.status; this.refreshBet(); } });
    this.updateShowcase();
  }
  /** Between the two sides: each one's best outfield player, in his kit. */
  private updateShowcase() {
    if (!this.showcase) return;
    const h = TEAM_BY_ID[state.homeTeamId], a = TEAM_BY_ID[state.awayTeamId]; const [hk, ak] = pickKits(h, a);
    const star = (t: Team) => (t === h ? state.lineupFor(t.id, this.mode === 'futsal') : startingXI(rosterOf(t.id))).filter((c) => c.position !== 'GK').sort((x, y) => y.rating - x.rating)[0];
    this.showcase.setAccent(accentOf(h));
    this.showcase.setPlayers([{ card: star(h), kit: hk, kitKey: `${h.id}:h` }, { card: star(a), kit: ak, kitKey: `${a.id}:${ak === a.home ? 'h' : 'a'}` }]);
  }
  unmount() { this.off?.(); this.off = null; app.stage.setScene(null, null); this.showcase = null; }
}

export type MatchParams = { mode: GameMode; round: OpenRound; script: RoundScript; homeTeamId?: string; awayTeamId?: string; homeSquad?: any[]; homeOrdered?: boolean; awaySquad?: any[]; clubName?: string; homeKit?: Kit; awayKit?: Kit; chemistry?: number; surface?: SurfaceId };
