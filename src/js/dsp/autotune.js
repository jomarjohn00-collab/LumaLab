// AutoTune core: YIN pitch detection on a decimated copy of the input + TD-PSOLA correction toward the nearest note
// of the chosen key/scale. Runs inside an AudioWorklet (one instance per track) and in Node unit tests.
import { yin } from './yin.js';
import { Psola } from './psola.js';
import { freqToMidi, nearestScaleNote, harmonyNote } from './scales.js';

export const AUTOTUNE_DEFAULTS = {
  key: 0,             // 0 = C … 11 = B
  scale: 'major',     // chromatic | major | minor | …
  strength: 1,        // 0..1 amount of correction
  speed: 20,          // retune time constant in ms (0 = instant/robotic)
  humanize: 0,        // 0..1: on held notes the retune slows down (up to +250 ms) so natural vibrato passes; note changes stay fast
  formant: 0,         // formant shift in semitones (-6..+6)
  shift: 0,           // fixed transpose in semitones (-12..+12)
  correct: true,      // false = pure pitch/formant shifter (no snapping)
  harmonize: false,   // true = harmony voice: detected note + shift, snapped to key/scale
  mix: 1,             // dry/wet
  threshold: 0.2,     // YIN voicing threshold
};

/** retune time constant (ms) after Humanize: unchanged for the first 80 ms of a note, then eased up by humanize × 250 ms */
export function humanizedSpeed(speed, humanize = 0, heldMs = 0) {
  if (!(humanize > 0) || heldMs <= 80) return speed;
  return speed + humanize * 250 * Math.min(1, (heldMs - 80) / 200);
}

export class AutoTuneCore {
  static instances = 0;
  constructor(sampleRate, params = {}) {
    this.sr = sampleRate;
    this.p = { ...AUTOTUNE_DEFAULTS, ...params };
    this.minFreq = 70; this.maxFreq = 1000;
    this.psola = new Psola(sampleRate, { minFreq: this.minFreq - 10 });
    // 1.6.6 (crackle fix): detection runs at ~16 kHz (decimate by D with a D-sample box filter) on a 40 ms window.
    // 1.6.5 used sr/2 and a window rounded up to 2048 samples (~85 ms): ~580k multiply-adds in ONE 128-frame audio
    // block every 10.7 ms per instance, phase-aligned across AutoPitch + harmony voices — enough to overrun the audio
    // callback on low-end phones (heard as crackle at the buffer rate). Now ~6x cheaper, and instances are staggered.
    this.decim = Math.max(2, Math.round(sampleRate / 16000));
    this.dsr = sampleRate / this.decim;
    this.detLen = Math.round(this.dsr * 0.04);
    this.det = new Float32Array(this.detLen);
    this.detWin = new Float32Array(this.detLen);
    this.detScratch = new Float32Array(this.detLen);
    this.detPos = 0; this.decimPhase = 0; this.decimAcc = 0;
    this.hop = Math.round(sampleRate * 0.0107);
    this.sinceDet = Math.round(this.hop * ((AutoTuneCore.instances++ * 0.37) % 1)); // stagger detections between instances
    this.period = 0; this.freq = 0; this.targetMidi = -1; this.detMidi = 0;
    this.curShift = 0;  // semitones currently applied by correction
    this.heldMs = 0; this.heldNote = -1; // how long the current target note has been held (humanize)
    this.dry = new Float32Array(8192); this.dryW = 0; this.dryMask = 8191;
    this.wet = new Float32Array(128);
    this.qP = new Float32Array(64); this.qR = new Float32Array(64).fill(1); this.qW = 0; this.qDelay = -1;
  }
  get latency() { return this.psola.latency; }
  setParams(p) { Object.assign(this.p, p); }

