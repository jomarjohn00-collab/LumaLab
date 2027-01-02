// 1.8.5 recording latency calibration (pure: runs in the browser and in unit tests).
//
// The round trip a take has to be moved back by is output latency (the song leaving the speaker after it was scheduled)
// + input latency (the microphone's samples reaching the recorder). "Auto-detect delay" measures it directly: a probe
// of band-limited noise bursts is played through the speaker at a known context time while the recorder captures from
// the same moment, and each burst is found in the capture with a generalised cross-correlation (GCC-PHAT: a whitened
// cross-spectrum, so the phone speaker's colour and the room's echoes don't smear the peak). Several bursts = several
// runs; the median is used, and the result is refused when the runs disagree or the peak is not clearly above the
// rest of the correlation (headphones plugged in, a noisy room, the microphone muted).
import { FFT } from './fft.js';

/** deterministic PRNG so the probe is the same on every device (and in the tests) */
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1; }; }

/** one-pole-pair band-pass (RBJ biquad) in place */
function bandpass(x, sr, lo, hi) {
  const run = (f, type) => {
    const w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / (2 * 0.707);
    let b0, b1, b2; const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; } else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; x[i] = v; }
  };
  run(lo, 'hp'); run(lo, 'hp'); run(hi, 'lp'); run(hi, 'lp');
  return x;
}

export const PROBE = { blocks: 5, blockSec: 0.22, gapSec: 0.5, lead: 0.3, lo: 800, hi: 6000, level: 0.5 };

/**
 * The probe: `blocks` bursts of band-limited noise (800 Hz – 6 kHz — what a phone speaker and microphone both carry),
 * each `blockSec` long with 5 ms fades, separated by `gapSec` of silence (longer than any plausible round trip plus
 * the room's echo). Every burst is different noise, so a burst can never be matched to its neighbour.
 * @returns {{signal: Float32Array, starts: number[], blockLen: number, sr: number}}  starts in samples
 */
export function makeProbe(sr, o = {}) {
  const p = { ...PROBE, ...o }, bl = Math.round(p.blockSec * sr), gap = Math.round(p.gapSec * sr), lead = Math.round(p.lead * sr);
  const n = lead + p.blocks * (bl + gap), signal = new Float32Array(n), starts = [], R = prng(1850 + (o.seed || 0));
  const fade = Math.round(0.005 * sr);
  for (let b = 0; b < p.blocks; b++) {
    const s0 = lead + b * (bl + gap), blk = new Float32Array(bl); for (let i = 0; i < bl; i++) blk[i] = R();
    bandpass(blk, sr, p.lo, p.hi);
    let pk = 0; for (let i = 0; i < bl; i++) pk = Math.max(pk, Math.abs(blk[i]));
    for (let i = 0; i < bl; i++) { const f = Math.min(1, i / fade, (bl - 1 - i) / fade); signal[s0 + i] = blk[i] / (pk || 1) * p.level * f; }
    starts.push(s0);
  }
  return { signal, starts, blockLen: bl, sr };
}

/**
 * GCC-PHAT lag of `ref` inside `x`: the lag L (samples, fractional) where x[i + L] best matches ref[i], searched in
 * [minLag, maxLag]. conf = peak / (rms of the correlation over the searched lags): a clean loop-back is ~15–100,
 * noise alone stays under ~8 (the acceptance line is 12). second = the best value more than 3 ms away, relative to the peak (echo / ambiguity check).
 */
