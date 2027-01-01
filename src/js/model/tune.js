// 1.7.6 LumaTune state — completely separate from the track's effects.
//   track.tune = { enabled, mode, strength, key, scale, mask, detune, range }
//   track.fx   = the effects rack (never contains the tuner)
// Signal flow per track: dry voice -> Tune (pitch correction + its own harmony voices) -> FX chain -> volume/pan -> master.
// A Tune mode only changes track.tune; it never loads an FX preset, adds or removes effects or moves an FX knob, and
// nothing in the FX rack ever writes track.tune. Duet / Choir / Third voices are made INSIDE Tune (its own harmony
// voice), not with chorus or reverb. Pure data + functions (no browser APIs): used by the graph, the UI and unit tests.
import { SCALES, maskPcs, pcsMask, tunerScale } from '../dsp/scales.js';
import { leveled, styleTrimDb } from './preset-levels.js';

export const TUNE_MODES = [
  { id: 'classic', name: 'Classic', desc: 'Tight, quick retune — the signature tuned pop vocal.' },
  { id: 'natural', name: 'Natural', desc: 'Your own voice, untouched — no pitch correction (only Classic auto-tunes).' },
  { id: 'duet', name: 'Duet', desc: 'Your lead plus a second voice an octave below (no pitch correction).' },
  { id: 'choir', name: 'Choir', desc: 'Thirds, fifths and octaves stacked around your voice (no pitch correction).' },
  { id: 'third', name: 'Third', desc: 'One in-key harmony a third above the lead (no pitch correction).' },
];
export const TUNE_MODE_IDS = TUNE_MODES.map(m => m.id);
/** the scales offered in the Tune panel */
/** 1.8.1 AutoPitch Settings → Algorithm: how Classic's pitch correction moves between notes (only Classic corrects) */
export const TUNE_ALGORITHMS = [
  { id: 'original', name: 'Original', desc: 'LumaLab Classic: quick retune that keeps a little of your natural movement.' },
  { id: 'smooth', name: 'Smooth', desc: 'Slower, glidier retune that leaves vibrato and slides — a polished, natural lead.' },
  { id: 'hard', name: 'Hard', desc: 'Instant snap to every note with no glide — the hard, robotic tuned sound.' },
];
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
// 1.7.9 Hip Hop chain parts: parametric EQ (low-cut, mud, presence, air), de-esser and the −1 dBFS safety limiter
const HH_EQ = q => ['parametric', { lowCut: 100, f1: 300, g1: -3, q1: 1.1, f2: 800, g2: 0, q2: 1, f3: 4000, g3: 3, q3: 0.9, f4: 11000, g4: 2.5, q4: 0.7, highCut: 20000, ...q }];
const HH_DE = (threshold, amount) => ['deesser', { frequency: 6500, threshold, amount }];
const HH_LIM = ['limiter', { gain: 0, ceiling: -1, release: 60 }];
// 1.8.5: the bright Hyperpop / Sci-Fi styles (voice pitched / formant-shifted up, shimmer) get a de-esser tuned higher
// (sibilance moves up with the formant) and every style ends on the same −1 dBFS limiter as the Hip Hop styles
const HI_DE = ['deesser', { frequency: 7500, threshold: -30, amount: 7 }];
/** 1.7.9: the Hip Hop styles, in the order of the panel */
export const HIPHOP_STYLE_IDS = ['modernRap', 'stone', 'yummy', 'playCard', 'ocean', 'stacked', 'adlib'];
export const VOCAL_STYLES = [
  S('classic', 'essentials', 'Classic', 'vsClassic', 'Tight, quick retune — the signature tuned pop vocal.', null),
  S('duet', 'essentials', 'Duet', 'vsDuet', 'Your lead plus a second voice an octave below.', null),
  S('choir', 'essentials', 'Big Harmony', 'vsHarmony', 'Thirds, fifths and octaves stacked around your voice.', null),
  S('natural', 'essentials', 'Natural', 'vsNatural', 'Your own voice with a light, clean polish — gentle EQ, light compression, de-ess and a small room. No pitch correction.', null,
    [HH_EQ({ lowCut: 80, f1: 280, g1: -1.5, f3: 4200, g3: 1.5, f4: 12000, g4: 1.5 }), HH_DE(-32, 5), ['compressor', { threshold: -20, ratio: 2.5, attack: 10, release: 150, knee: 10, makeup: 2.5 }],
      ['studioReverb', { mix: 0.08, decay: 0.6 }], HH_LIM]),
  S('third', 'essentials', 'Third', 'vsThird', 'One in-key harmony a third above the lead.', null),
  // 1.7.9 Hip Hop rebuilt: every style is a full, clean rap vocal chain — low-cut ~100 Hz, mud cut ~300 Hz, a 3–5 kHz
  // presence lift and air (parametric EQ), de-esser, firm compression, saturation, a short slap / plate (or its own
  // space) and a true-peak limiter at −1 dBFS last, so no style can clip or crackle. Each one has its own character.
  S('modernRap', 'hiphop', 'Modern Rap', 'vsRap', 'Upfront and punchy: presence, firm compression, grit and a tight slap.', { speed: 2, soft: 25, flex: 0.03, softFlex: 0.25 },
    [HH_EQ({ lowCut: 100, g1: -3, f3: 4000, g3: 4, g4: 3 }), HH_DE(-30, 8), ['compressor', { threshold: -24, ratio: 5, attack: 3, release: 80, knee: 6, makeup: 5 }],
      ['saturation', { autoGain: 1, drive: 0.3, mix: 0.35 }], ['slapback', { time: 0.095, tone: 5000, mix: 0.16 }], ['plateReverb', { mix: 0.08, decay: 0.9, preDelay: 0.01 }], HH_LIM]),
  S('stone', 'hiphop', 'Stone', 'vsStone', 'Heavy and dark: lower formant, an octave-down shadow, tape weight and a tight room.', { speed: 8, soft: 45, flex: 0.1, softFlex: 0.4, formant: -2, harmony: { octaveDown: 0.32, width: 0.4 } },
    [HH_EQ({ lowCut: 90, f1: 170, g1: 2.5, q1: 0.8, f2: 360, g2: -3.5, f3: 3200, g3: 2.5, g4: -1 }), HH_DE(-30, 7), ['compressor', { threshold: -24, ratio: 6, attack: 8, release: 120, knee: 6, makeup: 5 }],
      ['tape', { autoGain: 1, drive: 0.45, bump: 1.5, tone: 12000, mix: 0.55 }], ['studioReverb', { mix: 0.1, decay: 0.7 }], HH_LIM]),
  S('yummy', 'hiphop', 'Yummy', 'vsYummy', 'Sweet melodic rap: airy top, chorus sheen and a ping-pong throw.', { speed: 22, soft: 80, flex: 0.3, softFlex: 0.6, humanize: 0.3 },
    [HH_EQ({ lowCut: 110, g1: -2.5, f1: 320, f3: 3800, g3: 3, f4: 12000, g4: 4 }), HH_DE(-32, 10), ['compressor', { threshold: -22, ratio: 4, attack: 5, release: 110, knee: 8, makeup: 4 }],
      ['exciter', { amount: 0.35, freq: 6000, drive: 0.4 }], ['chorus', { mix: 0.22, depth: 0.4 }], ['pingpong', { time: 0.25, feedback: 0.28, mix: 0.13 }], ['plateReverb', { mix: 0.14, decay: 1.6 }], HH_LIM]),
  S('playCard', 'hiphop', 'Play Card', 'vsCard', 'Phone-speaker hook: narrow mids, crunch and a quarter echo.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2 },
    [HH_EQ({ lowCut: 140, g1: -2, f3: 2500, g3: 3, g4: -2 }), ['compressor', { threshold: -26, ratio: 6, attack: 2, release: 70, knee: 4, makeup: 5 }],
      ['telephone', { autoGain: 1, drive: 0.3, mix: 0.5 }], ['saturation', { autoGain: 1, drive: 0.35, mix: 0.4 }], ['delay', { time: 0.375, feedback: 0.3, mix: 0.15 }], HH_LIM]),
  S('ocean', 'hiphop', 'Ocean', 'vsOcean', 'Floating, wide and wet: doubled edges, a flanged swell and a long hall.', { speed: 40, soft: 110, flex: 0.4, softFlex: 0.7, humanize: 0.5 },
    [HH_EQ({ lowCut: 100, g1: -2, f3: 4500, g3: 2, f4: 12000, g4: 3.5 }), HH_DE(-30, 8), ['compressor', { threshold: -22, ratio: 3, attack: 10, release: 160, knee: 10, makeup: 3 }],
      ['saturation', { autoGain: 1, drive: 0.15, mix: 0.25 }], ['doubler', { amount: 0.35, spread: 1, detune: 0.35, delay: 20 }], ['flanger', { mix: 0.18, rate: 0.15 }], ['hallReverb', { mix: 0.26, decay: 3.2 }], HH_LIM]),
  S('stacked', 'hiphop', 'Stacked', 'vsStack', 'Doubled hook: a tight left / right double under the lead, glued and bright.', { speed: 6, soft: 50, flex: 0.08, softFlex: 0.35 },
    [HH_EQ({ lowCut: 100, g1: -3, f3: 3600, g3: 3.5, g4: 2.5 }), HH_DE(-30, 8), ['compressor', { threshold: -24, ratio: 4.5, attack: 4, release: 90, knee: 6, makeup: 5 }],
      ['doubler', { amount: 0.75, spread: 0.9, detune: 0.5, delay: 24 }], ['saturation', { autoGain: 1, drive: 0.2, mix: 0.3 }], ['plateReverb', { mix: 0.12, decay: 1.2 }], HH_LIM]),
  S('adlib', 'hiphop', 'Ad-Libs', 'vsAdlib', 'Ad-lib layer: thin and hyped, hard-squashed, wide, with a slap and a bouncing throw.', { speed: 3, soft: 30, flex: 0.05, softFlex: 0.3, formant: 0.5 },
    [HH_EQ({ lowCut: 180, g1: -3, f3: 3500, g3: 5, g4: 2, highCut: 14000 }), HH_DE(-28, 8), ['compressor', { threshold: -28, ratio: 8, attack: 1.5, release: 60, knee: 4, makeup: 6 }],
      ['saturation', { autoGain: 1, drive: 0.4, mix: 0.45 }], ['widener', { width: 1.4, haas: 8 }], ['slapback', { time: 0.12, tone: 4500, mix: 0.22 }], ['pingpong', { time: 0.3, feedback: 0.3, mix: 0.16 }], HH_LIM]),
  S('simulacrum', 'hyperpop', 'Simulacrum', 'vsSim', 'A copy of you a fifth up: bright formant, glassy chorus.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 7, formant: 3 },
    [HI_DE, ['chorus', { mix: 0.38, depth: 0.5 }], ['reverb', { mix: 0.25, decay: 2.4 }], HH_LIM]),
  S('ultrashift', 'hyperpop', 'Ultrashift', 'vsShift', 'Full octave up, chipmunk formant and a hot, wide top.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 12, formant: 4 },
    [HI_DE, ['saturation', { autoGain: 1, drive: 0.45, mix: 0.45 }], ['widener', { width: 1.7, haas: 9 }], HH_LIM]),
  S('hyper', 'hyperpop', 'Hyper', 'vsHyper', 'Robotic lead with an octave-up stack and crunchy drive.', { speed: 0, soft: 15, flex: 0, softFlex: 0.15, harmony: { octaveUp: 0.6, fifthUp: 0.3, width: 1 } },
    [HI_DE, ['distortion', { drive: 0.25, type: 'tube', output: -4, mix: 0.6 }], ['plateReverb', { mix: 0.22 }], HH_LIM]),
  S('bitz', 'hyperpop', 'Bitz', 'vsBitz', 'Bit-crushed digital voice with a stereo ping-pong.', { speed: 0, soft: 20, flex: 0, softFlex: 0.2, shift: 3, formant: 1 },
    [['bitcrusher', { bits: 6, downsample: 4, mix: 0.55 }], ['pingpong', { time: 0.18, feedback: 0.35, mix: 0.2 }], HH_LIM]),
  S('amped', 'hyperpop', 'Amped', 'vsAmped', 'Driven through an amp with a fifth above — loud and in your face.', { speed: 2, soft: 25, flex: 0, softFlex: 0.2, formant: 1, harmony: { fifthUp: 0.35, width: 0.6 } },
    [['overdrive', { drive: 0.6, mix: 0.75 }], ['plateReverb', { mix: 0.16 }], HH_LIM]),
  S('robot', 'scifi', 'Robot', 'vsRobot', 'Metallic robot: every note snapped, ring-modulated and flanged.', { speed: 0, soft: 0, flex: 0, softFlex: 0, formant: -1.5, scale: 'chromatic' },
    [['robot', { freq: 60, metal: 0.45, mix: 0.5 }], ['flanger', { mix: 0.3 }], HH_LIM]),
  S('futurescape', 'scifi', 'Futurescape', 'vsFuture', 'Phased, shadowed by an octave below and lifted by a shimmer.', { speed: 0, soft: 25, flex: 0, softFlex: 0.2, harmony: { octaveDown: 0.3, width: 0.8 } },
    [HI_DE, ['phaser', { mix: 0.45 }], ['shimmer', { mix: 0.25 }], HH_LIM]),
  S('krafty', 'scifi', 'Krafty', 'vsKraft', 'Synth-pop machine voice: hard chromatic tune, high ring mod and grit.', { speed: 0, soft: 0, flex: 0, softFlex: 0, scale: 'chromatic' },
    [['robot', { freq: 110, metal: 0.7, mix: 0.7 }], ['bitcrusher', { bits: 10, downsample: 2, mix: 0.3 }], HH_LIM]),
  S('gorgon', 'scifi', 'Gorgon', 'vsGorgon', 'A monster a fifth down: dark formant, distortion and a cave.', { speed: 5, soft: 40, flex: 0.1, softFlex: 0.3, shift: -7, formant: -4 },
    [['distortion', { drive: 0.35, output: -4, mix: 0.55 }], ['hallReverb', { mix: 0.22 }], HH_LIM]),
  S('halo', 'scifi', 'Halo', 'vsHalo', 'Angelic: octave and fifth above in a shimmering space.', { speed: 4, soft: 35, flex: 0.05, softFlex: 0.3, harmony: { octaveUp: 0.5, fifthUp: 0.3, width: 1 } },
    [HI_DE, ['shimmer', { mix: 0.35 }], ['chorus', { mix: 0.22 }], HH_LIM]),
];
export const STYLE_IDS = VOCAL_STYLES.map(x => x.id);
export const findTuneStyle = id => VOCAL_STYLES.find(x => x.id === id) || null;
/** the style a tune state sounds like (an Essentials style is its Tune mode) */
export const tuneStyleId = tune => (tune?.style && findTuneStyle(tune.style) ? tune.style : tune?.mode || 'classic');
/** the word under the Intensity knob */
export const intensityWord = k => (k >= 0.9 ? 'Heaviest' : k >= 0.62 ? 'Heavy' : k >= 0.35 ? 'Medium' : k > 0 ? 'Light' : 'Off');

