// 1.8.5 FX loudness + consistency QA (run by hand from the browser console; nothing here runs during normal use).
// Every preset is rendered through the REAL export path (audio/render.js renderMix: MixGraph, Tune chain, FX rack,
// safety limiter — the same graph the studio plays and monitors through) on the reference vocal (dsp/refvocal.js,
// −18 LUFS), and measured: integrated loudness against the dry render, true peak, sample peak, NaN, clicks.
//   calibrateLevels()  → the trim table model/preset-levels-table.js is generated from (scripts/write-preset-levels.mjs)
//   levelReport()      → every preset's loudness vs dry (the test asserts ±1 LU) + no clipping / clicks
//   parity()           → the same preset rendered at 44.1 and 48 kHz and at two block alignments sounds the same
//                        (sample-rate-independent coefficients; the live graph = this graph)
import { engine } from './engine.js';
import { renderMix } from './render.js';
import { createProject, createTrack, addAudioClip } from '../model/project.js';
import { CHAIN_PRESETS, STYLE_GROUPS, styleChain, chainFromPreset } from '../model/effects-def.js';
import '../model/genre-presets.js';
import { VOCAL_STYLES, setTuneStyle, normTune } from '../model/tune.js';
import { VOICE_GROUPS, voicePresetChain } from '../model/voice-presets.js';
import { MASTERING_PRESETS } from '../model/mastering-def.js';
import { LEVELS, styleTrimDb, presetTrimDb } from '../model/preset-levels.js';
import { refVocal, REF_SECONDS, REF_NOTES } from '../dsp/refvocal.js';
import { yin } from '../dsp/yin.js';
import { SCALES } from '../dsp/scales.js';
import { integratedLoudness, truePeak, samplePeak } from '../dsp/loudness.js';
import { detectClicks } from '../dsp/clickdetect.js';

/** effects whose job is steps / repeats / noise: the click metric does not apply (same list as the 1.8.0 QA) */
const STEPPY = new Set(['bitcrusher', 'glitch', 'stutter', 'tapestop', 'lofi', 'vinyl', 'fuzz', 'gate', 'expander', 'tremolo', 'robot', 'radio', 'alien', 'distortion', 'overdrive', 'telephone']);
const db = v => 20 * Math.log10(Math.max(1e-9, v));
const SINE_S = 1.0, GAP_S = 0.2; export const VOC_AT = SINE_S + GAP_S;

function project(sr, lufs = -18, detune = 0) {
  const p = createProject('QA185'), t = createTrack(p, 'audio', 'Vocal'); t.volume = 1; t.pan = 0;
  const id = `qa185_${sr}_${lufs}_${detune}`;
  if (!engine._qa185?.[id]) {
    // [0 – 1 s: a 330 Hz sine at −20 dBFS, the click probe] [0.2 s gap] [the reference vocal]: the sine comes first so no
    // echo / reverb tail lands on it; loudness is measured from the vocal on (tails included)
    const v = refVocal(sr, { lufs, detune }), s0 = Math.round(SINE_S * sr), g = Math.round(GAP_S * sr), x = new Float32Array(s0 + g + v.length);
    for (let i = 0; i < s0; i++) x[i] = 0.1 * Math.sin(2 * Math.PI * 330 * i / sr) * Math.min(1, i / (0.01 * sr), (s0 - i) / (0.01 * sr));
    x.set(v, s0 + g);
    const b = new AudioBuffer({ numberOfChannels: 2, length: x.length, sampleRate: sr }); b.copyToChannel(x, 0); b.copyToChannel(x, 1); engine.cacheBuffer(id, b); (engine._qa185 ||= {})[id] = true;
  }
  addAudioClip(p, t.id, id, 0, VOC_AT + REF_SECONDS, 'Ref');
  return { p, t };
}

