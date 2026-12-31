// Streaming TD-PSOLA pitch shifter with independent formant control (1.7.5 rewrite).
// Grains of two pitch periods (Hann window) are taken around pitch-synchronous ANALYSIS marks and overlap-added
// around SYNTHESIS marks spaced period/ratio apart. Reading each grain with a resampling factor ("formant") moves the
// spectral envelope independently of the pitch. Fixed latency = this.latency samples, allocation-free after construction.
// The output always has exactly as many samples as the input (pitch changes, timing never does).
//
// 1.7.5 changes against the 1.6.x/1.7.x shifter (the source of the AutoPitch "crackle" / grainy, buzzing sound):
//  * analysis marks follow the waveform: each next mark is the previous one + one period, refined by up to ±1/8
//    period to the position whose waveform best matches the previous grain, so consecutive grains add up in phase
//    (before, marks were a fixed grid that drifted against the voice whenever the period changed — vibrato, slides —
//    and out-of-phase grains partly cancelled: an audible 1 dB level wobble every few milliseconds);
//  * synthesis marks are fractional (grains are placed with sub-sample accuracy instead of being rounded to whole
//    samples — the rounding made the new pitch period jitter);
//  * unvoiced sounds (s, sh, t, breaths) are passed through untouched instead of being chopped into 6 ms grains, and
//    the grain size changes smoothly when the voice comes back.

const nextPow2 = n => { let p = 1; while (p < n) p <<= 1; return p; };

export class Psola {
  constructor(sampleRate, { minFreq = 60 } = {}) {
    this.sr = sampleRate;
    this.Tmax = Math.ceil(sampleRate / minFreq);
    this.D = 3 * this.Tmax + 256;               // latency (samples) — unchanged, the mixer compensates for it
    this.size = nextPow2(this.D * 2 + 8192);
    this.mask = this.size - 1;
    this.inBuf = new Float32Array(this.size);
    this.outBuf = new Float32Array(this.size);
    this.wBuf = new Float32Array(this.size);
    this.tIn = 0;
    this.nextOut = 0;    // next synthesis mark (fractional, output time = input time - D)
    this.anaMark = -1;   // current analysis mark (input time), -1 = none (unvoiced)
    this.nextMark = -1;  // the following analysis mark
    this.lastT = 0;      // grain half-size of the previous voiced grain
  }
  get latency() { return this.D; }
  reset() { this.inBuf.fill(0); this.outBuf.fill(0); this.wBuf.fill(0); this.tIn = 0; this.nextOut = 0; this.anaMark = -1; this.lastT = 0; }

  _read(pos) { // linear interpolation on the input ring
    const i = Math.floor(pos), f = pos - i, m = this.mask, b = this.inBuf;
    const a = b[i & m], c = b[(i + 1) & m];
    return a + (c - a) * f;
  }

  /** move a mark by up to ±T/8 to where the waveform best matches the grain at `ref` (normalised cross-correlation) */
  _refine(cand, ref, T) {
    const m = this.mask, b = this.inBuf, R = Math.max(1, Math.round(T / 8)), L = Math.min(T, 256), step = T > 128 ? 2 : 1;
    let best = cand, bv = -Infinity;
    const r0 = Math.round(ref) - (L >> 1);
    for (let d = -R; d <= R; d++) {
      const c0 = Math.round(cand) + d - (L >> 1);
      let s = 0, e = 1e-12;
      for (let j = 0; j < L; j += step) { const x = b[(c0 + j) & m]; s += x * b[(r0 + j) & m]; e += x * x; }
      const v = s / Math.sqrt(e);
      if (v > bv) { bv = v; best = Math.round(cand) + d; }
    }
    return best;
  }

