// Mastering presets and pure helpers. intensity 0..100 scales EQ moves, compression ratio and width.
export const MASTERING_PRESETS = {
  Universal: { desc: 'Clean, open and loud enough for streaming.', eq: { low: 1, lowFreq: 110, mid: 0, midFreq: 1500, high: 1.5, highFreq: 9000 }, comp: { threshold: -18, ratio: 2, attack: 25, release: 220 }, width: 1.08, target: -14 },
  Warm: { desc: 'Round low end, smooth highs.', eq: { low: 2.5, lowFreq: 140, mid: -0.5, midFreq: 2500, high: -1, highFreq: 8000 }, comp: { threshold: -20, ratio: 2.2, attack: 30, release: 260 }, width: 1.0, target: -14 },
  Balanced: { desc: 'Gentle, transparent glue.', eq: { low: 0.5, lowFreq: 100, mid: 0, midFreq: 1500, high: 0.5, highFreq: 10000 }, comp: { threshold: -16, ratio: 1.6, attack: 30, release: 250 }, width: 1.04, target: -14 },
  Vocal: { desc: 'Forward vocals, controlled lows.', eq: { low: -1, lowFreq: 150, mid: 2, midFreq: 3000, high: 1.5, highFreq: 10000 }, comp: { threshold: -20, ratio: 2.5, attack: 15, release: 180 }, width: 1.02, target: -14 },
  'Hip-Hop': { desc: 'Heavy low end, punchy and loud.', eq: { low: 3, lowFreq: 80, mid: -1, midFreq: 600, high: 1.5, highFreq: 9000 }, comp: { threshold: -20, ratio: 3, attack: 20, release: 160 }, width: 1.06, target: -10 },
  Pop: { desc: 'Bright, wide and polished.', eq: { low: 1.5, lowFreq: 100, mid: 0.5, midFreq: 2500, high: 2.5, highFreq: 11000 }, comp: { threshold: -19, ratio: 2.6, attack: 20, release: 180 }, width: 1.15, target: -11 },
  'R&B': { desc: 'Silky top, warm bottom.', eq: { low: 2, lowFreq: 90, mid: -1, midFreq: 900, high: 1.5, highFreq: 12000 }, comp: { threshold: -19, ratio: 2.2, attack: 25, release: 220 }, width: 1.1, target: -12 },
  Electronic: { desc: 'Tight lows, crisp highs, maximum energy.', eq: { low: 2, lowFreq: 60, mid: -1, midFreq: 400, high: 2, highFreq: 10000 }, comp: { threshold: -18, ratio: 3.5, attack: 10, release: 120 }, width: 1.2, target: -9 },
  // 1.7.1 profiles
  Streaming: { desc: 'Spotify / Apple / YouTube ready: -14 LUFS, -1 dBTP, transparent.', eq: { low: 0.8, lowFreq: 100, mid: 0, midFreq: 1500, high: 1, highFreq: 10000 }, comp: { threshold: -17, ratio: 1.8, attack: 30, release: 240 }, width: 1.05, target: -14 },
  Rap: { desc: 'Clear, upfront and loud with a solid low end.', eq: { low: 2, lowFreq: 85, mid: 1.5, midFreq: 3000, high: 1, highFreq: 10000 }, comp: { threshold: -20, ratio: 3.2, attack: 15, release: 150 }, width: 1.02, target: -10 },
  Bright: { desc: 'Open and crisp, extra air.', eq: { low: 0, lowFreq: 100, mid: 0.5, midFreq: 3000, high: 3, highFreq: 10000 }, comp: { threshold: -18, ratio: 2, attack: 25, release: 200 }, width: 1.1, target: -13 },
  Acoustic: { desc: 'Natural dynamics, airy detail.', eq: { low: 0, lowFreq: 100, mid: 0.5, midFreq: 3500, high: 1.5, highFreq: 12000 }, comp: { threshold: -14, ratio: 1.5, attack: 40, release: 300 }, width: 1.03, target: -16 },
  // 1.7.4 quick-master tiles (Universal + these seven)
  Fire: { desc: 'Hot and aggressive: big low end, bite and loudness.', eq: { low: 3, lowFreq: 75, mid: 1, midFreq: 2500, high: 2, highFreq: 9000 }, comp: { threshold: -22, ratio: 3.6, attack: 12, release: 140 }, width: 1.08, target: -9, sat: 0.35 },
  Clarity: { desc: 'Clean and detailed: less mud, more presence and air.', eq: { low: -0.5, lowFreq: 120, mid: 1.5, midFreq: 3500, high: 2.5, highFreq: 11000 }, comp: { threshold: -17, ratio: 1.8, attack: 30, release: 220 }, width: 1.06, target: -13 },
  Tape: { desc: 'Warm analog glue with soft saturation and rounded highs.', eq: { low: 1.8, lowFreq: 110, mid: 0, midFreq: 1500, high: -1.2, highFreq: 9000 }, comp: { threshold: -19, ratio: 2.2, attack: 35, release: 280 }, width: 1.0, target: -13, sat: 0.45 },
  Natural: { desc: 'Transparent: keeps the dynamics, just finishes the mix.', eq: { low: 0.3, lowFreq: 100, mid: 0, midFreq: 1500, high: 0.6, highFreq: 11000 }, comp: { threshold: -13, ratio: 1.4, attack: 40, release: 300 }, width: 1.02, target: -15 },
  Spatial: { desc: 'Wide and open: a bigger stereo image with airy highs.', eq: { low: 0.5, lowFreq: 100, mid: -0.5, midFreq: 1200, high: 2, highFreq: 12000 }, comp: { threshold: -17, ratio: 1.8, attack: 30, release: 240 }, width: 1.35, target: -13 },
  Cinematic: { desc: 'Deep and dramatic: weighty lows, soft top, wide.', eq: { low: 2.5, lowFreq: 60, mid: -1, midFreq: 800, high: 1, highFreq: 10000 }, comp: { threshold: -18, ratio: 2, attack: 40, release: 320 }, width: 1.22, target: -14 },
  Punch: { desc: 'Tight and punchy: drums hit harder, vocals stay upfront.', eq: { low: 2, lowFreq: 90, mid: 1, midFreq: 2000, high: 1, highFreq: 8000 }, comp: { threshold: -21, ratio: 3.2, attack: 25, release: 120 }, width: 1.04, target: -10, sat: 0.15 },
};
/** 1.7.4 the eight quick-master tiles, BandLab-style order */
export const QUICK_MASTERS = ['Universal', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch'];
/** Intensity: Light / Normal / Heavy are positions on the same 0..100 scale */
export const INTENSITY_STEPS = [['Light', 20], ['Normal', 50], ['Heavy', 85]];
export const intensityLabel = v => (v < 35 ? 'Light' : v < 70 ? 'Normal' : 'Heavy');

export const LUFS_TARGETS = [[-16, 'Podcast / Acoustic (-16)'], [-14, 'Streaming (-14)'], [-12, 'Loud streaming (-12)'], [-10, 'Hip-hop loud (-10)'], [-9, 'Club (-9)']];

/** preset scaled by intensity (0..100) -> concrete settings */
export function scaledPreset(name, intensity = 50, m = {}) {
  const p = MASTERING_PRESETS[name] || MASTERING_PRESETS.Universal;
  const k = Math.max(0, Math.min(100, intensity)) / 50; // 1 at 50
  const n = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
  // 1.7.1 user controls on top of the preset: EQ offsets (dB), compression amount (0..2), width override, saturation, limiter, output trim
  const ck = Math.max(0, Math.min(2, n(m.compAmount, 1)));
  return {
    eq: { ...p.eq, low: p.eq.low * k + n(m.eqLow, 0), mid: p.eq.mid * k + n(m.eqMid, 0), high: p.eq.high * k + n(m.eqHigh, 0) },
    comp: { ...p.comp, ratio: 1 + (p.comp.ratio - 1) * k * ck, threshold: p.comp.threshold },
    width: m.width != null && Number.isFinite(+m.width) ? Math.max(0, Math.min(1.6, +m.width)) : 1 + (p.width - 1) * k,
    saturation: Math.max(0, Math.min(1, n(m.saturation, (p.sat || 0) * k))), limiter: m.limiter !== false, outputDb: Math.max(-12, Math.min(0, n(m.outputDb, 0))),
    target: p.target,
  };
}
export const MASTER_CONTROLS = [['eqLow', 'Low EQ', -6, 6, 0.5, 'dB'], ['eqMid', 'Mid EQ', -6, 6, 0.5, 'dB'], ['eqHigh', 'High EQ', -6, 6, 0.5, 'dB'], ['compAmount', 'Compression', 0, 2, 0.05, 'x'], ['width', 'Stereo width', 0, 1.6, 0.01, '%'], ['saturation', 'Saturation', 0, 1, 0.01, '%'], ['outputDb', 'Output gain', -12, 0, 0.1, 'dB']];

/** gain (dB) needed to move measured loudness to target */
export const normalizeGainDb = (measured, target) => (Number.isFinite(measured) ? target - measured : 0);
