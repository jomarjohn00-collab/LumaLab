// Real audio analysis (pure JS, no DOM): tempo (BPM), musical key, and the level/tone measurements LUMA FX uses.
//  * Tempo: log-magnitude spectral-flux onset envelope -> autocorrelation over 60–200 BPM with a mild preference
//    around 120 BPM -> parabolic peak refinement. Confidence = how much the winning peak stands out.
//  * Key: chromagram (STFT bins 55 Hz – 2.1 kHz folded to 12 pitch classes) correlated with the Krumhansl–Kessler
//    major/minor key profiles in all 24 keys. Confidence = margin between the best and the runner-up key.
// Callers show "—" when `confident` is false instead of guessing.
import { FFT, hann } from './fft.js';
import { NOTE_NAMES } from './scales.js';

/** mono mix of channels */
export function toMono(chans) {
  if (chans.length === 1) return chans[0];
  const n = chans[0].length, m = new Float32Array(n), k = 1 / chans.length;
  for (const c of chans) for (let i = 0; i < n; i++) m[i] += c[i] * k;
  return m;
}

/** box-filter decimation by an integer factor (good enough for analysis, not for listening) */
export function decimate(x, factor) {
  if (factor <= 1) return x;
  const n = Math.floor(x.length / factor), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < factor; j++) s += x[i * factor + j]; y[i] = s / factor; }
  return y;
}

/** take at most `seconds` from the middle of the signal */
export function excerpt(x, sr, seconds) {
  const n = Math.round(seconds * sr); if (x.length <= n) return x;
  const s = Math.floor((x.length - n) / 2); return x.subarray(s, s + n);
}

/** onset strength envelope: half-wave rectified log spectral flux, one value per hop */
export function onsetEnvelope(x, sr, { nfft = 1024, hop = 256 } = {}) {
  const fft = new FFT(nfft), w = hann(nfft), re = new Float64Array(nfft), im = new Float64Array(nfft);
  const kMax = Math.min(nfft / 2, Math.round(8000 * nfft / sr));
  const frames = Math.max(0, Math.floor((x.length - nfft) / hop) + 1), env = new Float32Array(frames);
  let prev = new Float32Array(kMax), cur = new Float32Array(kMax);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < nfft; i++) { re[i] = x[o + i] * w[i]; im[i] = 0; }
    fft.transform(re, im);
    let flux = 0;
    for (let k = 1; k < kMax; k++) { const v = Math.log1p(100 * Math.hypot(re[k], im[k])); cur[k] = v; if (f && v > prev[k]) flux += v - prev[k]; }
    env[f] = flux; [prev, cur] = [cur, prev];
  }
  // remove the slow trend (local mean over ~1 s) so sustained loudness changes don't count as beats
  const rate = sr / hop, half = Math.max(1, Math.round(rate / 2)), out = new Float32Array(frames);
  let acc = 0; const q = [];
  for (let i = 0; i < frames + half; i++) {
    if (i < frames) { acc += env[i]; q.push(env[i]); }
    if (q.length > 2 * half + 1) acc -= q.shift();
    const c = i - half; if (c >= 0 && c < frames) out[c] = Math.max(0, env[c] - acc / q.length);
  }
  return { env: out, rate };
}

/**
 * @returns {{bpm:number|null, confidence:number, confident:boolean}}
 */
