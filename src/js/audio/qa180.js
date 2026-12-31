// 1.8.0 audio QA (used by tests/e2e/v180_audio.py; runs in any browser, nothing here runs during normal use).
// Renders a vocal-like phrase followed by a pure 440 Hz sine through the REAL export path (audio/render.js renderMix:
// the same MixGraph, Tune chain, FX rack, mastering stage and safety limiter the studio plays) at 44.1 kHz and 48 kHz,
// with the source recorded at the OTHER rate too (a Bluetooth / USB mic at 16 / 44.1 kHz). Every vocal style (at 100 %,
// 70 % and 1 % Intensity), every effect type, every mastering preset and AutoPitch on/off is checked for:
//   finite (no NaN / Infinity) · no sample above 0 dBFS · the right length and pitch (no speed-up / slow-down) ·
//   no discontinuity spikes (clicks / crackle) on the sine · an audible difference from the dry render (does something).
import { engine } from './engine.js';
import { renderMix } from './render.js';
import { createProject, createTrack, addAudioClip } from '../model/project.js';
import { EFFECTS, newFx, ADD_DEFAULTS } from '../model/effects-def.js';
import { VOCAL_STYLES, setTuneStyle, normTune } from '../model/tune.js';
import { MASTERING_PRESETS } from '../model/mastering-def.js';
import { testSignal } from './fxaudit.js';

export const QA_RATES = [44100, 48000];
const VOC = 2.4, GAP = 0.8, SINE = 2.0, SINE_HZ = 440, SINE_AMP = 0.25;
export const QA_SECONDS = VOC + GAP + SINE;
/** effects whose job is digital steps, gating, repeats, stops or random glitches: the click metric does not apply */
const STEPPY = new Set(['bitcrusher', 'glitch', 'stutter', 'tapestop', 'lofi', 'vinyl', 'fuzz', 'gate', 'expander', 'tremolo', 'robot', 'radio', 'alien', 'distortion', 'overdrive']);
const STEPPY_STYLES = new Set(['bitz', 'krafty', 'robot', 'hyper', 'amped', 'gorgon']);
/** crossover / modulated-delay effects: frequency-dependent phase or wow, not a fixed latency — the lag check does not apply */
const LAGFREE = new Set(['multiband', 'lofi', 'vinyl', 'vibrato', 'rotary', 'autopan', 'earlyRef', 'reverseReverb', 'reverseDelay']);
/** effects that move pitch on purpose: the 440 Hz check does not apply */
const PITCHY = new Set(['pitch', 'harmony', 'formant', 'deepVoice', 'brightVoice', 'alien', 'robot', 'vibrato', 'rotary', 'tapestop', 'shimmer', 'chorus', 'chorusPro', 'flanger', 'doubler', 'glitch', 'stutter', 'vinyl', 'autotune', 'pitchcorrect', 'tunePro', 'radio', 'telephone']);

/** the test source: 440 Hz sine (0 – 2 s), a −60 dBFS room-noise gap (2 – 2.8 s, for gates / expanders), then the sung
 *  phrase (2.8 – 5.2 s); stereo AudioBuffer at `sr`. The sine comes first so no echo / reverb tail of the phrase lands on it. */
export const PHRASE_AT = SINE + GAP;
export function qaSource(sr) {
  const [L, R] = testSignal(sr), n = Math.round(QA_SECONDS * sr), a = new Float32Array(n), b = new Float32Array(n);
  const sn = Math.round(SINE * sr), p0 = Math.round(PHRASE_AT * sr), pn = Math.min(L.length, Math.round(VOC * sr));
  for (let i = 0; i < sn; i++) { const v = SINE_AMP * Math.sin(2 * Math.PI * SINE_HZ * i / sr) * Math.min(1, i / (0.005 * sr), (sn - i) / (0.005 * sr)); a[i] = v; b[i] = v; }
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  for (let i = sn; i < p0; i++) { const v = 0.001 * rnd(); a[i] = v; b[i] = v * 0.9; }
  a.set(L.subarray(0, pn), p0); b.set(R.subarray(0, pn), p0);
  const buf = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr }); buf.copyToChannel(a, 0); buf.copyToChannel(b, 1);
  return buf;
}

function project(srcRate) {
  const p = createProject('QA'), t = createTrack(p, 'audio', 'Vocal'); t.volume = 1;
  const id = `qa_src_${srcRate}`; engine.cacheBuffer(id, qaSource(srcRate));
  addAudioClip(p, t.id, id, 0, QA_SECONDS, 'QA');
  return { p, t };
}

