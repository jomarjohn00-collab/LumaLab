// LumaLab 1.6.7 unit tests: scales, AutoPitch humanize, AutoPitch styles, parallel Splitter (exact equivalence),
// fast split, worker pool sizing, Bluetooth latency compensation, lyrics auto-scroll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCALES, SCALE_LABELS, keyLabel, tunerScale, nearestScaleNote } from '../src/js/dsp/scales.js';
import { AutoTuneCore, humanizedSpeed } from '../src/js/dsp/autotune.js';
import { STYLE_GROUPS, EFFECTS, styleChain, defaultParams } from '../src/js/model/effects-def.js';
import { maskSeparate, centerMasks, splitJobs, addPartial, fastAccompaniment, splitterPoolSize, frameCount } from '../src/js/dsp/splitter.js';
import { compensationMs, latencyHintFor, looksBluetooth, BT_DEFAULT_LATENCY_MS } from '../src/js/audio/bluetooth.js';
import { lyricsScrollTarget } from '../src/js/model/lyrics-scroll.js';

test('scales: 12 scales with labels, modes are rotations of major, tunerScale falls back to chromatic', () => {
  for (const k of ['chromatic', 'major', 'minor', 'harmonicMinor', 'melodicMinor', 'majorPentatonic', 'minorPentatonic', 'blues', 'dorian', 'mixolydian', 'phrygian', 'lydian']) { assert.ok(SCALES[k], k); assert.ok(SCALE_LABELS[k], k); }
  const rot = (s, n) => s.map(x => (x - s[n] + 12) % 12).sort((a, b) => a - b);
  assert.deepEqual(rot(SCALES.major, 1), SCALES.dorian); assert.deepEqual(rot(SCALES.major, 2), SCALES.phrygian);
  assert.deepEqual(rot(SCALES.major, 3), SCALES.lydian); assert.deepEqual(rot(SCALES.major, 4), SCALES.mixolydian);
  assert.equal(tunerScale('nope'), 'chromatic'); assert.equal(tunerScale('dorian'), 'dorian'); assert.equal(tunerScale(undefined), 'chromatic');
  assert.equal(keyLabel(7, 'minor'), 'G min'); assert.equal(keyLabel(0, 'major'), 'C maj');
  assert.equal(nearestScaleNote(61.2, 0, 'blues'), 60); // C# is not in C blues -> C (60) or D# (63): C is nearer
  assert.deepEqual(EFFECTS.autotune.params.scale.options?.map?.(o => o[0])?.sort() ?? Object.keys(SCALE_LABELS).sort(), [...Object.keys(SCALE_LABELS), 'custom'].sort()); // 1.7.1: + Custom scale
});

test('AutoPitch humanize: same speed at note starts, slower retune on held notes, more vibrato survives', () => {
  assert.equal(humanizedSpeed(20, 1, 50), 20); assert.equal(humanizedSpeed(20, 0, 900), 20);
  assert.equal(humanizedSpeed(20, 1, 280), 270); assert.equal(humanizedSpeed(20, 0.5, 2000), 145);
  // a held 220 Hz note with ±40 cent vibrato: count how far the output pitch wanders with humanize 0 vs 1
  const sr = 32000, n = sr * 1.5, run = humanize => {
    const at = new AutoTuneCore(sr, { key: 9, scale: 'chromatic', strength: 1, speed: 5, humanize }); let ph = 0; const out = new Float32Array(n), inp = new Float32Array(n);
    for (let i = 0; i < n; i++) { const f = 220 * Math.pow(2, 0.4 / 12 * Math.sin(2 * Math.PI * 5.5 * i / sr)); ph += 2 * Math.PI * f / sr; inp[i] = 0.5 * Math.sin(ph); }
    const shifts = []; for (let i = 0; i < n; i += 128) { at.process(inp.subarray(i, i + 128), out.subarray(i, i + 128)); if (i > sr * 0.6) shifts.push(at.curShift); }
    return Math.max(...shifts) - Math.min(...shifts);
  };
  const hard = run(0), human = run(1);
  assert.ok(hard > 0.3, `hard tune corrects the vibrato (shift range ${hard.toFixed(2)} st)`);
  assert.ok(human < hard * 0.6, `humanize leaves the vibrato (${human.toFixed(2)} < ${hard.toFixed(2)})`);
});

