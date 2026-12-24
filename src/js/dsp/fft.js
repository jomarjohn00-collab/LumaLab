// Radix-2 complex FFT (in place, iterative) with cached twiddles/bit-reversal per size. Pure JS, used by the Splitter
// (STFT), tempo/key detection and the LUMA FX analysis. Works in the main thread, Web Workers and Node.
const cache = new Map();

export class FFT {
  /** @param {number} n power of two */
  constructor(n) {
    if (n & (n - 1)) throw new Error('FFT size must be a power of two');
    this.n = n;
    let c = cache.get(n);
    if (!c) {
      const rev = new Uint32Array(n), bits = Math.log2(n);
      for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
      const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(-2 * Math.PI * i / n); sin[i] = Math.sin(-2 * Math.PI * i / n); }
      c = { rev, cos, sin }; cache.set(n, c);
    }
    this.rev = c.rev; this.cos = c.cos; this.sin = c.sin;
  }

  /** in-place transform of (re, im). inverse=true computes the unscaled inverse (divide by n yourself). */
  transform(re, im, inverse = false) {
    const n = this.n, rev = this.rev, cos = this.cos, s = inverse ? -1 : 1, sin = this.sin;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = cos[t], wi = s * sin[t], a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

/** periodic Hann window (the STFT convention: overlap-adds to a constant at hop n/4) */
export function hann(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }

/** magnitude spectrum (bins 0..n/2) of one real frame (already windowed), reusing scratch arrays */
export function realMagnitude(fft, frame, re, im, out) {
  const n = fft.n; re.set(frame); im.fill(0); fft.transform(re, im);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}
