// 1.7.2 studio data shared by the UI and the unit tests (pure, no DOM): the curated preset gallery, the Beat Maker
// pads, the virtual instruments, the chain limit and the Auto Tune Natural ↔ Hard mapping.
export const MAX_CHAIN = 12; // effects in one custom chain (Auto Tune has its own card)
/** curated LumaLab presets (original chains of the engine's own effects), shown with abstract gradient artwork */
export const GALLERY = [
  { name: 'Dream Pop', desc: 'Wide vocals with a bright, lingering tail.', art: ['#ff9ad5', '#9b8cff', '#5ad1ff'], chain: [['highpass', { frequency: 110 }], ['vocalcomp', { amount: 0.5 }], ['chorus', { mix: 0.25, depth: 0.35 }], ['plateReverb', { mix: 0.3, decay: 2.8 }]] },
  { name: 'Late Night', desc: 'Velvety doubles and a quarter-note echo.', art: ['#1b1f5e', '#7d4cff', '#ff6fb1'], chain: [['compressor', { threshold: -22, ratio: 3, makeup: 4 }], ['doubler', { amount: 0.45 }], ['delay', { time: 0.625, feedback: 0.3, mix: 0.16 }], ['hallReverb', { mix: 0.18 }]] },
  { name: 'Tape Diary', desc: 'Intimate lo-fi vocals with gentle pitch drift.', art: ['#3a6b7c', '#a7d3c9', '#f2c48d'], chain: [['highpass', { frequency: 140 }], ['tape', { drive: 0.4, mix: 0.7 }], ['vibrato', { rate: 0.8, depth: 0.08, mix: 0.4 }], ['studioReverb', { mix: 0.12 }]] },
  { name: 'Top Shelf', desc: 'Polished highs for a bright pop hook.', art: ['#ff7a59', '#ffd36b', '#5a3df0'], chain: [['deesser', {}], ['compressor', { threshold: -21, ratio: 4, makeup: 5 }], ['enhancer', { amount: 0.55, air: 0.7 }], ['plateReverb', { mix: 0.14 }]] },
  { name: 'Deep Stack', desc: 'An octave below your voice for weight.', art: ['#0d1b4a', '#1f6fff', '#00e0c6'], chain: [['harmony', { octaveDown: 0.55, lead: 1 }], ['compressor', { threshold: -20, ratio: 3, makeup: 3 }], ['eq3', { low: 2, lowFreq: 160 }], ['reverb', { mix: 0.15 }]] },
  { name: 'Stereo Sky', desc: 'Spread ad-libs across both ears.', art: ['#1c3d6e', '#6fb8ff', '#e9f3ff'], chain: [['highpass', { frequency: 120 }], ['widener', { width: 1.8, haas: 12 }], ['pingpong', { time: 0.32, feedback: 0.35, mix: 0.22 }], ['hallReverb', { mix: 0.22 }]] },
  { name: 'Prismatic', desc: 'Shimmering harmonies with a crystal tail.', art: ['#ff5ec8', '#7a5cff', '#36e2ff'], chain: [['harmony', { thirdUp: 0.45, fifthUp: 0.3, lead: 1 }], ['chorus', { mix: 0.2 }], ['shimmer', { mix: 0.25 }]] },
  { name: 'Glass Booth', desc: 'Clean, close and upfront — no frills.', art: ['#2b2b38', '#8f86f5', '#d8d4ff'], chain: [['highpass', { frequency: 90 }], ['clarity', { amount: 0.5 }], ['vocalcomp', { amount: 0.6 }]] },
  { name: 'Night Drive', desc: 'Dark slapback and a warm, low glow.', art: ['#120c2e', '#ff4f7b', '#ffb36b'], chain: [['saturation', { drive: 0.3, mix: 0.4 }], ['delay', { time: 0.12, feedback: 0.12, mix: 0.18 }], ['lowpass', { frequency: 9000 }], ['studioReverb', { mix: 0.14 }]] },
];
export const RECOMMENDED = { audio: ['deesser', 'vocalcomp', 'clarity', 'doubler', 'plateReverb', 'delay', 'pitch', 'harmony', 'limiter', 'eq3'], drums: ['compressor', 'transient', 'saturation', 'eq3', 'limiter', 'reverb'], synth: ['chorus', 'delay', 'phaser', 'reverb', 'widener', 'lowpass'], bass: ['saturation', 'compressor', 'eq3', 'lowpass', 'limiter'] };
/** first sentence of an effect description, at most ~90 characters (the one-line descriptions in Add effect) */
export const shortDesc = d => { const s = String(d || '').split(/(?<=\.)\s/)[0]; return s.length > 90 ? s.slice(0, 88).trimEnd() + '…' : s; };
/** Auto Tune "Natural ↔ Hard" position 0..1 from the effect's retune speed (200 ms = natural, 0 ms = hard tune) */
export const hardOf = f => Math.max(0, Math.min(1, 1 - Math.sqrt(Math.min(200, f.params.speed ?? 25) / 200)));
/** …and the parameters for a position: retune speed 200 ms → 0 ms, strength 60 % → 100 % */
export const tuneFromHard = x => { x = Math.max(0, Math.min(1, x)); return { speed: Math.round(200 * (1 - x) * (1 - x)), strength: Math.round((0.6 + 0.4 * x) * 100) / 100 }; };
/** the Beat Maker's four pads on the LumaLab 808 voices, and its kits */
export const BEAT_ROWS = [['kick', 'Kick'], ['snare', 'Snare'], ['chh', 'Hi-Hat'], ['clap', 'Clap']];
// 1.7.6: six kits (tunings in audio/instruments.js DRUM_KITS)
export const KITS = [['lumalab808', 'Studio 808'], ['trap', 'Trap'], ['boombap', 'Boom Bap'], ['lofi', 'Lo-fi'], ['afrobeats', 'Afrobeats'], ['house', 'House']];
/** virtual instruments: [instrument id, display name, track type] */
export const VIRTUAL_INSTRUMENTS = [['keys', 'Electric Piano', 'synth'], ['lead', 'Glass Lead', 'synth'], ['pad', 'Soft Pad', 'synth'], ['pluck', 'Pluck', 'synth'], ['sub', 'Sub Bass', 'bass'], ['b808', '808 Bass', 'bass'], ['acid', 'Acid Bass', 'bass']];
/** General MIDI drum notes → Beat Maker pads */
export const GM_PADS = { 36: 'kick', 35: 'kick', 38: 'snare', 40: 'snare', 42: 'chh', 44: 'chh', 46: 'chh', 39: 'clap' };
