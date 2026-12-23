// Effect catalogue: parameters, ranges, categories, chain presets and AutoTune presets. Pure data, shared by UI + engine.
import { NOTE_NAMES } from '../dsp/scales.js';

const P = (label, min, max, def, step = 0.01, unit = '', extra = {}) => ({ label, min, max, def, step, unit, ...extra });
const CHOICE = (label, options, def) => ({ label, options, def, type: 'choice' });

export const FX_CATEGORIES = [
  { id: 'pitch', name: 'Pitch & Tune', desc: 'Correct, shift and reshape the pitch of your voice.' },
  { id: 'polish', name: 'Polish', desc: 'Clean up noise, harsh "s" sounds and low rumble.' },
  { id: 'dynamics', name: 'Dynamics', desc: 'Control level and punch.' },
  { id: 'tone', name: 'Tone & EQ', desc: 'Shape the frequency balance.' },
  { id: 'space', name: 'Space', desc: 'Rooms, halls and echoes.' },
  { id: 'modulation', name: 'Modulation', desc: 'Movement and width.' },
  { id: 'drive', name: 'Drive', desc: 'Warmth, grit and distortion.' },
];

export const EFFECTS = {
  autotune: {
    name: 'AutoTune', category: 'pitch', tag: 'Pitch correction', worklet: true,
    desc: 'Real-time pitch correction toward a key and scale (YIN detection + PSOLA).',
    params: {
      key: CHOICE('Key', NOTE_NAMES.map((n, i) => [i, n]), 0),
      scale: CHOICE('Scale', [['major', 'Major'], ['minor', 'Minor'], ['chromatic', 'Chromatic'], ['majorPentatonic', 'Maj. pent.'], ['minorPentatonic', 'Min. pent.'], ['harmonicMinor', 'Harm. minor']], 'major'),
      strength: P('Strength', 0, 1, 0.9, 0.01, '%', { pct: true }),
      speed: P('Retune speed', 0, 200, 25, 1, 'ms'),
      formant: P('Formant', -6, 6, 0, 0.1, 'st'),
      shift: P('Transpose', -12, 12, 0, 1, 'st'),
      mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true }),
    },
  },
  pitch: {
    name: 'Pitch Shift', category: 'pitch', tag: 'Pitch', worklet: true,
    desc: 'Transpose up or down. "Voice" mode keeps formants natural; "Any" works on full mixes and drums.',
    params: {
      semitones: P('Semitones', -12, 12, 0, 1, 'st'),
      fine: P('Fine', -100, 100, 0, 1, 'ct'),
      formant: P('Formant (Voice)', -6, 6, 0, 0.1, 'st'),
      mode: CHOICE('Mode', [['voice', 'Voice'], ['any', 'Any']], 'voice'),
      mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true }),
    },
  },
  gate: {
    name: 'Noise Gate', category: 'polish', tag: 'Gate', worklet: true,
    desc: 'Silences background noise between phrases.',
    params: { threshold: P('Threshold', -80, 0, -45, 1, 'dB'), attack: P('Attack', 0.1, 50, 2, 0.1, 'ms'), hold: P('Hold', 0, 500, 40, 1, 'ms'), release: P('Release', 5, 1000, 120, 1, 'ms'), range: P('Range', -80, 0, -60, 1, 'dB') },
  },
  deesser: {
    name: 'De-Esser', category: 'polish', tag: 'Compressor',
    desc: 'Tames harsh sibilance ("ess" sounds) with a split-band compressor.',
    params: { frequency: P('Frequency', 3000, 12000, 6500, 50, 'Hz'), threshold: P('Threshold', -60, 0, -28, 1, 'dB'), amount: P('Ratio', 1, 20, 8, 0.5, ':1') },
  },
  highpass: {
    name: 'High-Pass Filter', category: 'polish', tag: 'Filter', desc: 'Removes rumble and plosive "pops" below the cutoff.',
    params: { frequency: P('Cutoff', 20, 1000, 90, 1, 'Hz', { log: true }), q: P('Resonance', 0.3, 10, 0.71, 0.01) },
  },
  lowpass: {
    name: 'Low-Pass Filter', category: 'tone', tag: 'Filter', desc: 'Rolls off highs for a darker or lo-fi tone.',
    params: { frequency: P('Cutoff', 200, 20000, 12000, 10, 'Hz', { log: true }), q: P('Resonance', 0.3, 10, 0.71, 0.01) },
  },
  eq3: {
    name: '3-Band EQ', category: 'tone', tag: 'Equalizer', desc: 'Low shelf, sweepable mid bell and high shelf.',
    params: {
      low: P('Low', -15, 15, 0, 0.5, 'dB'), lowFreq: P('Low freq', 40, 500, 120, 1, 'Hz', { log: true }),
      mid: P('Mid', -15, 15, 0, 0.5, 'dB'), midFreq: P('Mid freq', 200, 8000, 1500, 10, 'Hz', { log: true }), midQ: P('Mid Q', 0.3, 6, 0.9, 0.01),
      high: P('High', -15, 15, 0, 0.5, 'dB'), highFreq: P('High freq', 2000, 16000, 8000, 50, 'Hz', { log: true }),
    },
  },
  compressor: {
    name: 'Compressor', category: 'dynamics', tag: 'Compressor', desc: 'Evens out level so the performance sits forward.',
    params: { threshold: P('Threshold', -60, 0, -20, 1, 'dB'), ratio: P('Ratio', 1, 20, 4, 0.1, ':1'), attack: P('Attack', 0, 200, 8, 0.5, 'ms'), release: P('Release', 10, 1000, 160, 1, 'ms'), knee: P('Knee', 0, 40, 6, 1, 'dB'), makeup: P('Makeup', 0, 24, 4, 0.5, 'dB') },
  },
  reverb: {
    name: 'Reverb', category: 'space', tag: 'Reverb', desc: 'Convolution reverb with a generated room/hall impulse.',
    params: { mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true }), decay: P('Decay', 0.2, 8, 2.2, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.2, 0.02, 0.001, 's'), damping: P('Damping', 0, 1, 0.5, 0.01, '%', { pct: true }), size: P('Size', 0, 1, 0.6, 0.01, '%', { pct: true }) },
  },
  delay: {
    name: 'Delay / Echo', category: 'space', tag: 'Delay', desc: 'Tempo-free echo with feedback tone control and ping-pong.',
    params: { time: P('Time', 0.02, 1.5, 0.32, 0.005, 's'), feedback: P('Feedback', 0, 0.95, 0.35, 0.01, '%', { pct: true }), tone: P('Tone', 500, 16000, 5000, 50, 'Hz', { log: true }), mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true }), pingpong: CHOICE('Ping-pong', [[0, 'Off'], [1, 'On']], 0) },
  },
  chorus: {
    name: 'Chorus', category: 'modulation', tag: 'Modulation', desc: 'Thickens a sound with detuned, modulated copies.',
    params: { rate: P('Rate', 0.05, 5, 0.8, 0.01, 'Hz'), depth: P('Depth', 0, 1, 0.45, 0.01, '%', { pct: true }), delay: P('Delay', 5, 40, 18, 0.5, 'ms'), mix: P('Mix', 0, 1, 0.45, 0.01, '%', { pct: true }) },
  },
  flanger: {
    name: 'Flanger', category: 'modulation', tag: 'Modulation', desc: 'Jet-like comb-filter sweep.',
    params: { rate: P('Rate', 0.02, 5, 0.25, 0.01, 'Hz'), depth: P('Depth', 0, 1, 0.6, 0.01, '%', { pct: true }), feedback: P('Feedback', -0.95, 0.95, 0.5, 0.01), delay: P('Delay', 0.5, 10, 2.5, 0.1, 'ms'), mix: P('Mix', 0, 1, 0.5, 0.01, '%', { pct: true }) },
  },
  phaser: {
    name: 'Phaser', category: 'modulation', tag: 'Modulation', desc: 'Sweeping all-pass notches.',
    params: { rate: P('Rate', 0.02, 5, 0.4, 0.01, 'Hz'), depth: P('Depth', 0, 1, 0.7, 0.01, '%', { pct: true }), base: P('Center', 200, 4000, 900, 10, 'Hz', { log: true }), feedback: P('Feedback', 0, 0.9, 0.4, 0.01, '%', { pct: true }), stages: CHOICE('Stages', [[4, '4'], [6, '6'], [8, '8']], 6), mix: P('Mix', 0, 1, 0.5, 0.01, '%', { pct: true }) },
  },
  widener: {
    name: 'Stereo Widener', category: 'modulation', tag: 'Stereo', desc: 'Mid/side width plus optional Haas widening for mono sources.',
    params: { width: P('Width', 0, 2, 1.4, 0.01, '%', { pct: true }), haas: P('Haas', 0, 30, 0, 0.5, 'ms') },
  },
  distortion: {
    name: 'Distortion', category: 'drive', tag: 'Drive', desc: 'Waveshaping distortion with tone control.',
    params: { drive: P('Drive', 0, 1, 0.5, 0.01, '%', { pct: true }), type: CHOICE('Type', [['hard', 'Hard clip'], ['fuzz', 'Fuzz'], ['tube', 'Tube']], 'hard'), tone: P('Tone', 500, 16000, 6000, 50, 'Hz', { log: true }), mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true }), output: P('Output', -24, 12, -6, 0.5, 'dB') },
  },
  saturation: {
    name: 'Saturation', category: 'drive', tag: 'Drive', desc: 'Gentle tape/tube-style harmonic warmth.',
    params: { drive: P('Drive', 0, 1, 0.3, 0.01, '%', { pct: true }), mix: P('Mix', 0, 1, 0.6, 0.01, '%', { pct: true }), output: P('Output', -12, 12, 0, 0.5, 'dB') },
  },
};