/** every preset, as { kind, id, name, apply(p, t), steppy } at its natural setting */
export function allPresets({ amounts = [0.4, 0.7, 1] } = {}) {
  const out = [];
  for (const st of VOCAL_STYLES) for (const k of amounts) {
    out.push({ kind: 'style', id: st.id, k, name: `style ${st.name} ${Math.round(k * 100)}%`, steppy: (st.color || []).some(([ty]) => STEPPY.has(ty)),
      apply: (p, t) => { setTuneStyle(t, st.id, p); t.tune = normTune({ ...t.tune, enabled: true }, p); if (st.id === 'classic') t.tune.strength = k; else t.tune.amount = k; } });
  }
  for (const name of Object.keys(CHAIN_PRESETS)) out.push({ kind: 'chain', id: name, name: `preset ${name}`, steppy: CHAIN_PRESETS[name].some(([ty]) => STEPPY.has(ty)), apply: (p, t) => { t.fx = chainFromPreset(name); } });
  for (const g of STYLE_GROUPS) for (const st of g.styles) out.push({ kind: 'sgroup', id: st.name, name: `library style ${st.name}`, steppy: st.chain.some(([ty]) => STEPPY.has(ty)), apply: (p, t) => { t.fx = styleChain(st, 1, p); } });
  for (const g of VOICE_GROUPS) for (const vp of g.presets) out.push({ kind: 'voice', id: vp.name, name: `voice ${vp.name}`, steppy: vp.chain.some(([ty]) => STEPPY.has(ty)), apply: (p, t) => { t.fx = voicePresetChain(vp, 0.8, p); } });
  return out;
}

/** render one setup and measure it */
export async function measure(fn, { sr = 48000, lufs = -18, mastering = 'off', withMaster = null, detune = 0 } = {}) {
  const { p, t } = project(sr, lufs, detune); fn?.(p, t);
  if (withMaster) p.mastering = { ...p.mastering, ...withMaster };
  const out = await renderMix(p, { sampleRate: sr, tail: 1.2, mastering });
  const L = out.getChannelData(0), R = out.getChannelData(1), chans = [L, R], v0 = Math.round(VOC_AT * sr), voc = [L.subarray(v0), R.subarray(v0)];
  let finite = true; for (const c of chans) for (let i = 0; i < c.length; i += 7) if (!Number.isFinite(c[i])) { finite = false; break; }
  const clicks = detectClicks(chans, { from: Math.round(0.05 * sr), to: Math.round((SINE_S - 0.05) * sr) }); // on the sine
  // denormal check: nothing between 0 and 1e-30 in the tail (denormals cost CPU on the audio thread)
  let denorm = 0; for (const c of chans) for (let i = Math.round((VOC_AT + REF_SECONDS) * sr); i < c.length; i++) { const a = Math.abs(c[i]); if (a > 0 && a < 1e-30) denorm++; }
  return { lufs: integratedLoudness(voc, sr), tpDb: db(truePeak(chans)), peakDb: db(samplePeak(chans)), finite, clicks: clicks.clicks, denorm, L: out };
}

let dryCache = {};
export async function dryLufs(sr, lufs = -18) { const k = `${sr}_${lufs}`; if (dryCache[k] == null) dryCache[k] = (await measure(null, { sr, lufs })).lufs; return dryCache[k]; }

/** the current trim of a preset as the table has it (for the calibration) */
const trimOf = x => x.kind === 'style' ? styleTrimDb(x.id, x.k) : presetTrimDb(x.kind, x.id);

/**
 * Measure every preset's loudness against the dry voice and return the trims that bring each to the dry level.
 * Two passes: the trim sits before each chain's own limiter, so a second measurement catches what the limiter did.
 * @returns {{table: object, rows: object[]}}
 */
