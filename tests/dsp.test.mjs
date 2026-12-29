import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { yin } from '../src/js/dsp/yin.js';
import { freqToMidi, midiToFreq, nearestScaleNote, inScale } from '../src/js/dsp/scales.js';
import { Psola } from '../src/js/dsp/psola.js';
import { DelayLinePitchShifter } from '../src/js/dsp/pitchshift.js';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { NoiseGate, limit, dbToLin } from '../src/js/dsp/dynamics.js';
import { integratedLoudness, truePeak, samplePeak, kWeightingCoeffs } from '../src/js/dsp/loudness.js';
import { encodeWav, decodeWav } from '../src/js/dsp/wav.js';
import { encodeMp3 } from '../src/js/dsp/mp3.js';
import { generateImpulse, driveCurve } from '../src/js/dsp/generators.js';
import { scaledPreset, normalizeGainDb, MASTERING_PRESETS } from '../src/js/model/mastering-def.js';

const SR = 48000;
const sine = (f, sec, amp = 0.5, sr = SR, phase = 0) => { const n = Math.round(sec * sr), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr + phase); return x; };
const runBlocks = (proc, x, block = 128) => { const y = new Float32Array(x.length); for (let i = 0; i + block <= x.length; i += block) proc(x.subarray(i, i + block), y.subarray(i, i + block)); return y; };
const harm = (f, sec, amp = 0.5) => { const n = Math.round(sec * SR), x = new Float32Array(n); for (let h = 1; h <= 10; h++) for (let i = 0; i < n; i++) x[i] += amp * 0.6 * Math.sin(2 * Math.PI * f * h * i / SR) / h; return x; };
const detect = (x, sr = SR) => yin(x, sr, { minFreq: 60, maxFreq: 1500 }).freq;

test('YIN detects sine pitch within 0.5%', () => {
  for (const f of [82.4, 110, 220, 261.63, 440, 880]) {
    const got = detect(sine(f, 0.06));
    assert.ok(Math.abs(got - f) / f < 0.005, `${f} -> ${got}`);
  }
});

test('YIN detects a harmonic-rich (sawtooth-like) tone', () => {
  const n = 3000, f = 196, x = new Float32Array(n);
  for (let h = 1; h <= 8; h++) for (let i = 0; i < n; i++) x[i] += Math.sin(2 * Math.PI * f * h * i / SR) / h * 0.3;
  assert.ok(Math.abs(detect(x) - f) < 1.5);
});

test('YIN reports silence and noise as unvoiced', () => {
  assert.equal(yin(new Float32Array(2048), SR).freq, 0);
  let s = 1; const nz = new Float32Array(2048).map(() => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; });
  assert.equal(yin(nz, SR, { threshold: 0.1 }).freq, 0);
});

test('scales: MIDI conversion and nearest-note snapping', () => {
  assert.ok(Math.abs(freqToMidi(440) - 69) < 1e-9);
  assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 1e-3);
  assert.equal(nearestScaleNote(60.4, 0, 'major'), 60);
  assert.equal(nearestScaleNote(61.6, 0, 'major'), 62);
  assert.equal(nearestScaleNote(61.4, 0, 'chromatic'), 61);
  assert.equal(nearestScaleNote(64.4, 9, 'minor'), 64);   // A minor contains E
  assert.ok(inScale(63, 0, 'minor') && !inScale(63, 0, 'major'));
});

test('PSOLA shifts pitch by an octave and a fifth', () => {
  for (const ratio of [2, 1.5, 0.75]) {
    const f = 220, x = harm(f, 1.0), ps = new Psola(SR);
    const period = SR / f;
    const y = runBlocks((i, o) => ps.process(i, o, period, ratio, 1), x);
    const got = detect(y.subarray(24000, 27000));
    assert.ok(Math.abs(got - f * ratio) / (f * ratio) < 0.01, `ratio ${ratio}: ${got}`);
  }
});

