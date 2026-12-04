import type { Screen } from '../app/router';
import type { MatchScript, PlayerCard, SettleRoundResponse } from '@shared/types';
import { app } from '../main';
import { state, fmt, isTouchDevice } from '../app/state';
import { api } from '../app/api';
import { audio } from '../app/audio';
import { el, button, controllerHint, freeKickHint, cornerHint, throwHint, cycleToggle, CONTROL_OPTIONS, keyboardDiagram, tacticsPanel } from '../ui/components';
import { teamTactics } from '../game/tactics';
import { CAM_STYLES } from '../render/camera';
import { crestSvg } from '../ui/crest';
import { Match } from '../game/match';
import { PITCH_11, PITCH_FUTSAL } from '../game/pitch';
import { MatchView } from '../render/matchView';
import { TouchControls } from '../input/touch';
import { input } from '../input/input';
import { TEAM_BY_ID, rosterOf, startingXI, type Team, type Kit } from '@shared/teams';
import { CLOCK_MINUTES } from '@shared/script';
import { pickKits, type MatchParams } from './setup';
import { focus } from '../ui/focus';
import { Minimap } from '../ui/minimap';
import * as THREE from 'three';

export function futsalFive(xi: PlayerCard[]): PlayerCard[] { return [xi[0], xi[2], xi[8], xi[10], xi[9]]; }

/** The live match: HUD, controls, pause menu and the settlement screen. */
export class MatchScreen implements Screen {
  private match!: Match;
  private view!: MatchView;
  private hud!: HTMLElement;
  private touch: TouchControls | null = null;
  private root!: HTMLElement;
  private params!: MatchParams;
  private banner!: HTMLElement; private toast!: HTMLElement; private power!: HTMLElement;
  private bannerTimer = 0; private toastTimer = 0;
  private minimap!: Minimap; private mapH = -1;
  private paused = false;
  private settled: SettleRoundResponse | null = null;
  private ended = false;

