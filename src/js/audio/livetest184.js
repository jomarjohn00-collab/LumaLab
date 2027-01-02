// 1.8.4 LIVE speed / crackle test (used by tests/e2e/v184.py; nothing here runs during normal use).
// The user's report: "it gets sped up and cracks when adding FX or AutoTune". Offline renders (v180/v181) never change the
// chain while they run, so this test plays a session through the REAL live engine (engine.js + MixGraph in a running
// AudioContext), records what the engine sends to the speakers with a capture worklet, and while it plays adds an effect
// and switches Tune (AutoPitch) on and off — exactly what the user does.
// The test tone is a melody of exact equal-tempered notes (so Tune in chromatic Classic mode keeps them), 0.25 s each,
// continuous phase (no clicks in the source). From the capture we measure:
//   · pitch of every note (autocorrelation) against the note played → a speed-up / sample-rate error shows as cents;
//   · when each note change is HEARD against when it should be heard → tempo / jumps show as drift (ms);
//   · clicks (dsp/clickdetect.js second-difference spikes) around every live change.
import { engine } from './engine.js';
import { createProject, createTrack, addAudioClip } from '../model/project.js';
import { newFx } from '../model/effects-def.js';
import { normTune } from '../model/tune.js';
import { detectClicks } from '../dsp/clickdetect.js';
import { changed } from '../state.js';

export const NOTE_SEC = 0.25;
// MIDI notes (C4..A5 range, equal temperament): a fixed pseudo-random melody so every note change is a landmark
export const MELODY = [69, 72, 67, 74, 65, 71, 76, 64, 69, 62, 73, 66, 70, 75, 68, 63, 72, 77, 67, 71, 74, 65, 69, 76, 62, 70, 73, 66, 75, 64, 68, 72, 69, 71, 67, 74];
export const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);

export function melodyBuffer(sr, amp = 0.3) {
  const n = Math.round(MELODY.length * NOTE_SEC * sr), a = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const k = Math.min(MELODY.length - 1, Math.floor(i / (NOTE_SEC * sr))); ph += 2 * Math.PI * midiHz(MELODY[k]) / sr; if (ph > 2 * Math.PI) ph -= 2 * Math.PI; a[i] = amp * Math.sin(ph); }
  const f = Math.round(0.01 * sr); for (let i = 0; i < f; i++) { a[i] *= i / f; a[n - 1 - i] *= i / f; }
  const b = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr }); b.copyToChannel(a, 0); b.copyToChannel(a, 1); return b;
}

/** autocorrelation pitch of x[from..from+len) in Hz (parabolic-interpolated period), searched 150..1100 Hz */
export function acPitch(x, sr, from, len) {
  const lo = Math.floor(sr / 1100), hi = Math.ceil(sr / 150); let best = -1, bl = 0; const r = new Float64Array(hi + 2);
  let e0 = 0; for (let i = 0; i < len; i++) e0 += x[from + i] * x[from + i]; if (e0 < 1e-6) return 0;
  for (let l = lo; l <= hi + 1; l++) { let s = 0; for (let i = 0; i < len; i++) s += x[from + i] * x[from + i + l]; r[l] = s; }
  // first peak above 0.85 × the global max (avoids octave errors)
  let mx = 0; for (let l = lo; l <= hi; l++) mx = Math.max(mx, r[l]);
  for (let l = lo + 1; l <= hi; l++) if (r[l] > 0.85 * mx && r[l] >= r[l - 1] && r[l] >= r[l + 1]) { best = l; break; }
  if (best < 0) return 0;
  const a = r[best - 1], b = r[best], c = r[best + 1], d = (a - 2 * b + c); bl = best + (d ? 0.5 * (a - c) / d : 0);
  return sr / bl;
}

