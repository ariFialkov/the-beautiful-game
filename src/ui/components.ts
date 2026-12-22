import type { PlayerCard } from '@shared/types';
import { STANDING_LABEL, winAmount, type Standing } from '@shared/pickone';
import { rounds, money } from '../app/platform';
import { ALL_TEAMS, COMPETITIONS, TEAM_BY_ID, type Team, type Kit } from '@shared/teams';
import { flagSvg } from './flags';
import { crestSvg } from './crest';
import { state, fmt } from '../app/state';
import { input } from '../input/input';
import { formationById, formationsFor, TACTIC_OPTIONS, TACTIC_HINTS, type Tactics } from '../game/tactics';
import { portraitInto } from '../render/portraits';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e;
}
export function button(label: string, cls = '', onClick?: () => void): HTMLButtonElement {
  const b = el('button', `btn ${cls}`, label); b.setAttribute('data-focus', ''); if (onClick) b.addEventListener('click', onClick); return b;
}

/** The platform balance, in the session's own format. */
export function walletBadge(): HTMLElement {
  const w = el('div', 'wallet', `<span class="coin"></span><span class="amt">…</span>`);
  const upd = () => { w.querySelector('.amt')!.innerHTML = (rounds.session ? money(rounds.balance) : rounds.status === 'failed' || rounds.status === 'ended' ? 'offline' : '…') + (rounds.demo ? ' <span class="demo" title="A demo session: play money, real rounds">DEMO</span>' : ''); };
  upd(); const off = state.subscribe(upd); (w as any)._off = off;
  return w;
}

/** The bar across the top of a menu: back, the screen's name (and what you're doing there), the balance. */
export function topbar(title: string, onBack?: () => void, sub = ''): HTMLElement {
  const bar = el('div', 'topbar');
  if (onBack) bar.appendChild(button('Back', 'small back', onBack));
  bar.appendChild(el('div', 'brand', `${title}${sub ? `<small>${sub}</small>` : ''}`));
  bar.appendChild(el('div', 'spacer'));
  bar.appendChild(walletBadge());
  return bar;
}

/** Readable ink (black or white) on a colour. */
export function inkOn(hex: string): string { const c = parseInt(hex.slice(1), 16); const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255; return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.58 ? '#0a1024' : '#ffffff'; }
/** A team's two colours for the UI: its shirt, and a second colour that shows against it. */
export function teamColors(team: Team): { c1: string; c2: string; ink: string } {
  const c1 = team.home.primary; let c2 = team.home.secondary;
  const lum = (h: string) => { const c = parseInt(h.slice(1), 16); return (0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255)) / 255; };
  if (Math.abs(lum(c1) - lum(c2)) < 0.12) c2 = lum(c1) > 0.5 ? '#0a1024' : '#ffffff';
  return { c1, c2, ink: inkOn(c1) };
}
export const teamVars = (team: Team) => { const c = teamColors(team); return `--t1:${c.c1};--t2:${c.c2};--tink:${c.ink}`; };

/** A side on the scoreboard: a block of its shirt colour, its crest oversized and faded behind its name. */
export function teamBlock(team: Team, kit: { primary: string; secondary: string }, short: string, side: 'home' | 'away'): string {
  const c2 = Math.abs(lum(kit.primary) - lum(kit.secondary)) < 0.12 ? (lum(kit.primary) > 0.5 ? '#0a1024' : '#ffffff') : kit.secondary;
  const name = `<span class="sb-name">${short}</span>`; const reds = '<em class="reds"></em>';
  return `<div class="sb-team ${side}" style="--t1:${kit.primary};--t2:${c2};--tink:${inkOn(kit.primary)}"><span class="sb-crest">${crestSvg(team, 160)}</span>${side === 'home' ? name + reds : reds + name}</div>`;
}
const lum = (hex: string) => { const c = parseInt(hex.slice(1), 16); return (0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255)) / 255; };
/** A team as a tile in its own colours: the crest, the name, the rating. */
export function teamCard(team: Team, selected: boolean, onClick: () => void): HTMLElement {
  const c = el('button', `team-tile${selected ? ' selected' : ''}`);
  c.setAttribute('data-focus', selected ? 'default' : ''); c.setAttribute('style', teamVars(team));
  c.innerHTML = `<span class="tt-crest">${crestSvg(team, 84)}</span><span class="tt-mark">${crestSvg(team, 40)}</span><span class="tt-name">${team.name}</span><span class="tt-ovr">${team.rating}</span>`;
  c.addEventListener('click', onClick);
  return c;
}

