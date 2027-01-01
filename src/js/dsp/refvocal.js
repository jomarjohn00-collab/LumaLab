// 1.8.5 reference vocal for loudness-matching and the FX audio tests (pure; browser + Node). 4.2 s of a synthetic
// sung line that behaves like a close-miked voice where it matters for effects: four sung notes (A3 C4 E4 D4) with
// vowel formants, natural vibrato and a slightly sharp start (something for the tuner to correct), soft attacks,
// breath, and bright "s" sibilants between the notes (what a de-esser has to catch). Normalised to −18 LUFS, peak
// well under 0 dBFS — the level a well-recorded vocal sits at before any processing.
import { integratedLoudness } from './loudness.js';

export const REF_SECONDS = 4.2;
export const REF_LUFS = -18;
export const REF_NOTES = [[0.10, 0.80, 220.0, 'a'], [1.10, 0.80, 261.63, 'e'], [2.10, 0.80, 329.63, 'o'], [3.10, 0.90, 293.66, 'a']];
const VOWELS = { a: [[730, 90, 1], [1090, 110, 0.5], [2440, 160, 0.25], [3400, 250, 0.08]], e: [[530, 80, 1], [1840, 120, 0.45], [2480, 160, 0.3], [3500, 250, 0.08]], o: [[570, 80, 1], [840, 100, 0.55], [2410, 160, 0.18], [3300, 250, 0.06]] };
const env = (f, v) => { let a = 0.02; for (const [fc, bw, g] of VOWELS[v]) a += g / (1 + ((f - fc) / bw) ** 2); return a; };

export function refVocal(sr, { lufs = REF_LUFS, seconds = REF_SECONDS, seed = 11, detune = 0 } = {}) {
  const dk = Math.pow(2, detune / 1200); // sing every note `detune` cents off (AutoPitch tests)
  const n = Math.round(seconds * sr), x = new Float32Array(n);
  let s = seed >>> 0; const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296) * 2 - 1;
  for (const [t0, d, f0, v] of REF_NOTES) {
    const a = Math.round(t0 * sr), m = Math.round(d * sr), K = Math.floor((sr / 2.3) / f0);
    const amps = Array.from({ length: K }, (_, k) => env((k + 1) * f0, v) / Math.pow(k + 1, 0.35));
    let ph = 0;
    for (let i = 0; i < m && a + i < n; i++) {
      const t = i / sr, sharp = 1 + 0.009 * Math.exp(-t / 0.12), vib = 1 + 0.006 * Math.min(1, Math.max(0, (t - 0.18) / 0.15)) * Math.sin(2 * Math.PI * 5.5 * t);
      ph += 2 * Math.PI * f0 * dk * sharp * vib / sr;
      let y = 0; for (let k = 0; k < K; k++) y += amps[k] * Math.sin((k + 1) * ph);
      const e = Math.min(1, t / 0.04) * Math.min(1, (d - t) / 0.08) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 1.1 * t));
      x[a + i] += y * e + 0.012 * rnd() * e; // breath in the tone
    }
  }
  // sibilants ("s") before notes 2–4: bright noise, 4.5–10 kHz
  let h1 = 0, h2 = 0, p1 = 0;
  for (const t0 of [0.93, 1.93, 2.93]) {
    const a = Math.round(t0 * sr), m = Math.round(0.13 * sr);
    for (let i = 0; i < m && a + i < n; i++) { const w = rnd(); h1 = 0.55 * (h1 + w - p1); p1 = w; h2 = 0.5 * h2 + 0.5 * h1; const e = Math.sin(Math.PI * i / m); x[a + i] += (h1 - 0.6 * h2) * 0.9 * e; }
  }
  for (let i = 0; i < n; i++) x[i] += 0.0015 * rnd(); // room / mic noise floor (about −56 dBFS)
  const L = integratedLoudness([x, x], sr), k = Math.pow(10, (lufs - L) / 20);
  for (let i = 0; i < n; i++) x[i] *= k;
  return x;
}
