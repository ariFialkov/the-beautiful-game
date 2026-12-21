import { SPIN_LABEL, type SpinGesture, type SpinKind } from '../game/spinGesture';

/** The free-kick spin HUD: a dial that draws the strokes you've made with the right stick (the arrow keys, the touch
 *  spin pad), the spin they add up to, and the gestures, with the one you've drawn lit. Shared by the match and the
 *  Free Kick duel. */

const C = 32, R = 22;
const at = (s: number) => { const a = (s * Math.PI) / 4; return `${(C + Math.cos(a) * R).toFixed(1)} ${(C - Math.sin(a) * R).toFixed(1)}`; };
const GESTURES: Array<[SpinKind, string, string]> = [
  ['curlL', '↓→↑', 'Curl left'], ['curlR', '↓←↑', 'Curl right'], ['top', '↓↑', 'Dip'], ['back', '↑↓', 'Riser'], ['knuckle', '↓↑↓', 'Knuckle'],
];

export function spinDialHTML(): string {
  const dots = Array.from({ length: 8 }, (_, s) => { const [x, y] = at(s).split(' '); return `<circle class="dot" cx="${x}" cy="${y}" r="2.4"/>`; }).join('');
  return `<div class="spin-dial"><svg viewBox="0 0 64 64" aria-hidden="true"><circle class="rim" cx="${C}" cy="${C}" r="${R}"/><circle class="hub" cx="${C}" cy="${C}" r="3"/>${dots}<path class="trace" d=""/></svg>`
    + `<div class="spin-text"><div class="spin-label">No spin</div><div class="spin-hints">${GESTURES.map(([k, g, n]) => `<span data-k="${k}"><b>${g}</b>${n}</span>`).join('')}</div></div></div>`;
}

const painted = new WeakMap<HTMLElement, string>();
/** Bring a dial up to date (cheap when nothing has changed). */
export function paintSpinDial(root: HTMLElement, g: SpinGesture) {
  const { kind, amount } = g.spin; const key = `${kind}:${amount}:${g.trace.map((s) => s.join(',')).join('|')}`;
  if (painted.get(root) === key) return; painted.set(root, key);
  const d = g.trace.map((st) => `M${C} ${C} L${st.map(at).join(' L')}`).join(' ');
  root.querySelector('.trace')!.setAttribute('d', d);
  root.dataset.kind = kind;
  const label = root.querySelector('.spin-label') as HTMLElement;
  label.textContent = SPIN_LABEL[kind] + ((kind === 'curlL' || kind === 'curlR') && amount < 1 ? ' · half' : '');
  root.querySelectorAll<HTMLElement>('.spin-hints span').forEach((s) => s.classList.toggle('on', s.dataset.k === kind));
}

/** A round pad for a thumb (touch): where it is on the pad is the right stick, for drawing spin on a free kick. */
export function spinPad(onStick: (x: number, y: number) => void): HTMLElement {
  const pad = document.createElement('div'); pad.className = 'spin-pad'; pad.innerHTML = '<i></i><span>Spin</span>';
  const knob = pad.querySelector('i') as HTMLElement; let id: number | null = null;
  const drive = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect(); const rad = r.width * 0.4;
    let dx = (e.clientX - (r.left + r.width / 2)) / rad, dy = (e.clientY - (r.top + r.height / 2)) / rad; const l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    knob.style.transform = `translate(calc(-50% + ${dx * rad}px), calc(-50% + ${dy * rad}px))`;
    onStick(dx, -dy);
  };
  pad.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); if (id !== null) return; id = e.pointerId; pad.classList.add('on'); try { pad.setPointerCapture(e.pointerId); } catch { /* */ } drive(e); });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === id) drive(e); });
  const end = (e: PointerEvent) => { if (e.pointerId !== id) return; id = null; pad.classList.remove('on'); knob.style.transform = 'translate(-50%, -50%)'; onStick(0, 0); };
  pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  pad.addEventListener('contextmenu', (e) => e.preventDefault());
  return pad;
}
