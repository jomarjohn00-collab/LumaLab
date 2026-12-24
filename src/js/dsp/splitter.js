// LumaLab Splitter DSP: streaming stereo STFT -> per-bin masks -> two stems ("vocals" and "others") by overlap-add.
// Pure JS (no DOM), shared by the splitter Web Worker and the Node tests.
//
// Two mask sources:
//  * AI split: Deezer's Spleeter 2-stems U-Nets (MIT licence) as ONNX, run by the caller (onnxruntime-web in the worker).
//    The models take magnitude spectrograms (4096-point STFT, hop 1024, bins 0..1023 = 0..11 kHz, 512 frames per chunk)
//    and return each stem's estimated magnitude; we turn them into ratio masks v²/(v²+a²) like Spleeter/sherpa-onnx do,
//    and extend the mask above 11 kHz with the average of its top 64 bins (Spleeter's "average" extension) so the
//    vocal stem keeps its air instead of being cut at 11 kHz.
//  * Quick split (karaoke-style, lower quality): centre-channel extraction. Bins where left and right are in phase and
//    equally loud are treated as "vocals" (the lead voice is usually panned centre), the rest as "others". Needs a
//    stereo mix; bass and kick are also centre-panned, so the mask is limited to 150 Hz – 9 kHz.
// Because the two masks always add up to 1, vocals + others reconstructs the original mix.
import { FFT, hann } from './fft.js';

export const SPLIT = Object.freeze({ sampleRate: 44100, nfft: 4096, hop: 1024, modelBins: 1024, chunkFrames: 512 });

/** number of STFT frames covering `len` samples (signal padded by nfft zeros on both sides) */
export const frameCount = (len, { nfft = SPLIT.nfft, hop = SPLIT.hop } = {}) => Math.floor((nfft + len - 1) / hop) + 1;

/**
 * Streaming STFT mask processor.
 * @param {Float32Array} L
 * @param {Float32Array} R  (pass L again for mono)
 * @param {(chunk:{frames:number, bins:number, reL,imL,reR,imR, mL:Float32Array, mR:Float32Array, index:number, count:number}) => (void|Promise<void>)} maskChunk
 *        fills mL/mR (frames × bins, values 0..1 = share that goes to the "vocals" stem)
 * @returns {Promise<{vocals: Float32Array[], others: Float32Array[]}>}
 */
export async function maskSeparate(L, R, maskChunk, { nfft = SPLIT.nfft, hop = SPLIT.hop, chunkFrames = SPLIT.chunkFrames, onProgress, signal } = {}) {
  const len = L.length, bins = nfft / 2 + 1, F = frameCount(len, { nfft, hop });
  if (hop * 4 !== nfft) throw new Error('hop must be nfft/4 (Hann overlap-add)');
  const fft = new FFT(nfft), win = hann(nfft), norm = 1 / 1.5; // Σ hann² at hop n/4 = 1.5
  const out = { vocals: [new Float32Array(len), new Float32Array(len)], others: [new Float32Array(len), new Float32Array(len)] };
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  const C = Math.min(chunkFrames, F);
  const reL = new Float32Array(C * bins), imL = new Float32Array(C * bins), reR = new Float32Array(C * bins), imR = new Float32Array(C * bins);
  const mL = new Float32Array(C * bins), mR = new Float32Array(C * bins);
  const count = Math.ceil(F / C);
  for (let ci = 0; ci < count; ci++) {
    if (signal?.aborted) throw Object.assign(new Error('Split cancelled'), { code: 'aborted' });
    const t0 = ci * C, frames = Math.min(C, F - t0);
    // analysis: both channels in one complex FFT (z = l + i·r)
    for (let f = 0; f < frames; f++) {
      const start = (t0 + f) * hop - nfft; // sample index of the frame's first sample (padding = nfft zeros)
      for (let i = 0; i < nfft; i++) { const j = start + i; const ok = j >= 0 && j < len; re[i] = ok ? L[j] * win[i] : 0; im[i] = ok ? R[j] * win[i] : 0; }
      fft.transform(re, im);
      const o = f * bins;
      for (let k = 0; k < bins; k++) {
        const nk = (nfft - k) % nfft, zr = re[k], zi = im[k], cr = re[nk], ci2 = -im[nk];
        reL[o + k] = 0.5 * (zr + cr); imL[o + k] = 0.5 * (zi + ci2);   // (Z_k + conj Z_{n-k}) / 2
        reR[o + k] = 0.5 * (zi - ci2); imR[o + k] = -0.5 * (zr - cr);  // (Z_k - conj Z_{n-k}) / 2i
      }
    }
    if (frames < C) { reL.fill(0, frames * bins); imL.fill(0, frames * bins); reR.fill(0, frames * bins); imR.fill(0, frames * bins); }
    mL.fill(0); mR.fill(0);
    await maskChunk({ frames, capacity: C, bins, reL, imL, reR, imR, mL, mR, index: ci, count });
    // synthesis: vocals = m·X, others = (1-m)·X, both channels again packed into one inverse FFT per stem
    for (let f = 0; f < frames; f++) {
      const o = f * bins, start = (t0 + f) * hop - nfft;
      for (const stem of ['vocals', 'others']) {
        const v = stem === 'vocals';
        for (let k = 0; k < bins; k++) {
          const gl = v ? mL[o + k] : 1 - mL[o + k], gr = v ? mR[o + k] : 1 - mR[o + k];
          const lr = reL[o + k] * gl, li = imL[o + k] * gl, rr = reR[o + k] * gr, ri = imR[o + k] * gr;
          re[k] = lr - ri; im[k] = li + rr;                         // A + iB
          if (k > 0 && k < nfft / 2) { re[nfft - k] = lr + ri; im[nfft - k] = -li + rr; } // conj(A) + i·conj(B)
        }
        fft.transform(re, im, true);
        const [oL, oR] = out[stem];
        for (let i = 0; i < nfft; i++) {
          const j = start + i; if (j < 0 || j >= len) continue;
          const w = win[i] * norm / nfft; oL[j] += re[i] * w; oR[j] += im[i] * w;
        }
      }
    }
    onProgress?.((ci + 1) / count);
    if (ci % 2 === 1) await new Promise(r => setTimeout(r, 0)); // let cancel messages in
  }
  return out;
}