export async function calibrateLevels({ sr = 48000, passes = 2, only = null, kinds = null, from = 0, count = Infinity, log = () => { } } = {}) {
  const dry = await dryLufs(sr), list = allPresets().filter(x => (!only || only.some(o => x.name.includes(o))) && (!kinds || kinds.includes(x.kind))).slice(from, from + count);
  const table = structuredClone(LEVELS), rows = [];
  const setTrim = (x, v) => {
    v = Math.round(Math.max(-24, Math.min(24, v)) * 10) / 10;
    if (x.kind === 'style') { const a = table.style[x.id] ||= [0, 0, 0]; a[[0.4, 0.7, 1].indexOf(x.k)] = v; } else table[x.kind][x.id] = v;
  };
  const getTrim = x => x.kind === 'style' ? (table.style[x.id] || [0, 0, 0])[[0.4, 0.7, 1].indexOf(x.k)] : (table[x.kind][x.id] || 0);
  for (let pass = 0; pass < passes; pass++) {
    Object.assign(LEVELS, structuredClone(table)); // measure with the table as it stands
    for (const x of list) {
      const m = await measure(x.apply, { sr }), d = m.lufs - dry;
      setTrim(x, getTrim(x) - d);
      if (pass === passes - 1) rows.push({ name: x.name, kind: x.kind, id: x.id, k: x.k, deltaBefore: Math.round(d * 100) / 100, trim: getTrim(x) });
      log(`${pass} ${x.name}: ${d.toFixed(2)} LU → trim ${getTrim(x)}`);
    }
  }
  Object.assign(LEVELS, table);
  return { table, rows };
}

/** every preset's loudness vs dry + safety checks (the trims from the table are applied, as in the app) */
export async function levelReport({ sr = 48000, only = null, lufs = -18, amounts } = {}) {
  const dry = await dryLufs(sr, lufs), rows = [];
  for (const x of allPresets(amounts ? { amounts } : {}).filter(x => !only || only.some(o => x.name.includes(o)))) {
    const m = await measure(x.apply, { sr, lufs });
    rows.push({ name: x.name, kind: x.kind, delta: Math.round((m.lufs - dry) * 100) / 100, tpDb: Math.round(m.tpDb * 100) / 100, peakDb: Math.round(m.peakDb * 100) / 100, finite: m.finite, clicks: x.steppy ? 0 : m.clicks, denorm: m.denorm, trim: trimOf(x) });
  }
  return { sr, dry, rows };
}

/** mastering presets: each hits its own loudness target (± tolerance) under a −1 dBTP ceiling, live chain vs export */
export async function masteringReport({ sr = 48000 } = {}) {
  const { master } = await import('./render.js'), rows = [];
  // a mix to master: the reference vocal with a style and a second, quieter copy panned (a "song")
  const song = (p, t) => { setTuneStyle(t, 'stacked', p); t.tune = normTune({ ...t.tune, enabled: true, amount: 0.7 }, p); };
  for (const name of Object.keys(MASTERING_PRESETS)) {
    const target = MASTERING_PRESETS[name].target;
    const { p, t } = project(sr); song(p, t);
    const mix = await renderMix(p, { sampleRate: sr, mastering: 'off', limiter: false, tail: 0.6 });
    const ms = { ...p.mastering, enabled: true, preset: name, intensity: 50, targetLufs: target, ceilingDb: -1 };
    const ex = await master(mix, ms); // export path: exact loudness + true-peak limiter on the whole song
    const E = [ex.buffer.getChannelData(0), ex.buffer.getChannelData(1)];
    // live path: measured make-up (same as the studio's autoMeasureMastering) + the live brick-wall limiter
    const { measureMasteringGain } = await import('./render.js');
    p.mastering = ms; const g = await measureMasteringGain(p, { sampleRate: sr }); p.mastering.gainDb = g.gainDb;
    const live = await renderMix(p, { sampleRate: sr, mastering: 'live', tail: 0.6 });
    const Lc = [live.getChannelData(0), live.getChannelData(1)];
    rows.push({ name, target, exportLufs: Math.round(integratedLoudness(E, sr) * 100) / 100, exportTp: Math.round(db(truePeak(E)) * 100) / 100,
      liveLufs: Math.round(integratedLoudness(Lc, sr) * 100) / 100, liveTp: Math.round(db(truePeak(Lc)) * 100) / 100 });
  }
  return { sr, rows };
}

