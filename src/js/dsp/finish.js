// Final mastering stage (pure, runs in the DSP worker and in unit tests):
// loudness-normalise toward a LUFS target, then true-peak-safe look-ahead limiting. Iterates because limiting
// lowers loudness, but never drives the limiter more than 9 dB past plain normalisation.
import { integratedLoudness, truePeak, samplePeak } from './loudness.js';
import { limit, dbToLin, linToDb } from './dynamics.js';

export const loudnessStats = (chans, sr) => ({ lufs: integratedLoudness(chans, sr), truePeakDb: linToDb(truePeak(chans)), samplePeakDb: linToDb(samplePeak(chans)) });

export function finishMaster(chans, sr, { target = -14, ceilingDb = -1 } = {}) {
  const before = integratedLoudness(chans, sr);
  if (!Number.isFinite(before)) throw new Error('The mix is silent — nothing to master.');
  const g0 = target - before;
  let gDb = g0, out = null;
  const scaled = g => { const k = dbToLin(g); return chans.map(c => { const o = new Float32Array(c.length); for (let i = 0; i < c.length; i++) o[i] = c[i] * k; return o; }); };
  const limitTP = work => {
    let ceil = ceilingDb, res = limit(work, sr, { ceilingDb: ceil });
    for (let k = 0; k < 3; k++) {
      const tp = linToDb(truePeak(res));
      if (tp <= ceilingDb + 0.05) break;
      ceil -= (tp - ceilingDb) + 0.05; res = limit(work, sr, { ceilingDb: ceil });
    }
    return res;
  };
  for (let it = 0; it < 4; it++) {
    out = limitTP(scaled(gDb));
    const lufs = integratedLoudness(out, sr);
    if (!Number.isFinite(lufs) || Math.abs(target - lufs) < 0.3) break;
    const next = Math.min(g0 + 9, gDb + (target - lufs));
    if (Math.abs(next - gDb) < 0.05) break;
    gDb = next;
  }
  return { chans: out, after: loudnessStats(out, sr), gainDb: gDb };
}
