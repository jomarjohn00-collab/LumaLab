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
/**
 * 1.7.7 Vocal Styles (studio tool row → AutoPitch / Styles): 20 one-tap tuned-vocal sounds in four categories, each with
 * its own pitch-correction character, optional in-key harmony voices and a short colour chain — all INSIDE Tune
 * (track.tune.style), never in the FX rack. The big Intensity knob is track.tune.strength: it moves the correction
 * between the style's soft and hard ends and scales the colour chain's wet amount. Essentials are the five Tune modes.
 * ring = the knob animation of the category (dots · flame · ticks · wave).
 */
export const STYLE_CATEGORIES = [
  { id: 'essentials', name: 'Essentials', ring: 'dots', color: '#3d8bff' },
  { id: 'hiphop', name: 'Hip Hop', ring: 'flame', color: '#ff3b2f' },
  { id: 'hyperpop', name: 'Hyperpop', ring: 'ticks', color: '#ff7a1a' },
  { id: 'scifi', name: 'Sci-Fi', ring: 'wave', color: '#19c6d1' },
];
const S = (id, cat, name, icon, desc, tune, color = []) => ({ id, cat, name, icon, desc, tune, color });
export const VOCAL_STYLES = [
  S('classic', 'essentials', 'Classic', 'vsClassic', 'Tight, quick retune — the signature tuned pop vocal.', null),
  S('duet', 'essentials', 'Duet', 'vsDuet', 'Tuned lead plus a second voice an octave below.', null),
  S('choir', 'essentials', 'Big Harmony', 'vsHarmony', 'Thirds, fifths and octaves stacked around your voice.', null),
  S('natural', 'essentials', 'Natural', 'vsNatural', 'Transparent correction that keeps vibrato and slides.', null),
  S('third', 'essentials', 'Third', 'vsThird', 'One in-key harmony a third above the lead.', null),
  S('modernRap', 'hiphop', 'Modern Rap', 'vsRap', 'Instant hard tune, punchy compression and a tight slap.', { speed: 3, soft: 30, flex: 0.05, softFlex: 0.3 },
    [['compressor', { threshold: -26, ratio: 5, attack: 4, makeup: 6 }], ['saturation', { drive: 0.3, mix: 0.35 }], ['slapback', { time: 0.09, mix: 0.2 }]]),
  S('stone', 'hiphop', 'Stone', 'vsStone', 'Heavy and dark: lower formant, an octave-down shadow and tape weight.', { speed: 8, soft: 45, flex: 0.1, softFlex: 0.4, formant: -2, harmony: { octaveDown: 0.4, width: 0.4 } },
    [['eq3', { low: 4, lowFreq: 150, mid: -2, midFreq: 900, high: -4, highFreq: 7000 }], ['tape', { drive: 0.45, mix: 0.6 }]]),
  S('yummy', 'hiphop', 'Yummy', 'vsYummy', 'Sweet melodic rap: soft glide, chorus sheen and a ping-pong throw.', { speed: 22, soft: 80, flex: 0.3, softFlex: 0.6, humanize: 0.3 },
    [['chorus', { mix: 0.32, depth: 0.45 }], ['exciter', { amount: 0.5, drive: 0.5 }], ['pingpong', { time: 0.25, feedback: 0.3, mix: 0.16 }]]),
  S('playCard', 'hiphop', 'Play Card', 'vsCard', 'Lo-fi phone-speaker hook with a crunchy edge and a quarter echo.', { speed: 0, soft: 25, flex: 0, softFlex: 0.2 },
    [['telephone', { drive: 0.35, mix: 0.6 }], ['bitcrusher', { bits: 12, downsample: 2, mix: 0.25 }], ['delay', { time: 0.375, feedback: 0.35, mix: 0.18 }]]),
  S('ocean', 'hiphop', 'Ocean', 'vsOcean', 'Floating, wide and wet: slow tune, flanged swell and a long hall.', { speed: 40, soft: 110, flex: 0.4, softFlex: 0.7, humanize: 0.5 },
    [['flanger', { mix: 0.3, rate: 0.15 }], ['widener', { width: 1.6, haas: 8 }], ['hallReverb', { mix: 0.32, decay: 3.6 }]]),
  S('simulacrum', 'hyperpop', 'Simulacrum', 'vsSim', 'A copy of you a fifth up: bright formant, glassy chorus.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 7, formant: 3 },
    [['chorus', { mix: 0.38, depth: 0.5 }], ['reverb', { mix: 0.25, decay: 2.4 }]]),
  S('ultrashift', 'hyperpop', 'Ultrashift', 'vsShift', 'Full octave up, chipmunk formant and a hot, wide top.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 12, formant: 4 },
    [['saturation', { drive: 0.45, mix: 0.45 }], ['widener', { width: 1.7, haas: 9 }]]),
  S('hyper', 'hyperpop', 'Hyper', 'vsHyper', 'Robotic lead with an octave-up stack and crunchy drive.', { speed: 0, soft: 15, flex: 0, softFlex: 0.15, harmony: { octaveUp: 0.6, fifthUp: 0.3, width: 1 } },
    [['distortion', { drive: 0.25, type: 'tube', output: -4, mix: 0.6 }], ['plateReverb', { mix: 0.22 }]]),
  S('bitz', 'hyperpop', 'Bitz', 'vsBitz', 'Bit-crushed digital voice with a stereo ping-pong.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 3, formant: 1 },
    [['bitcrusher', { bits: 6, downsample: 4, mix: 0.55 }], ['pingpong', { time: 0.18, feedback: 0.35, mix: 0.2 }]]),
  S('amped', 'hyperpop', 'Amped', 'vsAmped', 'Driven through an amp with a fifth above — loud and in your face.', { speed: 2, soft: 25, flex: 0, softFlex: 0.2, formant: 1, harmony: { fifthUp: 0.35, width: 0.6 } },
    [['overdrive', { drive: 0.6, mix: 0.75 }], ['plateReverb', { mix: 0.16 }]]),
  S('robot', 'scifi', 'Robot', 'vsRobot', 'Metallic robot: every note snapped, ring-modulated and flanged.', { speed: 0, soft: 0, flex: 0, softFlex: 0, formant: -1.5, scale: 'chromatic' },
    [['robot', { freq: 60, metal: 0.45, mix: 0.5 }], ['flanger', { mix: 0.3 }]]),
  S('futurescape', 'scifi', 'Futurescape', 'vsFuture', 'Phased, shadowed by an octave below and lifted by a shimmer.', { speed: 0, soft: 25, flex: 0, softFlex: 0.2, harmony: { octaveDown: 0.3, width: 0.8 } },
    [['phaser', { mix: 0.45 }], ['shimmer', { mix: 0.25 }]]),
  S('krafty', 'scifi', 'Krafty', 'vsKraft', 'Synth-pop machine voice: hard chromatic tune, high ring mod and grit.', { speed: 0, soft: 0, flex: 0, softFlex: 0, scale: 'chromatic' },
    [['robot', { freq: 110, metal: 0.7, mix: 0.7 }], ['bitcrusher', { bits: 10, downsample: 2, mix: 0.3 }]]),
  S('gorgon', 'scifi', 'Gorgon', 'vsGorgon', 'A monster a fifth down: dark formant, distortion and a cave.', { speed: 5, soft: 40, flex: 0.1, softFlex: 0.3, shift: -7, formant: -4 },
    [['distortion', { drive: 0.35, output: -4, mix: 0.55 }], ['hallReverb', { mix: 0.22 }]]),
  S('halo', 'scifi', 'Halo', 'vsHalo', 'Angelic: octave and fifth above in a shimmering space.', { speed: 4, soft: 35, flex: 0.05, softFlex: 0.3, harmony: { octaveUp: 0.5, fifthUp: 0.3, width: 1 } },
    [['shimmer', { mix: 0.35 }], ['chorus', { mix: 0.22 }]]),
];
export const STYLE_IDS = VOCAL_STYLES.map(x => x.id);
export const findTuneStyle = id => VOCAL_STYLES.find(x => x.id === id) || null;
/** the style a tune state sounds like (an Essentials style is its Tune mode) */
export const tuneStyleId = tune => (tune?.style && findTuneStyle(tune.style) ? tune.style : tune?.mode || 'classic');
/** the word under the Intensity knob */
export const intensityWord = k => (k >= 0.9 ? 'Heaviest' : k >= 0.62 ? 'Heavy' : k >= 0.35 ? 'Medium' : k > 0 ? 'Light' : 'Off');

