// LumaLab 1.8.1 unit tests: Loop Library catalogue + seamless wrap, AutoPitch Settings (Harmony Mix, Algorithm) on
// track.tune only, the click detectors used by the offline click test, latency-hint default, speed wiring (studio
// lazy-loaded, ruler variable, pinch preview, cached sizes, minified build + modulepreload), the reference mixer and
// Vocal Styles pieces, no ScriptProcessor anywhere, palette / brand rules, version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LOOPS, LOOP_PACKS, findLoop, loopSeconds, loopPattern, loopCaption, loopKey, loopTrackType, LOOP_COLORS, wrapLoop } from '../src/js/model/loops.js';
import { normTune, tuneChain, tuneParams, TUNE_ALGORITHMS, tuneCorrects } from '../src/js/model/tune.js';
import { detectClicks } from '../src/js/dsp/clickdetect.js';
import { resolveLatencyHint } from '../src/js/audio/bluetooth.js';
import { drumPatternLength, notePatternLength } from '../src/js/dsp/music.js';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const walk = (d, out = []) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };
const SRC = new URL('../src/', import.meta.url).pathname;

test('Loop Library: catalogue covers every pack, ids unique, each loop renders a valid pattern in the project key', () => {
  assert.deepEqual(LOOP_PACKS.map(p => p.id), ['drums', 'bass', 'chords', 'melody']);
  for (const p of LOOP_PACKS) assert.ok(LOOPS.filter(l => l.pack === p.id).length >= 3, `${p.id} has at least 3 loops`);
  assert.equal(new Set(LOOPS.map(l => l.id)).size, LOOPS.length, 'unique ids');
  for (const l of LOOPS) {
    assert.equal(findLoop(l.id), l);
    const pat = loopPattern(l, 9, 'minor');
    if (l.kind === 'drums') { assert.ok(pat.rows && Object.values(pat.rows).some(r => r.some(v => v > 0)), `${l.id} has hits`); assert.equal(drumPatternLength(pat, 120), loopSeconds(l, 120), `${l.id} length = ${l.bars} bars`); }
    else { assert.ok(pat.notes.length > 0, `${l.id} has notes`); assert.equal(notePatternLength(pat, 90), loopSeconds(l, 90), `${l.id} length = ${l.bars} bars`); assert.ok(pat.notes.every(n => n.step >= 0 && n.step < pat.steps && n.midi > 20 && n.midi < 110)); }
  }
});

test('Loop Library: chords / bass / melodies follow the key and scale; drums ignore the key', () => {
  const pcs = (l, key, scale) => new Set(loopPattern(l, key, scale).notes.map(n => n.midi % 12));
  const aMinor = new Set([9, 11, 0, 2, 4, 5, 7]), dMajor = new Set([2, 4, 6, 7, 9, 11, 1]);
  for (const l of LOOPS.filter(x => x.kind === 'notes')) {
    for (const pc of pcs(l, 9, 'minor')) assert.ok(aMinor.has(pc), `${l.id} in A minor: ${pc}`);
    for (const pc of pcs(l, 2, 'major')) assert.ok(dMajor.has(pc), `${l.id} in D major: ${pc}`);
  }
  const p = { bpm: 140, key: 9, scale: 'minor' };
  assert.equal(loopCaption(findLoop('chPad'), p), '4 bars · 140 BPM · A minor');
  assert.equal(loopCaption(findLoop('drTrap'), p), '2 bars · 140 BPM · any key');
  assert.notEqual(loopKey(findLoop('chPad'), p, 48000), loopKey(findLoop('chPad'), { ...p, key: 2 }, 48000), 'chords re-render in a new key');
  assert.equal(loopKey(findLoop('drTrap'), p, 48000), loopKey(findLoop('drTrap'), { ...p, key: 2 }, 48000), 'drums are key-free (cached once)');
  assert.equal(loopTrackType(findLoop('bs808')), 'beat'); assert.equal(loopTrackType(findLoop('mlPluck')), 'layers');
  assert.equal(LOOP_COLORS.beat, '#F5A524'); assert.equal(LOOP_COLORS.layers, '#7C6CFF');
});

