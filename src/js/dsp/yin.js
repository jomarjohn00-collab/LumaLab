// YIN fundamental-frequency estimator (de Cheveigné & Kawahara, 2002).
// Pure function, no allocations when a scratch buffer is supplied. Shared by the AutoTune worklet and the tuner.

/**
 * @param {Float32Array} buf   analysis window (mono)
 * @param {number} sampleRate  sample rate of buf
 * @param {object} [o]
 * @param {number} [o.threshold=0.15] CMNDF threshold (lower = stricter voicing)
 * @param {number} [o.minFreq=60]
 * @param {number} [o.maxFreq=1100]
 * @param {Float32Array} [o.scratch] reusable buffer of length >= tauMax+1
 * @returns {{freq:number, aperiodicity:number}} freq = 0 when unvoiced
 */
export function yin(buf, sampleRate, o = {}) {
  const threshold = o.threshold ?? 0.15;
  const minFreq = o.minFreq ?? 60, maxFreq = o.maxFreq ?? 1100;
  let tauMax = Math.floor(sampleRate / minFreq);
  const tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));
  if (tauMax > buf.length / 2) tauMax = Math.floor(buf.length / 2);
  if (tauMax <= tauMin + 2) return { freq: 0, aperiodicity: 1 };
  const W = buf.length - tauMax;
  const d = o.scratch && o.scratch.length > tauMax ? o.scratch : new Float32Array(tauMax + 1);

  // silence check: avoid detecting pitch in noise floor
  let energy = 0;
  for (let j = 0; j < W; j++) energy += buf[j] * buf[j];
  if (energy / W < 1e-7) return { freq: 0, aperiodicity: 1 };

  // difference function
  d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let j = 0; j < W; j++) { const diff = buf[j] - buf[j + tau]; s += diff * diff; }
    d[tau] = s;
  }
  // cumulative mean normalised difference
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    d[tau] = running > 0 ? d[tau] * tau / running : 1;
  }
  // absolute threshold
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (d[t] < threshold) {
      while (t + 1 <= tauMax && d[t + 1] < d[t]) t++;
      tau = t; break;
    }
  }
  if (tau < 0) {
    // no dip below threshold: unvoiced (report best aperiodicity for diagnostics)
    let best = 1; for (let t = tauMin; t <= tauMax; t++) if (d[t] < best) best = d[t];
    return { freq: 0, aperiodicity: best };
  }
  // parabolic interpolation
  let betterTau = tau;
  if (tau > 1 && tau < tauMax) {
    const s0 = d[tau - 1], s1 = d[tau], s2 = d[tau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (denom !== 0) betterTau = tau + (s2 - s0) / denom;
  }
  return { freq: sampleRate / betterTau, aperiodicity: d[tau] };
}
