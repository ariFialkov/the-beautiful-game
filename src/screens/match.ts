import type { Screen } from '../app/router';
import type { MatchScript, PlayerCard } from '@shared/types';
import { matchWon } from '@shared/pickone';
import { app } from '../main';
import { state, isTouchDevice } from '../app/state';
import { rounds, money, club } from '../app/platform';
import { showResults } from '../ui/results';
import { audio } from '../app/audio';
import { el, button, inkOn, teamBlock, futCard, controllerHint, freeKickHint, cornerHint, throwHint, keeperHint, cycleToggle, CONTROL_OPTIONS, keyboardDiagram, tacticsPanel } from '../ui/components';
import { teamTactics } from '../game/tactics';
import { CAM_STYLES } from '../render/camera';
import { crestSvg } from '../ui/crest';
import { portraitInto } from '../render/portraits';
import { Match } from '../game/match';
import { PITCH_11, PITCH_FUTSAL } from '../game/pitch';
import { MatchView } from '../render/matchView';
import { TouchControls } from '../input/touch';
import { futsalFive, benchOf } from '../game/lineup';
import { lineupEditor } from '../ui/lineup';
import { spinDialHTML, paintSpinDial } from '../ui/spin';
import { SPIN_LABEL } from '../game/spinGesture';
import type { Agent } from '../game/player';
import { input } from '../input/input';
import { TEAM_BY_ID, rosterOf, startingXI, playerById, type Team, type Kit } from '@shared/teams';
import { CLOCK_MINUTES } from '@shared/script';
import { pickKits, sheet, type MatchParams } from './setup';
import { focus } from '../ui/focus';
import { Minimap } from '../ui/minimap';
import { CommentaryDirector } from '../commentary/director';
import { CommentaryVoices } from '../commentary/voices';
import { CrowdSound } from '../app/crowdSound';
import { Sfx } from '../app/sfx';
import { highlights, type Submitted } from '../app/highlights';
import { REPLAY_FPS } from '@shared/highlights';
import { PitchSfx } from '../app/pitchSfx';
import { CrowdDirector } from '../app/crowdDirector';
import * as THREE from 'three';