/**
 * 1.8.0 style Intensity (1–100 %, default 70 %): how strongly a NON-correcting Vocal Style is applied (every style but
 * Classic). It is a real dry ↔ full-style scale, not just a wet knob: EQ boosts / cuts, low-cut, compression (ratio,
 * threshold, make-up), saturation drive + mix, de-esser depth, doubler / widener / chorus, reverb + delay wet, harmony
 * voices and formant all move toward neutral as it goes down — at 1 % the voice is practically dry. It never adds pitch
 * correction. Classic keeps its own correction Strength (track.tune.strength).
 */
export const STYLE_AMOUNT_DEFAULT = 0.7;
const SCALE_KEYS = new Set(['mix', 'amount', 'drive', 'depth', 'metal', 'bump', 'makeup', 'haas', 'shimmer']);
export function scaleStyleParams(type, q, k) {
  k = clamp(+k || 0, 0, 1); const p = { ...q }, r = v => Math.round(v * 10000) / 10000 + 0;
  for (const [key, v] of Object.entries(p)) {
    if (typeof v !== 'number') continue;
    if (SCALE_KEYS.has(key) || /^g\d+$/.test(key)) p[key] = r(v * k);
  }
  if (type === 'limiter') return { ...q };                         // the −1 dBFS safety limiter is never scaled
  if ('lowCut' in p) p.lowCut = r(20 + (p.lowCut - 20) * k);
  if ('highCut' in p) p.highCut = r(20000 - (20000 - p.highCut) * k);
  if (type === 'compressor') { if ('ratio' in p) p.ratio = r(1 + (p.ratio - 1) * k); if ('threshold' in p) p.threshold = r(p.threshold * k); }
  if ('width' in p && (type === 'widener' || type === 'stereo')) p.width = r(1 + (p.width - 1) * k);
  if (type === 'bitcrusher') { if ('bits' in p) p.bits = r(16 - (16 - p.bits) * k); }
  if ('feedback' in p) p.feedback = r(p.feedback * (0.5 + 0.5 * k));
  return p;
}
/** the Intensity a tune state's style plays at: Classic → its correction strength, every other style → amount */
export const styleIntensity = tune => { const t = normTune(tune); return !t.style && t.mode === 'classic' ? t.strength : t.amount; };

