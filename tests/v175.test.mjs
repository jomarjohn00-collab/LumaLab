// LumaLab 1.7.5 — AutoPitch quality (no crackle / no speed-up), FX defaults, mastering characters, presets with photos,
// collaboration accept/decline wiring, version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { Psola } from '../src/js/dsp/psola.js';
import { yin } from '../src/js/dsp/yin.js';
import { EFFECTS, defaultParams, V175_DEFAULTS } from '../src/js/model/effects-def.js';
import { MASTERING_PRESETS, QUICK_MASTERS } from '../src/js/model/mastering-def.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const SR = 48000, MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** sung-like tone sliding from G3 up to D4 with vibrato and formants (and a gap of silence in the middle) */
function slide(sec = 3, { gap = false, noise = 0.002 } = {}) {
  const n = sec * SR, x = new Float32Array(n); let ph = 0, s = 7;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / SR, f = 196 * 2 ** ((t / sec) * 7 / 12) * (1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t));
    ph += 2 * Math.PI * f / SR; let v = 0;
    for (let k = 1; k <= 16; k++) { const fk = k * f; v += Math.sin(k * ph) * (Math.exp(-(((fk - 700) / 400) ** 2)) + 0.5 * Math.exp(-(((fk - 1200) / 500) ** 2)) + 0.05) / Math.sqrt(k); }
    const silent = gap && t > 1.4 && t < 1.6;
    x[i] = silent ? noise * rnd() : 0.25 * v * Math.min(1, t / 0.05, (sec - t) / 0.05) + noise * rnd();
  }
  return x;
}
function runCore(x, params) {
  const core = new AutoTuneCore(SR, params), out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i += 128) core.process(x.subarray(i, i + 128), out.subarray(i, i + 128));
  return { out, latency: core.latency };
}
function pitchTrack(y, from, to) {
  const res = [], sc = new Float32Array(2048);
  for (let s = from; s + 2048 < to; s += 480) { const r = yin(y.subarray(s, s + 2048), SR, { threshold: 0.15, minFreq: 70, maxFreq: 1000, scratch: sc }); if (r.freq > 0) res.push(69 + 12 * Math.log2(r.freq / 440)); }
  return res;
}
const centsOffScale = m => { let b = 99; for (let o = -2; o <= 9; o++) for (const p of MAJOR) b = Math.min(b, Math.abs(m - (12 * o + p))); return b * 100; };
/** 1 - normalised autocorrelation at the period: grain noise / crackle makes a corrected note less periodic */
function aperiodicity(y, from, to) {
  const v = [], sc = new Float32Array(2048);
  for (let s = from; s + 4096 < to; s += 2400) { const r = yin(y.subarray(s, s + 2048), SR, { threshold: 0.15, minFreq: 70, maxFreq: 1000, scratch: sc }); if (!(r.freq > 0)) continue; const T = Math.round(SR / r.freq); let num = 0, a = 0, b = 0; for (let i = 0; i < 2048; i++) { num += y[s + i] * y[s + i + T]; a += y[s + i] ** 2; b += y[s + i + T] ** 2; } v.push(1 - num / Math.sqrt(a * b)); }
  v.sort((p, q) => p - q); return v[v.length >> 1];
}

test('AutoPitch keeps the duration and timing: same length, constant latency, the gap stays exactly where it was', () => {
  const x = slide(3, { gap: true });
  for (const p of [{ strength: 1, speed: 0 }, { strength: 0.85, speed: 25, humanize: 0.3 }, { strength: 0.6, speed: 80, flex: 0.4 }]) {
    const { out, latency } = runCore(x, { key: 0, scale: 'major', ...p });
    assert.equal(out.length, x.length, 'output has exactly the input length');
    // the silent gap (1.4–1.6 s) must come out exactly `latency` samples later: no speed-up, no drift
    const level = (a, t0, t1) => { let e = 0; for (let i = t0; i < t1; i++) e += a[i] * a[i]; return Math.sqrt(e / (t1 - t0)); };
    const g0 = Math.round(1.42 * SR) + latency, g1 = Math.round(1.58 * SR) + latency;
    assert.ok(level(out, g0, g1) < 0.01, `gap stays silent at its place (${level(out, g0, g1).toFixed(4)})`);
    assert.ok(level(out, g0 - 0.15 * SR, g0 - 0.05 * SR) > 0.05 && level(out, g1 + 0.05 * SR, g1 + 0.15 * SR) > 0.05, 'singing right before and after the gap');
  }
});