const fundamental = (x, sr, lo = 300, hi = 600) => { // autocorrelation peak, parabolic refinement (Hz)
  const n = Math.min(x.length, 8192); let best = 0, bl = 0;
  const minL = Math.floor(sr / hi), maxL = Math.ceil(sr / lo), r = l => { let s = 0; for (let i = 0; i + l < n; i++) s += x[i] * x[i + l]; return s; };
  for (let l = minL; l <= maxL; l++) { const v = r(l); if (v > best) { best = v; bl = l; } }
  if (!bl) return 0; const y0 = r(bl - 1), y1 = best, y2 = r(bl + 1), d = (y0 - y2) / (2 * (y0 - 2 * y1 + y2) || 1);
  return sr / (bl + d);
};
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); };
/** max |2nd difference| over its rms on the sine part: a click / crackle is a lone spike far above the rest */
function spikeRatio(x, a, b) {
  let mx = 0, s = 0, n = 0;
  for (let i = a + 2; i < b; i++) { const d = Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]); if (d > mx) mx = d; s += d * d; n++; }
  const r = Math.sqrt(s / Math.max(1, n)); return r > 1e-9 ? mx / r : 0;
}
/** the lag (samples, + = late) of x against the dry render, on the phrase (0.2 – 1.3 s), searched ±40 ms */
function lagOf(x, d, sr) {
  const a = Math.round((PHRASE_AT + 0.2) * sr), b = Math.round((PHRASE_AT + 1.3) * sr), W = Math.round(0.04 * sr); let best = -Infinity, bl = 0;
  for (let l = -W; l <= W; l++) { let s = 0; for (let i = a; i < b; i += 2) s += x[i + l] * d[i]; if (s > best) { best = s; bl = l; } }
  return bl;
}
/** 24 log bands (60 Hz – 16 kHz) of the phrase, in dB */
function bands(x, sr) {
  const N = 4096, out = new Float64Array(24), edges = Array.from({ length: 25 }, (_, i) => 60 * Math.pow(16000 / 60, i / 24));
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let off = 0; off + N <= Math.min(x.length, Math.round(VOC * sr)); off += N) {
    for (let i = 0; i < N; i++) { re[i] = x[off + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) { const f = k * sr / N, m = re[k] * re[k] + im[k] * im[k]; for (let j = 0; j < 24; j++) if (f >= edges[j] && f < edges[j + 1]) { out[j] += m; break; } }
  }
  return Array.from(out, v => 10 * Math.log10(v + 1e-12));
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a); for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
}

/** render one setup (fn edits the project / track) and measure it; `dry` = the dry render's measurements */
export async function qaRender(fn, { sr = 48000, srcRate = sr, dry = null, kind = '' } = {}) {
  const { p, t } = project(srcRate); fn(p, t);
  const out = await renderMix(p, { sampleRate: sr, tail: 1.5 });
  const L = out.getChannelData(0), R = out.getChannelData(1);
  let peak = 0, finite = true; for (const ch of [L, R]) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (!(v <= 1e9)) { finite = false; break; } if (v > peak) peak = v; }
  const s0 = Math.round(0.1 * sr), s1 = Math.round((SINE - 0.1) * sr), v0 = Math.round(PHRASE_AT * sr), v1 = Math.round((PHRASE_AT + VOC) * sr);
  const m = { sr, srcRate, length: out.length, seconds: out.length / sr, peak, finite, hz: fundamental(L.subarray(s0, s1), sr), spike: Math.max(spikeRatio(L, s0, s1), spikeRatio(R, s0, s1)), sineRms: rms(L, s0, s1), bands: bands(L.subarray(v0, v1), sr), vocRms: rms(L, v0, v1), gapRms: rms(L, Math.round((SINE + 0.15) * sr), Math.round((PHRASE_AT - 0.02) * sr)) };
  if (dry) {
    let d = 0; for (let j = 0; j < 24; j++) d += Math.abs(m.bands[j] - dry.bands[j]); m.bandDb = d / 24;
    const n = Math.min(L.length, dry.L.length, Math.round(QA_SECONDS * sr)); let e = 0; for (let i = 0; i < n; i++) { const r = L[i] - dry.L[i]; e += r * r; }
    m.residualDb = 10 * Math.log10(e / n / (dry.vocRms * dry.vocRms + 1e-12) + 1e-12);
    m.lagMs = lagOf(L, dry.L, sr) / sr * 1000;
    m.gapDb = 20 * Math.log10((m.gapRms + 1e-9) / (dry.gapRms + 1e-9));
    m.changes = Math.abs(m.gapDb) > 3 || m.bandDb > 0.4 || m.residualDb > -24 || Math.abs(20 * Math.log10((m.vocRms + 1e-9) / (dry.vocRms + 1e-9))) > 0.5;
  }
  m.L = L; m.kind = kind;
  return m;
}
const strip = m => { const { L, bands, ...rest } = m; for (const k of Object.keys(rest)) if (typeof rest[k] === 'number') rest[k] = Math.round(rest[k] * 1000) / 1000; return rest; };