/** Team picker: the countries (one league each) and the national sides along the top, the teams of the one chosen as tiles. */
export function teamPicker(selectedId: string, onPick: (id: string) => void, exclude?: string): HTMLElement {
  const wrap = el('div', 'team-picker');
  let league = TEAM_BY_ID[selectedId]?.league ?? COMPETITIONS[0].league;
  const tabs = el('div', 'league-tabs'); const grid = el('div', 'grid-teams');
  const render = () => {
    tabs.innerHTML = '';
    const tab = (id: string, html: string) => { const c = el('button', `chip crest-chip${id === league ? ' active' : ''}`, html); c.setAttribute('data-focus', ''); c.addEventListener('click', () => { league = id; render(); }); tabs.appendChild(c); if (id === league) requestAnimationFrame(() => c.scrollIntoView({ block: 'nearest', inline: 'center' })); };
    tab('All', '<span>All</span>');
    for (const c of COMPETITIONS) tab(c.league, `${flagSvg(c.country, 14)}<span>${c.league}</span>`);
    grid.innerHTML = '';
    for (const t of ALL_TEAMS.filter((t) => league === 'All' || t.league === league)) {
      if (t.id === exclude) continue;
      grid.appendChild(teamCard(t, t.id === selectedId, () => { selectedId = t.id; onPick(t.id); }));
    }
  };
  tabs.addEventListener('wheel', (e) => { tabs.scrollLeft += e.deltaY || e.deltaX; }, { passive: true });
  render();
  wrap.append(tabs, grid);
  return wrap;
}

/** `1.90×` */
export const oddsText = (odds: number) => `${odds.toFixed(2)}×`;

/** The bar along the bottom of a setup screen: the amount to play, what it pays, and the start button. The price
 *  depends on the matchup (`standing`), so call `refresh()` when the teams change. `extra` buttons (match settings and
 *  the like) sit in front of the amounts. */
export function betPanel(o: { standing: () => Standing; startLabel?: string; extra?: HTMLElement[]; blocked?: () => string; onStart: (stake: number, standing: Standing) => void }): { el: HTMLElement; setError: (m: string) => void; setBusy: (b: boolean) => void; refresh: () => void } {
  const startLabel = o.startLabel ?? 'Kick Off';
  const p = el('div', 'stakebar');
  if (o.extra?.length) { const x = el('div', 'sb-block sb-extra'); x.append(...o.extra); p.appendChild(x); }
  const amt = el('div', 'sb-block'); amt.appendChild(el('div', 'label', 'Your stake'));
  const stakesEl = el('div', 'stakes'); amt.appendChild(stakesEl); p.appendChild(amt);
  // (what it pays and the start button go together: where the bar hasn't room for everything on one line, the two move
  // down to a second line as one, rather than the price being squeezed to a sliver)
  const right = el('div', 'sb-right'); p.appendChild(right);
  const paysBlock = el('div', 'sb-block pays'); const pays = el('div', 'pays-line'); const err = el('div', 'error'); paysBlock.append(pays, err); right.appendChild(paysBlock);
  const goBlock = el('div', 'sb-block go');
  const start = button(startLabel, 'primary big'); start.setAttribute('data-focus', 'default'); goBlock.appendChild(start); right.appendChild(goBlock);
  let busy = false;
  const render = () => {
    const amounts = rounds.amounts();
    if (!amounts.includes(state.stake)) state.stake = rounds.defaultAmount();
    stakesEl.innerHTML = '';
    for (const a of amounts) { const b = el('button', `stake${a === state.stake ? ' active' : ''}`, money(a)); b.setAttribute('data-focus', ''); b.addEventListener('click', () => { state.stake = a; state.saveTeams(); render(); }); stakesEl.appendChild(b); }
    const standing = o.standing(); const price = rounds.price(standing);
    const short = rounds.ready && state.stake > rounds.balance; const why = o.blocked?.() ?? '';
    pays.innerHTML = !price ? `<span class="muted small">Connecting to the platform…</span>`
      : `<div class="pays-main"><span class="standing ${standing}">${STANDING_LABEL[standing]}</span><span>Win pays <b>${oddsText(price.odds)}</b></span><span class="to-win">${money(winAmount(state.stake, price.odds))}</span></div>
         <div class="muted small">You are backing your side to win: about a ${Math.round(price.p * 100)}% chance at this price. A defeat pays nothing.${rounds.rtp ? ` Return to player ${(rounds.rtp * 100).toFixed(0)}%.` : ''}</div>${short ? `<div class="error">Your balance is too low for this amount.</div>` : ''}${why ? `<div class="error">${why}</div>` : ''}`;
    start.disabled = busy || !rounds.ready || !price || short || !amounts.length || !!why;
    start.textContent = busy ? 'Placing your stake…' : startLabel;
  };
  start.addEventListener('click', () => { if (!start.disabled) o.onStart(state.stake, o.standing()); });
  render();
  return { el: p, setError: (m) => { err.textContent = m; }, setBusy: (b) => { busy = b; render(); }, refresh: render };
}

