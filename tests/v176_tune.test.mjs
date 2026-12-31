// LumaLab 1.7.6: LumaTune and the FX rack are completely separate (track.tune vs track.fx), mastering presets,
// clip-edge fades, the fixed centre playhead and the clip More menu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TUNE_MODES, TUNE_MODE_IDS, defaultTune, normTune, setTuneMode, tuneChain, trackChain, tuneNotes, toggleTuneNote, tuneParams, separateTune } from '../src/js/model/tune.js';
import { CHAIN_PRESETS, newFx, EFFECTS, STYLE_GROUPS, styleChain } from '../src/js/model/effects-def.js';
import { GALLERY } from '../src/js/model/studio172.js';
import { NOTE_NAMES } from '../src/js/dsp/scales.js';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { MASTERING_PRESETS, MASTER_QUICK } from '../src/js/model/mastering-def.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const vocal = () => ({ id: 'trk1', type: 'audio', fx: [newFx('highpass', { frequency: 90 }), newFx('compressor', { threshold: -20 }), newFx('plateReverb', { mix: 0.2 })], tune: defaultTune({ key: 0, scale: 'major' }) });
const json = x => JSON.stringify(x);

test('Tune modes: Classic, Natural, Duet, Choir, Third', () => {
  assert.deepEqual(TUNE_MODES.map(m => m.name), ['Classic', 'Natural', 'Duet', 'Choir', 'Third']);
});

test('every Tune mode leaves track.fx exactly as it was (no preset, no added/removed effect, no knob moved)', () => {
  for (const mode of TUNE_MODE_IDS) for (const from of TUNE_MODE_IDS) {
    const t = vocal(); setTuneMode(t, from); const before = json(t.fx);
    setTuneMode(t, mode);
    assert.equal(json(t.fx), before, `${from} -> ${mode} changed the FX`);
    assert.equal(t.tune.mode, mode); assert.equal(t.tune.enabled, true);
    // strength / key / scale / detune / range / notes: still only track.tune
    t.tune.strength = 0.3; t.tune.key = 7; t.tune.detune = 40; t.tune.range = 'high'; toggleTuneNote(t.tune, 1);
    assert.equal(json(t.fx), before);
  }
});

test('every FX preset leaves track.tune exactly as it was, and the tuner never lands in the FX rack', () => {
  const chains = [...Object.values(CHAIN_PRESETS), ...GALLERY.map(g => g.chain)];
  for (const ch of chains) {
    const t = vocal(); setTuneMode(t, 'choir'); t.tune.strength = 0.6; const before = json(t.tune);
    t.fx = ch.map(([ty, p]) => newFx(ty, p)); // what applying a preset writes
    separateTune({ tracks: [t] });             // what every edit runs (state.changed)
    assert.equal(json(t.tune), before, 'FX preset wrote track.tune');
    assert.ok(!t.fx.some(f => f.type === 'autotune'), 'tuner in the FX rack');
  }
  for (const g of STYLE_GROUPS) for (const st of g.styles) {
    const t = vocal(); const before = json(t.tune);
    t.fx = styleChain(st, 0.8, { key: 2, scale: 'minor' }); separateTune({ tracks: [t] });
    assert.equal(json(t.tune), before, `style ${st.name} wrote track.tune`);
  }
});

test('Tune is never in the FX chain or the FX count; signal is dry -> Tune -> FX', () => {
  const t = vocal(); setTuneMode(t, 'duet');
  assert.equal(t.fx.length, 3); assert.ok(!t.fx.some(f => f.tune));
  const ch = trackChain(t);
  assert.deepEqual(ch.slice(0, 1).map(f => f.type), ['harmony'], 'Tune first (1.7.9: Duet = its harmony voice, no auto-tune)');
  assert.deepEqual(ch.slice(1).map(f => f.id), t.fx.map(f => f.id), 'then the FX rack, unchanged');
  t.tune.enabled = false; assert.deepEqual(trackChain(t).map(f => f.id), t.fx.map(f => f.id), 'Tune off = FX only');
  assert.ok(EFFECTS.autotune.hidden, 'not offered as an effect');
  const pr = read('src/js/ui/presets.js'); assert.ok(pr.includes('const n = chainOf(t).length;'), 'chain badge counts effects only');
  const tu = read('src/js/ui/tune.js'); assert.ok(!/\.fx\b/.test(tu.replace(/track\.fx/g, '')), 'the Tune panel never touches .fx');
});

test('Duet, Choir and Third voices are made inside Tune (harmony voice), not with chorus or reverb', () => {
  const types = m => { const t = vocal(); setTuneMode(t, m); return tuneChain(t).map(f => f.type); };
  // 1.7.9: auto-tune only in Classic
  assert.deepEqual(types('classic'), ['autotune']); assert.deepEqual(types('natural'), ['parametric', 'deesser', 'compressor', 'studioReverb', 'limiter']); // 1.8.0: Natural = a light clean polish, no correction
  for (const m of ['duet', 'choir', 'third']) assert.deepEqual(types(m), ['harmony'], m);
  const t = vocal(); setTuneMode(t, 'third'); const h = tuneChain(t)[0].params;
  assert.ok(h.thirdUp > 0 && h.octaveDown === 0 && h.fifthUp === 0); assert.equal(h.inKey, 1);
  setTuneMode(t, 'choir'); const c = tuneChain(t)[0].params; assert.ok(c.thirdUp > 0 && c.fifthUp > 0 && c.octaveUp > 0);
  // stable ids: moving a knob updates the running nodes in place (no rebuild)
  const a = tuneChain(t).map(f => f.id); t.tune.strength = 0.2; assert.deepEqual(tuneChain(t).map(f => f.id), a);
});

