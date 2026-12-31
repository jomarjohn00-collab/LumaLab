// 1.7.8 LumaLab Pitch (clip menu → Edit pitch): note-by-note pitch editing, non-destructive.
// Pure functions (no DOM, no Web Audio): run in the DSP worker and in Node tests.
//
//  1. analyzePitch()  — YIN pitch tracking on a decimated mono copy (≈11 kHz, 10 ms hop), octave-jump repair and a
//                        3-frame median: one { midi, rms } per frame (midi = NaN when unvoiced).
//  2. segmentNotes()  — voiced runs are cut into note "blobs" wherever the pitch settles on a new semitone for
//                        ≥ 40 ms (or the voice stops); each note keeps its own pitch curve (drift / vibrato).
//  3. targetCurve()   — the edits (per note: shift in semitones, flatten 0..1) turn into a target pitch per frame.
//  4. renderPitchEdit() — real pitch shifting: the streaming TD-PSOLA shifter (dsp/psola.js) is run offline, block by
//                        block, with the detected period and the per-frame ratio target/detected. Timing and length
//                        never change; unedited notes pass through untouched (ratio exactly 1).
// The clip's original recording is never written: the editor renders a NEW take from the original every time.
import { yin } from './yin.js';
import { Psola } from './psola.js';
import { SCALES, tunerScale } from './scales.js';

export const PITCH_HOP_SEC = 0.01;
const ANALYSIS_SR = 11025;

const mono = chans => { const n = chans[0].length, m = new Float32Array(n), k = 1 / chans.length; for (const c of chans) for (let i = 0; i < n; i++) m[i] += c[i] * k; return m; };
const median = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

/** box-filtered decimation to about ANALYSIS_SR (good enough for pitch, which lives below 1.1 kHz) */
function decimateFor(x, sr) {
  const f = Math.max(1, Math.floor(sr / ANALYSIS_SR)); if (f === 1) return { y: x, sr };
  const n = Math.floor(x.length / f), y = new Float32Array(n);
  // two passes of a box filter of width f (≈ a triangle low-pass) before picking every f-th sample
  const b = new Float32Array(x.length); let acc = 0;
  for (let i = 0; i < x.length; i++) { acc += x[i]; if (i >= f) acc -= x[i - f]; b[i] = acc / f; }
  acc = 0; const b2 = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { acc += b[i]; if (i >= f) acc -= b[i - f]; b2[i] = acc / f; }
  for (let i = 0; i < n; i++) y[i] = b2[Math.min(x.length - 1, i * f + f - 1)];
  return { y, sr: sr / f };
}

/**
 * @returns {{ hop:number, sr:number, frames:number, midi:Float32Array, rms:Float32Array }}
 *   hop in seconds; midi[i] = detected pitch (fractional MIDI) of frame i or NaN; rms[i] = level of frame i.
 */
export function analyzePitch(chans, sr, { minFreq = 70, maxFreq = 1000, hop = PITCH_HOP_SEC } = {}) {
  const x = mono(chans), { y, sr: dsr } = decimateFor(x, sr);
  const W = Math.max(256, Math.ceil(dsr / minFreq) * 2 + 32), H = Math.max(1, Math.round(dsr * hop));
  const frames = Math.max(0, Math.floor(y.length / H));
  const midi = new Float32Array(frames).fill(NaN), rms = new Float32Array(frames);
  const buf = new Float32Array(W), scratch = new Float32Array(W);
  let peak = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
  const gate = Math.max(1e-4, peak * 0.02); // frames quieter than -34 dB under the clip's peak are breaths / silence
  for (let f = 0; f < frames; f++) {
    const c = f * H + (H >> 1), s0 = c - (W >> 1);
    let e = 0; for (let i = 0; i < W; i++) { const j = s0 + i, v = j >= 0 && j < y.length ? y[j] : 0; buf[i] = v; e += v * v; }
    rms[f] = Math.sqrt(e / W);
    if (rms[f] < gate) continue;
    const r = yin(buf, dsr, { threshold: 0.15, minFreq, maxFreq, scratch });
    if (r.freq > 0) midi[f] = 69 + 12 * Math.log2(r.freq / 440);
  }
  // octave-jump repair: a frame an octave away from both voiced neighbours is folded back
  for (let f = 1; f < frames - 1; f++) {
    const a = midi[f - 1], b = midi[f], c = midi[f + 1]; if (Number.isNaN(b) || Number.isNaN(a) || Number.isNaN(c)) continue;
    for (const o of [-12, 12]) if (Math.abs(b + o - a) < 1.5 && Math.abs(b + o - c) < 1.5) midi[f] = b + o;
  }
  // isolated voiced / unvoiced single frames are noise
  for (let f = 1; f < frames - 1; f++) if (!Number.isNaN(midi[f]) && Number.isNaN(midi[f - 1]) && Number.isNaN(midi[f + 1])) midi[f] = NaN;
  // 3-frame median on voiced runs
  const sm = midi.slice();
  for (let f = 1; f < frames - 1; f++) { const w = [midi[f - 1], midi[f], midi[f + 1]]; if (w.some(Number.isNaN)) continue; sm[f] = median(w); }
  return { hop, sr, frames, midi: sm, rms };
}