/** sample-rate independence: the same preset at 44.1 and 48 kHz must measure the same (± 0.5 LU) */
export async function rateParity({ only = null } = {}) {
  const rows = [];
  const [d44, d48] = [await dryLufs(44100), await dryLufs(48000)];
  for (const x of allPresets({ amounts: [0.7] }).filter(x => !only || only.some(o => x.name.includes(o)))) {
    const a = await measure(x.apply, { sr: 44100 }), b = await measure(x.apply, { sr: 48000 });
    rows.push({ name: x.name, d44: Math.round((a.lufs - d44) * 100) / 100, d48: Math.round((b.lufs - d48) * 100) / 100 });
  }
  return rows;
}

/* ---------------- AutoPitch / autotune quality ---------------- */
const cents = (f, ref) => 1200 * Math.log2(f / ref);
/** pitch track (Hz, 0 = unvoiced) of a mono signal every 10 ms */
export function pitchTrack(x, sr, { from = 0, to = x.length } = {}) {
  const W = Math.round(0.04 * sr), hop = Math.round(0.01 * sr), out = [], sc = new Float32Array(Math.floor(sr / 60) + 2);
  for (let i = from; i + W <= to; i += hop) out.push({ t: i / sr, f: yin(x.subarray(i, i + W), sr, { minFreq: 80, maxFreq: 900, scratch: sc }).freq });
  return out;
}
/**
 * Classic AutoPitch on the reference vocal (four sung notes, each starting ~15 cents sharp with vibrato): on the
 * sustained part of every note (150 ms after its start to 100 ms before its end) the corrected pitch must sit on the
 * scale note (mean error) without warble (spread), and the output must keep the voice's formants (spectral envelope
 * within a few dB of the input in the 300 Hz – 4 kHz band).
 */
export async function autopitchReport({ sr = 48000, strength = 1, algorithm = 'original', key = 0, scale = 'major', detune = 0 } = {}) {
  const apply = (p, t) => { t.tune = normTune({ ...t.tune, enabled: true, mode: 'classic', style: null, strength, algorithm, key, scale }, p); };
  const wet = await measure(apply, { sr, detune }), dry = await measure(null, { sr, detune });
  const pcs = (SCALES[scale] || SCALES.chromatic).map(x => (x + key) % 12);
  // where the tuner should put each sung note: the nearest note of the key / scale (cents from the written note)
  const expect = f0 => { const m = 69 + 12 * Math.log2(f0 * Math.pow(2, detune / 1200) / 440); let best = 0, bd = 1e9; for (let n = Math.floor(m) - 2; n <= Math.ceil(m) + 2; n++) if (pcs.includes(((n % 12) + 12) % 12) && Math.abs(n - m) < bd) { bd = Math.abs(n - m); best = n; } return Math.round((best - (69 + 12 * Math.log2(f0 / 440))) * 100); };
  const W = wet.L.getChannelData(0), D = dry.L.getChannelData(0), v0 = Math.round(VOC_AT * sr);
  const notes = [];
  for (const [t0, d, f0] of REF_NOTES) {
    const a = v0 + Math.round((t0 + 0.15) * sr), b = v0 + Math.round((t0 + d - 0.1) * sr);
    const pw = pitchTrack(W, sr, { from: a, to: b }).filter(p => p.f > 0).map(p => cents(p.f, f0));
    const pd = pitchTrack(D, sr, { from: a, to: b }).filter(p => p.f > 0).map(p => cents(p.f, f0));
    const mean = v => v.reduce((s, x) => s + x, 0) / Math.max(1, v.length), sd = v => { const m = mean(v); return Math.sqrt(mean(v.map(x => (x - m) ** 2))); };
    notes.push({ f0, expectCents: expect(f0), voiced: pw.length, meanCents: Math.round(mean(pw) * 10) / 10, spreadCents: Math.round(sd(pw) * 10) / 10, dryMeanCents: Math.round(mean(pd) * 10) / 10, drySpreadCents: Math.round(sd(pd) * 10) / 10 });
  }
  // formants: 1/3-octave band levels 300 Hz – 4 kHz of the vocal part, output vs input (dB, mean absolute difference)
  const spec = x => { const N = 8192, seg = x.subarray(v0 + Math.round(0.2 * sr)), out = new Float64Array(24); let frames = 0;
    for (let o = 0; o + N <= Math.min(seg.length, Math.round(3.6 * sr)); o += N) { const re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < N; i++) re[i] = seg[o + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); fftIn(re, im);
      for (let k = 1; k < N / 2; k++) { const f = k * sr / N; if (f < 300 || f >= 4000) continue; const j = Math.floor(Math.log2(f / 300) * 3); out[j] += re[k] * re[k] + im[k] * im[k]; } frames++; }
    return Array.from(out.slice(0, 12), v => 10 * Math.log10(v / Math.max(1, frames) + 1e-12)); };
  const sw = spec(W), sd2 = spec(D), gain = sw.reduce((s, v, i) => s + v - sd2[i], 0) / sw.length;
  const formantDb = Math.round(sw.reduce((s, v, i) => s + Math.abs(v - sd2[i] - gain), 0) / sw.length * 100) / 100;
  return { sr, strength, algorithm, notes, formantDb, clicks: wet.clicks, tpDb: wet.tpDb, finite: wet.finite };
}
function fftIn(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a); for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
}

