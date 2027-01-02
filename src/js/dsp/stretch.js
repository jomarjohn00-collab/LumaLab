// 1.8.5 Audio Stretch engine: change the speed (0.25×–2×) without changing the pitch, and the pitch (−12…+12 semitones)
// without changing the tempo — the same code runs live (AudioWorklet, audio/stretch-worklet.js) and offline (export).
//
// How it works — a phase vocoder with identity phase locking (Laroche & Dolson 1999) that reads a random-access
// source, followed by a windowed-sinc resampler:
//   • pitch ratio r = 2^(semitones/12). The vocoder time-stretches by r / speed (synthesis hop Hs fixed at N/4,
//     analysis hop Ha = Hs · speed / r), then the resampler reads that signal r samples per output sample:
//     length × 1/speed, pitch × r, formant-free but transient-smooth.
//   • phase locking: only spectral peaks get their phase propagated from the measured instantaneous frequency; every
//     other bin keeps its phase offset to the peak that owns it — no "phasiness", tones stay pure.
//   • stereo: the phase rotation is computed once on the mid spectrum and applied to every channel, so the stereo image
//     and the inter-channel phase stay exactly as recorded (no smearing).
//   • jumps (seek, A/B loop wrap) reset the phases to the analysis phases; the window overlap crossfades old → new.
//   • a seek starts the analysis 3 hops early so the first output sample already has the full overlap (no fade-in dip)
//     and maps exactly to the requested source position.
// Pure JS, no allocation in the steady state; Node, Web Workers and AudioWorklets.
import { FFT } from './fft.js';

export const SPEED_MIN = 0.25, SPEED_MAX = 2, SPEED_STEP = 0.05;
export const SEMI_MIN = -12, SEMI_MAX = 12, SEMI_STEP = 0.5;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** snap to the UI grid: speed 0.05 steps, pitch 0.5 semitone steps */
export const snapSpeed = v => clamp(Math.round(Math.round((Number.isFinite(+v) ? +v : 1) / SPEED_STEP) * SPEED_STEP * 100) / 100, SPEED_MIN, SPEED_MAX);
export const snapSemis = v => clamp(Math.round((Number.isFinite(+v) ? +v : 0) / SEMI_STEP) * SEMI_STEP, SEMI_MIN, SEMI_MAX);
export const fmtSpeed = v => `${snapSpeed(v).toFixed(2)}x`;
export const fmtSemis = v => { const s = snapSemis(v); return `${s > 0 ? '+' : s < 0 ? '−' : ''}${Math.abs(s).toFixed(2)} st`; };

// windowed-sinc table: sinc(u) · Blackman(u / Z), u ∈ [0, Z], RES points per zero crossing
const Z = 12, RES = 256;
const SINC = (() => {
  const t = new Float32Array(Z * RES + 2);
  for (let i = 0; i < t.length; i++) {
    const u = i / RES; if (u >= Z) { t[i] = 0; continue; }
    const s = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u), x = 0.5 + 0.5 * (u / Z);
    t[i] = s * (0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x));
  }
  return t;
})();
const kern = u => { u = Math.abs(u) * RES; const i = u | 0; if (i >= Z * RES) return 0; const f = u - i; return SINC[i] + (SINC[i + 1] - SINC[i]) * f; };
const TWO_PI = 2 * Math.PI;
const princ = x => x - TWO_PI * Math.round(x / TWO_PI);

