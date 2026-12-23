// Musical time helpers + drum/synth pattern -> event lists (pure, shared by live playback, offline render and tests).
export const secPerBeat = bpm => 60 / bpm;
export const secPerBar = (bpm, beatsPerBar = 4, beatUnit = 4) => (60 / bpm) * beatsPerBar * (4 / beatUnit);
export const stepSec = (bpm, stepsPerBeat = 4) => 60 / bpm / stepsPerBeat;

/** snap a time to the grid (division = steps per beat, e.g. 4 = 1/16 notes) */
export function snapTime(t, bpm, division = 4) {
  const g = stepSec(bpm, division);
  return Math.max(0, Math.round(t / g) * g);
}

export const DRUM_ROWS = [
  { id: 'kick', name: 'Kick' }, { id: 'snare', name: 'Snare' }, { id: 'clap', name: 'Clap' }, { id: 'chh', name: 'Closed hat' },
  { id: 'ohh', name: 'Open hat' }, { id: 'tom', name: 'Tom' }, { id: 'rim', name: 'Rim' }, { id: 'perc', name: 'Perc' },
];

/** empty drum pattern: bars x 16 steps; cell value 0 = off, 1 = on, 2 = accent */
export function emptyDrumPattern(bars = 1) {
  const rows = {}; for (const r of DRUM_ROWS) rows[r.id] = new Array(16 * bars).fill(0);
  return { bars, steps: 16 * bars, swing: 0, rows, kit: 'lumalab808' };
}

export function defaultBeat() {
  const p = emptyDrumPattern(1);
  [0, 8, 10].forEach(i => (p.rows.kick[i] = 1));
  [4, 12].forEach(i => (p.rows.snare[i] = 1));
  for (let i = 0; i < 16; i += 2) p.rows.chh[i] = i % 4 === 0 ? 2 : 1;
  p.rows.ohh[14] = 1;
  return p;
}

/** -> [{time, row, vel}] times in seconds from pattern start; swing delays odd 16ths by swing*step/2 */
export function drumEvents(pattern, bpm) {
  const st = stepSec(bpm, 4), ev = [];
  for (const [row, cells] of Object.entries(pattern.rows)) {
    for (let i = 0; i < pattern.steps; i++) {
      const v = cells[i]; if (!v) continue;
      const swing = i % 2 === 1 ? (pattern.swing || 0) * st * 0.5 : 0;
      ev.push({ time: i * st + swing, row, vel: v === 2 ? 1 : 0.72 });
    }
  }
  return ev.sort((a, b) => a.time - b.time);
}

export const drumPatternLength = (pattern, bpm) => pattern.steps * stepSec(bpm, 4);

/** synth/bass clip: notes [{step, len (steps), midi, vel}] at 16th resolution */
export function emptyNotePattern(bars = 2, instrument = 'lead') { return { bars, steps: 16 * bars, instrument, notes: [] }; }
export function noteEvents(pattern, bpm) {
  const st = stepSec(bpm, 4);
  return pattern.notes.filter(n => n.step < pattern.steps).map(n => ({ time: n.step * st, dur: Math.max(1, n.len) * st, midi: n.midi, vel: n.vel ?? 0.8 })).sort((a, b) => a.time - b.time);
}
export const notePatternLength = (pattern, bpm) => pattern.steps * stepSec(bpm, 4);

/** metronome click times between [from, to) for given bpm/signature; returns [{time, accent}] */
export function metronomeTicks(from, to, bpm, beatsPerBar = 4, beatUnit = 4) {
  const beat = (60 / bpm) * (4 / beatUnit), ticks = [];
  let k = Math.ceil(from / beat - 1e-9);
  for (let t = k * beat; t < to - 1e-9; t = (++k) * beat) ticks.push({ time: t, accent: k % beatsPerBar === 0 });
  return ticks;
}
