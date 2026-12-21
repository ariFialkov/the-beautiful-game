/** The pitch the squad screens draw cards on (Ultimate Team, and the line-up in Tactics). Positions are percentages of
 *  the pitch as seen from behind your own goal: x across (0 left touchline, 100 right), y down the pitch (0 the far
 *  goal line, 100 your own). Upright it's drawn in perspective (the far end narrower); on a short screen it lies on
 *  its side, your goal on the left. */

/** Where a point lands on the drawn pitch (in % of its box), and how much to scale what stands there. */
export function pitchAt(x: number, y: number, flat: boolean): { x: number; y: number; k: number } {
  if (flat) return { x: 7 + (100 - y) * 0.98, y: 8 + x * 0.84, k: 1 };
  const yy = 5 + y * 0.87; const w = 0.7 + 0.3 * (yy / 100);
  return { x: 50 + (x - 50) * w, y: yy, k: 0.84 + 0.16 * (yy / 100) };
}

/** The pitch markings, as an SVG that fills its box. */
export function turfSvg(flat: boolean): string {
  const L = 'fill="none" stroke="rgba(255,255,255,.5)" stroke-width="2" vector-effect="non-scaling-stroke"';
  if (flat) return `<svg class="turf" viewBox="0 0 100 100" preserveAspectRatio="none"><rect x="1.5" y="3" width="97" height="94" ${L}/><line x1="50" y1="3" x2="50" y2="97" ${L}/><ellipse cx="50" cy="50" rx="7" ry="14" ${L}/><rect x="1.5" y="24" width="13" height="52" ${L}/><rect x="85.5" y="24" width="13" height="52" ${L}/></svg>`;
  const m = (x: number, y: number) => `${(50 + (x - 50) * (0.7 + 0.3 * (y / 100))).toFixed(2)},${y}`;
  const box = (y0: number, y1: number, hw: number) => `<polygon points="${m(50 - hw, y0)} ${m(50 + hw, y0)} ${m(50 + hw, y1)} ${m(50 - hw, y1)}" ${L}/>`;
  return `<svg class="turf" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${m(0, 1)} ${m(100, 1)} ${m(100, 99)} ${m(0, 99)}" ${L}/><line x1="${m(0, 50).split(',')[0]}" y1="50" x2="${m(100, 50).split(',')[0]}" y2="50" ${L}/><ellipse cx="50" cy="50" rx="11" ry="7.5" ${L}/>${box(1, 15, 26)}${box(85, 99, 26)}${box(1, 6, 11)}${box(94, 99, 11)}</svg>`;
}

/** A formation slot (x from your own goal -1 to theirs +1, z across, right +) in the pitch's percentages. */
export function slotToPitch(x: number, z: number, futsal = false): { x: number; y: number } {
  // (futsal: five on a smaller court, so the rows are spread further apart, keeper at the foot, striker at the top)
  return futsal ? { x: 50 + z * 46, y: 95 - ((x + 0.9) / 1.3) * 84 } : { x: 50 + z * 40, y: 90 - ((x + 0.95) / 1.35) * 76 };
}
