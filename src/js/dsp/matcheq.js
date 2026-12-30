// 1.7.7 Mastering Reference Matching (match EQ). Plain JS, no dependency.
// The approach follows audiojs/audio's match EQ (MIT): measure the long-term average spectrum of the mix and of a
// reference song, take their ratio (in dB, level-independent) and fit up to 8 parametric (peaking) bands to it.
//   1. bandSpectrum(): mono, Hann-windowed 4096-point frames spread over the song, silent frames skipped, averaged
//      power per 1/3-octave band (31.5 Hz – 16 kHz).
//   2. fitMatchEq(): target = reference − mix, level offset removed (loudness is the mastering gain's job), lightly
//      smoothed; then greedy: put a peaking band at the largest remaining difference, width from where the
//      difference halves, gain clamped to ±maxGain, subtract that band's exact RBJ response, repeat.
// The bands run as 8 BiquadFilterNodes (peaking) in the mastering chain, live and in exports alike.
import { FFT, hann } from './fft.js';
import { toMono } from './analysis.js';

export const MATCH_BANDS = 8;
export const MATCH_MAX_GAIN = 6;
/** 1/3-octave centre frequencies, 31.5 Hz … 16 kHz */
export const MATCH_CENTERS = Array.from({ length: 28 }, (_, i) => 31.5 * Math.pow(2, i / 3));

/** long-term average spectrum in dB per 1/3-octave band */
export function bandSpectrum(chansOrMono, sr, { nfft = 4096, maxFrames = 400 } = {}) {
  const x = chansOrMono instanceof Float32Array || chansOrMono instanceof Float64Array ? chansOrMono : toMono(chansOrMono);
  const fft = new FFT(nfft), w = hann(nfft), re = new Float64Array(nfft), im = new Float64Array(nfft);
  const nFrames = Math.max(0, Math.floor((x.length - nfft) / nfft) + 1);
  const step = Math.max(1, Math.floor(nFrames / maxFrames)), pow = new Float64Array(nfft / 2 + 1);
  let used = 0;
  for (let f = 0; f < nFrames; f += step) {
    const o = f * nfft; let e = 0;
    for (let i = 0; i < nfft; i++) { const v = x[o + i]; e += v * v; re[i] = v * w[i]; im[i] = 0; }
    if (e / nfft < 1e-7) continue; // skip silence (≈ -70 dBFS)
    fft.transform(re, im);
    for (let k = 0; k <= nfft / 2; k++) pow[k] += re[k] * re[k] + im[k] * im[k];
    used++;
  }
  const out = new Float64Array(MATCH_CENTERS.length), binHz = sr / nfft, r = Math.pow(2, 1 / 6);
  for (let b = 0; b < MATCH_CENTERS.length; b++) {
    const lo = Math.max(1, Math.floor(MATCH_CENTERS[b] / r / binHz)), hi = Math.min(nfft / 2, Math.max(lo, Math.ceil(MATCH_CENTERS[b] * r / binHz)));
    let s = 0; for (let k = lo; k <= hi; k++) s += pow[k];
    out[b] = 10 * Math.log10(Math.max(1e-20, s / (hi - lo + 1) / Math.max(1, used)));
  }
  return { db: out, frames: used };
}