  _detect() {
    const L = this.detLen, w = this.detWin;
    for (let i = 0; i < L; i++) w[i] = this.det[(this.detPos + i) % L];
    const r = yin(w, this.dsr, { threshold: this.p.threshold, minFreq: this.minFreq, maxFreq: this.maxFreq, scratch: this.detScratch });
    this.freq = r.freq;
    this.period = r.freq > 0 ? this.sr / r.freq : 0;
  }

  process(input, output) {
    const n = input.length, p = this.p;
    // decimate by D into the detection ring (D-sample average as anti-alias)
    const DF = this.decim, inv = 1 / DF;
    for (let i = 0; i < n; i++) {
      this.decimAcc += input[i];
      if (++this.decimPhase >= DF) { this.det[this.detPos] = this.decimAcc * inv; this.detPos = (this.detPos + 1) % this.detLen; this.decimAcc = 0; this.decimPhase = 0; }
    }
    this.sinceDet += n;
    if (this.sinceDet >= this.hop) { this.sinceDet = 0; this._detect(); }

    let desired = 0;
    if (p.harmonize) {
      // Diatonic harmony voice: move the detected note by `shift` semitones, then snap to the key/scale,
      // so a "third up" is a major or minor third depending on the scale degree. Unvoiced parts keep the plain interval.
      if (this.freq > 0) { const mf = freqToMidi(this.freq); // hysteresis: while the sung note stays within 0.65 st of the last one, keep the same harmony note
        let target; if (this.targetMidi >= 0 && this.lastRoot != null && Math.abs(mf - this.lastRoot) < 0.65) target = this.targetMidi; else { target = harmonyNote(mf, p.shift, p.key, p.scale); this.lastRoot = mf; }
        this.targetMidi = target; desired = target - mf; } else { this.targetMidi = -1; this.lastRoot = null; desired = p.shift; }
    } else if (this.freq > 0 && p.correct) {
      const mf = freqToMidi(this.freq);
      this.detMidi = mf;
      let target = nearestScaleNote(mf, p.key, p.scale);
      // hysteresis: keep the previous note unless clearly closer to another one
      if (this.targetMidi >= 0 && target !== this.targetMidi && Math.abs(mf - this.targetMidi) < 0.65) target = this.targetMidi;
      this.targetMidi = target;
      desired = (target - mf) * p.strength;
    } else if (this.freq <= 0) {
      this.targetMidi = -1;
    }
    const blockMs = 1000 * n / this.sr;
    if (this.targetMidi >= 0 && this.targetMidi === this.heldNote) this.heldMs += blockMs; else { this.heldNote = this.targetMidi; this.heldMs = 0; }
    const speed = humanizedSpeed(p.speed, p.humanize, this.heldMs);
    const alpha = speed <= 0.5 ? 1 : 1 - Math.exp(-blockMs / speed);
    this.curShift += (desired - this.curShift) * alpha;
    const ratio = Math.pow(2, (this.curShift + (p.harmonize ? 0 : p.shift)) / 12);
    const formant = Math.pow(2, p.formant / 12);

    if (this.wet.length < n) this.wet = new Float32Array(n);
    const wet = this.wet.length === n ? this.wet : this.wet.subarray(0, n);
    // unvoiced segments still go through the shifter so latency stays constant
    // align pitch data with the grains PSOLA is synthesising (they lag the detector by ~latency - window/2)
    if (this.qDelay < 0) this.qDelay = Math.max(0, Math.min(63, Math.round((this.psola.latency - this.detLen * this.decim / 2) / n)));
    this.qP[this.qW & 63] = this.period; this.qR[this.qW & 63] = ratio;
    const qi = (this.qW - this.qDelay) & 63; this.qW++;
    this.psola.process(input, wet, this.qP[qi], this.qR[qi], formant);

    // latency-aligned dry signal for the mix
    const D = this.psola.latency, dm = this.dryMask;
    for (let i = 0; i < n; i++) {
      this.dry[this.dryW & dm] = input[i];
      const d = this.dry[(this.dryW - D) & dm];
      this.dryW++;
      output[i] = d + (wet[i] - d) * p.mix;
    }
  }
}
