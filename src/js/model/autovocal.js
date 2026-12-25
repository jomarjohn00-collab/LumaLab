// 1.6.6 Auto Vocal: a vocal chain whose every setting comes from measurements of the take (dsp/analysis.js
// analyzeVoice: levels, noise floor, crest factor, brightness, sibilance, rumble and mud ratios). Deterministic: the
// same take always gives the same chain, and each effect carries the measured reason. No measurement -> no chain.
import { EFFECTS, newFx } from './effects-def.js';
import { clampParams } from './fxai.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = v => Math.round(v * 10) / 10;

/**
 * @param {object} a analyzeVoice() result
 * @param {{key?: number, scale?: string}} o
 * @returns {{chain: {type, name, params, why}[], fx: () => object[], measured: object}}
 */
export function autoVocalChain(a, { key, scale } = {}) {
  if (!a || !Number.isFinite(a.rmsDb) || a.rmsDb < -90) throw new Error('No voice found in this audio to analyze.');
  const out = [], add = (type, params, why) => out.push({ type, name: EFFECTS[type]?.name || type, params: clampParams(type, { ...params }), why });
  // 1) rumble: high-pass higher when there is real energy below 90 Hz
  const lowPct = (a.lowRatio || 0) * 100, hp = lowPct > 5 ? 110 : lowPct > 1 ? 90 : 70;
  add('highpass', { frequency: hp }, `Low rumble below 90 Hz measured at ${lowPct.toFixed(1)} % of the voice energy → cut from ${hp} Hz.`);
  // 2) background noise: an expander just above the measured floor
  const snr = a.loudDb - a.noiseFloorDb;
  if (a.noiseFloorDb > -62 && snr < 40) add('expander', { threshold: Math.round(clamp(a.noiseFloorDb + 8, -75, -20)), ratio: 2, range: -18 }, `Noise floor ${a.noiseFloorDb.toFixed(0)} dBFS (${snr.toFixed(0)} dB under the voice) → expander 8 dB above it.`);
  // 3) tone: mud cut and a brightness move toward a ~1.8 kHz spectral centroid
  const mud = a.mudRatio || 0, mudCut = -r1(clamp((mud - 0.25) * 12, 0, 4)), cen = a.centroidHz || 1800;
  const high = cen < 1400 ? 2.5 : cen > 2800 ? -1.5 : 1;
  add('eq3', { low: 0, mid: mudCut, midFreq: 350, midQ: 1, high, highFreq: 9000 }, `Boxiness 200–500 Hz at ${Math.round(mud * 100)} % → ${mudCut ? `${mudCut} dB at 350 Hz` : 'no cut needed'}; brightness ${Math.round(cen)} Hz → ${high > 0 ? '+' : ''}${high} dB air.`);
  // 4) sibilance
  const sib = a.sibilance || 0;
  if (sib > 0.03) add('deesser', { frequency: 6500, threshold: Math.round(clamp(-24 - sib * 60, -40, -22)), amount: r1(clamp(4 + sib * 30, 4, 12)) }, `Sibilance (5–10 kHz) measured at ${Math.round(sib * 100)} % of the voice → de-esser threshold and ratio set from it.`);
  // 5) dynamics: threshold under the loud level, ratio from the crest factor, makeup so the voice lands near -16 dBFS RMS
  const crest = a.crestDb || 12, thr = Math.round(clamp(a.loudDb - (crest > 18 ? 10 : 7), -40, -6)), ratio = crest > 18 ? 4 : crest > 12 ? 3 : 2;
  const gr = Math.max(0, (a.loudDb - thr) * (1 - 1 / ratio)), makeup = r1(clamp(-16 - (a.loudDb - gr), 0, 12));
  add('compressor', { threshold: thr, ratio, attack: 8, release: 120, knee: 6, makeup }, `Loud parts at ${a.loudDb.toFixed(0)} dBFS, crest factor ${crest.toFixed(0)} dB → ${ratio}:1 from ${thr} dB, ${makeup} dB makeup (≈ ${gr.toFixed(1)} dB gain reduction).`);
  // 6) space + safety
  add('studioReverb', { mix: 0.1 }, 'A small studio room so the voice is not bone dry (fixed, not measured).');
  add('limiter', { gain: 0, ceiling: -1, release: 80 }, `Peak ${a.peakDb.toFixed(1)} dBFS before processing → true brick-wall at −1 dBFS so the chain can never clip.`);
  return { chain: out, measured: a, fx: () => out.map(f => newFx(f.type, f.params)) };
}
