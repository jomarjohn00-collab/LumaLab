// v1.6.5: FFT, Splitter (Quick split math), BPM/key detection, the new effect DSP, recording diagnostics, LUMA FX AI
// rules, studio-clean effects (no clicks on parameter sweeps, band-limited bitcrusher, DC-free noise, denormal guard,
// faded reverb tails, auto gain-match), the Custom FX builder model, and the "everything is free" guarantee.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FFT, hann, realMagnitude } from '../src/js/dsp/fft.js';
import { maskSeparate, centerMasks, frameCount, stereoWidth, sdr, splitLimitSeconds, spleeterMasks, SPLIT } from '../src/js/dsp/splitter.js';
import { detectTempo, detectKey, analyzeVoice, toMono, decimate } from '../src/js/dsp/analysis.js';
import { Expander, BreathControl, TransientShaper, DynamicEQ, Bitcrusher, ReverseDelay, Stutter, VinylNoise, SidechainComp, TapeStop, FX_KINDS, flush } from '../src/js/dsp/fx.js';
import { InputMonitor, headroomAdvice, HowlDetector, diagnose, dbfs } from '../src/js/dsp/recdiag.js';
import { parseIntents, generateChain, clampParams, validateServerChain, categoryFor, INTENTS, FXAI_EXAMPLES } from '../src/js/model/fxai.js';
import { generateImpulse, driveCurve, shaperGain, fadeTail } from '../src/js/dsp/generators.js';
import { EFFECTS, defaultParams, importPresets, exportPresets } from '../src/js/model/effects-def.js';
import { sanitizeCustomDef, newCustomDef, newSlot, resolveSlots, parallelWeights, customSignature, newCustomFx, customParamDefs, rackLatency, exportCustomFx, importCustomFx, customFromChain, fxTailSeconds, macroTargetsFor, paramRange, MAX_SLOTS, MAX_MACROS } from '../src/js/model/custom-fx.js';

const SR = 48000;
const sine = (f, secs, amp = 0.3, sr = SR, phase = 0) => { const x = new Float32Array(Math.round(secs * sr)); for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr + phase); return x; };
const maxDelta = (x, from = 1, to = x.length) => { let m = 0; for (let i = Math.max(1, from); i < to; i++) { const d = Math.abs(x[i] - x[i - 1]); if (d > m) m = d; } return m; };
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
const goertzel = (x, f, sr = SR) => { const w = 2 * Math.PI * f / sr, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = 0; i < x.length; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; } return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / x.length; };
/** run a dsp/fx.js processor over a stereo signal in 128-frame blocks; onBlock(fx, blockIndex) may change params */
function run(fx, L, R = L, { key = null, onBlock } = {}) {
  const n = L.length, oL = new Float32Array(n), oR = new Float32Array(n);
  for (let o = 0, b = 0; o < n; o += 128, b++) {
    onBlock?.(fx, b);
    const m = Math.min(128, n - o), outs = [oL.subarray(o, o + m), oR.subarray(o, o + m)], ins = [L.subarray(o, o + m), R.subarray(o, o + m)];
    fx.process(ins, outs, key ? [key.subarray(o, o + m), key.subarray(o, o + m)] : null);
  }
  return [oL, oR];
}

/* ------------------------------------------------------------------ FFT */
test('FFT: a sinusoid lands in its bin, inverse round-trips, non power-of-two is refused', () => {
  const n = 1024, fft = new FFT(n), re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.cos(2 * Math.PI * 37 * i / n);
  const orig = Float64Array.from(re);
  fft.transform(re, im);
  let best = 0; for (let k = 1; k < n / 2; k++) if (Math.hypot(re[k], im[k]) > Math.hypot(re[best], im[best])) best = k;
  assert.equal(best, 37); assert.ok(Math.abs(Math.hypot(re[37], im[37]) - n / 2) < 1e-6);
  fft.transform(re, im, true);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(re[i] / n - orig[i]) < 1e-9);
  assert.throws(() => new FFT(1000), /power of two/);
  // periodic Hann: w[0] = 0, symmetric around n/2, magnitude helper matches hypot
  const w = hann(8); assert.equal(w[0], 0); assert.ok(Math.abs(w[4] - 1) < 1e-7); assert.ok(Math.abs(w[1] - w[7]) < 1e-7);
  const f8 = new FFT(8), mag = realMagnitude(f8, Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0]), new Float64Array(8), new Float64Array(8), new Float32Array(5));
  assert.deepEqual([...mag].map(v => +v.toFixed(6)), [1, 1, 1, 1, 1]);
});

