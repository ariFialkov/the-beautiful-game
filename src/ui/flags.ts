/** Small flags, drawn as SVG from a short description (bands, crosses, a disc or a star), simplified where the real
 *  one carries arms or lettering. Used wherever a country is named: the league selector, a player's nation. */
type Spec =
  | { v: string[]; w?: number[]; mark?: Mark }  // vertical bands, left to right (with their widths if not equal)
  | { h: string[]; w?: number[]; mark?: Mark }  // horizontal bands, top to bottom
  | { cross: string; on: string; edge?: string; nordic?: boolean }
  | { saltire: string; on: string }
  | { stripes: string[]; n: number; canton: string };
type Mark = { disc?: string; star?: string; at?: [number, number]; r?: number; diamond?: string };

const F: Record<string, Spec> = {
  England: { cross: '#ce1124', on: '#ffffff' },
  Scotland: { saltire: '#ffffff', on: '#0065bd' },
  Wales: { h: ['#ffffff', '#00ab39'], mark: { disc: '#c8102e', r: 3.2 } },
  Ireland: { v: ['#169b62', '#ffffff', '#ff883e'] },
  Spain: { h: ['#aa151b', '#f1bf00', '#aa151b'], w: [1, 2, 1] },
  Italy: { v: ['#009246', '#ffffff', '#ce2b37'] },
  France: { v: ['#0055a4', '#ffffff', '#ef4135'] },
  Belgium: { v: ['#111111', '#fae042', '#ed2939'] },
  Germany: { h: ['#111111', '#dd0000', '#ffce00'] },
  Netherlands: { h: ['#ae1c28', '#ffffff', '#21468b'] },
  Portugal: { v: ['#046a38', '#da291c'], w: [2, 3], mark: { disc: '#ffe900', at: [9.6, 8], r: 2.6 } },
  Austria: { h: ['#ed2939', '#ffffff', '#ed2939'] },
  Poland: { h: ['#ffffff', '#dc143c'] },
  Serbia: { h: ['#c6363c', '#0c4076', '#ffffff'] },
  Croatia: { h: ['#ff0000', '#ffffff', '#171796'], mark: { diamond: '#ff0000', r: 2.6 } },
  Sweden: { cross: '#fecc02', on: '#006aa7', nordic: true },
  Norway: { cross: '#00205b', on: '#ba0c2f', edge: '#ffffff', nordic: true },
  Denmark: { cross: '#ffffff', on: '#c8102e', nordic: true },
  Switzerland: { cross: '#ffffff', on: '#da291c' },
  Turkey: { h: ['#e30a17'], mark: { disc: '#ffffff', at: [9, 8], r: 3.6, star: '#ffffff' } },
  USA: { stripes: ['#b22234', '#ffffff'], n: 7, canton: '#3c3b6e' },
  Mexico: { v: ['#006847', '#ffffff', '#ce1126'], mark: { disc: '#8a5a2b', r: 1.6 } },
  Brazil: { h: ['#009739'], mark: { diamond: '#fedd00', r: 6.2, disc: '#012169' } },
  Argentina: { h: ['#74acdf', '#ffffff', '#74acdf'], mark: { disc: '#f6b40e', r: 1.7 } },
  Uruguay: { h: ['#ffffff', '#0038a8', '#ffffff', '#0038a8', '#ffffff'], mark: { disc: '#fcd116', at: [4.5, 4.5], r: 2.4 } },
  Colombia: { h: ['#fcd116', '#003893', '#ce1126'], w: [2, 1, 1] },
  Ecuador: { h: ['#ffdd00', '#034ea2', '#ed1c24'], w: [2, 1, 1], mark: { disc: '#8a5a2b', r: 1.8 } },
  Japan: { h: ['#ffffff'], mark: { disc: '#bc002d', r: 4.6 } },
  'South Korea': { h: ['#ffffff'], mark: { disc: '#cd2e3a', r: 4.2, star: '#0047a0' } },
  'Saudi Arabia': { h: ['#006c35'], mark: { diamond: '#ffffff', r: 2.2 } },
  Nigeria: { v: ['#008751', '#ffffff', '#008751'] },
  Senegal: { v: ['#00853f', '#fdef42', '#e31b23'], mark: { star: '#00853f' } },
  Ghana: { h: ['#ce1126', '#fcd116', '#006b3f'], mark: { star: '#111111' } },
  'Ivory Coast': { v: ['#f77f00', '#ffffff', '#009e60'] },
  Morocco: { h: ['#c1272d'], mark: { star: '#006233', r: 4 } },
  Cameroon: { v: ['#007a5e', '#ce1126', '#fcd116'], mark: { star: '#fcd116' } },
  World: { h: ['#1557ff', '#0b2f9c'], mark: { disc: '#ffffff', r: 4.4, star: '#ff2147' } },
};
const W = 24, H = 16;
const starPath = (cx: number, cy: number, r: number) => { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const q = i % 2 ? r * 0.42 : r; d += `${i ? 'L' : 'M'}${(cx + Math.cos(a) * q).toFixed(2)} ${(cy + Math.sin(a) * q).toFixed(2)}`; } return d + 'Z'; };
function mark(m: Mark | undefined): string {
  if (!m) return ''; const [cx, cy] = m.at ?? [W / 2, H / 2]; const r = m.r ?? 3; let s = '';
  if (m.diamond) s += `<path d="M${cx} ${cy - r}L${cx + r * 1.5} ${cy}L${cx} ${cy + r}L${cx - r * 1.5} ${cy}Z" fill="${m.diamond}"/>`;
  if (m.disc) s += `<circle cx="${cx}" cy="${cy}" r="${m.diamond ? r * 0.56 : r}" fill="${m.disc}"/>`;
  // (Turkey: the crescent is the disc with a bite out of it, the star beside it; Korea: the disc in two colours)
  if (m.star && m.disc && m.at) s += `<circle cx="${cx + r * 0.28}" cy="${cy}" r="${r * 0.8}" fill="#e30a17"/><path d="${starPath(cx + r * 1.05, cy, r * 0.5)}" fill="${m.star}"/>`;
  else if (m.star && m.disc && m.disc !== '#ffffff') s += `<path d="M${cx - r} ${cy}A${r} ${r} 0 0 0 ${cx + r} ${cy}A${r / 2} ${r / 2} 0 0 0 ${cx} ${cy}A${r / 2} ${r / 2} 0 0 1 ${cx - r} ${cy}Z" fill="${m.star}"/>`;
  else if (m.star) s += `<path d="${starPath(cx, cy, m.disc ? r * 0.74 : m.r ?? 3.2)}" fill="${m.star}"/>`;
  return s;
}
function body(f: Spec): string {
  if ('v' in f || 'h' in f) {
    const cols = 'v' in f ? f.v : f.h; const w = f.w ?? cols.map(() => 1); const total = w.reduce((a, b) => a + b, 0); let at = 0; let s = '';
    cols.forEach((c, i) => { const size = (w[i] / total) * ('v' in f ? W : H); s += 'v' in f ? `<rect x="${at.toFixed(2)}" width="${(size + 0.05).toFixed(2)}" height="${H}" fill="${c}"/>` : `<rect y="${at.toFixed(2)}" width="${W}" height="${(size + 0.05).toFixed(2)}" fill="${c}"/>`; at += size; });
    return s + mark(f.mark);
  }
  if ('cross' in f) {
    const x = f.nordic ? 8.5 : W / 2; const t = f.nordic ? 3 : f.on === '#da291c' ? 3.6 : 3.2; const short = f.on === '#da291c'; // (the Swiss cross stops short of the edges)
    const bar = (c: string, k: number) => short ? `<rect x="${x - k / 2}" y="3" width="${k}" height="10" fill="${c}"/><rect x="${x - 5}" y="${H / 2 - k / 2}" width="10" height="${k}" fill="${c}"/>` : `<rect x="${x - k / 2}" width="${k}" height="${H}" fill="${c}"/><rect y="${H / 2 - k / 2}" width="${W}" height="${k}" fill="${c}"/>`;
    return `<rect width="${W}" height="${H}" fill="${f.on}"/>${f.edge ? bar(f.edge, t + 1.8) : ''}${bar(f.cross, t)}`;
  }
  if ('saltire' in f) return `<rect width="${W}" height="${H}" fill="${f.on}"/><path d="M0 0L${W} ${H}M${W} 0L0 ${H}" stroke="${f.saltire}" stroke-width="3"/>`;
  let s = `<rect width="${W}" height="${H}" fill="${f.stripes[1]}"/>`; const sh = H / f.n;
  for (let i = 0; i < f.n; i += 2) s += `<rect y="${(i * sh).toFixed(2)}" width="${W}" height="${sh.toFixed(2)}" fill="${f.stripes[0]}"/>`;
  return s + `<rect width="10.5" height="${(sh * 4).toFixed(2)}" fill="${f.canton}"/>`;
}
/** A country's flag as an inline SVG (`h` pixels tall, 3:2). A plain grey one for a country not drawn. */
export function flagSvg(country: string, h = 14): string {
  const f = F[country];
  return `<svg class="flag" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${(h * 1.5).toFixed(0)}" height="${h}" aria-label="${country}"><clipPath id="fc"><rect width="${W}" height="${H}"/></clipPath><g clip-path="url(#fc)">${f ? body(f) : `<rect width="${W}" height="${H}" fill="#6b7690"/>`}</g><rect width="${W}" height="${H}" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="0.6"/></svg>`;
}
export const hasFlag = (country: string) => country in F;