export function detectTempo(chansOrMono, sr, { minBpm = 60, maxBpm = 200, seconds = 120 } = {}) {
  let x = Array.isArray(chansOrMono) ? toMono(chansOrMono) : chansOrMono;
  x = excerpt(x, sr, seconds);
  const factor = Math.max(1, Math.floor(sr / 11025)); const y = decimate(x, factor), fs = sr / factor;
  const { env, rate } = onsetEnvelope(y, fs, { nfft: 1024, hop: 128 });
  if (env.length < rate * 4) return { bpm: null, confidence: 0, confident: false };
  const lagMin = Math.floor(rate * 60 / maxBpm), lagMax = Math.ceil(rate * 60 / minBpm);
  const n = env.length; let mean = 0; for (let i = 0; i < n; i++) mean += env[i]; mean /= n;
  const e = new Float32Array(n); let e0 = 0; for (let i = 0; i < n; i++) { e[i] = env[i] - mean; e0 += e[i] * e[i]; }
  if (e0 <= 1e-9) return { bpm: null, confidence: 0, confident: false };
  const ac = new Float32Array(lagMax + 2);
  for (let lag = Math.max(1, lagMin - 1); lag <= lagMax + 1 && lag < n; lag++) { let s = 0; for (let i = 0; i + lag < n; i++) s += e[i] * e[i + lag]; ac[lag] = s / e0; }
  // multi-lag support: a real beat period also shows up at 2x and (weaker) at 0.5x
  const score = lag => { const l2 = 2 * lag; return ac[lag] + (l2 < ac.length ? 0.5 * ac[l2] : 0.5 * acAt(e, e0, l2)); };
  let best = -1, bestLag = 0; const scores = [];
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const bpm = 60 * rate / lag, prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const s = score(lag) * (0.6 + 0.4 * prior); scores.push(s);
    if (s > best) { best = s; bestLag = lag; }
  }
  // parabolic refinement on the raw autocorrelation
  let lag = bestLag;
  const a = ac[bestLag - 1] || 0, b = ac[bestLag], c = ac[bestLag + 1] || 0, den = a - 2 * b + c;
  if (den < 0) lag = bestLag + 0.5 * (a - c) / den;
  const sorted = scores.slice().sort((p, q2) => p - q2), median = sorted[Math.floor(sorted.length / 2)];
  const confidence = Math.max(0, Math.min(1, (best - median) / (Math.abs(best) + 1e-9)));
  const bpm = Math.round(60 * rate / lag * 10) / 10;
  return { bpm, confidence: Math.round(confidence * 100) / 100, confident: confidence >= 0.35 && ac[bestLag] > 0.05 };
}
function acAt(e, e0, lag) { let s = 0; for (let i = 0; i + lag < e.length; i++) s += e[i] * e[i + lag]; return s / e0; }

// Krumhansl–Kessler probe-tone profiles (C major / C minor)
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** 12-bin chroma vector (sums to 1) */
export function chroma(chansOrMono, sr, { seconds = 180 } = {}) {
  let x = Array.isArray(chansOrMono) ? toMono(chansOrMono) : chansOrMono;
  x = excerpt(x, sr, seconds);
  const factor = Math.max(1, Math.floor(sr / 8000)); const y = decimate(x, factor), fs = sr / factor;
  const nfft = 4096, hop = 2048, fft = new FFT(nfft), w = hann(nfft), re = new Float64Array(nfft), im = new Float64Array(nfft);
  const kLo = Math.ceil(55 * nfft / fs), kHi = Math.min(nfft / 2 - 1, Math.floor(2100 * nfft / fs));
  const pc = new Int8Array(kHi + 1).fill(-1);
  for (let k = kLo; k <= kHi; k++) { const midi = 69 + 12 * Math.log2(k * fs / nfft / 440); pc[k] = ((Math.round(midi) % 12) + 12) % 12; }
  const out = new Float64Array(12);
  for (let o = 0; o + nfft <= y.length; o += hop) {
    for (let i = 0; i < nfft; i++) { re[i] = y[o + i] * w[i]; im[i] = 0; }
    fft.transform(re, im);
    const frame = new Float64Array(12); let tot = 0;
    for (let k = kLo; k <= kHi; k++) { const m = Math.hypot(re[k], im[k]); // keep spectral peaks only (tonal energy)
      if (m > Math.hypot(re[k - 1], im[k - 1]) && m >= Math.hypot(re[k + 1], im[k + 1])) { frame[pc[k]] += m; tot += m; } }
    if (tot > 1e-6) for (let p = 0; p < 12; p++) out[p] += Math.sqrt(frame[p] / tot); // per-frame normalisation, compressed
  }
  const s = out.reduce((a, b) => a + b, 0);
  if (!(s > 0)) return new Array(12).fill(1 / 12); // silence: flat chroma (detectKey then reports "no key")
  return Array.from(out, v => v / s);
}