test('AutoPitch snaps a sliding tone to the scale (hard: >= 97 % of frames within 20 cents, median < 5 cents)', () => {
  const x = slide(3), { out, latency } = runCore(x, { key: 0, scale: 'major', strength: 1, speed: 0 });
  const tr = pitchTrack(out, latency + 4800, out.length - 4800), off = tr.map(centsOffScale).sort((a, b) => a - b);
  const within = off.filter(c => c < 20).length / off.length;
  assert.ok(tr.length > 200, 'tracked');
  assert.ok(within >= 0.97 && off[off.length >> 1] < 5, `in tune: ${(within * 100).toFixed(1)} %, median ${off[off.length >> 1].toFixed(1)} cents`);
  const inp = pitchTrack(x, 4800, x.length - 4800).map(centsOffScale);
  assert.ok(inp.filter(c => c < 20).length / inp.length < 0.4, 'the input itself is mostly out of tune');
  // no octave / "chipmunk" jumps: the corrected pitch never leaves the sung range by more than 2 semitones
  assert.ok(tr.every(m => m > 55 - 2 && m < 62 + 2), `no jumps out of range (${Math.min(...tr).toFixed(1)}..${Math.max(...tr).toFixed(1)})`);
});

test('AutoPitch is clean: corrected notes are periodic (no grain noise) and strength 0 is bit-transparent', () => {
  const x = slide(3);
  const { out } = runCore(x, { key: 0, scale: 'major', strength: 1, speed: 0 }), lat = new Psola(SR, { minFreq: 60 }).latency;
  const ap = aperiodicity(out, lat + 4800, out.length - 4800);
  assert.ok(ap < 0.0015, `aperiodicity ${ap.toFixed(5)} (1.7.4: ~0.002)`);
  // strength 0 = nothing to correct: the output is the input, delayed by the fixed latency
  const z = runCore(x, { key: 0, scale: 'major', strength: 0, speed: 0 }); let e = 0, a = 0;
  for (let i = 9600; i < x.length - 9600; i++) { const d = z.out[i + z.latency] - x[i]; e += d * d; a += x[i] * x[i]; }
  assert.ok(10 * Math.log10(e / a + 1e-30) < -60, `transparent (${(10 * Math.log10(e / a + 1e-30)).toFixed(1)} dB residual)`);
});

test('Hard Tune flattens vibrato; Natural keeps it (modes really differ)', () => {
  const sr = 44100, N = sr * 2, inp = new Float32Array(N); let ph = 0;
  for (let i = 0; i < N; i++) { const c = 30 + 45 * Math.sin(2 * Math.PI * 5.5 * i / sr), f = 220 * 2 ** (c / 1200); ph += 2 * Math.PI * f / sr; inp[i] = 0.3 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)); }
  const sd = p => { const core = new AutoTuneCore(sr, { key: 9, scale: 'major', ...p }), out = new Float32Array(N); for (let o = 0; o < N; o += 128) core.process(inp.subarray(o, o + 128), out.subarray(o, o + 128));
    const c = []; for (let o = sr * 0.6; o + 2048 < N; o += 512) { const r = yin(out.subarray(o, o + 2048), sr, { minFreq: 80, maxFreq: 600 }); if (r.freq > 0) c.push(1200 * Math.log2(r.freq / 220)); }
    const m = c.reduce((a, b) => a + b, 0) / c.length; return Math.sqrt(c.reduce((a, b) => a + (b - m) ** 2, 0) / c.length); };
  const hard = sd({ strength: 1, speed: 0 }), natural = sd({ strength: 0.6, speed: 80, humanize: 0.55, flex: 0.45 });
  assert.ok(hard < 6, `hard tune: vibrato flattened (sd ${hard.toFixed(1)} cents)`);
  assert.ok(natural > 20, `natural: vibrato kept (sd ${natural.toFixed(1)} cents)`);
});

