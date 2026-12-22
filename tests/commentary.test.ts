import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commentate, manifest } from './helpers/commentate';

test('the commentary box: one voice at a time, every goal called, no line twice running', () => {
  for (const [mode, seed] of [['kickoff', 'c1'], ['futsal', 'c2']] as const) {
    const { said, goals, t } = commentate(mode, seed);
    // a voice never talks over itself, and the two only overlap a moment (one coming in over the end of the other's
    // line); a bigger moment cuts the last line short instead
    for (let i = 1; i < said.length; i++) {
      const p = said[i - 1]; const end = p.stoppedAt ?? p.t + p.len; const over = end - said[i].t;
      if (over <= 1e-6) continue;
      assert.notEqual(said[i].first, p.last, `${mode}: "${said[i].what.join(' ')}" at ${said[i].t.toFixed(2)}: the same voice over itself`);
      assert.ok(over <= 0.25 + 1e-6, `${mode}: "${said[i].what.join(' ')}" at ${said[i].t.toFixed(2)} talks ${over.toFixed(2)} s over "${p.what.join(' ')}"`);
    }
    // they pick up from each other quickly: when one voice follows the other (within a second: a longer silence is the
    // game going quiet, not a handover), mostly within a third of a second
    const turns = said.slice(1).map((s, i) => [said[i], s] as const).filter(([p, s]) => p.last !== s.first && p.stoppedAt === undefined && s.t - (p.t + p.len) < 1).map(([p, s]) => s.t - (p.t + p.len));
    assert.ok(turns.filter((g) => g <= 0.34).length / turns.length > 0.6, `${mode}: handovers ${turns.map((g) => g.toFixed(2)).join(' ')}`);
    assert.ok(turns.some((g) => g < 0), `${mode}: one sometimes comes in over the end of the other`);
    // the welcome (or the two of them introducing themselves), with both teams named
    const w = said[0].what; const ti = w.indexOf('team:lon-royals');
    assert.ok(w[0].startsWith('intro.open') || w[0].startsWith('x.intro.'), `${mode}: opens with a welcome: ${w.join(' ')}`);
    assert.ok(ti > 0 && w[ti + 1] === 'team:mad-blancos', `${mode}: the intro names the teams: ${w.join(' ')}`);
    // every goal: the call comes at once
    for (const g of goals) assert.ok(said.some((s) => s.t >= g && s.t < g + 0.3 && s.what[0].startsWith('goal.')), `${mode}: the goal at ${g.toFixed(1)} is called`);
    // a variety of things, and the same line never twice in a row
    const cats = new Set(said.flatMap((s) => s.what.map((w) => w.split(':')[0])));
    for (const c of ['intro', 'name', 'x.', 'halftime', 'fulltime']) assert.ok([...cats].some((k) => k.startsWith(c)), `${mode}: says ${c}`);
    const lastOf = new Map<string, string>();
    for (const s of said) s.what.forEach((w, i) => {
      if (w.startsWith('name') || w.startsWith('team') || w.startsWith('x.') || (manifest.lines[w]?.length ?? 0) < 2) return;
      assert.notEqual(lastOf.get(w), s.keys[i], `${mode}: the same "${w}" line twice running`); lastOf.set(w, s.keys[i]);
    });
    // talking, but not non-stop: between a fifth and two thirds of the time
    const talk = said.reduce((s, x) => s + ((x.stoppedAt ?? x.t + x.len) - x.t), 0) / t;
    assert.ok(talk > 0.2 && talk < 0.67, `${mode}: talks ${(talk * 100).toFixed(0)}% of the time`);
    // both voices are heard
    assert.ok(said.some((s) => s.who.includes('C')) && said.some((s) => s.who.includes('L')), `${mode}: both voices`);
  }
});