test('Loop Library: the tail wraps onto the start (seamless, click-free repeat) at a −6 dBFS peak', () => {
  // a decaying tone that starts at zero and rings one loop past the end. 202.5 Hz = 20.25 cycles per loop, so the loop
  // ends mid-wave (a 200 Hz tone ends on a zero crossing, which hid the hard cut from the detector); the ring-out decays
  // to ~2 % so the end of the folded tail is not itself a step.
  const n = 4800, sr = 48000, x = new Float32Array(2 * n);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * 202.5 * i / sr) * Math.exp(-i / 2500) * 0.9;
  const [o] = wrapLoop([x], n);
  assert.equal(o.length, n);
  let pk = 0; for (const v of o) pk = Math.max(pk, Math.abs(v)); assert.ok(Math.abs(pk - 0.5) < 1e-6, `peak ${pk} = −6 dBFS`);
  // looping it: last → first sample is a continuation (the seam is no bigger than an ordinary step)
  const twice = new Float32Array(2 * n); twice.set(o); twice.set(o, n);
  assert.equal(detectClicks([twice], { from: 8, floor: 0.02, ratio: 24 }).clicks, 0, 'no click at the seam');
  const cut = new Float32Array(2 * n); cut.set(x.subarray(0, n)); cut.set(x.subarray(0, n), n); // without the wrap: a hard cut
  assert.ok(detectClicks([cut], { from: 8, floor: 0.02, ratio: 24 }).clicks > 0, 'an unwrapped loop does click (the detector sees it)');
});

test('AutoPitch Settings: Harmony Mix scales harmony voices; Algorithm shapes Classic; both live in track.tune only', () => {
  const t = normTune({}); assert.equal(t.harmonyMix, 1); assert.equal(t.algorithm, 'original');
  assert.deepEqual(TUNE_ALGORITHMS.map(a => a.name), ['Original', 'Smooth', 'Hard']);
  assert.equal(normTune({ harmonyMix: 3 }).harmonyMix, 1); assert.equal(normTune({ harmonyMix: -1 }).harmonyMix, 0); assert.equal(normTune({ algorithm: 'x' }).algorithm, 'original');
  const tr = { id: 't1', fx: [{ id: 'f1', type: 'reverb', enabled: true, params: {} }], tune: normTune({ enabled: true, mode: 'choir' }) };
  const h = () => tuneChain(tr).find(f => f.type === 'harmony').params;
  const full = h().thirdUp; tr.tune.harmonyMix = 0.5; assert.ok(Math.abs(h().thirdUp - full / 2) < 1e-3, 'Harmony Mix 50 % halves the voices');
  tr.tune.harmonyMix = 0; assert.equal(h().thirdUp, 0);
  assert.equal(tr.fx.length, 1, 'track.fx untouched'); assert.ok(tuneChain(tr).every(f => f.tune), 'everything Tune makes is marked Tune');
  const c = normTune({ enabled: true, mode: 'classic', strength: 0.85 }); assert.ok(tuneCorrects(c));
  const o = tuneParams(c), sm = tuneParams({ ...c, algorithm: 'smooth' }), hd = tuneParams({ ...c, algorithm: 'hard' });
  assert.ok(sm.speed > o.speed && sm.flex > o.flex, 'Smooth = slower, glidier'); assert.equal(hd.speed, 0); assert.equal(hd.flex, 0);
  // defaults leave 1.8.0 chains exactly as they were
  const tr2 = { id: 't2', fx: [], tune: normTune({ enabled: true, mode: 'duet' }) }, a = JSON.stringify(tuneChain(tr2));
  tr2.tune = normTune({ ...tr2.tune, harmonyMix: 1, algorithm: 'original' }); assert.equal(JSON.stringify(tuneChain(tr2)), a);
});

test('crackle: no ScriptProcessor anywhere, playback buffer by default, AudioWorklet capture for media import', () => {
  for (const f of walk(SRC).filter(f => f.endsWith('.js') && !f.includes('/vendor/'))) assert.ok(!/createScriptProcessor|onaudioprocess/.test(readFileSync(f, 'utf8')), `${f} uses no ScriptProcessor`);
  assert.equal(resolveLatencyHint({}), 'playback'); assert.equal(resolveLatencyHint({ latencyHint: 'auto', monitoring: true }), 'interactive');
  assert.match(read('src/js/audio/engine.js'), /latencyHint: opts\.latencyHint \|\| 'playback'/);
  assert.match(read('src/js/audio/media-import.js'), /new AudioWorkletNode\(ctx, 'lumalab-capture'/);
  const ct = read('src/js/audio/clicktest181.js');
  for (const s of ['detectClicks', 'hpSpike', 'tune', 'fx', 'master', 'splitClip', 'toggleClipLoop', 'clickControl']) assert.ok(ct.includes(s), `click test covers ${s}`);
});

test('click detector: clean sines, fades and ramps pass; a 1.5 ms dropout and a hard cut are caught', () => {
  const sr = 48000, n = sr, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * 330 * i / sr) * Math.min(1, i / (0.006 * sr), (n - i) / (0.006 * sr));
  assert.equal(detectClicks([x]).clicks, 0);
  const y = x.slice(); y.fill(0, 20000, 20072); assert.ok(detectClicks([y]).clicks > 0, 'dropout found');
  const z = x.slice(); for (let i = 30000; i < n; i++) z[i] = 0; assert.ok(detectClicks([z]).clicks > 0, 'hard stop found');
});

