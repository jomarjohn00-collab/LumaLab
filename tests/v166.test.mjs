// LumaLab 1.6.6 unit tests: brickwall limiter, clip DSP, Auto Vocal / Clip AI decisions, rhymes, project clip/freeze model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamLimiter, limit } from '../src/js/dsp/dynamics.js';
import { VocalRider } from '../src/js/dsp/fx.js';
import * as C from '../src/js/dsp/clipops.js';
import { autoVocalChain } from '../src/js/model/autovocal.js';
import { analyzeVoice } from '../src/js/dsp/analysis.js';
import { rhymesFor, rhymeKey, lastWord } from '../src/js/model/rhymes.js';
import * as P from '../src/js/model/project.js';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { EFFECTS, CHAIN_PRESETS } from '../src/js/model/effects-def.js';

const sr = 48000;
const tone = (f, secs = 1, a = 0.4) => { const x = new Float32Array(Math.round(sr * secs)); for (let i = 0; i < x.length; i++) x[i] = a * Math.sin(2 * Math.PI * f * i / sr); return x; };
const zcFreq = x => { let c = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) c++; return c / (x.length / sr); };
const rmsDb = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return 10 * Math.log10(s / (b - a)); };
let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);

test('streaming brickwall: never above the ceiling (incl. inter-sample estimate), transparent below it, no steps', () => {
  const L = new StreamLimiter(sr, { ceilingDb: -1 }), n = sr, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (i > sr * 0.3 && i < sr * 0.6 ? 3 : 0.4) * Math.sin(2 * Math.PI * 997 * i / sr) + (i % 7000 < 20 && i > sr * 0.3 ? 4 * rnd() : 0);
  const y = new Float32Array(n), o = [new Float32Array(128), new Float32Array(128)];
  for (let i = 0; i < n; i += 128) { const a = x.subarray(i, i + 128); L.process([a, a], o); y.set(o[0], i); }
  const ceil = Math.pow(10, -1 / 20); let mx = 0; for (const v of y) mx = Math.max(mx, Math.abs(v));
  assert.ok(mx <= ceil + 1e-6, `peak ${mx}`);
  let err = 0; for (let i = 2000; i < sr * 0.25; i++) err = Math.max(err, Math.abs(y[i] - x[i - L.latency])); assert.ok(err < 1e-6, `below-ceiling error ${err}`);
  // smooth gain: a sine that jumps +17.5 dB comes out without steps (max sample delta stays that of a sine at the ceiling)
  const L2 = new StreamLimiter(sr, { ceilingDb: -1 }), z = new Float32Array(sr); for (let i = 0; i < sr; i++) z[i] = (i > sr / 2 ? 3 : 0.4) * Math.sin(2 * Math.PI * 997 * i / sr);
  let d = 0, prev = 0; for (let i = 0; i < sr; i += 128) { const a = z.subarray(i, i + 128); L2.process([a, a], o); for (const v of o[0]) { d = Math.max(d, Math.abs(v - prev)); prev = v; } }
  assert.ok(d < 0.13, `max step ${d}`); // 2*pi*997/48000 * 0.891 = 0.116
  // agrees with the offline limiter's guarantee
  assert.ok(Math.max(...limit([x], sr, { ceilingDb: -1 })[0].map(Math.abs)) <= ceil + 1e-6);
});

test('vocal rider moves quiet and loud lines toward the target within its range; silence stays put', () => {
  const R = new VocalRider(sr, { target: -18, range: 6, speed: 100 });
  const quiet = tone(220, 2, 0.05), loud = tone(220, 2, 0.6), sil = new Float32Array(sr);
  const run = x => { const y = new Float32Array(x.length), o = [new Float32Array(128), new Float32Array(128)]; for (let i = 0; i + 128 <= x.length; i += 128) { const a = x.subarray(i, i + 128); R.process([a, a], o); y.set(o[0], i); } return y; };
  const q = run(quiet); assert.ok(rmsDb(q, sr) - rmsDb(quiet, sr) > 5.5, 'quiet raised ~6 dB');
  const l = run(loud); assert.ok(rmsDb(loud, sr) - rmsDb(l, sr) > 5.5, 'loud lowered ~6 dB');
  const s = run(sil); assert.ok(s.every(v => v === 0));
});

test('AutoPitch detection is cheaper (decimated ~16 kHz, 40 ms window) and instances are staggered', () => {
  const a = new AutoTuneCore(sr), b = new AutoTuneCore(sr);
  assert.equal(a.decim, 3); assert.equal(a.detLen, 640); assert.notEqual(a.sinceDet, b.sinceDet);
});

test('clip DSP: time-stretch keeps pitch, transpose keeps length, reverse, normalize', () => {
  const x = tone(220, 1.5);
  const s = C.timeStretch([x], sr, 1.5)[0]; assert.equal(s.length, Math.round(x.length * 1.5)); assert.ok(Math.abs(zcFreq(s) - 220) < 3, zcFreq(s));
  const s2 = C.timeStretch([x], sr, 0.6)[0]; assert.ok(Math.abs(zcFreq(s2) - 220) < 3);
  const t = C.transpose([x], sr, 7)[0]; assert.equal(t.length, x.length); assert.ok(Math.abs(zcFreq(t) / (220 * 2 ** (7 / 12)) - 1) < 0.03, zcFreq(t));
  const r = C.reverse([Float32Array.from([1, 2, 3])])[0]; assert.deepEqual([...r], [3, 2, 1]);
  assert.ok(Math.abs(C.normalizeGain([x], -1) - Math.pow(10, -1 / 20) / 0.4) < 1e-3);
  assert.equal(C.normalizeGain([new Float32Array(10)]), 1);
});