/**
 * Note blobs from a pitch track.
 * @returns {Array<{id:string, i0:number, i1:number, t0:number, t1:number, midi:number, level:number}>} i1 exclusive
 */
export function segmentNotes(an, { minNoteSec = 0.06, splitSemis = 0.7, settleSec = 0.04 } = {}) {
  const { midi, rms, hop, frames } = an, notes = [];
  const minF = Math.max(2, Math.round(minNoteSec / hop)), settle = Math.max(2, Math.round(settleSec / hop));
  let f = 0;
  const push = (i0, i1) => {
    if (i1 - i0 < minF) return;
    const seg = []; let lv = 0; for (let i = i0; i < i1; i++) { if (!Number.isNaN(midi[i])) seg.push(midi[i]); lv = Math.max(lv, rms[i]); }
    if (seg.length < minF) return;
    notes.push({ id: `n${notes.length}`, i0, i1, t0: i0 * hop, t1: i1 * hop, midi: median(seg), level: lv });
  };
  while (f < frames) {
    if (Number.isNaN(midi[f])) { f++; continue; }
    let i0 = f, ref = midi[f], run = [midi[f]]; f++;
    while (f < frames && !Number.isNaN(midi[f])) {
      // the pitch has moved to a new semitone and stayed there for `settle` frames: new note from where it moved
      if (Math.abs(midi[f] - ref) > splitSemis) {
        let k = f, ok = true; for (; k < Math.min(frames, f + settle); k++) if (Number.isNaN(midi[k]) || Math.abs(midi[k] - midi[f]) > splitSemis * 0.8) { ok = false; break; }
        if (ok && k - f >= settle) { push(i0, f); i0 = f; run = []; }
      }
      run.push(midi[f]); ref = median(run.slice(-Math.max(3, settle * 2))); f++;
    }
    push(i0, f);
  }
  notes.forEach((n, i) => (n.id = `n${i}`));
  return notes;
}

/** a note's mean pitch curve value (used by "Centre") */
export function noteMean(an, n) { let s = 0, k = 0; for (let i = n.i0; i < n.i1; i++) if (!Number.isNaN(an.midi[i])) { s += an.midi[i]; k++; } return k ? s / k : n.midi; }

/** semitones that bring a note's centre exactly onto the nearest note (of the scale when one is given) */
export function centreShift(midi, key = 0, scale = 'chromatic') {
  const iv = SCALES[tunerScale(scale)] || SCALES.chromatic, pcs = new Set(iv.map(i => (i + key) % 12));
  let best = Math.round(midi), bd = Infinity;
  for (let m = Math.floor(midi) - 6; m <= Math.ceil(midi) + 6; m++) { if (!pcs.has(((m % 12) + 12) % 12)) continue; const d = Math.abs(m - midi); if (d < bd) { bd = d; best = m; } }
  return best - midi;
}

/** sanitised edit for one note: { shift: semitones -24..24, flatten: 0..1 } */
export const normEdit = e => ({ shift: Math.max(-24, Math.min(24, +e?.shift || 0)), flatten: Math.max(0, Math.min(1, +e?.flatten || 0)) });
export const isNeutral = e => { const x = normEdit(e); return Math.abs(x.shift) < 1e-4 && x.flatten < 1e-4; };

/**
 * Target pitch per frame. Inside an edited note: centre + shift + (detected - centre) * (1 - flatten), where centre is
 * the note's median pitch — so Flatten pulls drift and vibrato toward a steady line and Shift moves the whole blob.
 * Returns { target, ratio } (ratio = 2^((target - detected)/12), 1 outside edited notes), smoothed over ±2 frames at
 * note edges so a moved note glides in and out instead of jumping.
 */
