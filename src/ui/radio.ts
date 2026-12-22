import { music } from '../app/music';
import { audio } from '../app/audio';

/** The now-playing pill, centred in the menus' top bar: an equaliser, the song over its artist, a thin bar of how far
 *  in it is, and a skip button. It shows only while the menu music is playing (not in a match or a duel, nor with
 *  the music or the sound off); the words slide over when the song changes. */
export function mountRadio(host: HTMLElement) {
  const el = document.createElement('div'); el.className = 'radio'; el.setAttribute('aria-live', 'polite');
  el.innerHTML = `<span class="radio-eq" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="radio-text"><b class="radio-title"></b><small class="radio-artist"></small></span>
    <button class="radio-skip" type="button" data-sfx="none" aria-label="Next song" title="Next song"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 5.5v13l9.5-6.5z M16.5 5.5h2.5v13h-2.5z" fill="currentColor"/></svg></button>
    <span class="radio-bar"><i></i></span>`;
  host.appendChild(el);
  const title = el.querySelector('.radio-title') as HTMLElement, artist = el.querySelector('.radio-artist') as HTMLElement;
  const text = el.querySelector('.radio-text') as HTMLElement, bar = el.querySelector('.radio-bar i') as HTMLElement;
  el.querySelector('.radio-skip')!.addEventListener('click', (e) => { e.stopPropagation(); audio.ui('card'); music.skip(); });
  let shown = '';
  const render = () => {
    const t = music.current; const on = music.audible && !!t;
    el.classList.toggle('on', on); el.classList.toggle('paused', !music.playing);
    if (t && t.id !== shown) {
      const first = !shown; shown = t.id;
      const put = () => { title.textContent = t.title; artist.textContent = t.artist; el.title = `${t.title} · ${t.artist}`; text.classList.remove('out'); };
      if (first) put(); else { text.classList.add('out'); setTimeout(put, 220); }
    }
    bar.style.transform = `scaleX(${music.progress.toFixed(4)})`;
  };
  music.onChange(render); render();
  return render;
}