const STAT_KEYS: Array<[string, keyof PlayerCard['attrs']]> = [['PAC', 'pace'], ['SHO', 'shooting'], ['PAS', 'passing'], ['DRI', 'dribbling'], ['DEF', 'defending'], ['PHY', 'physical']];
const GK_KEYS: Array<[string, keyof PlayerCard['attrs']]> = [['DIV', 'diving'], ['REF', 'reflexes'], ['PAS', 'passing'], ['PAC', 'pace'], ['DEF', 'defending'], ['PHY', 'physical']];
/** A player card: rating and position, his portrait, his club's crest, his name; the six numbers on the larger sizes.
 *  `chem` (0..3) lights the chemistry pips. With no card it is an empty slot showing the position it wants. */
export function futCard(card: PlayerCard | null, o: { size?: 'xs' | 'sm' | 'md' | 'lg'; chem?: number; slot?: string; onClick?: () => void; stats?: boolean; kit?: Kit; kitKey?: string } = {}): HTMLElement {
  const size = o.size ?? 'sm';
  const c = el('div', `fcard ${size} ${card ? card.rarity : 'empty'}`);
  if (o.onClick) { c.addEventListener('click', o.onClick); c.setAttribute('data-focus', ''); c.setAttribute('role', 'button'); }
  if (!card) { c.innerHTML = `<div class="fc-body"><div class="fc-slot">${o.slot ?? ''}</div><div class="fc-plus">+</div></div>`; return c; }
  const team = TEAM_BY_ID[card.teamId]; const stats = o.stats ?? (size === 'md' || size === 'lg');
  const keys = card.position === 'GK' ? GK_KEYS : STAT_KEYS;
  const chem = o.chem === undefined ? '' : `<div class="fc-chem">${[0, 1, 2].map((i) => `<i class="${o.chem! >= i + 0.75 ? 'on' : ''}"></i>`).join('')}</div>`;
  c.dataset.card = card.id;
  c.innerHTML = `<div class="fc-body${stats ? ' with-stats' : ''}"><div class="fc-rays"></div><img class="fc-img" alt="" draggable="false"/>
    <div class="fc-top"><b>${card.rating}</b><span>${card.position}</span>${team ? `<i>${crestSvg(team, 40)}</i>` : ''}<u title="${card.nationality}">${flagSvg(card.nationality, 12)}</u></div>
    <div class="fc-name">${card.shortName}</div>
    ${stats ? `<div class="fc-stats">${keys.map(([k, a]) => `<span><b>${Math.round(card.attrs[a] ?? 0)}</b>${k}</span>`).join('')}</div>` : `<div class="fc-meta">${team?.short ?? ''} · ${card.nationality.slice(0, 3).toUpperCase()}</div>`}
    <div class="fc-sheen"></div></div>${chem}`;
  portraitInto(c.querySelector('.fc-img') as HTMLImageElement, card, o.kit, o.kitKey);
  return c;
}

export function controllerHint(): string {
  const l = input.buttonLabels();
  return input.lastSource === 'gamepad' ? `${l.pass} Pass (${l.finesse}+ driven, ×2 bounce) · ${l.shoot} Shoot (${l.switch}+ chip) · ${l.flair}+${l.pass}/${l.shoot} skill pass/shot · ${l.through} Through (${l.switch}+ lofted, ×2 bounce) · ${l.lob} Cross (tap floated, hold driven) · ${l.sprint} Sprint · R-stick skills`
    : input.lastSource === 'touch' ? 'Drag to move · swipe right side for skills · Pass/Shoot slid down: skill pass/shot · slide sideways: driven / finesse · slide up: chip / lofted · double-tap Pass/Through bounce'
    : 'WASD move · Shift sprint · Space+WASD skills · K pass (O+ driven) · L shoot (U+ chip, O+ finesse) · H+K / H+L skill pass/shot · I through (U+ lofted) · J cross · K switch (defending) · H shield';
}

/** The keyboard layout at a glance: the left hand's keys and the right hand's diamond, each with what it does
 *  (attacking / defending), drawn as keycaps where they sit on the keyboard. */