export function gccLag(x, ref, sr, { minLag = 0, maxLag = Math.round(sr * 0.8), beta = 0.85 } = {}) {
  let N = 1; while (N < x.length + ref.length) N <<= 1;
  const f = new FFT(N), xr = new Float64Array(N), xi = new Float64Array(N), rr = new Float64Array(N), ri = new Float64Array(N);
  xr.set(x); rr.set(ref); f.transform(xr, xi); f.transform(rr, ri);
  for (let k = 0; k < N; k++) {
    // X · conj(R), whitened (|·|^beta: beta < 1 keeps a little of the spectrum's weight so the noise floor stays low)
    const a = xr[k] * rr[k] + xi[k] * ri[k], b = xi[k] * rr[k] - xr[k] * ri[k], m = Math.pow(Math.hypot(a, b), beta) + 1e-20;
    xr[k] = a / m; xi[k] = b / m;
  }
  f.transform(xr, xi, true);
  const at = l => xr[((l % N) + N) % N] / N;
  minLag = Math.max(-(ref.length - 1), Math.floor(minLag)); maxLag = Math.min(x.length - 1, Math.ceil(maxLag));
  let best = -Infinity, bl = minLag, s2 = 0, cnt = 0;
  for (let l = minLag; l <= maxLag; l++) { const v = at(l); s2 += v * v; cnt++; if (v > best) { best = v; bl = l; } }
  const rms = Math.sqrt(s2 / Math.max(1, cnt)) || 1e-20, guard = Math.round(0.003 * sr);
  let second = -Infinity; for (let l = minLag; l <= maxLag; l++) if (Math.abs(l - bl) > guard) { const v = at(l); if (v > second) second = v; }
  const y0 = at(bl - 1), y2 = at(bl + 1), den = y0 - 2 * best + y2, d = den < 0 ? Math.max(-0.5, Math.min(0.5, (y0 - y2) / (2 * den))) : 0;
  return { lag: bl + d, peak: best, conf: best / rms, second: Number.isFinite(second) && best > 0 ? second / best : 0 };
}

export const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

export const CAL_RULES = { minConf: 12, maxSecond: 0.8, maxSpreadMs: 4, minRuns: 3, maxLatencyMs: 800 };

/**
 * Measure the round trip from a capture that started at the same context time the probe started playing.
 * @param {Float32Array} capture  mono capture (sample 0 = probe sample 0 in context time)
 * @param {{signal, starts, blockLen, sr}} probe
 * @returns {{ok:boolean, latencyMs:number, runs:number[], spreadMs:number, confidence:number, reason:string}}
 */
export function measureProbe(capture, probe, o = {}) {
  const r = { ...CAL_RULES, ...o }, sr = probe.sr, maxLag = Math.round(r.maxLatencyMs / 1000 * sr), runs = [], confs = [];
  let rejected = 0;
  for (const s0 of probe.starts) {
    const ref = probe.signal.subarray(s0, s0 + probe.blockLen);
    const a = s0, b = Math.min(capture.length, s0 + probe.blockLen + maxLag);
    if (b - a < probe.blockLen) { rejected++; continue; }
    const g = gccLag(capture.subarray(a, b), ref, sr, { minLag: 0, maxLag });
    if (g.conf < r.minConf || g.second > r.maxSecond) { rejected++; continue; }
    runs.push(g.lag / sr * 1000); confs.push(g.conf);
  }
  const out = { ok: false, latencyMs: NaN, runs: runs.map(v => Math.round(v * 100) / 100), spreadMs: NaN, confidence: confs.length ? Math.round(median(confs) * 10) / 10 : 0, reason: '' };
  if (runs.length < r.minRuns) { out.reason = `Couldn't hear the test clicks clearly (${runs.length} of ${probe.starts.length}). Unplug headphones, turn the volume up and keep the room quiet, then try again.`; return out; }
  const m = median(runs), close = runs.filter(v => Math.abs(v - m) <= r.maxSpreadMs);
  out.spreadMs = Math.round((Math.max(...close) - Math.min(...close)) * 100) / 100;
  if (close.length < r.minRuns) { out.reason = 'The measurements disagreed — try again somewhere quieter, with the phone on a table.'; out.spreadMs = Math.round((Math.max(...runs) - Math.min(...runs)) * 100) / 100; return out; }
  out.ok = true; out.latencyMs = Math.round(median(close) * 10) / 10;
  return out;
}

/** test helper (also used by the browser test's simulated loop-back): delay + room echo + noise */
export function simulateLoop(signal, sr, { delayMs = 120, echo = 0.3, noise = 0.01, gain = 0.4, seed = 3 } = {}) {
  const d = Math.round(delayMs / 1000 * sr), n = signal.length + d + Math.round(0.9 * sr), y = new Float32Array(n), R = prng(seed);
  const taps = [[0, 1], [Math.round(0.0031 * sr), 0.45 * echo], [Math.round(0.0117 * sr), 0.3 * echo], [Math.round(0.027 * sr), 0.2 * echo]];
  for (const [t, g] of taps) for (let i = 0; i < signal.length; i++) y[i + d + t] += signal[i] * g * gain;
  for (let i = 0; i < n; i++) y[i] += noise * R();
  return y;
}
