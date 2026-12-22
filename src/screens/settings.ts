import type { Screen } from '../app/router';
import { app } from '../main';
import { state } from '../app/state';
import { rounds, money, history } from '../app/platform';
import { STANDINGS, STANDING_LABEL } from '@shared/pickone';
import { audio } from '../app/audio';
import { el, topbar, cycleToggle, CONTROL_OPTIONS, keyboardDiagram, oddsText } from '../ui/components';
import { CAM_STYLES } from '../render/camera';
import { Showcase } from '../render/showcase';
import { TEAM_BY_ID, rosterOf, startingXI } from '@shared/teams';
import { focus } from '../ui/focus';
import { openCredits } from '../ui/credits';
import { input } from '../input/input';

export class SettingsScreen implements Screen {
  private off: (() => void) | null = null;
  mount(root: HTMLElement) {
    const sc = new Showcase(app.stage, '#1557ff');
    const t = TEAM_BY_ID[state.homeTeamId]; const xi = startingXI(rosterOf(t.id));
    sc.setPlayers([{ card: xi[0], kit: { ...t.away, pattern: 'solid' }, kitKey: `${t.id}:gk`, keeper: true }, { card: xi[9], kit: t.home, kitKey: `${t.id}:h` }]);
    app.stage.setScene(sc.scene, (dt, tm) => sc.frame(dt, tm, 0.8));
    const screen = el('div', 'screen screen-dim scroll');
    screen.appendChild(topbar('Settings', () => app.router.back()));
    const grid = el('div', 'settings-grid');

    const prefs = el('div', 'panel col'); prefs.appendChild(el('div', 'label bar', 'Preferences'));
    const toggle = (label: string, get: () => string, cycle: () => void) => { const b = el('button', 'toggle'); b.setAttribute('data-focus', ''); const render = () => { b.innerHTML = `<span>${label}</span><span class="state">${get()}</span>`; b.classList.toggle('off', /off/i.test(get())); }; render(); b.addEventListener('click', () => { cycle(); render(); audio.ui('toggle'); }); return b; };
    prefs.appendChild(toggle('Sound', () => state.settings.sound ? 'On' : 'Off', () => { state.saveSettings({ sound: !state.settings.sound }); audio.setEnabled(state.settings.sound); }));
    prefs.appendChild(toggle('Graphics', () => state.settings.quality.toUpperCase(), () => { const q = state.settings.quality; state.saveSettings({ quality: q === 'auto' ? 'high' : q === 'high' ? 'low' : 'auto' }); app.stage.applyQuality(); }));
    prefs.appendChild(toggle('Touch controls', () => state.settings.showTouch.toUpperCase(), () => { const q = state.settings.showTouch; state.saveSettings({ showTouch: q === 'auto' ? 'on' : q === 'on' ? 'off' : 'auto' }); }));
    prefs.appendChild(toggle('Music', () => state.settings.music ? 'On' : 'Off', () => state.saveSettings({ music: !state.settings.music })));
    prefs.appendChild(toggle('Commentary', () => state.settings.commentary ? 'On' : 'Off', () => state.saveSettings({ commentary: !state.settings.commentary })));
    prefs.appendChild(toggle('Vibration', () => state.settings.vibration ? 'On' : 'Off', () => state.saveSettings({ vibration: !state.settings.vibration })));
    prefs.appendChild(toggle('Camera height', () => `${Math.round(state.settings.cameraHeight * 100)}%`, () => { const v = state.settings.cameraHeight; state.saveSettings({ cameraHeight: v >= 1.4 ? 0.7 : Math.round((v + 0.15) * 100) / 100 }); }));
    // the people whose recordings, music and voices the game uses (some licences ask to be credited, so they're here)
    const cr = el('button', 'toggle'); cr.setAttribute('data-focus', ''); cr.innerHTML = '<span>Credits</span><span class="state">View</span>';
    cr.addEventListener('click', () => openCredits(screen, () => { focus.setRoot(screen); focus.onBack = () => app.router.back(); }));
    prefs.appendChild(cr);
    grid.appendChild(prefs);

    // Camera and controller settings (also in the pause menu during a match)
    const cam = el('div', 'panel col'); cam.appendChild(el('div', 'label bar', 'Camera & controller'));
    const save = (patch: Partial<typeof state.settings.controls>) => state.saveSettings({ controls: { ...state.settings.controls, ...patch } });
    cam.appendChild(cycleToggle('Camera (11-a-side)', CAM_STYLES, () => state.settings.camera, (v) => state.saveSettings({ camera: v })));
    cam.appendChild(cycleToggle('Camera (futsal)', CAM_STYLES, () => state.settings.cameraFutsal, (v) => state.saveSettings({ cameraFutsal: v })));
    cam.appendChild(cycleToggle('Passing assistance', CONTROL_OPTIONS.pass, () => state.settings.controls.pass, (v) => save({ pass: v })));
    cam.appendChild(cycleToggle('Shooting assistance', CONTROL_OPTIONS.shot, () => state.settings.controls.shot, (v) => save({ shot: v })));
    cam.appendChild(cycleToggle('Player switching', CONTROL_OPTIONS.switching, () => state.settings.controls.switching, (v) => save({ switching: v })));
    cam.appendChild(el('p', 'small muted', 'Tele is a tight broadcast view; High Broadcast shows more of the pitch; Ball Cam is low and close; End-to-End sits behind your team. Semi assistance gives you more control (and less help) over pass pace and shot placement.'));
    grid.appendChild(cam);

    const ctl = el('div', 'panel col wide'); ctl.appendChild(el('div', 'label', `Controls · ${input.gamepadConnected ? (input.gamepadKind === 'playstation' ? 'PS5 controller connected' : 'Xbox controller connected') : 'no controller detected'}`));
    const ps = input.gamepadKind === 'playstation';
    ctl.appendChild(el('p', 'small muted', 'Keyboard: your left hand moves, your right hand plays. The right-hand keys sit in the same diamond as a controller\'s buttons (I top, J left, L right, K bottom), with U and O as the bumpers above them.'));
    ctl.appendChild(keyboardDiagram());
    const rows: Array<[string, string, string, string]> = [
      ['Move', 'WASD', 'Left stick / D-pad', 'Joystick (anywhere on the left)'],
      ['Sprint', 'Shift', ps ? 'R2' : 'RT', 'Push the stick into its outer ring'],
      ['Skill moves', 'Hold Space + WASD (or Arrows)', 'Right stick', 'Swipe the open right side'],
      ['Pass · Defending: switch player (hold: contain & jockey)', 'K', ps ? '✕' : 'A', 'Pass / Press'],
      ['Driven pass', 'O + K', ps ? 'R1 + ✕' : 'RB + A', 'Slide your thumb on Pass'],
      ['Power shot (hold for power) · Standing tackle', 'L', ps ? '○' : 'B', 'Shoot / Tackle'],
      ['Low driven shot (tap, then hold)', 'L L', ps ? '○ ○' : 'B B', 'Shoot ×2'],
      ['Finesse shot', 'O + L', ps ? 'R1 + ○' : 'RB + B', 'Slide Shoot sideways'],
      ['Chip shot', 'U + L', ps ? 'L1 + ○' : 'LB + B', 'Slide Shoot up'],
      ['Through ball (U + I: lofted)', 'I', ps ? '△' : 'Y', 'Through (slide up: lofted)'],
      ['Cross / lofted pass (hold: lower and harder) · Slide tackle', 'J', ps ? '□' : 'X', 'Cross'],
      ['Switch player', 'K (defending)', ps ? 'L1' : 'LB', 'Switch (defending)'],
      ['Shield (hold)', 'H', ps ? 'L2' : 'LT', '—'],
      ['Free kick curl', 'U / O', ps ? 'L1 / R1' : 'LB / RB', 'Curl buttons'],
      ['Pause', 'Esc / P', 'Options / Menu', 'II'],
      ['Menus', 'Arrows · Enter · Esc', 'D-pad · A/✕ · B/○', 'Tap'],
    ];
    const table = el('table', 'controls-table'); table.innerHTML = `<tr><td></td><td><b>Keyboard</b></td><td><b>Controller</b></td><td><b>Touch</b></td></tr>` + rows.map((r) => `<tr><td>${r[0]}</td><td><kbd>${r[1]}</kbd></td><td><kbd>${r[2]}</kbd></td><td>${r[3]}</td></tr>`).join('');
    ctl.appendChild(table); grid.appendChild(ctl);

    // Where results come from, and what each price is: read from the platform session, nothing of the game's own.
    const fair = el('div', 'panel col red'); fair.appendChild(el('div', 'label bar', 'Fair play'));
    fair.appendChild(el('p', 'small muted', 'Every round is played on the platform\'s game server: it takes the amount you play, decides the result and pays the win. The match you then play shows that result; nothing you do on the pitch, and nothing on this device, can change what a round pays. Your team\'s standing against its rival sets the price:'));
    const prices = el('div', 'col');
    const paint = () => {
      prices.innerHTML = '';
      if (!rounds.options.length) { prices.appendChild(el('div', 'small muted', rounds.status === 'connecting' || rounds.status === 'idle' ? 'Connecting to the platform…' : 'Not connected to the platform.')); return; }
      for (const st of STANDINGS) { const pr = rounds.price(st)!; prices.appendChild(el('div', 'kv', `<span class="k">${STANDING_LABEL[st]}</span><span class="v">win pays ${oddsText(pr.odds)} · ${(pr.p * 100).toFixed(0)}% of rounds</span>`)); }
      if (rounds.rtp !== null) prices.appendChild(el('div', 'kv', `<span class="k">Return to player</span><span class="v">${(rounds.rtp * 100).toFixed(2).replace(/\.?0+$/, '')}%</span>`));
      prices.appendChild(el('div', 'kv', `<span class="k">Session</span><span class="v">${rounds.demo ? 'Demo play' : 'Real play'}</span>`));
    };
    paint(); fair.appendChild(prices);
    const played = history();
    const hist = el('div', 'col'); hist.innerHTML = `<div class="label">Recent rounds on this device</div>` + (played.length ? played.map((r) => `<div class="row small"><span class="grow">${r.mode} · ${oddsText(r.odds)} <span class="round-ref">${String(r.roundId).slice(0, 8)}</span></span><span>${money(r.stake)} → <b style="color:${r.paid > 0 ? 'var(--gold)' : 'var(--muted)'}">${money(r.paid)}</b></span></div>`).join('') : `<div class="small muted">No rounds yet.</div>`);
    fair.appendChild(hist);
    grid.appendChild(fair);
    let was = rounds.status; this.off = state.subscribe(() => { if (rounds.status !== was) { was = rounds.status; paint(); } });

    screen.appendChild(grid);
    root.appendChild(screen);
    focus.setRoot(screen); focus.onBack = () => app.router.back();
  }
  unmount() { this.off?.(); this.off = null; app.stage.setScene(null, null); }
}
