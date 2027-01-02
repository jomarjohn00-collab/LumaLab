// Effect catalogue: parameters, ranges, categories, chain presets and AutoTune presets. Pure data, shared by UI + engine.
import { leveled, presetTrimDb } from './preset-levels.js';
import { NOTE_NAMES, SCALE_LABELS, tunerScale } from '../dsp/scales.js';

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
      scale: CHOICE('Scale', [...Object.entries(SCALE_LABELS), ['custom', 'Custom']], 'major'),
      strength: P('Strength', 0, 1, 0.9, 0.01, '%', { pct: true }),
      speed: P('Retune speed', 0, 200, 25, 1, 'ms'),
      humanize: P('Humanize', 0, 1, 0, 0.01, '%', { pct: true }),
      formant: P('Formant', -6, 6, 0, 0.1, 'st'),
      shift: P('Transpose', -12, 12, 0, 1, 'st'),
      mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true }),
      // 1.7.1
      flex: P('Flex Tune', 0, 1, 0, 0.01, '%', { pct: true }),
      transition: P('Note transition', 0, 300, 0, 1, 'ms'),
      vibrato: P('Vibrato', 0, 100, 0, 1, 'ct'),
      vibRate: P('Vibrato rate', 3, 8, 5.5, 0.1, 'Hz'),
      preserve: CHOICE('Formant preservation', [[1, 'On'], [0, 'Off']], 1),
      mask: P('Custom scale', 0, 4095, 4095, 1, '', { hidden: true }),
    },
  },
  pitchcorrect: {
    name: 'Pitch Correction', category: 'pitch', tag: 'Pitch correction', worklet: true,
    desc: 'Transparent, natural pitch correction: gently pulls notes toward the key with a slow retune so the voice keeps its expression.',
    params: {
      key: CHOICE('Key', NOTE_NAMES.map((n, i) => [i, n]), 0),
      scale: CHOICE('Scale', Object.entries(SCALE_LABELS), 'major'),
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
      scale: CHOICE('Scale', Object.entries(SCALE_LABELS), 'major'),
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
    params: { frequency: P('Cutoff', 200, 20000, 5000, 10, 'Hz', { log: true }), q: P('Resonance', 0.3, 10, 0.71, 0.01) },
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
    name: 'Limiter', category: 'dynamics', tag: 'Limiter', desc: 'True brick-wall limiter: 1.5 ms look-ahead gain reduction (no clipping, no distortion) so peaks never pass the ceiling.',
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
    params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), time: P('Time', 0.05, 1.2, 0.42, 0.005, 's'), feedback: P('Repeats', 0, 0.9, 0.45, 0.01, '%', { pct: true }), tone: P('Tone', 800, 8000, 2800, 50, 'Hz', { log: true }), drive: P('Tape drive', 0, 1, 0.35, 0.01, '%', { pct: true }), wow: P('Wow', 0, 1, 0.3, 0.01, '%', { pct: true }), mix: P('Mix', 0, 1, 0.22, 0.01, '%', { pct: true }) },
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
    name: 'Distortion', category: 'drive', tag: 'Drive', desc: 'Waveshaping distortion with tone control (4x oversampled; Auto gain keeps the level steady as you turn up the drive).',
    params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Drive', 0, 1, 0.5, 0.01, '%', { pct: true }), type: CHOICE('Type', [['hard', 'Hard clip'], ['fuzz', 'Fuzz'], ['tube', 'Tube']], 'hard'), tone: P('Tone', 500, 16000, 6000, 50, 'Hz', { log: true }), mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true }), output: P('Output', -24, 12, 0, 0.5, 'dB') },
  },
  tape: {
    name: 'Tape Saturation', category: 'drive', tag: 'Tape', desc: 'Analog tape colour: soft 4x-oversampled saturation, the low "head bump" and the gentle top-end roll-off of tape, level-matched.',
    params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Drive', 0, 1, 0.35, 0.01, '%', { pct: true }), bump: P('Head bump', 0, 4, 1.5, 0.1, 'dB'), tone: P('High roll-off', 6000, 20000, 14000, 100, 'Hz', { log: true }), mix: P('Mix', 0, 1, 0.8, 0.01, '%', { pct: true }) },
  },
  saturation: {
    name: 'Saturation', category: 'drive', tag: 'Drive', desc: 'Gentle tape/tube-style harmonic warmth.',
    params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Drive', 0, 1, 0.7, 0.01, '%', { pct: true }), mix: P('Mix', 0, 1, 0.85, 0.01, '%', { pct: true }), output: P('Output', -12, 12, 0, 0.5, 'dB') },
  },
};

/* ======================= 1.6.5 effects library ======================= */
// Categories follow the studio's racks: Vocal · Reverb · Delay · EQ · Dynamics · Modulation · Creative.
FX_CATEGORIES.splice(0, FX_CATEGORIES.length,
  { id: 'vocal', name: 'Vocal', desc: 'Tune, shift, double and polish a voice.' },
  { id: 'reverb', name: 'Reverb', desc: 'Rooms, halls, plates, springs and special spaces.' },
  { id: 'delay', name: 'Delay', desc: 'Echoes: stereo, ping-pong, tape, analog, digital, slapback, reverse, multi-tap.' },
  { id: 'eq', name: 'EQ & Filters', desc: 'Shape the frequency balance.' },
  { id: 'dynamics', name: 'Dynamics', desc: 'Control level, punch and loudness.' },
  { id: 'modulation', name: 'Modulation', desc: 'Movement and width.' },
  { id: 'creative', name: 'Creative', desc: 'Character voices, lo-fi, glitch and drive.' });
const RECAT = { autotune: 'vocal', pitchcorrect: 'vocal', pitch: 'vocal', harmony: 'vocal', gate: 'vocal', deesser: 'vocal', enhancer: 'vocal', saturation: 'vocal',
  highpass: 'eq', lowpass: 'eq', eq3: 'eq', geq: 'eq', reverb: 'reverb', studioReverb: 'reverb', hallReverb: 'reverb', plateReverb: 'reverb', delay: 'delay', echo: 'delay', distortion: 'creative' };
for (const [k, c] of Object.entries(RECAT)) EFFECTS[k].category = c;
// 1.7.6: pitch correction is LumaTune (track.tune), not an effect — it is never offered in the FX rack
EFFECTS.autotune.hidden = true;
EFFECTS.reverb.name = 'Room Reverb'; EFFECTS.delay.name = 'Stereo Delay'; EFFECTS.geq.name = '8-Band Graphic EQ'; EFFECTS.compressor.name = 'Compressor';

