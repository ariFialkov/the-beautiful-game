import type { Screen } from '../app/router';
import type { FutClub, PlayerCard, PackType } from '@shared/types';
import { app } from '../main';
import { state, fmt } from '../app/state';
import { rounds, club as theClub, testOutcome } from '../app/platform';
import { PACKS, PACK_CONTENTS, MAX_UNOPENED, DUPLICATE_COINS, squadAverage } from '@shared/club';
import { scriptFor, standingFor, botStrengthFor, type Standing } from '@shared/pickone';
import { audio } from '../app/audio';
import { el, button, topbar, betPanel, futCard } from '../ui/components';
import { Showcase } from '../render/showcase';
import { playerById, TEAM_BY_ID, type Kit } from '@shared/teams';
import { crestSvg } from '../ui/crest';
import { chemistry, SLOTS_433, LINKS, linkStrength, positionFit, autoPlace, type Slot } from '../fut/chemistry';
import { focus } from '../ui/focus';
import { resolveSurface, conditionsPanel, sheet } from './setup';

export const FUT_HOME_KIT: Kit = { primary: '#0d1a52', secondary: '#ff2147', shorts: '#0d1a52', socks: '#ff2147', pattern: 'sash' };
export const FUT_AWAY_KIT: Kit = { primary: '#f2f4f7', secondary: '#111111', shorts: '#111111', socks: '#f2f4f7', pattern: 'chevron' };

const PACK_BLURB: Record<PackType, string> = { bronze: '3 players · up to 72', silver: '4 players · 64 to 80', gold: '5 players · 74 to 92', elite: '5 players · 80 and up' };
const packArt = (t: PackType) => `<span class="pack-art ${t}"><i></i><b>${t}</b><em>${PACK_CONTENTS[t].length} players</em></span>`;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Pick = { kind: 'slot'; id: string } | { kind: 'sub'; id: string };

/** Ultimate Team: your XI on the pitch (each card in its position, chemistry lines between them), the subs down the
 *  side, your unopened packs along the bottom, and the match against a rival squad.
 *
 *  Opening a pack is the show: it charges, bursts and deals its cards, best last; each card then goes where it belongs
 *  (the slot where it improves your XI, whoever it replaces moving on or to the subs), and you can move anyone
 *  afterwards: tap one card and then another to swap them, or drag with a mouse. */
export class FutScreen implements Screen {
  private club!: FutClub;
  private cards = new Map<string, PlayerCard>();
  private root!: HTMLElement; private screen!: HTMLElement;
  private meter!: HTMLElement; private pitch!: HTMLElement; private subs!: HTMLElement; private tray!: HTMLElement; private hint!: HTMLElement;
  private sel: Pick | null = null;
  private horizontal = false;
  private saveTimer = 0;
  private rival: PlayerCard[] | null = null;
  private off: (() => void) | null = null;
  private refreshBet: () => void = () => {};
  private onResize = () => { const h = this.isHorizontal(); if (h !== this.horizontal) { this.horizontal = h; this.render(); } else this.sizeCards(); };
  private opening = false; private gone = false;
  private shownRating = -1;