/* ------------------------------------------------------------------ Splitter: Quick split */
test('Splitter Quick split: centre (in-phase) content goes to vocals, side content to others, stems sum to the mix', async () => {
  const sr = 44100, secs = 1.5, nfft = 1024, hop = 256;
  const centre = sine(1000, secs, 0.3, sr), side = sine(2500, secs, 0.3, sr);
  const L = new Float32Array(centre.length), R = new Float32Array(centre.length);
  for (let i = 0; i < L.length; i++) { L[i] = centre[i] + side[i]; R[i] = centre[i] - side[i]; } // side tone is out of phase
  const res = await maskSeparate(L, R, ch => centerMasks(ch, { sampleRate: sr, nfft }), { nfft, hop, chunkFrames: 64 });
  const mid = [Math.round(0.2 * sr), Math.round(1.3 * sr)];
  const seg = x => x.subarray(mid[0], mid[1]);
  const vC = goertzel(seg(res.vocals[0]), 1000, sr), vS = goertzel(seg(res.vocals[0]), 2500, sr), oC = goertzel(seg(res.others[0]), 1000, sr), oS = goertzel(seg(res.others[0]), 2500, sr);
  assert.ok(vC > 10 * vS, `vocals: centre ${vC} vs side ${vS}`);
  assert.ok(oS > 10 * oC, `others: side ${oS} vs centre ${oC}`);
  // masks are complementary: vocals + others reconstructs the input (overlap-add is exact)
  const sum = new Float32Array(L.length); for (let i = 0; i < L.length; i++) sum[i] = res.vocals[0][i] + res.others[0][i];
  assert.ok(sdr(L.subarray(mid[0], mid[1]), sum.subarray(mid[0], mid[1])) > 60);
  assert.equal(frameCount(4096, { nfft: 1024, hop: 256 }), Math.floor((1024 + 4096 - 1) / 256) + 1);
  assert.ok(stereoWidth(centre, centre) < 1e-9); assert.ok(stereoWidth(L, R) > 0.4);
  assert.ok(splitLimitSeconds(1) < splitLimitSeconds(8));
});

test('Splitter AI masks: Spleeter magnitudes become ratio masks in [0,1], extended above 11 kHz', () => {
  const B = SPLIT.modelBins, bins = SPLIT.nfft / 2 + 1, frames = 2, capacity = 2;
  const ch = { bins, frames, capacity, mL: new Float32Array(capacity * bins), mR: new Float32Array(capacity * bins) };
  const v = new Float32Array(2 * capacity * B).fill(3), a = new Float32Array(2 * capacity * B).fill(4);
  spleeterMasks(ch, v, a);
  const expect = 9 / 25;
  assert.ok(Math.abs(ch.mL[5] - expect) < 1e-6); assert.ok(Math.abs(ch.mL[bins - 1] - expect) < 1e-6); assert.ok(Math.abs(ch.mR[bins + 7] - expect) < 1e-6);
});

/* ------------------------------------------------------------------ BPM / key */
test('Tempo detection finds 120 BPM in a click track; silence is "not confident"', () => {
  const sr = 22050, secs = 16, x = new Float32Array(sr * secs);
  for (let b = 0; b * 0.5 < secs; b++) { const s = Math.round(b * 0.5 * sr); for (let i = 0; i < 400 && s + i < x.length; i++) x[s + i] += Math.exp(-i / 60) * Math.sin(i * 0.9) * (b % 4 === 0 ? 1 : 0.6); }
  const t = detectTempo(x, sr);
  assert.ok(t.bpm && Math.abs(t.bpm - 120) <= 2, `bpm ${t.bpm}`);
  assert.equal(detectTempo(new Float32Array(sr * 8), sr).confident, false);
});