  /**
   * @param {Float32Array} input
   * @param {Float32Array} output same length
   * @param {number} period  detected period in samples (0 = unvoiced)
   * @param {number} ratio   pitch ratio (2 = one octave up), clamped to [0.5, 2]
   * @param {number} formant formant ratio (>1 = brighter / smaller voice), clamped to [0.6, 1.6]
   */
  process(input, output, period, ratio = 1, formant = 1) {
    const n = input.length, m = this.mask;
    for (let i = 0; i < n; i++) this.inBuf[(this.tIn + i) & m] = input[i];
    this.tIn += n;
    const outStart = this.tIn - n - this.D, outEnd = outStart + n;
    const voiced = period > 0;
    const fm = Math.min(1.6, Math.max(0.6, formant));
    if (this.nextOut < outStart) this.nextOut = outStart;

    if (!voiced && Math.abs(fm - 1) < 1e-3) {
      // unvoiced and no formant shift: straight (latency-aligned) copy, cross-faded with any grain tails already written
      this.anaMark = -1;
      for (let i = 0; i < n; i++) {
        const idx = (outStart + i) & m, w = this.wBuf[idx], x = this.inBuf[idx];
        const g = w > 1e-4 ? Math.min(1, w) : 0; // a grain tail from the last voiced block fades into the dry signal
        output[i] = g > 0 ? (this.outBuf[idx] / w) * g + x * (1 - g) : x;
        this.outBuf[idx] = 0; this.wBuf[idx] = 0;
      }
      this.nextOut = Math.max(this.nextOut, outEnd);
      this.lastT = 0;
      return;
    }

    let T = voiced ? Math.min(this.Tmax, Math.max(16, period)) : (this.lastT || Math.round(this.sr * 0.008));
    if (this.lastT && voiced) T = this.lastT + (T - this.lastT) * 0.5; // grain size follows the voice smoothly
    this.lastT = T;
    const r = voiced ? Math.min(2, Math.max(0.5, ratio)) : 1;
    const Ti = Math.round(T);
    // 1.8.0 (octave-down crackle fix): when shifting DOWN, grains are spaced T / r apart (2 T at an octave down); with
    // grains only 2 T long the Hann windows barely overlapped, the window sum fell to ~0 between grains and the output
    // flipped between grain and raw input every period (a click train). Grains are now at least as wide as their
    // spacing (half-size T / r), so the overlap-add stays smooth; capped so a grain never reads past the latency.
    const Tg = r < 1 ? Math.max(T, Math.min(T / r, (this.D - 16 - T) / fm)) : T;
    const step = a => (voiced ? this._refine(a + T, a, Ti) : a + Ti);
    while (this.nextOut < outEnd + Tg) {
      const c = this.nextOut;
      // analysis marks a < b, pitch-synchronous; use the one nearest to c. Synthesis marks advance by the local
      // analysis period / ratio, so with ratio 1 every grain lands exactly where it was taken from (transparent).
      if (this.anaMark < 0 || Math.abs(this.anaMark - c) > 2 * this.Tmax) { this.anaMark = Math.round(c); this.nextMark = step(this.anaMark); }
      while (Math.abs(this.nextMark - c) < Math.abs(this.anaMark - c)) { this.anaMark = this.nextMark; this.nextMark = step(this.anaMark); }
      const a = this.anaMark;
      const k = Math.PI / Tg, t0 = Math.max(outStart, Math.ceil(c - Tg)), t1 = Math.floor(c + Tg);
      for (let t = t0; t <= t1; t++) {
        const u = t - c; if (u <= -Tg || u >= Tg) continue;
        const w = 0.5 + 0.5 * Math.cos(k * u);
        const idx = t & m;
        this.outBuf[idx] += w * this._read(a + u * fm);
        this.wBuf[idx] += w;
      }
      // with ratio 1 follow the analysis marks exactly (transparent); when shifting, space grains at the TARGET period
      // (detected period / ratio) so the new pitch is exact even while the voice wobbles underneath
      this.nextOut += Math.abs(r - 1) < 1e-6 ? Math.max(8, this.nextMark - a) : T / r;
    }
    for (let i = 0; i < n; i++) {
      const idx = (outStart + i) & m;
      const w = this.wBuf[idx];
      output[i] = w > 1e-4 ? this.outBuf[idx] / w : this.inBuf[idx];
      this.outBuf[idx] = 0; this.wBuf[idx] = 0;
    }
  }
}