test('the commentary audio: every file the manifest points into exists, and is fetched by its content hash', async () => {
  const { readFileSync } = await import('node:fs'); const { createHash } = await import('node:crypto');
  const files = [manifest.files.L, manifest.files.C, ...Object.values(manifest.teams).map((t) => t.file)];
  for (const f of files) {
    const bytes = readFileSync(new URL(`../public/commentary/${f}`, import.meta.url));
    // the hash is what keeps a cached manifest and its audio together (the service worker serves both from cache)
    assert.equal(manifest.hash?.[f], createHash('sha1').update(bytes).digest('hex').slice(0, 12), `${f}: the manifest's hash matches the file`);
    // and every clip sits inside its file, starting on an MP3 frame
    const spans = f === manifest.files.L || f === manifest.files.C
      ? Object.values(manifest.lines).flat().filter(([who]) => manifest.files[who] === f).map(([, o, n]) => [o, n])
      : Object.values(manifest.teams).filter((t) => t.file === f).flatMap((t) => [t.home, t.away, ...Object.values(t.players).flat()]).map(([o, n]) => [o, n]);
    for (const [o, n] of spans) {
      assert.ok(o + n <= bytes.length, `${f}: a clip at ${o} runs past the end`);
      assert.ok(bytes[o] === 0xff || (bytes[o] === 0x49 && bytes[o + 1] === 0x44), `${f}: the clip at ${o} starts on an MP3 frame or ID3 tag`);
    }
  }
});

test('the exchanges: a cue in lines.txt times the reply, a cut-in silences the voice it cuts', async () => {
  const { CommentaryDirector, timeline } = await import('../src/commentary/director');
  const { CommentaryVoices } = await import('../src/commentary/voices');
  const bank = CommentaryVoices.fromManifest(manifest);
  // the cues made it through the manifest
  const cues = Object.entries(manifest.lines).filter(([c]) => c.startsWith('x.')).flatMap(([, l]) => l.map((e) => e[4]).filter(Boolean));
  assert.ok(cues.some((c) => c && 'gap' in c && c.gap < 0), 'some replies come in over the line before');
  assert.ok(cues.some((c) => c && 'cut' in c), 'and some cut in');
  // an exchange with a cut: played as the director plays it
  const lines = bank.lines('x.general.14'); assert.equal(lines.length, 3);
  const played: { gap: number; cut?: boolean }[][] = [];
  const voice = { play: (p: { gap: number; cut?: boolean }[]) => played.push(p.map(({ gap, cut }) => ({ gap, cut }))), stop() {} };
  const m = { on: () => () => {}, phase: 'kickoff', teams: [{ score: 0 }, { score: 0 }], half: 1, frac: 0.5, pitch: { futsal: false }, ball: { owner: null } };
  const d = new CommentaryDirector(m as never, bank, voice, () => 0.5);
  (d as unknown as { say: (c: unknown[], p: number, f: number) => void }).say(lines, 0.8, 2); for (let i = 0; i < 30 && !played.length; i++) d.update(1 / 60);
  const p = played[0]; assert.ok(p, 'the exchange was said');
  const cut = (lines[1].cue as { cut: number }).cut;
  assert.ok(p[1].cut && Math.abs(p[1].gap + (1 - cut) * lines[0].d) < 1e-9, 'the interruption comes that far into the first line');
  const parts = lines.map((clip, i) => ({ clip, ...p[i] }));
  const { start, end } = timeline(parts);
  assert.ok(Math.abs(start[1] - cut * lines[0].d) < 1e-9 && end >= start[2] + lines[2].d - 1e-9, `timeline ${start.map((x) => x.toFixed(2))} end ${end.toFixed(2)}`);
});

test('the commentary box: before kick-off they usually introduce themselves by name, then the teams', () => {
  let intros = 0; const used = new Set<string>();
  // (seeds well apart: the box's seeded dice give near-identical first throws for seeds a letter apart)
  for (const seed of ['harbour', 'quill', 'tangerine', 'velvet', 'oxbow', 'meridian', 'falcon', 'zephyr', 'lantern', 'copper', 'orchid', 'basalt']) {
    const { said } = commentate('kickoff', seed, 0.5);
    const w = said[0].what;
    if (!w[0].startsWith('x.intro.')) continue;
    intros++; used.add(w[0]);
    assert.ok(said[0].who.includes('L') && said[0].who.includes('C'), `both of them speak in it: ${w.join(' ')}`);
    const m = w.indexOf(w.find((x) => x.startsWith('intro.match'))!);
    assert.ok(m > 0 && w[m + 1] === 'team:lon-royals' && w[m + 2] === 'team:mad-blancos', `then the teams: ${w.join(' ')}`);
  }
  assert.ok(intros >= 8, `introductions in ${intros} of 12 matches`);
  assert.ok(used.size >= 3, `more than one opening: ${[...used].join(' ')}`);
});