  mount(root: HTMLElement) {
    this.root = root; this.club = theClub().club; this.index();
    const sc = new Showcase(app.stage, '#ff2147'); sc.setPlayers([]);
    app.stage.setScene(sc.scene, (dt, t) => sc.frame(dt, t, 0.7));
    const screen = el('div', 'screen screen-dim fut'); this.screen = screen;
    const back = () => app.router.go('home');
    screen.appendChild(topbar('Ultimate Team', back, 'Squad'));
    const main = el('div', 'fut-main');
    this.meter = el('div', 'fut-meter'); this.pitch = el('div', 'fut-pitch'); this.hint = el('div', 'fut-hint');
    const left = el('div', 'fut-left'); left.append(this.pitch, this.hint);
    const right = el('div', 'fut-right'); this.subs = el('div', 'fut-subs'); right.append(this.meter, el('div', 'label bar subs-label', 'Subs'), this.subs);
    main.append(left, right);
    this.tray = el('div', 'fut-tray');
    const weather = button('Weather', 'small', () => sheet(root, 'Match settings', conditionsPanel(), () => this.restoreFocus()));
    const bar = screen.querySelector('.topbar')!; bar.insertBefore(weather, bar.querySelector('.wallet'));
    const bet = betPanel({
      standing: () => this.standing(), startLabel: 'Play match',
      blocked: () => { const n = SLOTS_433.filter((s) => !this.club.squad[s.id]).length; return n ? `${n} empty slot${n > 1 ? 's' : ''}: fill your XI first.` : ''; },
      onStart: async (stake, st) => {
        bet.setError(''); bet.setBusy(true);
        try {
          this.save();
          const squad = SLOTS_433.map((s) => this.cards.get(this.club.squad[s.id]!)!); const rival = this.rivalSquad();
          const mine = squadAverage(squad), theirs = squadAverage(rival); const chem = chemistry(this.club.squad, this.cards);
          const best = squad.slice().sort((a, b) => b.rating - a.rating)[0]; const oppBest = rival.slice().sort((a, b) => b.rating - a.rating)[0];
          const round = await rounds.play('fut', stake, st, testOutcome(st));
          const script = scriptFor('fut', { roundId: round.roundId, hit: round.hit, odds: round.price.odds }, botStrengthFor(mine, theirs));
          this.rival = null;
          app.router.go('match', { mode: 'fut', round, script, homeTeamId: best.teamId, awayTeamId: oppBest.teamId === best.teamId ? Object.keys(TEAM_BY_ID).find((k) => k !== best.teamId) : oppBest.teamId, homeSquad: squad, awaySquad: rival, clubName: this.club.clubName, homeKit: FUT_HOME_KIT, awayKit: FUT_AWAY_KIT, chemistry: chem.team, surface: resolveSurface(false) });
        } catch (e: any) { bet.setError(e.message ?? 'Could not start'); bet.setBusy(false); }
      },
    });
    this.refreshBet = bet.refresh;
    const bottom = el('div', 'fut-bottom'); bottom.append(this.tray, bet.el);
    screen.append(main, bottom);
    root.appendChild(screen);
    this.horizontal = this.isHorizontal();
    this.render(); this.restoreFocus();
    window.addEventListener('resize', this.onResize);
    let was = rounds.status; this.off = state.subscribe(() => { if (rounds.status !== was) { was = rounds.status; this.refreshBet(); } });
    this.dragSetup();
  }
  private restoreFocus() { focus.setRoot(this.screen); focus.onBack = () => { if (this.sel) { this.sel = null; this.render(); } else app.router.go('home'); }; }
  private isHorizontal() { return window.innerHeight < 560 && window.innerWidth > window.innerHeight; }
  private index() { this.cards.clear(); for (const id of this.club.cards) { const c = playerById(id); if (c) this.cards.set(id, c); } }
  private rivalSquad(): PlayerCard[] { return this.rival ?? (this.rival = theClub().opponentSquad(String(Date.now()))); }
  private standing(): Standing {
    const mine = SLOTS_433.map((s) => this.club.squad[s.id]).filter((x): x is string => !!x).map((id) => this.cards.get(id)!).filter(Boolean);
    return standingFor(squadAverage(mine), squadAverage(this.rivalSquad()));
  }
  private benched(): PlayerCard[] { const inXI = new Set(Object.values(this.club.squad)); return Array.from(this.cards.values()).filter((c) => !inXI.has(c.id)).sort((a, b) => b.rating - a.rating); }

