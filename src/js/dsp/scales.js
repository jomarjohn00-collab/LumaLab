// Musical scale helpers for AutoTune and the piano roll.
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SCALES = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
};
export const SCALE_LABELS = { chromatic: 'Chromatic', major: 'Major', minor: 'Minor', majorPentatonic: 'Major pentatonic', minorPentatonic: 'Minor pentatonic', harmonicMinor: 'Harmonic minor' };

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
