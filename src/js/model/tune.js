// 1.7.6 LumaTune state — completely separate from the track's effects.
//   track.tune = { enabled, mode, strength, key, scale, mask, detune, range }
//   track.fx   = the effects rack (never contains the tuner)
// Signal flow per track: dry voice -> Tune (pitch correction + its own harmony voices) -> FX chain -> volume/pan -> master.
// A Tune mode only changes track.tune; it never loads an FX preset, adds or removes effects or moves an FX knob, and
// nothing in the FX rack ever writes track.tune. Duet / Choir / Third voices are made INSIDE Tune (its own harmony
// voice), not with chorus or reverb. Pure data + functions (no browser APIs): used by the graph, the UI and unit tests.
import { SCALES, maskPcs, pcsMask, tunerScale } from '../dsp/scales.js';

export const TUNE_MODES = [
  { id: 'classic', name: 'Classic', desc: 'Tight, quick retune — the signature tuned pop vocal.' },
  { id: 'natural', name: 'Natural', desc: 'Transparent correction that keeps vibrato and slides.' },
  { id: 'duet', name: 'Duet', desc: 'Tuned lead plus a second voice an octave below.' },
  { id: 'choir', name: 'Choir', desc: 'Thirds, fifths and octaves stacked around your voice.' },
  { id: 'third', name: 'Third', desc: 'One in-key harmony a third above the lead.' },
];
export const TUNE_MODE_IDS = TUNE_MODES.map(m => m.id);
/** the scales offered in the Tune panel */
export const TUNE_SCALES = [['major', 'Major'], ['minor', 'Minor'], ['majorPentatonic', 'Major pentatonic'], ['minorPentatonic', 'Minor pentatonic'], ['chromatic', 'Chromatic']];
/** voice range -> pitch-detection window (Hz) */
export const TUNE_RANGES = { auto: [70, 1000], low: [70, 420], mid: [110, 700], high: [180, 1100] };

