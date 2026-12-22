import { el } from './components';
import { sheet } from '../screens/setup';

interface Credits { title: string; intro: string; items: Array<{ title: string; by: string; url?: string; license?: string; licenseUrl?: string }>; outro: string }
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (url: string, text: string) => /^https:\/\//.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text);

/** Credits and licences (Settings -> Credits): the recordings behind the crowd and the sound effects, with their
 *  authors and licences (some are CC BY, which asks for exactly this), the menu music, and the voices. Read from each
 *  sound folder's credits.json (written by its generator in tools/). */
export function openCredits(root: HTMLElement, onClose: () => void) {
  const body = el('div', 'col credits'); body.innerHTML = '<p class="muted">Loading...</p>';
  sheet(root, 'Credits', body, onClose, 'xl');
  const base = import.meta.env.BASE_URL;
  Promise.all(['crowd', 'sfx', 'music'].map((d) => fetch(`${base}${d}/credits.json`).then((r) => (r.ok ? r.json() as Promise<Credits> : null)).catch(() => null))).then((all) => {
    body.innerHTML = '';
    body.appendChild(el('p', 'muted', 'The Beautiful Game is made with the help of these people\'s work. Thank you.'));
    for (const c of all) {
      if (!c) continue;
      const sec = el('section', 'credits-sec');
      sec.innerHTML = `<h3>${esc(c.title)}</h3>${c.intro ? `<p>${esc(c.intro)}</p>` : ''}<ul>${c.items.map((i) => `<li>“${i.url ? link(i.url, i.title) : esc(i.title)}” by ${esc(i.by)}${i.license ? ` · ${i.licenseUrl ? link(i.licenseUrl, i.license) : esc(i.license)}` : ''}</li>`).join('')}</ul>${c.outro ? `<p>${esc(c.outro)}</p>` : ''}`;
      body.appendChild(sec);
    }
    const voices = el('section', 'credits-sec');
    voices.innerHTML = `<h3>Commentary</h3><p>The two commentators are voiced by ${link('https://github.com/hexgrad/kokoro', 'Kokoro')} (Apache 2.0), an open-weight text-to-speech model, in its stock voices. No real commentator's voice is copied.</p>`;
    body.appendChild(voices);
  });
}