test('PSOLA at ratio 1 reconstructs the input (after latency)', () => {
  const x = sine(300, 0.6), ps = new Psola(SR);
  const y = runBlocks((i, o) => ps.process(i, o, SR / 300, 1, 1), x);
  const L = ps.latency; let err = 0, e = 0;
  for (let i = 10000; i < 25000; i++) { err += (y[i] - x[i - L]) ** 2; e += x[i - L] ** 2; }
  assert.ok(err / e < 0.01, `relative error ${err / e}`);
});

test('PSOLA formant control keeps pitch while changing spectrum', () => {
  const f = 200, n = SR, x = new Float32Array(n);
  for (let h = 1; h <= 10; h++) for (let i = 0; i < n; i++) x[i] += Math.sin(2 * Math.PI * f * h * i / SR) / h * 0.2;
  const a = new Psola(SR), b = new Psola(SR);
  const y1 = runBlocks((i, o) => a.process(i, o, SR / f, 1, 1), x);
  const y2 = runBlocks((i, o) => b.process(i, o, SR / f, 1, 1.4), x);
  const p2 = detect(y2.subarray(24000, 27000));
  assert.ok(Math.abs(p2 - f) < 3, `pitch kept: ${p2}`);
  let d = 0; for (let i = 20000; i < 30000; i++) d += Math.abs(y1[i] - y2[i]);
  assert.ok(d > 50, 'formant shift changes the waveform');
});

test('Delay-line pitch shifter: +12 semitones doubles frequency', () => {
  const s = new DelayLinePitchShifter(SR, 40), x = sine(220, 1);
  const y = runBlocks((i, o) => s.process(i, o, 2), x);
  const got = detect(y.subarray(20000, 23000));
  assert.ok(Math.abs(got - 440) < 13, `${got}`);
});

test('AutoTune pulls an out-of-tune note to the scale', () => {
  // 452 Hz is ~ +47 cents above A4; in C major the nearest note is A (440)
  const at = new AutoTuneCore(SR, { key: 0, scale: 'major', strength: 1, speed: 0 });
  const y = runBlocks((i, o) => at.process(i, o), sine(452, 1.2, 0.5));
  const got = detect(y.subarray(40000, 43000));
  assert.ok(Math.abs(got - 440) < 3, `corrected to ${got}`);
});

test('AutoTune strength 0 leaves pitch alone; transpose works', () => {
  const a = new AutoTuneCore(SR, { strength: 0 });
  const y = runBlocks((i, o) => a.process(i, o), sine(452, 1.0));
  assert.ok(Math.abs(detect(y.subarray(30000, 33000)) - 452) < 3);
  const b = new AutoTuneCore(SR, { correct: false, shift: 12 });
  const z = runBlocks((i, o) => b.process(i, o), harm(200, 1.0));
  assert.ok(Math.abs(detect(z.subarray(30000, 33000)) - 400) < 5);
});

test('v1.2 harmony voice: third up is diatonic (major third on C, minor third on E in C major)', () => {
  // C4 = 261.63 Hz -> E4 329.63 (major third); E4 329.63 -> G4 392.0 (minor third), both in C major
  for (const [inF, outF] of [[261.63, 329.63], [329.63, 392.0]]) {
    const v = new AutoTuneCore(SR, { correct: false, harmonize: true, shift: 4, key: 0, scale: 'major', speed: 0, mix: 1 });
    const y = runBlocks((i, o) => v.process(i, o), harm(inF, 1.2));
    const got = detect(y.subarray(40000, 43000));
    assert.ok(Math.abs(got - outF) / outF < 0.012, `${inF} -> ${got} (want ${outF})`);
  }
});

test('AutoTune is allocation-stable and finite on silence and noise', () => {
  const a = new AutoTuneCore(SR);
  let s = 3; const nz = new Float32Array(SR).map(() => { s = (s * 16807) % 2147483647; return (s / 2147483647 - 0.5) * 0.1; });
  const y = runBlocks((i, o) => a.process(i, o), nz);
  assert.ok(y.every(Number.isFinite));
});

