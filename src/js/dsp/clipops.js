// 1.6.6 clip processing (pure, runs in the DSP worker and in Node tests): the clip menu's audio tools.
// Each op takes the clip's region as Float32Array channels and returns NEW channels; the original recording is kept,
// so every op is undoable (the clip simply points at the processed copy).
import { FFT, hann } from './fft.js';
import { detectClicks } from './clickdetect.js';
import { detectKey, detectTempo } from './analysis.js';
import { pitchAnalysis, renderPitchEdit } from './pitchedit.js';

const mono = chans => { const n = chans[0].length, m = new Float32Array(n), k = 1 / chans.length; for (const c of chans) for (let i = 0; i < n; i++) m[i] += c[i] * k; return m; };

/** peak of a region (all channels) */
export function peakOf(chans) { let p = 0; for (const c of chans) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > p) p = a; } return p; }

/** gain that brings the region's peak to `targetDb` dBFS (clamped to +24 dB; silence -> 1) */
export function normalizeGain(chans, targetDb = -1) {
  const p = peakOf(chans); if (p < 1e-6) return 1;
  return Math.min(Math.pow(10, 24 / 20), Math.pow(10, targetDb / 20) / p);
}

export const reverse = chans => chans.map(c => { const o = new Float32Array(c.length); for (let i = 0, n = c.length; i < n; i++) o[i] = c[n - 1 - i]; return o; });

/**
 * WSOLA time-stretch (waveform-similarity overlap-add): changes length, keeps pitch and formants.
 * ratio = output length / input length (0.5 .. 2). Alignment is searched on a decimated mono copy, then refined.
 */
export function timeStretch(chans, sr, ratio) {
  ratio = Math.max(0.25, Math.min(4, ratio));
  const n = chans[0].length; if (Math.abs(ratio - 1) < 1e-4 || n < 16) return chans.map(c => c.slice());
  const N = 2 * Math.round(sr * 0.02), Hs = N / 2, Ha = Hs / ratio, tol = Math.round(sr * 0.01);
  const outLen = Math.round(n * ratio), w = hann(N), x = mono(chans);
  const outs = chans.map(() => new Float32Array(outLen + N)), norm = new Float32Array(outLen + N);
  const D = 4, ov = Hs; // correlation on every 4th sample over the overlap
  let prev = 0; // input position of the previous frame
  for (let k = 0, op = 0; op < outLen; k++, op += Hs) {
    const nominal = Math.round(k * Ha);
    let pos = nominal;
    if (k > 0) {
      const nat = prev + Hs; // natural continuation of the previous frame
      let best = -Infinity, bestD = 0;
      const corr = (d, step) => { let s = 0; const a = nominal + d; for (let i = 0; i < ov; i += step) { const xi = a + i, yi = nat + i; if (xi < 0 || xi >= n || yi >= n) continue; s += x[xi] * x[yi]; } return s; };
      for (let d = -tol; d <= tol; d += D) { const c = corr(d, D); if (c > best) { best = c; bestD = d; } }
      const c0 = bestD; best = -Infinity;
      for (let d = c0 - D + 1; d <= c0 + D - 1; d++) { if (d < -tol || d > tol) continue; const c = corr(d, 2); if (c > best) { best = c; bestD = d; } }
      pos = Math.max(0, Math.min(n - 1, nominal + bestD));
    }
    for (let ch = 0; ch < chans.length; ch++) { const src = chans[ch], o = outs[ch]; for (let i = 0; i < N; i++) { const xi = pos + i; if (xi >= n) break; o[op + i] += src[xi] * w[i]; } }
    for (let i = 0; i < N; i++) norm[op + i] += w[i];
    prev = pos;
  }
  return outs.map(o => { const r = new Float32Array(outLen); for (let i = 0; i < outLen; i++) r[i] = norm[i] > 1e-3 ? o[i] / norm[i] : 0; return r; });
}

