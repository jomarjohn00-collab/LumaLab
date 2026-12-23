// Built-in virtual instruments, synthesised with Web Audio (no samples to download):
//  - LumaLab 808-style drum kit (8 voices)
//  - subtractive synth / bass presets for the piano roll
// Pattern clips are rendered to AudioBuffers with OfflineAudioContext and cached, so playback, mixing and export
// all treat them exactly like recorded audio.
import { drumEvents, noteEvents, drumPatternLength, notePatternLength } from '../dsp/music.js';
import { midiToFreq } from '../dsp/scales.js';
import { prng } from '../dsp/generators.js';

const noiseCache = new WeakMap();
function noiseBuffer(ctx) {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = b.getChannelData(0), r = prng(99);
    for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}

function env(ctx, param, t, peak, attack, decay, floor = 0.0001) {
  param.setValueAtTime(floor, t);
  param.exponentialRampToValueAtTime(Math.max(floor, peak), t + attack);
  param.exponentialRampToValueAtTime(floor, t + attack + decay);
}

function noise(ctx, out, t, dur, filterType, freq, q, vel, decay) {
  const src = ctx.createBufferSource(); src.buffer = noiseBuffer(ctx);
  const f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain(); env(ctx, g.gain, t, vel, 0.001, decay);
  src.connect(f).connect(g).connect(out);
  src.start(t, Math.random() * 0.5); src.stop(t + dur);
}

function tone(ctx, out, t, type, f0, f1, sweep, vel, decay) {
  const o = ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + sweep);
  const g = ctx.createGain(); env(ctx, g.gain, t, vel, 0.001, decay);
  o.connect(g).connect(out); o.start(t); o.stop(t + decay + 0.05);
}

export const DRUM_VOICES = {
  kick: (c, o, t, v) => { tone(c, o, t, 'sine', 150, 42, 0.12, v * 1.0, 0.5); tone(c, o, t, 'triangle', 600, 60, 0.02, v * 0.25, 0.03); },
  snare: (c, o, t, v) => { tone(c, o, t, 'triangle', 240, 170, 0.05, v * 0.5, 0.12); noise(c, o, t, 0.3, 'highpass', 1500, 0.7, v * 0.7, 0.2); },
  clap: (c, o, t, v) => { for (let i = 0; i < 3; i++) noise(c, o, t + i * 0.011, 0.05, 'bandpass', 1300, 1.5, v * 0.6, 0.03); noise(c, o, t + 0.033, 0.3, 'bandpass', 1200, 1.2, v * 0.7, 0.18); },
  chh: (c, o, t, v) => noise(c, o, t, 0.1, 'highpass', 8000, 0.8, v * 0.45, 0.05),
  ohh: (c, o, t, v) => noise(c, o, t, 0.5, 'highpass', 7000, 0.8, v * 0.4, 0.35),
  tom: (c, o, t, v) => tone(c, o, t, 'sine', 220, 110, 0.18, v * 0.8, 0.35),
  rim: (c, o, t, v) => { tone(c, o, t, 'square', 1700, 1600, 0.01, v * 0.25, 0.03); noise(c, o, t, 0.04, 'bandpass', 3000, 3, v * 0.3, 0.02); },
  perc: (c, o, t, v) => { tone(c, o, t, 'square', 800, 790, 0.01, v * 0.2, 0.18); tone(c, o, t, 'square', 540, 535, 0.01, v * 0.2, 0.18); },
};

export const INSTRUMENTS = {
  lead: { name: 'Glass Lead', osc: ['sawtooth', 'sawtooth'], detune: 9, cutoff: 3200, res: 4, a: 0.01, d: 0.2, s: 0.6, r: 0.18, envAmt: 2500, gain: 0.25 },
  pad: { name: 'Soft Pad', osc: ['sawtooth', 'triangle'], detune: 14, cutoff: 1400, res: 1, a: 0.35, d: 0.5, s: 0.7, r: 0.8, envAmt: 600, gain: 0.22 },
  pluck: { name: 'Pluck', osc: ['square', 'triangle'], detune: 5, cutoff: 1200, res: 6, a: 0.002, d: 0.25, s: 0.0, r: 0.15, envAmt: 4500, gain: 0.28 },
  keys: { name: 'Electric Keys', osc: ['triangle', 'sine'], detune: 3, cutoff: 5000, res: 0.7, a: 0.004, d: 0.8, s: 0.25, r: 0.3, envAmt: 0, gain: 0.35 },
  sub: { name: 'Sub Bass', osc: ['sine', 'triangle'], detune: 0, cutoff: 900, res: 0.7, a: 0.005, d: 0.3, s: 0.8, r: 0.12, envAmt: 0, gain: 0.5, octave: -1 },
  b808: { name: '808 Bass', osc: ['sine', 'sine'], detune: 0, cutoff: 3000, res: 0.5, a: 0.002, d: 1.2, s: 0.0, r: 0.3, envAmt: 0, gain: 0.6, octave: -1, glide808: true, drive: true },
  acid: { name: 'Acid Bass', osc: ['sawtooth', 'square'], detune: 2, cutoff: 500, res: 12, a: 0.003, d: 0.18, s: 0.3, r: 0.08, envAmt: 2400, gain: 0.25, octave: -1 },
};