test('D# major lights D#, F, G, G#, A#, C, D on the 12-note keyboard', () => {
  const lit = tuneNotes({ key: 3, scale: 'major' }).map(i => NOTE_NAMES[i]);
  assert.deepEqual(new Set(lit), new Set(['D#', 'F', 'G', 'G#', 'A#', 'C', 'D'])); assert.equal(lit.length, 7);
  assert.deepEqual(tuneNotes({ key: 9, scale: 'minor' }).map(i => NOTE_NAMES[i]).sort(), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  assert.equal(tuneNotes({ key: 0, scale: 'chromatic' }).length, 12);
  const x = normTune({ key: 3, scale: 'major' }); toggleTuneNote(x, 2); // D off
  assert.deepEqual(new Set(tuneNotes(x).map(i => NOTE_NAMES[i])), new Set(['D#', 'F', 'G', 'G#', 'A#', 'C']));
  assert.equal(tuneParams(x).scale, 'custom'); toggleTuneNote(x, 2); assert.equal(tuneNotes(x).length, 7);
});

test('strength 0-100, detune ±100 cents (centre = off) and voice range reach the pitch corrector', () => {
  const p0 = tuneParams({ strength: 0 }), p1 = tuneParams({ strength: 1, mode: 'classic' }), pn = tuneParams({ strength: 1, mode: 'natural' });
  assert.equal(p0.strength, 0); assert.equal(p1.strength, 1); assert.ok(p1.speed < pn.speed, 'Classic retunes faster than Natural');
  assert.equal(tuneParams({ detune: 50 }).shift, 0.5); assert.equal(tuneParams({ detune: 300 }).shift, 1); assert.equal(tuneParams({}).shift, 0);
  const core = new AutoTuneCore(48000, tuneParams({ range: 'low' })); assert.equal(core.maxFreq, 420); assert.equal(core.minFreq, 70);
  core.setParams(tuneParams({ range: 'high' })); assert.equal(core.minFreq, 180); assert.equal(core.maxFreq, 1100);
});

test('1.7.5 projects: AutoPitch saved as an effect becomes the track Tune and leaves the FX rack', () => {
  const ap = newFx('autotune', { key: 5, scale: 'minor', strength: 0.7, speed: 20 });
  const t = { id: 'a', type: 'audio', fx: [ap, newFx('reverb', {})] }, p = { key: 0, scale: 'major', tracks: [t] };
  assert.equal(separateTune(p), true);
  assert.deepEqual(t.fx.map(f => f.type), ['reverb']);
  assert.equal(t.tune.enabled, true); assert.equal(t.tune.key, 5); assert.equal(t.tune.scale, 'minor'); assert.equal(t.tune.strength, 0.7);
  assert.equal(separateTune(p), false, 'second run changes nothing');
  const st = read('src/js/state.js'); assert.ok(st.includes('separateTune(p)') && st.includes('separateTune(app.project)'));
  for (const f of ['src/js/audio/graph.js', 'src/js/audio/engine.js', 'src/js/audio/render.js']) assert.ok(read(f).includes('trackChain('), `${f} plays Tune + FX`);
});

test('mastering: Clean / Warm / Bright / Loud presets, ~-14 LUFS default, -10 for Loud', () => {
  assert.deepEqual(MASTER_QUICK, ['Clean', 'Warm', 'Bright', 'Loud']);
  for (const n of MASTER_QUICK) assert.ok(MASTERING_PRESETS[n], n);
  assert.equal(MASTERING_PRESETS.Clean.target, -14); assert.equal(MASTERING_PRESETS.Loud.target, -10);
  const v = read('src/js/ui/views.js'); assert.ok(v.includes('data-mquick') && v.includes('data-mbypass') && v.includes('loudness-matched'));
});

test('crackle: 5-10 ms clip-edge fades, mic processing off by default, no hard-coded 44.1 kHz in live mastering analysis', () => {
  const g = read('src/js/audio/graph.js'); assert.ok(/const f = Math\.min\(0\.006, len \/ 4\)/.test(g), '6 ms edge fades');
  const s = read('src/js/state.js'); assert.ok(/ns: false, aec: false, agc: false/.test(s));
  assert.ok(!read('src/js/ui/views.js').includes('sampleRate: 44100'));
});

test('fixed centre playhead: swipe during playback seeks under the line, pinch anchors on the line', () => {
  const s = read('src/js/ui/studio.js');
  assert.ok(s.includes('centre line never moves'), 'line stays centred while the fingers scrub during playback');
  assert.ok(s.includes('anchorOnLine'), 'pinch zoom anchored on the playhead line');
});

test('clip edit sheet (1.7.8): Gain/Normalize/Fade live in Adjust precisely, Transpose in Key, Timestretch in Speed (0.5x/1x/2x); Success bar', () => {
  const c = read('src/js/ui/cliptools.js');
  for (const k of ['denoise', 'adjust', 'shift', 'speed', 'key', 'pitch', 'duplicate', 'split', 'rename', 'reverse']) assert.ok(c.includes(`['${k}'`), k);
  for (const x of ['data-g', 'data-norm', 'data-fi', 'data-fo', "'transpose'", "'stretch'"]) assert.ok(c.includes(x), x);
  for (const x of ['0.5x', '1x', '2x']) assert.ok(c.includes(x), x);
  assert.ok(c.includes('successBar(') && c.includes('clip-busy'), 'processing overlay + green Success bar');
});