export class Stretcher {
  /**
   * @param {number} sampleRate
   * @param {{channels?: number, fftSize?: number}} o  fftSize defaults to 2048 at 44.1/48 kHz (4096 above 64 kHz)
   */
  constructor(sampleRate, { channels = 2, fftSize } = {}) {
    this.sr = sampleRate;
    const N = this.N = fftSize || (sampleRate > 64000 ? 4096 : 2048);
    this.C = channels; this.Hs = N >> 2;
    this.fft = new FFT(N);
    this.win = new Float32Array(N); for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / N);
    this.norm = 1 / (N * 1.5); // unscaled inverse FFT (÷N) · Hann² overlap at hop N/4 sums to 1.5
    const H = (N >> 1) + 1;
    this.re = Array.from({ length: channels }, () => new Float64Array(N));
    this.im = Array.from({ length: channels }, () => new Float64Array(N));
    this.mag = new Float64Array(H); this.phi = new Float64Array(H); this.prevPhi = new Float64Array(H);
    this.theta = new Float64Array(H); this.prevTheta = new Float64Array(H); this.adv = new Float64Array(H);
    this.peaks = new Int32Array(H); this.owner = new Int32Array(H);
    this.ola = Array.from({ length: channels }, () => new Float32Array(N));
    this.cap = 1 << 15; // intermediate (vocoder output) buffer
    this.ib = Array.from({ length: channels }, () => new Float32Array(this.cap));
    this.chunks = []; // { at: global intermediate index, src: source position, slope }
    this.src = null; this.len = 0;
    this.speed = 1; this.semis = 0; this.r = 1;
    this.loopA = -1; this.loopB = -1;
    this.seek(0);
  }

  /** @param {Float32Array[]} chans  the source (any length; a mono source plays on every output channel) */
  setSource(chans) { this.src = chans; this.len = chans?.[0]?.length || 0; this.seek(0); }
  setParams({ speed, semis } = {}) {
    if (speed != null && Number.isFinite(+speed)) this.speed = clamp(+speed, SPEED_MIN, SPEED_MAX);
    if (semis != null && Number.isFinite(+semis)) { this.semis = clamp(+semis, SEMI_MIN, SEMI_MAX); this.r = Math.pow(2, this.semis / 12); }
  }
  /** A/B loop in source samples (a < b); pass null to clear */
  setLoop(a, b) { if (a == null || b == null || !(b - a > this.N / 2)) { this.loopA = this.loopB = -1; return; } this.loopA = Math.max(0, a); this.loopB = Math.min(this.len, b); }
  get Ha() { return this.Hs * this.speed / this.r; }

  /** jump to a source position (samples). The first sample rendered after this is exactly that position. */
  seek(srcPos) {
    const N = this.N;
    this.pos = srcPos - N / 2 - 3 * this.Ha; this.reset = true; this.prevA = 0;
    for (let c = 0; c < this.C; c++) { this.ola[c].fill(0); this.ib[c].fill(0); }
    this.ibBase = 0; this.ibLen = 0; this.written = 0; this.rd = N / 2 + 3 * this.Hs;
    this.chunks.length = 0; this.ended = false;
  }

  /** the source position (samples) of the next output sample */
  get position() {
    const g = this.rd, ch = this.chunks;
    for (let i = ch.length - 1; i >= 0; i--) if (ch[i].at <= g) return ch[i].src + (g - ch[i].at) * ch[i].slope;
    if (ch.length) return ch[0].src - (ch[0].at - g) * ch[0].slope;
    // nothing rendered yet: the next frame (window start this.pos) lands at intermediate ibBase + ibLen
    return this.pos + this.N / 2 + (g - (this.ibBase + this.ibLen) - this.N / 2) * (this.speed / this.r);
  }

  /** one analysis/synthesis frame → Hs finished samples appended to the intermediate buffer */
  _frame() {
    const N = this.N, H = N >> 1, C = this.C, w = this.win, src = this.src, len = this.len, Hs = this.Hs;
    const a = Math.round(this.pos);
    const ha = a - this.prevA;
    const reset = this.reset || ha <= 0 || ha > N;
    // analysis
    for (let c = 0; c < C; c++) {
      const re = this.re[c], im = this.im[c], x = src ? src[Math.min(c, src.length - 1)] : null;
      if (!x) { re.fill(0); im.fill(0); continue; }
      for (let i = 0; i < N; i++) { const j = a + i; re[i] = j >= 0 && j < len ? x[j] * w[i] : 0; im[i] = 0; }
      this.fft.transform(re, im);
    }
    const mag = this.mag, phi = this.phi, prevPhi = this.prevPhi, theta = this.theta, prevTheta = this.prevTheta, adv = this.adv;
    for (let k = 0; k <= H; k++) {
      let mr = 0, mi = 0; for (let c = 0; c < C; c++) { mr += this.re[c][k]; mi += this.im[c][k]; }
      mag[k] = Math.hypot(mr, mi); phi[k] = Math.atan2(mi, mr);
    }
    if (reset) theta.set(phi);
    else {
      // instantaneous frequency of every bin, advanced by the synthesis hop
      for (let k = 0; k <= H; k++) {
        const om = TWO_PI * k / N, d = princ(phi[k] - prevPhi[k] - om * ha);
        adv[k] = (om + d / ha) * Hs;
      }
      // identity phase locking: peaks propagate, the bins around a peak keep their phase relation to it
      let np = 0; const pk = this.peaks;
      for (let k = 2; k <= H - 2; k++) { const m = mag[k]; if (m > mag[k - 1] && m >= mag[k + 1] && m > mag[k - 2] && m >= mag[k + 2] && m > 1e-9) pk[np++] = k; }
      if (!np) for (let k = 0; k <= H; k++) theta[k] = prevTheta[k] + adv[k];
      else {
        for (let i = 0; i < np; i++) { const p = pk[i]; theta[p] = prevTheta[p] + adv[p]; }
        let i = 0;
        for (let k = 0; k <= H; k++) {
          while (i < np - 1 && k > ((pk[i] + pk[i + 1]) >> 1)) i++;
          const p = pk[i]; if (k !== p) theta[k] = theta[p] + (phi[k] - phi[p]);
        }
      }
    }
    // rotate every channel by (theta − phi), inverse FFT, window, overlap-add
    const nr = this.norm;
    for (let c = 0; c < C; c++) {
      const re = this.re[c], im = this.im[c], o = this.ola[c];
      for (let k = 0; k <= H; k++) {
        const d = theta[k] - phi[k], cs = Math.cos(d), sn = Math.sin(d), xr = re[k], xi = im[k];
        re[k] = xr * cs - xi * sn; im[k] = xr * sn + xi * cs;
        if (k > 0 && k < H) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      }
      im[0] = 0; im[H] = 0;
      this.fft.transform(re, im, true);
      for (let i = 0; i < N; i++) o[i] += re[i] * w[i] * nr;
    }
    prevPhi.set(phi); prevTheta.set(theta); this.prevA = a; this.reset = false;
    // the first Hs samples of the overlap-add are complete
    this._room(Hs);
    const at = this.ibBase + this.ibLen, slope = this.speed / this.r;
    for (let c = 0; c < C; c++) {
      const o = this.ola[c], ib = this.ib[c];
      for (let i = 0; i < Hs; i++) { const v = o[i]; ib[this.ibLen + i] = v === v ? v : 0; } // NaN guard
      o.copyWithin(0, Hs); o.fill(0, N - Hs);
    }
    this.ibLen += Hs;
    // mapping intermediate index → source position: this frame's window occupies intermediate [at, at + N), so its
    // centre at + N/2 holds source a + N/2; around it the source advances `slope` samples per intermediate sample.
    this.chunks.push({ at, src: a + N / 2 - (this._ctr(at) - at) * slope, slope });
    if (this.chunks.length > 64) this.chunks.splice(0, this.chunks.length - 64);
    this.written += Hs;
    // next analysis position (+ A/B loop wrap → phase reset, the window overlap crossfades the join)
    this.pos += this.Ha;
    if (this.loopB > 0 && this.pos + N / 2 >= this.loopB) { this.pos = this.loopA - N / 2 + (this.pos + N / 2 - this.loopB); this.reset = true; }
  }
  // the intermediate index that holds the centre of the frame whose chunk starts at `at`
  _ctr(at) { return at + this.N / 2; }

  _room(n) {
    if (this.ibLen + n <= this.cap) return;
    const keep = Math.max(0, Math.floor(this.rd - this.ibBase) - 64), drop = Math.min(keep, this.ibLen);
    for (let c = 0; c < this.C; c++) this.ib[c].copyWithin(0, drop, this.ibLen);
    this.ibBase += drop; this.ibLen -= drop;
    if (this.ibLen + n > this.cap) { // grow (only when the reader is far behind — never in the live steady state)
      this.cap *= 2; this.ib = this.ib.map(b => { const x = new Float32Array(this.cap); x.set(b); return x; });
    }
  }

  /**
   * Render `n` output samples into `out` (array of Float32Array, one per output channel) starting at `off`.
   * Past the end of the source (no loop) it writes silence and sets `ended`.
   */
  render(out, n, off = 0) {
    const C = this.C, OC = out.length;
    if (!this.src || !this.len) { for (let c = 0; c < OC; c++) out[c].fill(0, off, off + n); return; }
    const r = this.r, fc = r > 1 ? 0.97 / r : 0.97, span = Z / fc;
    for (let i = 0; i < n; i++) {
      const need = Math.floor(this.rd + span) + 2;
      while (this.ibBase + this.ibLen < need) this._frame();
      const t = this.rd - this.ibBase;
      if (r === 1 && t === Math.floor(t)) { for (let c = 0; c < OC; c++) out[c][off + i] = this.ib[Math.min(c, C - 1)][t]; }
      else {
        const j0 = Math.max(0, Math.ceil(t - span)), j1 = Math.min(this.ibLen - 1, Math.floor(t + span));
        for (let c = 0; c < OC; c++) {
          const ib = this.ib[Math.min(c, C - 1)]; let s = 0;
          for (let j = j0; j <= j1; j++) s += ib[j] * kern(fc * (j - t));
          out[c][off + i] = s * fc;
        }
      }
      this.rd += r;
    }
    if (this.loopB < 0 && this.position >= this.len) this.ended = true;
  }
}

