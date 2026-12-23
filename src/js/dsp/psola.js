// Streaming TD-PSOLA pitch shifter with independent formant control.
// Grains of two pitch periods (Hann window) are taken one period apart from the input and overlap-added at a
// spacing of period/ratio. Reading each grain with a resampling factor ("formant") moves the spectral envelope
// independently of the pitch. Fixed latency = this.latency samples. Allocation-free after construction.

const nextPow2 = n => { let p = 1; while (p < n) p <<= 1; return p; };

export class Psola {
  constructor(sampleRate, { minFreq = 60 } = {}) {
    this.sr = sampleRate;
    this.Tmax = Math.ceil(sampleRate / minFreq);
    this.unvoicedT = Math.max(32, Math.round(sampleRate * 0.006));
    this.D = 3 * this.Tmax + 256;               // latency (samples)
    this.size = nextPow2(this.D * 2 + 8192);
    this.mask = this.size - 1;
    this.inBuf = new Float32Array(this.size);
    this.outBuf = new Float32Array(this.size);
    this.wBuf = new Float32Array(this.size);
    this.tIn = 0;
    this.nextOut = 0;
    this.anaMark = 0;
  }
  get latency() { return this.D; }
  reset() { this.inBuf.fill(0); this.outBuf.fill(0); this.wBuf.fill(0); this.tIn = 0; this.nextOut = 0; this.anaMark = 0; }

  _read(pos) { // linear interpolation on the input ring
    const i = Math.floor(pos), f = pos - i, m = this.mask, b = this.inBuf;
    const a = b[i & m], c = b[(i + 1) & m];
    return a + (c - a) * f;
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
    const T = voiced ? Math.min(this.Tmax, Math.max(16, Math.round(period))) : this.unvoicedT;
    const r = voiced ? Math.min(2, Math.max(0.5, ratio)) : 1;
    const fm = Math.min(1.6, Math.max(0.6, formant));
    if (this.nextOut < outStart) this.nextOut = outStart;
    while (this.nextOut < outEnd + T) {
      const c = Math.round(this.nextOut);
      if (Math.abs(this.anaMark - c) > 4 * this.Tmax) this.anaMark = c;
      while (this.anaMark + T * 0.5 < c) this.anaMark += T;
      const a = this.anaMark;
      const k = Math.PI / T;
      for (let j = -T; j < T; j++) {
        const t = c + j;
        if (t < outStart) continue;
        const w = 0.5 - 0.5 * Math.cos(k * (j + T));
        const idx = t & m;
        this.outBuf[idx] += w * this._read(a + j * fm);
        this.wBuf[idx] += w;
      }
      this.nextOut += T / r;
    }
    for (let i = 0; i < n; i++) {
      const idx = (outStart + i) & m;
      const w = this.wBuf[idx];
      output[i] = w > 1e-4 ? this.outBuf[idx] / w : 0;
      this.outBuf[idx] = 0; this.wBuf[idx] = 0;
    }
  }
}
