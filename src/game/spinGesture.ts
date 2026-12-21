/** Free-kick spin, put on with the right stick (the arrow keys; on touch, the spin pad) between the first press of
 *  shoot and the strike, FIFA 22 style:
 *
 *   - pull it down, then roll it round the right-hand side up to the top (anticlockwise): curls to the left
 *   - pull it down, then roll it round the left-hand side up to the top (clockwise): curls to the right
 *     (a quarter of the way round, to the side, puts half the curl on it)
 *   - pull it down, then straight up: topspin (it dips)
 *   - pull it up, then straight down: backspin (it rises, a little)
 *   - down, straight up, straight down again: a knuckleball (next to no spin; it wobbles, more the faster it's hit)
 *
 *  The stick is read in eight directions. A stroke is a push out of the middle and back; the gesture is the strokes
 *  in order. Moving round the rim without coming back to the middle is a roll; on the keys, pressing the sides one
 *  after another (down, right, up) counts as the same roll. */

export type SpinKind = 'none' | 'curlL' | 'curlR' | 'top' | 'back' | 'knuckle';
export interface Spin { kind: SpinKind; /** how much (0..1): for a curl, how far round it was rolled */ amount: number }

/** What a spin does to the strike: side spin for the kick solver (+ curls to the taker's right), topspin, and the
 *  knuckleball's wobble. `base` is the topspin a clean strike has with none put on. */
export function spinStrike(s: Spin, base: number): { curl: number; top: number; knuckle: number } {
  switch (s.kind) {
    case 'curlL': return { curl: -s.amount, top: base * 0.6, knuckle: 0 };
    case 'curlR': return { curl: s.amount, top: base * 0.6, knuckle: 0 };
    case 'top': return { curl: 0, top: base + 26, knuckle: 0 };
    case 'back': return { curl: 0, top: -12, knuckle: 0 };
    case 'knuckle': return { curl: 0, top: 1, knuckle: 1 };
    default: return { curl: 0, top: base, knuckle: 0 };
  }
}
export const SPIN_LABEL: Record<SpinKind, string> = { none: 'No spin', curlL: 'Curl left', curlR: 'Curl right', top: 'Topspin · dips', back: 'Backspin · rises', knuckle: 'Knuckleball' };

/** 0 right, 1 up-right, 2 up, 3 up-left, 4 left, 5 down-left, 6 down, 7 down-right (anticlockwise). */
const sectorOf = (x: number, y: number) => ((Math.round(Math.atan2(y, x) / (Math.PI / 4)) % 8) + 8) % 8;
const isDown = (s: number) => s >= 5 && s <= 7;
const isUp = (s: number) => s >= 1 && s <= 3;

export class SpinGesture {
  private strokes: number[][] = []; private cur: number[] | null = null;
  spin: Spin = { kind: 'none', amount: 0 };
  /** The directions read so far (for the HUD's trace): each stroke's sectors. */
  get trace(): number[][] { return this.strokes; }
  reset() { this.strokes = []; this.cur = null; this.spin = { kind: 'none', amount: 0 }; }
  /** One frame of the stick (x right, y up, -1..1). */
  feed(x: number, y: number) {
    const m = Math.hypot(x, y);
    if (m < 0.3) { this.cur = null; return; }
    if (m < 0.55) return; // (between the middle and the rim: nothing new)
    const s = sectorOf(x, y);
    if (!this.cur) { this.cur = [s]; this.strokes.push(this.cur); if (this.strokes.length > 6) this.strokes.shift(); }
    else if (this.cur[this.cur.length - 1] !== s) this.cur.push(s);
    this.spin = this.classify();
  }
  private classify(): Spin {
    const strokes = this.strokes; if (!strokes.length) return { kind: 'none', amount: 0 };
    // a roll: from the bottom, round one side (within a stroke, or stroke after stroke on the keys)
    const path = strokes.flat(); const start = path.findIndex(isDown);
    if (start >= 0) {
      let sweep = 0, side = false;
      for (let i = start + 1; i < path.length; i++) {
        let d = path[i] - path[i - 1]; if (d > 4) d -= 8; if (d < -4) d += 8;
        if (Math.abs(d) === 4) { sweep = 0; side = false; continue; } // (straight through the middle: not a roll)
        sweep += d; if (!isDown(path[i]) && !isUp(path[i])) side = true;
      }
      if (side && Math.abs(sweep) >= 2) return { kind: sweep > 0 ? 'curlL' : 'curlR', amount: Math.min(1, Math.abs(sweep) / 4) };
    }
    // flicks: the up and down strokes in order
    const flicks = strokes.map((st) => (st.every(isDown) ? 'D' : st.every(isUp) ? 'U' : '?')).join('');
    const tail = (p: string) => flicks.endsWith(p);
    if (tail('DUD')) return { kind: 'knuckle', amount: 1 };
    if (tail('DU')) return { kind: 'top', amount: 1 };
    if (tail('UD')) return { kind: 'back', amount: 1 };
    return { kind: 'none', amount: 0 };
  }
}