/** the song time heard at each capture sample, measured from the note changes: [{note, heardAt (s, capture time), expectAt}] */
export function analyseCapture(x, sr, { captureStartSong, rate = 1 } = {}) {
  // pitch track with 5 ms hop, 20 ms window
  const hop = Math.round(0.005 * sr), win = Math.round(0.02 * sr), track = [];
  for (let s = 0; s + win + sr / 150 + 2 < x.length; s += hop) track.push(acPitch(x, sr, s, win));
  const semis = track.map(f => (f > 0 ? 69 + 12 * Math.log2(f / 440) : NaN));
  // per note: cents error over the middle of the note, where it is expected to be heard
  const notes = [];
  for (let k = 0; k < MELODY.length; k++) {
    const songT = k * NOTE_SEC, capT = (songT - captureStartSong) / rate; if (capT < 0.05 || (capT + NOTE_SEC) * sr > x.length - win) continue;
    const a = Math.round((capT + 0.07) / 0.005), b = Math.round((capT + NOTE_SEC - 0.07) / 0.005), vals = semis.slice(a, b).filter(Number.isFinite);
    if (!vals.length) { notes.push({ k, note: MELODY[k], cents: null }); continue; }
    vals.sort((p, q) => p - q); const med = vals[vals.length >> 1];
    notes.push({ k, note: MELODY[k], heardMidi: +med.toFixed(3), cents: Math.round((med - MELODY[k]) * 100) });
  }
  // note-change timing: the first hop after the expected boundary where the pitch is within 0.5 semitone of the new note
  const edges = [];
  for (let k = 1; k < MELODY.length; k++) {
    const capT = (k * NOTE_SEC - captureStartSong) / rate; if (capT < 0.1 || (capT + 0.2) * sr > x.length - win) continue;
    const a = Math.max(0, Math.round((capT - 0.12) / 0.005)), b = Math.min(semis.length, Math.round((capT + 0.12) / 0.005));
    // boundary = midpoint of the window where the track leaves the old note and reaches the new one
    let t = -1; for (let i = a; i < b; i++) { const v = semis[i]; if (Number.isFinite(v) && Math.abs(v - MELODY[k]) < 0.5 && Number.isFinite(semis[i + 1]) && Math.abs(semis[i + 1] - MELODY[k]) < 0.5 && Number.isFinite(semis[i + 2]) && Math.abs(semis[i + 2] - MELODY[k]) < 0.5) { t = i; break; } }
    if (t < 0) { edges.push({ k, offsetMs: null }); continue; }
    // the 20 ms window straddles the change: it reads the new note once more than half of it is past the boundary
    const heard = t * 0.005 + win / sr / 2;
    edges.push({ k, offsetMs: +((heard - capT) * 1000).toFixed(1) });
  }
  return { notes, edges };
}