  mount(root: HTMLElement, params?: Record<string, unknown>) {
    this.root = root; this.params = params as MatchParams;
    const p = this.params;
    const script = p.round.script as MatchScript;
    const futsal = p.mode === 'futsal';
    const home: Team = TEAM_BY_ID[p.homeTeamId ?? 'lon-royals'], away: Team = TEAM_BY_ID[p.awayTeamId ?? 'mad-blancos'];
    const [hk, ak] = p.homeKit && p.awayKit ? [p.homeKit, p.awayKit] : pickKits(home, away);
    const hxi = p.homeSquad ?? startingXI(rosterOf(home.id)), axi = p.awaySquad ?? startingXI(rosterOf(away.id));
    const match = new Match({
      pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: p.mode as any, humanTeam: 0, script, surface: p.surface ?? (futsal ? 'court' : 'dry'), durationSec: script.durationSec, clockMinutes: CLOCK_MINUTES[p.mode as 'kickoff' | 'futsal' | 'fut'],
      teams: [
        { team: home, players: futsal ? futsalFive(hxi) : hxi, kit: hk as Kit, kitKey: `${home.id}:${hk === home.home ? 'h' : 'a'}`, name: p.clubName ?? home.name, short: p.clubName ? p.clubName.slice(0, 3).toUpperCase() : home.short, tactics: state.tacticsFor(futsal) },
        { team: away, players: futsal ? futsalFive(axi) : axi, kit: ak as Kit, kitKey: `${away.id}:${ak === away.home ? 'h' : 'a'}`, name: p.mode === 'fut' ? 'Rival UT' : away.name, short: p.mode === 'fut' ? 'RIV' : away.short, tactics: teamTactics(away.id, away.rating, futsal) },
      ],
    });
    this.match = match;
    match.controls = { ...state.settings.controls };
    // FUT chemistry: a sharper, quicker squad (cosmetic feel only; the result is fixed by the script)
    if (p.chemistry !== undefined) match.teamSpeedBonus[0] = 0.94 + (p.chemistry / 100) * 0.1;
    this.view = new MatchView(app.stage, match, Math.random() < 0.5);
    this.view.rig.style = futsal ? state.settings.cameraFutsal : state.settings.camera;
    app.stage.setScene(this.view.scene, (dt, t) => this.frame(dt, t));
    input.menuMode = false;
    audio.unlock(); audio.startCrowd(); audio.crowdLevel(0.15);

    const hud = el('div', 'hud'); this.hud = hud;
    hud.innerHTML = `
      <div class="stake-tag">STAKE <b>${fmt(p.stake)}</b> · ${script.mode.toUpperCase()}</div>
      <div class="scoreboard"><div class="team home" style="background:${hk.primary};color:${contrast(hk.primary)}">${crestSvg(home, 22)} <span>${match.teams[0].setup.short}</span><em class="reds"></em></div><div class="score"><span class="h">0</span><span>–</span><span class="a">0</span></div><div class="team away" style="background:${ak.primary};color:${contrast(ak.primary)}"><em class="reds"></em><span>${match.teams[1].setup.short}</span> ${crestSvg(away, 22)}</div><div class="clock">00:00</div><div class="added"></div></div><div class="shootout-tally"><div class="row h"><span>${match.teams[0].setup.short}</span><i></i></div><div class="row a"><span>${match.teams[1].setup.short}</span><i></i></div></div>
      <div class="banner"></div><div class="card-pop"><i></i><div><b></b><small></small></div></div><div class="toast"></div><div class="power"><i></i></div>
      <div class="pen-panel"><b>PENALTY</b><div class="pen-timing"><span class="green"></span><i></i></div><div class="fk-curl-label">Hold shoot for power · press again as he strikes it</div></div>
      <div class="fk-panel"><b>FREE KICK</b><div class="fk-curl"><i></i></div><div class="fk-curl-label">Curl</div></div>
      <div class="controls-hint"></div>
      <div class="replay-tag"><b>REPLAY</b><span class="skip"></span></div>
      <div class="pausebtn"></div>`;
    hud.querySelector('.pausebtn')!.appendChild(button('II', 'small', () => this.togglePause()));
    this.minimap = new Minimap(match, [hk.primary, ak.primary]); hud.appendChild(this.minimap.el);
    hud.querySelector('.replay-tag')!.addEventListener('pointerdown', (e) => { e.preventDefault(); this.view.endReplay(); });
    this.banner = hud.querySelector('.banner')!; this.toast = hud.querySelector('.toast')!; this.power = hud.querySelector('.power')!;
    root.appendChild(hud);
    const showTouch = state.settings.showTouch === 'on' || (state.settings.showTouch === 'auto' && isTouchDevice());
    if (showTouch) { this.touch = new TouchControls(root); this.touch.show(true); }
    // first match on touch: the gestures, for a few seconds (a tap puts it away)
    let seenTouch = true; try { seenTouch = localStorage.getItem('tbg.touchIntro2') === '1'; } catch { /* (storage blocked) */ }
    if (showTouch && !seenTouch) {
      const g = el('div', 'touch-intro');
      g.innerHTML = `<div class="label">Touch controls</div>
        <b>Left thumb</b><span>Drag anywhere on the left to move · push into the outer ring to sprint</span>
        <b>Right thumb</b><span>Shoot · Pass · Through · Cross (defending: Tackle · Press · Switch · Slide)</span>
        <b>Slide on a button</b><span>Shoot up: chip · Shoot sideways: finesse · Through up: lofted · Pass: driven</span>
        <b>Skills</b><span>Swipe on the open right side of the screen</span>
        <div class="small muted">Tap to start</div>`;
      hud.appendChild(g); try { localStorage.setItem('tbg.touchIntro2', '1'); } catch { /* */ }
      const close = () => { g.classList.add('hide'); setTimeout(() => g.remove(), 400); };
      g.addEventListener('pointerdown', close); setTimeout(close, 10000);
    }
    const rot = el('div', 'rotate-hint in-game', `<div><h2>Rotate your device</h2><p class="muted">The Beautiful Game plays in landscape.</p></div>`); root.appendChild(rot);

    match.on((e) => {
      switch (e.type) {
        case 'goal': { this.replayDue = true; const t = match.teams[e.team]; this.showBanner(`GOAL!<small>${t.setup.name}${e.scorer ? ' · ' + e.scorer.card.name : e.ownGoal ? ' · own goal, ' + e.ownGoal.card.name : ''}</small>`, 3.2); audio.goal(); if (state.settings.vibration && navigator.vibrate) navigator.vibrate([60, 40, 120]); break; }
        case 'post': this.showToast(e.bar ? 'Off the crossbar!' : 'Off the post!'); audio.post(); break;
        case 'save': this.showToast(e.caught ? `Held by ${e.keeper.card.shortName}` : `Parried by ${e.keeper.card.shortName}!`); audio.crowdLevel(0.4); setTimeout(() => audio.crowdLevel(0.15), 1500); break;
        case 'addedTime': this.showToast(`${e.minutes} minute${e.minutes === 1 ? '' : 's'} added`); break;
        case 'extratime': this.showBanner('EXTRA TIME<small>30 minutes to settle it</small>', 2.6); audio.whistle(true); break;
        case 'shootout': this.showBanner(`PENALTIES<small>${match.teams[e.first].setup.short} to kick first</small>`, 2.6); audio.whistle(true); break;
        case 'shootoutKick': this.showToast(e.scored ? `Scored · ${e.taker.card.shortName}` : `Missed · ${e.taker.card.shortName}`); if (e.scored) audio.goal(); else audio.crowdLevel(0.4); break;
        case 'shootoutEnd': this.showBanner(`${match.teams[e.winner].setup.short} WIN ON PENALTIES<small>${e.home} – ${e.away}</small>`, 3); break;
        case 'offside': this.showToast(`Offside · ${e.agent.card.shortName}`); audio.whistle(); this.showBanner('OFFSIDE', 1.4); break;
        case 'foul':
          if (e.card) this.showCard(e.card, e.by.card.name, e.secondYellow);
          else this.showToast(e.penalty ? 'Penalty!' : `Foul by ${e.by.card.shortName}`);
          audio.whistle(); if (e.penalty) this.showBanner('PENALTY', 1.8); break;
        case 'setpiece': if (e.kind === 'freekick') { if (match.freeKick?.taker !== match.controlled) this.showToast(`Free kick · ${match.teams[e.team].setup.short}`); } else if (e.kind === 'penalty') this.showToast(`Penalty · ${match.teams[e.team].setup.short}`); break;
        case 'cornerCall': this.showToast(e.called ? `${e.agent.card.shortName} comes short` : `${e.agent.card.shortName} goes back`); break;
        case 'penaltyTiming': if (match.penalty?.taker === match.controlled) this.showToast(e.result === 'green' ? 'Green timing!' : e.result === 'good' ? 'Good timing' : 'Poor timing'); break;
        case 'kickoff':
          // after a goal: the instant replay (skippable), then the restart
          if (this.replayDue && !this.ended && this.view.startReplay(() => this.replayDone())) { this.replayDue = false; match.setPaused(true); this.hud.classList.add('replaying'); this.banner.classList.remove('show'); this.bannerTimer = 0; this.updateSkipHint(); }
          else audio.whistle();
          this.replayDue = false;
          break;
        case 'halftime': this.showBanner('HALF TIME', 2.5); audio.whistle(true); break;
        case 'overtime': this.showBanner(e.size === 3 ? 'SUDDEN DEATH · 3 v 3' : e.size === 2 ? 'SUDDEN DEATH · 2 v 2' : 'SUDDEN DEATH · 1 v 1', 2.2); audio.whistle(e.size === 3); break;
        case 'fulltime': this.showBanner('FULL TIME', 2.5); audio.whistle(true); this.onFullTime(); break;
        case 'kick': if (e.agent.isHuman || Math.random() < 0.5) audio.kick(e.kind === 'shoot' ? 0.9 : 0.4); break;
        case 'tackle': if (e.success) audio.kick(0.3); break;
        case 'out': this.showToast(e.kind === 'throw' ? (futsal ? 'Kick-in' : 'Throw-in') : e.kind === 'corner' ? 'Corner' : 'Goal kick'); break;
      }
    });
    // first match on a keyboard: the layout, for a few seconds (any action key or a click puts it away)
    let seen = true; try { seen = localStorage.getItem('tbg.kbLayout2') === '1'; } catch { /* (storage blocked) */ }
    if (!seen && !isTouchDevice()) {
      const intro = el('div', 'kb-intro'); intro.appendChild(el('div', 'label', 'Keyboard controls')); intro.appendChild(keyboardDiagram(true));
      intro.appendChild(el('div', 'small muted', 'Also in Settings and the pause menu'));
      hud.appendChild(intro); try { localStorage.setItem('tbg.kbLayout2', '1'); } catch { /* */ }
      const close = () => { intro.classList.add('hide'); setTimeout(() => intro.remove(), 400); window.removeEventListener('keydown', onKey); };
      const onKey = (e: KeyboardEvent) => { if (['KeyK', 'KeyL', 'KeyI', 'KeyJ', 'Escape', 'Enter'].includes(e.code)) close(); };
      window.addEventListener('keydown', onKey); intro.addEventListener('pointerdown', close); setTimeout(close, 9000);
    }
    this.showBanner(`${home.short} <small>vs</small> ${match.teams[1].setup.short}<small>${futsal ? 'Indoor court' : home.stadium.name + ' · ' + match.surface.label}</small>`, 2.4);
  }

