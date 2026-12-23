// Deterministic generators: reverb impulse responses, waveshaper curves, metronome/drum noise.

export function prng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/**
 * Stereo reverb impulse response: early reflections + exponentially decaying, progressively darker noise tail.
 * @returns {Float32Array[]} [left, right]
 */
export function generateImpulse(sampleRate, { decay = 2.2, preDelay = 0.015, damping = 0.5, size = 0.7, seed = 7, character = 'room' } = {}) {
  // character: room (default) | studio (strong, tight early reflections) | hall (slow diffuse build-up, dark) | plate (no
  // discrete reflections, instantly dense and bright)
  const len = Math.max(1, Math.round(sampleRate * (preDelay + decay)));
  const out = [new Float32Array(len), new Float32Array(len)];
  const pd = Math.round(preDelay * sampleRate);
  const C = { room: [0.15, 0.8, 0, 8, 0.6, 0.045], studio: [0.2, 0.85, 0, 14, 0.9, 0.03], hall: [0.25, 0.9, 0.07, 6, 0.35, 0.09], plate: [0.04, 0.45, 0, 0, 0, 0] }[character] || [0.15, 0.8, 0, 8, 0.6, 0.045];
  const [k0, kd, build, taps, erGain, erSpread] = C;
  for (let c = 0; c < 2; c++) {
    const rnd = prng(seed + c * 101);
    const x = out[c];
    let lp = 0;
    for (let i = pd; i < len; i++) {
      const t = (i - pd) / sampleRate;
      let env = Math.pow(10, -3 * t / decay);           // -60 dB at `decay` seconds
      if (build) env *= 1 - Math.exp(-t / build);        // hall: diffuse energy builds up before it decays
      // damping: one-pole lowpass whose cutoff falls over time
      const k = Math.min(0.99, k0 + damping * kd * Math.min(1, t / decay));
      const n = rnd() * 2 - 1;
      lp = lp * k + n * (1 - k);
      x[i] = lp * env * (1 + k);
    }
    // early reflections
    for (let t = 0; t < taps; t++) {
      const d = pd + Math.round(sampleRate * (0.004 + size * erSpread * (t + rnd()) / taps));
      if (d < len) x[d] += (rnd() > 0.5 ? 1 : -1) * erGain * Math.pow(0.8, t);
    }
  }
  // normalise energy so wet level is comparable across sizes
  let e = 0; for (const x of out) for (let i = 0; i < len; i++) e += x[i] * x[i];
  const g = e > 0 ? 1 / Math.sqrt(e / 2) * 0.6 : 1;
  for (const x of out) for (let i = 0; i < len; i++) x[i] *= g;
  return out;
}

/** Waveshaper transfer curve. amount 0..1. */
export function driveCurve(amount = 0.5, type = 'soft', n = 2048) {
  const c = new Float32Array(n);
  const k = 1 + amount * 49;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    let y;
    if (type === 'hard') y = Math.max(-1, Math.min(1, x * k * 0.6));
    else if (type === 'tube') y = x >= 0 ? Math.tanh(x * k * 0.5) : Math.tanh(x * k * 0.35) * 0.9; // asymmetric -> even harmonics
    else if (type === 'fuzz') y = Math.sign(x) * (1 - Math.exp(-Math.abs(x) * k));
    else y = Math.tanh(x * k * 0.5) / Math.tanh(k * 0.5); // soft saturation, normalised
    c[i] = y;
  }
  return c;
}