/** windowed-sinc low-pass (cutoff as a fraction of Nyquist), used before reading faster than 1x */
function lowpass(x, cut, taps = 48) {
  const h = new Float32Array(taps + 1), M = taps / 2; let s = 0;
  for (let i = 0; i <= taps; i++) { const t = i - M, sinc = t === 0 ? cut : Math.sin(Math.PI * cut * t) / (Math.PI * t); h[i] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / taps) + 0.08 * Math.cos(4 * Math.PI * i / taps)); s += h[i]; }
  for (let i = 0; i <= taps; i++) h[i] /= s;
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { let a = 0; for (let j = 0; j <= taps; j++) { const k = i + j - M; if (k >= 0 && k < x.length) a += h[j] * x[k]; } y[i] = a; }
  return y;
}
/** cubic (Catmull-Rom) resampling read at `rate` (rate > 1 = faster/higher), output length = round(len / rate) */
function resample(x, rate, outLen) {
  const src = rate > 1.001 ? lowpass(x, 0.95 / rate) : x, y = new Float32Array(outLen), n = src.length;
  const at = i => src[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let i = 0; i < outLen; i++) {
    const p = i * rate, k = Math.floor(p), f = p - k, a = at(k - 1), b = at(k), c = at(k + 1), d = at(k + 2);
    y[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  }
  return y;
}

/** transpose by `semis` semitones keeping the length (WSOLA stretch by 2^(s/12), then resample) */
export function transpose(chans, sr, semis) {
  const r = Math.pow(2, Math.max(-12, Math.min(12, semis)) / 12), n = chans[0].length;
  if (Math.abs(semis) < 1e-3) return chans.map(c => c.slice());
  return timeStretch(chans, sr, r).map(c => resample(c, r, n));
}

/**
 * Spectral noise reduction: the noise profile is measured from the quietest 10 % of STFT frames of the clip itself,
 * then every bin is attenuated by power subtraction (oversubtraction grows with `amount`), floored at `reductionDb`,
 * smoothed across neighbouring bins and over time (no "musical noise" chirps), with one gain shared by all channels
 * so the stereo image stays put. Speech/singing well above the noise passes unchanged.
 */
export function denoise(chans, sr, { amount = 0.6, reductionDb = -18 } = {}) {
  const N = 1024, H = 256, n = chans[0].length, fft = new FFT(N), w = hann(N), bins = N / 2 + 1;
  if (n < N) return chans.map(c => c.slice());
  const frames = Math.floor((n - N) / H) + 1, x = mono(chans);
  const re = new Float64Array(N), im = new Float64Array(N);
  // 1) per-frame magnitude of the mono mix, frame energies
  const mags = new Float32Array(frames * bins), energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = x[f * H + i] * w[i]; im[i] = 0; }
    fft.transform(re, im); let e = 0;
    for (let k = 0; k < bins; k++) { const m = Math.hypot(re[k], im[k]); mags[f * bins + k] = m; e += m * m; }
    energy[f] = e;
  }
  // 2) noise profile = mean magnitude of the quietest 10 % frames
  const order = Array.from(energy.keys()).sort((a, b) => energy[a] - energy[b]), q = Math.max(3, Math.round(frames * 0.1));
  const noise = new Float32Array(bins);
  for (let j = 0; j < Math.min(q, frames); j++) for (let k = 0; k < bins; k++) noise[k] += mags[order[j] * bins + k] / Math.min(q, frames);
  // 3) gains, smoothed in frequency and time
  const alpha = 1 + 3 * Math.max(0, Math.min(1, amount)), floor = Math.pow(10, reductionDb / 20), gains = new Float32Array(frames * bins), prev = new Float32Array(bins).fill(1), raw = new Float32Array(bins);
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < bins; k++) { const m = mags[f * bins + k], p = m * m, nn = alpha * noise[k] * noise[k]; raw[k] = p > 1e-20 ? Math.max(floor, Math.sqrt(Math.max(0, p - nn) / p)) : floor; }
    for (let k = 0; k < bins; k++) {
      const s = (raw[Math.max(0, k - 1)] + 2 * raw[k] + raw[Math.min(bins - 1, k + 1)]) / 4;
      const g = s > prev[k] ? s : 0.7 * prev[k] + 0.3 * s; // fast open, slower close
      gains[f * bins + k] = g; prev[k] = g;
    }
  }
  // 4) apply per channel, overlap-add with Hann synthesis (normalised by the summed squared window)
  const wsum = new Float32Array(n);
  for (let f = 0; f < frames; f++) for (let i = 0; i < N; i++) wsum[f * H + i] += w[i] * w[i];
  return chans.map(c => {
    const out = new Float32Array(n);
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < N; i++) { re[i] = c[f * H + i] * w[i]; im[i] = 0; }
      fft.transform(re, im);
      for (let k = 0; k < bins; k++) { const g = gains[f * bins + k]; re[k] *= g; im[k] *= g; if (k > 0 && k < N / 2) { re[N - k] *= g; im[N - k] *= g; } }
      fft.transform(re, im, true);
      for (let i = 0; i < N; i++) out[f * H + i] += (re[i] / N) * w[i];
    }
    for (let i = 0; i < n; i++) out[i] = wsum[i] > 1e-3 ? out[i] / wsum[i] : c[i]; // edges without full overlap keep the input
    return out;
  });
}

