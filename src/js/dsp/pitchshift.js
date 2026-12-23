// Delay-line ("rotating head") pitch shifter: works on any material (polyphonic, drums, mixes).
// Two read taps sweep across a delay window with Hann crossfades that always sum to 1.
export class DelayLinePitchShifter {
  constructor(sampleRate, windowMs = 50) {
    this.sr = sampleRate;
    this.W = Math.max(64, Math.round(sampleRate * windowMs / 1000));
    this.size = 1; while (this.size < this.W * 2 + 8) this.size <<= 1;
    this.mask = this.size - 1;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
  }
  get latency() { return Math.round(this.W / 2); }
  _tap(delay) {
    const pos = this.w - delay - 1, i = Math.floor(pos), f = pos - i, m = this.mask;
    const a = this.buf[i & m], b = this.buf[(i + 1) & m];
    return a + (b - a) * f;
  }
  /** ratio = 2^(semitones/12) */
  process(input, output, ratio) {
    const W = this.W, step = (1 - ratio) / W;
    for (let i = 0; i < input.length; i++) {
      this.buf[this.w & this.mask] = input[i];
      let p = this.phase + step; p -= Math.floor(p); this.phase = p;
      let p2 = p + 0.5; if (p2 >= 1) p2 -= 1;
      const g1 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
      const g2 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p2);
      output[i] = g1 * this._tap(p * W) + g2 * this._tap(p2 * W);
      this.w++;
    }
  }
}
