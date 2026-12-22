import type { Screen } from '../app/router';
import { app } from '../main';
import { el, button, walletBadge } from '../ui/components';
import { crestSvg } from '../ui/crest';
import { focus } from '../ui/focus';
import { Match } from '../game/match';
import { PITCH_11, PITCH_FUTSAL } from '../game/pitch';
import { SURFACES, type SurfaceId } from '../game/surface';
import { MatchView } from '../render/matchView';
import { TEAM_BY_ID, playerById, type Team } from '@shared/teams';
import { dayKey, HIGHLIGHTS, type Replay } from '@shared/highlights';
import { highlights, type HighlightItem } from '../app/highlights';
import { CrowdSound } from '../app/crowdSound';
import { music } from '../app/music';
import { audio } from '../app/audio';
import { debug } from '../app/platform';
import { sheet } from './setup';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The two sides of a highlight, as the reel names them (from the game's own lists: nothing a player typed). */
function sides(it: HighlightItem): [{ team: Team; name: string; short: string }, { team: Team; name: string; short: string }] | null {
  const h = TEAM_BY_ID[it.info.teams[0]], a = TEAM_BY_ID[it.info.teams[1]]; if (!h || !a) return null;
  const fut = it.info.mode === 'fut';
  return [{ team: h, name: fut ? 'Ultimate Team' : h.name, short: fut ? 'UT' : h.short }, { team: a, name: fut ? 'Rival UT' : a.name, short: fut ? 'RIV' : a.short }];
}

/** A match set up as the highlight's was (its two teams, kits, players and the conditions), to play its tape on. */
function matchFor(r: Replay): Match | null {
  const m = r.meta; const h = TEAM_BY_ID[m.teams[0]], a = TEAM_BY_ID[m.teams[1]]; if (!h || !a) return null;
  const cards = [0, 1].map((t) => m.players.filter((p) => p[0] === t).map((p) => playerById(p[1])));
  if (cards.some((c) => !c.length || c.some((x) => !x))) return null;
  const futsal = m.mode === 'futsal'; const surface = (m.surface in SURFACES ? m.surface : futsal ? 'court' : 'dry') as SurfaceId;
  const kit = (t: Team, k: 'h' | 'a') => (k === 'h' ? t.home : t.away);
  return new Match({ pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: m.mode, humanTeam: null, script: null, durationSec: 600, clockMinutes: 90, surface,
    teams: [{ team: h, players: cards[0] as any, ordered: true, kit: kit(h, m.kits[0]), kitKey: `${h.id}:${m.kits[0]}`, name: h.name, short: h.short },
      { team: a, players: cards[1] as any, ordered: true, kit: kit(a, m.kits[1]), kitKey: `${a.id}:${m.kits[1]}`, name: a.name, short: a.short }] });
}

/**
 * Highlights of the day: the three best goals players have submitted from their replays, shown as a TV highlights
 * reel. An opening sting, then a countdown from No. 3 to No. 1: a title card for each (what kind of goal, the scorer,
 * the teams, the score and minute, how the algorithm rated it, who sent it in), then the goal itself on the game's
 * replay cameras with a caption along the bottom and the crowd going up as it goes in. The three are the algorithm's
 * (shared/highlights.ts scores every submission) unless the dev has picked them (manual mode, from this screen with
 * ?debug).
 */
export class HighlightsScreen implements Screen {
  private root!: HTMLElement; private ui!: HTMLElement; private gone = false; private run = 0;
  private view: MatchView | null = null; private crowd: CrowdSound | null = null;
  private skip: (() => void) | null = null;

  mount(root: HTMLElement) {
    this.root = root; music.setVolume(0.45); document.body.classList.add('reel-on');
    const ui = el('div', 'screen hl-reel'); this.ui = ui;
    ui.innerHTML = `<div class="hl-bg"><i></i><i></i><i></i></div><div class="hl-stage"></div>
      <div class="hl-lower"><span class="hl-rank"></span><div><b></b><small></small></div><span class="hl-rate"></span></div>
      <div class="hl-bug"><b>HIGHLIGHTS</b><span>OF THE DAY</span></div>`;
    const top = el('div', 'topbar hl-top');
    top.appendChild(button('Back', 'small back', () => app.router.back()));
    top.appendChild(el('div', 'spacer'));
    if (debug) top.appendChild(button('Choose the reel', 'small hl-dev', () => this.devSheet()));
    top.appendChild(walletBadge());
    ui.appendChild(top);
    const sk = button('Skip ›', 'small hl-skip', () => this.skip?.()); ui.appendChild(sk);
    root.appendChild(ui);
    focus.setRoot(ui); focus.onBack = () => app.router.back();
    app.stage.setScene(null, null);
    CrowdSound.load([]).then((c) => { if (this.gone) { c?.stop(); return; } this.crowd = c; c?.setLevel(0, 0.1); });
    void this.start();
  }

  private card(html: string, cls = '') {
    const st = this.ui.querySelector('.hl-stage') as HTMLElement; st.className = `hl-stage show ${cls}`; st.innerHTML = html;
    this.ui.classList.add('carding'); this.ui.classList.remove('rolling');
  }
  private hideCard() { const st = this.ui.querySelector('.hl-stage') as HTMLElement; st.classList.remove('show'); this.ui.classList.remove('carding'); }
  /** A pause the Skip button can cut short. */
  private hold(ms: number) { return new Promise<void>((r) => { const t = setTimeout(() => { this.skip = null; r(); }, ms); this.skip = () => { clearTimeout(t); this.skip = null; r(); }; }); }

  private async start() {
    const run = ++this.run; this.ui.classList.remove('ended');
    this.card('<div class="hl-load"><i></i><span>Loading the highlights...</span></div>');
    let top; try { top = await highlights.top(); } catch { top = null; }
    if (this.gone || run !== this.run) return;
    const items = (top?.items ?? []).filter((it) => sides(it)).slice(0, HIGHLIGHTS.reel);
    if (!top) { this.empty('The highlights can\'t be reached just now.', 'Check your connection and try again.'); return; }
    if (!items.length) { this.empty('No highlights yet today.', 'Score a goal, then press <b>★ Submit highlight</b> on its replay. The best three of the day make the reel.'); return; }
    // the sting
    const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    this.card(`<div class="hl-sting"><i></i><i></i><h1><span>Highlights</span><em>of the day</em></h1><p>${esc(date)}</p>
      <small>${top.mode === 'manual' ? 'Top 3 · the editor\'s picks' : 'Top 3 · rated by the algorithm'}${highlights.shared ? '' : ' · from this device'}</small></div>`, 'sting');
    audio.ui('whoosh'); await this.hold(2600);
    for (let i = items.length - 1; i >= 0; i--) { if (this.gone || run !== this.run) return; await this.play(items[i], i + 1, run); }
    if (this.gone || run !== this.run) return;
    this.end(items.length);
  }

  private async play(it: HighlightItem, rank: number, run: number) {
    const s = sides(it)!; const scorer = it.info.scorer ? playerById(it.info.scorer) : null;
    const [h, a] = s; const [hs, as] = it.info.score;
    const caption = `${scorer ? esc(scorer.name) : 'Goal'}`;
    const fixture = `${esc(h.name)} ${hs}–${as} ${esc(a.name)} · ${it.info.minute}'`;
    this.card(`<div class="hl-number"><div class="hl-num">${rank}</div><div class="hl-what"><small>No. ${rank}</small><h2>${esc(it.label || 'Goal')}</h2>
      <h3>${caption}</h3><p>${crestSvg(h.team, 26)}<span>${esc(h.short)}</span><em>${hs}–${as}</em><span>${esc(a.short)}</span>${crestSvg(a.team, 26)}<span class="min">${it.info.minute}'</span></p>
      <footer><span class="hl-score">Rated <b>${it.score}</b></span><span>Submitted by ${esc(it.handle || 'a player')}</span></footer></div></div>`, 'number');
    audio.ui('card');
    // (the tape loads and its match is built while the card is up)
    let replay: Replay | null = null;
    const [r] = await Promise.all([highlights.replay(it).catch(() => null), this.hold(2800)]); replay = r;
    if (this.gone || run !== this.run) return;
    const match = replay ? matchFor(replay) : null;
    if (!replay || !match) { await this.hold(400); return; }
    this.view?.dispose(); app.stage.setScene(null, null);
    const view = new MatchView(app.stage, match, (it.id.charCodeAt(0) & 1) === 1); this.view = view;
    const lower = this.ui.querySelector('.hl-lower') as HTMLElement;
    (lower.querySelector('.hl-rank') as HTMLElement).textContent = String(rank);
    (lower.querySelector('b') as HTMLElement).innerHTML = caption;
    (lower.querySelector('small') as HTMLElement).innerHTML = `${fixture} · ${esc(it.label)}`;
    (lower.querySelector('.hl-rate') as HTMLElement).innerHTML = `<small>Rated</small>${it.score}`;
    let roared = false;
    await new Promise<void>((done) => {
      view.playClip(replay!.frames, replay!.meta.players, replay!.meta.goalFrame, () => { this.skip = null; done(); });
      this.skip = () => view.endReplay();
      app.stage.setScene(view.scene, (dt, t) => {
        view.frame(dt, t);
        const p = view.replayProgress; if (p?.scored && !roared) { roared = true; this.crowd?.shot('goal', 0.9, 0, { minGap: 0 }); this.crowd?.setBeds(0.6, 0.8, 0, 0.3); }
      });
      this.hideCard(); this.ui.classList.add('rolling'); audio.ui('whoosh');
      this.crowd?.setLevel(1, 0.6); this.crowd?.setBeds(0.7, 0.15, 0, 0.6);
    });
    this.ui.classList.remove('rolling'); this.crowd?.setLevel(0, 0.8);
  }

  private async end(n: number) {
    this.view?.dispose(); this.view = null; app.stage.setScene(null, null);
    let left = ''; try { const q = await highlights.quota(); left = `You have ${q.remaining} of ${q.limit} submissions left today.`; } catch { /* */ }
    if (this.gone) return;
    this.card(`<div class="hl-end"><h2>${n === 1 ? 'That\'s the highlight of the day' : `That's the top ${n}`}</h2><p>Scored a better one? Press <b>★ Submit highlight</b> on a goal's replay.</p><small>${left}</small></div>`, 'end');
    this.ui.classList.add('ended');
    const row = el('div', 'hl-end-btns'); row.append(button('Watch again', 'primary', () => { row.remove(); void this.start(); }), button('Back', '', () => app.router.back()));
    (this.ui.querySelector('.hl-end') as HTMLElement).appendChild(row); focus.setRoot(this.ui); focus.ensure();
  }
  private empty(title: string, body: string) {
    this.card(`<div class="hl-end"><h2>${title}</h2><p>${body}</p></div>`, 'end');
    const row = el('div', 'hl-end-btns'); row.append(button('Back', 'primary', () => app.router.back()));
    (this.ui.querySelector('.hl-end') as HTMLElement).appendChild(row); focus.setRoot(this.ui); focus.ensure();
  }

  /** The dev's manual mode: today's submissions by score; tick up to three to make the reel, or go back to the
   *  algorithm's. On the shared server this needs the admin key (kept on this device only). */
  private devSheet() {
    const body = el('div', 'col hl-devsheet');
    const close = sheet(this.root, 'Choose the reel', body, () => { focus.setRoot(this.ui); focus.onBack = () => app.router.back(); }, true);
    const paint = async () => {
      body.innerHTML = '';
      if (highlights.shared) {
        const k = el('div', 'row hl-key'); const inp = document.createElement('input'); inp.type = 'password'; inp.placeholder = 'Admin key (from the highlights server)'; inp.value = highlights.adminKey; inp.autocomplete = 'off';
        k.append(inp, button('Use key', 'small', () => { highlights.adminKey = inp.value.trim(); void paint(); })); body.appendChild(k);
      }
      if (highlights.shared && !highlights.adminKey) { body.appendChild(el('p', 'muted', 'Enter the admin key to choose the reel.')); return; }
      let list; try { list = await highlights.list(dayKey()); } catch (e: any) { body.appendChild(el('p', 'muted', e?.status === 401 ? 'That key isn\'t right (or none is set).' : 'Couldn\'t load today\'s submissions.')); return; }
      body.appendChild(el('p', 'muted', `${list.items.length} submitted today · ${list.picks ? 'manual: your picks are on the reel' : 'automatic: the top 3 by rating'}. Tick up to three, in the order they should count down to No. 1.`));
      const chosen: string[] = [...(list.picks ?? [])];
      const rows = el('div', 'col hl-rows'); body.appendChild(rows);
      const draw = () => {
        rows.innerHTML = '';
        for (const it of list.items) {
          const s = sides(it); const sc = it.info.scorer ? playerById(it.info.scorer) : null; const at = chosen.indexOf(it.id);
          const b = el('button', `hl-row${at >= 0 ? ' on' : ''}`); b.setAttribute('data-focus', '');
          b.innerHTML = `<i>${at >= 0 ? at + 1 : ''}</i><b>${it.score}</b><span>${esc(it.label)} · ${esc(sc?.shortName ?? 'Goal')}</span><small>${s ? `${esc(s[0].short)} ${it.info.score[0]}–${it.info.score[1]} ${esc(s[1].short)} · ${it.info.minute}'` : ''} · ${esc(it.handle)}</small>`;
          b.addEventListener('click', () => { if (at >= 0) chosen.splice(at, 1); else if (chosen.length < HIGHLIGHTS.reel) chosen.push(it.id); draw(); });
          rows.appendChild(b);
        }
        if (!list.items.length) rows.appendChild(el('p', 'muted', 'Nothing submitted yet today.'));
      };
      draw();
      const go = el('div', 'row');
      go.append(button('Use my picks', 'primary', async () => { if (!chosen.length) return; try { await highlights.setPicks(chosen); close(); void this.start(); } catch { audio.ui('error'); } }),
        button('Back to automatic', '', async () => { try { await highlights.setPicks(null); close(); void this.start(); } catch { audio.ui('error'); } }));
      body.appendChild(go); focus.setRoot(body.closest('.card') as HTMLElement); focus.ensure();
    };
    void paint();
  }

  unmount() {
    this.gone = true; this.run++; this.skip = null; music.setVolume(1); document.body.classList.remove('reel-on');
    this.crowd?.stop(); this.crowd = null; app.stage.setScene(null, null); this.view?.dispose(); this.view = null; focus.onBack = null;
  }
}
