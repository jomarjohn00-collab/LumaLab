// 1.8.1 Loop Library — the catalogue (pure, unit-tested). Every loop is written from LumaLab's own song-idea generators
// (model/songstarter.js) and played by LumaLab's own instruments, so each one is generated in the PROJECT'S key, scale and
// tempo — nothing is downloaded and nothing is time-stretched. Drums are 2 bars, chords / bass / melodies 4 bars.
import { beatIdea, chordIdea, bassIdea } from './songstarter.js';
import { NOTE_NAMES } from '../dsp/scales.js';

export const LOOP_PACKS = [
  { id: 'drums', name: 'Drums', type: 'beat' },
  { id: 'bass', name: 'Bass', type: 'beat' },
  { id: 'chords', name: 'Chords', type: 'layers' },
  { id: 'melody', name: 'Melody', type: 'layers' },
];

const D = (id, name, genre) => ({ id, name, pack: 'drums', genre, kind: 'drums', bars: 2, make: () => beatIdea(genre) });
const C = (id, name, genre, instrument) => ({ id, name, pack: 'chords', genre, kind: 'notes', bars: 4, instrument, make: (key, scale) => { const c = chordIdea(key, scale, genre).pattern; return instrument ? { ...c, instrument } : c; } });
const B = (id, name, genre) => ({ id, name, pack: 'bass', genre, kind: 'notes', bars: 4, make: (key, scale) => bassIdea(chordIdea(key, scale, genre).chords, genre) });
/** arpeggio over the genre's chords: 16th-note up / down pattern through the chord tones, an octave up */
const arp = (key, scale, genre, instrument, shape) => {
  const { pattern } = chordIdea(key, scale, genre), notes = [];
  const byBar = new Map(); for (const n of pattern.notes) { const bar = Math.floor(n.step / 16); if (!byBar.has(bar)) byBar.set(bar, new Set()); byBar.get(bar).add(n.midi + 12); }
  for (const [bar, set] of byBar) {
    const tones = [...set].sort((a, b) => a - b), seq = shape === 'updown' ? [...tones, ...tones.slice(1, -1).reverse()] : [...tones, tones[0] + 12];
    for (let i = 0; i < 16; i += shape === 'eighths' ? 2 : 1) notes.push({ step: bar * 16 + i, len: shape === 'eighths' ? 2 : 1, midi: seq[(i / (shape === 'eighths' ? 2 : 1)) % seq.length], vel: i % 4 === 0 ? 0.78 : 0.6 });
  }
  return { bars: 4, steps: 64, instrument, notes };
};
const M = (id, name, genre, instrument, shape) => ({ id, name, pack: 'melody', genre, kind: 'notes', bars: 4, instrument, make: (key, scale) => arp(key, scale, genre, instrument, shape) });

export const LOOPS = [
  D('drTrap', 'Trap Bounce', 'trap'), D('drDrill', 'Drill Slide', 'drill'), D('drBoom', 'Boom Bap Dust', 'boombap'), D('drLofi', 'Lo-fi Tape', 'lofi'), D('drRnb', 'R&B Pocket', 'rnb'), D('drAfro', 'Afro Groove', 'afro'),
  B('bs808', '808 Glide', 'trap'), B('bsDrill', 'Drill 808', 'drill'), B('bsSub', 'Warm Sub', 'lofi'), B('bsAfro', 'Afro Bass', 'afro'),
  C('chPad', 'Night Pad', 'trap'), C('chLofi', 'Lo-fi Keys', 'lofi'), C('chRnb', 'Silk 7ths', 'rnb'), C('chBoom', 'Dusty Keys', 'boombap'),
  M('mlPluck', 'Pluck Arp', 'trap', 'pluck', 'up'), M('mlGlass', 'Glass Lead', 'rnb', 'lead', 'eighths'), M('mlKeys', 'Keys Ripple', 'lofi', 'keys', 'updown'),
];
export const findLoop = id => LOOPS.find(l => l.id === id) || null;

/** seconds in one loop at a tempo (4/4 bars) */
export const loopSeconds = (loop, bpm) => loop.bars * 4 * 60 / Math.max(40, Math.min(240, bpm || 100));
/** the loop's pattern in this key / scale (scale: anything minor-ish → minor, else major) */
export const loopPattern = (loop, key = 0, scale = 'minor') => loop.make(((Math.round(key) % 12) + 12) % 12, /minor/i.test(scale || '') ? 'minor' : 'major');
/** one line under its name: "2 bars · 140 BPM · A minor" */
export const loopCaption = (loop, project) => `${loop.bars} bars · ${Math.round(project?.bpm || 100)} BPM · ${loop.pack === 'drums' ? 'any key' : `${NOTE_NAMES[((project?.key ?? 0) % 12 + 12) % 12]} ${/minor/i.test(project?.scale || '') ? 'minor' : 'major'}`}`;
/** the track colour family a loop lands in (studio palette: beat amber, layers violet) */
export const loopTrackType = loop => (LOOP_PACKS.find(p => p.id === loop.pack)?.type === 'beat' ? 'beat' : 'layers');
export const LOOP_COLORS = { beat: '#F5A524', layers: '#7C6CFF' };
/** cache key for a rendered loop */
export const loopKey = (loop, project, sr) => `${loop.id}|${Math.round((project?.bpm || 100) * 100) / 100}|${loop.pack === 'drums' ? '-' : `${project?.key ?? 0}${/minor/i.test(project?.scale || '') ? 'm' : 'M'}`}|${sr}`;

/**
 * make a rendered loop seamless: everything that rings past the loop end (the tail) is added back onto the start, so the
 * loop repeats with no gap, no cut-off release and no click; then scaled to a −6 dBFS peak (mix headroom).
 * chans: Float32Array[] of length >= n; returns new Float32Array[] of exactly n samples.
 */
export function wrapLoop(chans, n, targetPeak = 0.5) {
  const out = chans.map(c => { const o = new Float32Array(n); o.set(c.subarray(0, n)); for (let i = n; i < c.length; i++) o[(i - n) % n] += c[i]; return o; });
  let pk = 0; for (const o of out) for (let i = 0; i < n; i++) { const v = Math.abs(o[i]); if (v > pk) pk = v; }
  if (pk > 1e-6) { const g = targetPeak / pk; for (const o of out) for (let i = 0; i < n; i++) o[i] *= g; }
  return out;
}