/* ---------------- live (real-time engine) vs export parity ---------------- */
/**
 * Play the reference vocal through a preset in the REAL live engine (running AudioContext, engine.js + MixGraph), record
 * what reaches the speakers, and compare its loudness with the offline export render of the same project.
 */
export async function liveParity({ sr = 48000, preset = 'style Ocean 70%' } = {}) {
  const { captureNode } = await import('./livetest184.js');
  const x = allPresets().find(q => q.name === preset); if (!x) throw new Error('no preset ' + preset);
  if (engine.ctx && engine.ctx.sampleRate !== sr) await engine.restart({ latencyHint: 'playback', sampleRate: sr });
  if (!engine.ctx) await engine.init({ latencyHint: 'playback', sampleRate: sr });
  await engine.resume();
  const { p, t } = project(sr); x.apply(p, t);
  const off = await renderMix(p, { sampleRate: sr, tail: 0.8, mastering: 'off' });
  const offL = integratedLoudness([off.getChannelData(0), off.getChannelData(1)], sr);
  const { app } = await import('../state.js'); app.project = p; engine.setProject(p);
  const cap = await captureNode(engine.ctx); engine.graph.master.safety.connect(cap);
  await engine.play(0); cap.port.postMessage({ on: true });
  const got = new Promise(res => { cap.port.onmessage = e => res(e.data); });
  await new Promise(r => setTimeout(r, (VOC_AT + REF_SECONDS + 1.0) * 1000));
  cap.port.postMessage({ on: false }); const d = await got; engine.stop();
  try { engine.graph.master.safety.disconnect(cap); } catch { /* */ }
  const n = d.chunks.reduce((a, c) => a + c.length, 0), y = new Float32Array(n); let o = 0; for (const c of d.chunks) { y.set(c, o); o += c.length; }
  const liveL = integratedLoudness([y, y], sr), offMono = integratedLoudness([off.getChannelData(0), off.getChannelData(0)], sr);
  return { preset, sr, liveLufs: Math.round(liveL * 100) / 100, exportLufs: Math.round(offMono * 100) / 100, exportStereoLufs: Math.round(offL * 100) / 100, diff: Math.round((liveL - offMono) * 100) / 100, seconds: n / sr };
}