/**
 * Offline render (export, tests): the same engine as the live player.
 * @param {Float32Array[]} chans source channels
 * @param {number} sr
 * @param {{speed?: number, semis?: number, start?: number, end?: number, fftSize?: number}} o  start/end in seconds
 * @returns {Float32Array[]} round((end − start) · sr / speed) samples per channel
 */
export function stretchOffline(chans, sr, { speed = 1, semis = 0, start = 0, end, fftSize } = {}) {
  const len = chans[0].length, s0 = clamp(Math.round(start * sr), 0, len), s1 = clamp(Math.round((end ?? len / sr) * sr), s0, len);
  const st = new Stretcher(sr, { channels: chans.length, fftSize });
  st.setSource(chans.map(c => (s0 === 0 && s1 === len ? c : c.subarray(s0, s1))));
  st.setParams({ speed, semis });
  st.seek(0);
  const n = Math.round((s1 - s0) / st.speed), out = chans.map(() => new Float32Array(n));
  for (let o = 0; o < n; o += 4096) st.render(out, Math.min(4096, n - o), o);
  // 3 ms fades at both ends so an exported excerpt never starts or stops with a click
  const f = Math.min(Math.round(sr * 0.003), n >> 1);
  for (const x of out) for (let i = 0; i < f; i++) { const g = i / f; x[i] *= g; x[n - 1 - i] *= g; }
  return out;
}

/** note name of a frequency (A4 = 440) → { name, midi, cents } or null */
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteOf(freq) {
  if (!(freq > 0) || !Number.isFinite(freq)) return null;
  const m = 69 + 12 * Math.log2(freq / 440), midi = Math.round(m);
  return { midi, name: NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1), cents: Math.round((m - midi) * 100) };
}
