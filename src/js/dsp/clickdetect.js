// 1.6.9 click / discontinuity detector (pure, unit-tested). Used by the offline "no crackle" render test and by the
// Audio diagnostics. A click is a sample-to-sample jump that smooth audio cannot make: we look at the second difference
// d2[i] = x[i] - 2·x[i-1] + x[i-2] (≈ the signal's curvature) and flag samples whose |d2| is far above both an absolute
// floor and the local average curvature around them. A hard cut at a non-zero sample (a clip edge without a fade, a
// loop seam, a buffer underrun or a dropped block) gives a d2 spike of the jump's size; smooth music, fades and ramps do not.

/**
 * @param {Float32Array[]} chans
 * @param {{floor?: number, ratio?: number, win?: number, from?: number, to?: number}} o
 *   floor: absolute |d2| that always counts (default 0.02 ≈ −34 dBFS jump), ratio: how far above the local average
 *   (default 24×), win: local window in samples (default 256), from/to: sample range to check.
 * @returns {{clicks: number, positions: number[], maxD2: number, maxJump: number}}
 */
export function detectClicks(chans, o = {}) {
  const floor = o.floor ?? 0.02, ratio = o.ratio ?? 24, win = o.win ?? 256;
  let clicks = 0, maxD2 = 0, maxJump = 0; const positions = [];
  for (const x of chans) {
    const n = x.length, from = Math.max(2, o.from ?? 2), to = Math.min(n, o.to ?? n);
    if (to - from < 4) continue;
    // running sum of |d2| over a centred window (computed incrementally: O(n))
    const d2 = new Float32Array(n);
    for (let i = 2; i < n; i++) d2[i] = Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]);
    let acc = 0; const half = win >> 1;
    for (let i = Math.max(2, from - half); i < Math.min(n, from + half); i++) acc += d2[i];
    let lastClick = -1e9;
    for (let i = from; i < to; i++) {
      const lo = i - half, hi = i + half;
      const cnt = Math.min(n, hi) - Math.max(2, lo);
      const avg = (acc - d2[i]) / Math.max(1, cnt - 1);
      const v = d2[i];
      if (v > maxD2) maxD2 = v;
      const j = Math.abs(x[i] - x[i - 1]); if (j > maxJump) maxJump = j;
      if (v > floor && v > ratio * avg && i - lastClick > 32) { clicks++; lastClick = i; if (positions.length < 64) positions.push(i); }
      if (hi < n) acc += d2[hi];
      if (lo >= 2) acc -= d2[lo];
    }
  }
  return { clicks, positions, maxD2, maxJump };
}

/** longest run of exact zeros inside audible material (a dropout / gap), in samples */
export function longestGap(chans, threshold = 1e-6, minLevel = 0.01) {
  let best = 0;
  for (const x of chans) {
    let run = 0, heard = false;
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i]);
      if (a > minLevel) { if (heard && run > best) best = run; heard = true; run = 0; } else if (a <= threshold) run++; else run = 0;
    }
  }
  return best;
}