test('Noise gate attenuates below threshold and passes above', () => {
  const g = new NoiseGate(SR, { threshold: -30, range: -80, hold: 0, release: 10 });
  const quiet = sine(500, 0.3, dbToLin(-50)), loud = sine(500, 0.3, dbToLin(-10));
  const oq = new Float32Array(quiet.length), ol = new Float32Array(loud.length);
  g.process([quiet], [oq]); g.process([loud], [ol]);
  assert.ok(samplePeak([oq.subarray(10000)]) < dbToLin(-80));
  assert.ok(samplePeak([ol.subarray(5000)]) > dbToLin(-11));
});

test('Limiter: sample peak never exceeds ceiling and quiet audio is untouched', () => {
  const x = sine(100, 0.5, 2.5), y = limit([x, x], SR, { ceilingDb: -1 });
  assert.ok(samplePeak(y) <= dbToLin(-1) + 1e-6);
  const q = sine(100, 0.5, 0.3), qy = limit([q], SR, { ceilingDb: -1 });
  let maxd = 0; for (let i = 0; i < q.length; i++) maxd = Math.max(maxd, Math.abs(qy[0][i] - q[i]));
  assert.ok(maxd < 1e-6);
});

test('K-weighting matches BS.1770 reference coefficients at 48 kHz', () => {
  const [s1, s2] = kWeightingCoeffs(48000);
  const close = (a, b) => Math.abs(a - b) < 1e-6;
  assert.ok(close(s1.b[0], 1.53512485958697) && close(s1.b[1], -2.69169618940638) && close(s1.b[2], 1.19839281085285));
  assert.ok(close(s1.a[1], -1.69065929318241) && close(s1.a[2], 0.73248077421585));
  assert.ok(close(s2.a[1], -1.99004745483398) && close(s2.a[2], 0.99007225036621));
});

test('Integrated loudness: stereo 1 kHz sine at -23 dBFS reads -23 LUFS', () => {
  const x = sine(1000, 5, dbToLin(-23));
  const l = integratedLoudness([x, x], SR);
  assert.ok(Math.abs(l - (-23)) < 0.15, `${l}`);
  const m = integratedLoudness([sine(1000, 5, 1)], SR); // mono full scale = -3.01 LUFS
  assert.ok(Math.abs(m - (-3.01)) < 0.15, `${m}`);
  assert.equal(integratedLoudness([new Float32Array(SR)], SR), -Infinity);
});

test('Loudness works at 44.1 kHz too', () => {
  const x = sine(1000, 4, dbToLin(-18), 44100);
  assert.ok(Math.abs(integratedLoudness([x, x], 44100) + 18) < 0.2);
});

test('True peak catches inter-sample peaks (fs/4 sine at 45°)', () => {
  const n = 4800, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin(Math.PI / 2 * i + Math.PI / 4);
  const sp = samplePeak([x]), tp = truePeak([x]);
  assert.ok(Math.abs(sp - Math.SQRT1_2) < 1e-3);
  assert.ok(tp > 0.97 && tp < 1.03, `tp ${tp}`);
});

test('WAV encode/decode round trip at 16/24/32-bit', () => {
  const x = sine(440, 0.1, 0.8), r = sine(660, 0.1, 0.4);
  for (const bits of [16, 24, 32]) {
    const buf = encodeWav([x, r], 44100, bits);
    assert.equal(buf.byteLength, 44 + x.length * 2 * bits / 8);
    const d = decodeWav(buf);
    assert.equal(d.sampleRate, 44100); assert.equal(d.channels.length, 2);
    const tol = bits === 16 ? 2 / 32768 : bits === 24 ? 2 / 8388608 : 1e-7;
    for (let i = 0; i < x.length; i += 97) assert.ok(Math.abs(d.channels[0][i] - x[i]) < tol && Math.abs(d.channels[1][i] - r[i]) < tol);
  }
  const hdr = new Uint8Array(encodeWav([x], 48000, 24), 0, 4);
  assert.equal(String.fromCharCode(...hdr), 'RIFF');
});

