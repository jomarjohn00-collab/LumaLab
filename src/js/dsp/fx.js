// Pure DSP for the 1.6.5 effects that Web Audio has no native node for. Each class processes stereo blocks in place
// (`process(ins, outs, key?)` with arrays of Float32Array) and takes params via set(). Run inside the 'lumalab-fx'
// AudioWorklet (live and offline export) and unit-tested in Node. No allocation in process().
import { prng } from './generators.js';
import { StreamLimiter } from './dynamics.js';

const dbToLin = db => Math.pow(10, db / 20);
const linToDb = v => (v > 1e-9 ? 20 * Math.log10(v) : -180);
const coef = (ms, sr) => (ms <= 0 ? 0 : Math.exp(-1 / (ms * 0.001 * sr)));
/** 1.6.5 denormal guard: decaying states (envelopes, filter memories, feedback buffers) are flushed to exactly 0 once
 *  they are far below audibility, so a long silence never drops the audio thread into slow subnormal arithmetic */
export const flush = v => (v < 1e-20 && v > -1e-20 ? 0 : v);

/** stereo-linked downward expander / gate-with-ratio: below threshold the level falls `ratio` times faster, floored at `range` */
export class Expander {
  constructor(sr, p = {}) { this.sr = sr; this.env = 0; this.g = 1; this.set({ threshold: -40, ratio: 2, attack: 3, release: 120, range: -40, ...p }); }
  set(p) { Object.assign(this, p); this.ca = coef(this.attack, this.sr); this.cr = coef(this.release, this.sr); this.cg = coef(5, this.sr); }
  gainFor(levelDb) { if (levelDb >= this.threshold) return 0; return Math.max(this.range, (levelDb - this.threshold) * (this.ratio - 1)); }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0];
    for (let i = 0; i < n; i++) {
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      this.env = flush(a > this.env ? this.ca * this.env + (1 - this.ca) * a : this.cr * this.env + (1 - this.cr) * a);
      const target = dbToLin(this.gainFor(linToDb(this.env)));
      this.g = this.cg * this.g + (1 - this.cg) * target;
      outs[0][i] = L[i] * this.g; if (outs[1]) outs[1][i] = R[i] * this.g;
    }
  }
}

/**
 * Breath control: breaths are quiet and dominated by high-frequency noise. When the level is under `threshold` AND
 * more than `sensitivity` of the energy sits above ~2.5 kHz, the signal is turned down by `reduction` dB.
 * Sung/spoken notes (louder, energy in the low-mids) pass untouched.
 */
export class BreathControl {
  constructor(sr, p = {}) { this.sr = sr; this.envAll = 0; this.envHi = 0; this.g = 1; this.hp = [0, 0]; this.x1 = [0, 0]; this.set({ threshold: -30, sensitivity: 0.5, reduction: -18, ...p }); }
  set(p) { Object.assign(this, p); this.c = coef(15, this.sr); this.cg = coef(8, this.sr); this.a = Math.exp(-2 * Math.PI * 2500 / this.sr); }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0];
    for (let i = 0; i < n; i++) {
      const m = 0.5 * (L[i] + R[i]);
      const h = flush(this.a * (this.hp[0] + m - this.x1[0])); this.hp[0] = h; this.x1[0] = m; // one-pole high-pass
      this.envAll = flush(this.c * this.envAll + (1 - this.c) * m * m); this.envHi = flush(this.c * this.envHi + (1 - this.c) * h * h);
      const lvl = 10 * Math.log10(this.envAll + 1e-12), ratio = this.envHi / (this.envAll + 1e-12);
      const breath = lvl < this.threshold && lvl > -75 && ratio > this.sensitivity;
      const target = breath ? dbToLin(this.reduction) : 1;
      this.g = this.cg * this.g + (1 - this.cg) * target;
      outs[0][i] = L[i] * this.g; if (outs[1]) outs[1][i] = R[i] * this.g;
    }
  }
}

