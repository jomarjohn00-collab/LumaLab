// 1.6.6 mastering stage on the master bus — the SAME node chain runs live (studio playback) and offline (export,
// mastering preview), after the master FX and independent of every track's FX:
//   input -> high-pass 25 Hz -> low shelf -> mid peak -> high shelf -> 8 reference-match bands (1.7.7) -> glue compressor -> mid/side width
//         -> makeup (loudness) gain -> look-ahead brickwall limiter (ceiling) -> output
// Turning mastering on/off never touches the track FX chains: MixGraph crossfades between this chain and a
// latency-matched dry path.
import { scaledPreset } from '../model/mastering-def.js';
import { isLive, when } from './effects.js';
import { normMatch, MATCH_BANDS } from '../dsp/matcheq.js';

/** Chromium's DynamicsCompressorNode delays its signal by a fixed 6 ms look-ahead */
export const COMPRESSOR_DELAY = 0.006;
export const masterLimiterLatency = sr => (Math.round(sr * 0.003) + 4) / sr; // + the true-peak detector (1.8.5)

const ramp = (ctx, param, v) => { if (isLive(ctx)) { try { param.setTargetAtTime(v, when(ctx), param.automationRate === 'k-rate' ? 0.05 : 0.02); return; } catch { /* */ } } param.value = v; };

/**
 * @param {BaseAudioContext} ctx
 * @param {object} ms project.mastering ({preset, intensity, targetLufs, ceilingDb, gainDb})
 * @param {{limiter?: boolean, makeup?: boolean}} o  limiter/makeup off = "pre-finish" stage for exports, where the
 *   exact loudness normalisation + true-peak limiting run afterwards on the whole song (dsp/finish.js)
 */
export function buildMastering(ctx, ms, { limiter = true, makeup = true } = {}) {
  const input = ctx.createGain(), output = ctx.createGain();
  const bq = (type, f, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
  const hp = bq('highpass', 25), lo = bq('lowshelf', 110), mid = bq('peaking', 1500, 0.8), hi = bq('highshelf', 9000);
  const comp = ctx.createDynamicsCompressor(); comp.knee.value = 8;
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2), g = () => ctx.createGain();
  const LtoL = g(), RtoL = g(), LtoR = g(), RtoR = g(), mk = g(), trim = g();
  // 1.7.1 saturation: parallel soft-clip (fixed tanh curve, oversampled) blended in by the Saturation control
  const satIn = g(), satWet = g(), satDry = g(), satOut = g(), sh = ctx.createWaveShaper(); sh.oversample = '4x';
  { const N = 2048, c = new Float32Array(N); for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * 2 - 1; c[i] = Math.tanh(2.2 * x) / Math.tanh(2.2); } sh.curve = c; }
  satIn.connect(satDry).connect(satOut); satIn.connect(sh).connect(satWet).connect(satOut);
  // 1.7.7 Reference matching: 8 peaking bands (0 dB = transparent until a reference is matched)
  const mb = Array.from({ length: MATCH_BANDS }, (_, i) => { const b = bq('peaking', 100 * Math.pow(2, i), 1); b.gain.value = 0; return b; });
  let tail = input.connect(hp).connect(lo).connect(mid).connect(hi); for (const b of mb) tail = tail.connect(b); tail.connect(satIn); satOut.connect(comp).connect(split);
  split.connect(LtoL, 0).connect(merge, 0, 0); split.connect(RtoL, 1).connect(merge, 0, 0);
  split.connect(LtoR, 0).connect(merge, 0, 1); split.connect(RtoR, 1).connect(merge, 0, 1);
  merge.connect(mk);
  let lim = null, latency = COMPRESSOR_DELAY;
  if (limiter) {
    lim = new AudioWorkletNode(ctx, 'lumalab-fx', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { kind: 'brickwall', params: { ceilingDb: ms.ceilingDb ?? -1, releaseMs: 100, lookaheadMs: 3 } } });
    mk.connect(lim).connect(trim).connect(output); latency += masterLimiterLatency(ctx.sampleRate);
  } else mk.connect(trim).connect(output);
  const apply = (m, live) => {
    const s = scaledPreset(m.preset, m.intensity, m), set = live ? (p, v) => ramp(ctx, p, v) : (p, v) => { p.value = v; };
    set(lo.frequency, s.eq.lowFreq); set(lo.gain, s.eq.low); set(mid.frequency, s.eq.midFreq); set(mid.gain, s.eq.mid);
    set(hi.frequency, s.eq.highFreq); set(hi.gain, s.eq.high);
    const mt = normMatch(m.match), on = !!mt?.on && mt.bands.length;
    mb.forEach((b, i) => { const x = on ? mt.bands[i] : null; if (x) { set(b.frequency, Math.min(x.freq, ctx.sampleRate * 0.45)); set(b.Q, x.q); } set(b.gain, x ? x.gain * mt.amount : 0); });
    set(comp.threshold, s.comp.threshold); set(comp.ratio, s.comp.ratio); set(comp.attack, s.comp.attack / 1000); set(comp.release, s.comp.release / 1000);
    const k = s.width / 2; set(LtoL.gain, 0.5 + k); set(RtoR.gain, 0.5 + k); set(RtoL.gain, 0.5 - k); set(LtoR.gain, 0.5 - k);
    set(mk.gain, makeup ? Math.pow(10, Math.max(-12, Math.min(12, m.gainDb || 0)) / 20) : 1);
    set(satWet.gain, s.saturation * 0.6); set(satDry.gain, 1 - s.saturation * 0.35); set(trim.gain, Math.pow(10, s.outputDb / 20));
    // Limiter off = the brick-wall stage only catches true overs (ceiling at 0 dBFS); the safety limiter stays after it
    lim?.port.postMessage({ params: { ceilingDb: s.limiter ? (m.ceilingDb ?? -1) : -0.1 } });
  };
  apply(ms, isLive(ctx) && false);
  return {
    input, output, latency, comp, limiterNode: lim, matchBands: mb,
    update(m) { apply(m, true); },
    dispose() { try { lim?.port.close?.(); } catch { /* */ } try { input.disconnect(); output.disconnect(); mk.disconnect(); } catch { /* */ } },
  };
}

/** what changes the live mastering sound (rebuild-free: everything is a parameter) */
export const masteringSig = m => JSON.stringify([m?.enabled, m?.preset, m?.intensity, m?.ceilingDb, m?.gainDb, m?.eqLow, m?.eqMid, m?.eqHigh, m?.compAmount, m?.width, m?.saturation, m?.limiter, m?.outputDb, m?.match]);
