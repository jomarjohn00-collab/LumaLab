// 1.7.3 Voice presets (studio tool row → Auto Tune): Vocal presets in categories. Each preset is ONE
// distinct, real processing chain: its own pitch-correction character (strength, retune speed, Flex Tune, humanize,
// transition, formant, transpose, optional scale override) followed by its own tone / dynamics / colour / space
// effects. The big "Pitch Correction Intensity" knob moves the correction between the preset's light and heavy ends
// (strength, retune speed and Flex Tune together), so "Hard" presets turn robotic while "Natural" ones stay subtle.
// Pure data + functions (no browser APIs): used by ui/autopitch.js, the unit tests and the live monitor.
import { newFx, defaultParams } from './effects-def.js';
import { tunerScale } from '../dsp/scales.js';
import { leveled, presetTrimDb } from './preset-levels.js';

/**
 * tune: pitch-correction character at FULL intensity.
 *   strength 0..1 · speed ms (0 = instant) · flex 0..1 · humanize 0..1 · transition ms · formant st · shift st · scale
 *   soft: { speed, flex } — the same preset at the LOWEST intensity (slower, more forgiving)
 * chain: [type, params] effects after the tuner, in signal-flow order.
 */
const P = (name, icon, desc, tune, chain) => ({ name, icon, desc, tune, chain });