/** transient shaper: difference of a fast and a slow envelope tells attack from sustain; each gets its own gain */
export class TransientShaper {
  constructor(sr, p = {}) { this.sr = sr; this.fast = 0; this.slow = 0; this.g = 1; this.set({ attack: 0, sustain: 0, speed: 0.5, ...p }); }
  set(p) { Object.assign(this, p); this.cg = coef(0.4, this.sr); this.cf = coef(1, this.sr); this.cs = coef(20 + 180 * this.speed, this.sr); this.csr = coef(60 + 300 * this.speed, this.sr); }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0];
    for (let i = 0; i < n; i++) {
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      this.fast = flush(this.cf * this.fast + (1 - this.cf) * a);
      this.slow = flush(a > this.slow ? this.cs * this.slow + (1 - this.cs) * a : this.csr * this.slow + (1 - this.csr) * a);
      const diff = linToDb(this.fast + 1e-9) - linToDb(this.slow + 1e-9); // > 0 during attacks, < 0 in the tail
      const gdb = diff > 0 ? Math.min(12, diff) * this.attack : Math.max(-12, diff) * -this.sustain;
      // gain is smoothed (0.4 ms) so a parameter change or a sharp envelope step never jumps the level in one sample
      const g = this.g = this.cg * this.g + (1 - this.cg) * dbToLin(Math.max(-24, Math.min(18, gdb)));
      outs[0][i] = L[i] * g; if (outs[1]) outs[1][i] = R[i] * g;
    }
  }
}

/** RBJ peaking biquad coefficients */
export function peaking(f, q, gainDb, sr) {
  const A = Math.pow(10, gainDb / 40), w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al / A;
  return [(1 + al * A) / a0, (-2 * c) / a0, (1 - al * A) / a0, (-2 * c) / a0, (1 - al / A) / a0];
}
export function bandpassCoef(f, q, sr) {
  const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
  return [al / a0, 0, -al / a0, (-2 * c) / a0, (1 - al) / a0];
}

/** dynamic EQ band: a peaking filter whose gain follows the band's own level (cuts when the band gets loud) */
export class DynamicEQ {
  constructor(sr, p = {}) { this.sr = sr; this.st = [new Float64Array(4), new Float64Array(4)]; this.bp = new Float64Array(4); this.env = 0; this.gainDb = 0; this.k = this._k(0); this.cnt = 0; this.set({ frequency: 3000, q: 1.5, threshold: -30, ratio: 3, range: -9, boost: 0, attack: 5, release: 120, ...p }); }
  set(p) { Object.assign(this, p); this.bc = bandpassCoef(this.frequency, this.q, this.sr); this.ca = coef(this.attack, this.sr); this.cr = coef(this.release, this.sr); }
  _k(g) { return peaking(this.frequency || 1000, this.q || 1, g, this.sr); }
  static biquad(k, s, x) { const y = flush(k[0] * x + k[1] * s[0] + k[2] * s[1] - k[3] * s[2] - k[4] * s[3]); s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y; return y; }
  targetGain(levelDb) {
    if (levelDb > this.threshold) return Math.max(this.range, -(levelDb - this.threshold) * (1 - 1 / this.ratio));
    return this.boost ? Math.min(this.boost, (this.threshold - levelDb) * 0.25) * (levelDb > -70 ? 1 : 0) : 0;
  }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0];
    for (let i = 0; i < n; i++) {
      const b = Math.abs(DynamicEQ.biquad(this.bc, this.bp, 0.5 * (L[i] + R[i])));
      this.env = flush(b > this.env ? this.ca * this.env + (1 - this.ca) * b : this.cr * this.env + (1 - this.cr) * b);
      if (++this.cnt >= 32) { this.cnt = 0; const t = this.targetGain(linToDb(this.env * 1.414)); this.gainDb += (t - this.gainDb) * 0.5; this.k = this._k(this.gainDb); }
      outs[0][i] = DynamicEQ.biquad(this.k, this.st[0], L[i]);
      if (outs[1]) outs[1][i] = DynamicEQ.biquad(this.k, this.st[1], R[i]);
    }
  }
}

/**
 * bit depth + sample-rate reduction (sample & hold). 1.6.5: band-limited — a 4-pole low-pass at the reduced Nyquist runs
 * before the hold (anti-alias: no inharmonic fold-back from content above it) and after it (reconstruction: removes the
 * staircase images), unless `aliasing` is turned up for the deliberately harsh retro sound. TPDF-free rounding is
 * symmetric around zero, so there is no DC offset; the effective bit depth is smoothed so sweeps do not step.
 */