export function targetCurve(an, notes, edits = {}) {
  const { midi, frames } = an, target = midi.slice(), semis = new Float32Array(frames);
  for (const n of notes) {
    const e = normEdit(edits[n.id]); if (isNeutral(e)) continue;
    for (let i = n.i0; i < n.i1; i++) { const m = midi[i]; if (Number.isNaN(m)) continue; const t = n.midi + e.shift + (m - n.midi) * (1 - e.flatten); target[i] = t; semis[i] = t - m; }
  }
  // short glide at the edges of every edited stretch (a 5-frame moving average of the shift, voiced frames only)
  const sm = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    if (Number.isNaN(midi[i])) { sm[i] = 0; continue; }
    let s = 0, k = 0; for (let j = Math.max(0, i - 2); j <= Math.min(frames - 1, i + 2); j++) { if (Number.isNaN(midi[j])) continue; s += semis[j]; k++; }
    sm[i] = k ? s / k : 0;
  }
  // keep the exact shift in the body of a note (the average only softens the first / last frames)
  for (const n of notes) { const e = normEdit(edits[n.id]); if (isNeutral(e)) continue; for (let i = n.i0 + 2; i < n.i1 - 2; i++) if (!Number.isNaN(midi[i])) sm[i] = semis[i]; }
  const ratio = new Float32Array(frames);
  for (let i = 0; i < frames; i++) ratio[i] = Math.pow(2, sm[i] / 12);
  return { target, ratio, semis: sm };
}

/**
 * Render the edited take (new channels, same length). Unedited material is copied bit-for-bit; edited stretches run
 * through PSOLA with the detected period and the target ratio, cross-faded over 10 ms into the untouched audio.
 */
export function renderPitchEdit(chans, sr, an, notes, edits = {}, { onProgress } = {}) {
  const { ratio } = targetCurve(an, notes, edits), n = chans[0].length, hopS = an.hop * sr;
  const active = new Uint8Array(an.frames); let any = false;
  for (let i = 0; i < an.frames; i++) if (Math.abs(ratio[i] - 1) > 1e-5) { active[i] = 1; any = true; }
  if (!any) return chans.map(c => c.slice());
  const B = 128, fade = Math.round(sr * 0.01);
  const frameAt = t => Math.max(0, Math.min(an.frames - 1, Math.floor(t / hopS)));
  // which samples are inside an edited stretch (dilated by the fade so the crossfade has room)
  const wet = new Float32Array(n);
  for (let i = 0; i < an.frames; i++) if (active[i]) { const a = Math.max(0, Math.floor(i * hopS) - fade), b = Math.min(n, Math.ceil((i + 1) * hopS) + fade); for (let s = a; s < b; s++) wet[s] = 1; }
  // smooth the wet mask into 10 ms ramps
  { let acc = 0; const tmp = new Float32Array(n); for (let s = 0; s < n; s++) { acc += wet[s]; if (s >= fade) acc -= wet[s - fade]; tmp[s] = acc / fade; } let acc2 = 0; for (let s = n - 1; s >= 0; s--) { acc2 += tmp[s]; if (s + fade < n) acc2 -= tmp[s + fade]; wet[s] = Math.min(1, acc2 / fade); } }
  return chans.map((c, ci) => {
    const ps = new Psola(sr, { minFreq: 60 }), D = ps.latency, total = n + D, out = new Float32Array(n);
    const inB = new Float32Array(B), outB = new Float32Array(B);
    for (let s = 0; s < total; s += B) {
      const len = Math.min(B, total - s);
      for (let i = 0; i < B; i++) { const j = s + i; inB[i] = i < len && j < n ? c[j] : 0; }
      // the grains written by this block belong to output time s - D (the shifter's fixed latency)
      const t = s - D + (B >> 1), fr = frameAt(t), m = an.midi[fr];
      const period = t >= 0 && !Number.isNaN(m) ? sr / (440 * Math.pow(2, (m - 69) / 12)) : 0;
      ps.process(inB, outB, period, period ? ratio[fr] : 1, 1);
      for (let i = 0; i < len; i++) { const o = s - D + i; if (o >= 0 && o < n) out[o] = outB[i]; }
      if (onProgress && ci === 0 && (s / B) % 512 === 0) onProgress(s / total);
    }
    // untouched audio stays bit-exact; edited stretches fade in / out of the shifted signal
    for (let s = 0; s < n; s++) { const w = wet[s]; out[s] = w <= 0 ? c[s] : w >= 1 ? out[s] : c[s] * (1 - w) + out[s] * w; }
    return out;
  });
}

/** everything the editor needs in one call (worker entry point) */
export function pitchAnalysis(chans, sr, opts) { const an = analyzePitch(chans, sr, opts); return { ...an, notes: segmentNotes(an) }; }
