// 1.8.1 offline click test (used by tests/e2e/v181.py; nothing here runs during normal use).
// Renders an edited multitrack session through the REAL export path (audio/render.js renderMix = the same MixGraph,
// Tune chain, FX rack, mastering stage and safety limiter the studio plays) with Tune, FX and Master each switched on
// and off (all 8 combinations), and looks for clicks two ways:
//   1. sample-to-sample discontinuities: dsp/clickdetect.js (second-difference spikes far above the local curvature);
//   2. high-pass energy spikes: the energy of the second difference in 2.5 ms windows against the median window.
// The session is built to provoke clicks: pure sines (any hard cut is audible and measurable), clip edges in the middle of
// a cycle, a clip split twice at non-zero samples, a looped slice (loop seams), an overlapping second take, a mid-song
// mute toggle and a volume automation ramp. It also checks the headroom: nothing over the −0.3 dBFS safety ceiling.
import { engine } from './engine.js';
import { renderMix } from './render.js';
import { createProject, createTrack, addAudioClip, splitClip, toggleClipLoop } from '../model/project.js';
import { newFx } from '../model/effects-def.js';
import { normTune } from '../model/tune.js';
import { detectClicks } from '../dsp/clickdetect.js';

export const CLICK_SECONDS = 4.5;

function sine(sr, hz, amp, seconds) {
  const n = Math.round(seconds * sr), b = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr });
  const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = amp * Math.sin(2 * Math.PI * hz * i / sr);
  b.copyToChannel(a, 0); b.copyToChannel(a, 1); return b;
}

/** the edited session; `on` = { tune, fx, master } */
export function clickProject(sr, on = {}) {
  const p = createProject('Click test'); p.bpm = 100;
  engine.cacheBuffer(`ct_a_${sr}`, sine(sr, 220, 0.22, 6));
  engine.cacheBuffer(`ct_b_${sr}`, sine(sr, 329.63, 0.16, 6));
  engine.cacheBuffer(`ct_c_${sr}`, sine(sr, 440, 0.1, 1));
  // A: one long clip, split twice at non-zero samples (the pieces must join seamlessly)
  const a = createTrack(p, 'audio', 'Lead'); a.volume = 0.9;
  const ca = addAudioClip(p, a.id, `ct_a_${sr}`, 0, 4.2, 'Lead');
  const mid = splitClip(p, ca.id, 1.00337); splitClip(p, mid.id, 2.51771);
  // B: a clip that starts and ends mid-cycle (in the middle of the source), plus an overlapping second take
  const b = createTrack(p, 'audio', 'Double'); b.volume = 0.8;
  const cb = addAudioClip(p, b.id, `ct_b_${sr}`, 0.50131, 1.7, 'Take 1'); cb.offset = 0.31719;
  const cb2 = addAudioClip(p, b.id, `ct_b_${sr}`, 2.0, 1.9, 'Take 2'); cb2.offset = 1.13;
  // C: a 0.37 s slice looped (loop seams)
  const c = createTrack(p, 'audio', 'Loop'); c.volume = 0.7;
  const cc = addAudioClip(p, c.id, `ct_c_${sr}`, 0.2, 0.37, 'Loop'); toggleClipLoop(p, cc.id); toggleClipLoop(p, cc.id); toggleClipLoop(p, cc.id);
  cc.duration = 3.6;
  // volume automation ramp on A (gain moves must be smooth)
  a.auto = { volume: [[0, 0.9], [1.5, 0.9], [2.2, 0.35], [3.0, 0.9]] };
  if (on.tune) for (const t of [a, b]) t.tune = normTune({ ...t.tune, enabled: true, mode: 'classic', style: null, strength: 0.85, key: 9, scale: 'minor' }, p);
  else for (const t of [a, b, c]) t.tune = normTune({ ...t.tune, enabled: false }, p);
  if (on.fx) {
    a.fx = [newFx('compressor', {}), newFx('eq3', {}), newFx('plateReverb', {})];
    b.fx = [newFx('chorus', {}), newFx('delay', {})];
    c.fx = [newFx('lowpass', {})];
  }
  if (on.master) { p.mastering = { ...p.mastering, enabled: true, preset: 'Universal', intensity: 60 }; p.master.fx = [newFx('compressor', {})]; }
  return p;
}

