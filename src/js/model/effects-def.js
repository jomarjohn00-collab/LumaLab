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
    name: 'AutoPitch', category: 'pitch', tag: 'Auto-tune', worklet: true,
    desc: 'Real-time auto-tune toward a key and scale (YIN pitch detection + PSOLA). Fast retune = hard tune, slow = natural.',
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
  pitchcorrect: {
    name: 'Pitch Correction', category: 'pitch', tag: 'Pitch correction', worklet: true,
    desc: 'Transparent, natural pitch correction: gently pulls notes toward the key with a slow retune so the voice keeps its expression.',
    params: {
      key: CHOICE('Key', NOTE_NAMES.map((n, i) => [i, n]), 0),
      scale: CHOICE('Scale', [['major', 'Major'], ['minor', 'Minor'], ['chromatic', 'Chromatic']], 'major'),
      strength: P('Amount', 0, 1, 0.6, 0.01, '%', { pct: true }),
      speed: P('Retune speed', 20, 400, 90, 1, 'ms'),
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
  harmony: {
    name: 'Harmony', category: 'pitch', tag: 'Harmonizer', worklet: true,
    desc: 'Stacks pitched copies of your voice (octaves, fifths, fourths, thirds). "In key" snaps every voice to the song key.',
    params: {
      octaveUp: P('Octave Up', 0, 1, 0, 0.01, '%', { pct: true }),
      fifthUp: P('Fifth Up', 0, 1, 0, 0.01, '%', { pct: true }),
      fourthUp: P('Fourth Up', 0, 1, 0, 0.01, '%', { pct: true }),
      thirdUp: P('Third Up', 0, 1, 0, 0.01, '%', { pct: true }),
      thirdDown: P('Third Down', 0, 1, 0, 0.01, '%', { pct: true }),
      fourthDown: P('Fourth Down', 0, 1, 0, 0.01, '%', { pct: true }),
      fifthDown: P('Fifth Down', 0, 1, 0, 0.01, '%', { pct: true }),
      octaveDown: P('Octave Down', 0, 1, 0, 0.01, '%', { pct: true }),
      lead: P('Lead voice', 0, 1, 1, 0.01, '%', { pct: true }),
      blend: P('Blend', 0, 1, 1, 0.01, '%', { pct: true }),
      width: P('Width', 0, 1, 0.6, 0.01, '%', { pct: true }),
      inKey: CHOICE('In key', [[1, 'On'], [0, 'Off']], 1),
      key: CHOICE('Key', NOTE_NAMES.map((n, i) => [i, n]), 0),
      scale: CHOICE('Scale', [['major', 'Major'], ['minor', 'Minor'], ['chromatic', 'Chromatic']], 'major'),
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
  geq: {
    name: 'Graphic EQ', category: 'tone', tag: 'Equalizer', desc: '8-band graphic equalizer (100 Hz – 12.8 kHz, one octave apart).',
    params: { g100: P('100 Hz', -12, 12, 0, 0.5, 'dB'), g200: P('200 Hz', -12, 12, 0, 0.5, 'dB'), g400: P('400 Hz', -12, 12, 0, 0.5, 'dB'), g800: P('800 Hz', -12, 12, 0, 0.5, 'dB'), g1600: P('1.6k Hz', -12, 12, 0, 0.5, 'dB'), g3200: P('3.2k Hz', -12, 12, 0, 0.5, 'dB'), g6400: P('6.4k Hz', -12, 12, 0, 0.5, 'dB'), g12800: P('12.8k Hz', -12, 12, 0, 0.5, 'dB'), output: P('Output', -12, 12, 0, 0.5, 'dB') },
  },
  compressor: {
    name: 'Compressor', category: 'dynamics', tag: 'Compressor', desc: 'Evens out level so the performance sits forward.',
    params: { threshold: P('Threshold', -60, 0, -20, 1, 'dB'), ratio: P('Ratio', 1, 20, 4, 0.1, ':1'), attack: P('Attack', 0, 200, 8, 0.5, 'ms'), release: P('Release', 10, 1000, 160, 1, 'ms'), knee: P('Knee', 0, 40, 6, 1, 'dB'), makeup: P('Makeup', 0, 24, 4, 0.5, 'dB') },
  },
  limiter: {
    name: 'Limiter', category: 'dynamics', tag: 'Limiter', desc: 'Brick-wall limiter: 20:1 look-ahead compression plus a soft safety clipper so peaks never pass the ceiling.',
    params: { gain: P('Input gain', 0, 18, 3, 0.5, 'dB'), ceiling: P('Ceiling', -12, 0, -1, 0.1, 'dB'), release: P('Release', 10, 500, 80, 1, 'ms') },
  },
  enhancer: {
    name: 'Vocal Enhancer', category: 'polish', tag: 'Enhancer', desc: 'One-stop vocal polish: rumble cut, body, presence and air EQ, gentle leveling and a high-frequency exciter.',
    params: { amount: P('Amount', 0, 1, 0.5, 0.01, '%', { pct: true }), body: P('Body', 0, 1, 0.3, 0.01, '%', { pct: true }), presence: P('Presence', 0, 1, 0.5, 0.01, '%', { pct: true }), air: P('Air', 0, 1, 0.45, 0.01, '%', { pct: true }) },
  },
  reverb: {
    name: 'Room Reverb', category: 'space', tag: 'Reverb', desc: 'Convolution reverb with a generated room impulse (choose Studio, Hall or Plate reverb for those characters).',
    params: { mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true }), decay: P('Decay', 0.2, 8, 2.2, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.2, 0.02, 0.001, 's'), damping: P('Damping', 0, 1, 0.5, 0.01, '%', { pct: true }), size: P('Size', 0, 1, 0.6, 0.01, '%', { pct: true }) },
  },
  studioReverb: {
    name: 'Studio Reverb', category: 'space', tag: 'Reverb', desc: 'Short, controlled vocal-booth/live-room ambience with clear early reflections.',
    params: { mix: P('Mix', 0, 1, 0.18, 0.01, '%', { pct: true }), decay: P('Decay', 0.2, 8, 0.9, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.2, 0.008, 0.001, 's'), damping: P('Damping', 0, 1, 0.55, 0.01, '%', { pct: true }), size: P('Size', 0, 1, 0.35, 0.01, '%', { pct: true }) },
  },
  hallReverb: {
    name: 'Hall Reverb', category: 'space', tag: 'Reverb', desc: 'Large concert hall: long pre-delay, slow diffuse build-up and a dark, lush tail.',
    params: { mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true }), decay: P('Decay', 0.2, 8, 3.2, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.2, 0.035, 0.001, 's'), damping: P('Damping', 0, 1, 0.65, 0.01, '%', { pct: true }), size: P('Size', 0, 1, 0.9, 0.01, '%', { pct: true }) },
  },
  plateReverb: {
    name: 'Plate Reverb', category: 'space', tag: 'Reverb', desc: 'Classic studio plate: instantly dense, bright and smooth — the go-to vocal reverb.',
    params: { mix: P('Mix', 0, 1, 0.22, 0.01, '%', { pct: true }), decay: P('Decay', 0.2, 8, 1.8, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.2, 0.012, 0.001, 's'), damping: P('Damping', 0, 1, 0.25, 0.01, '%', { pct: true }), size: P('Size', 0, 1, 0.6, 0.01, '%', { pct: true }) },
  },
  delay: {
    name: 'Delay / Echo', category: 'space', tag: 'Delay', desc: 'Tempo-free echo with feedback tone control and ping-pong.',
    params: { time: P('Time', 0.02, 1.5, 0.32, 0.005, 's'), feedback: P('Feedback', 0, 0.95, 0.35, 0.01, '%', { pct: true }), tone: P('Tone', 500, 16000, 5000, 50, 'Hz', { log: true }), mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true }), pingpong: CHOICE('Ping-pong', [[0, 'Off'], [1, 'On']], 0) },
  },
  echo: {
    name: 'Tape Echo', category: 'space', tag: 'Echo', desc: 'Warm analog-style echo: each repeat gets darker and grittier, with tape wow and flutter.',
    params: { time: P('Time', 0.05, 1.2, 0.42, 0.005, 's'), feedback: P('Repeats', 0, 0.9, 0.45, 0.01, '%', { pct: true }), tone: P('Tone', 800, 8000, 2800, 50, 'Hz', { log: true }), drive: P('Tape drive', 0, 1, 0.35, 0.01, '%', { pct: true }), wow: P('Wow', 0, 1, 0.3, 0.01, '%', { pct: true }), mix: P('Mix', 0, 1, 0.22, 0.01, '%', { pct: true }) },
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
  // v1.3.0 vocal presets
  Natural: [['highpass', { frequency: 80 }], ['pitchcorrect', { strength: 0.5, speed: 110 }], ['compressor', { threshold: -22, ratio: 2.2, makeup: 2 }], ['studioReverb', { mix: 0.12 }]],
  Clean: [['highpass', { frequency: 90 }], ['gate', { threshold: -52 }], ['deesser', {}], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['eq3', { low: -1, mid: 0.5, midFreq: 2500, high: 1.5 }]],
  Studio: [['highpass', { frequency: 90 }], ['pitchcorrect', { strength: 0.65, speed: 70 }], ['deesser', {}], ['compressor', { threshold: -21, ratio: 3.5, makeup: 4 }], ['enhancer', { amount: 0.45 }], ['plateReverb', { mix: 0.16 }], ['limiter', { gain: 0, ceiling: -1 }]],
  Pop: [['highpass', { frequency: 100 }], ['autotune', { strength: 0.85, speed: 22 }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 4, makeup: 5 }], ['enhancer', { amount: 0.6, air: 0.7 }], ['delay', { time: 0.25, feedback: 0.2, mix: 0.1 }], ['plateReverb', { mix: 0.2 }]],
  'R&B': [['highpass', { frequency: 85 }], ['autotune', { strength: 0.7, speed: 45 }], ['compressor', { threshold: -22, ratio: 3, makeup: 4 }], ['eq3', { low: 1, mid: -1, midFreq: 600, high: 2 }], ['chorus', { mix: 0.15, depth: 0.3 }], ['hallReverb', { mix: 0.22, decay: 2.6 }]],
  Rap: [['highpass', { frequency: 100 }], ['gate', {}], ['compressor', { threshold: -25, ratio: 6, attack: 4, makeup: 7 }], ['eq3', { mid: 2, midFreq: 3000, high: 2 }], ['saturation', { drive: 0.25, mix: 0.4 }], ['studioReverb', { mix: 0.08 }]],
  'Deep Voice': [['highpass', { frequency: 60 }], ['pitch', { semitones: -3, formant: -1.5, mode: 'voice' }], ['eq3', { low: 3, lowFreq: 140, high: -1 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['studioReverb', { mix: 0.1 }]],
  'Bright Voice': [['highpass', { frequency: 120 }], ['deesser', { threshold: -30 }], ['eq3', { low: -2, mid: 1.5, midFreq: 3500, high: 4.5, highFreq: 9000 }], ['enhancer', { amount: 0.55, presence: 0.7, air: 0.8 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['plateReverb', { mix: 0.15 }]],
  'Soft Voice': [['highpass', { frequency: 80 }], ['deesser', { threshold: -32 }], ['compressor', { threshold: -26, ratio: 2, attack: 20, makeup: 4 }], ['eq3', { low: 0.5, mid: -1.5, midFreq: 2800, high: -1 }], ['lowpass', { frequency: 11000 }], ['hallReverb', { mix: 0.2, decay: 2.4 }]],
  'Wide Vocal': [['highpass', { frequency: 100 }], ['compressor', { threshold: -22, ratio: 3.5, makeup: 4 }], ['chorus', { mix: 0.25, depth: 0.35 }], ['widener', { width: 1.7, haas: 12 }], ['delay', { time: 0.3, feedback: 0.25, mix: 0.12, pingpong: 1 }], ['plateReverb', { mix: 0.2 }]],
  Vintage: [['highpass', { frequency: 180 }], ['lowpass', { frequency: 6500 }], ['saturation', { drive: 0.55, mix: 0.7 }], ['compressor', { threshold: -20, ratio: 4, attack: 15, makeup: 4 }], ['echo', { time: 0.12, feedback: 0.15, mix: 0.18 }], ['plateReverb', { mix: 0.18, damping: 0.6 }]],
  // earlier presets (kept so saved projects and habits still work)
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
  'Pitch Correction': { strength: 0.6, speed: 90, formant: 0, shift: 0 },
  'Pop Polish': { strength: 0.85, speed: 25, formant: 0, shift: 0 },
  'Hard Tune': { strength: 1, speed: 0, formant: 0, shift: 0 },
  Robot: { strength: 1, speed: 0, formant: -1.5, shift: 0, scale: 'chromatic' },
  Chipmunk: { strength: 0.6, speed: 20, formant: 4, shift: 7 },
  'Deep Voice': { strength: 0.6, speed: 30, formant: -3, shift: -5 },
};

export const chainFromPreset = name => (CHAIN_PRESETS[name] || []).map(([t, p]) => newFx(t, p));

/** Harmony voice table: param key -> semitone interval (diatonic snapping happens in the worklet when "In key" is on). */
export const HARMONY_VOICES = [['octaveUp', 12], ['fifthUp', 7], ['fourthUp', 5], ['thirdUp', 4], ['thirdDown', -3], ['fourthDown', -5], ['fifthDown', -7], ['octaveDown', -12]];

/**
 * Vocal styles (one-tap vocal sounds with an Intensity knob, grouped like a style browser).
 * Each style is a chain; `scale` lists the params that follow Intensity (value at 100 %; 0 % = effect off).
 */
const V = (name, desc, chain) => ({ name, desc, chain });
export const STYLE_GROUPS = [
  { id: 'essentials', name: 'Essentials', styles: [
    V('Classic', 'Clean pitch correction with a touch of room.', [['autotune', { strength: 0.9, speed: 25 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['reverb', { mix: 0.15, decay: 1.4 }]]),
    V('Natural', 'Gentle, transparent tuning.', [['autotune', { strength: 0.55, speed: 70 }], ['compressor', { threshold: -22, ratio: 2.5, makeup: 2 }], ['reverb', { mix: 0.1, decay: 1.2 }]]),
    V('Duet', 'A second voice an octave below, panned wide.', [['autotune', { strength: 0.85, speed: 30 }], ['harmony', { octaveDown: 0.55, lead: 1, width: 0.7 }], ['reverb', { mix: 0.16 }]]),
    V('Big Harmony', 'Thirds and fifths stacked around the lead.', [['autotune', { strength: 0.9, speed: 20 }], ['harmony', { thirdUp: 0.45, fifthUp: 0.35, fourthDown: 0.3, octaveUp: 0.15, width: 0.9 }], ['reverb', { mix: 0.22, decay: 2 }]]),
    V('Third', 'One in-key harmony a third above.', [['autotune', { strength: 0.85, speed: 30 }], ['harmony', { thirdUp: 0.55, width: 0.5 }], ['reverb', { mix: 0.15 }]]),
  ] },
  { id: 'hiphop', name: 'Hip Hop', styles: [
    V('Trap Tune', 'Fast, hard tuning with slap delay.', [['autotune', { strength: 1, speed: 5 }], ['compressor', { threshold: -24, ratio: 5, makeup: 6 }], ['delay', { time: 0.18, feedback: 0.2, mix: 0.15 }]]),
    V('Ad-Libs', 'Higher, thinner background ad-libs.', [['highpass', { frequency: 250 }], ['pitch', { semitones: 3, mix: 0.6 }], ['delay', { time: 0.375, feedback: 0.4, mix: 0.3, pingpong: 1 }]]),
    V('Rap Punch', 'Upfront, compressed rap vocal.', [['highpass', { frequency: 100 }], ['compressor', { threshold: -26, ratio: 6, makeup: 7 }], ['saturation', { drive: 0.3, mix: 0.4 }]]),
  ] },
  { id: 'hyperpop', name: 'Hyperpop', styles: [
    V('Glitch Pop', 'Robotic tune pitched up with shimmer.', [['autotune', { strength: 1, speed: 0, formant: 2, shift: 5 }], ['chorus', { mix: 0.35 }], ['reverb', { mix: 0.3, decay: 2.5 }]]),
    V('Angel', 'Octave-up choir and a huge space.', [['autotune', { strength: 1, speed: 0 }], ['harmony', { octaveUp: 0.6, fifthUp: 0.3, width: 1 }], ['reverb', { mix: 0.4, decay: 4 }]]),
  ] },
  { id: 'scifi', name: 'Sci-Fi', styles: [
    V('Robot', 'Metallic robot voice.', [['autotune', { strength: 1, speed: 0, formant: -1.5, scale: 'chromatic' }], ['flanger', { mix: 0.4 }], ['distortion', { drive: 0.2, type: 'tube', output: -3 }]]),
    V('Alien', 'Formant-shifted, phased and wide.', [['pitch', { semitones: -4, formant: 3, mix: 1 }], ['phaser', { mix: 0.5 }], ['widener', { width: 1.6, haas: 10 }]]),
  ] },
];
export const findStyle = name => STYLE_GROUPS.flatMap(g => g.styles).find(s => s.name === name) || null;
// Params that follow the Intensity knob, per effect type (scaled from 0 to the style's value).
const INTENSITY_KEYS = { pitchcorrect: ['strength'], studioReverb: ['mix'], hallReverb: ['mix'], plateReverb: ['mix'], echo: ['mix'], enhancer: ['amount'], autotune: ['strength'], harmony: ['blend'], pitch: ['mix'], reverb: ['mix'], delay: ['mix'], chorus: ['mix'], flanger: ['mix'], phaser: ['mix'], saturation: ['mix'], distortion: ['drive'], widener: ['width'] };
/** Build a style's chain at an intensity (0..1). Effects whose amount reaches 0 stay in the chain but are switched off. */
export function styleChain(style, intensity = 0.7, project = {}) {
  const k = Math.max(0, Math.min(1, intensity));
  return style.chain.map(([t, p]) => {
    const full = { ...defaultParams(t), ...p }, q = { ...full };
    for (const key of INTENSITY_KEYS[t] || []) q[key] = t === 'widener' ? 1 + (full[key] - 1) * k : full[key] * k;
    if (t === 'autotune' || t === 'harmony') { q.key = project.key ?? q.key; if (!p.scale) q.scale = ['major', 'minor', 'chromatic'].includes(project.scale) ? project.scale : 'chromatic'; }
    const f = newFx(t, q); if (k === 0 && (INTENSITY_KEYS[t] || []).length) f.enabled = false; return f;
  });
}
