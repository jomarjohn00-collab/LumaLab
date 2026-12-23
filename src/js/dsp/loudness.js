// ITU-R BS.1770-4 / EBU R128 integrated loudness (LUFS) and 4x-oversampled true peak (dBTP).

/** K-weighting biquads for any sample rate (libebur128 derivation; matches the BS.1770 table at 48 kHz). */
export function kWeightingCoeffs(fs) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan(Math.PI * f0 / fs); a0 = 1 + K / Q + K * K;
  const hp = { b: [1, -2, 1], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
  return [shelf, hp];
}

function biquad(x, { b, a }) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** Integrated loudness in LUFS of 1 or 2 channels. Returns -Infinity for silence. */
export function integratedLoudness(chans, fs) {
  const [s1, s2] = kWeightingCoeffs(fs);
  const filtered = chans.map(c => biquad(biquad(c, s1), s2));
  const n = filtered[0].length;
  const block = Math.round(0.4 * fs), step = Math.round(0.1 * fs);
  const powers = [];
  if (n < block) {
    let sum = 0; for (const f of filtered) { let s = 0; for (let i = 0; i < n; i++) s += f[i] * f[i]; sum += s / Math.max(1, n); }
    powers.push(sum);
  } else {
    for (let start = 0; start + block <= n; start += step) {
      let sum = 0;
      for (const f of filtered) { let s = 0; for (let i = start; i < start + block; i++) s += f[i] * f[i]; sum += s / block; }
      powers.push(sum);
    }
  }
  const lk = p => -0.691 + 10 * Math.log10(p);
  const abs = powers.filter(p => p > 0 && lk(p) > -70);
  if (!abs.length) return -Infinity;
  const relGate = lk(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const rel = abs.filter(p => lk(p) > relGate);
  if (!rel.length) return -Infinity;
  return lk(rel.reduce((a, b) => a + b, 0) / rel.length);
}

// 4x polyphase interpolation filter (windowed sinc, 12 taps per phase) for true-peak estimation
const TP_TAPS = 12, TP_OS = 4;
const TP_FIR = (() => {
  const N = TP_TAPS * TP_OS, h = new Float32Array(N), c = N / 2;
  for (let i = 0; i < N; i++) {
    const t = (i - c) / TP_OS;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const u = (i - c) / N; const w = 0.42 + 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u); // Blackman, centred
    h[i] = sinc * w;
  }
  // normalise each phase to unity DC gain
  for (let p = 0; p < TP_OS; p++) { let s = 0; for (let k = p; k < N; k += TP_OS) s += h[k]; for (let k = p; k < N; k += TP_OS) h[k] /= s; }
  return h;
})();

/** True peak (linear) via 4x oversampling; max over channels and over sample peaks. */
export function truePeak(chans) {
  let peak = 0;
  for (const x of chans) {
    const n = x.length;
    for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
    for (let i = 0; i < n; i++) {
      for (let p = 1; p < TP_OS; p++) {
        let s = 0;
        for (let k = 0; k < TP_TAPS; k++) {
          const idx = i - k + TP_TAPS / 2;
          if (idx < 0 || idx >= n) continue;
          s += x[idx] * TP_FIR[k * TP_OS + p];
        }
        const a = Math.abs(s); if (a > peak) peak = a;
      }
    }
  }
  return peak;
}

export const samplePeak = chans => { let p = 0; for (const x of chans) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; };