export function keyboardDiagram(compact = false): HTMLElement {
  const wrap = el('div', `kb-diagram${compact ? ' compact' : ''}`);
  const key = (k: string, label: string, sub = '', cls = '') => `<div class="kb-key ${cls}"><kbd>${k}</kbd><span>${label}${sub ? `<small>${sub}</small>` : ''}</span></div>`;
  wrap.innerHTML = `
    <div class="kb-hand"><div class="kb-title">Left hand · move</div>
      <div class="kb-grid left">
        ${key('W', '', '', 'w')}${key('A', '', '', 'a')}${key('S', 'Move', '', 's')}${key('D', '', '', 'd')}
        ${key('Shift', 'Sprint', '', 'shift')}${key('Space', 'Hold + WASD', 'skill moves', 'space')}
      </div></div>
    <div class="kb-hand"><div class="kb-title">Right hand · play</div>
      <div class="kb-grid right">
        ${key('U', 'Loft', 'chip · lofted', 'u')}${key('I', 'Through', '', 'i')}${key('O', 'Finesse', 'driven pass', 'o')}
        ${key('H', 'Shield', 'hold + K / L: skill pass / shot', 'h')}${key('J', 'Cross', 'slide tackle', 'j')}${key('K', 'Pass', 'switch · contain', 'k')}${key('L', 'Shoot', 'tackle', 'l')}
      </div></div>`;
  return wrap;
}

/** Controls while lining up a free kick (direct: aim on the goal; otherwise a direction to play it). */
export function freeKickHint(direct: boolean): string {
  const l = input.buttonLabels();
  // (direct: the target springs back when let go, the spin is drawn on the right stick in the run-up, and the strike
  // is a second press, as a penalty)
  if (!direct) return input.lastSource === 'gamepad' ? `Stick direction · Hold ${l.shoot} power, release to strike · ${l.pass} Pass · ${l.lob} Cross`
    : input.lastSource === 'touch' ? 'Drag to turn · Hold Shoot for power · Pass / Cross to play it short'
    : 'WASD direction · Hold L for power, release to strike · K pass · J cross · I through';
  return input.lastSource === 'gamepad' ? `Stick aim · Hold ${l.shoot} power · Right stick spin: ↓→↑ / ↓←↑ curl, ↓↑ dip, ↑↓ riser, ↓↑↓ knuckle · ${l.shoot} again as he strikes it`
    : input.lastSource === 'touch' ? 'Drag to aim · Hold Shoot for power · Draw spin on the pad · Tap Shoot again as he strikes it'
    : 'WASD aim · Hold L for power · Arrow keys spin: ↓→↑ / ↓←↑ curl, ↓↑ dip, ↑↓ riser, ↓↑↓ knuckle · L again as he strikes it';
}

/** Taking a corner: the marker, the cross, the short option. */
export function cornerHint(): string {
  const l = input.buttonLabels();
  return input.lastSource === 'gamepad' ? `Stick moves the target (springs back to the spot) · ${l.lob} Cross: tap floated, hold driven · ${l.switch} call a man short · ${l.pass} Pass to him`
    : input.lastSource === 'touch' ? 'Drag to move the target (it springs back to the spot) · Cross: tap floated, hold driven · Short calls a man over · Pass rolls it to him'
    : 'WASD moves the target (springs back to the spot) · J cross: tap floated, hold driven · U call a man short · K pass to him';
}
/** The keeper with the ball in his hands. */
export function keeperHint(): string {
  const l = input.buttonLabels();
  return input.lastSource === 'gamepad' ? `${l.pass} Throw · ${l.lob} Drop kick to who you aim at · ${l.shoot} Punt it long · ${l.through} Drop it at his feet`
    : input.lastSource === 'touch' ? 'Throw · Drop kick to who you aim at · Punt it long · Drop it at his feet'
    : 'K throw · J drop kick to who you aim at · L punt it long · I drop it at his feet';
}
/** Taking a throw-in: who it's for, the throw, the long throw. */
export function throwHint(): string {
  const l = input.buttonLabels();
  return input.lastSource === 'gamepad' ? `Stick picks who it's for (marked in gold) · ${l.pass} Throw to feet (hold: the further man) · ${l.lob} Long throw`
    : input.lastSource === 'touch' ? "Drag to pick who it's for (marked in gold) · Throw to feet (hold: the further man) · Long for the long throw"
    : "WASD picks who it's for (marked in gold) · K throw to feet (hold: the further man) · J long throw";
}