export { futsalFive } from '../game/lineup';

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
  /** What the scoreline last stood for (your side ahead or not, and by how much), as last told to the platform. */
  private shownLead: number | null = null;
  /** The commentary box (once its audio has loaded; none if it's turned off or couldn't be had). */
  private commentary: CommentaryDirector | null = null; private voices: CommentaryVoices | null = null; private gone = false;
  /** The crowd's sound (once loaded) and what it does, from the match. */
  private crowd: CrowdSound | null = null; private crowdDir: CrowdDirector | null = null;
  private ended = false;

  mount(root: HTMLElement, params?: Record<string, unknown>) {
    this.root = root; this.params = params as MatchParams;
    const p = this.params;
    const script = p.script as MatchScript;
    const futsal = p.mode === 'futsal';
    const home: Team = TEAM_BY_ID[p.homeTeamId ?? 'lon-royals'], away: Team = TEAM_BY_ID[p.awayTeamId ?? 'mad-blancos'];
    const [hk, ak] = p.homeKit && p.awayKit ? [p.homeKit, p.awayKit] : pickKits(home, away);
    const hxi = p.homeSquad ?? startingXI(rosterOf(home.id)), axi = p.awaySquad ?? startingXI(rosterOf(away.id));
    const hPlayers = futsal && !p.homeOrdered ? futsalFive(hxi) : hxi, aPlayers = futsal ? futsalFive(axi) : axi;
    // the substitutes: the rest of the squad (Ultimate Team: the cards in your club that aren't in the XI; the rival
    // Ultimate Team has no bench)
    const hBench = p.mode === 'fut' ? clubBench(hPlayers) : benchOf(home.id, hPlayers), aBench = p.mode === 'fut' ? [] : benchOf(away.id, aPlayers);
    const match = new Match({
      pitch: futsal ? PITCH_FUTSAL : PITCH_11, mode: p.mode as any, humanTeam: 0, script, surface: p.surface ?? (futsal ? 'court' : 'dry'), durationSec: script.durationSec, clockMinutes: CLOCK_MINUTES[p.mode as 'kickoff' | 'futsal' | 'fut'],
      teams: [
        { team: home, players: hPlayers, bench: hBench, ordered: !!p.homeOrdered, kit: hk as Kit, kitKey: `${home.id}:${hk === home.home ? 'h' : 'a'}`, name: p.clubName ?? home.name, short: p.clubName ? p.clubName.slice(0, 3).toUpperCase() : home.short, tactics: state.tacticsFor(futsal) },
        { team: away, players: aPlayers, bench: aBench, kit: ak as Kit, kitKey: `${away.id}:${ak === away.home ? 'h' : 'a'}`, name: p.mode === 'fut' ? 'Rival UT' : away.name, short: p.mode === 'fut' ? 'RIV' : away.short, tactics: teamTactics(away.id, away.rating, futsal) },
      ],
    });
    this.match = match; this.kits = [hk as Kit, ak as Kit];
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
      <div class="stake-tag"><span>Stake<b>${money(p.round.stake)}</b></span><span>Win pays<b>${money(p.round.toWin)}</b></span></div>
      <div class="scoreboard">${teamBlock(home, hk, match.teams[0].setup.short, 'home')}<div class="sb-score"><span class="h">0</span><i></i><span class="a">0</span></div>${teamBlock(away, ak, match.teams[1].setup.short, 'away')}<div class="sb-clock"><span class="clock">00:00</span><span class="added"></span></div></div>
      <div class="shootout-tally"><div class="row h"><span>${match.teams[0].setup.short}</span><i></i></div><div class="row a"><span>${match.teams[1].setup.short}</span><i></i></div></div>
      <div class="plate"></div><div class="sub-pop"></div><div class="sub-suggest"></div>
      <div class="banner"></div><div class="card-pop"><i></i><div><b></b><small></small></div></div><div class="toast"></div><div class="power"><i></i></div>
      <div class="pen-panel"><b>PENALTY</b><div class="pen-timing"><span class="green"></span><i></i></div><div class="fk-curl-label">Hold shoot for power · press again as he strikes it</div></div>
      <div class="fk-panel"><b>FREE KICK</b>${spinDialHTML()}<div class="fk-curl-label"></div><div class="pen-timing"><span class="green"></span><i></i></div></div>
      <div class="controls-hint"></div>
      <div class="replay-tag"><b>REPLAY</b><button class="hl-submit" type="button" data-sfx="none"><i>★</i><span><em>Submit highlight</em><small></small></span><kbd></kbd></button><span class="skip"></span></div><div class="wipe"></div>
      <div class="letterbox top"></div><div class="letterbox bottom"><span class="skip"></span></div>
      <div class="pausebtn"></div>`;
    hud.querySelector('.pausebtn')!.appendChild(button('II', 'small', () => this.togglePause()));
    this.minimap = new Minimap(match, [hk.primary, ak.primary]); hud.appendChild(this.minimap.el);
    hud.querySelector('.replay-tag')!.addEventListener('pointerdown', (e) => { e.preventDefault(); this.view.endReplay(); });
    // (submitting the goal as a highlight: its own button, which doesn't skip the replay)
    const hlb = hud.querySelector('.hl-submit') as HTMLElement;
    hlb.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); void this.submitHighlight(); });
    hlb.addEventListener('click', (e) => e.stopPropagation());
    hud.querySelector('.letterbox.bottom .skip')!.addEventListener('pointerdown', (e) => { e.preventDefault(); this.match.skipCelebration(); });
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
        case 'goal': { this.replayDue = true; const t = match.teams[e.team]; const kit = e.team === 0 ? hk : ak;
          this.showBanner(`GOAL!<small>${e.scorer ? '<img alt=""/>' : ''}${t.setup.name}${e.scorer ? ' · ' + e.scorer.card.name : e.ownGoal ? ' · own goal, ' + e.ownGoal.card.name : ''}</small>`, 3.2, kit);
          if (e.scorer) { const img = this.banner.querySelector('img'); if (img) portraitInto(img, e.scorer.card, kit, e.team === 0 ? 'hud:h' : 'hud:a'); }
          this.bump(e.team); audio.goal(); if (state.settings.vibration && navigator.vibrate) navigator.vibrate([60, 40, 120]); break; }
        case 'post': this.showToast(e.bar ? 'Off the crossbar!' : 'Off the post!'); if (!this.pitchSfx) audio.post(); break;
        case 'board': if (!this.pitchSfx) audio.kick(Math.min(0.55, 0.15 + e.speed / 40)); break; // (off the futsal boards)
        case 'save': this.showToast(e.caught ? `Held by ${e.keeper.card.shortName}` : `Parried by ${e.keeper.card.shortName}!`); audio.crowdLevel(0.4); setTimeout(() => audio.crowdLevel(0.15), 1500); break;
        case 'addedTime': this.showToast(`${e.minutes} minute${e.minutes === 1 ? '' : 's'} added`); break;
        case 'extratime': this.showBanner('EXTRA TIME<small>Golden goal · the next goal wins it</small>', 2.8); audio.whistle(true); break;
        case 'shootout': this.showBanner(`PENALTIES<small>${match.teams[e.first].setup.short} to kick first</small>`, 2.6); audio.whistle(true); break;
        case 'shootoutKick': this.showToast(e.scored ? `Scored · ${e.taker.card.shortName}` : `Missed · ${e.taker.card.shortName}`); if (e.scored) audio.goal(); else audio.crowdLevel(0.4); break;
        case 'shootoutEnd': this.showBanner(`${match.teams[e.winner].setup.short} WIN ON PENALTIES<small>${e.home} – ${e.away}</small>`, 3); break;
        case 'offside': this.showToast(`Offside · ${e.agent.card.shortName}`); audio.whistle(); this.showBanner('OFFSIDE', 1.4); break;
        case 'advantage': this.showToast(e.penalty ? `Advantage · ${match.teams[e.team].setup.short} (penalty if it comes to nothing)` : `Advantage · ${match.teams[e.team].setup.short}`); break;
        case 'foul':
          if (e.advantage) { if (e.card) this.showCard(e.card, e.by.card.name, e.secondYellow); break; } // (the card for a foul the advantage was played on: no whistle)
          if (e.card) this.showCard(e.card, e.by.card.name, e.secondYellow);
          else this.showToast(e.penalty ? 'Penalty!' : `Foul by ${e.by.card.shortName}`);
          audio.whistle(); if (e.penalty) this.showBanner('PENALTY', 1.8); break;
        case 'setpiece': if (e.kind === 'freekick') { if (match.freeKick?.taker !== match.controlled) this.showToast(`Free kick · ${match.teams[e.team].setup.short}`); } else if (e.kind === 'penalty') this.showToast(`Penalty · ${match.teams[e.team].setup.short}`); break;
        case 'cornerCall': this.showToast(e.called ? `${e.agent.card.shortName} comes short` : `${e.agent.card.shortName} goes back`); break;
        case 'penaltyTiming': if (e.fk || match.penalty?.taker === match.controlled) this.showToast(e.result === 'green' ? 'Green timing!' : e.result === 'good' ? 'Good timing' : 'Poor timing'); break;
        case 'kickoff':
          // after a goal: the instant replay (skippable), then the restart
          if (this.replayDue && !this.ended && this.view.startReplay(() => this.replayDone())) { this.replayDue = false; match.setPaused(true); this.hud.classList.add('replaying'); this.wipe(); this.commentary?.replay(); this.banner.classList.remove('show'); this.bannerTimer = 0; this.updateSkipHint(); this.hlReset(); }
          else audio.whistle();
          this.replayDue = false;
          break;
        case 'halftime': this.showPlate(match.extraTime ? 'End of 90 minutes' : 'Half time', 2.8); audio.whistle(true); break;
        case 'overtime': this.showBanner(e.size === 3 ? 'SUDDEN DEATH · 3 v 3' : e.size === 2 ? 'SUDDEN DEATH · 2 v 2' : 'SUDDEN DEATH · 1 v 1', 2.2); audio.whistle(e.size === 3); break;
        case 'fulltime': this.showPlate('Full time', 2.8); audio.whistle(true, true); this.onFullTime(); break;
        case 'sub': this.view.refreshFigure(e.agent); this.showSub(e.team, e.off, e.on); if (this.sugg && this.sugg.agent === e.agent) this.hideSuggestion(); break;
        case 'kick': if (!this.pitchSfx && (e.agent.isHuman || Math.random() < 0.5)) audio.kick(e.kind === 'shoot' ? 0.9 : 0.4); break;
        case 'tackle': if (e.success && !this.pitchSfx) audio.kick(0.3); break;
        case 'out': this.showToast(e.kind === 'throw' ? (futsal ? 'Kick-in' : 'Throw-in') : e.kind === 'corner' ? 'Corner' : 'Goal kick'); break;
      }
    });
    // the commentary: loaded alongside the match (the bank, and the names of everyone on the pitch); it picks up
    // with the welcome if it's ready in time for the kick-off, and from the run of play if not
    CommentaryVoices.load([...match.agents.map((a) => a.card.teamId), ...match.teams.flatMap((t) => t.bench.map((c) => c.teamId))]).then((v) => {
      if (!v || this.gone) return;
      this.voices = v; v.enabled = state.settings.commentary; this.commentary = new CommentaryDirector(match, v, v);
      const named = p.mode !== 'fut' && !home.national && !away.national; // (the booth has the clubs' names recorded, not the national sides')
      if (match.half === 1 && match.clock < 4) this.commentary.intro(named ? home.id : null, named ? away.id : null, futsal);
    });
    // the game's own sounds (boots on the ball, footsteps, slides, the keeper's gloves...), placed from the camera,
    // in the surface's kit; and rain, falling all game on a wet day
    Sfx.load().then((s) => {
      if (!s || this.gone) return;
      const cam = app.stage.camera; const right = new THREE.Vector3();
      this.pitchSfx = new PitchSfx(match, s, () => { right.setFromMatrixColumn(cam.matrixWorld, 0); const l = Math.hypot(right.x, right.z) || 1; return { x: cam.position.x, y: cam.position.y, z: cam.position.z, rx: right.x / l, rz: right.z / l }; });
      if (match.surface.weather === 'rain') this.stopRain = s.loop('rain', 0.3);
    });
    // the crowd: the ground, the reactions, the chants (with the names of these two teams)
    CrowdSound.load([home.id, away.id]).then((c) => {
      if (!c || this.gone) { c?.stop(); return; }
      this.crowd = c; audio.realCrowd = true; this.crowdDir = new CrowdDirector(match, c, 0);
      if (this.paused) c.setLevel(0.2);
    });
    this.showBanner(`<span>${match.teams[0].setup.short}<i>v</i>${match.teams[1].setup.short}</span><small>${futsal ? 'Indoor court' : home.stadium.name + ' · ' + match.surface.label}</small>`, 2.4, { primary: hk.primary, secondary: ak.primary });
  }

  private replayDue = false;
  private pitchSfx: PitchSfx | null = null; private stopRain: (() => void) | null = null;
  /** The two colours sweep across the screen (into a replay, and out of it). */
  private wipe() { const w = this.hud.querySelector('.wipe') as HTMLElement; w.classList.remove('go'); void w.offsetWidth; w.classList.add('go'); }
  private replayDone() {
    this.commentary?.replayEnd(); this.hud.classList.remove('replaying'); this.wipe(); this.match.setPaused(this.paused); audio.whistle();
    if (this.hl.state === 'sending') this.hl.toastAfter = true;
  }
  /* -------------------------------------------- highlights of the day -------------------------------------------- */
  private hl: { state: 'idle' | 'sending' | 'done' | 'none' | 'error'; text: string; toastAfter: boolean } = { state: 'idle', text: '', toastAfter: false };
  /** A new replay: the button's ready, with how many the player has left today. */
  private hlReset() {
    this.hl = { state: 'idle', text: '', toastAfter: false }; this.paintHl();
    highlights.quota().then((q) => { if (this.hl.state !== 'idle') return; if (q.remaining <= 0) this.hl = { state: 'none', text: 'None left today', toastAfter: false }; else this.hl.text = `${q.remaining} left today`; this.paintHl(); }, () => { if (this.hl.state === 'idle') { this.hl.text = ''; this.paintHl(); } });
  }
  private paintHl() {
    const b = this.hud.querySelector('.hl-submit') as HTMLElement; const st = this.hl.state;
    b.className = `hl-submit ${st}`;
    (b.querySelector('em') as HTMLElement).textContent = st === 'sending' ? 'Submitting...' : st === 'done' ? 'Submitted' : st === 'none' ? 'No submissions left' : st === 'error' ? 'Couldn\'t submit' : 'Submit highlight';
    (b.querySelector('small') as HTMLElement).textContent = this.hl.text;
    (b.querySelector('kbd') as HTMLElement).textContent = input.lastSource === 'gamepad' && st === 'idle' ? input.buttonLabels().through : '';
  }
  /** Send the goal on the tape to the highlights of the day (it's scored there; the best three make the reel). */
  private async submitHighlight() {
    if (this.hl.state !== 'idle') return;
    const c = this.view.clip(REPLAY_FPS); if (!c) return;
    const m = this.match, p = this.params; const [hk, ak] = this.kits; const home = TEAM_BY_ID[p.homeTeamId ?? 'lon-royals'], away = TEAM_BY_ID[p.awayTeamId ?? 'mad-blancos'];
    const minute = Math.max(0, Math.min(130, parseInt(m.clockText().text, 10) || 0));
    this.hl = { state: 'sending', text: '', toastAfter: false }; this.paintHl(); audio.ui('select');
    const r = await highlights.submit({ v: 1, mode: p.mode as 'kickoff' | 'futsal' | 'fut', surface: m.surface.id, pitch: [m.pitch.length, m.pitch.width], teams: [home.id, away.id],
      kits: [hk === home.home ? 'h' : 'a', ak === away.home ? 'h' : 'a'], players: c.players, scorer: m.lastScorer?.card.id ?? null, scorerTeam: (m.lastScorerTeam ?? 0) as 0 | 1, minute,
      score: [m.teams[0].score, m.teams[1].score], goalFrame: c.goalFrame }, c.frames).catch((e) => ({ ok: false, remaining: -1, error: String(e?.message ?? e) } as Submitted));
    if (this.gone) return;
    const left = r.remaining >= 0 ? `${r.remaining} left today` : '';
    this.hl = r.ok ? { state: 'done', text: `Rated ${r.score} · ${left}`, toastAfter: this.hl.toastAfter } : { state: r.remaining === 0 ? 'none' : 'error', text: r.remaining === 0 ? 'None left today' : (r.error ?? '').slice(0, 60), toastAfter: this.hl.toastAfter };
    this.paintHl(); audio.ui(r.ok ? 'chime' : 'error');
    if (this.hl.toastAfter) this.showToast(r.ok ? `Highlight submitted · rated ${r.score} · ${left}` : `Highlight not submitted · ${this.hl.text}`);
  }
  private updateSkipHint() {
    const l = input.buttonLabels(); (this.hud.querySelector('.replay-tag .skip') as HTMLElement).textContent = input.lastSource === 'gamepad' ? `${l.pass} Skip` : input.lastSource === 'touch' ? 'Tap to skip' : 'Space / Esc to skip';
    (this.hud.querySelector('.letterbox .skip') as HTMLElement).textContent = input.lastSource === 'gamepad' ? `${l.pass} Skip` : input.lastSource === 'touch' ? 'Skip ›' : 'Space to skip';
  }

  private frame(dt: number, time: number) {
    const m = this.match;
    if (this.view.replaying) {
      // any button skips the replay (pause included, so it doesn't open the menu)
      // (the through-ball button submits it as a highlight instead)
      if (input.through.justPressed && this.hl.state === 'idle') void this.submitHighlight();
      else if (input.pass.justPressed || input.shoot.justPressed || input.lob.justPressed || input.skillMod.justPressed || input.pause.justPressed) this.view.endReplay();
      this.commentary?.update(dt); this.crowdDir?.update(dt);
      this.view.frame(dt, time);
      return;
    }
    if (input.pause.justPressed && !this.ended) this.togglePause();
    if (!this.paused) { this.crowdDir?.update(dt); this.pitchSfx?.update(dt); }
    // the celebration: shot in widescreen, and any button cuts it short (on to the replay)
    const celeb = m.phase === 'goal' && !!m.celebration && !this.paused;
    if (celeb !== this.hud.classList.contains('celebrating')) { this.hud.classList.toggle('celebrating', celeb); if (celeb) this.updateSkipHint(); }
    if (celeb && (input.pass.justPressed || input.shoot.justPressed || input.through.justPressed || input.lob.justPressed || input.skillMod.justPressed)) m.skipCelebration();
    const play = this.suggestionInput(dt);
    if (!this.paused) { m.update(dt, play); this.commentary?.update(dt); }
    this.view.frame(dt, time);
    // what the scoreline stands for right now, told to the platform whenever it changes (your side ahead: the round
    // would pay; level or behind: it would not). A finished shootout decides a level game.
    if (!this.ended) {
      const pens = m.shootout?.done ? m.shootoutTally() : null;
      const lead = m.teams[0].score - m.teams[1].score || (pens ? Math.sign(pens[0].scored - pens[1].scored) * 0.5 : 0);
      if (lead !== this.shownLead) { this.shownLead = lead; rounds.show(this.params.round.roundId, lead > 0, m.teams[0].score - m.teams[1].score); }
    }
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
    // (no power meter in open play: a pass, a shot, a cross or a through ball is judged by feel, as in FIFA; only a direct
    // free kick or a penalty, where the strike is lined up on its own, shows how hard it will be hit)
    const setShot = m.charge && (m.charge.kind === 'fk' || m.charge.kind === 'pen') ? m.charge : null;
    if (setShot) { this.power.classList.add('show'); (this.power.firstElementChild as HTMLElement).style.width = `${Math.min(100, (setShot.t / 1.0) * 100)}%`; } else this.power.classList.remove('show');
    // free kick: the taker's panel (the spin dial, for a shot at goal) and hints
    const fk = m.freeKick && m.freeKick.taker === m.controlled && !m.autopilot ? m.freeKick : null;
    const panel = this.hud.querySelector('.fk-panel') as HTMLElement; panel.classList.toggle('show', !!fk);
    this.hud.classList.toggle('fk-taking', !!fk);
    if (fk) {
      const dial = panel.querySelector('.spin-dial') as HTMLElement; dial.style.display = fk.direct ? '' : 'none';
      if (fk.direct) paintSpinDial(dial, fk.spin);
      const src = input.lastSource; const how = src === 'touch' ? 'the spin pad' : src === 'gamepad' ? 'the right stick' : 'the arrow keys';
      const hint = fk.direct ? (fk.stage === 'runup' ? `Spin with ${how} · press shoot again as he strikes it` : `Aim · hold shoot for power, then draw spin with ${how}`) : 'Aim with the stick · shoot to strike it · pass, through or cross to play it short';
      const lab = panel.querySelector('.fk-curl-label') as HTMLElement; if (lab.textContent !== hint) lab.textContent = hint;
      const tm = m.freeKickTiming(); const bar = panel.querySelector('.pen-timing') as HTMLElement; bar.style.display = fk.direct ? '' : 'none'; bar.style.visibility = tm ? 'visible' : 'hidden';
      if (tm) { (bar.querySelector('i') as HTMLElement).style.left = `${tm.progress * 100}%`; const g = bar.querySelector('.green') as HTMLElement; g.style.left = `${tm.green[0] * 100}%`; g.style.width = `${(tm.green[1] - tm.green[0]) * 100}%`; }
    }
    this.touch?.setFreeKick(!!fk);
    if (fk?.direct) this.touch?.setSpinLabel(fk.spin.spin.kind === 'none' ? 'Spin' : SPIN_LABEL[fk.spin.spin.kind]);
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
    const inHands = !!m.controlled?.isGK && m.ball.owner === m.controlled && m.ball.held && !m.autopilot && m.phase === 'play' && !m.setPiece;
    const sp = mine && m.setPiece!.kind === 'corner' && m.corner?.taker === m.controlled ? 'corner' as const : mine && m.setPiece!.kind === 'throw' && !m.pitch.futsal ? 'throw' as const : inHands ? 'keeper' as const : null;
    this.touch?.setSetPiece(sp);
    this.touch?.setDefending(!(m.controlled?.hasBall) && !fk && !sp);
    const hint = this.hud.querySelector('.controls-hint')!; const txt = m.autopilot ? 'AUTO-PILOT · touch the controls to take over' : fk ? freeKickHint(fk.direct) : sp === 'corner' ? cornerHint() : sp === 'throw' ? throwHint() : sp === 'keeper' ? keeperHint() : controllerHint(); if (hint.textContent !== txt) hint.textContent = txt;
    if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.banner.classList.remove('show'); }
    if (this.plateTimer > 0) { this.plateTimer -= dt; if (this.plateTimer <= 0) this.hud.querySelector('.plate')!.classList.remove('show'); }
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
  /** The call across the screen. With a kit, the band behind it is in that side's colours. */
  private showBanner(html: string, secs: number, kit?: { primary: string; secondary: string }) {
    const b = this.banner; b.innerHTML = html; b.classList.toggle('team', !!kit);
    if (kit) { b.style.setProperty('--b1', kit.primary); b.style.setProperty('--b2', kit.secondary); b.style.color = inkOn(kit.primary); } else { b.style.removeProperty('--b1'); b.style.removeProperty('--b2'); b.style.color = ''; }
    b.classList.add('show'); this.bannerTimer = secs;
  }
  /** Half time and full time: the score between the two crests. */
  private plateTimer = 0;
  private showPlate(title: string, secs: number) {
    const m = this.match; const pl = this.hud.querySelector('.plate') as HTMLElement; const [h, a] = m.teams; const tally = m.shootout?.done ? m.shootoutTally() : null;
    pl.innerHTML = `<div class="pl-title">${title}</div><div class="pl-row">${teamBlock(h.setup.team, this.kits[0], h.setup.short, 'home')}<div class="sb-score"><span>${h.score}</span><i></i><span>${a.score}</span></div>${teamBlock(a.setup.team, this.kits[1], a.setup.short, 'away')}</div><div class="pl-note">${tally ? `${tally[0].scored} – ${tally[1].scored} on penalties` : ''}</div>`;
    pl.classList.add('show'); this.plateTimer = secs; this.banner.classList.remove('show'); this.bannerTimer = 0;
  }
  /** A goal: the scorer's number on the board lands with a thump. */
  private bump(team: number) { const e = this.hud.querySelector(`.scoreboard .${team === 0 ? 'h' : 'a'}`) as HTMLElement; e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump'); }
  private kits!: [Kit, Kit];
  private cardTimer = 0;
  /** A card shown to a player: the card itself, with who and why. */
  private showCard(kind: 'yellow' | 'red', name: string, second?: boolean) {
    const el2 = this.hud.querySelector('.card-pop') as HTMLElement; el2.classList.remove('yellow', 'red'); el2.classList.add(kind, 'show');
    (el2.querySelector('b') as HTMLElement).textContent = kind === 'red' ? (second ? 'SECOND YELLOW · RED CARD' : 'RED CARD') : 'YELLOW CARD';
    (el2.querySelector('small') as HTMLElement).textContent = name + (kind === 'red' ? ' is sent off' : ' is booked');
    this.cardTimer = 2.6;
  }
  private showToast(text: string) { this.toast.textContent = text; this.toast.classList.add('show'); this.toastTimer = 1.8; }

  /* ------------------------------ substitutions ------------------------------ */
  private subTimer = 0;
  /** A substitution made (either side): the board, in the side's colours, with who goes off and who comes on. */
  private showSub(team: number, off: PlayerCard, on: PlayerCard) {
    const t = this.match.teams[team]; const kit = this.kits[team]; const pop = this.hud.querySelector('.sub-pop') as HTMLElement;
    pop.setAttribute('style', `--t1:${kit.primary};--tink:${inkOn(kit.primary)}`);
    pop.innerHTML = `<div class="sp-head">${crestSvg(t.setup.team, 26)}<b>Substitution</b><span>${t.setup.short}</span></div>
      <div class="sp-row on"><i>▲</i><img alt=""/><span><b>${on.name}</b><small>${on.position} · ${on.rating}</small></span></div>
      <div class="sp-row off"><i>▼</i><img alt=""/><span><b>${off.name}</b><small>${off.position} · ${off.rating}</small></span></div>`;
    const imgs = pop.querySelectorAll('img'); portraitInto(imgs[0] as HTMLImageElement, on, kit, `hud:${team}`); portraitInto(imgs[1] as HTMLImageElement, off, kit, `hud:${team}`);
    pop.classList.remove('show'); void pop.offsetWidth; pop.classList.add('show'); this.subTimer = 4.2;
    this.showToast(`${on.shortName} on · ${off.shortName} off`);
  }

  /** Suggested substitution (your side): a small card that comes up by itself when someone's legs have gone, with who
   *  it would bring on. Hold the view button to open it and press confirm while it's open to make the sub; leave it,
   *  and it goes away when its timer runs out, open or not. */
  private sugg: { agent: Agent; card: PlayerCard; t: number; tapOpen: boolean; made: number } | null = null;
  private declined = new Map<Agent, number>(); private nextSugg = 0;
  static readonly SUGG_SECS = 9;
  private hideSuggestion() { const el2 = this.hud.querySelector('.sub-suggest') as HTMLElement; el2.classList.remove('show', 'open', 'made'); this.sugg = null; }
  private suggLast = 0;
  private suggestionInput(_dt: number): typeof input {
    // (the timer runs on the clock on the wall, not the game's frame time: a slow frame doesn't stretch it, and a pause
    // or a hitch longer than half a second doesn't count)
    const now = performance.now(); const dt = Math.min(0.5, Math.max(0, (now - (this.suggLast || now)) / 1000)); this.suggLast = now;
    const m = this.match; const el2 = this.hud.querySelector('.sub-suggest') as HTMLElement; const perMin = 1 / m.opts.clockMinutes;
    if (this.subTimer > 0) { this.subTimer -= dt; if (this.subTimer <= 0) this.hud.querySelector('.sub-pop')!.classList.remove('show'); }
    if (this.paused || this.ended || m.humanTeam === null || this.view.replaying) return input;
    const t = m.teams[m.humanTeam];
    if (!this.sugg) {
      // (not while you're on the ball going forward: when it's dead, or they have it)
      if (m.frac < this.nextSugg || (m.phase === 'play' && m.possessionTeam === m.humanTeam && !!m.ball.owner)) return input;
      const skip = new Set<Agent>(); for (const [a, until] of this.declined) if (m.frac < until) skip.add(a);
      const s = m.suggestSub(m.humanTeam, skip);
      if (!s) { this.nextSugg = m.frac + 0.5 * perMin; return input; }
      this.sugg = { agent: s.agent, card: s.card, t: MatchScreen.SUGG_SECS, tapOpen: false, made: 0 }; this.nextSugg = m.frac + 3 * perMin;
      this.paintSuggestion(); el2.classList.add('show'); audio.ui('open');
    }
    const g = this.sugg!;
    if (g.made > 0) { g.made -= dt; if (g.made <= 0) this.hideSuggestion(); return input; }
    // (gone from the pitch, or already being changed: nothing to suggest)
    if (!t.agents.includes(g.agent) || t.pendingSubs.some((p) => p.agent === g.agent) || !t.bench.some((c) => c.id === g.card.id)) { this.hideSuggestion(); return input; }
    g.t -= dt;
    if (g.t <= 0) { this.declined.set(g.agent, m.frac + 10 * perMin); this.hideSuggestion(); return input; }
    (el2.querySelector('.ss-timer i') as HTMLElement).style.width = `${(g.t / MatchScreen.SUGG_SECS) * 100}%`;
    const held = input.finesse.down; const open = held || g.tapOpen;
    if (open !== el2.classList.contains('open')) el2.classList.toggle('open', open);
    if (!held) return input;
    // held open: the confirm button makes the sub (and isn't a pass this frame)
    if (input.pass.justPressed) this.confirmSuggestion();
    const masked = Object.create(input) as typeof input; masked.pass = NO_BUTTON as typeof input.pass; return masked;
  }
  private confirmSuggestion() {
    const g = this.sugg; if (!g || g.made > 0) return; const m = this.match;
    const err = m.requestSub(m.humanTeam!, g.agent, g.card); const el2 = this.hud.querySelector('.sub-suggest') as HTMLElement;
    if (err) { this.showToast(err); this.hideSuggestion(); return; }
    g.made = 1.4; el2.classList.add('made'); el2.classList.remove('open'); audio.ui('select');
    (el2.querySelector('.ss-hint') as HTMLElement).textContent = m.pitch.futsal ? 'On his way' : 'At the next stoppage';
  }
  private paintSuggestion() {
    const g = this.sugg!; const el2 = this.hud.querySelector('.sub-suggest') as HTMLElement; const m = this.match; const kit = this.kits[m.humanTeam!];
    const l = input.buttonLabels(); const src = input.lastSource;
    const hold = src === 'gamepad' ? `Hold ${l.finesse} to view` : src === 'touch' ? 'Tap to view' : 'Hold O to view';
    const confirm = src === 'gamepad' ? `${l.finesse} + ${l.pass} make the sub` : src === 'touch' ? 'Tap Make sub' : 'O + K make the sub';
    const energy = (e: number) => `<i class="ss-energy"><em style="width:${Math.round(e * 100)}%" class="${e < 0.4 ? 'low' : e < 0.6 ? 'mid' : ''}"></em></i>`;
    el2.innerHTML = `<div class="ss-top"><b>Suggested sub</b><span class="ss-hint">${hold}</span></div>
      <div class="ss-line"><span class="off">▼ ${g.agent.card.shortName}</span>${energy(g.agent.energy)}<span class="on">▲ ${g.card.shortName}</span></div>
      <div class="ss-open"><div class="ss-cards"><div class="ss-c off"></div><div class="ss-arrow"></div><div class="ss-c on"></div></div><div class="ss-confirm"><span>${confirm}</span></div></div>
      <div class="ss-timer"><i></i></div>`;
    const off = futCard(g.agent.card, { size: 'sm', stats: false, kit, kitKey: `hud:${m.humanTeam}` }); off.insertAdjacentHTML('beforeend', energy(g.agent.energy));
    const on = futCard(g.card, { size: 'sm', stats: false, kit, kitKey: `hud:${m.humanTeam}` }); on.insertAdjacentHTML('beforeend', energy(1));
    el2.querySelector('.ss-c.off')!.appendChild(off); el2.querySelector('.ss-c.on')!.appendChild(on);
    const make = button('Make sub', 'primary small', () => this.confirmSuggestion()); el2.querySelector('.ss-confirm')!.appendChild(make);
    el2.onclick = (e) => { if ((e.target as HTMLElement).closest('.btn')) return; if (this.sugg) { this.sugg.tapOpen = !this.sugg.tapOpen; el2.classList.toggle('open', this.sugg.tapOpen); } };
  }

  /** The pause menu's team page: your side on the pitch as it's playing (each player's card in his place, with his
   *  energy), the bench under it; swap two players to change places, or a bench player onto one on the pitch to
   *  bring him on. With the formation and instructions alongside. */
  private openTeamPage(pauseCard: HTMLElement) {
    const m = this.match; const ti = m.humanTeam ?? 0; const t = m.teams[ti]; const futsal = m.pitch.futsal; const kit = this.kits[ti];
    const body = el('div', 'manage in-match'); const head = el('div', 'manage-head'); const pend = el('div', 'sub-pending');
    const paint = () => {
      const left = t.maxSubs === Infinity ? 'Rolling subs' : `${t.subsLeft()} of ${t.maxSubs} subs left`;
      head.innerHTML = `${crestSvg(t.setup.team, 40)}<div><b>${t.setup.name}</b><span>${left}</span></div>`;
      pend.innerHTML = '';
      for (const p of t.pendingSubs) {
        const row = el('div', 'sp-pend', `<span class="on">▲ ${p.card.shortName}</span><span class="off">▼ ${p.agent.card.shortName}</span>`);
        row.appendChild(button('Cancel', 'small ghost', () => { m.cancelSub(ti, p.agent); paint(); editor.render(); })); pend.appendChild(row);
      }
      if (t.pendingSubs.length) pend.insertAdjacentHTML('afterbegin', (futsal ? '<div class="small muted">Flying subs: on as soon as he is out of the play.</div>' : '<div class="small muted">Made at the next stoppage.</div>'));
      if (!futsal && t.off.length) pend.insertAdjacentHTML('beforeend', `<div class="small muted">Taken off: ${t.off.map((c) => c.shortName).join(', ')}</div>`);
    };
    const energyBar = (e: number) => `<i class="ss-energy lu-e"><em style="width:${Math.round(e * 100)}%" class="${e < 0.4 ? 'low' : e < 0.6 ? 'mid' : ''}"></em></i>`;
    const editor = lineupEditor({
      futsal, formation: () => t.tactics.formation, kit, kitKey: `hud:${ti}`,
      slots: () => t.agents.map((a) => ({ role: a.role, x: a.home.x, z: a.home.z })),
      get: () => t.agents.map((a) => a.card), set: () => {},
      bench: () => t.bench.slice().sort((x, y) => y.rating - x.rating),
      onSwap: (a, b) => {
        const slot = a.kind === 'slot' ? a : b.kind === 'slot' ? b : null; const sub = a.kind === 'sub' ? a : b.kind === 'sub' ? b : null;
        if (a.kind === 'slot' && b.kind === 'slot') return m.swapPositions(ti, t.agents[a.i], t.agents[b.i]);
        if (slot && sub) { const card = t.bench.find((c) => c.id === sub.id); return card ? m.requestSub(ti, t.agents[slot.i], card) : 'Not on the bench.'; }
        return null;
      },
      decorate: (cardEl, c, at) => {
        if (at.kind === 'slot') {
          const ag = t.agents[at.i]; cardEl.insertAdjacentHTML('beforeend', energyBar(ag.energy));
          const p = t.pendingSubs.find((x) => x.agent === ag); if (p) { cardEl.classList.add('going-off'); cardEl.insertAdjacentHTML('beforeend', `<span class="lu-tag on">▲ ${p.card.shortName}</span>`); }
        } else {
          const e = t.benchEnergy.get(c.id); if (e !== undefined) cardEl.insertAdjacentHTML('beforeend', energyBar(e));
          if (t.pendingSubs.some((x) => x.card.id === c.id)) { cardEl.classList.add('coming-on'); cardEl.insertAdjacentHTML('beforeend', '<span class="lu-tag on">Coming on</span>'); }
        }
      },
      onChange: () => paint(),
    });
    const side = el('div', 'manage-side'); paint();
    side.append(head, pend, el('div', 'label bar', 'Tactics'), tacticsPanel(futsal, () => t.tactics, (tt) => { m.setTactics(ti, tt); state.saveTactics(futsal, tt); if (tt.formation) editor.render(); }, false, true));
    body.append(editor.el, side);
    const close = sheet(this.root, futsal ? 'Team · rolling subs' : 'Team · substitutions', body, () => {
      editor.dispose(); focus.setRoot(pauseCard); focus.onBack = () => this.togglePause();
      const b = Array.from(pauseCard.querySelectorAll('.btn')).find((x) => x.textContent?.startsWith('Substitutions')); if (b) b.innerHTML = `Substitutions · Tactics <small>${t.maxSubs === Infinity ? 'rolling' : `${t.subsLeft()} left`}</small>`;
    }, 'xl');
    focus.onBack = () => { if (!editor.cancel()) close(); };
  }

  private togglePause() {
    if (this.ended) return;
    this.paused = !this.paused; this.match.setPaused(this.paused); input.menuMode = this.paused;
    if (this.paused) this.commentary?.hush();
    this.crowd?.setLevel(this.paused ? 0.2 : 1);
    const existing = this.root.querySelector('.modal.pause'); existing?.remove();
    audio.ui(this.paused ? 'open' : 'close');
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
    opts.appendChild(cycleToggle('Commentary', [{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }], () => (state.settings.commentary ? 'on' : 'off'), (v) => { state.saveSettings({ commentary: v === 'on' }); if (this.voices) this.voices.enabled = v === 'on'; }));
    card.appendChild(opts);
    // your side: line-up, substitutions and tactics on one page (the pitch, the bench, the instructions)
    const t0 = this.match.teams[0]; const left = t0.maxSubs === Infinity ? 'rolling' : `${t0.subsLeft()} left`;
    card.appendChild(button(`Substitutions · Tactics <small>${left}</small>`, '', () => this.openTeamPage(card)));
    card.appendChild(button('Settle & leave', 'danger', () => { this.togglePause(); this.onFullTime(true); }));
    if (!isTouchDevice()) card.appendChild(keyboardDiagram(true)); // (the keyboard layout, under the buttons)
    modal.appendChild(card); this.root.appendChild(modal);
    focus.setRoot(card); focus.onBack = () => this.togglePause();
  }

  private onFullTime(early = false) {
    if (this.ended) return; this.ended = true;
    input.menuMode = true; if (early) this.commentary?.hush();
    const m = this.match; if (early) { m.setPaused(true); }
    audio.stopCrowd(); setTimeout(() => this.crowd?.setLevel(0.4, 1.5), 6000); // (the full-time reaction first)
    const p = this.params;
    const script = p.script as MatchScript;
    // The result the game shows: the match as it ended on the pitch (or, leaving early, the result it was heading
    // to). The win shown and reported follows from that scoreline, not from the round's answer.
    const final = early ? script.finalScore : { home: m.teams[0].score, away: m.teams[1].score };
    const tally = !early && m.shootout?.done ? m.shootoutTally() : null;
    const won = matchWon(final, tally ? { home: tally[0].scored, away: tally[1].scored } : null);
    const draw = !won && final.home === final.away && !tally;
    const pens = tally ? ` <small>(${tally[0].scored}–${tally[1].scored} pens)</small>` : !early && m.extraTime ? ' <small>(golden goal, a.e.t.)</small>' : '';
    showResults(this.root, {
      title: won ? 'Victory' : draw ? 'Draw' : 'Defeat',
      detail: `${m.teams[0].setup.short} ${final.home} – ${final.away} ${m.teams[1].setup.short}${pens}`,
      round: p.round, won, score: final.home - final.away,
      note: early ? 'settled early at the scheduled result' : draw ? 'a draw pays nothing' : undefined,
      again: () => app.router.go(p.mode === 'fut' ? 'fut' : p.mode === 'futsal' ? 'futsal' : 'kickoff', undefined, true),
    });
  }

  unmount() { this.gone = true; this.pitchSfx?.dispose(); this.pitchSfx = null; this.stopRain?.(); this.stopRain = null; this.commentary?.dispose(); this.commentary = null; this.crowd?.stop(); this.crowd = null; audio.realCrowd = false; input.menuMode = true; audio.stopCrowd(); app.stage.setScene(null, null); this.view?.dispose(); this.touch?.destroy(); }
}

/** A button that's never pressed (stands in for one the HUD has taken this frame). */
const NO_BUTTON = { down: false, justPressed: false, justReleased: false };
/** Ultimate Team: the cards you own that aren't in the XI. */
function clubBench(xi: PlayerCard[]): PlayerCard[] {
  const inXI = new Set(xi.map((c) => c.id)); let ids: string[] = []; try { ids = club().club.cards; } catch { /* (no club) */ }
  return ids.filter((id) => !inXI.has(id)).map((id) => playerById(id)).filter((c): c is PlayerCard => !!c).sort((a, b) => b.rating - a.rating);
}