/** Spleeter input tensor [2, 1, chunkFrames, 1024] (channel-major magnitudes) from a chunk */
export function spleeterInput(ch, x = new Float32Array(2 * ch.capacity * SPLIT.modelBins)) {
  const B = SPLIT.modelBins, { bins, frames, capacity } = ch;
  x.fill(0);
  for (let c = 0; c < 2; c++) {
    const re = c ? ch.reR : ch.reL, im = c ? ch.imR : ch.imL, base = c * capacity * B;
    for (let f = 0; f < frames; f++) for (let k = 0; k < B; k++) x[base + f * B + k] = Math.hypot(re[f * bins + k], im[f * bins + k]);
  }
  return x;
}

/** turn the two models' magnitude estimates into ratio masks (extended above 11 kHz with the top-64-bin average) */
export function spleeterMasks(ch, vocals, accomp) {
  const B = SPLIT.modelBins, { bins, frames, capacity } = ch, eps = 1e-10;
  for (let c = 0; c < 2; c++) {
    const m = c ? ch.mR : ch.mL, base = c * capacity * B;
    for (let f = 0; f < frames; f++) {
      let tail = 0;
      for (let k = 0; k < B; k++) {
        const v = vocals[base + f * B + k], a = accomp[base + f * B + k];
        const val = (v * v + eps / 2) / (v * v + a * a + eps);
        m[f * bins + k] = val; if (k >= B - 64) tail += val;
      }
      tail /= 64;
      for (let k = B; k < bins; k++) m[f * bins + k] = tail;
    }
  }
}

/** Quick split mask: centre-panned, phase-coherent energy between 150 Hz and 9 kHz -> vocals */
export function centerMasks(ch, { sampleRate = SPLIT.sampleRate, nfft = SPLIT.nfft, power = 4, lowHz = 150, highHz = 9000 } = {}) {
  const { bins, frames } = ch, kLo = Math.round(lowHz * nfft / sampleRate), kHi = Math.round(highHz * nfft / sampleRate), fade = 8;
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < bins; k++) {
      const i = f * bins + k;
      if (k < kLo - fade || k > kHi + fade * 4) { ch.mL[i] = ch.mR[i] = 0; continue; }
      const lr = ch.reL[i], li = ch.imL[i], rr = ch.reR[i], ri = ch.imR[i];
      const pl = lr * lr + li * li, pr = rr * rr + ri * ri, den = pl + pr;
      let m = 0;
      if (den > 1e-12) { const coh = 2 * (lr * rr + li * ri) / den; m = coh > 0 ? Math.pow(coh, power) : 0; }
      const edge = k < kLo ? 1 - (kLo - k) / fade : k > kHi ? 1 - (k - kHi) / (fade * 4) : 1;
      ch.mL[i] = ch.mR[i] = m * Math.max(0, edge);
    }
  }
}

/** how stereo is a signal: 0 = identical channels (mono), ~1 = unrelated channels */
export function stereoWidth(L, R) {
  let s = 0, d = 0; const step = Math.max(1, Math.floor(L.length / 200000));
  for (let i = 0; i < L.length; i += step) { const a = L[i] + R[i], b = L[i] - R[i]; s += a * a; d += b * b; }
  return s + d > 0 ? d / (s + d) : 0;
}

/** memory-based length limit for the Splitter (seconds) — input + two stereo float stems must fit */
export function splitLimitSeconds(deviceMemory = 4) {
  if (deviceMemory <= 1) return 4 * 60;
  if (deviceMemory <= 2) return 6 * 60;
  if (deviceMemory <= 3) return 10 * 60;
  return 15 * 60;
}

/** signal-to-distortion ratio in dB (reference vs estimate), for tests and the quality note */
export function sdr(ref, est) {
  let s = 0, e = 0; for (let i = 0; i < ref.length; i++) { s += ref[i] * ref[i]; const d = ref[i] - est[i]; e += d * d; }
  return 10 * Math.log10((s + 1e-12) / (e + 1e-12));
}
