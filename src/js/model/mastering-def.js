// Mastering presets and pure helpers. intensity 0..100 scales EQ moves, compression ratio and width.
export const MASTERING_PRESETS = {
  // 1.7.5: every preset has its own clear character (tests/e2e/v175_fx.py checks they all sound different)
  Universal: { desc: 'Clean, open and loud enough for streaming: a gentle lift at both ends.', eq: { low: 2.5, lowFreq: 200, mid: -0.5, midFreq: 800, high: 3, highFreq: 11000 }, comp: { threshold: -18, ratio: 2, attack: 25, release: 220 }, width: 1.08, target: -14 },
  Warm: { desc: 'Round, full low end with a soft, rolled-off top.', eq: { low: 5, lowFreq: 120, mid: -0.5, midFreq: 900, high: -5, highFreq: 7000 }, comp: { threshold: -20, ratio: 2.2, attack: 30, release: 260 }, width: 1.0, target: -14, sat: 0.2 },
  Balanced: { desc: 'Cleans up boxy low-mids and glues the mix gently.', eq: { low: 0.5, lowFreq: 80, mid: -4, midFreq: 4000, high: 0, highFreq: 14000 }, comp: { threshold: -16, ratio: 1.6, attack: 30, release: 250 }, width: 1.04, target: -14 },
  Vocal: { desc: 'Vocals forward: tighter lows, strong presence.', eq: { low: -3.5, lowFreq: 100, mid: 3.5, midFreq: 3500, high: 1.5, highFreq: 10000 }, comp: { threshold: -20, ratio: 2.5, attack: 15, release: 180 }, width: 1.0, target: -14 },
  'Hip-Hop': { desc: 'Heavy sub and kick, punchy and loud.', eq: { low: 6.5, lowFreq: 90, mid: -2, midFreq: 4000, high: 1, highFreq: 11000 }, comp: { threshold: -22, ratio: 4.5, attack: 20, release: 160 }, width: 1.04, target: -10, sat: 0.3 },
  Pop: { desc: 'Bright, wide and polished.', eq: { low: 2, lowFreq: 120, mid: 1.5, midFreq: 400, high: 5.5, highFreq: 7000 }, comp: { threshold: -19, ratio: 2.6, attack: 20, release: 180 }, width: 1.25, target: -11 },
  'R&B': { desc: 'Silky top, warm bottom, scooped mids.', eq: { low: 3, lowFreq: 140, mid: -3.5, midFreq: 350, high: 2.5, highFreq: 14000 }, comp: { threshold: -19, ratio: 2.2, attack: 25, release: 220 }, width: 1.3, target: -12, sat: 0.25 },
  Electronic: { desc: 'Tight sub, crisp highs, very wide and dense.', eq: { low: 3.5, lowFreq: 100, mid: -3, midFreq: 600, high: 3.5, highFreq: 6000 }, comp: { threshold: -18, ratio: 5, attack: 8, release: 100 }, width: 1.3, target: -9, sat: 0.1 },
  Streaming: { desc: 'Spotify / Apple / YouTube ready: controlled lows, steady level, -14 LUFS / -1 dBTP.', eq: { low: -1.5, lowFreq: 200, mid: -0.5, midFreq: 900, high: 2, highFreq: 6000 }, comp: { threshold: -24, ratio: 3.5, attack: 15, release: 180 }, width: 0.9, target: -14 },
  Rap: { desc: 'Clear, upfront voice and a solid low end, firmly compressed.', eq: { low: 3, lowFreq: 100, mid: 3.5, midFreq: 500, high: -1, highFreq: 11000 }, comp: { threshold: -24, ratio: 4, attack: 10, release: 120 }, width: 0.95, target: -10, sat: 0.25 },
  Bright: { desc: 'Open and crisp with lots of air.', eq: { low: -1.5, lowFreq: 120, mid: 1, midFreq: 800, high: 6, highFreq: 6000 }, comp: { threshold: -18, ratio: 2, attack: 25, release: 200 }, width: 1.12, target: -13 },
  Acoustic: { desc: 'Natural dynamics, less boom, airy detail.', eq: { low: -3, lowFreq: 120, mid: 2, midFreq: 350, high: 2.5, highFreq: 14000 }, comp: { threshold: -12, ratio: 1.3, attack: 40, release: 300 }, width: 1.06, target: -16 },
  Fire: { desc: 'Hot and aggressive: big low end, bite, saturation and loudness.', eq: { low: 3.5, lowFreq: 50, mid: 3, midFreq: 2000, high: 4, highFreq: 12000 }, comp: { threshold: -24, ratio: 5, attack: 10, release: 120 }, width: 1.08, target: -9, sat: 0.5 },
  Clarity: { desc: 'Clean and detailed: less mud, more presence and air.', eq: { low: -1.5, lowFreq: 50, mid: 4, midFreq: 800, high: 2, highFreq: 6000 }, comp: { threshold: -17, ratio: 1.8, attack: 30, release: 220 }, width: 1.06, target: -13 },
  Tape: { desc: 'Warm analog glue: soft saturation and rounded highs.', eq: { low: 2.5, lowFreq: 140, mid: 1, midFreq: 3000, high: -3.5, highFreq: 12000 }, comp: { threshold: -19, ratio: 2.2, attack: 35, release: 280 }, width: 0.98, target: -13, sat: 0.6 },
  Natural: { desc: 'Transparent: keeps the dynamics, just finishes the mix.', eq: { low: 1, lowFreq: 160, mid: -0.5, midFreq: 3500, high: 2, highFreq: 7000 }, comp: { threshold: -15, ratio: 1.6, attack: 40, release: 300 }, width: 1.0, target: -15 },
  Spatial: { desc: 'Wide and open: a much bigger stereo image with airy highs.', eq: { low: 0.5, lowFreq: 90, mid: -2.5, midFreq: 350, high: 3.5, highFreq: 6000 }, comp: { threshold: -17, ratio: 1.8, attack: 30, release: 240 }, width: 1.5, target: -13 },
  Cinematic: { desc: 'Deep and dramatic: weighty sub, darker mids, soft top, wide.', eq: { low: 3.5, lowFreq: 160, mid: -3, midFreq: 1200, high: -1, highFreq: 11000 }, comp: { threshold: -18, ratio: 2, attack: 40, release: 320 }, width: 1.25, target: -14 },
  Punch: { desc: 'Tight and punchy: drums hit harder, vocals stay upfront.', eq: { low: 3.5, lowFreq: 200, mid: 2, midFreq: 350, high: -0.5, highFreq: 11000 }, comp: { threshold: -21, ratio: 3.2, attack: 40, release: 70 }, width: 1.0, target: -10, sat: 0.2 },
  // 1.7.6 the four main masters (Mastering screen, top row): Clean · Warm · Bright · Loud
  Clean: { desc: 'Transparent and tidy: a tighter low end, a little presence and air, gentle glue — streaming-ready (-14 LUFS).', eq: { low: -2, lowFreq: 90, mid: 1.5, midFreq: 2500, high: 3, highFreq: 12000 }, comp: { threshold: -18, ratio: 1.8, attack: 30, release: 240 }, width: 1.0, target: -14 },
  Loud: { desc: 'Dense and loud for hip-hop and club (-10 LUFS): firmer glue, a little saturation, -1 dBTP ceiling.', eq: { low: 3, lowFreq: 100, mid: 0.5, midFreq: 2500, high: 2.5, highFreq: 9000 }, comp: { threshold: -24, ratio: 4.2, attack: 12, release: 120 }, width: 1.05, target: -10, sat: 0.35 },
};
/** 1.7.6 the main four, shown first on the Mastering screen */
export const MASTER_QUICK = ['Clean', 'Warm', 'Bright', 'Loud'];
/** 1.7.4 the eight quick-master tiles */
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
