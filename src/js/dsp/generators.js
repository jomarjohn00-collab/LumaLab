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
  // 1.6.5 (clean tails): the IR runs 30 % past the -60 dB point (to about -78 dB) and ends in a raised-cosine fade, so the
  // tail never stops abruptly (a truncated IR is a soft click at the end of every reverb tail)
  const len = Math.max(1, Math.round(sampleRate * (preDelay + decay * TAIL_EXTRA)));
  const out = [new Float32Array(len), new Float32Array(len)];
  const pd = Math.round(preDelay * sampleRate);
  // 1.6.5: spring (dispersive "boing": chirped flutter echoes on a thin tail), church (very long, slow build-up),
  // reverse (hall tail played backwards = swell); chamber (dense, mid-heavy)
  const C = { room: [0.15, 0.8, 0, 8, 0.6, 0.045], studio: [0.2, 0.85, 0, 14, 0.9, 0.03], hall: [0.25, 0.9, 0.07, 6, 0.35, 0.09], plate: [0.04, 0.45, 0, 0, 0, 0],
    spring: [0.3, 0.6, 0, 0, 0, 0], church: [0.3, 0.92, 0.12, 5, 0.3, 0.12], reverse: [0.25, 0.9, 0.07, 0, 0, 0], chamber: [0.18, 0.75, 0.02, 10, 0.5, 0.05] }[character] || [0.15, 0.8, 0, 8, 0.6, 0.045];
  const [k0, kd, build, taps, erGain, erSpread] = C;
  for (let c = 0; c < 2; c++) {
    const rnd = prng(seed + c * 101);
    const x = out[c];
    let lp = 0;
    for (let i = pd; i < len; i++) {
      const t = (i - pd) / sampleRate;
      let env = Math.pow(10, -3 * t / decay);           // -60 dB at `decay` seconds
      // hall: diffuse energy builds up before it decays; 1.7.7: Size also sets the build-up time for every character
      // (a big space takes longer to fill), so the Size knob is audible on plate / spring / reverse / convolution too
      const bt = build + size * 0.05; if (bt > 0) env *= 1 - Math.exp(-t / bt);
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
  if (character === 'spring') {
    // spring tank: echoes every ~30–45 ms, each a short downward chirp (higher frequencies arrive first = dispersion)
    const spacing = 0.028 + 0.02 * size, chirpLen = Math.round(0.012 * sampleRate);
    for (let c = 0; c < 2; c++) {
      const x = out[c];
      for (let r = 0; pd + r * spacing * sampleRate < len; r++) {
        const start = pd + Math.round((r + c * 0.13) * spacing * sampleRate), amp = Math.pow(10, -3 * r * spacing / decay) * 0.8;
        for (let i = 0; i < chirpLen && start + i < len; i++) { const t = i / sampleRate, f = 3200 - 2600 * (i / chirpLen); x[start + i] += amp * Math.sin(2 * Math.PI * f * t) * Math.sin(Math.PI * i / chirpLen); }
      }
    }
  }
  if (character === 'reverse') for (const x of out) { const tail = x.subarray(pd); tail.reverse(); }
  fadeTail(out, sampleRate, character === 'reverse' ? 0.006 : decay * 0.25);
  // normalise energy so wet level is comparable across sizes
  let e = 0; for (const x of out) for (let i = 0; i < len; i++) e += x[i] * x[i];
  const g = e > 0 ? 1 / Math.sqrt(e / 2) * 0.6 : 1;
  for (const x of out) for (let i = 0; i < len; i++) x[i] *= g;
  return out;
}

const TAIL_EXTRA = 1.3;
/** raised-cosine fade over the last `seconds` of each channel (never more than half the IR) */
export function fadeTail(chans, sampleRate, seconds) {
  for (const x of chans) {
    const n = Math.min(Math.floor(x.length / 2), Math.max(1, Math.round(seconds * sampleRate)));
    for (let i = 0; i < n; i++) x[x.length - n + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i + 1) / n);
  }
}

/**
 * 1.6.5 auto gain-match: RMS gain of a waveshaper curve (with `pre` gain in front of it) for a sine at `amp`, i.e. how
 * much louder the shaper makes a typical signal. Dividing by it keeps the level steady while the drive changes.
 */
export function shaperGain(curve, pre = 1, amp = 0.25, n = 512) {
  const N = curve.length; let ei = 0, eo = 0;
  for (let i = 0; i < n; i++) {
    const x = amp * Math.sin(2 * Math.PI * i / n), u = Math.max(-1, Math.min(1, x * pre)), f = (u + 1) / 2 * (N - 1), k = Math.min(N - 2, Math.floor(f)), y = curve[k] + (curve[k + 1] - curve[k]) * (f - k);
    ei += x * x; eo += y * y;
  }
  return ei > 0 ? Math.sqrt(eo / ei) : 1;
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
