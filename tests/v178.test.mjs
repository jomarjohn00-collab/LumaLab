// LumaLab 1.7.8 unit tests: LumaLab Pitch (pitch tracking, note blobs, real pitch-shift render, the edit session with
// undo / redo and snapping), the clip edit sheet DSP (Denoiser stages, Key fit, Speed fit), fade shapes, FX Blend after
// Tune, Tune defaults to Classic, FX AI keeps pitch effects, the fixed centre line, the studio palette and the version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzePitch, segmentNotes, renderPitchEdit, targetCurve, centreShift, normEdit, isNeutral, pitchAnalysis } from '../src/js/dsp/pitchedit.js';
import * as S from '../src/js/model/pitchsession.js';
import { detectHum, removeHum, declick, denoisePro, keyFitSemis, tempoFitRatio, runClipOp, clipInfo } from '../src/js/dsp/clipops.js';
import { yin } from '../src/js/dsp/yin.js';
import { fadeCurve, clipGainPoints, splitTune, FADE_SHAPES } from '../src/js/audio/graph.js';
import { createTrack, TYPE_COLORS } from '../src/js/model/project.js';
import { normTune, defaultTune, tuneStyleId, trackChain } from '../src/js/model/tune.js';
import { mergeKeepingPitch, PITCH_FX } from '../src/js/model/fxai.js';
import { DEFAULT_ACCENT } from '../src/js/model/appearance.js';
import { newFx } from '../src/js/model/effects-def.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const SR = 44100;
/** a harmonic "voice" singing segs = [[t0, t1, midi, vibratoSemis]] */
function voice(segs, len = 2, sr = SR) {
  const n = Math.round(sr * len), x = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, s = segs.find(q => t >= q[0] && t < q[1]); if (!s) { ph = 0; continue; }
    const f = 440 * 2 ** ((s[2] - 69 + (s[3] || 0) * Math.sin(2 * Math.PI * 5.5 * t)) / 12); ph += f / sr;
    let v = 0; for (let h = 1; h <= 10; h++) v += Math.sin(2 * Math.PI * h * ph) / h;
    x[i] = 0.3 * v * Math.min(1, (t - s[0]) / 0.02, (s[1] - t) / 0.02);
  }
  return x;
}
const pitchAt = (x, t, sr = SR) => { const r = yin(x.slice(Math.round(t * sr), Math.round(t * sr) + 2048), sr); return r.freq ? 69 + 12 * Math.log2(r.freq / 440) : NaN; };
const PHRASE = [[0.05, 0.55, 57, 0.1], [0.55, 1.0, 60.3, 0.1], [1.1, 1.6, 62, 0.4]];

/* ---------------- LumaLab Pitch DSP ---------------- */
test('pitch tracking + note blobs: three sung notes with their centres', () => {
  const x = voice(PHRASE), an = analyzePitch([x], SR), notes = segmentNotes(an);
  assert.equal(an.hop, 0.01); assert.equal(notes.length, 3, JSON.stringify(notes));
  for (const [i, m] of [[0, 57], [1, 60.3], [2, 62]].entries()) { assert.ok(Math.abs(notes[i].midi - m[1]) < 0.25, `note ${i} ${notes[i].midi}`); }
  assert.ok(Math.abs(notes[0].t0 - 0.05) < 0.04 && Math.abs(notes[1].t0 - 0.55) < 0.05 && Math.abs(notes[2].t0 - 1.1) < 0.04, 'note starts');
  const all = pitchAnalysis([x], SR); assert.equal(all.notes.length, 3);
});

test('silence and noise give no notes', () => {
  assert.equal(segmentNotes(analyzePitch([new Float32Array(SR)], SR)).length, 0);
  const nz = new Float32Array(SR).map(() => (Math.random() * 2 - 1) * 0.2); assert.ok(segmentNotes(analyzePitch([nz], SR)).length <= 1);
});

test('render: a note shifted +2 st really sounds 2 st higher; untouched notes stay bit-exact; same length', () => {
  const x = voice(PHRASE), an = analyzePitch([x], SR), notes = segmentNotes(an);
  const [y] = renderPitchEdit([x], SR, an, notes, { n0: { shift: 2 } });
  assert.equal(y.length, x.length);
  for (const t of [0.2, 0.3, 0.4]) assert.ok(Math.abs(pitchAt(y, t) - pitchAt(x, t) - 2) < 0.2, `t ${t}: ${pitchAt(x, t)} → ${pitchAt(y, t)}`);
  let same = 0, n = 0; for (let i = Math.round(0.65 * SR); i < Math.round(0.95 * SR); i++) { n++; if (y[i] === x[i]) same++; }
  assert.equal(same, n, 'the second note is untouched');
  const [z] = renderPitchEdit([x], SR, an, notes, {}); assert.deepEqual(Array.from(z.slice(0, 5000)), Array.from(x.slice(0, 5000)), 'no edits = a copy');
});