/** high-pass (second difference) energy in 2.5 ms windows: the worst window over the median window */
export function hpSpike(x, sr, from = 0, to = x.length) {
  const W = Math.max(32, Math.round(sr * 0.0025)), e = [];
  for (let s = Math.max(2, from); s + W <= to; s += W) { let acc = 0; for (let i = s; i < s + W; i++) { const d = x[i] - 2 * x[i - 1] + x[i - 2]; acc += d * d; } e.push(acc); }
  if (!e.length) return { ratio: 0, at: -1 };
  const sorted = e.slice().sort((p, q) => p - q), med = sorted[sorted.length >> 1] || 1e-20;
  let mx = 0, at = 0; e.forEach((v, i) => { if (v > mx) { mx = v; at = i; } });
  return { ratio: mx / Math.max(med, 1e-14), at: (from + at * W) / sr };
}

/** render one combination and measure it */
export async function clickRender(on, { sr = 48000 } = {}) {
  const p = clickProject(sr, on);
  const out = await renderMix(p, { sampleRate: sr, tail: 0.5 });
  const L = out.getChannelData(0), R = out.getChannelData(1), to = Math.min(L.length, Math.round(CLICK_SECONDS * sr));
  let peak = 0, finite = true; for (const ch of [L, R]) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (!(v <= 1e9)) { finite = false; break; } if (v > peak) peak = v; }
  const d = detectClicks([L, R], { from: Math.round(0.01 * sr), to, floor: 0.02, ratio: 24 });
  const hp = [hpSpike(L, sr, Math.round(0.01 * sr), to), hpSpike(R, sr, Math.round(0.01 * sr), to)].sort((x, y) => y.ratio - x.ratio)[0];
  return { name: `Tune ${on.tune ? 'on' : 'off'} · FX ${on.fx ? 'on' : 'off'} · Master ${on.master ? 'on' : 'off'}`, ...on, sr, clicks: d.clicks, positions: d.positions.slice(0, 6).map(i => +(i / sr).toFixed(4)), maxJump: +d.maxJump.toFixed(4), maxD2: +d.maxD2.toFixed(4), hpRatio: +hp.ratio.toFixed(1), hpAt: +hp.at.toFixed(3), peakDb: +(20 * Math.log10(peak + 1e-12)).toFixed(2), finite };
}

/** all 8 combinations of Tune / FX / Master */
export async function clickSuite({ sr = 48000 } = {}) {
  const rows = [];
  for (const tune of [false, true]) for (const fx of [false, true]) for (const master of [false, true]) rows.push(await clickRender({ tune, fx, master }, { sr }));
  return rows;
}

/** proof that the detectors can see a click: the clean render with one 1.5 ms dropout (a buffer underrun) cut into it */
export async function clickControl({ sr = 48000 } = {}) {
  const out = await renderMix(clickProject(sr, {}), { sampleRate: sr, tail: 0.5 });
  const L = out.getChannelData(0).slice(), at = Math.round(1.7531 * sr);
  L.fill(0, at, at + Math.round(0.0015 * sr));
  const d = detectClicks([L], { from: Math.round(0.01 * sr), to: Math.round(CLICK_SECONDS * sr), floor: 0.02, ratio: 24 }), hp = hpSpike(L, sr, Math.round(0.01 * sr), Math.round(CLICK_SECONDS * sr));
  return { clicks: d.clicks, hpRatio: +hp.ratio.toFixed(1), hpAt: +hp.at.toFixed(3), at: +(at / sr).toFixed(4) };
}
