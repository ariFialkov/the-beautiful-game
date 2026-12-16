import type { PlayerCard } from '@shared/types';
import { STANDING_LABEL, winAmount, type Standing } from '@shared/pickone';
import { rounds, money } from '../app/platform';
import { TEAMS, LEAGUES, TEAM_BY_ID, type Team } from '@shared/teams';
import { crestSvg } from './crest';
import { state, fmt } from '../app/state';
import { input } from '../input/input';
import { formationById, formationsFor, TACTIC_OPTIONS, TACTIC_HINTS, type Tactics } from '../game/tactics';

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

export function topbar(title: string, onBack?: () => void): HTMLElement {
  const bar = el('div', 'topbar');
  if (onBack) bar.appendChild(button('‹ Back', 'small ghost', onBack));
  bar.appendChild(el('div', 'brand', `${title}`));
  bar.appendChild(el('div', 'spacer'));
  bar.appendChild(walletBadge());
  return bar;
}

export function teamCard(team: Team, selected: boolean, onClick: () => void): HTMLElement {
  const c = el('button', `team-card${selected ? ' selected' : ''}`);
  c.setAttribute('data-focus', '');
  c.innerHTML = `${crestSvg(team, 56)}<div class="name">${team.name}</div><div class="meta">${team.league}</div><span class="rating ${team.rating >= 84 ? 'hi' : ''}">${team.rating}</span>`;
  c.addEventListener('click', onClick);
  return c;
}

/** Team picker with league tabs. */
export function teamPicker(selectedId: string, onPick: (id: string) => void, exclude?: string): HTMLElement {
  const wrap = el('div', 'col');
  let league = TEAM_BY_ID[selectedId]?.league ?? LEAGUES[0];
  const tabs = el('div', 'league-tabs'); const grid = el('div', 'grid-teams');
  const render = () => {
    tabs.innerHTML = '';
    for (const l of ['All', ...LEAGUES]) { const c = el('button', `chip${l === league ? ' active' : ''}`, l); c.setAttribute('data-focus', ''); c.addEventListener('click', () => { league = l; render(); }); tabs.appendChild(c); }
    grid.innerHTML = '';
    for (const t of TEAMS.filter((t) => league === 'All' || t.league === league)) {
      if (t.id === exclude) continue;
      grid.appendChild(teamCard(t, t.id === selectedId, () => { selectedId = t.id; onPick(t.id); render(); }));
    }
  };
  render();
  wrap.append(tabs, grid);
  return wrap;
}

/** `1.90×` */
export const oddsText = (odds: number) => `${odds.toFixed(2)}×`;

/** The amount to play, what it pays and the start button. The price depends on the matchup (`standing`), so call
 *  `refresh()` when the teams change. */
export function betPanel(o: { standing: () => Standing; startLabel?: string; onStart: (stake: number, standing: Standing) => void }): { el: HTMLElement; setError: (m: string) => void; setBusy: (b: boolean) => void; refresh: () => void } {
  const startLabel = o.startLabel ?? 'Kick Off';
  const p = el('div', 'panel col');
  p.appendChild(el('div', 'label', 'Your stake'));
  const stakesEl = el('div', 'stakes'); p.appendChild(stakesEl);
  const pays = el('div', 'pays-line'); p.appendChild(pays);
  const err = el('div', 'error'); p.appendChild(err);
  const start = button(startLabel, 'primary big'); start.setAttribute('data-focus', 'default');
  let busy = false;
  const render = () => {
    const amounts = rounds.amounts();
    if (!amounts.includes(state.stake)) state.stake = rounds.defaultAmount();
    stakesEl.innerHTML = '';
    for (const a of amounts) { const b = el('button', `stake${a === state.stake ? ' active' : ''}`, money(a)); b.setAttribute('data-focus', ''); b.addEventListener('click', () => { state.stake = a; state.saveTeams(); render(); }); stakesEl.appendChild(b); }
    const standing = o.standing(); const price = rounds.price(standing);
    const short = rounds.ready && state.stake > rounds.balance;
    pays.innerHTML = !price ? `<span class="muted small">Connecting to the platform…</span>`
      : `<div class="pays-main"><span class="standing ${standing}">${STANDING_LABEL[standing]}</span><span>Win pays <b>${oddsText(price.odds)}</b></span><span class="to-win">${money(winAmount(state.stake, price.odds))}</span></div>
         <div class="muted small">You are backing your side to win: about a ${Math.round(price.p * 100)}% chance at this price. A defeat pays nothing.${rounds.rtp ? ` Return to player ${(rounds.rtp * 100).toFixed(0)}%.` : ''}</div>${short ? `<div class="error">Your balance is too low for this amount.</div>` : ''}`;
    start.disabled = busy || !rounds.ready || !price || short || !amounts.length;
    start.textContent = busy ? 'Placing your stake…' : startLabel;
  };
  start.addEventListener('click', () => { if (!start.disabled) onStartGuard(); });
  const onStartGuard = () => o.onStart(state.stake, o.standing());
  p.appendChild(start);
  render();
  return { el: p, setError: (m) => { err.textContent = m; }, setBusy: (b) => { busy = b; render(); }, refresh: render };
}

const SKIN = ['#f6d3b8', '#e8b48f', '#c98b5e', '#a66a3f', '#7a4a2b', '#4b2e1b'];
export function cardMini(card: PlayerCard | null, opts: { chem?: number; slot?: string; onClick?: () => void; focus?: boolean } = {}): HTMLElement {
  const c = el('div', `card-mini ${card ? card.rarity : 'empty'}`);
  if (opts.onClick) { c.addEventListener('click', opts.onClick); c.setAttribute('data-focus', ''); c.setAttribute('role', 'button'); }
  if (!card) { c.innerHTML = `<div class="p" style="position:static">${opts.slot ?? ''}</div><div class="n">Empty</div>`; return c; }
  const team = TEAM_BY_ID[card.teamId];
  const chem = opts.chem;
  c.innerHTML = `<div class="r">${card.rating}</div><div class="p">${card.position}</div>${chem !== undefined ? `<div class="chem ${chem >= 3 ? 'full' : chem >= 1 ? 'ok' : ''}" title="chemistry"></div>` : ''}<div class="face" style="background:${SKIN[card.look.skin % 6]}"></div><div class="n">${card.shortName}</div><div class="n" style="font-size:8px;opacity:.8">${team?.short ?? ''} · ${card.nationality.slice(0, 3).toUpperCase()}</div>`;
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
  const l = input.buttonLabels(); const aim = direct ? 'aim' : 'direction';
  // (direct: the target and the curl both spring back when let go, and the strike is a second press, as a penalty)
  const strike = direct ? ', press again as he strikes it' : ', release to strike';
  return input.lastSource === 'gamepad' ? `Stick ${aim} · Right stick or ${l.switch}/${l.finesse} curl · Hold ${l.shoot} power${strike} · ${l.pass} Pass · ${l.lob} Cross`
    : input.lastSource === 'touch' ? `Drag to ${direct ? 'aim' : 'turn'} · Hold Curl to bend · Hold Shoot for power${direct ? ', tap again as he strikes it' : ''} · Pass / Cross to play it short`
    : `WASD ${aim} · Arrows or U / O curl · Hold L for power${strike} · K pass · J cross · I through`;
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
export function tacticsPanel(futsal: boolean, get: () => Tactics, set: (t: Partial<Tactics>) => void, compact = false): HTMLElement {
  const p = el('div', `tactics${compact ? ' compact' : ''}`);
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