/** measurements the clip "AI" tools decide from (all real, from the samples) */
export function clipStats(chans, sr) {
  const x = mono(chans), win = Math.max(1, Math.round(sr * 0.05)), lv = [];
  for (let o = 0; o + win <= x.length; o += win) { let s = 0; for (let i = o; i < o + win; i++) s += x[i] * x[i]; lv.push(Math.sqrt(s / win)); }
  lv.sort((a, b) => a - b);
  const pct = p => (lv.length ? lv[Math.min(lv.length - 1, Math.floor(p * lv.length))] : 0), db = v => (v > 1e-9 ? 20 * Math.log10(v) : -120);
  return { peakDb: db(peakOf(chans)), noiseFloorDb: db(pct(0.1)), loudDb: db(pct(0.9)), snrDb: db(pct(0.9)) - db(pct(0.1)) };
}

/** "AI" auto-clean decision from the measurements: denoise only when the noise is audible, then peak-normalise */
export function autoCleanPlan(st) {
  const plan = [], why = [];
  // a floor above -25 dBFS is the music itself (sustained sound), not background noise
  if (st.noiseFloorDb > -62 && st.noiseFloorDb < -25 && st.snrDb < 45) {
    const amount = Math.max(0.3, Math.min(1, (45 - st.snrDb) / 25));
    plan.push(['denoise', { amount, reductionDb: st.snrDb < 25 ? -22 : -16 }]);
    why.push(`Background noise measured at ${st.noiseFloorDb.toFixed(0)} dBFS (${st.snrDb.toFixed(0)} dB below the voice) — noise reduction ${Math.round(amount * 100)} %.`);
  } else why.push(`Noise floor ${st.noiseFloorDb.toFixed(0)} dBFS is already clean — no noise reduction needed.`);
  if (st.peakDb < -3 || st.peakDb > -0.5) { plan.push(['normalize', { targetDb: -1 }]); why.push(`Peak ${st.peakDb.toFixed(1)} dBFS — normalised to −1 dBFS.`); }
  return { plan, why };
}

/* ---------------- 1.7.8 Denoiser: hiss/room (spectral) + hum (notches) + wind/rumble (high-pass) + clicks ---------------- */
/** RBJ biquad, applied in place (direct form I) */
function biquad(x, b0, b1, b2, a1, a2) { let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; } return x; }
function notchCoefs(f, sr, Q) { const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * Q), a0 = 1 + al, c = Math.cos(w); return [1 / a0, -2 * c / a0, 1 / a0, -2 * c / a0, (1 - al) / a0]; }
function hpCoefs(f, sr, Q = 0.707) { const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * Q), c = Math.cos(w), a0 = 1 + al; return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; }
/** Goertzel power at frequency f over x (decimated reads for speed) */
function tonePower(x, sr, f, step = 1) { const w = 2 * Math.PI * f * step / sr, k = 2 * Math.cos(w); let s1 = 0, s2 = 0, n = 0; for (let i = 0; i < x.length; i += step) { const s = x[i] + k * s1 - s2; s2 = s1; s1 = s; n++; } return (s1 * s1 + s2 * s2 - k * s1 * s2) / Math.max(1, n * n); }

/**
 * Mains hum: 50 Hz or 60 Hz (and harmonics) measured against the bands beside them. Returns the hum frequency when its
 * first harmonics stand at least 10 dB above their neighbourhood, else 0.
 */
