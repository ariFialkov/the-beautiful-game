import type { CamStyle } from '../render/camera';
import type { ControlPrefs } from '../game/match';
import { normalizeTactics, type Tactics } from '../game/tactics';
import { resolveLineup, type SavedLineup } from '../game/lineup';
import type { PlayerCard } from '@shared/types';

export interface Settings {
  sound: boolean;
  quality: 'auto' | 'low' | 'high';
  cameraHeight: number; // 0.6..1.6 multiplier
  showTouch: 'auto' | 'on' | 'off';
  vibration: boolean;
  /** The two-voice match commentary. */
  commentary: boolean;
  /** The menus' music. */
  music: boolean;
  /** Match camera for 11-a-side games, and for futsal. */
  camera: CamStyle;
  cameraFutsal: CamStyle;
  /** Controller assistance and player switching. */
  controls: ControlPrefs;
}

type Listener = () => void;

class AppState {
  settings: Settings = { sound: true, quality: 'auto', cameraHeight: 1, showTouch: 'auto', vibration: true, commentary: true, music: true, camera: 'tele', cameraFutsal: 'end', controls: { pass: 'assisted', shot: 'assisted', switching: 'auto' } };
  homeTeamId = 'lon-royals';
  awayTeamId = 'mad-blancos';
  /** Free Kick: the player who takes yours (his club is your side). Empty: your team's best striker of the ball. */
  fkPlayerId = '';
  /** The amount to play, in the platform's minor units (0: not chosen yet, so the session's default is used). */
  stake = 0;
  /** Match conditions preference: 'random' or a surface id. */
  conditions = 'random';
  /** Your formation and team instructions: one set for 11-a-side, one for futsal. */
  tactics: Tactics = normalizeTactics(undefined, false);
  tacticsFutsal: Tactics = normalizeTactics(undefined, true);
  /** Line-ups you've changed, by side (11-a-side and futsal kept apart): see game/lineup.ts. */
  lineups: Record<string, SavedLineup> = {};
  private listeners = new Set<Listener>();

  constructor() {
    try { const s = localStorage.getItem('tbg.settings'); if (s) { const o = JSON.parse(s); this.settings = { ...this.settings, ...o, controls: { ...this.settings.controls, ...(o.controls ?? {}) } }; } } catch { /* ignore */ }
    try { const t = localStorage.getItem('tbg.tactics'); if (t) { const o = JSON.parse(t); this.tactics = normalizeTactics(o.full, false); this.tacticsFutsal = normalizeTactics(o.futsal, true); } } catch { /* ignore */ }
    try { const l = localStorage.getItem('tbg.lineups'); if (l) { const o = JSON.parse(l); if (o && typeof o === 'object') for (const [k, v] of Object.entries(o as Record<string, SavedLineup>)) if (v && typeof v.f === 'string' && Array.isArray(v.ids)) this.lineups[k] = { f: v.f, ids: v.ids.map(String) }; } } catch { /* ignore */ }
    try { const t = localStorage.getItem('tbg.teams'); if (t) { const o = JSON.parse(t); this.homeTeamId = o.home ?? this.homeTeamId; this.awayTeamId = o.away ?? this.awayTeamId; this.stake = Number.isFinite(o.amount) ? o.amount : this.stake; this.conditions = o.conditions ?? this.conditions; this.fkPlayerId = typeof o.fk === 'string' ? o.fk : ''; } } catch { /* ignore */ }
  }
  subscribe(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const l of this.listeners) l(); }
  saveSettings(patch: Partial<Settings>) { this.settings = { ...this.settings, ...patch }; try { localStorage.setItem('tbg.settings', JSON.stringify(this.settings)); } catch { /* (storage blocked) */ } this.emit(); }
  tacticsFor(futsal: boolean) { return futsal ? this.tacticsFutsal : this.tactics; }
  saveTactics(futsal: boolean, t: Partial<Tactics>) {
    if (futsal) this.tacticsFutsal = normalizeTactics({ ...this.tacticsFutsal, ...t }, true); else this.tactics = normalizeTactics({ ...this.tactics, ...t }, false);
    try { localStorage.setItem('tbg.tactics', JSON.stringify({ full: this.tactics, futsal: this.tacticsFutsal })); } catch { /* (storage blocked) */ }
  }
  /** The line-up a side plays with your current formation (the one you set up, or its usual one). */
  lineupFor(teamId: string, futsal: boolean): PlayerCard[] { return resolveLineup(teamId, futsal, this.tacticsFor(futsal).formation, this.lineups[`${futsal ? 'fs' : 'xi'}:${teamId}`]); }
  /** Keep a side's line-up (card per slot of the current formation); null goes back to its usual one. */
  saveLineup(teamId: string, futsal: boolean, cards: PlayerCard[] | null) {
    const key = `${futsal ? 'fs' : 'xi'}:${teamId}`;
    if (cards) this.lineups[key] = { f: this.tacticsFor(futsal).formation, ids: cards.map((c) => c.id) }; else delete this.lineups[key];
    try { localStorage.setItem('tbg.lineups', JSON.stringify(this.lineups)); } catch { /* (storage blocked) */ }
  }
  saveTeams() { try { localStorage.setItem('tbg.teams', JSON.stringify({ home: this.homeTeamId, away: this.awayTeamId, amount: this.stake, conditions: this.conditions, fk: this.fkPlayerId })); } catch { /* (storage blocked) */ } }
}

export const state = new AppState();
export const isTouchDevice = () => matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
/** A plain count (club coins, ratings): not for money, which is shown with `money()` in the session's own format. */
export const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