// pitch-correction character at full strength (hard) and at the lowest strength (soft)
const MODE = {
  classic: { speed: 6, soft: 60, flex: 0.05, softFlex: 0.4, humanize: 0, transition: 0 },
  natural: { speed: 85, soft: 160, flex: 0.6, softFlex: 0.9, humanize: 0.7, transition: 60 },
  duet: { speed: 25, soft: 90, flex: 0.2, softFlex: 0.5, humanize: 0, transition: 0, harmony: { octaveDown: 0.6, width: 0.8 } },
  choir: { speed: 18, soft: 80, flex: 0.1, softFlex: 0.4, humanize: 0, transition: 0, harmony: { thirdUp: 0.45, fifthUp: 0.35, fourthDown: 0.3, octaveUp: 0.15, width: 1 } },
  third: { speed: 25, soft: 90, flex: 0.15, softFlex: 0.5, humanize: 0, transition: 0, harmony: { thirdUp: 0.6, width: 0.6 } },
};
const HARM_KEYS = ['octaveUp', 'fifthUp', 'fourthUp', 'thirdUp', 'thirdDown', 'fourthDown', 'fifthDown', 'octaveDown'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;

export function defaultTune(project = {}) {
  return { enabled: false, mode: 'classic', strength: 0.85, key: Number(project.key) || 0, scale: tunerScale(project.scale || 'major'), mask: null, detune: 0, range: 'auto' };
}

/** a sanitised copy of a tune state (unknown values fall back to defaults) */
export function normTune(t, project) {
  const d = defaultTune(project), x = { ...d, ...(t || {}) };
  x.enabled = !!x.enabled;
  x.mode = TUNE_MODE_IDS.includes(x.mode) ? x.mode : 'classic';
  x.strength = clamp(Number.isFinite(+x.strength) ? +x.strength : d.strength, 0, 1);
  x.key = ((Math.round(+x.key) || 0) % 12 + 12) % 12;
  x.scale = tunerScale(x.scale);
  x.mask = x.mask == null ? null : (Number(x.mask) | 0) & 4095;
  x.detune = clamp(Math.round(+x.detune || 0), -100, 100);
  x.range = TUNE_RANGES[x.range] ? x.range : 'auto';
  return x;
}

/** the 12 lit pitch classes (absolute, 0 = C) of a tune state: the custom mask when set, else the key's scale */
export function tuneNotes(tune) {
  const t = tune || {}, key = Number(t.key) || 0;
  const rel = t.mask != null ? maskPcs(t.mask) : (SCALES[tunerScale(t.scale)] || SCALES.chromatic);
  return [...new Set(rel.map(pc => (pc + key) % 12))].sort((a, b) => a - b);
}
/** toggle one absolute pitch class on the 12-note keyboard (turns the scale into a custom set) */
export function toggleTuneNote(tune, pc) {
  const key = Number(tune.key) || 0, rel = ((pc - key) % 12 + 12) % 12;
  const cur = new Set(tuneNotes(tune).map(p => ((p - key) % 12 + 12) % 12));
  if (cur.has(rel)) { if (cur.size > 1) cur.delete(rel); } else cur.add(rel);
  tune.mask = pcsMask([...cur]);
  return tune;
}

/** the AutoPitch engine parameters for a tune state */
export function tuneParams(tune) {
  const t = normTune(tune), m = MODE[t.mode], k = t.strength, [lo, hi] = TUNE_RANGES[t.range];
  return {
    key: t.key, scale: t.mask != null ? 'custom' : t.scale, mask: t.mask != null ? t.mask : 4095,
    strength: k <= 0 ? 0 : Math.max(0.05, lerp(0.45, 1, k)),
    speed: Math.round(lerp(m.soft, m.speed, k)), flex: +lerp(m.softFlex, m.flex, k).toFixed(3),
    humanize: m.humanize, transition: m.transition, formant: 0, shift: t.detune / 100, mix: 1, preserve: 1, vibrato: 0, lo, hi,
  };
}

/**
 * The processing Tune puts in front of the FX chain: [] when off, else the pitch corrector and (Duet / Choir / Third)
 * its harmony voices. Ids are stable per track so knob moves update the running nodes in place (no rebuild).
 */
export function tuneChain(track) {
  const tune = track?.tune; if (!tune?.enabled) return [];
  const t = normTune(tune), p = tuneParams(t), m = MODE[t.mode];
  const out = [{ id: `tune_${track.id}_ap`, type: 'autotune', enabled: true, tune: true, params: p }];
  if (m.harmony) {
    const h = { lead: 1, blend: 1, inKey: 1, key: t.key, scale: t.mask != null ? 'chromatic' : t.scale, width: 0.6 };
    for (const n of HARM_KEYS) h[n] = 0;
    Object.assign(h, m.harmony);
    out.push({ id: `tune_${track.id}_hm`, type: 'harmony', enabled: true, tune: true, params: h });
  }
  return out;
}

/** everything a track's strip runs, in order: Tune first, then the FX rack */
export const trackChain = track => [...tuneChain(track), ...(track?.fx || [])];

/** set a Tune mode — touches track.tune only */
export function setTuneMode(track, mode, project) {
  track.tune = normTune({ ...track.tune, mode, enabled: true }, project);
  return track.tune;
}

/**
 * Keep Tune out of the FX rack. Projects from 1.7.5 and older stored AutoPitch as an effect: the first one found is
 * turned into track.tune (when the track has no tune state yet) and removed from track.fx. Returns true when it changed.
 */
export function separateTune(project) {
  let changedAny = false;
  for (const t of project?.tracks || []) {
    if (!Array.isArray(t.fx)) t.fx = [];
    const idx = t.fx.findIndex(f => f?.type === 'autotune');
    if (!t.tune) {
      const f = idx >= 0 ? t.fx[idx] : null, q = f?.params || {};
      t.tune = normTune(f ? { enabled: f.enabled !== false, mode: (q.speed ?? 25) > 70 ? 'natural' : 'classic', strength: q.strength ?? 0.85, key: q.key, scale: q.scale === 'custom' ? 'chromatic' : q.scale, mask: q.scale === 'custom' ? q.mask : null, detune: Math.round(((q.shift || 0) % 1) * 100) } : null, project);
      changedAny = true;
    }
    if (idx >= 0) { t.fx = t.fx.filter(f => f?.type !== 'autotune'); changedAny = true; }
  }
  return changedAny;
}