export function defaultParams(type) {
  const d = {}; for (const [k, p] of Object.entries(EFFECTS[type].params)) d[k] = p.def; return d;
}

let fxc = 0;
export const newFx = (type, params = {}) => ({ id: `fx_${Date.now().toString(36)}${(fxc++).toString(36)}`, type, enabled: true, params: { ...defaultParams(type), ...params } });

/** Named effect chains (track presets) */
export const CHAIN_PRESETS = {
  'Clean Vocal': [['highpass', { frequency: 90 }], ['gate', { threshold: -50 }], ['deesser', {}], ['compressor', { threshold: -20, ratio: 3, makeup: 4 }], ['eq3', { low: -1, mid: 1, midFreq: 2500, high: 2.5 }], ['reverb', { mix: 0.15, decay: 1.4 }]],
  'Modern Pop': [['highpass', { frequency: 100 }], ['autotune', { strength: 0.8, speed: 20 }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 4, makeup: 5 }], ['eq3', { low: -2, high: 3.5 }], ['delay', { time: 0.25, feedback: 0.2, mix: 0.12 }], ['reverb', { mix: 0.18, decay: 1.8 }]],
  'Club Echo': [['highpass', { frequency: 120 }], ['compressor', { threshold: -18, ratio: 4 }], ['delay', { time: 0.375, feedback: 0.45, mix: 0.3, pingpong: 1 }], ['reverb', { mix: 0.3, decay: 3 }]],
  'Full Drip': [['autotune', { strength: 1, speed: 0 }], ['chorus', { mix: 0.3 }], ['delay', { time: 0.3, feedback: 0.35, mix: 0.2 }], ['reverb', { mix: 0.35, decay: 3.5 }], ['widener', { width: 1.6, haas: 8 }]],
  'Hard Tune': [['highpass', { frequency: 110 }], ['autotune', { strength: 1, speed: 0 }], ['compressor', { threshold: -20, ratio: 5 }], ['reverb', { mix: 0.15 }]],
  'Lo-Fi': [['highpass', { frequency: 300 }], ['lowpass', { frequency: 3500 }], ['saturation', { drive: 0.6 }], ['reverb', { mix: 0.12, decay: 0.8 }]],
  'Telephone': [['highpass', { frequency: 500, q: 1.2 }], ['lowpass', { frequency: 3000, q: 1.2 }], ['distortion', { drive: 0.25, type: 'tube', output: -3 }]],
  'Rap Vocal': [['highpass', { frequency: 100 }], ['gate', {}], ['compressor', { threshold: -24, ratio: 6, attack: 4, makeup: 7 }], ['eq3', { mid: 2, midFreq: 3000, high: 2 }], ['saturation', { drive: 0.25, mix: 0.4 }]],
  'Big Room': [['compressor', {}], ['reverb', { mix: 0.45, decay: 5, size: 1, preDelay: 0.04 }]],
  'Guitar Crunch': [['highpass', { frequency: 80 }], ['distortion', { drive: 0.55, type: 'tube', tone: 4500 }], ['eq3', { mid: 3, midFreq: 900 }], ['reverb', { mix: 0.18 }]],
};

/** AutoTune presets */
export const AUTOTUNE_PRESETS = {
  Natural: { strength: 0.55, speed: 60, formant: 0, shift: 0 },
  'Pop Polish': { strength: 0.85, speed: 25, formant: 0, shift: 0 },
  'Hard Tune': { strength: 1, speed: 0, formant: 0, shift: 0 },
  Robot: { strength: 1, speed: 0, formant: -1.5, shift: 0, scale: 'chromatic' },
  Chipmunk: { strength: 0.6, speed: 20, formant: 4, shift: 7 },
  'Deep Voice': { strength: 0.6, speed: 30, formant: -3, shift: -5 },
};

export const chainFromPreset = name => (CHAIN_PRESETS[name] || []).map(([t, p]) => newFx(t, p));