export function playNote(ctx, out, inst, midi, t, dur, vel = 0.8, live = false) {
  const I = INSTRUMENTS[inst] || INSTRUMENTS.lead;
  const f = midiToFreq(midi + 12 * (I.octave || 0));
  const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = I.res;
  const amp = ctx.createGain(); amp.gain.value = 0;
  const end = t + dur;
  filt.frequency.setValueAtTime(I.cutoff, t);
  if (I.envAmt) { filt.frequency.linearRampToValueAtTime(I.cutoff + I.envAmt, t + I.a); filt.frequency.setTargetAtTime(I.cutoff + I.envAmt * I.s, t + I.a, I.d / 3); }
  const peak = I.gain * vel;
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(peak, t + I.a);
  amp.gain.setTargetAtTime(peak * I.s, t + I.a, I.d / 3);
  amp.gain.setTargetAtTime(0, end, I.r / 4);
  let last = filt;
  if (I.drive) { const ws = ctx.createWaveShaper(); const c = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(2.2 * x); } ws.curve = c; filt.connect(ws); last = ws; }
  last.connect(amp).connect(out);
  const oscs = [];
  I.osc.forEach((type, i) => {
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(I.glide808 ? f * 2 : f, t);
    if (I.glide808) o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
    o.detune.value = i ? I.detune : -I.detune * 0.5;
    const og = ctx.createGain(); og.gain.value = i ? 0.6 : 1;
    o.connect(og).connect(filt);
    o.start(t); o.stop(end + I.r * 2 + 0.1); oscs.push(o);
  });
  return { amp, oscs, I, peak };
}

/** Held note for the virtual keyboard / MIDI: sounds until release() (or 30 s), then runs the instrument's release. */
export function playNoteLive(ctx, out, inst, midi, vel = 0.8) {
  const t = ctx.currentTime + 0.005, n = playNote(ctx, out, inst, midi, t, 30, vel);
  let done = false;
  return { release() {
    if (done) return; done = true; const now = ctx.currentTime;
    n.amp.gain.cancelScheduledValues(now); n.amp.gain.setValueAtTime(n.amp.gain.value, now); n.amp.gain.setTargetAtTime(0, now, Math.max(0.01, n.I.r / 4));
    for (const o of n.oscs) { try { o.stop(now + n.I.r * 2 + 0.1); } catch { /* */ } }
  } };
}

export function scheduleDrums(ctx, out, pattern, bpm, t0, fromSec = 0, toSec = Infinity) {
  for (const e of drumEvents(pattern, bpm)) {
    if (e.time < fromSec - 1e-6 || e.time >= toSec) continue;
    DRUM_VOICES[e.row]?.(ctx, out, t0 + e.time - fromSec, e.vel);
  }
}

export function scheduleNotes(ctx, out, pattern, bpm, t0, fromSec = 0, toSec = Infinity, inst) {
  for (const e of noteEvents(pattern, bpm)) {
    if (e.time < fromSec - 1e-6 || e.time >= toSec) continue;
    playNote(ctx, out, inst || pattern.instrument, e.midi, t0 + e.time - fromSec, e.dur, e.vel);
  }
}

const renderCache = new Map();
/** Render a pattern clip's full source (one loop) to an AudioBuffer; cached by content + tempo + rate. */
export async function renderPatternClip(clip, bpm, sampleRate, instrument) {
  const key = JSON.stringify([clip.kind, clip.pattern, bpm, sampleRate, instrument]);
  if (renderCache.has(key)) return renderCache.get(key);
  const len = clip.kind === 'drums' ? drumPatternLength(clip.pattern, bpm) : notePatternLength(clip.pattern, bpm);
  const tail = 1.5;
  const ctx = new OfflineAudioContext(2, Math.ceil((len + tail) * sampleRate), sampleRate);
  const bus = ctx.createGain(); bus.connect(ctx.destination);
  if (clip.kind === 'drums') scheduleDrums(ctx, bus, clip.pattern, bpm, 0);
  else scheduleNotes(ctx, bus, clip.pattern, bpm, 0, 0, Infinity, instrument);
  const p = ctx.startRendering();
  renderCache.set(key, p);
  if (renderCache.size > 64) renderCache.delete(renderCache.keys().next().value);
  return p;
}