test('speed: studio is lazy-loaded + prefetched, ruler by one CSS variable, pinch preview by transform, no forced layout per frame', () => {
  const main = read('src/js/main.js'), st = read('src/js/ui/studio.js'), views = read('src/js/ui/views.js');
  assert.ok(!/^import [^;]*from '\.\/ui\/studio\.js'/m.test(main), 'main.js does not import the studio statically');
  assert.ok(!/^import [^;]*from '\.\/studio\.js'/m.test(views), 'views.js does not import the studio statically');
  assert.match(main, /import\('\.\/ui\/studio\.js'\)/); assert.match(main, /requestIdleCallback/);
  assert.match(st, /left:calc\(var\(--bpx\) \* \$\{i\}\)/); assert.match(st, /function paintRuler/);
  assert.match(st, /function previewBegin/); assert.match(st, /translate3d\(/); assert.match(st, /scaleX\(/);
  assert.match(st, /tlInnerW \? tlInnerW - mainWidth\(\)/, 'follow-scroll uses cached sizes (no scrollWidth / clientWidth read per frame)');
  assert.match(st, /\(meterTick\+\+ & 1\) === 0/, 'meters at ~30 fps');
  const b = read('scripts/build-web.mjs'); assert.match(b, /transformSync/); assert.match(b, /modulepreload/); assert.match(b, /LUMALAB_NO_MINIFY/);
  assert.match(read('src/js/ui/views.js'), /hero-264\.webp/);
  const acc = read('src/js/ui/account.js'); assert.match(acc, /lumalab\.acct\.prof\./); assert.match(acc, /renderSignedIn\(el, body, cu\)/);
  assert.match(read('src/css/v181.css'), /#tl \{ contain: layout paint; \}/);
});

test('reference screens: Vocal Styles knob for every style + drag bubble + key row, AutoPitch Settings card, mixer rows', () => {
  const vs = read('src/js/ui/vocalstyles.js');
  assert.match(vs, /data-vsaknob/); assert.match(vs, /data-vstip/); assert.match(vs, /'Pitch Correction Intensity'/); assert.match(vs, /'Style Intensity'/);
  assert.match(vs, /AutoDetect Key/); assert.match(vs, /data-vscustom/); assert.match(vs, /Major Pentatonic/);
  const tu = read('src/js/ui/tune.js'); assert.match(tu, /AutoPitch Settings/); assert.match(tu, /data-aphm/); assert.match(tu, /data-apalg/);
  const st = read('src/js/ui/studio.js'); assert.match(st, /data-mxautomix/); assert.match(st, /data-mstoggle/); assert.match(st, /function panKnob|const panKnob/); assert.match(st, /Loop Library/);
});

test('brand + palette: LumaLab only, studio palette kept, every new control ≥ 44 px', () => {
  const css = read('src/css/v181.css');
  for (const f of ['src/js/ui/loops.js', 'src/js/model/loops.js', 'src/js/ui/vocalstyles.js', 'src/js/ui/tune.js', 'src/css/v181.css']) assert.ok(!/bandlab/i.test(read(f)), `${f}: no other app's name`);
  for (const c of ['#0C0E14', '#161A23', '#202532', '#F2F4F8', '#8C93A5', '#7C6CFF', '#F5A524']) assert.ok(css.includes(c), `palette ${c}`);
  for (const sel of ['.lp-play, .lp-add { width: 44px; height: 44px', '.vs8-keys button, .vs8-scales button { flex: none; min-height: 44px', '.ap-set-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px', '.mx8 .ms8 button { min-width: 44px']) assert.ok(css.includes(sel), sel);
});

test('version 1.8.x everywhere, in sync (1.8.2: not pinned)', () => {
  const ver = JSON.parse(read('package.json')).version; assert.match(ver, /^1\.8\.\d+$/);
  assert.equal(JSON.parse(read('package-lock.json')).version, ver);
  assert.ok(read('src/js/theme.js').includes(`VERSION = '${ver}'`));
  assert.match(read('android/app/build.gradle'), /versionCode 108\d\d/); assert.ok(read('android/app/build.gradle').includes(`versionName "${ver}"`));
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.1 — 2026-12-31/m);
});