  /* ------------------------------ drawing ------------------------------ */
  /** Where a slot sits on the pitch (in % of it). Upright, the far end is drawn narrower, as you'd see it from behind
   *  your goal; on a short screen the pitch lies on its side (your goal on the left). */
  private at(s: Slot): { x: number; y: number; k: number } {
    if (this.horizontal) return { x: 7 + (100 - s.y) * 0.98, y: 8 + s.x * 0.84, k: 1 };
    const y = 5 + s.y * 0.87; const w = 0.7 + 0.3 * (y / 100);
    return { x: 50 + (s.x - 50) * w, y, k: 0.84 + 0.16 * (y / 100) };
  }
  private turf(): string {
    const L = 'fill="none" stroke="rgba(255,255,255,.5)" stroke-width="2" vector-effect="non-scaling-stroke"';
    if (this.horizontal) return `<svg class="turf" viewBox="0 0 100 100" preserveAspectRatio="none"><rect x="1.5" y="3" width="97" height="94" ${L}/><line x1="50" y1="3" x2="50" y2="97" ${L}/><ellipse cx="50" cy="50" rx="7" ry="14" ${L}/><rect x="1.5" y="24" width="13" height="52" ${L}/><rect x="85.5" y="24" width="13" height="52" ${L}/></svg>`;
    const m = (x: number, y: number) => `${(50 + (x - 50) * (0.7 + 0.3 * (y / 100))).toFixed(2)},${y}`;
    const box = (y0: number, y1: number, hw: number) => `<polygon points="${m(50 - hw, y0)} ${m(50 + hw, y0)} ${m(50 + hw, y1)} ${m(50 - hw, y1)}" ${L}/>`;
    return `<svg class="turf" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${m(0, 1)} ${m(100, 1)} ${m(100, 99)} ${m(0, 99)}" ${L}/><line x1="${m(0, 50).split(',')[0]}" y1="50" x2="${m(100, 50).split(',')[0]}" y2="50" ${L}/><ellipse cx="50" cy="50" rx="11" ry="7.5" ${L}/>${box(1, 15, 26)}${box(85, 99, 26)}${box(1, 6, 11)}${box(94, 99, 11)}</svg>`;
  }
  private render() {
    const before = this.rects();
    const club = this.club; const chem = chemistry(club.squad, this.cards);
    // the meter: club, squad rating, chemistry, coins
    const up = this.shownRating >= 0 && chem.rating > this.shownRating, down = this.shownRating >= 0 && chem.rating < this.shownRating;
    this.meter.innerHTML = `<button class="club-name" data-focus title="Rename your club">${club.clubName}</button>
      <div class="m-block m-rating${up ? ' up' : down ? ' down' : ''}"><b>${chem.rating}</b><span>Squad rating${up ? ` <em>▲ ${chem.rating - this.shownRating}</em>` : down ? ` <em class="dn">▼ ${this.shownRating - chem.rating}</em>` : ''}</span></div>
      <div class="m-block chem"><b>${chem.team}</b><span>Chemistry</span><i><em style="width:${chem.team}%"></em></i></div>
      <div class="m-block coins"><b>${fmt(theClub().coins)}</b><span>Club coins</span></div>`;
    this.shownRating = chem.rating;
    (this.meter.querySelector('.club-name') as HTMLElement).addEventListener('click', () => this.rename());
    // the pitch: lines first, then a card per slot
    const pitch = this.pitch; pitch.className = `fut-pitch${this.horizontal ? ' flat' : ''}`; pitch.innerHTML = this.turf();
    const pos = new Map(SLOTS_433.map((s) => [s.id, this.at(s)]));
    const lines = LINKS.map(([a, b]) => {
      const ca = club.squad[a] ? this.cards.get(club.squad[a]!) : undefined, cb = club.squad[b] ? this.cards.get(club.squad[b]!) : undefined;
      const p = pos.get(a)!, q = pos.get(b)!; const cls = ca && cb ? ['none', 'ok', 'full'][linkStrength(ca, cb)] : 'empty';
      return `<line class="${cls}" x1="${p.x.toFixed(2)}" y1="${p.y.toFixed(2)}" x2="${q.x.toFixed(2)}" y2="${q.y.toFixed(2)}" vector-effect="non-scaling-stroke"/>`;
    }).join('');
    pitch.insertAdjacentHTML('beforeend', `<svg class="links" viewBox="0 0 100 100" preserveAspectRatio="none">${lines}</svg>`);
    const picked = this.sel ? this.cards.get(this.sel.kind === 'slot' ? club.squad[this.sel.id] ?? '' : this.sel.id) : undefined;
    for (const s of SLOTS_433) {
      const id = club.squad[s.id]; const card = id ? this.cards.get(id) ?? null : null; const p = pos.get(s.id)!;
      const slot = el('div', 'slot'); slot.dataset.slot = s.id; slot.style.left = `${p.x}%`; slot.style.top = `${p.y}%`; slot.style.setProperty('--k', String(p.k)); slot.style.zIndex = String(Math.round(p.y));
      const fc = futCard(card, { size: 'sm', chem: card ? chem.slots[s.id] : undefined, slot: s.pos, stats: false, onClick: () => this.tap({ kind: 'slot', id: s.id }) });
      if (this.sel?.kind === 'slot' && this.sel.id === s.id) fc.classList.add('sel');
      else if (picked && positionFit(s.pos, picked.position) >= 1.5) fc.classList.add('fits');
      if (card && positionFit(s.pos, card.position) < 1.5) fc.classList.add('oop'); // (out of position)
      slot.append(fc, el('span', 'slot-pos', s.pos)); pitch.appendChild(slot);
    }
    // the subs: everyone you own who isn't in the XI
    const bench = this.benched(); this.subs.innerHTML = '';
    (this.subs.previousElementSibling as HTMLElement).textContent = `Subs · ${bench.length}`; // (the label above the list)
    for (const c of bench) { const fc = futCard(c, { size: 'sm', stats: false, onClick: () => this.tap({ kind: 'sub', id: c.id }) }); fc.dataset.sub = c.id; if (this.sel?.kind === 'sub' && this.sel.id === c.id) fc.classList.add('sel'); this.subs.appendChild(fc); }
    if (!bench.length) this.subs.appendChild(el('div', 'small muted subs-empty', 'Everyone you own is in the XI. Open a pack to add to your club.'));
    this.hint.textContent = picked ? `${picked.name} · ${picked.position} ${picked.rating}: now tap who he swaps with (Back to cancel)` : 'Tap a card, then another, to swap them · every card you open goes to its best spot by itself';
    this.hint.classList.toggle('on', !!picked);
    this.renderTray();
    this.sizeCards(); this.flip(before);
    this.refreshBet(); focus.ensure();
  }
  private renderTray() {
    const packs = theClub().packs; const tray = this.tray; tray.innerHTML = '';
    tray.appendChild(el('div', 'tray-label', `<b>${packs.length}</b><span>Unopened<br/>pack${packs.length === 1 ? '' : 's'}</span>`));
    const row = el('div', 'tray-row');
    packs.forEach((t, i) => {
      const b = el('button', `pack-btn ${t}`, `${packArt(t)}<span class="pack-open-tag">Open</span>`); b.setAttribute('data-focus', i === 0 ? 'default' : ''); b.setAttribute('aria-label', `Open ${PACKS[t].label}`);
      b.style.setProperty('--i', String(i)); b.addEventListener('click', () => { void this.openPack(i, b); }); row.appendChild(b);
    });
    if (!packs.length) row.appendChild(el('div', 'tray-empty small muted', 'No packs waiting. Every match you finish adds one, and the store sells them for club coins.'));
    const store = el('button', 'pack-store', '<b>+</b><span>Store</span>'); store.setAttribute('data-focus', ''); store.addEventListener('click', () => this.store()); row.appendChild(store);
    tray.appendChild(row);
  }
  /** Cards on the pitch are sized to it (a short pitch gets smaller cards). */
  private sizeCards() {
    const r = this.pitch.getBoundingClientRect(); if (!r.height) return;
    const w = this.horizontal ? Math.max(38, Math.min(62, r.height / 5.4, r.width / 11)) : Math.max(44, Math.min(86, r.height / 6.1, r.width / 7.4));
    this.pitch.style.setProperty('--cw', `${w.toFixed(1)}px`);
  }
  /* (cards slide to where they've moved to, rather than jumping) */
  private rects(): Map<string, DOMRect> { const m = new Map<string, DOMRect>(); if (!this.screen) return m; for (const e of Array.from(this.screen.querySelectorAll<HTMLElement>('.fcard[data-card]'))) m.set(e.dataset.card!, e.getBoundingClientRect()); return m; }
  private flip(before: Map<string, DOMRect>) {
    if (!before.size) return;
    for (const e of Array.from(this.screen.querySelectorAll<HTMLElement>('.fcard[data-card]'))) {
      const was = before.get(e.dataset.card!); if (!was) continue; const now = e.getBoundingClientRect();
      const dx = was.left - now.left, dy = was.top - now.top; if (Math.abs(dx) + Math.abs(dy) < 2) continue;
      e.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${was.width / Math.max(1, now.width)})`, zIndex: 9 }, { transform: 'none', zIndex: 9 }], { duration: 420, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
    }
  }

  /* ------------------------------ moving cards ------------------------------ */
  private tap(p: Pick) {
    if (this.dragged) { this.dragged = false; return; }
    if (!this.sel) { if (p.kind === 'slot' && !this.club.squad[p.id]) { this.hint.textContent = 'Pick a sub first, then the empty slot'; return; } this.sel = p; audio.ui(); this.render(); return; }
    const a = this.sel; this.sel = null;
    if (a.kind !== p.kind || a.id !== p.id) this.swap(a, p);
    this.render();
  }
  private swap(a: Pick, b: Pick) {
    const sq = this.club.squad;
    if (a.kind === 'slot' && b.kind === 'slot') { const t = sq[a.id]; sq[a.id] = sq[b.id]; sq[b.id] = t; }
    else if (a.kind === 'slot' && b.kind === 'sub') sq[a.id] = b.id;
    else if (a.kind === 'sub' && b.kind === 'slot') sq[b.id] = a.id;
    else { this.sel = b; return; } // (two subs: the second is the one picked now)
    audio.ui(); this.queueSave();
  }
  /** Mouse: drag a card onto another (or onto a slot) to swap them. */
  private dragged = false;
  private dragSetup() {
    let from: Pick | null = null, ghost: HTMLElement | null = null, sx = 0, sy = 0, src: HTMLElement | null = null;
    const pickOf = (e: Element | null): Pick | null => { const s = e?.closest<HTMLElement>('[data-slot]'); if (s) return { kind: 'slot', id: s.dataset.slot! }; const b = e?.closest<HTMLElement>('[data-sub]'); return b ? { kind: 'sub', id: b.dataset.sub! } : null; };
    this.screen.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' || e.button !== 0) return; const p = pickOf(e.target as Element); if (!p || (p.kind === 'slot' && !this.club.squad[p.id])) return; from = p; sx = e.clientX; sy = e.clientY; src = (e.target as Element).closest<HTMLElement>('.fcard'); });
    window.addEventListener('pointermove', this.onMove = (e: PointerEvent) => {
      if (!from || !src) return;
      if (!ghost) { if (Math.hypot(e.clientX - sx, e.clientY - sy) < 10) return; ghost = src.cloneNode(true) as HTMLElement; ghost.classList.add('drag-ghost'); ghost.style.setProperty('--w', `${src.getBoundingClientRect().width}px`); document.body.appendChild(ghost); src.classList.add('dragging'); }
      ghost.style.left = `${e.clientX}px`; ghost.style.top = `${e.clientY}px`;
    });
    window.addEventListener('pointerup', this.onUp = (e: PointerEvent) => {
      if (ghost && from) {
        ghost.remove(); src?.classList.remove('dragging'); this.dragged = true; setTimeout(() => { this.dragged = false; }, 0);
        const to = pickOf(document.elementFromPoint(e.clientX, e.clientY));
        if (to && (to.kind !== from.kind || to.id !== from.id)) { this.sel = null; this.swap(from, to); this.sel = null; this.render(); }
      }
      from = null; ghost = null; src = null;
    });
  }
  private onMove: ((e: PointerEvent) => void) | null = null; private onUp: ((e: PointerEvent) => void) | null = null;

  /* ------------------------------ packs ------------------------------ */
  /** Open a pack: charge, burst, the cards dealt face down and turned one at a time (the best last, with a build-up
   *  if it's a big one); then each goes to its spot when it's tapped, or all at once. */
  private async openPack(i: number, btn: HTMLElement) {
    if (this.opening) return; this.opening = true; this.sel = null;
    const from = btn.getBoundingClientRect(); const ratingBefore = chemistry(this.club.squad, this.cards).rating;
    let got: ReturnType<ReturnType<typeof theClub>['openPack']>;
    try { got = theClub().openPack(i); } catch (e) { console.warn(e); this.opening = false; return; }
    this.club = theClub().club; this.index(); btn.classList.add('gone');
    const order = got.cards.map((c, k) => ({ c, fresh: got.fresh[k] })).sort((a, b) => a.c.rating - b.c.rating);
    const top = order[order.length - 1].c; const big = top.rating >= 84; const tier = top.rarity;
    const ov = el('div', `pack-open ${got.type} best-${tier}`); let skip = false; ov.addEventListener('pointerdown', () => { skip = true; });
    ov.innerHTML = `<div class="po-rays"></div><div class="po-flash"></div><div class="po-pack">${packArt(got.type)}</div><div class="po-title">${PACKS[got.type].label}</div><div class="po-walk"></div><div class="po-cards"></div><div class="po-foot"></div>`;
    this.root.appendChild(ov); focus.setRoot(ov); focus.onBack = () => { skip = true; };
    const pack = ov.querySelector('.po-pack') as HTMLElement; const now = pack.getBoundingClientRect();
    pack.animate([{ transform: `translate(${from.left + from.width / 2 - (now.left + now.width / 2)}px, ${from.top + from.height / 2 - (now.top + now.height / 2)}px) scale(${from.height / now.height})` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.1)' });
    const pause = async (ms: number) => { const t0 = performance.now(); while (!skip && !this.gone && performance.now() - t0 < ms) await wait(30); };
    audio.ui(); await pause(520);
    ov.classList.add('charge'); await pause(1150);
    ov.classList.add('burst'); audio.kick(0.9); await pause(380);
    // dealt face down
    const row = ov.querySelector('.po-cards') as HTMLElement;
    const items = order.map(({ c, fresh }, k) => {
      const it = el('div', 'po-card'); it.style.setProperty('--i', String(k));
      const front = futCard(c, { size: 'lg', stats: true }); front.classList.add('po-front');
      it.append(el('div', `po-back ${c.rarity}`, '<i></i>'), front, el('div', 'po-dest'));
      row.appendChild(it); return { it, c, fresh };
    });
    ov.classList.add('deal'); await pause(520);
    // turned over, lowest first; the best one is announced a piece at a time if it's a big pull
    const walk = ov.querySelector('.po-walk') as HTMLElement;
    for (let k = 0; k < items.length; k++) {
      const { it, c } = items[k]; const last = k === items.length - 1;
      if (last && big && !skip) {
        const t = TEAM_BY_ID[c.teamId]; ov.classList.add('walkout'); it.classList.add('tease');
        for (const html of [`<span>${c.position}</span>`, `<span>${c.nationality}</span>`, t ? `<span class="crest">${crestSvg(t, 120)}</span>` : '']) { if (!html) continue; walk.innerHTML = html; walk.classList.remove('show'); void walk.offsetWidth; walk.classList.add('show'); audio.ui(); await pause(720); }
        walk.classList.remove('show'); it.classList.remove('tease');
      }
      it.classList.add('up', c.rarity); if (last) it.classList.add('best');
      if (last && big) { ov.classList.add('boom'); audio.goal(); if (state.settings.vibration && navigator.vibrate) navigator.vibrate([40, 30, 90]); } else audio.kick(0.35 + k * 0.08);
      await pause(last ? 650 : 330);
    }
    if (this.gone) { ov.remove(); return; }
    ov.classList.add('done'); skip = false;
    // each card to its spot: tapped one at a time, or all together
    const foot = ov.querySelector('.po-foot') as HTMLElement; const left = new Set(items);
    const label = () => {
      // (where each would go, the best first, on a copy of the squad)
      const copy = { ...this.club.squad }; const where = new Map<string, string | null>();
      for (const x of Array.from(left).filter((x) => x.fresh).sort((a, b) => b.c.rating - a.c.rating)) autoPlace(copy, this.cards, x.c);
      for (const x of left) where.set(x.c.id, Object.entries(copy).find(([, id]) => id === x.c.id)?.[0] ?? null);
      for (const x of left) {
        const d = x.it.querySelector('.po-dest') as HTMLElement; const slot = where.get(x.c.id); const s = SLOTS_433.find((q) => q.id === slot);
        d.className = `po-dest ${!x.fresh ? 'dup' : s ? 'start' : 'sub'}`; d.innerHTML = !x.fresh ? `Duplicate <b>+${DUPLICATE_COINS} coins</b>` : s ? `Starts at <b>${s.pos}</b>` : 'To the <b>subs</b>';
      }
    };
    const finish = () => {
      ov.classList.add('out'); setTimeout(() => ov.remove(), 320); this.opening = false; this.queueSave();
      const after = chemistry(this.club.squad, this.cards).rating; this.shownRating = ratingBefore; this.render(); this.restoreFocus();
      if (after > ratingBefore) { this.meter.classList.remove('pulse'); void this.meter.offsetWidth; this.meter.classList.add('pulse'); }
    };
    const send = (x: (typeof items)[number]) => {
      if (!left.has(x)) return; left.delete(x);
      const moves = x.fresh ? autoPlace(this.club.squad, this.cards, x.c) : [];
      const to = moves[0]?.to ?? null; const target = to ? this.pitch.querySelector<HTMLElement>(`[data-slot="${to}"]`) : (this.subs.parentElement as HTMLElement);
      const a = x.it.getBoundingClientRect(); const b = target?.getBoundingClientRect() ?? a;
      x.it.classList.add('sent'); audio.kick(0.3);
      x.it.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${b.left + b.width / 2 - (a.left + a.width / 2)}px, ${b.top + b.height / 2 - (a.top + a.height / 2)}px) scale(${x.fresh ? 0.3 : 0.1})`, opacity: x.fresh ? 0.9 : 0 }], { duration: 430, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'forwards' });
      setTimeout(() => { x.it.style.visibility = 'hidden'; if (left.size) { this.render(); focus.setRoot(ov); focus.onBack = all; label(); } else finish(); }, 440);
    };
    const all = () => { const rest = Array.from(left).sort((a, b) => b.c.rating - a.c.rating); rest.forEach((x, k) => setTimeout(() => send(x), k * 140)); };
    for (const x of items) { x.it.setAttribute('data-focus', ''); x.it.setAttribute('role', 'button'); x.it.addEventListener('click', () => send(x)); }
    const go = button(items.some((x) => x.fresh) ? 'Send all to my squad' : 'Continue', 'primary big', all); go.setAttribute('data-focus', 'default');
    foot.append(el('div', 'po-note', 'Tap a card to send it to its best spot. You can move anyone afterwards.'), go);
    label(); focus.setRoot(ov); focus.onBack = all;
  }
  private store() {
    const body = el('div', 'col');
    const note = el('p', 'small muted', 'Packs are bought with club coins, which every finished match earns (with a pack of its own). Coins are the club\'s own currency: they are not your balance, cannot be bought or cashed out, and never change what a match pays.');
    const coins = el('div', 'label bar'); const err = el('div', 'error'); const grid = el('div', 'store-grid');
    const paint = () => {
      coins.textContent = `Club coins ${fmt(theClub().coins)}`; grid.innerHTML = '';
      for (const t of ['bronze', 'silver', 'gold', 'elite'] as PackType[]) {
        const pk = PACKS[t]; const b = el('button', `store-item ${t}`); b.setAttribute('data-focus', '');
        b.innerHTML = `${packArt(t)}<span class="si-name">${pk.label}</span><span class="si-what">${PACK_BLURB[t]}</span><span class="si-price">${fmt(pk.price)} coins</span>`;
        if (theClub().coins < pk.price || theClub().packs.length >= MAX_UNOPENED) b.disabled = true;
        b.addEventListener('click', () => { try { theClub().buyPack(t); audio.ui(); err.textContent = ''; paint(); this.renderTray(); this.render(); } catch (e: any) { err.textContent = e.message; } });
        grid.appendChild(b);
      }
    };
    paint(); body.append(coins, grid, err, note);
    sheet(this.root, 'Pack store', body, () => this.restoreFocus(), true);
  }
  private rename() {
    const body = el('div', 'col'); const input = el('input'); input.type = 'text'; input.value = this.club.clubName; input.maxLength = 24; input.placeholder = 'Club name';
    let close = () => {};
    const ok = () => { this.club.clubName = input.value.trim() || this.club.clubName; this.queueSave(); close(); };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') ok(); });
    body.append(input, button('Save name', 'primary', ok));
    close = sheet(this.root, 'Your club', body, () => { this.restoreFocus(); this.render(); });
    input.focus();
  }

  private save() { clearTimeout(this.saveTimer); try { theClub().saveSquad(this.club.squad, this.club.clubName); this.rival = null; } catch (e) { console.warn(e); } }
  private queueSave() { this.save(); }
  unmount() {
    this.gone = true; this.off?.(); this.off = null; window.removeEventListener('resize', this.onResize);
    if (this.onMove) window.removeEventListener('pointermove', this.onMove); if (this.onUp) window.removeEventListener('pointerup', this.onUp);
    document.querySelector('.drag-ghost')?.remove();
    if (this.club) this.save(); app.stage.setScene(null, null);
  }
}
