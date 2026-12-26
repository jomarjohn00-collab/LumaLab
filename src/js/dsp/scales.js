// Musical scale helpers for AutoTune and the piano roll.
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SCALES = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  melodicMinor: [0, 2, 3, 5, 7, 9, 11],
  blues: [0, 3, 5, 6, 7, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
};
export const SCALE_LABELS = { chromatic: 'Chromatic', major: 'Major', minor: 'Minor', harmonicMinor: 'Harmonic minor', melodicMinor: 'Melodic minor', majorPentatonic: 'Major pentatonic', minorPentatonic: 'Minor pentatonic', blues: 'Blues', dorian: 'Dorian', mixolydian: 'Mixolydian', phrygian: 'Phrygian', lydian: 'Lydian' };
/** short label for chips: "G min", "C maj", "A Dorian" */
export const SCALE_SHORT = { chromatic: 'chrom.', major: 'maj', minor: 'min', harmonicMinor: 'harm. min', melodicMinor: 'mel. min', majorPentatonic: 'maj pent.', minorPentatonic: 'min pent.', blues: 'blues', dorian: 'Dorian', mixolydian: 'Mixolyd.', phrygian: 'Phrygian', lydian: 'Lydian' };
export const keyLabel = (key, scale) => scale === 'chromatic' ? 'Chromatic' : `${NOTE_NAMES[((key % 12) + 12) % 12]} ${SCALE_SHORT[scale] || scale}`;

/** a scale id the tuners understand (anything unknown -> chromatic) */
export const tunerScale = s => (s && Object.prototype.hasOwnProperty.call(SCALES, s) ? s : 'chromatic');

export const freqToMidi = f => 69 + 12 * Math.log2(f / 440);
export const midiToFreq = m => 440 * Math.pow(2, (m - 69) / 12);
export const midiName = m => NOTE_NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);

/** true when an integer MIDI note belongs to key/scale */
export function inScale(midi, key = 0, scale = 'chromatic') {
  const pcs = SCALES[scale] || SCALES.chromatic;
  const pc = (((Math.round(midi) - key) % 12) + 12) % 12;
  return pcs.includes(pc);
}

/** nearest integer MIDI note of the scale to a (fractional) MIDI value */
export function nearestScaleNote(midiFloat, key = 0, scale = 'chromatic') {
  const pcs = SCALES[scale] || SCALES.chromatic;
  let best = Math.round(midiFloat), bestDist = Infinity;
  const base = Math.floor(midiFloat);
  for (let m = base - 2; m <= base + 3; m++) {
    const pc = (((m - key) % 12) + 12) % 12;
    if (!pcs.includes(pc)) continue;
    const dist = Math.abs(m - midiFloat);
    if (dist < bestDist) { bestDist = dist; best = m; }
  }
  return best;
}

/** 1.7.1 custom scale: `mask` is a 12-bit set of pitch classes relative to the key (bit 0 = root). Empty mask = chromatic. */
export const maskPcs = mask => { const m = (Number(mask) | 0) & 4095, r = []; for (let i = 0; i < 12; i++) if (m & (1 << i)) r.push(i); return r.length ? r : SCALES.chromatic; };
export const pcsMask = pcs => pcs.reduce((m, pc) => m | (1 << (((pc % 12) + 12) % 12)), 0);
export function nearestMaskNote(midiFloat, key = 0, mask = 4095) {
  const pcs = maskPcs(mask); let best = Math.round(midiFloat), bestDist = Infinity; const base = Math.floor(midiFloat);
  for (let m = base - 6; m <= base + 7; m++) { const pc = (((m - key) % 12) + 12) % 12; if (!pcs.includes(pc)) continue; const d = Math.abs(m - midiFloat); if (d < bestDist) { bestDist = d; best = m; } }
  return best;
}

/**
 * Diatonic harmony: the note `semis` semitones away from `midi`, counted in scale steps
 * (a "third up" is 2 steps: a major or a minor third depending on the degree). Chromatic scales move by semitones.
 */
export function harmonyNote(midi, semis, key = 0, scale = 'major') {
  const pcs = SCALES[scale] || SCALES.chromatic; const n = pcs.length;
  if (n === 12 || !semis) return Math.round(midi) + semis;
  const root = nearestScaleNote(midi, key, scale); const rel = root - key;
  const oct = Math.floor(rel / 12), idx = pcs.indexOf(((rel % 12) + 12) % 12);
  const steps = Math.sign(semis) * Math.round(Math.abs(semis) * n / 12); const j = idx + steps;
  return key + 12 * (oct + Math.floor(j / n)) + pcs[((j % n) + n) % n];
}