export class Bitcrusher {
  constructor(sr, p = {}) { this.hold = [0, 0]; this.phase = 0; this.pre = [new Float64Array(4), new Float64Array(4)]; this.post = [new Float64Array(4), new Float64Array(4)]; this.qs = 0; this.set({ bits: 8, downsample: 4, aliasing: 0, ...p }); }
  set(p) {
    Object.assign(this, p); this.q = Math.pow(2, Math.max(1, Math.min(16, this.bits)) - 1); if (!this.qs) this.qs = this.q;
    const step = Math.max(1, this.downsample), fc = 0.45 / step; // cutoff as a fraction of the sample rate
    this.k = step <= 1 ? 0 : Math.exp(-2 * Math.PI * fc); // one-pole coefficient (4 in series = 24 dB/oct)
    this.clean = Math.max(0, Math.min(1, 1 - (this.aliasing || 0)));
  }
  static lp(st, k, x) { for (let j = 0; j < 4; j++) { st[j] = flush(x + k * (st[j] - x)); x = st[j]; } return x; }
  process(ins, outs) {
    const n = outs[0].length, step = Math.max(1, this.downsample), k = this.k, cl = this.clean;
    for (let i = 0; i < n; i++) {
      this.qs += (this.q - this.qs) * 0.002;
      const q = this.qs;
      if (this.phase <= 0) {
        for (let c = 0; c < outs.length; c++) {
          const x = (ins[c] || ins[0])[i], xf = k ? Bitcrusher.lp(this.pre[c], k, x) : x, xin = cl * xf + (1 - cl) * x;
          this.hold[c] = Math.round(xin * q) / q;
        }
        this.phase += step;
      } else if (k) for (let c = 0; c < outs.length; c++) Bitcrusher.lp(this.pre[c], k, (ins[c] || ins[0])[i]); // keep the pre-filter running every sample
      this.phase -= 1;
      for (let c = 0; c < outs.length; c++) { const h = this.hold[c]; outs[c][i] = k ? cl * Bitcrusher.lp(this.post[c], k, h) + (1 - cl) * h : h; }
    }
  }
}

/**
 * reverse delay: each `time`-long segment is played back reversed (Hann-windowed, two overlapping heads) with feedback.
 * 1.6.5: changing the time crossfades (~23 ms) from the old segment length to the new one instead of jumping the read
 * heads (which clicked), and the feedback buffer is denormal-flushed.
 */
export class ReverseDelay {
  constructor(sr, p = {}) { this.sr = sr; this.max = Math.ceil(sr * 2.1); this.buf = [new Float32Array(this.max), new Float32Array(this.max)]; this.w = 0; this.t = 0; this.len = 0; this.old = null; this.xf = 0; this.set({ time: 0.5, feedback: 0.3, ...p }); }
  set(p) {
    Object.assign(this, p);
    const len = Math.max(64, Math.min(Math.floor((this.max - 2) / 2), Math.round(this.time * this.sr)));
    if (this.len && len !== this.len) { this.old = { len: this.len, t: this.t }; this.xf = 0; this.t = 0; }
    this.len = len; this.xfLen = Math.round(this.sr * 0.023);
  }
  _read(b, N, t) {
    const M = this.max, ph1 = t / N, ph2 = (ph1 + 0.5) % 1, w1 = Math.sin(Math.PI * ph1) ** 2, w2 = Math.sin(Math.PI * ph2) ** 2;
    const r1 = (this.w - 2 * Math.round(ph1 * N) - 1 + 2 * M) % M, r2 = (this.w - 2 * Math.round(ph2 * N) - 1 + 2 * M) % M;
    return b[r1] * w1 + b[r2] * w2;
  }
  process(ins, outs) {
    const n = outs[0].length, N = this.len, M = this.max;
    for (let i = 0; i < n; i++) {
      const o = this.old, a = o ? Math.min(1, this.xf / this.xfLen) : 1;
      for (let c = 0; c < outs.length; c++) {
        const b = this.buf[c], x = (ins[c] || ins[0])[i];
        let y = this._read(b, N, this.t);
        if (o) y = a * y + (1 - a) * this._read(b, o.len, o.t);
        b[this.w] = flush(x + y * this.feedback);
        outs[c][i] = y;
      }
      this.w = (this.w + 1) % M; this.t = (this.t + 1) % N;
      if (o) { o.t = (o.t + 1) % o.len; if (++this.xf >= this.xfLen) this.old = null; }
    }
  }
}

/**
 * Stutter / glitch on a tempo grid. The beat is divided into windows of `division` beats; in a window that fires, the
 * first `slice` of it is repeated to fill the window (stutter). In glitch mode each window randomly (seeded) plays
 * normally, repeats, reverses or drops to half speed, with `chance` of anything happening.
 */