const MIXP = (d = 1) => P('Mix', 0, 1, d, 0.01, '%', { pct: true });
const REV = (mix, decay, pre, damp, size) => ({ mix: MIXP(mix), decay: P('Decay', 0.2, 10, decay, 0.1, 's'), preDelay: P('Pre-delay', 0, 0.25, pre, 0.001, 's'), damping: P('Damping', 0, 1, damp, 0.01, '%', { pct: true }), size: P('Size', 0, 1, size, 0.01, '%', { pct: true }) });
const BPM = P('Tempo', 40, 240, 120, 1, 'BPM');
Object.assign(EFFECTS, {
  // ---- Vocal
  formant: { name: 'Formant Shifter', category: 'vocal', tag: 'Formant', worklet: true, desc: 'Moves the vocal "size" (formants) without changing the note: down = bigger/darker, up = smaller/brighter.',
    params: { formant: P('Formant', -8, 8, 2, 0.1, 'st'), mix: MIXP(1) } },
  doubler: { name: 'Vocal Doubler', category: 'vocal', tag: 'Doubler', desc: 'Simulated double-tracking: two slightly late, gently detuned copies panned left and right.',
    params: { amount: P('Amount', 0, 1, 0.5, 0.01, '%', { pct: true }), spread: P('Spread', 0, 1, 0.8, 0.01, '%', { pct: true }), detune: P('Detune', 0, 1, 0.4, 0.01, '%', { pct: true }), delay: P('Delay', 8, 45, 22, 0.5, 'ms') } },
  vocalcomp: { name: 'Vocal Compressor', category: 'vocal', tag: 'Compressor', desc: 'Vocal-tuned leveler: low-cut detector, smooth knee, automatic make-up gain.',
    params: { amount: P('Amount', 0, 1, 0.5, 0.01, '%', { pct: true }), speed: CHOICE('Speed', [['fast', 'Fast'], ['medium', 'Medium'], ['slow', 'Slow']], 'medium'), output: P('Output', -12, 12, 0, 0.5, 'dB') } },
  clarity: { name: 'Vocal Clarity', category: 'vocal', tag: 'EQ', desc: 'Cuts boxy "mud" (200–500 Hz), lifts presence (2–5 kHz) and air for an intelligible voice.',
    params: { amount: P('Amount', 0, 1, 0.5, 0.01, '%', { pct: true }), mudFreq: P('Mud freq', 150, 800, 320, 5, 'Hz', { log: true }), presence: P('Presence', 0, 1, 0.5, 0.01, '%', { pct: true }), air: P('Air', 0, 1, 0.35, 0.01, '%', { pct: true }) } },
  breath: { name: 'Breath Control', category: 'vocal', tag: 'Breaths', worklet: true, desc: 'Turns down breaths between phrases: quiet, hissy sounds are lowered, sung notes pass untouched.',
    params: { threshold: P('Threshold', -60, -10, -30, 1, 'dB'), sensitivity: P('Sensitivity', 0.1, 0.9, 0.5, 0.01, '%', { pct: true }), reduction: P('Reduction', -40, 0, -18, 1, 'dB') } },
  // ---- Reverb
  springReverb: { name: 'Spring Reverb', category: 'reverb', tag: 'Reverb', desc: 'Guitar-amp spring tank: bright, boingy, dispersive echoes.', params: REV(0.25, 2, 0.005, 0.3, 0.5) },
  shimmer: { name: 'Shimmer Reverb', category: 'reverb', tag: 'Reverb', desc: 'Huge reverb whose tail is pitched up an octave and fed back — an angelic, rising wash.',
    params: { mix: MIXP(0.35), decay: P('Decay', 1, 10, 4.5, 0.1, 's'), shimmer: P('Shimmer', 0, 0.8, 0.4, 0.01, '%', { pct: true }), interval: CHOICE('Interval', [[12, 'Octave'], [7, 'Fifth'], [24, '2 octaves']], 12), damping: P('Damping', 0, 1, 0.4, 0.01, '%', { pct: true }) } },
  reverseReverb: { name: 'Reverse Reverb', category: 'reverb', tag: 'Reverb', desc: 'A reversed reverb tail that swells up after every sound.', params: REV(0.35, 2.2, 0.02, 0.4, 0.7) },
  convolution: { name: 'Convolution Reverb', category: 'reverb', tag: 'Reverb', desc: 'Convolution with a choice of built-in impulse responses (generated by LumaLab, not recordings of real rooms).',
    params: { ir: CHOICE('Impulse', [['room', 'Room'], ['studio', 'Studio'], ['chamber', 'Chamber'], ['hall', 'Hall'], ['church', 'Church'], ['plate', 'Plate'], ['spring', 'Spring']], 'chamber'), ...REV(0.25, 2.4, 0.015, 0.5, 0.6) } },
  earlyRef: { name: 'Early Reflections', category: 'reverb', tag: 'Reflections', desc: 'Only the first reflections of a room: places a sound in a space without a long tail.',
    params: { size: P('Room size', 0, 1, 0.4, 0.01, '%', { pct: true }), damping: P('Damping', 0, 1, 0.4, 0.01, '%', { pct: true }), width: P('Width', 0, 1, 0.8, 0.01, '%', { pct: true }), mix: MIXP(0.3) } },
  // ---- Delay
  pingpong: { name: 'Ping-Pong Delay', category: 'delay', tag: 'Delay', desc: 'Echoes bounce between left and right.', params: { time: P('Time', 0.02, 1.5, 0.3, 0.005, 's'), feedback: P('Feedback', 0, 0.95, 0.45, 0.01, '%', { pct: true }), tone: P('Tone', 500, 16000, 6000, 50, 'Hz', { log: true }), mix: MIXP(0.25) } },
  dualDelay: { name: 'Dual Stereo Delay', category: 'delay', tag: 'Delay', desc: 'Independent left and right delay times (e.g. 1/8 left, dotted 1/8 right).',
    params: { timeL: P('Left time', 0.02, 1.5, 0.25, 0.005, 's'), timeR: P('Right time', 0.02, 1.5, 0.375, 0.005, 's'), feedback: P('Feedback', 0, 0.9, 0.35, 0.01, '%', { pct: true }), tone: P('Tone', 500, 16000, 7000, 50, 'Hz', { log: true }), mix: MIXP(0.25) } },
  analogDelay: { name: 'Analog Delay', category: 'delay', tag: 'Delay', desc: 'Bucket-brigade style: warm, dark repeats that soften as they fade, with gentle modulation.',
    params: { time: P('Time', 0.03, 0.8, 0.35, 0.005, 's'), feedback: P('Repeats', 0, 0.9, 0.45, 0.01, '%', { pct: true }), tone: P('Tone', 600, 5000, 2200, 50, 'Hz', { log: true }), mod: P('Modulation', 0, 1, 0.25, 0.01, '%', { pct: true }), mix: MIXP(0.25) } },
  digitalDelay: { name: 'Digital Delay', category: 'delay', tag: 'Delay', desc: 'Clean, full-bandwidth repeats that stay exactly like the original.',
    params: { time: P('Time', 0.01, 2, 0.4, 0.005, 's'), feedback: P('Feedback', 0, 0.95, 0.35, 0.01, '%', { pct: true }), mix: MIXP(0.25) } },
  slapback: { name: 'Slapback', category: 'delay', tag: 'Delay', desc: 'One short echo (60–180 ms) — the classic rockabilly / rap ad-lib slap.',
    params: { time: P('Time', 0.04, 0.2, 0.11, 0.001, 's'), tone: P('Tone', 1000, 12000, 4500, 50, 'Hz', { log: true }), mix: MIXP(0.3) } },
  reverseDelay: { name: 'Reverse Delay', category: 'delay', tag: 'Delay', worklet: true, desc: 'Echoes play backwards: every segment of the input is repeated reversed.',
    params: { time: P('Segment', 0.1, 1, 0.5, 0.01, 's'), feedback: P('Feedback', 0, 0.8, 0.3, 0.01, '%', { pct: true }), mix: MIXP(0.35) } },
  multitap: { name: 'Multi-Tap Delay', category: 'delay', tag: 'Delay', desc: 'Four echoes at their own times and levels, spread across the stereo field.',
    params: { tap1: P('Tap 1', 0.02, 1.5, 0.125, 0.005, 's'), tap2: P('Tap 2', 0.02, 1.5, 0.25, 0.005, 's'), tap3: P('Tap 3', 0.02, 1.5, 0.375, 0.005, 's'), tap4: P('Tap 4', 0.02, 1.5, 0.5, 0.005, 's'), decay: P('Decay', 0, 1, 0.6, 0.01, '%', { pct: true }), tone: P('Tone', 500, 16000, 6000, 50, 'Hz', { log: true }), mix: MIXP(0.3) } },
  // ---- EQ
  parametric: { name: 'Parametric EQ', category: 'eq', tag: 'Equalizer', desc: 'Four fully adjustable bands (frequency, gain, Q) plus low and high cut.',
    params: { lowCut: P('Low cut', 20, 500, 20, 1, 'Hz', { log: true }), f1: P('Band 1 freq', 30, 500, 100, 1, 'Hz', { log: true }), g1: P('Band 1 gain', -18, 18, 0, 0.5, 'dB'), q1: P('Band 1 Q', 0.2, 10, 0.8, 0.01),
      f2: P('Band 2 freq', 100, 3000, 500, 5, 'Hz', { log: true }), g2: P('Band 2 gain', -18, 18, 0, 0.5, 'dB'), q2: P('Band 2 Q', 0.2, 10, 1, 0.01),
      f3: P('Band 3 freq', 500, 8000, 2500, 10, 'Hz', { log: true }), g3: P('Band 3 gain', -18, 18, 0, 0.5, 'dB'), q3: P('Band 3 Q', 0.2, 10, 1, 0.01),
      f4: P('Band 4 freq', 2000, 18000, 9000, 50, 'Hz', { log: true }), g4: P('Band 4 gain', -18, 18, 0, 0.5, 'dB'), q4: P('Band 4 Q', 0.2, 10, 0.8, 0.01), highCut: P('High cut', 2000, 20000, 20000, 50, 'Hz', { log: true }) } },
  eq5: { name: '5-Band EQ', category: 'eq', tag: 'Equalizer', desc: 'Low shelf, three sweepable mids and a high shelf.',
    params: { low: P('Low', -15, 15, 0, 0.5, 'dB'), lowFreq: P('Low freq', 40, 400, 100, 1, 'Hz', { log: true }), lm: P('Low-mid', -15, 15, 0, 0.5, 'dB'), lmFreq: P('Low-mid freq', 150, 1200, 400, 5, 'Hz', { log: true }),
      mid: P('Mid', -15, 15, 0, 0.5, 'dB'), midFreq: P('Mid freq', 500, 4000, 1200, 10, 'Hz', { log: true }), hm: P('High-mid', -15, 15, 0, 0.5, 'dB'), hmFreq: P('High-mid freq', 1500, 9000, 3500, 50, 'Hz', { log: true }),
      high: P('High', -15, 15, 0, 0.5, 'dB'), highFreq: P('High freq', 4000, 16000, 9000, 50, 'Hz', { log: true }) } },
  eq8: { name: '8-Band EQ', category: 'eq', tag: 'Equalizer', desc: 'Eight sweepable bands: low shelf, six bells and a high shelf, one gain knob each.',
    params: Object.fromEntries([[60, 'Low shelf'], [150, 'Band 2'], [350, 'Band 3'], [800, 'Band 4'], [1800, 'Band 5'], [3500, 'Band 6'], [7000, 'Band 7'], [12000, 'High shelf']].flatMap(([f, l], i) => [[`g${i + 1}`, P(`${l} gain`, -15, 15, 0, 0.5, 'dB')], [`f${i + 1}`, P(`${l} freq`, f / 2, Math.min(20000, f * 2), f, f < 1000 ? 1 : 10, 'Hz', { log: true })]])) },
  dynamicEq: { name: 'Dynamic EQ', category: 'eq', tag: 'Equalizer', worklet: true, desc: 'An EQ band that only cuts when that band gets too loud — tames harshness or boominess only when it happens.',
    params: { frequency: P('Frequency', 60, 12000, 3000, 10, 'Hz', { log: true }), q: P('Q', 0.3, 8, 1.5, 0.01), threshold: P('Threshold', -60, 0, -30, 1, 'dB'), ratio: P('Ratio', 1, 10, 3, 0.1, ':1'), range: P('Max cut', -24, 0, -9, 0.5, 'dB'), attack: P('Attack', 0.5, 50, 5, 0.5, 'ms'), release: P('Release', 20, 800, 120, 5, 'ms') } },
  bandpass: { name: 'Band-Pass Filter', category: 'eq', tag: 'Filter', desc: 'Keeps only a band around the centre frequency.', params: { frequency: P('Centre', 60, 12000, 1000, 10, 'Hz', { log: true }), q: P('Width (Q)', 0.2, 20, 1, 0.01) } },
  notch: { name: 'Notch Filter', category: 'eq', tag: 'Filter', desc: 'Removes a narrow band — hum (50/60 Hz) or a ringing resonance.', params: { frequency: P('Frequency', 30, 16000, 60, 1, 'Hz', { log: true }), q: P('Narrowness (Q)', 0.5, 40, 10, 0.1) } },
  // ---- Dynamics
  multiband: { name: 'Multiband Compressor', category: 'dynamics', tag: 'Compressor', desc: 'Three bands (low / mid / high) compressed separately, then summed.',
    params: { lowX: P('Low/mid split', 60, 600, 200, 5, 'Hz', { log: true }), highX: P('Mid/high split', 1500, 10000, 4000, 50, 'Hz', { log: true }), lowThr: P('Low threshold', -50, 0, -24, 1, 'dB'), midThr: P('Mid threshold', -50, 0, -22, 1, 'dB'), highThr: P('High threshold', -50, 0, -26, 1, 'dB'), ratio: P('Ratio', 1, 10, 3, 0.1, ':1'), makeup: P('Makeup', 0, 18, 3, 0.5, 'dB') } },
  expander: { name: 'Expander', category: 'dynamics', tag: 'Expander', worklet: true, desc: 'Downward expander: makes quiet parts quieter (gentler than a gate).',
    params: { threshold: P('Threshold', -80, 0, -40, 1, 'dB'), ratio: P('Ratio', 1, 8, 2, 0.1, ':1'), attack: P('Attack', 0.1, 50, 3, 0.1, 'ms'), release: P('Release', 10, 1000, 120, 5, 'ms'), range: P('Range', -80, 0, -30, 1, 'dB') } },
  transient: { name: 'Transient Shaper', category: 'dynamics', tag: 'Transients', worklet: true, desc: 'More or less attack and sustain, independent of level — punchier drums, softer plucks.',
    params: { attack: P('Attack', -1, 1, 0.4, 0.01), sustain: P('Sustain', -1, 1, 0, 0.01), speed: P('Speed', 0, 1, 0.5, 0.01, '%', { pct: true }) } },
  sidechain: { name: 'Sidechain Compressor', category: 'dynamics', tag: 'Sidechain', worklet: true, desc: 'Ducks this track whenever another track (the key, e.g. the kick or the vocal) plays.',
    params: { source: { label: 'Key track', type: 'track', def: '' }, threshold: P('Threshold', -60, 0, -24, 1, 'dB'), ratio: P('Ratio', 1, 20, 6, 0.1, ':1'), attack: P('Attack', 0.5, 50, 5, 0.5, 'ms'), release: P('Release', 20, 1000, 160, 5, 'ms') } },
  // 1.6.6
  rider: { name: 'Vocal Rider', category: 'dynamics', tag: 'Leveler', worklet: true, desc: 'Rides the vocal level like an engineer on the fader: slowly turns quiet lines up and loud lines down toward a target (no pumping, no distortion). Silence is left alone.',
    params: { target: P('Target', -30, -6, -18, 0.5, 'dB'), range: P('Range', 0, 12, 6, 0.5, 'dB'), speed: P('Speed', 50, 1000, 300, 5, 'ms'), mix: MIXP(1) } },
  maximizer: { name: 'Maximizer', category: 'dynamics', tag: 'Limiter', desc: 'Loudness maximizer: lowers the threshold to push level up into a transparent brick-wall ceiling.',
    params: { threshold: P('Threshold', -18, 0, -4, 0.1, 'dB'), ceiling: P('Ceiling', -3, 0, -0.3, 0.1, 'dB'), release: P('Release', 10, 500, 60, 1, 'ms'), character: P('Warmth', 0, 1, 0.2, 0.01, '%', { pct: true }) } },
  // ---- Modulation
  tremolo: { name: 'Tremolo', category: 'modulation', tag: 'Modulation', desc: 'Rhythmic volume pulsing.', params: { rate: P('Rate', 0.1, 20, 5, 0.1, 'Hz'), depth: P('Depth', 0, 1, 0.6, 0.01, '%', { pct: true }), shape: CHOICE('Shape', [['sine', 'Sine'], ['triangle', 'Triangle'], ['square', 'Square']], 'sine') } },
  vibrato: { name: 'Vibrato', category: 'modulation', tag: 'Modulation', desc: 'Pitch wobble from a modulated delay (fully wet).', params: { rate: P('Rate', 0.1, 12, 5.5, 0.1, 'Hz'), depth: P('Depth', 0, 1, 0.35, 0.01, '%', { pct: true }) } },
  rotary: { name: 'Rotary Speaker', category: 'modulation', tag: 'Modulation', desc: 'Spinning horn + drum speaker cabinet: doppler pitch, amplitude swirl and stereo motion.',
    params: { speed: CHOICE('Speed', [['slow', 'Chorale (slow)'], ['fast', 'Tremolo (fast)']], 'slow'), depth: P('Depth', 0, 1, 0.6, 0.01, '%', { pct: true }), mix: MIXP(0.8) } },
  autopan: { name: 'Auto Pan', category: 'modulation', tag: 'Stereo', desc: 'Moves the sound left and right.', params: { rate: P('Rate', 0.05, 10, 0.5, 0.05, 'Hz'), depth: P('Depth', 0, 1, 0.8, 0.01, '%', { pct: true }) } },
  // ---- Creative
  lofi: { name: 'Lo-Fi', category: 'creative', tag: 'Lo-fi', worklet: true, desc: 'Dusty, narrow, slightly crushed sound with tape wobble.',
    params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), amount: P('Amount', 0, 1, 0.5, 0.01, '%', { pct: true }), bits: P('Bits', 4, 16, 10, 1, 'bit'), tone: P('Tone', 1500, 9000, 4000, 50, 'Hz', { log: true }), wobble: P('Wobble', 0, 1, 0.3, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  radio: { name: 'Radio', category: 'creative', tag: 'Character', desc: 'Old AM/transistor radio: narrow band, crunchy and a little noisy.', params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Drive', 0, 1, 0.4, 0.01, '%', { pct: true }), noise: P('Noise', 0, 1, 0.2, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  telephone: { name: 'Telephone', category: 'creative', tag: 'Character', desc: 'Phone-line voice: 300 Hz – 3.4 kHz band with a little grit.', params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Grit', 0, 1, 0.25, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  robot: { name: 'Robot Voice', category: 'creative', tag: 'Character', desc: 'Metallic robot: ring modulation plus a short comb resonance.', params: { freq: P('Ring freq', 20, 400, 60, 1, 'Hz', { log: true }), metal: P('Metal', 0, 0.95, 0.5, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  alien: { name: 'Alien Voice', category: 'creative', tag: 'Character', worklet: true, desc: 'Pitched and formant-shifted voice with ring-mod shimmer.', params: { pitch: P('Pitch', -12, 12, 5, 1, 'st'), formant: P('Formant', -6, 6, -3, 0.1, 'st'), ring: P('Ring mod', 0, 1, 0.3, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  deepVoice: { name: 'Deep Voice', category: 'creative', tag: 'Character', worklet: true, desc: 'Lower, bigger voice: pitch and formants down plus low-end weight.', params: { pitch: P('Pitch', -12, 0, -4, 1, 'st'), formant: P('Formant', -6, 0, -2, 0.1, 'st'), weight: P('Weight', 0, 1, 0.5, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  brightVoice: { name: 'Bright Voice', category: 'creative', tag: 'Character', desc: 'Lighter, airier voice: low cut, presence and air boost with a harmonic exciter.', params: { amount: P('Amount', 0, 1, 0.6, 0.01, '%', { pct: true }), air: P('Air', 0, 1, 0.6, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  glitch: { name: 'Glitch', category: 'creative', tag: 'Glitch', worklet: true, tempoSync: true, desc: 'Random beat-synced repeats, reverses and half-speed drops.',
    params: { bpm: BPM, division: CHOICE('Grid', [[1, '1 beat'], [0.5, '1/8'], [0.25, '1/16'], [2, '2 beats']], 0.5), chance: P('Chance', 0, 1, 0.4, 0.01, '%', { pct: true }), seed: P('Variation', 1, 99, 7, 1), mix: MIXP(1) } },
  stutter: { name: 'Stutter', category: 'creative', tag: 'Glitch', worklet: true, tempoSync: true, desc: 'Beat-synced repeats: the start of each window is repeated to fill it (set the Tempo to your song).',
    params: { bpm: BPM, division: CHOICE('Window', [[1, '1 beat'], [2, '2 beats'], [4, '1 bar'], [0.5, '1/8']], 1), slice: CHOICE('Slice', [[0.25, '1/16'], [0.125, '1/32'], [0.5, '1/8']], 0.25), chance: P('Chance', 0, 1, 0.5, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  vinyl: { name: 'Vinyl', category: 'creative', tag: 'Lo-fi', worklet: true, desc: 'Record-player sound: crackle, hiss, rumble, wow and a softened top end.',
    params: { crackle: P('Crackle', 0, 1, 0.4, 0.01, '%', { pct: true }), hiss: P('Hiss', 0, 1, 0.2, 0.01, '%', { pct: true }), wow: P('Wow', 0, 1, 0.25, 0.01, '%', { pct: true }), tone: P('Tone', 2000, 16000, 7000, 50, 'Hz', { log: true }), mix: MIXP(1) } },
  tapestop: { name: 'Tape Stop', category: 'creative', tag: 'Glitch', worklet: true, tempoSync: true, desc: 'Every few bars the music slows to a halt like a tape machine losing power, then snaps back on the next bar (set the Tempo to your song).',
    params: { bpm: BPM, every: CHOICE('Every', [[1, '1 bar'], [2, '2 bars'], [4, '4 bars'], [8, '8 bars']], 4), length: CHOICE('Stop length', [[0.5, '1/8'], [1, '1 beat'], [2, '2 beats'], [4, '1 bar']], 1), curve: P('Curve', 0, 1, 0.5, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  bitcrusher: { name: 'Bitcrusher', category: 'creative', tag: 'Lo-fi', worklet: true, desc: 'Reduces bit depth and sample rate for digital grit.', params: { bits: P('Bits', 1, 16, 6, 1, 'bit'), downsample: P('Downsample', 1, 40, 6, 1, 'x'), aliasing: P('Aliasing', 0, 1, 0, 0.01, '%', { pct: true }), mix: MIXP(1) } },
  overdrive: { name: 'Overdrive', category: 'creative', tag: 'Drive', desc: 'Warm amp-style overdrive with a mid push before the clipper.', params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), drive: P('Drive', 0, 1, 0.45, 0.01, '%', { pct: true }), tone: P('Tone', 800, 12000, 4000, 50, 'Hz', { log: true }), output: P('Output', -24, 12, 0, 0.5, 'dB'), mix: MIXP(1) } },
  fuzz: { name: 'Fuzz', category: 'creative', tag: 'Drive', desc: 'Square-ish, buzzing fuzz.', params: { autoGain: CHOICE('Auto gain', [[1, 'On'], [0, 'Off']], 1), fuzz: P('Fuzz', 0, 1, 0.7, 0.01, '%', { pct: true }), tone: P('Tone', 500, 10000, 3000, 50, 'Hz', { log: true }), output: P('Output', -24, 6, 0, 0.5, 'dB'), mix: MIXP(1) } },
});

/* ======================= 1.7.0 Studio rack (the per-track effects sheet) ======================= */
// Ten "big knob" effects for the track effects sheet: each shows 2-3 knobs (`knobs`) that drive real DSP built from the
// existing engines (expander, split-band compressor, modulated delays, biquads, convolution reverb, transient shaper,
// oversampled shaper, YIN/PSOLA auto-tune and harmony). `visual` picks the live meter in the sheet: 'spectrum' (output
// spectrum from an AnalyserNode) or 'gr' (gain change, dB, measured from the effect's input and output).
const K = (label, def) => P(label, 0, 1, def, 0.01, '', { knob: true });
export const RACK_TYPES = ['noiseRemover', 'deEsser', 'chorusPro', 'eqTone', 'sweepFilter', 'balancer', 'roomVerb', 'mDelay', 'punch', 'tunePro'];
export const TUNE_STYLES = [['classic', 'Classic'], ['duet', 'Duet'], ['choir', 'Choir'], ['natural', 'Natural'], ['thin', 'Thin']];
Object.assign(EFFECTS, {
  noiseRemover: { name: 'Noise remover', category: 'vocal', tag: 'Noise', worklet: true, rack: true, icon: 'noise', visual: 'gr', knobs: ['amount', 'fade'],
    desc: 'Turns background noise down between phrases: a rumble cut plus a downward expander whose threshold and depth follow Amount; Fade sets how gently the noise fades out.',
    params: { amount: K('Amount', 0.5), fade: K('Fade', 0.48) } },
  deEsser: { name: 'De-esser', category: 'vocal', tag: 'De-esser', rack: true, icon: 'deess', visual: 'gr', knobs: ['amount', 'tone'],
    desc: 'Split-band de-esser: only the sibilant band is compressed. Tone moves the band from 4 kHz (lisps, dark voices) to 10 kHz (airy "s").',
    params: { amount: K('Amount', 0.5), tone: K('Tone', 0.5) } },
  chorusPro: { name: 'Chorus', category: 'modulation', tag: 'Chorus', rack: true, icon: 'chorus', visual: 'spectrum', knobs: ['depth', 'speed'],
    desc: 'Two modulated voices left and right for a wide, thick sound.',
    params: { depth: K('Depth', 0.48), speed: K('Speed', 0.66) } },
  eqTone: { name: 'EQ', category: 'eq', tag: 'EQ', rack: true, icon: 'eq', visual: 'spectrum', knobs: ['low', 'mid', 'high'],
    desc: 'Three-band tone control: low shelf (120 Hz), mid bell (1.5 kHz) and high shelf (6 kHz).',
    params: { low: P('Low', -12, 12, 0, 0.5, 'dB', { knob: true }), mid: P('Mid', -12, 12, 0, 0.5, 'dB', { knob: true }), high: P('High', -12, 12, 0, 0.5, 'dB', { knob: true }) } },
  sweepFilter: { name: 'Filter', category: 'eq', tag: 'Filter', rack: true, icon: 'filter', visual: 'spectrum', knobs: ['cutoff', 'resonance'],
    desc: 'DJ-style filter: centre = open, left = low-pass (darker), right = high-pass (thinner). Resonance adds a peak at the cutoff.',
    params: { cutoff: K('Cutoff', 0.5), resonance: K('Resonance', 0.2) } },
  balancer: { name: 'Balancer', category: 'dynamics', tag: 'Leveler', rack: true, icon: 'balancer', visual: 'gr', knobs: ['amount', 'volume'],
    desc: 'Smooth vocal compressor that evens out loud and quiet words; the lost level is made up automatically. Volume trims the output (50 = 0 dB).',
    params: { amount: K('Amount', 0.5), volume: K('Volume', 0.5) } },
  roomVerb: { name: 'Reverb', category: 'reverb', tag: 'Reverb', rack: true, icon: 'reverb', visual: 'spectrum', knobs: ['amount', 'length', 'darkness'],
    desc: 'Convolution reverb: Amount is the wet level, Length the decay and room size, Darkness rolls off the bright tail.',
    params: { amount: K('Amount', 0.3), length: K('Length', 0.3), darkness: K('Darkness', 0.24) } },
  mDelay: { name: 'M-Delay', category: 'delay', tag: 'Delay', rack: true, icon: 'delay', visual: 'spectrum', knobs: ['amount', 'time', 'feedback'],
    desc: 'Stereo multi-echo that bounces left and right; the repeats get darker as they fade.',
    params: { amount: K('Amount', 0.25), time: K('Time', 0.35), feedback: K('Feedback', 0.35) } },
  punch: { name: 'Punch', category: 'dynamics', tag: 'Punch', worklet: true, rack: true, icon: 'punch', visual: 'gr', knobs: ['punch', 'grit', 'volume'],
    desc: 'Transient shaper for more attack, plus level-matched saturation (Grit) and an output trim (Volume, 50 = 0 dB).',
    params: { punch: K('Punch', 0.39), grit: K('Grit', 0), volume: K('Volume', 0.54) } },
  tunePro: { name: 'Pitch correction', category: 'vocal', tag: 'Auto-tune', worklet: true, rack: true, icon: 'tune', visual: 'pitch', knobs: ['strength'],
    desc: 'Real-time pitch correction to a key and scale. Classic = hard, modern tune; Natural = slow and transparent; Duet adds a harmony a third above; Choir stacks harmonies; Thin = brighter, smaller voice.',
    params: { style: CHOICE('Style', TUNE_STYLES, 'classic'), strength: K('Strength', 0.8), key: CHOICE('Key', NOTE_NAMES.map((n, i) => [i, n]), 0), scale: CHOICE('Scale', [['major', 'Major'], ['minor', 'Minor']], 'major') } },
});
/** pitch-correction style -> the real engine settings (auto-tune + harmony + tone) */
export function tuneStyle(style, strength = 0.8) {
  const s = Math.max(0, Math.min(1, strength));
  const base = { classic: { speed: 4 + (1 - s) * 30, humanize: 0, formant: 0 }, natural: { speed: 70 + (1 - s) * 110, humanize: 0.55, formant: 0 },
    duet: { speed: 18, humanize: 0.2, formant: 0 }, choir: { speed: 18, humanize: 0.25, formant: 0 }, thin: { speed: 24, humanize: 0.1, formant: 2.6 } }[style] || { speed: 20, humanize: 0, formant: 0 };
  const harmony = style === 'duet' ? { thirdUp: 0.55, width: 0.7 } : style === 'choir' ? { thirdUp: 0.42, fifthUp: 0.34, octaveDown: 0.32, octaveUp: 0.16, width: 1 } : null;
  return { ...base, strength: s, harmony, highpass: style === 'thin' ? 260 : 0 };
}

// 1.7.1 professional editors: full-control reverb, delay, compressor, 10-band EQ and an exciter (real Web Audio DSP in
// audio/effects.js). Character = the impulse model (room / hall / plate / studio / spring / reverse).
const EQ10_F = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ10_BANDS = EQ10_F;
const eq10Params = { hp: P('High-pass', 20, 1000, 20, 1, 'Hz', { log: true }), lp: P('Low-pass', 1000, 20000, 20000, 10, 'Hz', { log: true }) };
EQ10_F.forEach((f, i) => { const n = i + 1; eq10Params['f' + n] = P(`Band ${n} freq`, 20, 20000, f, 1, 'Hz', { log: true }); eq10Params['g' + n] = P(`Band ${n} gain`, -15, 15, 0, 0.5, 'dB'); eq10Params['q' + n] = P(`Band ${n} Q`, 0.3, 8, 1.1, 0.01); });
export const DELAY_SYNC = [[0, 'Off'], [2, '1/2'], [1, '1/4'], [0.6667, '1/4 T'], [0.75, '1/8 dotted'], [0.5, '1/8'], [0.3333, '1/8 T'], [0.25, '1/16']];
export const REVERB_CHARACTERS = [['room', 'Room'], ['hall', 'Hall'], ['plate', 'Plate'], ['studio', 'Studio'], ['spring', 'Spring'], ['reverse', 'Reverse'], ['chamber', 'Chamber']];
Object.assign(EFFECTS, {
  proReverb: { name: 'Reverb', category: 'space', tag: 'Reverb', icon: 'reverb', pro: true, visual: 'room',
    desc: 'Add space and depth: convolution reverb with room size, decay, pre-delay, damping, stereo width, high/low cut, early reflections and freeze.',
    params: { mix: P('Mix', 0, 1, 0.4, 0.01, '%', { pct: true, knob: true }), size: P('Size', 0, 1, 0.7, 0.01, '%', { pct: true, knob: true }), decay: P('Decay', 0.2, 12, 2.5, 0.1, 's', { knob: true }),
      preDelay: P('Pre-delay', 0, 0.25, 0.02, 0.001, 's', { knob: true }), damping: P('Damping', 0, 1, 0.5, 0.01, '%', { pct: true, knob: true }), width: P('Width', 0, 1.5, 1, 0.01, '%', { pct: true, knob: true }),
      highCut: P('High cut', 1000, 20000, 8000, 10, 'Hz', { log: true }), lowCut: P('Low cut', 20, 1000, 20, 1, 'Hz', { log: true }),
      early: P('Early reflections', 0, 1, 0.35, 0.01, '%', { pct: true }), freeze: CHOICE('Freeze', [[0, 'Off'], [1, 'On']], 0), character: CHOICE('Character', REVERB_CHARACTERS, 'room') } },
  proDelay: { name: 'Delay', category: 'space', tag: 'Delay', icon: 'delay', pro: true, visual: 'delay', tempoSyncParam: true,
    desc: 'Create echoes: time or BPM-synced divisions, feedback, stereo width, ping-pong and high/low cut on the repeats.',
    params: { mix: P('Mix', 0, 1, 0.25, 0.01, '%', { pct: true, knob: true }), feedback: P('Feedback', 0, 0.95, 0.35, 0.01, '%', { pct: true, knob: true }), time: P('Time', 0.02, 2, 0.375, 0.005, 's', { knob: true }),
      width: P('Stereo width', 0, 1, 0.6, 0.01, '%', { pct: true, knob: true }), pingpong: CHOICE('Ping-pong', [[0, 'Off'], [1, 'On']], 0),
      highCut: P('High cut', 500, 20000, 6000, 10, 'Hz', { log: true }), lowCut: P('Low cut', 20, 2000, 120, 1, 'Hz', { log: true }), sync: CHOICE('BPM sync', DELAY_SYNC, 0), bpm: BPM } },
  proComp: { name: 'Compressor Pro', category: 'dynamics', tag: 'Compressor', icon: 'balancer', pro: true, visual: 'gr',
    desc: 'Control dynamics: threshold, ratio, attack, release, knee, make-up gain, parallel mix and a live gain-reduction meter.',
    params: { threshold: P('Threshold', -60, 0, -20, 0.5, 'dB', { knob: true }), ratio: P('Ratio', 1, 20, 4, 0.1, ':1', { knob: true }), attack: P('Attack', 0, 200, 10, 0.5, 'ms', { knob: true }),
      release: P('Release', 10, 1000, 150, 1, 'ms', { knob: true }), knee: P('Knee', 0, 40, 6, 1, 'dB', { knob: true }), makeup: P('Make-up', 0, 24, 3, 0.5, 'dB', { knob: true }), mix: P('Mix', 0, 1, 1, 0.01, '%', { pct: true, knob: true }) } },
  eq10: { name: 'EQ (10-Band)', category: 'tone', tag: 'Equalizer', icon: 'eq', pro: true, visual: 'eq',
    desc: 'Shape and balance your sound: ten fully parametric bands (frequency, gain, Q), high-pass and low-pass, with a live spectrum analyzer.', params: eq10Params },
  exciter: { name: 'Exciter', category: 'polish', tag: 'Exciter', icon: 'eq', pro: true,
    desc: 'Adds harmonic sparkle above a frequency (high-pass -> soft saturation -> blended back in) for presence and air.',
    params: { amount: P('Amount', 0, 1, 0.35, 0.01, '%', { pct: true, knob: true }), freq: P('Frequency', 1500, 12000, 4500, 50, 'Hz', { log: true, knob: true }), drive: P('Harmonics', 0, 1, 0.5, 0.01, '%', { pct: true, knob: true }) } },
});
/** 1.7.1 AutoTune modes (the AutoPitch editor's Natural / Modern Pop / R&B / Rap / Hard Tune / Robotic chips) */
export const AUTOTUNE_MODES = {
  natural: { label: 'Natural', strength: 0.6, speed: 80, humanize: 0.55, flex: 0.45, transition: 60, vibrato: 0, preserve: 1 },
  pop: { label: 'Modern Pop', strength: 0.88, speed: 20, humanize: 0.25, flex: 0.1, transition: 25, vibrato: 0, preserve: 1 },
  rnb: { label: 'R&B', strength: 0.75, speed: 45, humanize: 0.5, flex: 0.3, transition: 70, vibrato: 12, preserve: 1 },
  rap: { label: 'Rap', strength: 0.9, speed: 12, humanize: 0.1, flex: 0, transition: 10, vibrato: 0, preserve: 1 },
  hard: { label: 'Hard Tune', strength: 1, speed: 0, humanize: 0, flex: 0, transition: 0, vibrato: 0, preserve: 1 },
  robotic: { label: 'Robotic', strength: 1, speed: 0, humanize: 0, flex: 0, transition: 0, vibrato: 0, preserve: 0, scale: 'chromatic' },
};
export const delaySeconds = q => (Number(q.sync) > 0 ? Math.min(2, (60 / (q.bpm || 120)) * Number(q.sync)) : q.time);

// Every effect gets a wet/dry Mix. Effects that have no mix of their own get one that the engine applies around them
// (dry path delayed by the effect's latency) — `autoMix`.
for (const d of Object.values(EFFECTS)) if (!d.params.mix) { d.params.mix = MIXP(1); d.autoMix = true; }

/** per-effect presets (the Reset button returns to the defaults) */
const PRE = {
  autotune: AUTOTUNE_PRESETS_REF(), pitchcorrect: { Gentle: { strength: 0.4, speed: 150 }, Natural: { strength: 0.6, speed: 90 }, Tight: { strength: 0.85, speed: 40 } },
  pitch: { 'Octave up': { semitones: 12 }, 'Octave down': { semitones: -12 }, 'Chipmunk': { semitones: 7, formant: 3 }, 'Monster': { semitones: -7, formant: -3 } },
  formant: { Bigger: { formant: -3 }, Smaller: { formant: 3 }, Child: { formant: 5 }, Giant: { formant: -6 } },
  harmony: { 'Third above': { thirdUp: 0.6, lead: 1 }, 'Octaves': { octaveUp: 0.4, octaveDown: 0.5 }, 'Choir': { thirdUp: 0.4, fifthUp: 0.35, octaveDown: 0.3, width: 1 } },
  doubler: { Subtle: { amount: 0.3, detune: 0.25 }, Wide: { amount: 0.6, spread: 1 }, Thick: { amount: 0.8, detune: 0.7, delay: 30 } },
  vocalcomp: { Gentle: { amount: 0.3, speed: 'slow' }, Pop: { amount: 0.6, speed: 'medium' }, 'Rap upfront': { amount: 0.85, speed: 'fast' } },
  deesser: { Soft: { threshold: -24, amount: 4 }, Standard: { threshold: -28, amount: 8 }, Strong: { threshold: -36, amount: 14 } },
  gate: { 'Quiet room': { threshold: -55 }, 'Noisy room': { threshold: -38, range: -40 }, 'Tight drums': { threshold: -30, release: 60 } },
  enhancer: { Subtle: { amount: 0.3 }, Polish: { amount: 0.55 }, Radio: { amount: 0.85, presence: 0.8, air: 0.7 } },
  clarity: { Light: { amount: 0.3 }, Clear: { amount: 0.6 }, 'Boxy room fix': { amount: 0.8, mudFreq: 400 } },
  breath: { Light: { reduction: -8 }, Medium: { reduction: -18 }, Remove: { reduction: -40, sensitivity: 0.4 } },
  saturation: { Warm: { drive: 0.3, mix: 0.5 }, Tape: { drive: 0.5, mix: 0.7 }, Hot: { drive: 0.85, mix: 0.8 } },
  reverb: { 'Small room': { decay: 0.8, size: 0.3, mix: 0.18 }, 'Big room': { decay: 2.2, size: 0.8, mix: 0.25 } },
  studioReverb: { Booth: { decay: 0.5, size: 0.2 }, 'Live room': { decay: 1.2, size: 0.5 } },
  hallReverb: { 'Concert hall': { decay: 3.2 }, Cathedral: { decay: 6, preDelay: 0.06, size: 1 } },
  plateReverb: { 'Vocal plate': { decay: 1.6, mix: 0.2 }, 'Bright plate': { decay: 2.4, damping: 0.1 } },
  springReverb: { 'Surf': { decay: 2.6, mix: 0.4 }, 'Amp spring': { decay: 1.6, mix: 0.25 } },
  shimmer: { Heaven: { decay: 6, shimmer: 0.5, mix: 0.45 }, Subtle: { decay: 3, shimmer: 0.25, mix: 0.25 } },
  reverseReverb: { Swell: { decay: 2.5, mix: 0.4 }, 'Ghost': { decay: 4, mix: 0.5 } },
  convolution: { Chamber: { ir: 'chamber' }, Church: { ir: 'church', decay: 5 }, Studio: { ir: 'studio', decay: 0.9 } },
  earlyRef: { Booth: { size: 0.15 }, Room: { size: 0.45 }, Hall: { size: 0.9, mix: 0.35 } },
  delay: { '1/8 @ 120': { time: 0.25 }, '1/4 @ 120': { time: 0.5 }, Long: { time: 0.75, feedback: 0.5 } },
  pingpong: { '1/8 @ 120': { time: 0.25 }, Wide: { time: 0.375, feedback: 0.55 } },
  dualDelay: { 'Eighth + dotted': { timeL: 0.25, timeR: 0.375 }, Haas: { timeL: 0.02, timeR: 0.035, feedback: 0, mix: 0.4 } },
  echo: { 'Space echo': { time: 0.42, feedback: 0.55, wow: 0.4 }, Dub: { time: 0.375, feedback: 0.75, tone: 1800 } },
  analogDelay: { Warm: { feedback: 0.4 }, Dub: { feedback: 0.75, tone: 1500 } },
  digitalDelay: { Clean: { time: 0.4 }, Rhythmic: { time: 0.3, feedback: 0.5 } },
  slapback: { Rockabilly: { time: 0.12 }, Tight: { time: 0.07, mix: 0.25 } },
  reverseDelay: { Dreamy: { time: 0.6, mix: 0.4 }, Short: { time: 0.25 } },
  multitap: { 'Straight 1/8 @ 120': { tap1: 0.25, tap2: 0.5, tap3: 0.75, tap4: 1 }, Scatter: { tap1: 0.09, tap2: 0.21, tap3: 0.33, tap4: 0.57 } },
  eq3: { 'Vocal clarity': { low: -2, mid: 1.5, midFreq: 3000, high: 2 }, Warm: { low: 2, high: -2 } },
  geq: { Smile: { g100: 4, g200: 2, g400: -1, g800: -2, g1600: -1, g3200: 1, g6400: 3, g12800: 4 }, Telephone: { g100: -12, g200: -10, g800: 4, g1600: 5, g6400: -10, g12800: -12 } },
  parametric: { 'Vocal': { lowCut: 90, f2: 350, g2: -3, f3: 3000, g3: 3, f4: 10000, g4: 2 }, 'Kick punch': { f1: 60, g1: 4, f2: 400, g2: -4, f3: 3500, g3: 3 } },
  eq5: { 'Vocal': { low: -2, lm: -2, mid: 1, hm: 2.5, high: 2 }, Bass: { low: 3, lm: -2, hm: 1 } },
  eq8: { Bright: { g6: 2, g7: 3, g8: 4 }, Warm: { g1: 3, g2: 2, g7: -2, g8: -3 } },
  dynamicEq: { 'De-harsh 3 kHz': { frequency: 3000 }, 'Tame boom 150 Hz': { frequency: 150, q: 1, range: -8 }, 'Soft de-ess': { frequency: 7000, q: 2, range: -10 } },
  highpass: { 'Rumble cut': { frequency: 60 }, 'Vocal': { frequency: 100 }, 'Thin': { frequency: 300 } },
  lowpass: { 'Soft top': { frequency: 12000 }, 'Dark': { frequency: 4000 }, 'Muffled': { frequency: 1200 } },
  bandpass: { Telephone: { frequency: 1500, q: 1.2 }, Narrow: { frequency: 1000, q: 6 } },
  notch: { 'Hum 50 Hz': { frequency: 50, q: 12 }, 'Hum 60 Hz': { frequency: 60, q: 12 } },
  compressor: { Gentle: { threshold: -18, ratio: 2, attack: 20 }, Vocal: { threshold: -20, ratio: 4, attack: 8 }, Squash: { threshold: -30, ratio: 10, attack: 2, makeup: 10 } },
  multiband: { Glue: { ratio: 2 }, Vocal: { lowThr: -20, midThr: -24, highThr: -30, ratio: 3 }, Master: { ratio: 2.5, makeup: 2 } },
  limiter: { Safe: { gain: 0, ceiling: -1 }, Loud: { gain: 6, ceiling: -0.5 } },
  expander: { Gentle: { ratio: 1.5, range: -15 }, Tight: { ratio: 4, threshold: -35, range: -50 } },
  transient: { Punch: { attack: 0.6, sustain: -0.2 }, Soften: { attack: -0.6 }, 'More room': { sustain: 0.6 } },
  sidechain: { Pump: { threshold: -30, ratio: 10, release: 200 }, 'Duck under vocal': { threshold: -35, ratio: 3, release: 300 } },
  maximizer: { Streaming: { threshold: -3, ceiling: -1 }, Loud: { threshold: -7, ceiling: -0.3 } },
  rider: { Gentle: { range: 4, speed: 500 }, 'Upfront vocal': { target: -16, range: 8, speed: 250 }, Podcast: { target: -20, range: 10, speed: 400 } },
  tape: { 'Subtle tape': { drive: 0.2, bump: 1 }, 'Warm tape': { drive: 0.45, bump: 2, tone: 11000 }, 'Saturated': { drive: 0.75, bump: 2.5, tone: 9000 } },
  chorus: { Subtle: { mix: 0.25 }, Lush: { depth: 0.8, mix: 0.5 } },
  flanger: { Jet: { feedback: 0.8 }, Subtle: { depth: 0.3, mix: 0.3 } },
  phaser: { Slow: { rate: 0.2 }, Funky: { rate: 1.5, feedback: 0.6 } },
  tremolo: { Slow: { rate: 2 }, Chop: { rate: 8, shape: 'square', depth: 1 } },
  vibrato: { Subtle: { depth: 0.2 }, Wobbly: { rate: 7, depth: 0.6 } },
  rotary: { Chorale: { speed: 'slow' }, Tremolo: { speed: 'fast' } },
  autopan: { Slow: { rate: 0.25 }, Fast: { rate: 4 } },
  widener: { Wide: { width: 1.6 }, 'Mono to wide': { width: 1.4, haas: 12 } },
  lofi: { Dusty: { amount: 0.4 }, 'Cassette': { amount: 0.6, wobble: 0.6, bits: 12 }, Crushed: { amount: 0.9, bits: 6 } },
  radio: { AM: { drive: 0.5, noise: 0.3 }, Clean: { drive: 0.2, noise: 0 } },
  telephone: { Landline: { drive: 0.2 }, 'Bad line': { drive: 0.6 } },
  robot: { Classic: { freq: 60, metal: 0.5 }, Dalek: { freq: 30, metal: 0.7 } },
  alien: { Martian: { pitch: 5, formant: -3 }, Gremlin: { pitch: 9, formant: 4, ring: 0.5 } },
  deepVoice: { Deep: { pitch: -4 }, Giant: { pitch: -8, formant: -4, weight: 0.8 } },
  brightVoice: { Airy: { air: 0.8 }, 'Pop sheen': { amount: 0.8 } },
  glitch: { Light: { chance: 0.25 }, Chaos: { chance: 0.8, division: 0.25 } },
  stutter: { 'Beat repeat': { division: 1, slice: 0.25 }, Roll: { division: 2, slice: 0.125, chance: 1 } },
  vinyl: { 'Old record': { crackle: 0.6, hiss: 0.3, wow: 0.3 }, Clean: { crackle: 0.15, hiss: 0.1, wow: 0.1 } },
  tapestop: { 'End of phrase': { every: 4, length: 1 }, 'Slow drop': { every: 8, length: 4, curve: 0.2 } },
  bitcrusher: { '8-bit': { bits: 8, downsample: 4 }, Crushed: { bits: 4, downsample: 12 }, 'Retro (aliased)': { bits: 6, downsample: 10, aliasing: 1 } },
  distortion: { Crunch: { drive: 0.35, type: 'tube' }, Heavy: { drive: 0.8, type: 'hard' } },
  overdrive: { Light: { drive: 0.25 }, Crunch: { drive: 0.6 } },
  fuzz: { Vintage: { fuzz: 0.6, tone: 2500 }, Buzz: { fuzz: 0.95, tone: 5000 } },
};
function AUTOTUNE_PRESETS_REF() { return null; } // filled after AUTOTUNE_PRESETS is defined (below)
Object.assign(PRE, {
  noiseRemover: { Light: { amount: 0.3, fade: 0.6 }, Studio: { amount: 0.5, fade: 0.48 }, 'Noisy room': { amount: 0.8, fade: 0.3 } },
  deEsser: { Soft: { amount: 0.3, tone: 0.55 }, Standard: { amount: 0.55, tone: 0.5 }, 'Bright voice': { amount: 0.7, tone: 0.75 } },
  chorusPro: { Subtle: { depth: 0.25, speed: 0.3 }, Wide: { depth: 0.6, speed: 0.45 }, Wobble: { depth: 0.85, speed: 0.85 } },
  eqTone: { 'Vocal presence': { low: -2, mid: 1.5, high: 3 }, Warm: { low: 3, mid: 0, high: -2 }, 'Thin out': { low: -8, mid: 1, high: 2 } },
  sweepFilter: { 'Low-pass': { cutoff: 0.25, resonance: 0.3 }, 'High-pass': { cutoff: 0.72, resonance: 0.2 }, Telephone: { cutoff: 0.78, resonance: 0.6 } },
  balancer: { Gentle: { amount: 0.3, volume: 0.5 }, Vocal: { amount: 0.55, volume: 0.5 }, Upfront: { amount: 0.85, volume: 0.55 } },
  roomVerb: { Room: { amount: 0.22, length: 0.18, darkness: 0.3 }, Hall: { amount: 0.32, length: 0.6, darkness: 0.25 }, Dark: { amount: 0.38, length: 0.45, darkness: 0.8 } },
  mDelay: { Slap: { amount: 0.2, time: 0.08, feedback: 0 }, Eighth: { amount: 0.25, time: 0.26, feedback: 0.35 }, Dreamy: { amount: 0.35, time: 0.55, feedback: 0.6 } },
  punch: { Tight: { punch: 0.6, grit: 0.1, volume: 0.5 }, Grit: { punch: 0.4, grit: 0.6, volume: 0.5 }, Smash: { punch: 0.8, grit: 0.45, volume: 0.48 } },
  tunePro: { 'Hard tune': { style: 'classic', strength: 1 }, Natural: { style: 'natural', strength: 0.6 }, Duet: { style: 'duet', strength: 0.8 }, Choir: { style: 'choir', strength: 0.8 } },
});
Object.assign(PRE, {
  proReverb: { Natural: { mix: 0.25, size: 0.5, decay: 1.6, preDelay: 0.02, damping: 0.5, width: 1, highCut: 9000, lowCut: 120, early: 0.35, character: 'room' },
    'Large Hall': { mix: 0.35, size: 0.95, decay: 4.2, preDelay: 0.045, damping: 0.45, width: 1.2, highCut: 7000, lowCut: 150, early: 0.25, character: 'hall' },
    Plate: { mix: 0.28, size: 0.6, decay: 2.2, preDelay: 0.01, damping: 0.2, width: 1.1, highCut: 12000, lowCut: 180, early: 0, character: 'plate' },
    Room: { mix: 0.2, size: 0.35, decay: 0.9, preDelay: 0.008, damping: 0.55, width: 0.9, highCut: 8000, lowCut: 100, early: 0.55, character: 'room' },
    Studio: { mix: 0.18, size: 0.3, decay: 0.8, preDelay: 0.012, damping: 0.6, width: 1, highCut: 10000, lowCut: 140, early: 0.5, character: 'studio' },
    Spring: { mix: 0.3, size: 0.5, decay: 2.0, preDelay: 0.005, damping: 0.4, width: 0.8, highCut: 6000, lowCut: 200, early: 0, character: 'spring' },
    Reverse: { mix: 0.4, size: 0.8, decay: 2.8, preDelay: 0.03, damping: 0.4, width: 1.2, highCut: 9000, lowCut: 150, early: 0, character: 'reverse' } },
  proDelay: { 'Slap': { time: 0.09, feedback: 0.05, mix: 0.2, sync: 0, width: 0.3 }, 'Quarter': { sync: 1, feedback: 0.35, mix: 0.22 }, 'Eighth ping-pong': { sync: 0.5, pingpong: 1, feedback: 0.4, mix: 0.2, width: 1 },
    'Dotted eighth': { sync: 0.75, feedback: 0.45, mix: 0.22, width: 0.8 }, 'Dark tape': { time: 0.42, feedback: 0.55, highCut: 2500, lowCut: 200, mix: 0.25 }, 'Subtle': { sync: 0.5, feedback: 0.2, mix: 0.12 } },
  proComp: { Gentle: { threshold: -18, ratio: 2, attack: 25, release: 200, knee: 10, makeup: 2 }, Vocal: { threshold: -22, ratio: 4, attack: 8, release: 140, knee: 6, makeup: 4 },
    'Rap upfront': { threshold: -26, ratio: 6, attack: 3, release: 90, knee: 4, makeup: 6 }, 'Parallel smash': { threshold: -35, ratio: 12, attack: 1, release: 80, makeup: 10, mix: 0.4 }, Glue: { threshold: -14, ratio: 1.8, attack: 30, release: 300, knee: 12, makeup: 1 } },
  eq10: { 'Vocal Clean': { hp: 90, g2: -2, g4: -2.5, g7: 1.5, g8: 2, g9: 2.5 }, Warm: { g2: 2, g3: 2.5, g5: -1, g9: -1.5, g10: -2 }, Bright: { hp: 80, g8: 2, g9: 3, g10: 4 }, 'Telephone': { hp: 400, lp: 3400, g6: 4, g7: 3 }, 'Mud cut': { g4: -4, q4: 1.6, g5: -2 } },
  exciter: { Subtle: { amount: 0.3, freq: 5000, drive: 0.45 }, Presence: { amount: 0.4, freq: 3500, drive: 0.5 }, Air: { amount: 0.45, freq: 9000, drive: 0.6 } },
});
export const FX_PRESETS = PRE;

/**
 * 1.7.5: every effect does something audible the moment it is added. Before, several effects started "flat" or
 * outside the signal (all EQs at 0 dB, the DJ filter fully open, Tape Stop only every 4 bars, a 60 Hz notch, a narrow
 * widener …) so adding them changed nothing and they felt broken; and look-alike effects started with the same
 * settings, so they sounded the same. Each one now starts at its own musical setting (tests/e2e/v175_fx.py renders
 * every effect and checks that it differs from the dry sound and from every other effect). Saved projects keep their
 * own settings; only newly added effects start here.
 */
export const V175_DEFAULTS = {
  eq3: { low: 3, lowFreq: 120, mid: -3, midFreq: 500, high: 3.5, highFreq: 8000 },                  // "smile"
  geq: { g100: -2, g200: -1, g400: -2.5, g800: 0, g1600: 2, g3200: 4, g6400: 3, g12800: 2 },          // presence
  eq5: { low: 3.5, lowFreq: 100, lm: 1.5, lmFreq: 300, mid: -2, midFreq: 1500, hm: -2.5, hmFreq: 4000, high: -4, highFreq: 9000 }, // warm / dark
  eq8: { g1: -7, g2: -4, g3: 0, g4: 3, g5: 4.5, g6: 2, g7: -3, g8: -6 },                             // mid-forward
  eq10: { hp: 90, g3: -2, g5: -3, g8: 3, g9: 3, g10: 4 },                                            // clean vocal + air
  eqTone: { low: -3, mid: 2.5, high: 4 },                                                            // vocal presence
  parametric: { lowCut: 60, f1: 90, g1: 6, q1: 0.8, f2: 320, g2: -5, q2: 1.2, g3: 0, f4: 9000, g4: -2, highCut: 15000 }, // bass weight, less mud
  sweepFilter: { cutoff: 0.3, resonance: 0.4 },                                                      // low-pass with a little peak
  widener: { width: 1.8, haas: 12 },
  tapestop: { every: 1, length: 2 },
  transient: { attack: 0.7, sustain: -0.4 },
  rider: { target: -16, range: 9, speed: 200 },
  exciter: { amount: 0.6, drive: 0.6 },
  gate: { threshold: -42, range: -70 },
  expander: { threshold: -36, ratio: 3, range: -24 },
  breath: { threshold: -34, reduction: -14 },
  deesser: { frequency: 7000, threshold: -34, amount: 12 },
  deEsser: { amount: 0.75, tone: 0.25 },
  compressor: { threshold: -24, ratio: 4, attack: 10, release: 160, makeup: 5 },
  proComp: { threshold: -32, ratio: 10, attack: 1, release: 70, knee: 2, makeup: 9 },               // hard, upfront
  convolution: { ir: 'church', decay: 4.5, mix: 0.32 },
  notch: { frequency: 1200, q: 3 },                                                                  // boxy ring (presets keep 50/60 Hz hum)
  balancer: { amount: 0.25, volume: 0.7 },                                                          // gentle leveler, a bit louder
  maximizer: { threshold: -9, ceiling: -0.3, character: 0.5 },                                       // loud
  roomVerb: { amount: 0.42, length: 0.3, darkness: 0.92 },                                           // small dark room
  punch: { punch: 0.8, grit: 0.3 },
  pitch: { semitones: 5 },                                                                          // a fourth up (0 st = an untouched, delayed copy of the voice)
};
for (const [t, ov] of Object.entries(V175_DEFAULTS)) for (const [k, v] of Object.entries(ov)) if (EFFECTS[t]?.params[k]) EFFECTS[t].params[k].def = v;

export function defaultParams(type) {
  const d = {}; for (const [k, p] of Object.entries(EFFECTS[type].params)) d[k] = p.def; return d;
}

/** 1.8.0: what a freshly added effect starts with on top of its defaults (a Harmony with no voice did nothing at all) */
export const ADD_DEFAULTS = { harmony: { thirdUp: 0.5 } };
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
  'Bright Voice': [['highpass', { frequency: 120 }], ['deesser', { threshold: -32 }], ['eq3', { low: -2, mid: 1, midFreq: 3500, high: 3, highFreq: 10000 }], ['enhancer', { amount: 0.4, presence: 0.6, air: 0.6 }], ['compressor', { threshold: -20, ratio: 3, makeup: 1.5 }], ['plateReverb', { mix: 0.15 }]],
  'Soft Voice': [['highpass', { frequency: 80 }], ['deesser', { threshold: -32 }], ['compressor', { threshold: -26, ratio: 2, attack: 20, makeup: 4 }], ['eq3', { low: 0.5, mid: -1.5, midFreq: 2800, high: -1 }], ['lowpass', { frequency: 11000 }], ['hallReverb', { mix: 0.2, decay: 2.4 }]],
  'Wide Vocal': [['highpass', { frequency: 100 }], ['compressor', { threshold: -22, ratio: 3.5, makeup: 4 }], ['chorus', { mix: 0.25, depth: 0.35 }], ['widener', { width: 1.7, haas: 12 }], ['delay', { time: 0.3, feedback: 0.25, mix: 0.12, pingpong: 1 }], ['plateReverb', { mix: 0.2 }]],
  Vintage: [['highpass', { frequency: 180 }], ['lowpass', { frequency: 6500 }], ['saturation', { drive: 0.55, mix: 0.7 }], ['compressor', { threshold: -20, ratio: 4, attack: 15, makeup: 4 }], ['echo', { time: 0.12, feedback: 0.15, mix: 0.18 }], ['plateReverb', { mix: 0.18, damping: 0.6 }]],
  // earlier presets (kept so saved projects and habits still work)
  'Clean Vocal': [['highpass', { frequency: 90 }], ['gate', { threshold: -50 }], ['deesser', {}], ['compressor', { threshold: -20, ratio: 3, makeup: 4 }], ['eq3', { low: -1, mid: 1, midFreq: 2500, high: 3.5 }], ['plateReverb', { mix: 0.22, decay: 1.9 }]], // 1.7.7: brighter + plate (was too close to Clean)
  'Modern Pop': [['highpass', { frequency: 100 }], ['autotune', { strength: 0.8, speed: 20 }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 4, makeup: 5 }], ['eq3', { low: -2, high: 3.5 }], ['delay', { time: 0.25, feedback: 0.2, mix: 0.12 }], ['reverb', { mix: 0.18, decay: 1.8 }]],
  'Club Echo': [['highpass', { frequency: 120 }], ['compressor', { threshold: -18, ratio: 4 }], ['delay', { time: 0.375, feedback: 0.45, mix: 0.3, pingpong: 1 }], ['reverb', { mix: 0.3, decay: 3 }]],
  'Full Drip': [['autotune', { strength: 1, speed: 0 }], ['chorus', { mix: 0.3 }], ['delay', { time: 0.3, feedback: 0.35, mix: 0.2 }], ['reverb', { mix: 0.35, decay: 3.5 }], ['widener', { width: 1.6, haas: 8 }]],
  'Hard Tune': [['highpass', { frequency: 110 }], ['autotune', { strength: 1, speed: 0 }], ['compressor', { threshold: -20, ratio: 5 }], ['reverb', { mix: 0.15 }]],
  'Lo-Fi': [['highpass', { frequency: 300 }], ['lowpass', { frequency: 3500 }], ['saturation', { drive: 0.6 }], ['reverb', { mix: 0.12, decay: 0.8 }]],
  'Telephone': [['highpass', { frequency: 500, q: 1.2 }], ['lowpass', { frequency: 3000, q: 1.2 }], ['distortion', { drive: 0.25, type: 'tube', output: -3 }]],
  'Rap Vocal': [['highpass', { frequency: 120 }], ['gate', {}], ['compressor', { threshold: -27, ratio: 8, attack: 2, makeup: 8 }], ['eq3', { low: 2, mid: 3.5, midFreq: 2000, high: 3 }], ['saturation', { drive: 0.45, mix: 0.5 }], ['slapback', { mix: 0.14 }]], // 1.7.7: harder, with a slap (was too close to Rap)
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

FX_PRESETS.autotune = AUTOTUNE_PRESETS;
for (const [k, m] of Object.entries(AUTOTUNE_MODES)) { const { label, ...q } = m; if (!AUTOTUNE_PRESETS[label]) AUTOTUNE_PRESETS[label] = q; }

// 1.6.5 chain presets (use the new effects) + the preset library categories
Object.assign(CHAIN_PRESETS, {
  'K-pop Bright': [['highpass', { frequency: 110 }], ['autotune', { strength: 0.9, speed: 15 }], ['deesser', {}], ['vocalcomp', { amount: 0.6 }], ['clarity', { amount: 0.5 }], ['enhancer', { amount: 0.55, air: 0.8 }], ['doubler', { amount: 0.3, detune: 0.25 }], ['pingpong', { time: 0.25, feedback: 0.3, mix: 0.12 }], ['plateReverb', { mix: 0.2 }]],
  'K-pop Ballad': [['highpass', { frequency: 90 }], ['pitchcorrect', { strength: 0.65, speed: 70 }], ['vocalcomp', { amount: 0.45, speed: 'slow' }], ['clarity', { amount: 0.45 }], ['delay', { time: 0.4, feedback: 0.25, mix: 0.1 }], ['hallReverb', { mix: 0.25, decay: 2.8 }]],
  'R&B Silk': [['highpass', { frequency: 85 }], ['autotune', { strength: 0.7, speed: 40 }], ['vocalcomp', { amount: 0.5 }], ['eq5', { low: 1, lm: -2, hm: 1.5, high: 2 }], ['doubler', { amount: 0.3 }], ['chorus', { mix: 0.12, depth: 0.3 }], ['hallReverb', { mix: 0.22, decay: 2.4 }]],
  'Hip-hop Vocal': [['highpass', { frequency: 100 }], ['gate', { threshold: -48 }], ['vocalcomp', { amount: 0.7, speed: 'fast' }], ['clarity', { amount: 0.4 }], ['saturation', { drive: 0.25, mix: 0.35 }], ['slapback', { time: 0.1, mix: 0.18 }], ['studioReverb', { mix: 0.08 }]],
  'Trap Hook': [['highpass', { frequency: 110 }], ['autotune', { strength: 1, speed: 3 }], ['vocalcomp', { amount: 0.7, speed: 'fast' }], ['doubler', { amount: 0.45 }], ['pingpong', { time: 0.25, feedback: 0.35, mix: 0.15 }], ['plateReverb', { mix: 0.18 }]],
  'Rap Upfront': [['highpass', { frequency: 100 }], ['gate', {}], ['vocalcomp', { amount: 0.85, speed: 'fast' }], ['eq3', { mid: 2, midFreq: 3000, high: 2 }], ['saturation', { drive: 0.3, mix: 0.4 }], ['limiter', { gain: 2, ceiling: -1 }]],
  'Acoustic Natural': [['highpass', { frequency: 70 }], ['pitchcorrect', { strength: 0.4, speed: 140 }], ['vocalcomp', { amount: 0.35, speed: 'slow' }], ['eq3', { low: -1, mid: 0.5, midFreq: 2500, high: 1.5 }], ['studioReverb', { mix: 0.15, decay: 1 }]],
  'Acoustic Guitar': [['highpass', { frequency: 70 }], ['compressor', { threshold: -18, ratio: 2, attack: 20, makeup: 2 }], ['eq5', { low: -1, lm: -2, hm: 1.5, high: 2 }], ['earlyRef', { size: 0.4, mix: 0.25 }], ['plateReverb', { mix: 0.14 }]],
  'Rock Vocal': [['highpass', { frequency: 100 }], ['vocalcomp', { amount: 0.7 }], ['overdrive', { drive: 0.2, mix: 0.3, output: -3 }], ['slapback', { time: 0.12, mix: 0.2 }], ['plateReverb', { mix: 0.18 }]],
  'Lo-Fi Bedroom': [['highpass', { frequency: 150 }], ['vocalcomp', { amount: 0.5 }], ['lofi', { amount: 0.45 }], ['vinyl', { crackle: 0.3, hiss: 0.15, wow: 0.2 }], ['chorus', { mix: 0.2 }], ['reverb', { mix: 0.14, decay: 1 }]],
  'Cinematic Space': [['highpass', { frequency: 90 }], ['vocalcomp', { amount: 0.4, speed: 'slow' }], ['earlyRef', { size: 0.8, mix: 0.25 }], ['delay', { time: 0.5, feedback: 0.35, mix: 0.12 }], ['shimmer', { mix: 0.3, decay: 5 }]],
  'Cinematic Whisper': [['highpass', { frequency: 120 }], ['breath', { reduction: -10 }], ['clarity', { amount: 0.5 }], ['reverseReverb', { mix: 0.3 }], ['hallReverb', { mix: 0.25, decay: 3.5 }]],
  'Podcast Voice': [['highpass', { frequency: 80 }], ['expander', { ratio: 1.8, threshold: -45, range: -18 }], ['deesser', {}], ['vocalcomp', { amount: 0.6 }], ['clarity', { amount: 0.6 }], ['limiter', { gain: 3, ceiling: -1 }]],
  'Podcast Warm': [['highpass', { frequency: 70 }], ['expander', { ratio: 1.5, threshold: -48, range: -15 }], ['eq3', { low: 2, lowFreq: 140, mid: -1, midFreq: 400, high: 1 }], ['vocalcomp', { amount: 0.5, speed: 'slow' }], ['limiter', { gain: 2, ceiling: -1 }]],
  'Studio Vocal Pro': [['highpass', { frequency: 90 }], ['pitchcorrect', { strength: 0.6, speed: 80 }], ['breath', { reduction: -12 }], ['deesser', {}], ['vocalcomp', { amount: 0.55 }], ['clarity', { amount: 0.45 }], ['dynamicEq', { frequency: 3000, range: -6 }], ['plateReverb', { mix: 0.15 }], ['limiter', { gain: 0, ceiling: -1 }]],
});
// 1.6.6 presets: cleaner, lighter on CPU (no convolution reverb where a delay does the job), with the new effects
Object.assign(CHAIN_PRESETS, {
  'Clean Studio (light CPU)': [['highpass', { frequency: 110 }], ['deesser', {}], ['compressor', { threshold: -18, ratio: 2.5, makeup: 2 }], ['eq3', { low: 2, mid: -3, midFreq: 600, high: 4.5, highFreq: 10000 }], ['limiter', { gain: 3, ceiling: -1 }]], // 1.7.7: airier, less boxy (was too close to Clean)
  'Radio Ready': [['highpass', { frequency: 100 }], ['rider', { target: -18, range: 6 }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 3.5, makeup: 2 }], ['eq3', { mid: 1.5, midFreq: 3000, high: 2 }], ['tape', { drive: 0.25 }], ['limiter', { gain: 2, ceiling: -1 }]],
  'Tape Vocal': [['highpass', { frequency: 90 }], ['compressor', { threshold: -20, ratio: 3, makeup: 2 }], ['tape', { drive: 0.45, bump: 2, tone: 12000 }], ['plateReverb', { mix: 0.14 }]],
  'Doubled Pop': [['highpass', { frequency: 100 }], ['pitchcorrect', { strength: 0.6, speed: 60 }], ['deesser', {}], ['compressor', { threshold: -22, ratio: 3.5, makeup: 2.5 }], ['doubler', {}], ['plateReverb', { mix: 0.16 }]],
  'Shimmer Ballad': [['highpass', { frequency: 90 }], ['compressor', { threshold: -22, ratio: 2.5, makeup: 2 }], ['delay', { time: 0.375, feedback: 0.25, mix: 0.12 }], ['shimmer', {}]],
  'Slap Rock': [['highpass', { frequency: 110 }], ['compressor', { threshold: -20, ratio: 4, makeup: 2 }], ['saturation', { drive: 0.3, mix: 0.5 }], ['slapback', {}]],
  'Podcast Leveler': [['highpass', { frequency: 80 }], ['expander', { threshold: -50, ratio: 2, range: -15 }], ['rider', { target: -20, range: 10, speed: 400 }], ['deesser', {}], ['compressor', { threshold: -24, ratio: 3, makeup: 2 }], ['limiter', { gain: 0, ceiling: -1 }]],
});

export const CHAIN_CATEGORIES = {
  'K-pop': ['K-pop Bright', 'K-pop Ballad'], 'R&B': ['R&B', 'R&B Silk'], 'Hip-hop': ['Hip-hop Vocal', 'Trap Hook', 'Club Echo', 'Full Drip'],
  Rap: ['Rap', 'Rap Vocal', 'Rap Upfront'], Pop: ['Pop', 'Modern Pop', 'Bright Voice', 'Wide Vocal', 'Hard Tune', 'Doubled Pop'], Acoustic: ['Acoustic Natural', 'Acoustic Guitar', 'Soft Voice'],
  Rock: ['Rock Vocal', 'Guitar Crunch', 'Vintage', 'Slap Rock'], 'Lo-Fi': ['Lo-Fi', 'Lo-Fi Bedroom', 'Telephone'], Cinematic: ['Cinematic Space', 'Cinematic Whisper', 'Big Room', 'Shimmer Ballad'],
  Podcast: ['Podcast Voice', 'Podcast Warm', 'Podcast Leveler'], 'Studio Vocal': ['Studio', 'Studio Vocal Pro', 'Clean', 'Clean Vocal', 'Clean Studio (light CPU)', 'Radio Ready', 'Tape Vocal', 'Natural', 'Deep Voice'],
};
/** user presets: export/import as a portable JSON file ("lumalab-presets") */
export function exportPresets(list) { return { format: 'lumalab-presets', version: 1, presets: list.map(u => ({ name: u.name, desc: u.desc || '', color: u.color || '', category: u.category || '', chain: u.chain })) }; }
export function importPresets(json, existing = []) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  const arr = Array.isArray(d) ? d : d?.format === 'lumalab-presets' ? d.presets : d?.chain ? [d] : null;
  if (!arr) throw new Error('Not a LumaLab preset file');
  const names = new Set(existing.map(u => u.name)), out = [];
  for (const p of arr) {
    if (!p || !Array.isArray(p.chain)) continue;
    // 1.6.5: custom effects travel inside presets as [ 'custom', params, enabled, definition ] (sanitised when applied)
    const chain = p.chain.filter(c => Array.isArray(c) && (EFFECTS[c[0]] || (c[0] === 'custom' && c[3] && typeof c[3] === 'object'))).map(([t, params, en, c]) => (t === 'custom' ? [t, params && typeof params === 'object' ? params : {}, en !== false, c] : [t, { ...defaultParams(t), ...(params && typeof params === 'object' ? params : {}) }, en !== false]));
    if (!chain.length) continue;
    let name = String(p.name || 'Imported preset').slice(0, 40), i = 2; while (names.has(name)) name = `${String(p.name || 'Imported preset').slice(0, 34)} (${i++})`;
    names.add(name); out.push({ name, desc: String(p.desc || '').slice(0, 80), color: p.color || '', category: p.category || '', chain, created: Date.now(), imported: true });
  }
  return out;
}
export const duplicateName = (name, existing) => { let i = 2, n = `${name} copy`; while (existing.some(u => u.name === n)) n = `${name} copy ${i++}`; return n.slice(0, 40); };

export const chainFromPreset = name => leveled((CHAIN_PRESETS[name] || []).map(([t, p]) => newFx(t, p)), presetTrimDb('chain', name)); // 1.8.5 loudness-matched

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
    V('Studio Polish', 'Modern, transparent tuning with clean compression.', [['highpass', { frequency: 90 }], ['autotune', { strength: 0.8, speed: 30, humanize: 0.3 }], ['deesser', {}], ['vocalcomp', { amount: 0.5 }], ['plateReverb', { mix: 0.12 }]]),
    V('Third', 'One in-key harmony a third above.', [['autotune', { strength: 0.85, speed: 30 }], ['harmony', { thirdUp: 0.55, width: 0.5 }], ['reverb', { mix: 0.15 }]]),
  ] },
  { id: 'hiphop', name: 'Hip Hop', styles: [
    V('Trap Tune', 'Fast, hard tuning with slap delay.', [['autotune', { strength: 1, speed: 5 }], ['compressor', { threshold: -24, ratio: 5, makeup: 6 }], ['delay', { time: 0.18, feedback: 0.2, mix: 0.15 }]]),
    V('Ad-Libs', 'Higher, thinner background ad-libs.', [['highpass', { frequency: 250 }], ['pitch', { semitones: 3, mix: 0.6 }], ['delay', { time: 0.375, feedback: 0.4, mix: 0.3, pingpong: 1 }]]),
    V('Late Night Trap', 'Instant tune, dark slap and a stereo throw.', [['highpass', { frequency: 110 }], ['autotune', { strength: 1, speed: 3 }], ['vocalcomp', { amount: 0.7, speed: 'fast' }], ['pingpong', { time: 0.25, feedback: 0.35, mix: 0.16 }], ['plateReverb', { mix: 0.12 }]]),
    V('Cloud Bounce', 'Melodic rap with a dreamy chorus and long tail.', [['autotune', { strength: 0.95, speed: 8 }], ['chorus', { mix: 0.25 }], ['delay', { time: 0.375, feedback: 0.3, mix: 0.15 }], ['hallReverb', { mix: 0.25, decay: 3 }]]),
    V('Rap Punch', 'Upfront, compressed rap vocal.', [['highpass', { frequency: 100 }], ['compressor', { threshold: -26, ratio: 6, makeup: 7 }], ['saturation', { drive: 0.3, mix: 0.4 }]]),
  ] },
  { id: 'hyperpop', name: 'Hyperpop', styles: [
    V('Glitch Pop', 'Robotic tune pitched up with shimmer.', [['autotune', { strength: 1, speed: 0, formant: 2, shift: 5 }], ['chorus', { mix: 0.35 }], ['reverb', { mix: 0.3, decay: 2.5 }]]),
    V('Sugar Crash', 'Chipmunk-bright, crunchy and wide.', [['autotune', { strength: 1, speed: 0, shift: 7, formant: 3 }], ['saturation', { drive: 0.4, mix: 0.4 }], ['widener', { width: 1.7, haas: 9 }], ['reverb', { mix: 0.2 }]]),
    V('Angel', 'Octave-up choir and a huge space.', [['autotune', { strength: 1, speed: 0 }], ['harmony', { octaveUp: 0.6, fifthUp: 0.3, width: 1 }], ['reverb', { mix: 0.4, decay: 4 }]]),
  ] },
  { id: 'scifi', name: 'Sci-Fi', styles: [
    V('Robot', 'Metallic robot voice.', [['autotune', { strength: 1, speed: 0, formant: -1.5, scale: 'chromatic' }], ['flanger', { mix: 0.4 }], ['distortion', { drive: 0.2, type: 'tube', output: -3 }]]),
    V('Alien', 'Formant-shifted, phased and wide.', [['pitch', { semitones: -4, formant: 3, mix: 1 }], ['phaser', { mix: 0.5 }], ['widener', { width: 1.6, haas: 10 }]]),
    V('Circuit Board', 'Hard tune through a ring-mod robot and a short flange.', [['autotune', { strength: 1, speed: 0, scale: 'chromatic' }], ['robot', { freq: 60, metal: 0.4, mix: 0.45 }], ['flanger', { mix: 0.25 }], ['reverb', { mix: 0.12 }]]),
    V('Orbit Voice', 'Octave-down shadow voice and a wide space echo.', [['autotune', { strength: 0.95, speed: 5 }], ['harmony', { octaveDown: 0.5, width: 0.9 }], ['pingpong', { time: 0.33, feedback: 0.35, mix: 0.18 }], ['shimmer', { mix: 0.2 }]]),
    V('Hologram', 'Bit-reduced, phased and floating.', [['autotune', { strength: 1, speed: 2 }], ['bitcrusher', { bits: 10, mix: 0.3 }], ['phaser', { mix: 0.35 }], ['widener', { width: 1.5, haas: 8 }]]),
  ] },
  { id: 'pop', name: 'Pop', styles: [
    V('Radio Shine', 'Tight tuning, bright presence, glossy plate.', [['highpass', { frequency: 100 }], ['autotune', { strength: 0.9, speed: 18 }], ['deesser', {}], ['vocalcomp', { amount: 0.55 }], ['brightVoice', { amount: 0.35, air: 0.5 }], ['plateReverb', { mix: 0.18 }]]),
    V('Silk Pop', 'Smooth, soft-edged pop vocal with a doubled sheen.', [['highpass', { frequency: 90 }], ['autotune', { strength: 0.75, speed: 35 }], ['vocalcomp', { amount: 0.45, speed: 'slow' }], ['doubler', { amount: 0.25, detune: 0.2 }], ['hallReverb', { mix: 0.16, decay: 2.2 }]]),
    V('Stadium Lift', 'Big chorus vocal: thirds, octave and a long hall.', [['autotune', { strength: 0.9, speed: 20 }], ['harmony', { thirdUp: 0.35, octaveUp: 0.2, width: 1 }], ['vocalcomp', { amount: 0.6 }], ['hallReverb', { mix: 0.28, decay: 3 }]]),
  ] },
  { id: 'rnb', name: 'R&B & Soul', styles: [
    V('Velvet', 'Warm, slow-glide tuning that keeps runs natural.', [['highpass', { frequency: 80 }], ['autotune', { strength: 0.65, speed: 55, humanize: 0.6 }], ['eq3', { low: 1.5, high: 1.5 }], ['vocalcomp', { amount: 0.45, speed: 'slow' }], ['plateReverb', { mix: 0.2, decay: 2.4 }]]),
    V('Midnight Soul', 'Dark, close vocal with tape warmth and a slow echo.', [['autotune', { strength: 0.6, speed: 70, humanize: 0.7 }], ['tape', { drive: 0.25, mix: 0.6 }], ['analogDelay', { time: 0.42, feedback: 0.3, mix: 0.14 }], ['hallReverb', { mix: 0.2 }]]),
    V('Falsetto Glow', 'Airy top end and a wide shimmer for high notes.', [['autotune', { strength: 0.8, speed: 30 }], ['enhancer', { amount: 0.5, air: 0.8 }], ['doubler', { amount: 0.3, spread: 0.8 }], ['shimmer', { mix: 0.18 }]]),
  ] },
  { id: 'chill', name: 'Lo-fi & Chill', styles: [
    V('Tape Diary', 'Wobbly cassette vocal with soft saturation.', [['autotune', { strength: 0.6, speed: 60 }], ['tape', { drive: 0.35, mix: 0.7 }], ['lofi', { amount: 0.35, wobble: 0.3, mix: 0.5 }], ['reverb', { mix: 0.15 }]]),
    V('Bedroom Haze', 'Quiet, intimate vocal in a hazy room.', [['highpass', { frequency: 120 }], ['autotune', { strength: 0.55, speed: 80, humanize: 0.5 }], ['chorus', { mix: 0.2, depth: 0.3 }], ['reverb', { mix: 0.3, decay: 2.6 }]]),
    V('Rainy Window', 'Muffled phone-in-the-rain colour with a vinyl bed.', [['autotune', { strength: 0.5, speed: 90 }], ['telephone', { drive: 0.2, mix: 0.35 }], ['vinyl', { crackle: 0.3, mix: 0.35 }], ['plateReverb', { mix: 0.2 }]]),
  ] },
  { id: 'ballad', name: 'Ballad & Acoustic', styles: [
    V('Harana', 'Gentle serenade tuning: almost invisible, warm room.', [['highpass', { frequency: 80 }], ['autotune', { strength: 0.45, speed: 110, humanize: 0.8 }], ['vocalcomp', { amount: 0.35, speed: 'slow' }], ['studioReverb', { mix: 0.18, decay: 1.8 }]]),
    V('Heartline', 'Emotional ballad vocal with a long, dark hall.', [['autotune', { strength: 0.6, speed: 75, humanize: 0.6 }], ['vocalcomp', { amount: 0.5 }], ['hallReverb', { mix: 0.3, decay: 3.4 }], ['delay', { time: 0.5, feedback: 0.25, mix: 0.08 }]]),
    V('Cathedral', 'Choir-like harmony in a huge stone space.', [['autotune', { strength: 0.85, speed: 30 }], ['harmony', { thirdUp: 0.3, fifthUp: 0.25, octaveDown: 0.25, width: 1 }], ['hallReverb', { mix: 0.4, decay: 5 }]]),
  ] },
  { id: 'creative', name: 'Creative', styles: [
    V('Neon Rush', 'Pitched-up hard tune with a stuttering edge.', [['autotune', { strength: 1, speed: 0, shift: 3, formant: 1 }], ['saturation', { drive: 0.35, mix: 0.4 }], ['pingpong', { time: 0.18, feedback: 0.3, mix: 0.18 }]]),
    V('Pixel Choir', 'Octave stack through a bitcrusher.', [['autotune', { strength: 1, speed: 0 }], ['harmony', { octaveUp: 0.5, octaveDown: 0.35, width: 1 }], ['bitcrusher', { bits: 8, mix: 0.25 }], ['reverb', { mix: 0.25 }]]),
    V('Old Radio', 'Band-limited AM radio voice with noise.', [['autotune', { strength: 0.7, speed: 40 }], ['radio', { drive: 0.4, noise: 0.15, mix: 0.9 }], ['slapback', { mix: 0.15 }]]),
    V('Giant', 'Deep, huge voice (formant and pitch down).', [['deepVoice', { pitch: -5, formant: -3, mix: 1 }], ['vocalcomp', { amount: 0.5 }], ['hallReverb', { mix: 0.2 }]]),
  ] },
];
for (const g of STYLE_GROUPS) for (const st of g.styles) st.group = g.id;
export const findStyle = name => STYLE_GROUPS.flatMap(g => g.styles).find(s => s.name === name) || null;
// Params that follow the Intensity knob, per effect type (scaled from 0 to the style's value).
const INTENSITY_KEYS = { pitchcorrect: ['strength'], studioReverb: ['mix'], hallReverb: ['mix'], plateReverb: ['mix'], echo: ['mix'], enhancer: ['amount'], autotune: ['strength'], harmony: ['blend'], pitch: ['mix'], reverb: ['mix'], delay: ['mix'], chorus: ['mix'], flanger: ['mix'], phaser: ['mix'], saturation: ['mix'], distortion: ['drive'], widener: ['width'] };
/** Build a style's chain at an intensity (0..1). Effects whose amount reaches 0 stay in the chain but are switched off. */
export function styleChain(style, intensity = 0.7, project = {}) {
  const k = Math.max(0, Math.min(1, intensity));
  const out = style.chain.map(([t, p]) => {
    const full = { ...defaultParams(t), ...p }, q = { ...full };
    for (const key of INTENSITY_KEYS[t] || []) q[key] = t === 'widener' ? 1 + (full[key] - 1) * k : full[key] * k;
    if (t === 'autotune' || t === 'harmony') { q.key = project.key ?? q.key; if (!p.scale) q.scale = tunerScale(project.scale); }
    const f = newFx(t, q); if (k === 0 && (INTENSITY_KEYS[t] || []).length) f.enabled = false; return f;
  });
  return leveled(out, presetTrimDb('sgroup', style.name) * k); // 1.8.5 loudness-matched (the trim follows Intensity)
}