const pearson = (a, b) => {
  const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
};

/**
 * @returns {{key:number|null, mode:'major'|'minor'|null, name:string, confidence:number, confident:boolean, ranking:object[]}}
 */
export function detectKey(chansOrMono, sr, opts = {}) {
  const c = chroma(chansOrMono, sr, opts);
  if (c.every(v => Math.abs(v - 1 / 12) < 1e-6)) return { key: null, mode: null, name: '—', confidence: 0, confident: false, ranking: [] };
  const ranking = [];
  for (let k = 0; k < 12; k++) for (const [mode, prof] of [['major', KK_MAJOR], ['minor', KK_MINOR]]) {
    const rot = prof.map((_, i) => prof[(i - k + 12) % 12]);
    ranking.push({ key: k, mode, r: pearson(c, rot) });
  }
  ranking.sort((a, b) => b.r - a.r);
  const [b1, b2] = ranking, margin = b1.r - b2.r;
  const confidence = Math.max(0, Math.min(1, b1.r * 0.6 + margin * 4));
  const confident = b1.r >= 0.55 && margin >= 0.02;
  return { key: b1.key, mode: b1.mode, name: `${NOTE_NAMES[b1.key]} ${b1.mode}`, confidence: Math.round(confidence * 100) / 100, confident, chroma: c, ranking: ranking.slice(0, 4) };
}

/**
 * Level + tone measurements for LUMA FX (what "analyzed" means there): peak, RMS, crest factor, a noise-floor
 * estimate (10th percentile of 50 ms RMS frames), the loudest-10% level, spectral centroid and sibilance ratio.
 */
export function analyzeVoice(chansOrMono, sr) {
  const x = Array.isArray(chansOrMono) ? toMono(chansOrMono) : chansOrMono;
  const n = x.length; if (!n) return null;
  let peak = 0, sum = 0; for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sum += x[i] * x[i]; }
  const rms = Math.sqrt(sum / n), win = Math.max(1, Math.round(0.05 * sr)), levels = [];
  for (let o = 0; o + win <= n; o += win) { let s = 0; for (let i = o; i < o + win; i++) s += x[i] * x[i]; levels.push(Math.sqrt(s / win)); }
  levels.sort((a, b) => a - b);
  const pct = p => levels.length ? levels[Math.min(levels.length - 1, Math.floor(p * levels.length))] : 0;
  const db = v => (v > 1e-9 ? 20 * Math.log10(v) : -120);
  // spectrum of the louder frames only (voice, not silence)
  const nfft = 2048, fft = new FFT(nfft), w = hann(nfft), re = new Float64Array(nfft), im = new Float64Array(nfft), thr = pct(0.6);
  let num = 0, den = 0, sib = 0, body = 0, low = 0, mud = 0, frames = 0;
  for (let o = 0; o + nfft <= n && frames < 400; o += nfft * 2) {
    let s = 0; for (let i = 0; i < nfft; i++) s += x[o + i] * x[o + i]; if (Math.sqrt(s / nfft) < thr) continue;
    for (let i = 0; i < nfft; i++) { re[i] = x[o + i] * w[i]; im[i] = 0; }
    fft.transform(re, im); frames++;
    for (let k = 1; k < nfft / 2; k++) { const f = k * sr / nfft, m = Math.hypot(re[k], im[k]); num += f * m; den += m; if (f >= 5000 && f <= 10000) sib += m * m; if (f >= 100 && f <= 4000) body += m * m; if (f < 90) low += m * m; else if (f >= 200 && f <= 500) mud += m * m; }
  }
  return {
    seconds: n / sr, peakDb: db(peak), rmsDb: db(rms), crestDb: db(peak) - db(rms), noiseFloorDb: db(pct(0.1)), loudDb: db(pct(0.9)),
    centroidHz: den ? num / den : 0, sibilance: body ? sib / body : 0, lowRatio: body ? low / body : 0, mudRatio: body ? mud / body : 0, framesAnalyzed: frames,
  };
}