test('MP3 encoder (vendored lamejs) produces valid frames', () => {
  const src = readFileSync(new URL('../src/vendor/lame.min.js', import.meta.url), 'utf8');
  const lamejs = new Function(src + '\nreturn lamejs;')();
  const x = sine(440, 1, 0.5, 44100);
  const mp3 = encodeMp3(lamejs, [x, x], 44100, 128);
  assert.ok(mp3.length > 10000 && mp3.length < 30000, `size ${mp3.length}`);
  assert.equal(mp3[0], 0xff); assert.equal(mp3[1] & 0xe0, 0xe0);
});

test('Reverb impulse decays and is deterministic', () => {
  const [l, r] = generateImpulse(SR, { decay: 1, preDelay: 0.01 });
  assert.equal(l.length, Math.round(SR * (0.01 + 1 * 1.3))); // 1.6.5: tail runs past -60 dB and fades out
  const e = (a, s, n) => { let t = 0; for (let i = s; i < s + n; i++) t += a[i] * a[i]; return t; };
  assert.ok(e(l, 1000, 4800) > 100 * e(l, l.length - 4800, 4800));
  assert.deepEqual(generateImpulse(SR, { decay: 1 })[1].slice(0, 2000), generateImpulse(SR, { decay: 1 })[1].slice(0, 2000));
  assert.notDeepEqual(l.slice(1000, 1100), r.slice(1000, 1100));
});

test('Drive curves are monotonic and bounded', () => {
  for (const t of ['soft', 'hard', 'tube', 'fuzz']) {
    const c = driveCurve(0.7, t);
    for (let i = 1; i < c.length; i++) assert.ok(c[i] >= c[i - 1] - 1e-6, t);
    assert.ok(Math.max(...c.map(Math.abs)) <= 1.0001);
  }
});

test('Mastering presets: all nine present, intensity scales moves, normalize gain', () => {
  assert.deepEqual(Object.keys(MASTERING_PRESETS), ['Universal', 'Warm', 'Balanced', 'Vocal', 'Hip-Hop', 'Pop', 'R&B', 'Electronic', 'Streaming', 'Rap', 'Bright', 'Acoustic', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch', 'Clean', 'Loud']); // 1.7.6: + Clean, Loud; 1.7.1: + Streaming, Rap, Bright; 1.7.4: + quick-master tiles
  const a = scaledPreset('Hip-Hop', 0), b = scaledPreset('Hip-Hop', 100);
  assert.equal(a.eq.low, 0); assert.equal(a.comp.ratio, 1); assert.equal(b.eq.low, 2 * MASTERING_PRESETS['Hip-Hop'].eq.low); // 100 = twice the preset's move
  assert.equal(normalizeGainDb(-20, -14), 6);
});

test('Mastering finish stage hits the LUFS target under the true-peak ceiling', async () => {
  const { finishMaster } = await import('../src/js/dsp/finish.js');
  // drum-like material: decaying noise bursts on a sine bed (high crest factor)
  const n = SR * 6, x = new Float32Array(n); let s = 5;
  for (let i = 0; i < n; i++) { const t = (i % 24000) / SR; s = (s * 16807) % 2147483647; x[i] = 0.08 * Math.sin(2 * Math.PI * 110 * i / SR) + (s / 2147483647 - 0.5) * 1.6 * Math.exp(-t * 30); }
  for (const target of [-14, -10]) {
    const r = finishMaster([x, x], SR, { target, ceilingDb: -1 });
    assert.ok(r.after.truePeakDb <= -0.9, `tp ${r.after.truePeakDb}`);
    assert.ok(Math.abs(r.after.lufs - target) < 0.6, `target ${target} got ${r.after.lufs}`);
  }
  assert.throws(() => finishMaster([new Float32Array(SR)], SR), /silent/);
});