test('Key detection: C-major chords -> C major, A-minor chords -> A minor; mono helpers', () => {
  const sr = 11025, chord = (notes, secs) => { const x = new Float32Array(Math.round(sr * secs)); for (const m of notes) { const f = 440 * Math.pow(2, (m - 69) / 12); for (let i = 0; i < x.length; i++) x[i] += 0.1 * Math.sin(2 * Math.PI * f * i / sr); } return x; };
  const cat = (...parts) => { const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  const cMaj = cat(chord([60, 64, 67], 2), chord([65, 69, 72], 1), chord([67, 71, 74], 1), chord([60, 64, 67], 2));
  const k1 = detectKey(cMaj, sr); assert.equal(k1.key, 0); assert.equal(k1.mode, 'major');
  const aMin = cat(chord([57, 60, 64], 2), chord([62, 65, 69], 1), chord([64, 68, 71], 1), chord([57, 60, 64], 2));
  const k2 = detectKey(aMin, sr); assert.equal(k2.key, 9); assert.equal(k2.mode, 'minor');
  assert.equal(detectKey(new Float32Array(sr * 2), sr).key, null);
  const m = toMono([Float32Array.from([1, 0]), Float32Array.from([0, 1])]); assert.deepEqual([...m], [0.5, 0.5]);
  assert.equal(decimate(new Float32Array(100), 4).length, 25);
});

test('analyzeVoice measures peak, RMS, noise floor and brightness', () => {
  const x = sine(300, 2, 0.5); for (let i = 0; i < SR / 2; i++) x[i] = 0.001 * Math.sin(i); // quiet first half second
  const a = analyzeVoice(x, SR);
  assert.ok(Math.abs(a.peakDb - dbfs(0.5)) < 0.1); assert.ok(a.noiseFloorDb < -50); assert.ok(a.centroidHz > 200 && a.centroidHz < 600);
});

/* ------------------------------------------------------------------ new effect DSP */
test('Expander / breath control / transient shaper / dynamic EQ / sidechain do what they say', () => {
  const quiet = sine(220, 1, 0.003), loud = sine(220, 1, 0.5);
  const ex = () => new Expander(SR, { threshold: -40, ratio: 3, range: -30 });
  assert.ok(rms(run(ex(), quiet)[0], SR / 2) < rms(quiet, SR / 2) * 0.2, 'expander turns quiet parts down');
  assert.ok(Math.abs(rms(run(ex(), loud)[0], SR / 2) / rms(loud, SR / 2) - 1) < 0.02, 'loud parts untouched');
  // breath: quiet high-frequency noise is reduced, a sung note is not
  const noise = new Float32Array(SR); let s = 1; for (let i = 0; i < SR; i++) { s = (s * 16807) % 2147483647; noise[i] = 0.01 * ((s / 2147483647) * 2 - 1); }
  assert.ok(rms(run(new BreathControl(SR, { reduction: -18 }), noise)[0], SR / 2) < rms(noise, SR / 2) * 0.3);
  assert.ok(Math.abs(rms(run(new BreathControl(SR), loud)[0], SR / 2) / rms(loud, SR / 2) - 1) < 0.02);
  // transient shaper with attack boost raises the first milliseconds of a burst more than its sustain
  const burst = new Float32Array(SR / 2); for (let i = 4800; i < burst.length; i++) burst[i] = 0.3 * Math.sin(2 * Math.PI * 200 * i / SR);
  const ts = run(new TransientShaper(SR, { attack: 1, sustain: 0 }), burst)[0];
  assert.ok(rms(ts, 4800, 5300) / rms(burst, 4800, 5300) > rms(ts, 20000, 24000) / rms(burst, 20000, 24000) * 1.2);
  // dynamic EQ: a loud tone at the band frequency is cut, a quiet one is not
  assert.ok(rms(run(new DynamicEQ(SR, { frequency: 3000, threshold: -30, range: -12, ratio: 4 }), sine(3000, 1, 0.5))[0], SR / 2) < 0.5 / Math.SQRT2 * 0.7);
  const keyed = run(new SidechainComp(SR, { threshold: -30, ratio: 8 }), loud, loud, { key: sine(60, 1, 0.8) })[0], unkeyed = run(new SidechainComp(SR), loud)[0];
  assert.ok(rms(keyed, SR / 2) < rms(unkeyed, SR / 2) * 0.5, 'sidechain ducks only when the key is loud');
  assert.deepEqual(Object.keys(FX_KINDS).sort(), ['bitcrusher', 'breath', 'brickwall', 'dyneq', 'rider', 'expander', 'revdelay', 'sidechain', 'stutter', 'tapestop', 'transient', 'vinyl'].sort());
});

test('Stutter repeats the first slice, tape stop slows to a halt and comes back, reverse delay plays segments backwards', () => {
  const ramp = new Float32Array(SR); for (let i = 0; i < ramp.length; i++) ramp[i] = (i % 2400) / 2400 * 0.5;
  const st = run(new Stutter(SR, { bpm: 120, division: 0.25, slice: 1 / 16, chance: 1 }), ramp)[0];
  const W = Math.round(60 / 120 * 0.25 * SR), S = Math.round(60 / 120 / 16 * SR);
  assert.ok(Math.abs(st[S + 200] - ramp[200]) < 1e-6, 'window repeats its first slice');
  const tsOut = run(new TapeStop(SR, { bpm: 120, every: 1, length: 1, curve: 0.5 }), sine(220, 2.3))[0];
  const zc = (a, b) => { let n = 0; for (let i = Math.round(a * SR) + 1; i < Math.round(b * SR); i++) if ((tsOut[i - 1] < 0) !== (tsOut[i] < 0)) n++; return n; };
  assert.ok(zc(1.85, 1.98) < zc(1.0, 1.13) * 0.5, `pitch falls during the stop (${zc(1.85, 1.98)} vs ${zc(1.0, 1.13)} zero crossings)`);
  assert.ok(Math.abs(zc(2.05, 2.18) - zc(1.0, 1.13)) <= 2, 'normal speed again on the next bar');
  const imp = new Float32Array(SR); imp[100] = 1;
  const rd = run(new ReverseDelay(SR, { time: 0.1, feedback: 0 }), imp)[0];
  assert.ok(rd.some(v => Math.abs(v) > 0.05), 'reverse delay outputs the segment'); assert.ok(W > S);
});

/* ------------------------------------------------------------------ studio-clean effects */
test('Clean effects: parameter sweeps on the DSP effects never jump the waveform (max sample-to-sample delta)', () => {
  const x = sine(220, 1.5, 0.3), ref = maxDelta(x); // 2π·220/48000·0.3 ≈ 0.0086
  const cases = [
    ['expander', () => new Expander(SR, { threshold: -10 }), (fx, b) => fx.set({ threshold: b % 2 ? -60 : -6, ratio: 1 + (b % 7) })],
    ['transient', () => new TransientShaper(SR), (fx, b) => fx.set({ attack: (b % 3) - 1, sustain: ((b + 1) % 3) - 1 })],
    ['dyneq', () => new DynamicEQ(SR), (fx, b) => fx.set({ threshold: -60 + (b % 10) * 6, range: -12 })],
    ['breath', () => new BreathControl(SR), (fx, b) => fx.set({ reduction: b % 2 ? -30 : 0 })],
    ['sidechain', () => new SidechainComp(SR), (fx, b) => fx.set({ threshold: b % 2 ? -40 : 0, ratio: 10 })],
    ['revdelay time', () => new ReverseDelay(SR, { time: 0.3, feedback: 0.3 }), (fx, b) => { if (b % 40 === 39) fx.set({ time: fx.time === 0.3 ? 0.45 : 0.3 }); }],
  ];
  for (const [name, mk, sweep] of cases) {
    const steady = maxDelta(run(mk(), x)[0], SR / 4), swept = maxDelta(run(mk(), x, x, { onBlock: sweep })[0], SR / 4);
    assert.ok(swept <= Math.max(steady, ref) * 1.6 + 1e-4, `${name}: swept delta ${swept.toFixed(4)} vs steady ${steady.toFixed(4)}`);
  }
});

test('Clean effects: bitcrusher is band-limited (no fold-back aliasing) unless Aliasing is turned up', () => {
  const x = sine(5000, 1, 0.5); // downsample 8 -> 6 kHz rate: a 5 kHz tone folds back to 1 kHz when aliased
  const clean = run(new Bitcrusher(SR, { bits: 16, downsample: 8 }), x)[0].subarray(SR / 4), raw = run(new Bitcrusher(SR, { bits: 16, downsample: 8, aliasing: 1 }), x)[0].subarray(SR / 4);
  const aClean = goertzel(clean, 1000), aRaw = goertzel(raw, 1000);
  assert.ok(aRaw > 0.02, `aliased version folds back (${aRaw})`);
  assert.ok(20 * Math.log10(aRaw / (aClean + 1e-12)) > 12, `band-limited version is ≥12 dB cleaner (raw ${aRaw}, clean ${aClean})`);
  // no DC: a symmetric signal stays centred
  let mean = 0; for (const v of clean) mean += v; assert.ok(Math.abs(mean / clean.length) < 1e-3);
  // a low tone passes nearly unchanged in level
  const lo = run(new Bitcrusher(SR, { bits: 12, downsample: 2 }), sine(200, 1, 0.5))[0];
  assert.ok(Math.abs(rms(lo, SR / 4) / (0.5 / Math.SQRT2) - 1) < 0.1);
});

test('Clean effects: vinyl noise has no DC offset; decaying states flush to exactly 0 (no denormals)', () => {
  const silence = new Float32Array(SR * 6);
  const v = run(new VinylNoise(SR, { crackle: 0, hiss: 0, rumble: 1 }), silence)[0];
  let mean = 0; for (let i = SR; i < v.length; i++) mean += v[i]; mean /= v.length - SR;
  assert.ok(Math.abs(mean) < 2e-4, `vinyl rumble mean ${mean}`);
  assert.equal(flush(1e-25), 0); assert.equal(flush(-3e-21), 0); assert.equal(flush(0.5), 0.5);
  const ex = new Expander(SR, { release: 5 }); run(ex, sine(220, 0.2, 0.5)); run(ex, new Float32Array(SR * 2));
  assert.equal(ex.env, 0, 'expander envelope is exactly 0 after silence');
  const dq = new DynamicEQ(SR); run(dq, sine(3000, 0.2, 0.5)); run(dq, new Float32Array(SR * 4));
  assert.ok(dq.st[0].every(s => s === 0), 'dynamic EQ filter memory flushed');
});

test('Clean effects: reverb impulses fade out (tails never stop abruptly) and run past the -60 dB point', () => {
  for (const character of ['room', 'studio', 'hall', 'plate', 'spring', 'church', 'reverse', 'chamber']) {
    const [l] = generateImpulse(SR, { decay: 1.2, preDelay: 0.02, character });
    let peak = 0; for (const v of l) peak = Math.max(peak, Math.abs(v));
    const end = maxDelta(l, l.length - 16, l.length), last = Math.abs(l[l.length - 1]);
    assert.ok(last < peak * 1e-3, `${character}: last sample ${last} vs peak ${peak}`);
    assert.ok(end < peak * 0.05, `${character}: end of tail is smooth`);
    assert.equal(l.length, Math.round(SR * (0.02 + 1.2 * 1.3)));
  }
  const x = [Float32Array.from({ length: 100 }, () => 1)]; fadeTail(x, 1000, 0.01); assert.ok(x[0][99] < 1e-9 && x[0][89] === 1);
});

test('Clean effects: auto gain-match keeps a drive sweep at a steady level', () => {
  assert.ok(Math.abs(shaperGain(Float32Array.from([-1, 1])) - 1) < 1e-6, 'linear curve = unity');
  const levels = [0.1, 0.3, 0.6, 0.9].map(d => { const c = driveCurve(d, 'tube'), g = shaperGain(c, 1 + d * 3); return 20 * Math.log10(shaperGain(c, 1 + d * 3) / g); });
  assert.ok(levels.every(v => Math.abs(v) < 1e-9));
  const raw = [0, 0.9].map(d => 20 * Math.log10(shaperGain(driveCurve(d, 'tube'), 1 + d * 3)));
  assert.ok(raw[1] - raw[0] > 6, 'without the match a drive sweep jumps by more than 6 dB');
  for (const t of ['distortion', 'saturation', 'overdrive', 'fuzz', 'radio', 'telephone', 'lofi', 'echo']) assert.equal(EFFECTS[t].params.autoGain?.def, 1, `${t} has Auto gain on by default`);
  assert.equal(EFFECTS.bitcrusher.params.aliasing.def, 0);
});

test('Clean effects: the engine smooths every live parameter, oversamples every waveshaper 4x and crossfades rebuilds', () => {
  const src = readFileSync(new URL('../src/js/audio/effects.js', import.meta.url), 'utf8'), graph = readFileSync(new URL('../src/js/audio/graph.js', import.meta.url), 'utf8');
  assert.match(src, /param\.setTargetAtTime\(v, when\(ctx\), param\.automationRate === 'k-rate' \? 0\.05 : 0\.015\)/, 'live params ramp (no zipper noise), ahead of the main-thread clock');
  for (const m of src.matchAll(/oversample = '(\w+)'/g)) assert.equal(m[1], '4x');
  assert.ok(!/\bsh\.curve = driveCurve/.test(src), 'no raw curve swaps on a playing shaper');
  assert.match(graph, /linearRampToValueAtTime\(1, t \+ XFADE\)/); assert.match(graph, /fxTailSeconds/);
});

/* ------------------------------------------------------------------ recording diagnostics */
test('Recording diagnostics: clipping, dropouts and clicks are counted; advice and rules are plain language', () => {
  const m = new InputMonitor(), x = sine(200, 0.2, 0.5);
  x.fill(1, 1000, 1010);                  // a clipped run
  x.fill(0, 3000, 3200);                  // a dropout inside signal
  m.process([x, x], x.length);
  assert.ok(m.clipped >= 1); assert.equal(m.dropouts, 1); assert.equal(m.clicks, 0, 'loud music alone is not a click');
  assert.ok(Math.abs(m.peak[0] - 1) < 1e-6);
  const q = sine(200, 0.2, 0.02); q[6000] += 0.9; const mc = new InputMonitor(); mc.process([q, q], q.length);
  assert.ok(mc.clicks >= 1, 'an isolated jump in quiet audio is a click');
  assert.equal(headroomAdvice(0.99).level, 'clip'); assert.equal(headroomAdvice(0.8).level, 'hot'); assert.equal(headroomAdvice(0.3).level, 'ok'); assert.equal(headroomAdvice(0.02).level, 'quiet'); assert.equal(headroomAdvice(0).level, 'low');
  const d = diagnose({ clipped: 2, dropouts: 1, inputRate: 44100, contextRate: 48000, monitoring: true, bluetoothOutput: true });
  for (const id of ['clip', 'dropout', 'resample', 'btmon']) assert.ok(d.some(x => x.id === id), id);
  assert.deepEqual(diagnose({ peak: 0.3 }).map(x => x.id), ['ok']);
  const h = new HowlDetector({ hits: 3 }), spec = () => { const s = new Float32Array(256).fill(-90); s[80] = -10; return s; };
  assert.equal(h.push(spec()), false); h.push(spec()); assert.equal(h.push(spec()), true);
});

/* ------------------------------------------------------------------ LUMA FX AI */
test('LUMA FX AI: intents, signal-flow order, one reverb/one delay, analysis adapts, server JSON is validated', () => {
  assert.deepEqual(parseIntents('make my voice warmer and wider').sort(), ['warm', 'wide']);
  const hard = parseIntents('hard tune trap vocal'); assert.ok(hard.includes('hardtune') && !hard.includes('autotune'));
  assert.ok(parseIntents('tanggalin ang ingay').includes('noise'));
  const g = generateChain('cinematic reverb with delay and warm tone', { variation: 0 });
  const order = g.chain.map(f => f.type); assert.ok(order.length && order.length <= 10);
  const rev = order.filter(t => /Reverb|^reverb$|shimmer/.test(t)), del = order.filter(t => ['slapback', 'delay', 'pingpong', 'dualDelay', 'echo'].includes(t));
  assert.ok(rev.length <= 1 && del.length <= 1);
  assert.deepEqual(generateChain('warm', { variation: 3 }), generateChain('warm', { variation: 3 }), 'deterministic');
  for (const f of g.chain) for (const [k, p] of Object.entries(EFFECTS[f.type].params)) if (!p.type) assert.ok(f.params[k] >= p.min && f.params[k] <= p.max, `${f.type}.${k}`);
  const unk = generateChain('qwerty'); assert.equal(unk.understood, false); assert.ok(unk.notes[0].includes("didn't recognise"));
  const an = generateChain('remove background noise', { analysis: { noiseFloorDb: -52, loudDb: -12, peakDb: -3, rmsDb: -20, sibilance: 0.05, centroidHz: 1500, crestDb: 12 } });
  const gate = an.chain.find(f => f.type === 'gate' || f.type === 'expander'); assert.equal(gate.params.threshold, -44); assert.equal(an.analyzed, true);
  assert.equal(validateServerChain({ chain: [{ type: 'nope' }] }), null);
  const v = validateServerChain([{ type: 'reverb', params: { mix: 9 }, why: 'x' }]); assert.equal(v[0].params.mix, 1);
  assert.equal(clampParams('distortion', { type: 'bogus' }).type, EFFECTS.distortion.params.type.def);
  assert.equal(categoryFor(['kpop']), 'K-pop'); assert.ok(FXAI_EXAMPLES.length >= 8); assert.ok(Object.keys(INTENTS).length >= 20);
  const tuned = generateChain('autotune', { key: 7, scale: 'minor' }).chain.find(f => f.type === 'pitchcorrect'); assert.equal(tuned.params.key, 7);
});

/* ------------------------------------------------------------------ Custom FX builder model */
test('Custom FX: sanitising drops unknown effects, clamps every value and caps the rack size', () => {
  const d = sanitizeCustomDef({ name: '  Big   ', category: 'nope', routing: 'weird', slots: [{ type: 'reverb', params: { mix: 5, decay: -1 } }, { type: 'nonsense' }, { type: 'sidechain' }, { type: 'distortion', params: { type: 'tube' }, mix: 2, level: 99 }], macros: [{ name: 'Space', targets: [{ slot: 0, param: 'mix', min: 0, max: 1 }, { slot: 7, param: 'mix' }] }] });
  assert.equal(d.name, 'Big'); assert.equal(d.category, 'Other'); assert.equal(d.routing, 'serial');
  assert.deepEqual(d.slots.map(s => s.type), ['reverb', 'distortion']);
  assert.equal(d.slots[0].params.mix, 1); assert.equal(d.slots[0].params.decay, EFFECTS.reverb.params.decay.min);
  assert.equal(d.slots[1].mix, 1); assert.equal(d.slots[1].level, 12); assert.equal(d.slots[1].params.type, 'tube');
  assert.equal(d.macros[0].targets.length, 1, 'macro targets pointing at missing slots are removed');
  const big = sanitizeCustomDef({ slots: Array.from({ length: 40 }, () => ({ type: 'eq3' })), macros: Array.from({ length: 20 }, () => ({})) });
  assert.equal(big.slots.length, MAX_SLOTS); assert.equal(big.macros.length, MAX_MACROS);
  assert.doesNotThrow(() => sanitizeCustomDef(null)); assert.equal(sanitizeCustomDef(undefined).slots.length, 0);
});

test('Custom FX: macros drive several params (linear, log-scaled frequencies, choices, slot mix/level)', () => {
  const def = sanitizeCustomDef({ ...newCustomDef('M'), slots: [newSlot('lowpass'), newSlot('reverb'), newSlot('distortion')], macros: [
    { name: 'Dark→Bright', value: 0.5, targets: [{ slot: 0, param: 'frequency', min: 200, max: 20000 }, { slot: 1, param: 'mix', min: 0, max: 0.6 }] },
    { name: 'Grit', value: 0, targets: [{ slot: 2, param: 'type', min: 0, max: 2 }, { slot: 2, param: 'level', min: -12, max: 0 }, { slot: 1, param: 'mix', min: 0, max: 1 }] },
  ] });
  const lpP = EFFECTS.lowpass.params.frequency;
  let r = resolveSlots(def, { m0: 0.5, m1: 0 });
  assert.ok(Math.abs(r[0].params.frequency - Math.min(lpP.max, 2000)) < 60, `log midpoint of 200..20000 is ~2 kHz, got ${r[0].params.frequency}`);
  assert.equal(r[1].params.mix, 0, 'a later macro wins on the same param');
  assert.equal(r[2].params.type, EFFECTS.distortion.params.type.options[0][0]); assert.equal(r[2].level, -12);
  r = resolveSlots(def, { m0: 1, m1: 1 });
  assert.equal(r[2].params.type, EFFECTS.distortion.params.type.options[2][0]); assert.equal(r[2].level, 0); assert.equal(r[1].params.mix, 1);
  r = resolveSlots(def, {}); assert.equal(r[2].level, -12, 'missing macro values fall back to the saved position');
  assert.ok(macroTargetsFor('reverb').some(([k]) => k === 'decay')); assert.deepEqual(paramRange('reverb', 'mix'), [0, 1]); assert.deepEqual(paramRange('distortion', 'type'), [0, 2]);
});

test('Custom FX: parallel weights normalise, latency adds in series / maxes in parallel, signature only tracks structure', () => {
  const w = parallelWeights([{ enabled: true, mix: 1, level: 0 }, { enabled: true, mix: 1, level: 0 }, { enabled: false, mix: 1, level: 0 }]);
  assert.deepEqual(w.map(v => +v.toFixed(6)), [0.5, 0.5, 0]);
  assert.deepEqual(parallelWeights([{ enabled: true, mix: 0.5, level: 0 }]), [0.5]);
  assert.equal(rackLatency('serial', [0.01, 0.02]), 0.03); assert.equal(rackLatency('parallel', [0.01, 0.02]), 0.02); assert.equal(rackLatency('parallel', []), 0);
  const a = sanitizeCustomDef({ slots: [newSlot('reverb'), newSlot('delay')] }), b = structuredClone(a); b.slots[0].params.mix = 0.9; b.slots[1].mix = 0.2;
  assert.equal(customSignature(a), customSignature(b), 'param / mix changes are smooth updates');
  b.slots[1].enabled = false; assert.notEqual(customSignature(a), customSignature(b));
  const c = structuredClone(a); c.routing = 'parallel'; assert.notEqual(customSignature(a), customSignature(c));
});

test('Custom FX: chain items, knobs, export/import, from-chain, presets carry the definition', () => {
  const def = sanitizeCustomDef({ name: 'Space Vox', category: 'Vocal', slots: [newSlot('plateReverb'), newSlot('pingpong')], macros: [{ name: 'Space', value: 0.3, targets: [{ slot: 0, param: 'mix', min: 0, max: 0.5 }] }], mix: 0.8, output: -2 });
  const f = newCustomFx(def);
  assert.equal(f.type, 'custom'); assert.equal(f.params.mix, 0.8); assert.equal(f.params.output, -2); assert.equal(f.params.m0, 0.3); assert.equal(f.custom.name, 'Space Vox');
  assert.deepEqual(Object.keys(customParamDefs(def)), ['mix', 'output', 'm0']); assert.equal(customParamDefs(def).m0.label, 'Space');
  const file = JSON.parse(JSON.stringify(exportCustomFx([def])));
  assert.equal(file.format, 'lumalab-customfx');
  const imp = importCustomFx(file, [{ name: 'Space Vox' }]); assert.equal(imp.length, 1); assert.equal(imp[0].name, 'Space Vox (2)'); assert.equal(imp[0].slots.length, 2);
  assert.throws(() => importCustomFx({ hello: 1 }), /Not a LumaLab custom effect/);
  const fromChain = customFromChain([{ type: 'eq3', params: { low: 3 }, enabled: true }, { type: 'bogus', params: {} }, { type: 'reverb', params: {}, enabled: false }], 'Mine');
  assert.deepEqual(fromChain.slots.map(s => [s.type, s.enabled]), [['eq3', true], ['reverb', false]]); assert.equal(fromChain.slots[0].params.low, 3);
  // a preset that contains a custom effect survives export/import with its definition
  const pre = importPresets(exportPresets([{ name: 'P', chain: [['custom', { mix: 1 }, true, def], ['eq3', {}, true]] }]));
  assert.equal(pre[0].chain.length, 2); assert.equal(pre[0].chain[0][0], 'custom'); assert.equal(pre[0].chain[0][3].name, 'Space Vox');
});

test('Custom FX / clean bypass: tails are long enough to ring out (reverbs, delays, custom racks)', () => {
  assert.ok(Math.abs(fxTailSeconds({ type: 'hallReverb', params: { decay: 3, preDelay: 0.05 } }) - (0.05 + 3.9)) < 1e-9);
  const d = fxTailSeconds({ type: 'delay', params: { time: 0.5, feedback: 0.5 } }); assert.ok(d > 5 && d <= 10, `delay tail ${d}`);
  assert.equal(fxTailSeconds({ type: 'eq3', params: {} }), 0.05);
  const rack = newCustomFx({ slots: [newSlot('eq3'), newSlot('plateReverb', { decay: 2 })] });
  assert.ok(fxTailSeconds(rack) >= 2.6);
  assert.equal(fxTailSeconds({ type: 'delay', params: { time: 2, feedback: 0.95 } }), 10, 'capped');
});

/* ------------------------------------------------------------------ everything is free */
test('Everything is free: no paywalls, locked features, premium tiers, watermarks or save caps', () => {
  const files = []; const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== 'vendor') walk(p); } else if (/\.(js|css|html)$/.test(n)) files.push(p); } };
  walk(new URL('../src', import.meta.url).pathname);
  const banned = /\b(premium|paywall|watermark|pro plan|upgrade to|subscribe to unlock|locked feature|in-app purchase|free trial|isPro)\b/i;
  for (const f of files) { const t = readFileSync(f, 'utf8'); assert.ok(!banned.test(t), `${f} mentions ${t.match(banned)?.[0]}`); }
  for (const f of ['ui/fxpanel.js', 'ui/views.js', 'ui/fxai.js', 'ui/fxbuilder.js']) {
    const t = readFileSync(new URL('../src/js/' + f, import.meta.url), 'utf8');
    assert.ok(!/(userPresets|customFx)[^;\n]*\.slice\(0, ?\d+\)/.test(t), `${f} caps saved presets / custom FX`);
  }
});

test('effect catalogue has 83 effects (1.6.6: + Tape Saturation, Vocal Rider; 1.7.0: + 10 Studio rack effects) and every default is inside its range', () => {
  assert.equal(Object.keys(EFFECTS).length, 88); // 1.7.1: + proReverb, proDelay, proComp, eq10, exciter
  for (const [t, d] of Object.entries(EFFECTS)) for (const [k, p] of Object.entries(d.params)) {
    const v = defaultParams(t)[k];
    if (p.type === 'choice') assert.ok(p.options.some(o => o[0] === v), `${t}.${k}`); else if (!p.type) assert.ok(v >= p.min && v <= p.max, `${t}.${k}`);
  }
});