test('AutoPitch styles: many styles in categories, original unique names, every param exists, humanize allowed', () => {
  const all = STYLE_GROUPS.flatMap(g => g.styles); const names = all.map(s => s.name);
  assert.ok(STYLE_GROUPS.length >= 8, `${STYLE_GROUPS.length} categories`); assert.ok(all.length >= 35, `${all.length} styles`);
  assert.equal(new Set(names).size, names.length, 'unique names');
  for (const s of all) for (const [t, p] of s.chain) { assert.ok(EFFECTS[t], `${s.name}: ${t}`); for (const k of Object.keys(p)) assert.ok(k in EFFECTS[t].params, `${s.name}: ${t}.${k}`); }
  assert.ok(all.filter(s => s.chain.some(([t]) => t === 'autotune')).length >= 28, 'most styles carry AutoPitch');
  const v = styleChain(all.find(s => s.name === 'Velvet'), 0.5, { key: 7, scale: 'dorian' });
  const at = v.find(f => f.type === 'autotune'); assert.equal(at.params.key, 7); assert.equal(at.params.scale, 'dorian'); assert.equal(at.params.humanize, 0.6);
  assert.equal(defaultParams('autotune').humanize, 0);
  for (const f of ['README.md', 'src/js/ui/studio.js', 'src/js/ui/views.js', 'src/js/ui/autopitch.js', 'src/js/model/effects-def.js', 'src/css/app.css']) assert.ok(!/bandlab/i.test(readFileSync(new URL('../' + f, import.meta.url), 'utf8')), `no other app's brand in ${f}`);
});

test('Splitter in parallel: chunk jobs summed == one-pass split (exact), jobs cover the song', async () => {
  const sr = 44100, n = Math.round(sr * 41.3), L = new Float32Array(n), R = new Float32Array(n);
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < n; i++) { const c = 0.4 * Math.sin(2 * Math.PI * 330 * i / sr); L[i] = c + 0.2 * rnd(); R[i] = c + 0.2 * rnd(); }
  const mk = ch => centerMasks(ch, { sampleRate: sr });
  const full = await maskSeparate(L, R, mk);
  for (const per of [1, 2]) {
    const jobs = splitJobs(n, { perJob: per }); assert.equal(jobs[0].from, 0); assert.equal(jobs.at(-1).to, n);
    const out = { vocals: [new Float32Array(n), new Float32Array(n)], others: [new Float32Array(n), new Float32Array(n)] };
    for (const j of jobs) addPartial(out, await maskSeparate(L.slice(j.from, j.to), R.slice(j.from, j.to), mk, { range: j.range, base: j.from, total: n }));
    let e = 0; for (const st of ['vocals', 'others']) for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(out[st][c][i] - full[st][c][i]));
    assert.ok(e < 1e-6, `perJob ${per}: max diff ${e}`);
  }
  assert.ok(frameCount(n) > 0);
});

test('fast split accompaniment = max(0, mix - vocals); pool size follows cores and memory', () => {
  assert.deepEqual([...fastAccompaniment(new Float32Array([1, 0.5, 0.2]), new Float32Array([0.25, 0.75, 0.2]))], [0.75, 0, 0]);
  assert.equal(splitterPoolSize({ cores: 8, memoryGb: 8, method: 'ai' }), 4);
  assert.equal(splitterPoolSize({ cores: 8, memoryGb: 4, method: 'ai' }), 2);
  assert.equal(splitterPoolSize({ cores: 8, memoryGb: 4, method: 'ai', fast: true }), 3);
  assert.equal(splitterPoolSize({ cores: 2, memoryGb: 8, method: 'ai' }), 1);
  assert.equal(splitterPoolSize({ cores: 1, memoryGb: 1, method: 'ai' }), 1);
  assert.equal(splitterPoolSize({ cores: 8, memoryGb: 2, method: 'quick' }), 4);
});

test('Bluetooth: latency compensation, larger buffer hint, label guess', () => {
  assert.equal(compensationMs({ measuredMs: 40, outputLatencyMs: 20 }), 40);
  assert.equal(compensationMs({ measuredMs: 40, outputLatencyMs: 20, btOutput: true }), 40 - 20 + BT_DEFAULT_LATENCY_MS);
  assert.equal(compensationMs({ measuredMs: 40, outputLatencyMs: 20, btOutput: true, btLatencyMs: 150 }), 170);
  assert.equal(compensationMs({ measuredMs: 260, outputLatencyMs: 240, btOutput: true }), 260, 'a plausible reported Bluetooth latency is used as is');
  assert.equal(compensationMs({ manualMs: 75, measuredMs: 260, btOutput: true }), 75, 'manual setting wins');
  assert.equal(latencyHintFor('balanced', true), 'playback'); assert.equal(latencyHintFor('balanced', false), 'balanced');
  assert.equal(latencyHintFor('interactive', true), 'interactive'); assert.equal(latencyHintFor('balanced', true, false), 'balanced');
  assert.ok(looksBluetooth('Galaxy Buds2 Pro')); assert.ok(looksBluetooth('Bluetooth headset')); assert.ok(!looksBluetooth('Speaker'));
});

test('lyrics auto-scroll target follows the song position and stays in range', () => {
  assert.equal(lyricsScrollTarget(0, 100, 500), 0); assert.equal(lyricsScrollTarget(50, 100, 500), 250);
  assert.equal(lyricsScrollTarget(500, 100, 500), 500); assert.equal(lyricsScrollTarget(-3, 100, 500), 0);
});

test('FX vocal style applies without a confirm dialog (undo restores the chain)', () => {
  const src = readFileSync(new URL('../src/js/ui/fxpanel.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('Replace effects?'));
});