const HARM_KEYS = ['octaveUp', 'fifthUp', 'fourthUp', 'thirdUp', 'thirdDown', 'fourthDown', 'fifthDown', 'octaveDown'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;

export function defaultTune(project = {}) {
  return { enabled: false, mode: 'classic', style: null, strength: 0.85, amount: STYLE_AMOUNT_DEFAULT, key: Number(project.key) || 0, scale: tunerScale(project.scale || 'major'), mask: null, detune: 0, range: 'auto' };
}

/** a sanitised copy of a tune state (unknown values fall back to defaults) */
export function normTune(t, project) {
  const d = defaultTune(project), x = { ...d, ...(t || {}) };
  x.enabled = !!x.enabled;
  x.mode = TUNE_MODE_IDS.includes(x.mode) ? x.mode : 'classic';
  x.style = x.style && findTuneStyle(x.style)?.tune ? x.style : null; // 1.7.7: a non-Essentials Vocal Style (else the mode)
  x.strength = clamp(Number.isFinite(+x.strength) ? +x.strength : d.strength, 0, 1);
  x.amount = Math.round(clamp(Number.isFinite(+x.amount) && x.amount !== null ? +x.amount : STYLE_AMOUNT_DEFAULT, 0.01, 1) * 100) / 100; // 1.8.0 style Intensity 1–100 %
  x.key = ((Math.round(+x.key) || 0) % 12 + 12) % 12;
  x.scale = tunerScale(x.scale);
  x.mask = x.mask == null ? null : (Number(x.mask) | 0) & 4095;
  x.detune = clamp(Math.round(+x.detune || 0), -100, 100);
  x.range = TUNE_RANGES[x.range] ? x.range : 'auto';
  x.harmonyMix = Math.round(clamp(Number.isFinite(+x.harmonyMix) && x.harmonyMix !== null ? +x.harmonyMix : 1, 0, 1) * 100) / 100; // 1.8.1 AutoPitch Settings
  x.algorithm = TUNE_ALGORITHMS.some(a => a.id === x.algorithm) ? x.algorithm : 'original';
  x.blend = Math.round(clamp(Number.isFinite(+x.blend) && x.blend !== null ? +x.blend : 1, 0, 1) * 100) / 100; // 1.8.3 style Blend (dry ↔ wet)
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
  let speed = Math.round(lerp(m.soft, m.speed, k)), flex = +lerp(m.softFlex, m.flex, k).toFixed(3);
  if (t.algorithm === 'smooth') { speed = Math.round(speed * 2.5 + 25); flex = +Math.min(1, flex + 0.3).toFixed(3); } // 1.8.1 Algorithm
  else if (t.algorithm === 'hard') { speed = 0; flex = 0; }
  return {
    key: t.key, scale, mask: t.mask != null ? t.mask : 4095,
    strength: k <= 0 ? 0 : Math.max(0.05, lerp(0.45, 1, k)),
    speed, flex,
    humanize: m.humanize || 0, transition: m.transition || 0, formant: (m.formant || 0) * (k > 0 ? lerp(0.5, 1, k) : 0), shift: (m.shift || 0) + t.detune / 100, mix: 1, preserve: 1, vibrato: 0, lo, hi,
  };
}

/**
 * The processing Tune puts in front of the FX chain: [] when off, else the pitch corrector and (Duet / Choir / Third)
 * its harmony voices. Ids are stable per track so knob moves update the running nodes in place (no rebuild).
 */
/** 1.7.9: pitch correction (auto-tune) runs ONLY in Classic — every other mode and Vocal Style is its sound without it */
export const tuneCorrects = tune => { const t = normTune(tune); return !t.style && t.mode === 'classic'; };
export function tuneChain(track) {
  const tune = track?.tune; if (!tune?.enabled) return [];
  const t = normTune(tune), p = tuneParams(t), m = charOf(t), st = t.style ? findTuneStyle(t.style) : findTuneStyle(t.mode);
  const corrects = !t.style && t.mode === 'classic', k = corrects ? t.strength : t.amount;
  const out = [];
  if (corrects) out.push({ id: `tune_${track.id}_ap`, type: 'autotune', enabled: true, tune: true, params: p });
  else if (m.shift || m.formant || t.detune) // a style's octave / fifth / formant move is a plain pitch shift — never a correction
    out.push({ id: `tune_${track.id}_ps`, type: 'pitch', enabled: true, tune: true, params: { semitones: Math.max(-12, Math.min(12, Math.round(m.shift || 0))), fine: t.detune || 0, formant: +Math.max(-6, Math.min(6, (m.formant || 0) * (m.shift ? 1 : k))).toFixed(3), mix: 1 } });
  if (m.harmony) {
    const h = { lead: 1, blend: 1, inKey: 1, key: t.key, scale: t.mask != null || m.scale === 'chromatic' ? 'chromatic' : t.scale, width: 0.6 };
    for (const n of HARM_KEYS) h[n] = 0;
    Object.assign(h, m.harmony);
    if (!corrects) for (const n of HARM_KEYS) h[n] = +(h[n] * k).toFixed(4); // 1.8.0: harmony voices follow the style Intensity
    if (t.harmonyMix < 1) for (const n of HARM_KEYS) h[n] = +(h[n] * t.harmonyMix).toFixed(4); // 1.8.1 AutoPitch Settings → Harmony Mix
    out.push({ id: `tune_${track.id}_hm`, type: 'harmony', enabled: true, tune: true, params: h });
  }
  // a Vocal Style's own chain (inside Tune, not the FX rack), scaled by its Intensity (1.8.0: every parameter, not only wet)
  if (!corrects) (st?.color || []).forEach(([type, q], i) => out.push({ id: `tune_${track.id}_c${i}`, type, enabled: true, tune: true, params: scaleStyleParams(type, q, k) }));
  // 1.8.5 loudness match: the style's measured trim at this Intensity (model/preset-levels.js), before its limiter
  return leveled(out, styleTrimDb(st?.id || t.mode, k));
}

/**
 * 1.8.3 Vocal Styles Blend (0–100 %, default 100 %): a real dry ↔ wet mix of the selected preset — the track's own
 * voice (latency-matched) against the voice through the style. It is separate from the style Intensity (which moves
 * every parameter of the style) and never adds pitch correction. Classic (the only style that corrects pitch) always
 * plays at 100 %: mixing an untuned copy under a tuned one would just smear it. The graph applies it (audio/graph.js).
 */
export const tuneBlend = tune => { if (!tune?.enabled) return 1; const t = normTune(tune); return tuneCorrects(t) ? 1 : t.blend; };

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