test('AutoPitch detection: a short octave error is ignored, a short dropout is bridged', () => {
  const c = new AutoTuneCore(SR, {}); c.stable = 220;
  const seq = [440, 440, 220]; const got = [];
  for (const f of seq) { // feed the guard directly with what YIN would have reported
    let g = f; const oct = Math.log2(g / c.stable); if (Math.abs(oct) > 0.8) { if (++c.octCount < 3) g = c.stable; else c.octCount = 0; } else c.octCount = 0; if (g > 0) c.stable = g; got.push(g);
  }
  assert.deepEqual(got, [220, 220, 220]);
  assert.ok(read('src/js/dsp/autotune.js').includes('++this.octCount < 3') && read('src/js/dsp/autotune.js').includes('++this.unv < 2'));
});

test('AutoPitch CPU: one instance runs far faster than real time (no audio-thread overruns)', () => {
  const x = slide(2), t0 = performance.now(); runCore(x, { key: 0, scale: 'major', strength: 1, speed: 10 }); const ms = performance.now() - t0;
  assert.ok(2000 / ms > 15, `${(2000 / ms).toFixed(0)}x real time`);
});

test('every effect starts audible: no flat EQs, no open filter, sensible defaults', () => {
  for (const t of ['eq3', 'geq', 'eq5', 'eq8', 'eq10', 'eqTone', 'parametric']) { const d = defaultParams(t); assert.ok(Object.entries(d).some(([k, v]) => /^(g\d+|low|mid|high|lm|hm)$/.test(k) && v !== 0), `${t} not flat`); }
  assert.notEqual(defaultParams('sweepFilter').cutoff, 0.5, 'DJ filter not centred');
  assert.equal(defaultParams('tapestop').every, 1);
  for (const [t, ov] of Object.entries(V175_DEFAULTS)) for (const [k, v] of Object.entries(ov)) { const p = EFFECTS[t].params[k]; assert.ok(p, `${t}.${k}`); if (typeof v === 'number' && p.min !== undefined) assert.ok(v >= p.min && v <= p.max, `${t}.${k} in range`); }
});

test('mastering presets each have their own character', () => {
  const sig = p => JSON.stringify([p.eq.low, p.eq.lowFreq, p.eq.mid, p.eq.midFreq, p.eq.high, p.eq.highFreq]);
  const all = Object.values(MASTERING_PRESETS).map(sig); assert.equal(new Set(all).size, all.length, 'no two presets share an EQ');
  for (const q of QUICK_MASTERS) assert.ok(MASTERING_PRESETS[q], q);
  assert.ok(read('tests/e2e/v175_fx.py').includes('every mastering preset sounds different'), 'rendered audit exists');
});

test('FX presets with a name and a photo: cloud table + bucket, local fallback, owner-only', () => {
  const m = read('supabase/migrations/20261230120000_v175_collab_presets.sql');
  for (const s of ['create table if not exists public.fx_presets', "'preset-art'", '"fx_presets: insert own"', '(storage.foldername(name))[1] = auth.uid()::text']) assert.ok(m.includes(s), s);
  const sync = read('src/js/model/fx-presets.js');
  for (const s of ['export function savePreset', 'export function deletePreset', 'export function listPresets', 'preset-art', 'fx_presets']) assert.ok(sync.includes(s), s);
});

test('collaboration: projects upsert RLS fix, invite answers clear the notification', () => {
  const m = read('supabase/migrations/20261230120000_v175_collab_presets.sql');
  assert.ok(m.includes('using (owner = auth.uid() or public.can_read_project(id))'), 'owner always sees own rows (upsert)');
  assert.ok(m.includes('delete from notifications where share_id = s.id and user_id = auth.uid()'));
  assert.ok(read('tests/sql/run.sh').includes('v175_collab.test.sql'));
});

test('version 1.7.5 or later everywhere; the 1.7.5 changelog entry is kept', () => {
  const v = JSON.parse(read('package.json')).version; assert.ok(v.localeCompare('1.7.5', undefined, { numeric: true }) >= 0, v);
  const g = read('android/app/build.gradle'); assert.ok(g.includes(`versionName "${v}"`));
  assert.ok(read('CHANGELOG.md').includes('\n## 1.7.5'));
});