export class Stutter {
  constructor(sr, p = {}) { this.sr = sr; this.cap = Math.ceil(sr * 4); this.buf = [new Float32Array(this.cap), new Float32Array(this.cap)]; this.pos = 0; this.win = -1; this.mode = 0; this.rand = prng(1234); this.set({ bpm: 120, division: 0.25, slice: 1 / 16, chance: 1, glitch: 0, seed: 1234, ...p }); }
  set(p) { const reseed = p.seed !== undefined && p.seed !== this.seed; Object.assign(this, p); if (reseed) this.rand = prng(this.seed); this.winLen = Math.max(32, Math.min(this.cap, Math.round(60 / this.bpm * this.division * this.sr))); this.sliceLen = Math.max(32, Math.min(this.winLen, Math.round(60 / this.bpm * this.slice * this.sr))); }
  process(ins, outs) {
    const n = outs[0].length, W = this.winLen, S = this.sliceLen, fade = 64;
    for (let i = 0; i < n; i++) {
      const k = ((this.pos % W) + W) % W;
      if (k === 0) { // new window: decide what it does
        const r = this.rand();
        this.mode = r < this.chance ? (this.glitch ? 1 + Math.floor(this.rand() * 3) : 1) : 0; // 1 repeat, 2 reverse, 3 half-speed
      }
      for (let c = 0; c < outs.length; c++) {
        const x = (ins[c] || ins[0])[i], b = this.buf[c]; b[k] = x;
        let y = x;
        if (this.mode === 1 && k >= S) { const j = k % S; y = b[j] * Math.min(1, j / fade, (S - j) / fade); }
        else if (this.mode === 2 && k >= S) { const j = k % S; y = b[S - 1 - j] * Math.min(1, j / fade, (S - j) / fade); }
        else if (this.mode === 3) y = b[Math.floor(k / 2)] * Math.min(1, (W - k) / fade);
        outs[c][i] = y;
      }
      this.pos++;
    }
  }
}

/** vinyl surface: random crackle impulses (Poisson, seeded), soft hiss and low rumble added to the signal */
export class VinylNoise {
  constructor(sr, p = {}) { this.sr = sr; this.rand = prng(99); this.lp = 0; this.rum = 0; this.click = 0; this.dcx = 0; this.dcy = 0; this.dcR = 1 - 2 * Math.PI * 12 / sr; this.set({ crackle: 0.5, hiss: 0.2, rumble: 0.2, ...p }); }
  set(p) { Object.assign(this, p); this.rate = this.crackle * 12 / this.sr; }
  process(ins, outs) {
    const n = outs[0].length;
    for (let i = 0; i < n; i++) {
      if (this.rand() < this.rate) this.click = (this.rand() * 2 - 1) * (0.1 + 0.5 * this.rand()) * this.crackle;
      const c = this.click; this.click *= 0.55;
      const w = this.rand() * 2 - 1; this.lp = 0.9 * this.lp + 0.1 * w;
      this.rum = 0.999 * this.rum + 0.001 * (this.rand() * 2 - 1);
      const raw = c + this.lp * 0.02 * this.hiss + this.rum * 0.6 * this.rumble;
      // 1.6.5: DC blocker (12 Hz) on the added noise — the rumble random walk otherwise drifts the waveform off centre
      const noise = this.dcy = flush(raw - this.dcx + this.dcR * this.dcy); this.dcx = raw;
      for (let ch = 0; ch < outs.length; ch++) outs[ch][i] = (ins[ch] || ins[0])[i] + noise;
    }
  }
}

/** sidechain compressor: gain reduction computed from the key signal (another track), applied to the main signal */
export class SidechainComp {
  constructor(sr, p = {}) { this.sr = sr; this.env = 0; this.set({ threshold: -24, ratio: 6, attack: 5, release: 160, ...p }); }
  set(p) { Object.assign(this, p); this.ca = coef(this.attack, this.sr); this.cr = coef(this.release, this.sr); }
  reductionDb(levelDb) { return levelDb > this.threshold ? -(levelDb - this.threshold) * (1 - 1 / this.ratio) : 0; }
  process(ins, outs, key) {
    const n = outs[0].length, kL = key?.[0], kR = key?.[1] || kL;
    this.lastGr = 0;
    for (let i = 0; i < n; i++) {
      const a = kL ? Math.max(Math.abs(kL[i]), Math.abs(kR[i])) : 0;
      this.env = flush(a > this.env ? this.ca * this.env + (1 - this.ca) * a : this.cr * this.env + (1 - this.cr) * a);
      const gr = this.reductionDb(linToDb(this.env)), g = dbToLin(gr); if (gr < this.lastGr) this.lastGr = gr;
      for (let c = 0; c < outs.length; c++) outs[c][i] = (ins[c] || ins[0])[i] * g;
    }
  }
}