/** every check, one rate; returns {rows, errors} */
export async function qaAll({ sr = 48000, only = null, quick = false } = {}) {
  const rows = [], errors = [], want = x => !only || only.some(o => x.includes(o));
  const check = (name, m, { pitchy = false, steppy = false, mustChange = true, lagFree = false } = {}) => {
    const e = [];
    if (!m.finite) e.push('NaN / Infinity');
    if (m.peak > 1.0) e.push(`peak ${m.peak.toFixed(3)} > 0 dBFS`);
    if (Math.abs(m.seconds - QA_SECONDS) > 0.02 && m.seconds < QA_SECONDS - 0.02) e.push(`too short ${m.seconds.toFixed(3)} s`);
    if (!pitchy && m.sineRms > 0.01 && Math.abs(m.hz - SINE_HZ) > SINE_HZ * 0.006) e.push(`sine at ${m.hz.toFixed(1)} Hz (speed / pitch changed)`);
    if (!steppy && m.spike > 14) e.push(`discontinuity spike ×${m.spike.toFixed(1)}`);
    if (!pitchy && !lagFree && m.lagMs !== undefined && Math.abs(m.lagMs) > 0.5) e.push(`timing off by ${m.lagMs.toFixed(2)} ms (unreported latency)`);
    if (mustChange && m.changes === false) e.push('no audible change vs dry');
    rows.push({ name, ...strip(m), errors: e }); if (e.length) errors.push(`${name} @${sr}${m.srcRate !== sr ? ` (src ${m.srcRate})` : ''}: ${e.join(', ')}`);
    return m;
  };
  // dry (and the mismatched-rate source: the speed-up case)
  const dry = await qaRender(() => { }, { sr });
  check('dry', dry, { mustChange: false });
  for (const src of [16000, 44100, 48000].filter(r => r !== sr)) {
    const m = await qaRender(() => { }, { sr, srcRate: src });
    check(`dry, source at ${src} Hz`, m, { mustChange: false });
    if (Math.abs(m.seconds - dry.seconds) > 0.01) errors.push(`source at ${src} Hz changed the length: ${m.seconds} vs ${dry.seconds}`);
  }
  // AutoPitch on / off
  if (want('autopitch')) {
    check('AutoPitch off', await qaRender((p, t) => { t.tune = normTune({ ...t.tune, enabled: false }, p); }, { sr, dry }), { mustChange: false });
    check('AutoPitch on (Classic)', await qaRender((p, t) => { t.tune = normTune({ ...t.tune, enabled: true, mode: 'classic', style: null, strength: 1, scale: 'major', key: 0 }, p); }, { sr, dry }), { pitchy: true });
  }
  // every vocal style at 100 / 70 / 1 % Intensity — never a pitch corrector
  for (const st of VOCAL_STYLES) {
    if (!want(st.id) && !want('style')) continue;
    if (st.id === 'classic') continue;
    const at = {};
    for (const amt of quick ? [1, 0.01] : [1, 0.7, 0.01]) {
      const m = await qaRender((p, t) => { setTuneStyle(t, st.id, p); t.tune.amount = amt; }, { sr, dry });
      const shifts = !!(st.tune?.shift || st.tune?.harmony || st.color?.some(([ty]) => PITCHY.has(ty)) || ['duet', 'choir', 'third'].includes(st.id));
      check(`style ${st.name} ${Math.round(amt * 100)}%`, m, { pitchy: shifts, steppy: STEPPY_STYLES.has(st.id), mustChange: amt >= 0.7 });
      at[amt] = m;
    }
    if (at[1] && at[0.01]) { // Intensity must matter: 100 % and 1 % sound clearly different, and 1 % is the one closer to dry
      const A = at[1].L, B = at[0.01].L, n = Math.min(A.length, B.length); let e = 0, ref = 0; for (let i = 0; i < n; i++) { const r = A[i] - B[i]; e += r * r; ref += B[i] * B[i]; }
      const apart = 10 * Math.log10(e / (ref + 1e-12) + 1e-12);
      if (apart < -20) errors.push(`style ${st.name}: Intensity 100 % vs 1 % differ by only ${apart.toFixed(1)} dB`);
      if (at[0.01].residualDb > at[1].residualDb + 1) errors.push(`style ${st.name}: 1 % is further from dry than 100 %`);
    }
  }
  // every effect type in the catalogue (track FX rack, effects sheet, full FX panel use these same builders)
  for (const type of Object.keys(EFFECTS)) {
    if (type === 'sidechain' || (only && !want(type))) continue;
    const m = await qaRender((p, t) => { const f = newFx(type, ADD_DEFAULTS[type] || {}); f.params.bpm ??= p.bpm; t.fx = [f]; /* as added from the FX browser */ }, { sr, dry });
    check(`effect ${type}`, m, { pitchy: PITCHY.has(type), steppy: STEPPY.has(type), lagFree: LAGFREE.has(type) });
  }
  // every mastering preset
  if (want('master')) for (const name of Object.keys(MASTERING_PRESETS)) {
    const m = await qaRender(p => { p.mastering = { ...p.mastering, enabled: true, preset: name, intensity: 70, gainDb: 3 }; }, { sr, dry });
    check(`mastering ${name}`, m);
  }
  return { sr, rows, errors };
}