const HARM_KEYS = ['octaveUp', 'fifthUp', 'fourthUp', 'thirdUp', 'thirdDown', 'fourthDown', 'fifthDown', 'octaveDown'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;

export function defaultTune(project = {}) {
  return { enabled: false, mode: 'classic', style: null, strength: 0.85, key: Number(project.key) || 0, scale: tunerScale(project.scale || 'major'), mask: null, detune: 0, range: 'auto' };
}

/** a sanitised copy of a tune state (unknown values fall back to defaults) */
export function normTune(t, project) {
  const d = defaultTune(project), x = { ...d, ...(t || {}) };
  x.enabled = !!x.enabled;
  x.mode = TUNE_MODE_IDS.includes(x.mode) ? x.mode : 'classic';
  x.style = x.style && findTuneStyle(x.style)?.tune ? x.style : null; // 1.7.7: a non-Essentials Vocal Style (else the mode)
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
/** the pitch-correction character of a tune state: its Vocal Style's, else its mode's */
const charOf = t => { const st = t.style && findTuneStyle(t.style); return st?.tune ? { humanize: 0, transition: 0, ...st.tune } : MODE[t.mode]; };
export function tuneParams(tune) {
  const t = normTune(tune), m = charOf(t), k = t.strength, [lo, hi] = TUNE_RANGES[t.range];
  const scale = m.scale && t.mask == null ? m.scale : t.mask != null ? 'custom' : t.scale;
  return {
    key: t.key, scale, mask: t.mask != null ? t.mask : 4095,
    strength: k <= 0 ? 0 : Math.max(0.05, lerp(0.45, 1, k)),
    speed: Math.round(lerp(m.soft, m.speed, k)), flex: +lerp(m.softFlex, m.flex, k).toFixed(3),
    humanize: m.humanize || 0, transition: m.transition || 0, formant: (m.formant || 0) * (k > 0 ? lerp(0.5, 1, k) : 0), shift: (m.shift || 0) + t.detune / 100, mix: 1, preserve: 1, vibrato: 0, lo, hi,
  };
}

/**
 * The processing Tune puts in front of the FX chain: [] when off, else the pitch corrector and (Duet / Choir / Third)
 * its harmony voices. Ids are stable per track so knob moves update the running nodes in place (no rebuild).
 */
export function tuneChain(track) {
  const tune = track?.tune; if (!tune?.enabled) return [];
  const t = normTune(tune), p = tuneParams(t), m = charOf(t), st = t.style && findTuneStyle(t.style);
  const out = [{ id: `tune_${track.id}_ap`, type: 'autotune', enabled: true, tune: true, params: p }];
  if (m.harmony) {
    const h = { lead: 1, blend: 1, inKey: 1, key: t.key, scale: t.mask != null || m.scale === 'chromatic' ? 'chromatic' : t.scale, width: 0.6 };
    for (const n of HARM_KEYS) h[n] = 0;
    Object.assign(h, m.harmony);
    if (st) for (const n of HARM_KEYS) h[n] *= lerp(0.4, 1, t.strength); // a style's voices follow Intensity
    out.push({ id: `tune_${track.id}_hm`, type: 'harmony', enabled: true, tune: true, params: h });
  }
  // 1.7.7: a Vocal Style's colour (inside Tune, not the FX rack); Intensity scales how much of it is heard
  (st?.color || []).forEach(([type, q], i) => {
    const amt = lerp(0.35, 1, t.strength), params = { ...q };
    if ('mix' in params) params.mix = +(params.mix * amt).toFixed(3);
    out.push({ id: `tune_${track.id}_c${i}`, type, enabled: true, tune: true, params });
  });
  return out;
}

/** everything a track's strip runs, in order: Tune first, then the FX rack */
export const trackChain = track => [...tuneChain(track), ...(track?.fx || [])];

/** set a Tune mode — touches track.tune only */
export function setTuneMode(track, mode, project) {
  track.tune = normTune({ ...track.tune, mode, style: null, enabled: true }, project);
  return track.tune;
}
/** 1.7.7: pick a Vocal Style — touches track.tune only (an Essentials style is its Tune mode) */
export function setTuneStyle(track, id, project) {
  const st = findTuneStyle(id); if (!st) return track.tune;
  if (!st.tune) return setTuneMode(track, st.id, project);
  track.tune = normTune({ ...track.tune, style: st.id, enabled: true }, project);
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
