import type { PlayerCard } from '@shared/types';
import type { Kit } from '@shared/teams';
import { el, futCard } from './components';
import { pitchAt, slotToPitch, turfSvg } from './pitch';
import { formationById } from '../game/tactics';
import { focus } from './focus';
import { audio } from '../app/audio';

export type Pick = { kind: 'slot'; i: number } | { kind: 'sub'; id: string };
/** The natural position a formation slot asks for (wing-backs are full-backs). */
const natural = (role: string) => (role === 'RWB' ? 'RB' : role === 'LWB' ? 'LB' : role);

/** The starting line-up on a pitch, each card in its slot of the formation, with the rest of the squad as subs
 *  underneath. Tap a card and then another to swap them (two starters change places; a sub comes on for a starter),
 *  or drag one onto another with the mouse. A starter out of his own position has it marked in red; with a card
 *  picked, the slots that suit him pulse.
 *
 *  `get` is the line-up (a card per slot, in slot order) and `set` keeps a new one; `bench` is everyone else. */
export function lineupEditor(o: {
  futsal: boolean; formation: () => string; get: () => PlayerCard[]; set: (cards: PlayerCard[]) => void; bench: () => PlayerCard[]; kit: Kit; kitKey: string; onChange?: () => void;
  /** Where each slot is (in a match: where each player is playing); the formation's slots if left out. */
  slots?: () => Array<{ role: string; x: number; z: number }>;
  /** Makes a swap itself (in a match: a change of places, or a substitution asked for) and says why not if it can't. */
  onSwap?: (a: Pick, b: Pick) => string | null | void;
  /** Adds to a card once it's drawn (in a match: his energy, a substitution waiting). */
  decorate?: (card: HTMLElement, c: PlayerCard, at: Pick) => void;
}) {
  const root = el('div', 'lineup');
  const pitch = el('div', 'fut-pitch lu-pitch'); const subsWrap = el('div', 'lu-subs-wrap'); const subsLabel = el('div', 'label bar'); const subs = el('div', 'lu-subs');
  const hint = el('div', 'fut-hint lu-hint');
  subsWrap.append(subsLabel, subs); root.append(pitch, hint, subsWrap);
  let sel: Pick | null = null; let dragged = false;
  const flat = () => window.innerHeight < 560 && window.innerWidth > window.innerHeight;

  const cardOf = (p: Pick): PlayerCard | undefined => (p.kind === 'slot' ? o.get()[p.i] : o.bench().find((c) => c.id === p.id));
  let flash = ''; let flashT = 0;
  const swap = (a: Pick, b: Pick) => {
    if (o.onSwap) {
      if (a.kind === 'sub' && b.kind === 'sub') { sel = b; render(); return; }
      const err = o.onSwap(a, b); sel = null; if (err) { flash = err; flashT = performance.now(); audio.ui('error'); } else audio.ui('card');
      render(); o.onChange?.(); return;
    }
    const xi = o.get().slice();
    if (a.kind === 'slot' && b.kind === 'slot') { const t = xi[a.i]; xi[a.i] = xi[b.i]; xi[b.i] = t; }
    else if (a.kind === 'slot' && b.kind === 'sub') xi[a.i] = cardOf(b)!;
    else if (a.kind === 'sub' && b.kind === 'slot') xi[b.i] = cardOf(a)!;
    else { sel = b; render(); return; } // (two subs: the second is the one picked now)
    o.set(xi); audio.ui('card'); sel = null; render(); o.onChange?.();
  };
  const tap = (p: Pick) => {
    if (dragged) { dragged = false; return; }
    if (!sel) { sel = p; audio.ui('select'); render(); return; }
    const a = sel; sel = null;
    if (a.kind === p.kind && (a.kind === 'slot' ? a.i === (p as { i: number }).i : a.id === (p as { id: string }).id)) { render(); return; }
    swap(a, p);
  };
  /** Mouse: press on a card and drag it onto another (the pointer is captured, so nothing is left listening). */
  const draggable = (card: HTMLElement, p: Pick) => {
    let ghost: HTMLElement | null = null; let sx = 0, sy = 0; let down = false;
    card.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' || e.button !== 0) return; down = true; sx = e.clientX; sy = e.clientY; card.setPointerCapture(e.pointerId); });
    card.addEventListener('pointermove', (e) => {
      if (!down) return;
      if (!ghost) { if (Math.hypot(e.clientX - sx, e.clientY - sy) < 10) return; ghost = card.cloneNode(true) as HTMLElement; ghost.classList.add('drag-ghost'); ghost.classList.remove('focused', 'sel'); ghost.style.setProperty('--w', `${card.getBoundingClientRect().width}px`); document.body.appendChild(ghost); card.classList.add('dragging'); }
      ghost.style.left = `${e.clientX}px`; ghost.style.top = `${e.clientY}px`;
    });
    const end = (e: PointerEvent) => {
      if (!down) return; down = false;
      if (!ghost) return;
      ghost.remove(); ghost = null; card.classList.remove('dragging'); dragged = true; setTimeout(() => { dragged = false; }, 0);
      const at = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-lu]');
      if (!at || at === card) return;
      const q: Pick = at.dataset.lu === 'slot' ? { kind: 'slot', i: Number(at.dataset.i) } : { kind: 'sub', id: at.dataset.id! };
      sel = null; swap(p, q);
    };
    card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
  };

  const render = () => {
    const xi = o.get(); const slots = o.slots?.() ?? formationById(o.formation(), o.futsal).slots; const bench = o.bench(); const f = flat();
    const picked = sel ? cardOf(sel) : undefined;
    pitch.className = `fut-pitch lu-pitch${f ? ' flat' : ''}${o.futsal ? ' futsal' : ''}`; pitch.innerHTML = turfSvg(f);
    slots.forEach((s, i) => {
      const c = xi[i]; const q = slotToPitch(s.x, s.z, o.futsal); const p = pitchAt(q.x, q.y, f);
      const slot = el('div', 'slot'); slot.style.left = `${p.x}%`; slot.style.top = `${p.y}%`; slot.style.setProperty('--k', String(p.k)); slot.style.zIndex = String(Math.round(p.y));
      const card = futCard(c ?? null, { size: 'sm', stats: false, slot: s.role, kit: o.kit, kitKey: o.kitKey, onClick: () => tap({ kind: 'slot', i }) });
      card.dataset.lu = 'slot'; card.dataset.i = String(i);
      if (sel?.kind === 'slot' && sel.i === i) card.classList.add('sel');
      else if (picked && picked.position === natural(s.role)) card.classList.add('fits');
      if (c && c.position !== natural(s.role)) card.classList.add('oop');
      if (c) draggable(card, { kind: 'slot', i });
      if (c && o.decorate) o.decorate(card, c, { kind: 'slot', i });
      slot.append(card, el('span', 'slot-pos', s.role)); pitch.appendChild(slot);
    });
    subsLabel.textContent = `Subs · ${bench.length}`; subs.innerHTML = '';
    for (const c of bench) {
      const card = futCard(c, { size: 'sm', stats: false, kit: o.kit, kitKey: o.kitKey, onClick: () => tap({ kind: 'sub', id: c.id }) });
      card.dataset.lu = 'sub'; card.dataset.id = c.id; if (sel?.kind === 'sub' && sel.id === c.id) card.classList.add('sel');
      draggable(card, { kind: 'sub', id: c.id }); o.decorate?.(card, c, { kind: 'sub', id: c.id }); subs.appendChild(card);
    }
    subsWrap.classList.toggle('hidden', !bench.length);
    const flashing = flash && performance.now() - flashT < 3500;
    hint.textContent = flashing ? flash : picked ? `${picked.name} · ${picked.position} ${picked.rating}: now pick who he swaps with` : bench.length ? 'Tap two players to swap them, or drag one onto another · a sub comes on for the starter he lands on' : 'Tap two players to swap their positions, or drag one onto another';
    hint.classList.toggle('on', !!picked); hint.classList.toggle('warn', !!flashing);
    size(); focus.ensure();
  };
  /** Cards sized to the pitch (a short pitch, smaller cards). */
  const size = () => {
    const r = pitch.getBoundingClientRect(); if (!r.height) { requestAnimationFrame(size); return; }
    const n = o.futsal ? 5.4 : 6.1;
    const w = flat() ? Math.max(36, Math.min(60, r.height / 5.2, r.width / (o.futsal ? 7 : 11))) : Math.max(42, Math.min(o.futsal ? 92 : 84, r.height / n, r.width / (o.futsal ? 5 : 7.4)));
    pitch.style.setProperty('--cw', `${w.toFixed(1)}px`);
  };
  /** Back on the pad or keys: drop the picked card first. */
  const cancel = () => { if (!sel) return false; sel = null; render(); return true; };
  window.addEventListener('resize', size);
  const dispose = () => window.removeEventListener('resize', size);
  render();
  return { el: root, render, cancel, dispose };
}