test('render: Flatten steadies drift / vibrato; Shift down works too; stereo keeps both channels', () => {
  const x = voice(PHRASE), an = analyzePitch([x], SR), notes = segmentNotes(an);
  const [y, y2] = renderPitchEdit([x, x], SR, an, notes, { n2: { flatten: 1 }, n1: { shift: -3 } });
  const spread = (sig) => { const v = []; for (let t = 1.2; t < 1.5; t += 0.01) v.push(pitchAt(sig, t)); const m = v.reduce((a, b) => a + b) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  assert.ok(spread(y) < spread(x) * 0.35, `vibrato spread ${spread(x).toFixed(3)} → ${spread(y).toFixed(3)}`);
  assert.ok(Math.abs(pitchAt(y, 0.8) - pitchAt(x, 0.8) + 3) < 0.25, 'shift −3');
  assert.equal(y2.length, x.length);
});

test('targetCurve: shift moves the blob, flatten pulls the curve to the note centre, ratio 1 outside edits', () => {
  const x = voice(PHRASE), an = analyzePitch([x], SR), notes = segmentNotes(an);
  const { target, ratio } = targetCurve(an, notes, { n0: { shift: 1 }, n2: { flatten: 1 } });
  const mid0 = Math.round(((notes[0].i0 + notes[0].i1) / 2)), mid2 = Math.round(((notes[2].i0 + notes[2].i1) / 2));
  assert.ok(Math.abs(target[mid0] - an.midi[mid0] - 1) < 1e-4 && Math.abs(ratio[mid0] - 2 ** (1 / 12)) < 1e-4);
  assert.ok(Math.abs(target[mid2] - notes[2].midi) < 1e-4, 'flattened to the median');
  const mid1 = Math.round(((notes[1].i0 + notes[1].i1) / 2)); assert.equal(ratio[mid1], 1);
});

test('centreShift snaps to the nearest note, or the nearest scale note', () => {
  assert.ok(Math.abs(centreShift(60.3) + 0.3) < 1e-9);
  assert.ok(Math.abs(centreShift(61.2, 0, 'major') - (60 - 61.2)) < 1e-9 || Math.abs(centreShift(61.2, 0, 'major') - (62 - 61.2)) < 1e-9);
  assert.equal(Math.round((61.6 + centreShift(61.6, 0, 'major')) * 1000) / 1000, 62); // C# is not in C major → D
  assert.deepEqual(normEdit({ shift: 40, flatten: 3 }), { shift: 24, flatten: 1 }); assert.ok(isNeutral({}) && !isNeutral({ flatten: 0.2 }));
});

/* ---------------- the edit session (undo / redo, snap) ---------------- */
test('pitch session: drag-snap modes, nudge, centre, flatten, reset, undo / redo', () => {
  const notes = [{ id: 'n0', midi: 56.7 }, { id: 'n1', midi: 60.25 }];
  assert.ok(Math.abs(S.snappedShift(notes[0], 58.9, 'semi') - 2.3) < 1e-9);
  assert.ok(Math.abs(S.snappedShift(notes[0], 58.9, 'free') - 2.2) < 1e-9);
  assert.equal(Math.round(notes[0].midi + S.snappedShift(notes[0], 58.4, 'scale', 0, 'major')), 59); // B3 in C major
  assert.equal(Math.round(notes[0].midi + S.snappedShift(notes[0], 58.4, 'scale', 0, 'minorPentatonic')), 58); // A# in C minor pent.
  const s = S.createSession(notes, { n0: { shift: 0 }, n1: { shift: 1 } });
  assert.deepEqual(Object.keys(s.edits), ['n1'], 'neutral edits are dropped');
  assert.ok(S.nudge(s, 'n0', 1)); assert.equal(Math.round(S.placedMidi(s, notes[0])), 58);
  assert.ok(S.centre(s, 'n1')); assert.ok(Math.abs(S.placedMidi(s, notes[1]) - 61) < 1e-9);
  assert.ok(S.setFlatten(s, 'n1', 0.5)); assert.equal(S.editOf(s, 'n1').flatten, 0.5);
  assert.equal(S.editedCount(s), 2);
  assert.ok(S.undo(s)); assert.equal(S.editOf(s, 'n1').flatten, 0);
  assert.ok(S.redo(s)); assert.equal(S.editOf(s, 'n1').flatten, 0.5);
  assert.ok(S.resetNote(s, 'n0')); assert.equal(S.editedCount(s), 1);
  assert.ok(S.resetAll(s)); assert.equal(S.editedCount(s), 0); assert.equal(S.resetAll(s), false, 'nothing to reset = no undo step');
  assert.ok(S.centreAll(s)); assert.ok(Math.abs(S.placedMidi(s, notes[0]) - 57) < 1e-9 && Math.abs(S.placedMidi(s, notes[1]) - 60) < 1e-9);
  while (S.undo(s)); assert.equal(S.editedCount(s), 1, 'undo all the way back to the opened state');
});

/* ---------------- clip edit sheet DSP ---------------- */
test('Denoiser: hum found (50 / 60 Hz) and notched, clicks repaired, hiss lowered, the voice kept', () => {
  const n = SR * 3, mk = hz => { const x = new Float32Array(n); for (let i = 0; i < n; i++) { const t = i / SR; x[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) * (t > 1 && t < 2 ? 1 : 0) + 0.05 * Math.sin(2 * Math.PI * hz * t) + 0.02 * Math.sin(2 * Math.PI * 2 * hz * t) + 0.01 * (Math.random() * 2 - 1); } return x; };
  assert.equal(detectHum([mk(60)], SR), 60); assert.equal(detectHum([mk(50)], SR), 50);
  const clean = new Float32Array(n).map((_, i) => 0.3 * Math.sin(2 * Math.PI * 220 * i / SR)); assert.equal(detectHum([clean], SR), 0, 'a clean voice has no hum');
  const tone = (x, f) => { let re = 0, im = 0; for (let i = 2 * SR; i < 3 * SR; i++) { re += x[i] * Math.cos(2 * Math.PI * f * i / SR); im += x[i] * Math.sin(2 * Math.PI * f * i / SR); } return Math.hypot(re, im) / SR; }; // the last second (after the notch has settled)
  const x = mk(60), [h] = removeHum([x], SR, 60); assert.ok(tone(h, 60) < tone(x, 60) * 0.1, 'hum notched by > 20 dB');
  const ck = clean.slice(); ck[30000] += 0.9; const r = declick([ck], SR); assert.ok(r.fixed >= 1 && Math.abs(r.chans[0][30000] - clean[30000]) < 0.1, 'click repaired');
  x[50000] += 0.8;
  const out = denoisePro([x], SR, { amount: 0.7 }), rms = (y, a, b) => { let e = 0; for (let i = a; i < b; i++) e += y[i] * y[i]; return Math.sqrt(e / (b - a)); };
  assert.equal(out.humHz, 60); assert.ok(out.clicks >= 1);
  assert.ok(rms(out.chans[0], 0, SR * 0.9) < rms(x, 0, SR * 0.9) * 0.25, 'noise floor down by > 12 dB');
  assert.ok(rms(out.chans[0], SR * 1.2, SR * 1.8) > rms(x, SR * 1.2, SR * 1.8) * 0.85, 'the voice stays');
  assert.equal(runClipOp('denoisePro', [x], SR, { hiss: false, hum: false, rumble: true, clicks: false })[0].length, n);
});

test('Key fit and Speed fit', () => {
  assert.equal(keyFitSemis(2, 'major', 0, 'major'), -2);
  assert.equal(keyFitSemis(9, 'minor', 0, 'major'), 0, 'A minor already fits C major');
  assert.equal(keyFitSemis(7, 'major', 0, 'major'), 5);
  assert.equal(keyFitSemis(0, 'major', 6, 'major'), -6);
  assert.equal(tempoFitRatio(120, 100), 1.2); assert.equal(tempoFitRatio(60, 120), 1); assert.equal(tempoFitRatio(140, 70), 1); assert.equal(tempoFitRatio(0, 100), 1);
  const r = tempoFitRatio(90, 128); assert.ok(r >= 0.5 && r <= 2);
  const info = clipInfo([voice([[0, 0.5, 57], [0.5, 1, 60], [1, 1.5, 64], [1.5, 2, 69]], 2)], SR);
  assert.ok('key' in info && 'bpm' in info);
});

test('Pitch render runs through the worker entry point', () => {
  const x = voice(PHRASE), an = analyzePitch([x], SR), notes = segmentNotes(an);
  const out = runClipOp('pitchRender', [x], SR, { analysis: an, notes, edits: { n0: { shift: 1 } } });
  assert.equal(out[0].length, x.length); assert.ok(Math.abs(pitchAt(out[0], 0.3) - pitchAt(x, 0.3) - 1) < 0.2);
});

/* ---------------- fades, Blend, Tune ---------------- */
test('fade shapes: Linear · S-curve · Fast · Slow — 0 → 1, monotonic, and in the playback envelope', () => {
  assert.deepEqual(FADE_SHAPES.map(s => s[0]), ['linear', 'smooth', 'fast', 'slow']);
  for (const [s] of FADE_SHAPES) { assert.equal(fadeCurve(0, s), 0); assert.ok(Math.abs(fadeCurve(1, s) - 1) < 1e-12); let p = -1; for (let u = 0; u <= 1; u += 0.05) { const v = fadeCurve(u, s); assert.ok(v >= p - 1e-12); p = v; } }
  assert.ok(fadeCurve(0.25, 'fast') > fadeCurve(0.25, 'linear') && fadeCurve(0.25, 'slow') < fadeCurve(0.25, 'linear'));
  const c = { start: 0, duration: 4, gain: 1, fadeIn: 1, fadeOut: 1, fadeInShape: 'smooth', fadeOutShape: 'slow' };
  const pts = clipGainPoints(c, 0, 4); assert.ok(pts.length > 30);
  const at = t => pts.find(p => Math.abs(p[0] - t) < 1e-9)?.[1];
  assert.ok(Math.abs(at(0.25) - fadeCurve(0.25, 'smooth')) < 1e-9 && Math.abs(at(3.75) - fadeCurve(0.25, 'slow')) < 1e-9);
  const lin = clipGainPoints({ start: 0, duration: 4, gain: 1, fadeIn: 1, fadeOut: 1 }, 0, 4); assert.ok(lin.length <= 6, 'linear fades need no extra points');
});

test('FX Blend is applied after Tune (Tune items run before the Blend split)', () => {
  const t = { id: 't', type: 'audio', tune: { ...defaultTune({}), enabled: true, mode: 'duet' }, fx: [newFx('compressor', {}), newFx('plateReverb', {})] };
  const { tunePart, fxPart } = splitTune(trackChain(t));
  assert.ok(tunePart.length >= 2 && tunePart.every(f => f.tune) && fxPart.length === 2 && fxPart.every(f => !f.tune));
  assert.deepEqual(splitTune([]), { tunePart: [], fxPart: [] });
  const g = read('src/js/audio/graph.js'); assert.ok(g.includes('mid.connect(obj.dryDelay)') && !g.includes('obj.input.connect(obj.dryDelay)'), 'dry side taken after Tune');
});

test('Tune defaults to Classic: new tracks, missing / unknown modes, the AutoPitch dot', () => {
  const t = createTrack({ tracks: [], key: 5, scale: 'minor' }, 'audio');
  assert.equal(t.tune.mode, 'classic'); assert.equal(t.tune.enabled, false); assert.equal(t.tune.key, 5); assert.equal(t.tune.scale, 'minor');
  assert.equal(normTune(undefined).mode, 'classic'); assert.equal(normTune({ mode: 'nope' }).mode, 'classic'); assert.equal(normTune({ enabled: true }).mode, 'classic');
  assert.equal(tuneStyleId({}), 'classic');
  assert.ok(read('src/js/ui/studio.js').includes("normTune({ ...t.tune, enabled: on }, app.project)"));
});

test('FX AI keeps the pitch effects and never adds a tuner to the rack', () => {
  assert.deepEqual(mergeKeepingPitch([{ type: 'pitch', id: 1 }, { type: 'reverb' }], [{ type: 'compressor' }, { type: 'autotune' }, { type: 'pitch' }, { type: 'harmony' }]).map(f => f.type), ['pitch', 'compressor', 'harmony']);
  assert.deepEqual(mergeKeepingPitch([], [{ type: 'eq3' }]).map(f => f.type), ['eq3']);
  assert.ok(PITCH_FX.has('tunePro') && PITCH_FX.has('formant'));
  assert.ok(read('src/js/ui/fxai.js').includes('mergeKeepingPitch(t.fx'));
});

/* ---------------- UI wiring (source checks) ---------------- */
test('clip edit sheet: rows in order with titles + one-line descriptions, Edit pitch from three places', () => {
  const c = read('src/js/ui/cliptools.js');
  const order = ['Denoiser', 'Adjust precisely', 'Shift', 'Speed', 'Key', 'Edit pitch', 'Duplicate', 'Split', 'Rename', 'Reverse'];
  let at = -1; for (const t of order) { const i = c.indexOf(`'${t}'`); assert.ok(i > at, t); at = i; }
  for (const d of ['Removes hiss, hum, wind, room noise and clicks', 'Gain, fades, fade shapes and position', 'Slide it earlier or later until it fits', 'Fit it to the beat, or make it faster or slower', 'Fit it to the song, or move it up or down', 'Open the piano roll for this clip', 'Places a copy right after this clip']) assert.ok(c.includes(d), d);
  assert.ok(c.includes("import('./pitcheditor.js')") && read('src/js/ui/studio.js').includes("label: 'Edit pitch'"), 'clip sheet, Clip AI, Track tools');
  const pe = read('src/js/ui/pitcheditor.js');
  for (const k of ['data-pe="undo"', 'data-pe="redo"', 'data-pe="centre"', 'data-pe-flat', 'data-pe="reset"', 'data-pe="apply"', 'pe-busy', 'successBar(', 'Coming soon', 'pinch']) assert.ok(pe.includes(k), k);
});

test('no other app brands in the UI; LumaLab Pitch is "Edit pitch"', () => {
  for (const f of ['src/js/ui/pitcheditor.js', 'src/js/ui/cliptools.js', 'src/js/dsp/pitchedit.js', 'src/js/model/pitchsession.js', 'src/css/v178.css', 'CHANGELOG.md']) assert.ok(!/melodyne|bandlab/i.test(read(f).split('## 1.7.7')[0]), f);
});

test('fixed centre line: the playhead is outside the scrolling timeline and only ever placed at the centre', () => {
  const s = read('src/js/ui/studio.js');
  assert.ok(s.includes(`</div></div><div class="tl-playhead tl-line" id="playhead"`), 'line is a sibling of #tl, not inside it');
  assert.ok(!/ph\.style\.transform = `translateX\(\$\{headW\(\) \+ padW\(\) \+/.test(s), 'the line never follows time or scroll');
  assert.ok(s.includes('const lineX = () => headW() + padW();') && s.includes('new ResizeObserver'));
  assert.match(read('src/css/v178.css'), /\.st-main > \.tl-line \{ position: absolute;/);
});

test('studio palette, fonts, track colours, leftovers', () => {
  const css = read('src/css/v178.css');
  for (const c of ['#0C0E14', '#161A23', '#202532', '#F2F4F8', '#8C93A5', '#7C6CFF', '#FF5A4E', '#F5A524', '#2DD4BF', '#A3E635', "'Inter'", "'Space Grotesk'"]) assert.ok(css.includes(c), c);
  assert.equal(DEFAULT_ACCENT, '#7c6cff'); assert.equal(TYPE_COLORS.audio[0], '#2dd4bf'); assert.equal(TYPE_COLORS.audio[1], '#7c6cff'); assert.equal(TYPE_COLORS.audio[2], '#a3e635'); assert.equal(TYPE_COLORS.drums[0], '#f5a524');
  assert.ok(read('src/js/ui/views.js').includes("export const fmtTp = v => (Number.isFinite(v) && v > -120 ? v.toFixed(1) : '—');") && read('src/js/ui/views.js').includes('data-mtc'));
  assert.ok(read('src/js/ui/masterpro.js').includes('engine.playing && tp > -120'));
  assert.ok(read('src/js/ui/vocalstyles.js').includes('vs7-intensity-label">Intensity'));
  assert.ok(read('src/js/ui/fxsheet.js').includes('fxr-card') && read('src/js/ui/fxsheet.js').includes('data-byp') && read('src/js/ui/fxsheet.js').includes('data-mout'));
  for (const f of ['inter-latin.woff2', 'space-grotesk-latin.woff2']) assert.ok(readFileSync(new URL('../src/fonts/' + f, import.meta.url)).length > 10000, f);
});

test('version metadata 1.7.8 / 10708, changelog and stylesheet', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.7.8');
  assert.match(read('src/js/theme.js'), /VERSION = '1\.7\.8'/);
  const g = read('android/app/build.gradle'); assert.match(g, /versionName "1\.7\.8"/); assert.match(g, /versionCode 10708/);
  assert.match(read('CHANGELOG.md'), /^## 1\.7\.8 — /m);
  assert.match(read('src/index.html'), /css\/v178\.css/);
  assert.ok(read('.github/workflows/web.yml').includes('tests/e2e/v178.py'));
});