test('denoise lowers the measured noise floor by >8 dB and leaves the voice level', () => {
  const n = sr * 3, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (i > sr && i < 2 * sr ? 0.3 * Math.sin(2 * Math.PI * 300 * i / sr) : 0) + 0.02 * rnd();
  const y = C.denoise([x, x], sr, { amount: 0.7 })[0];
  assert.ok(rmsDb(x, sr * 0.1, sr * 0.9) - rmsDb(y, sr * 0.1, sr * 0.9) > 8);
  assert.ok(Math.abs(rmsDb(x, sr * 1.2, sr * 1.8) - rmsDb(y, sr * 1.2, sr * 1.8)) < 1);
  const plan = C.autoCleanPlan(C.clipStats([x], sr)); assert.equal(plan.plan[0][0], 'denoise');
  const clean = C.autoCleanPlan(C.clipStats([tone(300, 1, 0.9)], sr)); assert.ok(!clean.plan.some(p => p[0] === 'denoise'));
});

test('Auto Vocal: settings follow the measurements, deterministic, every effect explains itself', () => {
  const n = sr * 4, noisy = new Float32Array(n), clean = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = (i % sr < sr * 0.6) ? 0.3 * Math.sin(2 * Math.PI * 196 * i / sr) + 0.1 * Math.sin(2 * Math.PI * 7000 * i / sr) : 0; noisy[i] = v + 0.03 * rnd(); clean[i] = v; }
  const a = autoVocalChain(analyzeVoice(noisy, sr)), b = autoVocalChain(analyzeVoice(noisy, sr)), c = autoVocalChain(analyzeVoice(clean, sr));
  assert.deepEqual(a.chain, b.chain);
  assert.ok(a.chain.some(f => f.type === 'expander'), 'noise -> expander'); assert.ok(!c.chain.some(f => f.type === 'expander'), 'clean -> none');
  for (const f of a.chain) { assert.ok(EFFECTS[f.type], f.type); assert.ok(f.why.length > 10); }
  assert.equal(a.chain.at(-1).type, 'limiter'); assert.equal(a.fx().length, a.chain.length);
  assert.throws(() => autoVocalChain(analyzeVoice(new Float32Array(sr), sr)));
});

test('offline rhymes (English + Filipino), own words first', () => {
  assert.ok(rhymesFor('night').perfect.includes('light'));
  assert.ok(rhymesFor('sky').perfect.includes('fly'));
  assert.ok(rhymesFor('heart').perfect.includes('start'));
  assert.ok(rhymesFor('araw').perfect.includes('ilaw'));
  assert.ok(rhymesFor('mahal').perfect.includes('dasal'));
  assert.equal(rhymesFor('nightlight', ['moonlight']).perfect[0], 'moonlight');
  assert.equal(lastWord('I walk alone tonight,\n'), 'tonight'); assert.equal(rhymeKey('day'), rhymeKey('way'));
});

test('clip model: fades, shift/slip, loops (split keeps phase), processed audio, freeze/flatten, audio ids', () => {
  const p = P.createProject('t'), t = P.createTrack(p, 'audio'), c = P.addAudioClip(p, t.id, 'a1', 1, 4);
  P.setClipFades(p, c.id, { fadeIn: 3, fadeOut: 3 }); assert.equal(c.fadeIn, 2); assert.equal(c.fadeOut, 2); // 1.8.5: each fade ≤ half the clip
  P.nudgeClip(p, c.id, -5); assert.equal(c.start, 0);
  P.trimClip(p, c.id, 'left', 1); assert.equal(c.offset, 1); P.slipClip(p, c.id, 0.5); assert.equal(c.offset, 0.5);
  const len = c.duration; P.toggleClipLoop(p, c.id); assert.equal(c.loopLen, len); assert.equal(c.duration, 2 * len);
  P.trimClip(p, c.id, 'right', c.start + 5 * len); assert.ok(Math.abs(c.duration - 5 * len) < 1e-9, 'looped clip extends');
  const r = P.splitClip(p, c.id, c.start + 1.25 * len); assert.equal(r.offset, c.offset); assert.ok(Math.abs(r.loopPhase - 0.25 * len) < 1e-9);
  P.replaceClipAudio(p, c.id, 'a2', 2.5, '(rev)'); assert.equal(c.audioId, 'a2'); assert.equal(c.duration, 2.5); assert.ok(!c.loopLen); assert.match(c.name, /\(rev\)$/);
  assert.ok(P.canFreeze(p, t.id)); P.freezeTrack(p, t.id, 'frz1'); assert.equal(t.frozen.audioId, 'frz1'); assert.ok(P.audioIdsOf(p).includes('frz1'));
  P.unfreezeTrack(p, t.id); assert.equal(t.frozen, null);
  t.fx = [{ id: 'x', type: 'compressor', enabled: true, params: {} }];
  P.flattenTrack(p, t.id, 'flat1', 10, 2); assert.equal(p.clips.filter(x => x.trackId === t.id).length, 1); assert.equal(t.fx.length, 0); const f = p.clips.find(x => x.trackId === t.id); assert.equal(f.start, 2); assert.equal(f.offset, 2);
});

test('1.6.6 catalogue: new effects and presets resolve, nothing references unknown effects', () => {
  for (const k of ['tape', 'rider']) assert.ok(EFFECTS[k]);
  for (const n of ['Clean Studio (light CPU)', 'Radio Ready', 'Tape Vocal', 'Doubled Pop', 'Shimmer Ballad', 'Slap Rock', 'Podcast Leveler']) for (const [ty] of CHAIN_PRESETS[n]) assert.ok(EFFECTS[ty], `${n}: ${ty}`);
  assert.match(EFFECTS.limiter.desc, /no clipping/);
});