export const VOICE_GROUPS = [
  { id: 'essentials', name: 'Essentials', presets: [
    P('Classic', 'classic', 'The signature tuned pop vocal: tight, quick retune with a bright plate.',
      { strength: 1, speed: 6, flex: 0.05, soft: { speed: 60, flex: 0.4 } },
      [['highpass', { frequency: 90 }], ['eq3', { low: -1.5, mid: 2, midFreq: 3000, high: 2.5 }], ['compressor', { threshold: -22, ratio: 4, attack: 6, makeup: 5 }], ['plateReverb', { mix: 0.16, decay: 1.6 }]]),
    P('Natural', 'natural', 'Transparent correction that keeps vibrato and slides — you just sound in tune.',
      { strength: 0.6, speed: 85, flex: 0.6, humanize: 0.7, transition: 60, soft: { speed: 160, flex: 0.9 } },
      [['highpass', { frequency: 75 }], ['vocalcomp', { amount: 0.35, speed: 'slow' }], ['studioReverb', { mix: 0.1, decay: 0.9 }]]),
    P('Duet', 'duet', 'Tuned lead plus a second voice an octave below, panned wide.',
      { strength: 0.9, speed: 25, flex: 0.2, soft: { speed: 90, flex: 0.5 } },
      [['harmony', { octaveDown: 0.6, lead: 1, width: 0.8 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['reverb', { mix: 0.18, decay: 1.8 }]]),
    P('Big Harmony', 'harmony', 'Thirds and fifths stacked around your voice — an instant choir.',
      { strength: 0.95, speed: 18, flex: 0.1, soft: { speed: 80, flex: 0.4 } },
      [['harmony', { thirdUp: 0.45, fifthUp: 0.35, fourthDown: 0.3, octaveUp: 0.15, width: 1 }], ['vocalcomp', { amount: 0.5 }], ['hallReverb', { mix: 0.24, decay: 2.4 }]]),
    P('Third', 'third', 'One in-key harmony a third above the lead.',
      { strength: 0.9, speed: 25, flex: 0.15, soft: { speed: 90, flex: 0.5 } },
      [['harmony', { thirdUp: 0.6, width: 0.6 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['plateReverb', { mix: 0.15 }]]),
  ] },
  { id: 'hiphop', name: 'Hip Hop', presets: [
    P('Modern Rap', 'rap', 'Hard, instant tune with an upfront, gritty rap chain and a slap echo.',
      { strength: 1, speed: 0, flex: 0, soft: { speed: 35, flex: 0.3 } },
      [['highpass', { frequency: 120 }], ['eq3', { low: -2, mid: 3, midFreq: 2800, high: 3, highFreq: 9000 }], ['compressor', { threshold: -28, ratio: 8, attack: 2, release: 90, makeup: 9 }], ['saturation', { drive: 0.45, mix: 0.45 }], ['slapback', { time: 0.11, mix: 0.18 }]]),
    P('Hard Tune', 'hard', 'The robotic hard-tune effect: zero retune time, every note snaps.',
      { strength: 1, speed: 0, flex: 0, humanize: 0, soft: { speed: 20, flex: 0.15 } },
      [['highpass', { frequency: 110 }], ['compressor', { threshold: -24, ratio: 6, attack: 3, makeup: 7 }], ['pingpong', { time: 0.25, feedback: 0.3, mix: 0.14 }], ['plateReverb', { mix: 0.12 }]]),
    P('Melodic Trap', 'trap', 'Fast tune with a dark doubled sheen and a stereo throw.',
      { strength: 1, speed: 4, flex: 0.05, soft: { speed: 45, flex: 0.35 } },
      [['highpass', { frequency: 110 }], ['vocalcomp', { amount: 0.7, speed: 'fast' }], ['doubler', { amount: 0.35, detune: 0.3 }], ['pingpong', { time: 0.375, feedback: 0.35, mix: 0.16 }], ['hallReverb', { mix: 0.18, decay: 2.6 }]]),
    P('Ad-Libs', 'adlib', 'Thin, pitched-up background ad-libs with a long echo.',
      { strength: 1, speed: 8, shift: 0, formant: 1.5, soft: { speed: 40, flex: 0.3 } },
      [['highpass', { frequency: 280 }], ['telephone', { drive: 0.2, mix: 0.4 }], ['pingpong', { time: 0.5, feedback: 0.45, mix: 0.3 }]]),
    P('Rap Punch', 'punch', 'Light correction, heavy punch: compressed, saturated and dry.',
      { strength: 0.5, speed: 60, flex: 0.5, humanize: 0.4, soft: { speed: 140, flex: 0.85 } },
      [['highpass', { frequency: 100 }], ['compressor', { threshold: -30, ratio: 10, attack: 1, release: 70, makeup: 11 }], ['eq3', { mid: 2.5, midFreq: 2200, high: 2 }], ['saturation', { drive: 0.6, mix: 0.5 }]]),
  ] },
  { id: 'hyperpop', name: 'Hyperpop', presets: [
    P('Glitch Pop', 'glitch', 'Robotic tune pitched up with chorus shimmer.',
      { strength: 1, speed: 0, formant: 2, shift: 5, soft: { speed: 15, flex: 0.1 } },
      [['chorus', { mix: 0.35 }], ['bitcrusher', { bits: 12, mix: 0.2 }], ['reverb', { mix: 0.28, decay: 2.5 }]]),
    P('Sugar Crash', 'sugar', 'Chipmunk-bright, crunchy and wide.',
      { strength: 1, speed: 0, shift: 7, formant: 3, soft: { speed: 15, flex: 0.1 } },
      [['saturation', { drive: 0.5, mix: 0.45 }], ['widener', { width: 1.7, haas: 9 }], ['reverb', { mix: 0.2 }]]),
    P('Angel', 'angel', 'Octave-up choir in a huge space.',
      { strength: 1, speed: 2, soft: { speed: 30, flex: 0.2 } },
      [['harmony', { octaveUp: 0.6, fifthUp: 0.3, width: 1 }], ['shimmer', { mix: 0.2 }], ['hallReverb', { mix: 0.38, decay: 4 }]]),
  ] },
  { id: 'scifi', name: 'Sci-Fi', presets: [
    P('Robot', 'robot', 'Chromatic hard tune into a metallic ring-mod robot.',
      { strength: 1, speed: 0, formant: -1.5, scale: 'chromatic', soft: { speed: 10, flex: 0 } },
      [['robot', { freq: 70, metal: 0.45, mix: 0.5 }], ['flanger', { mix: 0.3 }], ['distortion', { drive: 0.2, type: 'tube', output: -3 }]]),
    P('Alien', 'alien', 'Formant pushed up, phased and wide.',
      { strength: 1, speed: 6, formant: 3.5, shift: -4, soft: { speed: 40, flex: 0.3 } },
      [['phaser', { mix: 0.5 }], ['widener', { width: 1.6, haas: 10 }], ['reverb', { mix: 0.2 }]]),
    P('Hologram', 'holo', 'Bit-reduced, phased and floating.',
      { strength: 1, speed: 2, soft: { speed: 30, flex: 0.2 } },
      [['bitcrusher', { bits: 9, mix: 0.35 }], ['phaser', { mix: 0.35 }], ['widener', { width: 1.5, haas: 8 }], ['plateReverb', { mix: 0.18 }]]),
  ] },
];
for (const g of VOICE_GROUPS) for (const p of g.presets) p.group = g.id;
export const VOICE_PRESETS = VOICE_GROUPS.flatMap(g => g.presets);
export const findVoicePreset = name => VOICE_PRESETS.find(p => p.name === name) || null;

const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = v => Math.max(0, Math.min(1, v));

/** the word under the knob: Light · Medium · Heavy · Heaviest */
export const intensityLabel = k => (k >= 0.9 ? 'Heaviest' : k >= 0.62 ? 'Heavy' : k >= 0.35 ? 'Medium' : 'Light');

/** AutoPitch parameters of a preset at an intensity (0..1) in a key/scale */
export function presetTune(preset, intensity = 0.8, { key = 0, scale = 'major' } = {}) {
  const k = clamp01(intensity), t = preset.tune, soft = t.soft || {};
  return {
    ...defaultParams('autotune'),
    key: Number(key) || 0,
    scale: t.scale || tunerScale(scale),
    strength: Math.max(0.05, Math.min(1, t.strength * lerp(0.45, 1, k))),
    speed: Math.round(lerp(soft.speed ?? t.speed + 60, t.speed, k)),
    flex: +lerp(soft.flex ?? Math.min(1, (t.flex || 0) + 0.4), t.flex || 0, k).toFixed(3),
    humanize: t.humanize || 0, transition: t.transition || 0,
    formant: t.formant || 0, shift: t.shift || 0, mix: 1, preserve: 1, vibrato: 0,
  };
}

/** the full chain (AutoPitch first) for a track, at an intensity, in the project's key/scale */
export function voicePresetChain(preset, intensity = 0.8, project = {}) {
  const tune = presetTune(preset, intensity, { key: project.key ?? 0, scale: project.scale ?? 'major' });
  // 1.7.9: only Classic corrects pitch; every other preset is its chain (a shift / formant move becomes a plain Pitch Shift)
  const chain = preset.name === 'Classic' ? [newFx('autotune', tune)] : (tune.shift || tune.formant) ? [newFx('pitch', { semitones: Math.max(-12, Math.min(12, Math.round(tune.shift || 0))), formant: Math.max(-6, Math.min(6, tune.formant || 0)) })] : [];
  for (const [type, params] of preset.chain) {
    const f = newFx(type, params);
    if (type === 'harmony') { f.params.key = tune.key; f.params.scale = tune.scale; }
    chain.push(f);
  }
  return leveled(chain, presetTrimDb('voice', preset.name)); // 1.8.5 loudness-matched
}

/** a short fingerprint of what a preset does (tests: every preset must be different from every other) */
export function presetFingerprint(preset) {
  const t = presetTune(preset, 1);
  return JSON.stringify([Math.round(t.strength * 100), t.speed, Math.round(t.flex * 100), t.formant, t.shift, t.scale === 'chromatic', preset.chain.map(([ty, p]) => [ty, Object.entries(p).sort()])]);
}