/** RBJ peaking-EQ magnitude (dB) at frequency f — the same filter as BiquadFilterNode type 'peaking' */
export function peakingDb(f, { freq, gain, q }, sr = 48000) {
  const A = Math.pow(10, gain / 40), w0 = 2 * Math.PI * freq / sr, al = Math.sin(w0) / (2 * q), c = Math.cos(w0);
  const b0 = 1 + al * A, b1 = -2 * c, b2 = 1 - al * A, a0 = 1 + al / A, a1 = -2 * c, a2 = 1 - al / A;
  const w = 2 * Math.PI * f / sr, cr = Math.cos(w), ci = -Math.sin(w), c2r = Math.cos(2 * w), c2i = -Math.sin(2 * w);
  const nr = b0 + b1 * cr + b2 * c2r, ni = b1 * ci + b2 * c2i, dr = a0 + a1 * cr + a2 * c2r, di = a1 * ci + a2 * c2i;
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

/** total response (dB) of a band set at each 1/3-octave centre */
export const matchResponse = (bands, sr = 48000, amount = 1) => MATCH_CENTERS.map(f => bands.reduce((s, b) => s + peakingDb(f, { ...b, gain: b.gain * amount }, sr), 0));

/**
 * @param {ArrayLike<number>} mixDb  bandSpectrum(mix).db
 * @param {ArrayLike<number>} refDb  bandSpectrum(reference).db
 * @returns {{bands: {freq:number, gain:number, q:number}[], target: number[], residual: number}}
 */
export function fitMatchEq(mixDb, refDb, { bands = MATCH_BANDS, maxGain = MATCH_MAX_GAIN, minGain = 0.5, sr = 48000 } = {}) {
  const n = MATCH_CENTERS.length;
  let d = Array.from({ length: n }, (_, i) => (Number.isFinite(refDb[i]) && Number.isFinite(mixDb[i]) ? refDb[i] - mixDb[i] : 0));
  // level-independent: remove the average difference over 100 Hz – 8 kHz (the mastering loudness gain handles level)
  const mid = d.filter((_, i) => MATCH_CENTERS[i] >= 100 && MATCH_CENTERS[i] <= 8000), off = mid.reduce((s, v) => s + v, 0) / (mid.length || 1);
  d = d.map(v => v - off);
  d = d.map((v, i) => (0.25 * (d[i - 1] ?? v) + 0.5 * v + 0.25 * (d[i + 1] ?? v))); // light smoothing
  d = d.map(v => Math.max(-maxGain * 1.5, Math.min(maxGain * 1.5, v)));
  const target = d.slice(), res = d.slice(), out = [];
  for (let k = 0; k < bands; k++) {
    let idx = 0; for (let i = 1; i < n; i++) if (Math.abs(res[i]) > Math.abs(res[idx])) idx = i;
    const pk = res[idx]; if (Math.abs(pk) < minGain) break;
    let l = idx, r = idx; while (l > 0 && Math.sign(res[l - 1]) === Math.sign(pk) && Math.abs(res[l - 1]) > Math.abs(pk) / 2) l--;
    while (r < n - 1 && Math.sign(res[r + 1]) === Math.sign(pk) && Math.abs(res[r + 1]) > Math.abs(pk) / 2) r++;
    // a broad difference gets one broad band centred on the region (at most 3 octaves wide)
    while (r - l + 1 > 9) { if (Math.abs(res[l]) < Math.abs(res[r])) l++; else r--; }
    const c = Math.round((l + r) / 2), g = res[c];
    const bw = Math.max(1 / 3, (r - l + 1) / 3), q = Math.sqrt(Math.pow(2, bw)) / (Math.pow(2, bw) - 1);
    const band = { freq: Math.round(Math.min(MATCH_CENTERS[c], sr * 0.45)), gain: Math.round(Math.max(-maxGain, Math.min(maxGain, g)) * 10) / 10, q: Math.round(q * 100) / 100 };
    if (Math.abs(band.gain) < minGain) break;
    if (out.some(b => b.freq === band.freq)) break; // the same band again = no further improvement
    out.push(band);
    for (let i = 0; i < n; i++) res[i] -= peakingDb(MATCH_CENTERS[i], band, sr);
  }
  out.sort((a, b) => a.freq - b.freq);
  return { bands: out, target, residual: Math.sqrt(res.reduce((s, v) => s + v * v, 0) / n) };
}

/** sanitise a stored project.mastering.match */
export function normMatch(m) {
  if (!m || !Array.isArray(m.bands)) return null;
  const bands = m.bands.slice(0, MATCH_BANDS).filter(b => Number.isFinite(b?.freq) && Number.isFinite(b?.gain) && Number.isFinite(b?.q))
    .map(b => ({ freq: Math.max(20, Math.min(20000, b.freq)), gain: Math.max(-MATCH_MAX_GAIN, Math.min(MATCH_MAX_GAIN, b.gain)), q: Math.max(0.1, Math.min(18, b.q)) }));
  return { name: String(m.name || 'Reference').slice(0, 120), amount: Math.max(0, Math.min(1, Number.isFinite(m.amount) ? m.amount : 1)), on: m.on !== false, bands };
}