let capNode = null;
export async function captureNode(ctx) {
  if (capNode?.context === ctx) return capNode;
  const code = `class Cap extends AudioWorkletProcessor { constructor(){ super(); this.on=false; this.port.onmessage=e=>{ this.on=e.data.on; if(e.data.on){ this.buf=[]; this.start=currentFrame; } else this.port.postMessage({ start: this.start, chunks: this.buf }); }; }
    process(inp){ const c=inp[0]; if(this.on && c && c[0]) this.buf.push(new Float32Array(c[0])); else if (this.on) this.buf.push(new Float32Array(128)); return true; } }
    registerProcessor('lumalab-cap184', Cap);`;
  const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  try { await ctx.audioWorklet.addModule(url); } catch { /* already registered */ }
  capNode = new AudioWorkletNode(ctx, 'lumalab-cap184', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const sink = ctx.createGain(); sink.gain.value = 0; capNode.connect(sink).connect(ctx.destination);
  return capNode;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * play the melody through the live engine at `sr`, and during playback run `steps` ([{at: seconds after play, do: fn(track)}]).
 * Returns per-note cents, note-change offsets (ms), clicks and the capture length.
 */
export async function liveRun({ sr = 48000, steps = 'fx+tune', seconds = 7.2, useApp = true, dump = false } = {}) {
  if (engine.ctx && engine.ctx.sampleRate !== sr) await engine.restart({ latencyHint: 'playback', sampleRate: sr });
  if (!engine.ctx) await engine.init({ latencyHint: 'playback', sampleRate: sr });
  await engine.resume();
  const p = createProject('Live test'); p.bpm = 120; p.key = 0; p.scale = 'chromatic';
  const id = `lt184_${sr}`; engine.cacheBuffer(id, melodyBuffer(sr));
  const t = createTrack(p, 'audio', 'Vocal'); t.volume = 1; addAudioClip(p, t.id, id, 0, MELODY.length * NOTE_SEC, 'Melody');
  t.tune = normTune({ ...t.tune, enabled: false }, p);
  if (useApp) { const { app } = await import('../state.js'); app.project = p; }
  engine.setProject(p);
  const cap = await captureNode(engine.ctx); engine.graph.master.safety.connect(cap);
  const tuneOn = () => { t.tune = normTune({ ...t.tune, enabled: true, mode: 'classic', style: null, strength: 1, key: 0, scale: 'chromatic' }, p); };
  const tuneOff = () => { t.tune = normTune({ ...t.tune, enabled: false }, p); };
  const PLANS = {
    none: [],
    // the user's report: FX added and Tune / AutoPitch switched while the song plays
    'fx+tune': [
      { at: 1.6, tune: false, name: 'add FX (compressor + reverb)', do: () => { t.fx = [...(t.fx || []), newFx('compressor', {}), newFx('plateReverb', { mix: 0.15 })]; } },
      { at: 3.1, tune: true, name: 'Tune on (Classic, chromatic)', do: tuneOn },
      { at: 4.6, tune: false, name: 'Tune off', do: tuneOff },
      { at: 5.6, tune: true, name: 'Tune on again + remove reverb', do: () => { tuneOn(); t.fx = t.fx.filter(f => f.type !== 'plateReverb'); } },
    ],
    // a track that already had FX when Play was pressed plays its pre-rendered ("smooth FX") copy; switching Tune makes
    // it leave the pre-render for the live chain while playing
    pre: [
      { at: 1.6, tune: true, name: 'Tune on (pre-rendered FX track goes live)', do: tuneOn },
      { at: 3.1, tune: true, name: 'add limiter (look-ahead latency)', do: () => { t.fx = [...t.fx, newFx('limiter', {})]; } },
      { at: 4.6, tune: false, name: 'Tune off', do: tuneOff },
      { at: 5.6, tune: false, name: 'bypass compressor', do: () => { t.fx = t.fx.map(f => (f.type === 'compressor' ? { ...f, enabled: false } : f)); } },
    ],
  };
  const plan = PLANS[steps] || PLANS['fx+tune'];
  if (steps === 'pre') { t.fx = [newFx('compressor', {}), newFx('eq3', {})]; engine.sync(); }
  const sync = () => { if (useApp) changed({ render: false }); else engine.sync(); };
  const when = await engine.play(0);
  // capture from the moment playback is heard
  const startCtx = engine.ctx.currentTime;
  cap.port.postMessage({ on: true });
  const got = new Promise(res => { cap.port.onmessage = e => res(e.data); });
  const t0 = performance.now(), log = [];
  for (const s of plan) { const wait = s.at * 1000 - (performance.now() - t0); if (wait > 0) await sleep(wait); s.do(); sync(); log.push({ name: s.name, tune: s.tune, atSong: +engine.position.toFixed(3), heardAt: +(engine.lastHandover?.pos ?? engine.position).toFixed(3), handovers: engine.handovers || 0 }); }
  const rest = seconds * 1000 - (performance.now() - t0); if (rest > 0) await sleep(rest);
  cap.port.postMessage({ on: false });
  const d = await got; engine.stop();
  try { engine.graph.master.safety.disconnect(cap); } catch { /* */ }
  const n = d.chunks.reduce((a, c) => a + c.length, 0), x = new Float32Array(n); let o = 0; for (const c of d.chunks) { x.set(c, o); o += c.length; }
  // the capture's first sample is ctx frame d.start; song time heard there = from + (ctxTime - t0) * rate
  const captureStartSong = (d.start / sr - when) * engine.rate;
  // trim leading silence before `when`
  const lead = Math.max(0, Math.round((when - d.start / sr) * sr));
  const y = x.subarray(lead), songStart = Math.max(0, captureStartSong);
  const an = analyseCapture(y, sr, { captureStartSong: songStart, rate: engine.rate });
  const clk = detectClicks([y], { from: Math.round(0.03 * sr), to: y.length - Math.round(0.05 * sr), floor: 0.02, ratio: 24 });
  const cents = an.notes.filter(q => q.cents !== null).map(q => q.cents), offs = an.edges.filter(q => q.offsetMs !== null).map(q => q.offsetMs);
  const spread = offs.length ? Math.max(...offs) - Math.min(...offs) : null;
  // tempo: linear fit of heard boundary time vs expected → ratio
  let tempo = null; { const pts = an.edges.filter(q => q.offsetMs !== null).map(q => [(q.k * NOTE_SEC - songStart), (q.k * NOTE_SEC - songStart) + q.offsetMs / 1000]); if (pts.length > 3) { const mx = pts.reduce((a, q) => a + q[0], 0) / pts.length, my = pts.reduce((a, q) => a + q[1], 0) / pts.length; let sxy = 0, sxx = 0; for (const [a, b] of pts) { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; } tempo = +(sxx ? sxy / sxx : 1).toFixed(5); } }
  // compare every note with the offline render of the same note in the same Tune state (the tuner itself glides ~30 ms
  // into a new note and wobbles a few cents — that is not a live-switching error)
  const ref = { false: await offlineRun({ sr, tune: false, raw: true }), true: await offlineRun({ sr, tune: true, raw: true }) };
  const stateAt = T => { let st = { tune: false, since: -1 }; for (const l of log) if (l.heardAt <= T + 1e-6) st = { tune: !!l.tune, since: l.heardAt }; return st; };
  const timing = [], pitch = [];
  for (const e of an.edges) { if (e.offsetMs === null) continue; const T = e.k * NOTE_SEC, st = stateAt(T), cands = T - st.since < 0.12 ? [false, true] : [st.tune]; const errs = cands.map(c => ref[c].edges.get(e.k)).filter(v => v != null).map(v => e.offsetMs - v); if (errs.length) timing.push({ k: e.k, T, tune: cands.length > 1 ? 'switch' : String(cands[0]), err: errs.sort((a, b) => Math.abs(a) - Math.abs(b))[0] }); }
  for (const q of an.notes) { if (q.cents === null) continue; const T = q.k * NOTE_SEC, st = stateAt(T + NOTE_SEC), cands = T - st.since < 0.12 || T + NOTE_SEC > st.since && T < st.since ? [false, true] : [st.tune]; const errs = cands.map(c => ref[c].notes.get(q.k)).filter(v => v != null).map(v => q.cents - v); if (errs.length) pitch.push({ k: q.k, tune: cands.length > 1 ? 'switch' : String(cands[0]), err: errs.sort((a, b) => Math.abs(a) - Math.abs(b))[0] }); }
  let slope = 0; if (timing.length > 3) { const mx = timing.reduce((a, q) => a + q.T, 0) / timing.length, my = timing.reduce((a, q) => a + q.err, 0) / timing.length; let sxy = 0, sxx = 0; for (const q of timing) { sxy += (q.T - mx) * (q.err - my); sxx += (q.T - mx) ** 2; } slope = sxx ? sxy / sxx / 1000 : 0; }
  return {
    dryTimingErrMs: Math.max(0, ...timing.filter(q => q.tune === 'false').map(q => Math.abs(q.err))), tunedTimingErrMs: Math.max(0, ...timing.filter(q => q.tune !== 'false').map(q => Math.abs(q.err))),
    dryPitchErrCents: Math.max(0, ...pitch.filter(q => q.tune === 'false').map(q => Math.abs(q.err))), tunedPitchErrCents: Math.max(0, ...pitch.filter(q => q.tune !== 'false').map(q => Math.abs(q.err))),
    timingErrMs: timing.length ? Math.max(...timing.map(q => Math.abs(q.err))) : null, timingWorst: timing.filter(q => Math.abs(q.err) > 10).map(q => [q.k, q.err]),
    tempoRatio: +(1 + slope).toFixed(5), pitchErrCents: pitch.length ? Math.max(...pitch.map(q => Math.abs(q.err))) : null, pitchErrPct: pitch.length ? +((Math.pow(2, Math.max(...pitch.map(q => Math.abs(q.err))) / 1200) - 1) * 100).toFixed(3) : null,
    durationErrPct: +(((y.length / sr) - (seconds - (when - startCtx))) / seconds * 100).toFixed(2),
    sr, ctxRate: engine.ctx.sampleRate, baseLatency: engine.ctx.baseLatency, steps: log, seconds: +(y.length / sr).toFixed(2), startCtx, when,
    maxCents: cents.length ? Math.max(...cents.map(Math.abs)) : null, notesMeasured: cents.length, badNotes: an.notes.filter(q => q.cents === null || Math.abs(q.cents) > 9).map(q => ({ k: q.k, cents: q.cents, at: +(q.k * NOTE_SEC).toFixed(2) })),
    offsetSpreadMs: spread, offsets: an.edges.map(q => [q.k, q.offsetMs]), tempo,
    dump: dump ? clk.positions.slice(0, 8).map(i => ({ at: +(i / sr + songStart).toFixed(4), x: Array.from(y.subarray(i - 240, i + 240)).map(v => +v.toFixed(3)) })) : undefined,
    clicks: clk.clicks, clickAt: clk.positions.slice(0, 12).map(i => +(i / sr + songStart).toFixed(3)), maxJump: +clk.maxJump.toFixed(4), resyncs: engine.resyncs || 0,
  };
}

/** the same melody rendered OFFLINE (export path) with Tune on or off the whole time — the reference for live runs */
export async function offlineRun({ sr = 48000, tune = true, raw = false } = {}) {
  const { renderMix } = await import('./render.js');
  const p = createProject('Offline test'); p.bpm = 120; p.key = 0; p.scale = 'chromatic';
  const id = `lt184o_${sr}`; engine.cacheBuffer(id, melodyBuffer(sr));
  const t = createTrack(p, 'audio', 'Vocal'); t.volume = 1; addAudioClip(p, t.id, id, 0, MELODY.length * NOTE_SEC, 'Melody');
  t.tune = normTune({ ...t.tune, enabled: !!tune, mode: 'classic', style: null, strength: 1, key: 0, scale: 'chromatic' }, p);
  const out = await renderMix(p, { sampleRate: sr, tail: 0.3, limiter: false, mastering: 'off' });
  const y = out.getChannelData(0), an = analyseCapture(y, sr, { captureStartSong: 0 });
  const clk = detectClicks([y], { from: Math.round(0.03 * sr), to: y.length - Math.round(0.35 * sr), floor: 0.02, ratio: 24 });
  if (raw) return { clicks: clk.clicks, notes: new Map(an.notes.filter(q => q.cents !== null).map(q => [q.k, q.cents])), edges: new Map(an.edges.filter(q => q.offsetMs !== null).map(q => [q.k, q.offsetMs])) };
  const cents = an.notes.filter(q => q.cents !== null).map(q => q.cents);
  return { sr, tune, clicks: clk.clicks, clickAt: clk.positions.slice(0, 12).map(i => +(i / sr).toFixed(3)), maxCents: Math.max(...cents.map(Math.abs)), offsets: an.edges.map(q => [q.k, q.offsetMs]) };
}