/**
 * Beat-synced tape stop: every `every` bars, the last `length` beats slow down to a halt like a tape machine losing
 * power (speed follows a curve from 1 to 0), then the music snaps back on the next bar. `pos` = song position in samples
 * (set by the engine at play start, so the stop lands on the song's bars).
 */
export class TapeStop {
  constructor(sr, p = {}) { this.sr = sr; this.cap = Math.ceil(sr * 8); this.buf = [new Float32Array(this.cap), new Float32Array(this.cap)]; this.pos = 0; this.w = 0; this.read = 0; this.inStop = false; this.set({ bpm: 120, every: 4, length: 1, curve: 0.5, ...p }); }
  set(p) { Object.assign(this, p); const beat = 60 / this.bpm * this.sr; this.cycle = Math.max(256, Math.round(beat * 4 * this.every)); this.stopLen = Math.max(128, Math.min(this.cycle - 1, Math.round(beat * this.length))); }
  process(ins, outs) {
    const n = outs[0].length, C = this.cycle, Ls = this.stopLen, M = this.cap;
    for (let i = 0; i < n; i++) {
      const k = ((this.pos % C) + C) % C, start = C - Ls;
      for (let c = 0; c < outs.length; c++) this.buf[c][this.w] = (ins[c] || ins[0])[i];
      if (k >= start && this.pos >= 0) {
        if (!this.inStop) { this.inStop = true; this.read = this.w; }
        const t = (k - start) / Ls, speed = Math.pow(1 - t, 1 + this.curve * 2);
        const r = this.read, i0 = Math.floor(r), f = r - i0, a = ((i0 % M) + M) % M, b = (a + 1) % M, fade = Math.min(1, (Ls - (k - start)) / 64);
        for (let c = 0; c < outs.length; c++) outs[c][i] = (this.buf[c][a] * (1 - f) + this.buf[c][b] * f) * fade;
        this.read += speed;
      } else {
        this.inStop = false;
        const fin = k < 64 && this.pos >= 64 ? k / 64 : 1; // short fade back in on the downbeat
        for (let c = 0; c < outs.length; c++) outs[c][i] = (ins[c] || ins[0])[i] * fin;
      }
      this.w = (this.w + 1) % M; this.pos++;
    }
  }
}

/**
 * 1.6.6 Vocal Rider: slow (≈300 ms) RMS level follower that moves the gain toward `target` dBFS within ±`range` dB,
 * smoothed with `speed` ms (no pumping); below -50 dBFS (silence/breaths) the gain holds, so noise is never pulled up.
 */
export class VocalRider {
  constructor(sr, p = {}) { this.sr = sr; this.ms = 0; this.g = 1; this.set({ target: -18, range: 6, speed: 300, ...p }); }
  set(p) { Object.assign(this, p); this.cr = coef(300, this.sr); this.cg = coef(Math.max(20, this.speed), this.sr); this.gmin = dbToLin(-this.range); this.gmax = dbToLin(this.range); }
  process(ins, outs) {
    const n = outs[0].length, L = ins[0], R = ins[1] || ins[0], silence = 1e-5; // -50 dBFS power
    for (let i = 0; i < n; i++) {
      const p = 0.5 * (L[i] * L[i] + R[i] * R[i]);
      this.ms = flush(this.cr * this.ms + (1 - this.cr) * p);
      if (this.ms > silence) {
        let t = dbToLin(this.target) / Math.sqrt(this.ms); t = t < this.gmin ? this.gmin : t > this.gmax ? this.gmax : t;
        this.g = this.cg * this.g + (1 - this.cg) * t;
      }
      outs[0][i] = L[i] * this.g; if (outs[1]) outs[1][i] = R[i] * this.g;
    }
  }
}

export const FX_KINDS = { brickwall: StreamLimiter, rider: VocalRider, tapestop: TapeStop, expander: Expander, breath: BreathControl, transient: TransientShaper, dyneq: DynamicEQ, bitcrusher: Bitcrusher, revdelay: ReverseDelay, stutter: Stutter, vinyl: VinylNoise, sidechain: SidechainComp };
