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

/**
 * 1.6.6 streaming look-ahead brickwall limiter (runs in the 'lumalab-fx' worklet on the master bus, live and offline).
 * Same proof as `limit()` above, one sample at a time: required gain req = ceiling / peak, m = min(req over the last
 * L+1 samples), r = min(m, release recovery), g = mean(r over the last L samples), out = input delayed by L samples * g.
 * Every r averaged into the gain of a sample was computed over a window containing that sample, so |out| <= ceiling
 * (sample peak) without a hard clip; the 4-point midpoint estimate also catches most inter-sample (true) peaks.
 * Stereo-linked, allocation-free in process(), latency = L samples.
 */
export class StreamLimiter {
  constructor(sr, p = {}) {
    this.sr = sr; this.L = Math.max(4, Math.round(sr * (p.lookaheadMs ?? 1.5) / 1000));
    let P = 1; while (P < this.L * 2 + 8) P <<= 1; this.P = P; this.M = P - 1;
    this.xl = new Float32Array(P); this.xr = new Float32Array(P); this.req = new Float32Array(P).fill(1);
    this.rr = new Float32Array(P).fill(1); this.dq = new Float64Array(P); this.h = 0; this.tl = 0; this.t = 0;
    this.prev = 1; this.acc = this.L; this.gr = 0; this.n4 = 0;
    this.set({ ceilingDb: -1, releaseMs: 80, gainDb: 0, ...p });
  }
  get latency() { return this.L; }
  set(p) {
    Object.assign(this, p);
    this.ceil = dbToLin(this.ceilingDb); this.pre = dbToLin(this.gainDb || 0);
    this.rel = 1 - Math.exp(-1 / (this.sr * Math.max(5, this.releaseMs) / 1000));
  }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0], oL = outs[0], oR = outs[1], M = this.M, D = this.L, c = this.ceil, pre = this.pre;
    let minG = 1;
    for (let i = 0; i < n; i++) {
      const t = this.t, a = L[i] * pre, b = R[i] * pre;
      this.xl[t & M] = a; this.xr[t & M] = b;
      let pk = Math.max(Math.abs(a), Math.abs(b));
      // inter-sample peak between t-2 and t-1 (4-point midpoint): catches most true peaks above the sample peaks
      const ml = (9 * (this.xl[(t - 1) & M] + this.xl[(t - 2) & M]) - this.xl[t & M] - this.xl[(t - 3) & M]) * 0.0625;
      const mr = (9 * (this.xr[(t - 1) & M] + this.xr[(t - 2) & M]) - this.xr[t & M] - this.xr[(t - 3) & M]) * 0.0625;
      const mp = Math.max(Math.abs(ml), Math.abs(mr)); if (mp > pk) pk = mp;
      const q = pk > c ? c / pk : 1; this.req[t & M] = q;
      // monotonic deque: minimum of req[t-D .. t]
      while (this.tl > this.h && this.req[this.dq[(this.tl - 1) & M] & M] >= q) this.tl--;
      this.dq[this.tl & M] = t; this.tl++;
      while (this.dq[this.h & M] < t - D) this.h++;
      const m = this.req[this.dq[this.h & M] & M];
      let r = this.prev + (1 - this.prev) * this.rel; if (m < r) r = m; if (r > 0.999999) r = 1; this.prev = r;
      this.acc += r - this.rr[(t - D) & M]; this.rr[t & M] = r;
      if (++this.n4 >= 8192) { this.n4 = 0; let s = 0; for (let k = 0; k < D; k++) s += this.rr[(t - k) & M]; this.acc = s; } // no drift
      let g = this.acc / D; if (g > 1) g = 1;
      if (g < minG) minG = g;
      let yl = this.xl[(t - D) & M] * g, yr = this.xr[(t - D) & M] * g;
      // float rounding guard only (the gain already keeps the peak <= ceiling)
      if (yl > c) yl = c; else if (yl < -c) yl = -c; if (yr > c) yr = c; else if (yr < -c) yr = -c;
      oL[i] = yl; if (oR) oR[i] = yr;
      this.t = t + 1;
    }
    this.gr = minG; // gain reduction of this block (for meters)
  }
}
