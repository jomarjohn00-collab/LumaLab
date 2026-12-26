// 1.7.1 AI Vocal Enhancer: builds a real cleanup + polish chain for a recorded vocal in three modes. When a voice
// analysis ran (dsp/analysis.js analyzeVoice: noise floor, level, crest factor, brightness, sibilance) the settings
// follow the measurements; otherwise safe defaults are used. The chain is inserted as ONE custom FX ("AI Vocal Enhancer")
// in front of the track's effects, so the original recording is never changed and A/B is a bypass switch.
import { newSlot, newCustomDef, sanitizeCustomDef } from './custom-fx.js';

export const ENHANCER_MODES = [['light', 'Light', 'Subtle cleanup: rumble, noise between phrases, harsh "s".'], ['studio', 'Studio', 'Balanced enhancement: cleanup, EQ, compression, presence and air.'], ['advanced', 'Advanced', 'Detailed processing: resonance and mud control, breath and plosive control, leveling, stereo enhancement.']];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** the enhancer chain: [{ type, params, why }] — every step names the problem it addresses */
export function enhancerChain(mode = 'studio', a = null) {
  const m = ['light', 'studio', 'advanced'].includes(mode) ? mode : 'studio';
  const k = { light: 0.45, studio: 0.75, advanced: 1 }[m];
  const noise = a && Number.isFinite(a.noiseFloorDb) ? a.noiseFloorDb : -60;
  const dark = a && a.centroidHz ? a.centroidHz < 1300 : false, bright = a && a.centroidHz ? a.centroidHz > 2600 : false;
  const sib = a && Number.isFinite(a.sibilance) ? a.sibilance : 0.08, crest = a && Number.isFinite(a.crestDb) ? a.crestDb : 14;
  const out = [];
  const add = (type, params, why) => out.push({ type, params, why });
  add('highpass', { frequency: m === 'light' ? 75 : 85, q: 0.71 }, 'Rumble and handling-noise removal below the voice.');
  if (m === 'advanced') add('dynamicEq', { frequency: 120, q: 1, range: -8 }, 'Plosive reduction: "p" and "b" pops are turned down only when they hit.');
  add('noiseRemover', { amount: clamp((noise + 75) / 40, 0.2, 0.9) * k, fade: 0.5 }, `Background-noise reduction between phrases${a ? ` (noise floor measured at ${noise.toFixed(0)} dBFS)` : ''}.`);
  if (m !== 'light') add('breath', { reduction: m === 'advanced' ? -16 : -9 }, 'Breath control: breaths are lowered, not removed.');
  add('deesser', { frequency: bright ? 7000 : 6500, threshold: clamp(-24 - sib * 60, -40, -20), amount: m === 'light' ? 5 : 8 }, `De-essing${sib > 0.12 ? ' (strong sibilance measured)' : ''}.`);
  if (m !== 'light') add('clarity', { amount: dark ? 0.6 : 0.45, mudFreq: 300 }, 'Mud removal around 300 Hz and clarity.');
  if (m === 'advanced') add('dynamicEq', { frequency: 2800, q: 2, range: -6 }, 'Resonance control: a harsh 2.8 kHz ring is tamed only when it builds up.');
  add(m === 'light' ? 'compressor' : 'vocalcomp', m === 'light' ? { threshold: -20, ratio: 2, attack: 15, release: 160, knee: 10, makeup: 1.5 } : { amount: clamp(0.4 + (crest - 14) * 0.02, 0.3, 0.8) * (m === 'advanced' ? 1.05 : 1), speed: 'medium' }, `Compression${crest > 18 ? ' (wide dynamics measured)' : ''}.`);
  if (m !== 'light') add('enhancer', { amount: 0.4 * k, body: 0.25, presence: dark ? 0.7 : bright ? 0.35 : 0.55, air: dark ? 0.65 : bright ? 0.3 : 0.5 }, 'Presence and air enhancement.');
  else add('eq3', { low: 0, mid: 0.5, midFreq: 3000, high: dark ? 1.5 : 0.5 }, 'A touch of presence.');
  if (m === 'advanced') { add('rider', { target: -18, range: 6, speed: 400 }, 'Vocal leveling: quiet words come up, loud ones go down.'); add('widener', { width: 1.2, haas: 0 }, 'Gentle stereo enhancement (mono-safe M/S width, no delay).'); }
  return { mode: m, analyzed: !!a, chain: out };
}

/** a custom-FX definition for the enhancer (inserted at the front of the track's chain as one slot) */
export function enhancerDef(mode = 'studio', a = null) {
  const { chain, analyzed } = enhancerChain(mode, a), d = newCustomDef(`AI Vocal Enhancer · ${mode[0].toUpperCase()}${mode.slice(1)}`);
  d.category = 'Vocal'; d.desc = `${analyzed ? 'Tuned to your recording' : 'Default settings'} — ${ENHANCER_MODES.find(x => x[0] === mode)?.[2] || ''}`;
  d.slots = chain.map(c => newSlot(c.type, c.params)); d.enhancer = mode;
  return sanitizeCustomDef(d);
}
