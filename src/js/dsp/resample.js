// 1.6.9 high-quality sample-rate conversion (pure, unit-tested). Recorded or imported audio whose sample rate differs
// from the AudioContext's (a 44.1 kHz file in a 48 kHz session, a take recorded before the output switched to Bluetooth,
// a project opened on another phone) used to be resampled on the fly by AudioBufferSourceNode, whose linear
// interpolation adds aliasing "grit" and costs CPU on every playback. LumaLab now converts such buffers once, with a
// windowed-sinc filter (Blackman-Harris window, 16 zero crossings, anti-alias cutoff when downsampling), and caches them.

const ZC = 16, PHASES = 512;
let table = null;
function kernelTable() {
  if (table) return table;
  // h(x) for x in [0, ZC] sampled at 1/PHASES; windowed sinc, symmetric
  const N = ZC * PHASES + 2; table = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const x = i / PHASES;
    const s = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = x >= ZC ? 0 : (() => { const t = 0.5 + 0.5 * (x / ZC); const a = 2 * Math.PI * t; return 0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a); })();
    table[i] = s * w;
  }
  return table;
}

/** resample one channel from `inRate` to `outRate` */
export function resampleChannel(x, inRate, outRate) {
  if (inRate === outRate) return Float32Array.from(x);
  const T = kernelTable(), ratio = inRate / outRate, n = x.length;
  const outLen = Math.max(1, Math.round(n / ratio)), y = new Float32Array(outLen);
  const cut = Math.min(1, 1 / ratio), span = ZC / cut; // when downsampling, widen the kernel and lower the cutoff
  const step = cut * PHASES;
  for (let j = 0; j < outLen; j++) {
    const t = j * ratio;
    const k0 = Math.max(0, Math.ceil(t - span)), k1 = Math.min(n - 1, Math.floor(t + span));
    let acc = 0, norm = 0;
    for (let k = k0; k <= k1; k++) {
      const p = Math.abs(t - k) * step, i = p | 0;
      if (i >= ZC * PHASES) continue;
      const f = p - i, h = T[i] + (T[i + 1] - T[i]) * f;
      acc += x[k] * h; norm += h;
    }
    y[j] = norm > 1e-9 ? acc / norm : 0; // unity gain at DC whatever the phase
  }
  return y;
}

/** resample several channels; returns {channels, sampleRate} */
export function resampleChannels(chans, inRate, outRate) {
  return { channels: chans.map(c => resampleChannel(c, inRate, outRate)), sampleRate: outRate };
}
