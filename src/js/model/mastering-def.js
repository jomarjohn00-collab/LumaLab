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
  Acoustic: { desc: 'Natural dynamics, airy detail.', eq: { low: 0, lowFreq: 100, mid: 0.5, midFreq: 3500, high: 1.5, highFreq: 12000 }, comp: { threshold: -14, ratio: 1.5, attack: 40, release: 300 }, width: 1.03, target: -16 },
};

export const LUFS_TARGETS = [[-16, 'Podcast / Acoustic (-16)'], [-14, 'Streaming (-14)'], [-12, 'Loud streaming (-12)'], [-10, 'Hip-hop loud (-10)'], [-9, 'Club (-9)']];

/** preset scaled by intensity (0..100) -> concrete settings */
export function scaledPreset(name, intensity = 50) {
  const p = MASTERING_PRESETS[name] || MASTERING_PRESETS.Universal;
  const k = Math.max(0, Math.min(100, intensity)) / 50; // 1 at 50
  return {
    eq: { ...p.eq, low: p.eq.low * k, mid: p.eq.mid * k, high: p.eq.high * k },
    comp: { ...p.comp, ratio: 1 + (p.comp.ratio - 1) * k, threshold: p.comp.threshold },
    width: 1 + (p.width - 1) * k,
    target: p.target,
  };
}

/** gain (dB) needed to move measured loudness to target */
export const normalizeGainDb = (measured, target) => (Number.isFinite(measured) ? target - measured : 0);
