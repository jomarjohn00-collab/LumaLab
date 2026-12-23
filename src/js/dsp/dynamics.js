// Noise gate (stereo-linked) and an offline look-ahead brickwall limiter.
export const dbToLin = db => Math.pow(10, db / 20);
export const linToDb = l => (l <= 1e-12 ? -240 : 20 * Math.log10(l));

export class NoiseGate {
  constructor(sampleRate, p = {}) {
    this.sr = sampleRate; this.env = 0; this.gain = 0; this.holdLeft = 0;
    this.set({ threshold: -45, attack: 2, release: 120, hold: 40, range: -80, ...p });
  }
  set(p) {
    Object.assign(this, { threshold: this.threshold, attack: this.attack, release: this.release, hold: this.hold, range: this.range }, p);
    this.thr = dbToLin(this.threshold);
    this.floor = dbToLin(this.range);
    this.aCoef = Math.exp(-1 / (this.sr * Math.max(0.1, this.attack) / 1000));
    this.rCoef = Math.exp(-1 / (this.sr * Math.max(1, this.release) / 1000));
    this.envCoef = Math.exp(-1 / (this.sr * 0.005));
    this.holdSamples = Math.round(this.sr * this.hold / 1000);
  }
  /** @param {Float32Array[]} ins @param {Float32Array[]} outs */
  process(ins, outs) {
    const n = ins[0].length, ch = ins.length;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < ch; c++) { const a = Math.abs(ins[c][i]); if (a > peak) peak = a; }
      this.env = peak > this.env ? peak : this.env * this.envCoef + peak * (1 - this.envCoef);
      let target;
      if (this.env >= this.thr) { target = 1; this.holdLeft = this.holdSamples; }
      else if (this.holdLeft > 0) { target = 1; this.holdLeft--; }
      else target = this.floor;
      const coef = target > this.gain ? this.aCoef : this.rCoef;
      this.gain = target + (this.gain - target) * coef;
      for (let c = 0; c < ch; c++) outs[c][i] = ins[c][i] * this.gain;
    }
  }
}

/**
 * Look-ahead brickwall limiter (offline). Guarantees |out| <= ceiling (sample peak).
 * @param {Float32Array[]} chans input channels (not modified)
 * @param {number} sampleRate
 * @param {{ceilingDb?:number, lookaheadMs?:number, releaseMs?:number}} o
 * @returns {Float32Array[]}
 */
export function limit(chans, sampleRate, o = {}) {
  const ceiling = dbToLin(o.ceilingDb ?? -1);
  const L = Math.max(1, Math.round(sampleRate * (o.lookaheadMs ?? 5) / 1000));
  const relCoef = 1 - Math.exp(-1 / (sampleRate * (o.releaseMs ?? 80) / 1000));
  const n = chans[0].length, ch = chans.length;
  const req = new Float32Array(n + L);
  for (let i = 0; i < n + L; i++) {
    let pk = 0;
    if (i < n) for (let c = 0; c < ch; c++) { const a = Math.abs(chans[c][i]); if (a > pk) pk = a; }
    req[i] = pk > ceiling ? ceiling / pk : 1;
  }
  // m[t] = min(req[t-L .. t]) via monotonic deque, then release smoothing r <= m, then boxcar average over L
  const N = n + 2 * L;
  const r = new Float32Array(N);
  const dq = new Int32Array(N + 1); let h = 0, tl = 0;
  let prev = 1;
  for (let t = 0; t < N; t++) {
    const v = t < n + L ? req[t] : 1;
    // push index t (values beyond the array count as 1)
    while (tl > h && (dq[tl - 1] < n + L ? req[dq[tl - 1]] : 1) >= v) tl--;
    dq[tl++] = t;
    while (dq[h] < t - L) h++;
    const m = dq[h] < n + L ? req[dq[h]] : 1;
    const rel = prev + (1 - prev) * relCoef;
    prev = Math.min(m, rel);
    r[t] = prev;
  }
  const g = new Float32Array(N);
  let acc = 0;
  for (let t = 0; t < N; t++) {
    acc += r[t];
    if (t >= L) acc -= r[t - L];
    g[t] = acc / Math.min(L, t + 1);
  }
  const out = [];
  for (let c = 0; c < ch; c++) {
    const x = chans[c], y = new Float32Array(n);
    // y[i] = x[i] * g[i + L]  (g at t covers req[t-L])
    for (let i = 0; i < n; i++) { let v = x[i] * g[i + L]; if (v > ceiling) v = ceiling; else if (v < -ceiling) v = -ceiling; y[i] = v; }
    out.push(y);
  }
  return out;
}