export function detectHum(chans, sr) {
  const x = mono(chans).subarray(0, Math.min(chans[0].length, sr * 20)), step = Math.max(1, Math.floor(sr / 4000));
  let best = 0, bestScore = 0;
  for (const f0 of [50, 60]) {
    let score = 0;
    for (const h of [1, 2, 3]) { const f = f0 * h, p = tonePower(x, sr, f, step), side = (tonePower(x, sr, f - 9, step) + tonePower(x, sr, f + 9, step)) / 2; score += 10 * Math.log10((p + 1e-20) / (side + 1e-20)); }
    if (score / 3 > bestScore) { bestScore = score / 3; best = f0; }
  }
  return bestScore >= 10 ? best : 0;
}
/** hum notches at f0 and its harmonics up to 8 x (Q 35: about ±1 Hz wide at 50 Hz, nothing of the voice is touched) */
export function removeHum(chans, sr, f0) { if (!f0) return chans.map(c => c.slice()); return chans.map(c => { const y = c.slice(); for (let h = 1; h <= 8 && f0 * h < sr / 2 - 100; h++) biquad(y, ...notchCoefs(f0 * h, sr, 35)); return y; }); }
/** wind / rumble / handling noise: 12 dB/oct high-pass at 80 Hz, twice (24 dB/oct) */
export function removeRumble(chans, sr, hz = 80) { return chans.map(c => { const y = c.slice(); biquad(y, ...hpCoefs(hz, sr)); biquad(y, ...hpCoefs(hz, sr)); return y; }); }
/** clicks / pops: every detected click is replaced by a cubic bridge between clean samples on either side (≈1 ms) */
export function declick(chans, sr) {
  const r = detectClicks(chans, { floor: 0.05, ratio: 30 }), w = Math.max(4, Math.round(sr * 0.0006));
  const out = chans.map(c => c.slice()); let fixed = 0;
  for (const pos of new Set(r.positions)) {
    for (const y of out) {
      const a = Math.max(1, pos - w), b = Math.min(y.length - 2, pos + w); if (b - a < 3) continue;
      const y0 = y[a], y1 = y[b], d0 = y[a] - y[a - 1], d1 = y[b + 1] - y[b], L = b - a;
      for (let i = 1; i < L; i++) { const t = i / L, h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h01 = -2 * t ** 3 + 3 * t ** 2, h11 = t ** 3 - t ** 2; y[a + i] = h00 * y0 + h10 * L * d0 + h01 * y1 + h11 * L * d1; }
    }
    fixed++;
  }
  return { chans: out, fixed };
}
/** the Denoiser row: each stage only when switched on (and hum only when hum is really there) */
export function denoisePro(chans, sr, { amount = 0.6, hiss = true, hum = true, rumble = true, clicks = true } = {}) {
  let y = chans, humHz = 0, fixed = 0;
  if (rumble) y = removeRumble(y, sr);
  if (hum) { humHz = detectHum(y, sr); if (humHz) y = removeHum(y, sr, humHz); }
  if (clicks) { const r = declick(y, sr); y = r.chans; fixed = r.fixed; }
  if (hiss) y = denoise(y, sr, { amount, reductionDb: -10 - 14 * Math.max(0, Math.min(1, amount)) });
  if (y === chans) y = chans.map(c => c.slice());
  return { chans: y, humHz, clicks: fixed };
}

/* ---------------- 1.7.8 Key and Speed rows ---------------- */
/** semitones (−6..+5) that move a clip in key `from` (mode) into the song's key `to` (mode); relative keys count as a match */
export function keyFitSemis(from, fromMode, to, toMode) {
  const tonic = (k, m) => (m === 'minor' ? (k + 3) % 12 : k); // compare on the relative major
  let d = ((tonic(to, toMode) - tonic(from, fromMode)) % 12 + 12) % 12; if (d > 5) d -= 12; return d;
}
/** length ratio (output / input, 0.5..2) that brings a clip at `clipBpm` to the project tempo (double / half time folded) */
export function tempoFitRatio(clipBpm, projectBpm) {
  if (!(clipBpm > 0) || !(projectBpm > 0)) return 1;
  let r = clipBpm / projectBpm; while (r > 1.5) r /= 2; while (r < 0.75) r *= 2;
  return Math.max(0.5, Math.min(2, r));
}
/** measurements for the Key / Speed rows (object results: the worker's 'clipinfo' command) */
export function clipInfo(chans, sr) {
  const k = detectKey(chans, sr), t = detectTempo(chans, sr, { seconds: 60 });
  return { key: k.key, mode: k.mode, keyName: k.name, keyConfident: !!k.confident, bpm: t.bpm, bpmConfident: !!t.confident };
}
export { pitchAnalysis };

/** run one op by name (the DSP worker's entry point) */
export function runClipOp(op, chans, sr, p = {}) {
  switch (op) {
    case 'denoisePro': return denoisePro(chans, sr, p).chans;
    case 'pitchRender': return renderPitchEdit(chans, sr, p.analysis, p.notes, p.edits || {});
    case 'reverse': return reverse(chans);
    case 'stretch': return timeStretch(chans, sr, p.ratio);
    case 'transpose': return transpose(chans, sr, p.semis);
    case 'denoise': return denoise(chans, sr, p);
    default: throw new Error('unknown clip op ' + op);
  }
}