  private replayDue = false;
  private replayDone() { this.hud.classList.remove('replaying'); this.match.setPaused(this.paused); audio.whistle(); }
  private updateSkipHint() { const l = input.buttonLabels(); (this.hud.querySelector('.replay-tag .skip') as HTMLElement).textContent = input.lastSource === 'gamepad' ? `${l.pass} Skip` : input.lastSource === 'touch' ? 'Tap to skip' : 'Space / Esc to skip'; }

  private frame(dt: number, time: number) {
    const m = this.match;
    if (this.view.replaying) {
      // any button skips the replay (pause included, so it doesn't open the menu)
      if (input.pass.justPressed || input.shoot.justPressed || input.through.justPressed || input.lob.justPressed || input.skillMod.justPressed || input.pause.justPressed) this.view.endReplay();
      this.view.frame(dt, time);
      return;
    }
    if (input.pause.justPressed && !this.ended) this.togglePause();
    if (!this.paused) m.update(dt, input);
    this.view.frame(dt, time);
    // HUD
    const sb = this.hud.querySelector('.scoreboard')!;
    sb.querySelector('.h')!.textContent = String(m.teams[0].score); sb.querySelector('.a')!.textContent = String(m.teams[1].score);
    const reds = sb.querySelectorAll('.reds'); for (let i = 0; i < 2; i++) { const n = m.teams[i].reds; const h = '<i></i>'.repeat(n); if (reds[i].innerHTML !== h) reds[i].innerHTML = h; }
    // the radar: bottom centre (FIFA style), or tucked top-left on a narrow phone screen where the buttons fill the bottom
    { const narrow = window.innerWidth < 640; const P = m.pitch; const long = Math.min(P.futsal ? 150 : 176, (window.innerHeight * 0.22 * P.length) / P.width); const H = this.minimap.draw(this.view.mapBasis, narrow ? Math.min(112, long) : long, window.innerHeight * (narrow ? 0.3 : 0.34));
      this.minimap.el.classList.toggle('top', narrow); const lift = narrow ? 0 : H + 6;
      if (lift !== this.mapH) { this.mapH = lift; this.hud.style.setProperty('--map-h', `${lift}px`); } }
    this.fadeMinimap(dt);
    if (this.cardTimer > 0) { this.cardTimer -= dt; if (this.cardTimer <= 0) this.hud.querySelector('.card-pop')!.classList.remove('show'); }
    const c = m.clockText(); const clock = sb.querySelector('.clock')!; clock.textContent = c.text; clock.classList.toggle('stoppage', c.stoppage);
    { const ad = sb.querySelector('.added') as HTMLElement; const t = c.board !== undefined ? `+${c.board}` : ''; if (ad.textContent !== t) { ad.textContent = t; ad.classList.toggle('show', !!t); } }
    if (m.shootout) {
      // the shootout so far: a ring per kick to come (five each, then sudden death), filled green in, red out
      const tally = this.hud.querySelector('.shootout-tally') as HTMLElement; tally.classList.add('show');
      for (const [i, cls] of [[0, 'h'], [1, 'a']] as const) {
        const ks = m.shootout.kicks.filter((k) => k.team === i); const n = Math.max(5, ks.length + (m.shootout.done ? 0 : 1), m.shootout.kicks.filter((k) => k.team !== i).length);
        let html = ''; for (let j = 0; j < n; j++) html += `<b class="${j < ks.length ? (ks[j].scored ? 'in' : 'out') : ''}"></b>`;
        const row = tally.querySelector(`.row.${cls} i`)!; if (row.innerHTML !== html) row.innerHTML = html;
      }
    }
    if (m.charge) { this.power.classList.add('show'); (this.power.firstElementChild as HTMLElement).style.width = `${Math.min(100, (m.charge.t / (m.charge.kind === 'fk' || m.charge.kind === 'pen' ? 1.0 : m.charge.kind === 'through' ? 0.6 : m.charge.kind === 'shoot' ? 0.9 : m.charge.kind === 'lob' ? 0.7 : 0.5)) * 100)}%`; } else this.power.classList.remove('show');
    // free kick: the taker's panel (curl meter) and hints
    const fk = m.freeKick && m.freeKick.taker === m.controlled && !m.autopilot ? m.freeKick : null;
    const panel = this.hud.querySelector('.fk-panel') as HTMLElement; panel.classList.toggle('show', !!fk);
    if (fk) (panel.querySelector('.fk-curl i') as HTMLElement).style.left = `${50 + fk.curl * 50}%`;
    this.touch?.setFreeKick(!!fk);
    // penalty: the taker's panel with the timing bar (and the keeper's hint when facing one)
    const pen = m.penalty; const penPanel = this.hud.querySelector('.pen-panel') as HTMLElement;
    const taking = !!pen && pen.taker === m.controlled && !m.autopilot && pen.stage !== 'struck'; const facing = !!pen && pen.team !== m.humanTeam && pen.stage !== 'struck';
    penPanel.classList.toggle('show', taking || facing);
    if (taking || facing) {
      (penPanel.querySelector('.fk-curl-label') as HTMLElement).textContent = taking ? 'Aim with the stick · hold shoot for power · press again as he strikes it' : 'Hold the stick where you want the keeper to dive (or leave it to stay big)';
      const tm = m.penaltyTiming(); const bar = penPanel.querySelector('.pen-timing') as HTMLElement; bar.style.visibility = tm ? 'visible' : 'hidden';
      if (tm) { (bar.querySelector('i') as HTMLElement).style.left = `${tm.progress * 100}%`; const g = bar.querySelector('.green') as HTMLElement; g.style.left = `${tm.green[0] * 100}%`; g.style.width = `${(tm.green[1] - tm.green[0]) * 100}%`; }
    }
    // your corner or throw-in: the buttons say what they do there, and the hint line explains the marker
    const mine = !!m.setPiece && m.setPiece.taker === m.controlled && !m.autopilot && (m.phase === 'restart' || m.phase === 'play');
    const sp = mine && m.setPiece!.kind === 'corner' && m.corner?.taker === m.controlled ? 'corner' as const : mine && m.setPiece!.kind === 'throw' && !m.pitch.futsal ? 'throw' as const : null;
    this.touch?.setSetPiece(sp);
    this.touch?.setDefending(!(m.controlled?.hasBall) && !fk && !sp);
    const hint = this.hud.querySelector('.controls-hint')!; const txt = m.autopilot ? 'AUTO-PILOT · touch the controls to take over' : fk ? freeKickHint(fk.direct) : sp === 'corner' ? cornerHint() : sp === 'throw' ? throwHint() : controllerHint(); if (hint.textContent !== txt) hint.textContent = txt;
    if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.banner.classList.remove('show'); }
    if (this.toastTimer > 0) { this.toastTimer -= dt; if (this.toastTimer <= 0) this.toast.classList.remove('show'); }
  }
  /** The radar steps back (to 10%) while the play is under it: the ball, or a player near it, on screen behind it. */
  private mapOpacity = 1; private mapRect: DOMRect | null = null; private mapRectAge = 0; private proj = new THREE.Vector3();
  private fadeMinimap(dt: number) {
    const m = this.match; const el2 = this.minimap.el;
    if ((this.mapRectAge -= dt) <= 0 || !this.mapRect) { this.mapRect = el2.getBoundingClientRect(); this.mapRectAge = 0.25; }
    const r = this.mapRect; const cam = app.stage.camera; const W = window.innerWidth, H = window.innerHeight; const pad = 14;
    const under = (x: number, y: number, z: number) => {
      const v = this.proj.set(x, y, z).project(cam); if (v.z > 1) return false;
      const sx = (v.x + 1) / 2 * W, sy = (1 - v.y) / 2 * H;
      return sx > r.left - pad && sx < r.right + pad && sy > r.top - pad && sy < r.bottom + pad;
    };
    const b = m.ball; let hidden = under(b.x, b.y, b.z);
    if (!hidden) for (const a of m.agents) {
      if (a !== m.controlled && Math.hypot(a.pos.x - b.x, a.pos.z - b.z) > 16) continue;
      if (under(a.pos.x, 0.9, a.pos.z) || under(a.pos.x, 0, a.pos.z)) { hidden = true; break; }
    }
    const want = hidden ? 0.1 : 1; this.mapOpacity += (want - this.mapOpacity) * (1 - Math.exp(-dt / (hidden ? 0.12 : 0.35)));
    const o = this.mapOpacity.toFixed(2); if (el2.style.opacity !== o) el2.style.opacity = o;
  }
  private showBanner(html: string, secs: number) { this.banner.innerHTML = html; this.banner.classList.add('show'); this.bannerTimer = secs; }
  private cardTimer = 0;
  /** A card shown to a player: the card itself, with who and why. */
  private showCard(kind: 'yellow' | 'red', name: string, second?: boolean) {
    const el2 = this.hud.querySelector('.card-pop') as HTMLElement; el2.classList.remove('yellow', 'red'); el2.classList.add(kind, 'show');
    (el2.querySelector('b') as HTMLElement).textContent = kind === 'red' ? (second ? 'SECOND YELLOW · RED CARD' : 'RED CARD') : 'YELLOW CARD';
    (el2.querySelector('small') as HTMLElement).textContent = name + (kind === 'red' ? ' is sent off' : ' is booked');
    this.cardTimer = 2.6;
  }
  private showToast(text: string) { this.toast.textContent = text; this.toast.classList.add('show'); this.toastTimer = 1.8; }

  private togglePause() {
    if (this.ended) return;
    this.paused = !this.paused; this.match.setPaused(this.paused); input.menuMode = this.paused;
    const existing = this.root.querySelector('.modal.pause'); existing?.remove();
    if (!this.paused) { focus.setRoot(null); return; }
    const modal = el('div', 'modal pause'); const card = el('div', 'panel card col');
    card.innerHTML = `<h2>Paused</h2><p class="muted small">Leaving now settles the round at its pre-determined result.</p>`;
    card.appendChild(button('Resume', 'primary', () => this.togglePause()));
    // camera and controller settings, applied live
    const futsal = this.match.pitch.futsal; const cfg = state.settings;
    const opts = el('div', 'col pause-opts');
    opts.appendChild(cycleToggle('Camera', CAM_STYLES, () => this.view.rig.style, (v) => { this.view.rig.style = v; this.view.rig.softBlend(1.0); state.saveSettings(futsal ? { cameraFutsal: v } : { camera: v }); }));
    opts.appendChild(cycleToggle('Passing', CONTROL_OPTIONS.pass, () => cfg.controls.pass, (v) => { state.saveSettings({ controls: { ...state.settings.controls, pass: v } }); this.match.controls = { ...state.settings.controls }; }));
    opts.appendChild(cycleToggle('Shooting', CONTROL_OPTIONS.shot, () => state.settings.controls.shot, (v) => { state.saveSettings({ controls: { ...state.settings.controls, shot: v } }); this.match.controls = { ...state.settings.controls }; }));
    opts.appendChild(cycleToggle('Player switching', CONTROL_OPTIONS.switching, () => state.settings.controls.switching, (v) => { state.saveSettings({ controls: { ...state.settings.controls, switching: v } }); this.match.controls = { ...state.settings.controls }; }));
    card.appendChild(opts);
    // tactics: a page of their own (formation and instructions), applied the moment they change
    card.appendChild(button('Tactics', '', () => {
      card.innerHTML = `<h2>Tactics</h2>`;
      card.appendChild(tacticsPanel(futsal, () => this.match.teams[0].tactics, (t) => { this.match.setTactics(0, t); state.saveTactics(futsal, t); }, true));
      const back = button('Back', 'primary', () => { this.togglePause(); this.togglePause(); }); card.appendChild(back);
      focus.setRoot(card); focus.onBack = () => { this.togglePause(); this.togglePause(); };
    }));
    card.appendChild(button('Settle & leave', 'danger', () => { this.togglePause(); this.onFullTime(true); }));
    if (!isTouchDevice()) card.appendChild(keyboardDiagram(true)); // (the keyboard layout, under the buttons)
    modal.appendChild(card); this.root.appendChild(modal);
    focus.setRoot(card); focus.onBack = () => this.togglePause();
  }

  private async onFullTime(early = false) {
    if (this.ended) return; this.ended = true;
    input.menuMode = true;
    const m = this.match; if (early) { m.setPaused(true); }
    audio.stopCrowd();
    const p = this.params;
    let settle: SettleRoundResponse | null = null; let error = '';
    try { settle = await api.settle(p.round.roundId); state.setWallet(settle.wallet); } catch (e: any) { error = e.message ?? 'Could not settle'; }
    this.settled = settle;
    const script = p.round.script as MatchScript;
    const final = early ? script.finalScore : { home: m.teams[0].score, away: m.teams[1].score };
    const pens = !early && m.shootout?.done ? (() => { const t = m.shootoutTally(); return ` <small>(${t[0].scored}–${t[1].scored} pens)</small>`; })() : !early && m.extraTime ? ' <small>(a.e.t.)</small>' : '';
    const won = settle ? settle.multiplier > 1 : script.multiplier > 1;
    const draw = settle ? settle.multiplier === 1 : script.multiplier === 1;
    const modal = el('div', 'modal'); const card = el('div', 'panel card col');
    const payout = settle?.payout ?? p.stake * script.multiplier;
    card.innerHTML = `<div class="result-hero"><h2>${won ? 'Victory' : draw ? 'Draw' : 'Defeat'}</h2><div class="score">${m.teams[0].setup.short} ${final.home} – ${final.away} ${m.teams[1].setup.short}${pens}</div>
      <div class="big ${payout > 0 ? '' : 'lose'}">${payout > 0 ? `+${fmt(payout)}` : 'No return'}</div><div class="muted small">${(settle?.multiplier ?? script.multiplier).toFixed(2)}× on a ${fmt(p.stake)} stake${early ? ' · settled early at the scheduled result' : ''}</div>${error ? `<div class="error">${error}</div>` : ''}</div>`;
    const fair = el('details', ''); fair.innerHTML = `<summary class="label" style="cursor:pointer">Provably fair</summary>`;
    const kv = el('div', 'kv');
    kv.innerHTML = `<span class="k">Round</span><span class="v">${p.round.roundId}</span><span class="k">Server seed hash</span><span class="v">${p.round.serverSeedHash}</span><span class="k">Server seed</span><span class="v">${settle?.serverSeed ?? '(revealed on settle)'}</span><span class="k">Client seed</span><span class="v">${p.round.clientSeed}</span><span class="k">Nonce</span><span class="v">${p.round.nonce}</span><span class="k">Verify</span><span class="v">sha256(serverSeed) = hash · u = HMAC_SHA256(serverSeed, clientSeed:nonce)[0:13] / 2^52 → paytable</span>`;
    fair.appendChild(kv); card.appendChild(fair);
    const row = el('div', 'row');
    const again = button('Play again', 'primary', () => app.router.go(p.mode === 'fut' ? 'fut' : p.mode === 'futsal' ? 'futsal' : 'kickoff', undefined, true)); again.setAttribute('data-focus', 'default');
    row.append(again, button('Home', '', () => app.router.go('home', undefined, true)));
    card.appendChild(row); modal.appendChild(card); this.root.appendChild(modal);
    focus.setRoot(card); focus.onBack = () => app.router.go('home', undefined, true);
  }

  unmount() { input.menuMode = true; audio.stopCrowd(); app.stage.setScene(null, null); this.view?.dispose(); this.touch?.destroy(); }
}

function contrast(hex: string): string { const c = parseInt(hex.slice(1), 16); const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255; return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55 ? '#111' : '#fff'; }