/** A settings toggle that cycles through options on click (works with the focus/gamepad navigation). */
export function cycleToggle<T extends string>(label: string, options: Array<{ id: T; label: string }>, get: () => T, set: (v: T) => void): HTMLButtonElement {
  const b = document.createElement('button'); b.className = 'toggle'; b.setAttribute('data-focus', '');
  const render = () => { const cur = options.find((o) => o.id === get()) ?? options[0]; b.innerHTML = `<span>${label}</span><span class="state">${cur.label}</span>`; };
  render();
  b.addEventListener('click', () => { const i = options.findIndex((o) => o.id === get()); set(options[(i + 1) % options.length].id); render(); });
  return b;
}

/** Camera and controller settings, shared by the Settings screen and the in-match pause menu. */
export const CONTROL_OPTIONS = {
  pass: [{ id: 'assisted', label: 'Assisted' }, { id: 'semi', label: 'Semi' }] as Array<{ id: 'assisted' | 'semi'; label: string }>,
  shot: [{ id: 'assisted', label: 'Assisted' }, { id: 'semi', label: 'Semi' }] as Array<{ id: 'assisted' | 'semi'; label: string }>,
  switching: [{ id: 'auto', label: 'Auto' }, { id: 'air', label: 'Air balls' }, { id: 'manual', label: 'Manual' }] as Array<{ id: 'auto' | 'air' | 'manual'; label: string }>,
};

/** A formation drawn small: the pitch from above, your goal at the bottom, a dot per player with his role. */
export function formationSvg(id: string, futsal: boolean, w = 132, h = 104): string {
  const f = formationById(id, futsal); const pad = 7;
  const P = (x: number, z: number) => [pad + ((z + 1) / 2) * (w - pad * 2), pad + ((1 - x) / 2) * (h - pad * 2)];
  const dots = f.slots.map((s) => { const [cx, cy] = P(s.x, s.z); return `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${s.role === 'GK' ? 4 : 4.6}" class="${s.role === 'GK' ? 'gk' : ''}"/><text x="${cx.toFixed(1)}" y="${(cy - 6.5).toFixed(1)}">${s.role}</text></g>`; }).join('');
  return `<svg class="formation-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-label="${f.label}"><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="5"/><line x1="1" y1="${h / 2}" x2="${w - 1}" y2="${h / 2}"/><circle cx="${w / 2}" cy="${h / 2}" r="${futsal ? 6 : 9}" class="ring"/><rect x="${w * 0.3}" y="${h - 14}" width="${w * 0.4}" height="13" class="box"/><rect x="${w * 0.3}" y="1" width="${w * 0.4}" height="13" class="box"/>${dots}</svg>`;
}

/** Formation and team instructions: formation chips with a diagram, then mentality, pressing, width and build-up. */
/** (`noPic`: the formation is shown elsewhere, as it is on the line-up pitch, so the small diagram is left out) */
export function tacticsPanel(futsal: boolean, get: () => Tactics, set: (t: Partial<Tactics>) => void, compact = false, noPic = false): HTMLElement {
  const p = el('div', `tactics${compact ? ' compact' : ''}${noPic ? ' no-pic' : ''}`);
  const top = el('div', 'tactics-top'); const pic = el('div', 'tactics-pic'); const chips = el('div', 'league-tabs formations');
  const render = () => {
    chips.innerHTML = '';
    for (const f of formationsFor(futsal)) { const b = el('button', `chip${get().formation === f.id ? ' active' : ''}`, f.label); b.setAttribute('data-focus', ''); b.addEventListener('click', () => { set({ formation: f.id }); render(); }); chips.appendChild(b); }
    pic.innerHTML = formationSvg(get().formation, futsal);
  };
  render(); top.append(pic, chips); p.appendChild(top);
  const opts = el('div', 'tactics-opts'); const hint = el('div', 'small muted tactics-hint', 'Applies straight away, mid-match too.');
  const row = <K extends keyof typeof TACTIC_OPTIONS>(key: K, label: string) => {
    const b = cycleToggle(label, TACTIC_OPTIONS[key] as Array<{ id: string; label: string }>, () => String(get()[key]), (v) => { set({ [key]: key === 'mentality' ? Number(v) : v } as Partial<Tactics>); hint.textContent = TACTIC_HINTS[key]; });
    b.addEventListener('focus', () => { hint.textContent = TACTIC_HINTS[key]; });
    opts.appendChild(b);
  };
  row('mentality', 'Mentality'); row('pressing', 'Pressing'); row('width', 'Width'); row('buildUp', 'Build-up');
  p.append(opts, hint);
  return p;
}
