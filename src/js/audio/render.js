// Offline rendering: full mix, single tracks, mastering chain, and export encoding (WAV / MP3).
import { MixGraph, scheduleClips, scheduleAutomation } from './graph.js';
import { buildMastering, COMPRESSOR_DELAY } from './mastering.js';
import { fxTailSeconds } from '../model/custom-fx.js';
import { ensureWorklets } from './effects.js';
import { renderPatternClip } from './instruments.js';
import { engine } from './engine.js';
import { projectDuration } from '../model/project.js';
import { encodeWav } from '../dsp/wav.js';
import { atRate } from './rate.js';
import { trackChain } from '../model/tune.js';

let reqId = 0;
function workerCall(worker, msg, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    const h = e => {
      if (e.data.id !== id) return;
      if ('progress' in e.data) { onProgress?.(e.data.progress); return; }
      worker.removeEventListener('message', h);
      e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.result);
    };
    worker.addEventListener('message', h);
    worker.postMessage({ ...msg, id }, transfer);
  });
}
let dspW = null, mp3W = null;
const dspWorker = () => (dspW ??= new Worker(new URL('./dsp-worker.js', import.meta.url), { type: 'module' }));
const mp3Worker = () => (mp3W ??= new Worker(new URL('./mp3-worker.js', import.meta.url)));

const chansOf = buf => Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice());
const bufferOf = (chans, sr) => { const b = new AudioBuffer({ numberOfChannels: chans.length, length: chans[0].length, sampleRate: sr }); chans.forEach((c, i) => b.copyToChannel(c, i)); return b; };

export async function analyze(buf) {
  const chans = chansOf(buf);
  return workerCall(dspWorker(), { cmd: 'analyze', chans, sr: buf.sampleRate }, chans.map(c => c.buffer));
}

/** collect buffers (audio from the store, pattern clips rendered at `sr`, frozen track audio) */
async function buffersFor(project, sr) {
  const map = new Map();
  // 1.6.9: audio is converted to the render rate with the windowed-sinc resampler (not the source node's linear one)
  for (const t of project.tracks) if (t.frozen?.audioId) { const b = await engine.rawAudio(t.frozen.audioId); if (b) map.set(t.frozen.audioId, await atRate(t.frozen.audioId, b, sr)); }
  for (const c of project.clips) {
    if (c.kind === 'audio') { if (map.has(c.audioId)) continue; const b = await engine.rawAudio(c.audioId); if (b) map.set(c.audioId, await atRate(c.audioId, b, sr)); }
    else map.set(c.id, await renderPatternClip(c, project.bpm, sr, project.tracks.find(t => t.id === c.trackId)?.instrument));
  }
  return map;
}

/** trim trailing near-silence (keeps reverb tails up to -80 dBFS) */
function trimTail(buf, minLen) {
  const thr = 1e-4; let last = minLen;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = d.length - 1; i > last; i--) if (Math.abs(d[i]) > thr) { last = i; break; } }
  const len = Math.min(buf.length, last + Math.round(buf.sampleRate * 0.05));
  if (len >= buf.length) return buf;
  return bufferOf(chansOf(buf).map(c => c.subarray(0, len)), buf.sampleRate);
}

/**
 * Render the project (or some tracks) through the same graph used live.
 * @param {object} o {sampleRate, trackIds?: string[], masterFx?: boolean, mastering?: 'live'|'pre'|'off', limiter?: boolean, tail?: number}
 *   mastering defaults to 'live' (exactly what the studio plays: track FX + master FX + mastering when it is on) and
 *   'off' for stems; limiter = the -0.3 dBFS safety brickwall (default on)
 */
export async function renderMix(project, o = {}) {
  const sr = o.sampleRate || 48000;
  const dur = projectDuration(project);
  if (dur <= 0) throw new Error('Nothing to render yet: record or add a clip first.');
  const p = structuredClone(project);
  if (o.trackIds) { for (const t of p.tracks) { t.solo = false; t.mute = !o.trackIds.includes(t.id); } }
  if (o.masterFx === false) p.master.fx = [];
  const mastering = o.mastering ?? (o.trackIds ? 'off' : 'live');
  const tail = o.tail ?? 3;
  const buffers = await buffersFor(p, sr);
  // 1.7.7: pre-roll = the longest track latency (Tune's pitch corrector, harmony, FX look-ahead …). Clips are scheduled
  // that much early to stay in time; rendering from context time 0 used to skip that first part of every clip at the
  // song start, so tuned vocals lost their first beat. The pre-roll is rendered and then cut off again.
  const pre = await prerollOf(p, sr, buffers, { limiter: o.limiter !== false, mastering });
  const ctx = new OfflineAudioContext(2, pre.n + Math.ceil((dur + tail) * sr), sr);
  await ensureWorklets(ctx);
  const graph = new MixGraph(ctx, { meters: false, limiter: o.limiter !== false, mastering, buffers });
  graph.sync(p);
  const at = pre.n / sr;
  scheduleClips(ctx, graph, p, buffers, at, 0, { earliest: 0, ...(o.trackIds ? { trackFilter: new Set(o.trackIds) } : {}) });
  scheduleAutomation(ctx, graph, p, at, 0);
  graph.syncTempo?.(at, 0);
  const out = await ctx.startRendering();
  return trimTail(dropPreroll(out, pre.n), Math.round(dur * sr));
}

/** 1.7.7: the pre-roll (in samples) a render of this project needs — measured on a throw-away graph of the same chains */
async function prerollOf(p, sr, buffers, opts) {
  const probe = new OfflineAudioContext(2, 128, sr); await ensureWorklets(probe);
  const g = new MixGraph(probe, { meters: false, buffers, ...opts }); g.sync(p);
  const lat = g.maxLatency(p); try { g.dispose?.(); } catch { /* */ }
  // whole 128-frame render quanta, plus one quantum so a source never starts at a negative time
  return { n: lat > 0 ? Math.ceil((lat * sr) / 128) * 128 + 128 : 0, lat };
}
const dropPreroll = (buf, n) => (n > 0 ? bufferOf(chansOf(buf).map(c => c.subarray(n)), buf.sampleRate) : buf);
export { prerollOf };

/**
 * 1.6.6 freeze: one track rendered through its own FX chain only (pre-fader: no volume, pan, automation, master FX,
 * mastering or limiter — those stay live), from song time 0, latency-compensated so it lines up with the timeline.
 */
export async function renderFreeze(project, trackId, { sampleRate = engine.ctx?.sampleRate || 48000 } = {}) {
  const t0 = project.tracks.find(t => t.id === trackId); if (!t0) throw new Error('Track not found');
  const clips = project.clips.filter(c => c.trackId === trackId);
  if (!clips.length) throw new Error('This track has no clips to freeze.');
  const p = structuredClone(project);
  p.tracks = p.tracks.filter(t => t.id === trackId); p.clips = p.clips.filter(c => c.trackId === trackId);
  const t = p.tracks[0]; t.volume = 1; t.pan = 0; t.mute = false; t.solo = false; t.auto = null; t.frozen = null;
  p.master = { volume: 1, fx: [] }; p.mastering = { ...p.mastering, enabled: false };
  const end = Math.max(...clips.map(c => c.start + c.duration));
  const tail = Math.min(12, Math.max(0.25, ...trackChain(t).filter(f => f.enabled).map(fxTailSeconds)));
  const buffers = await buffersFor(p, sampleRate);
  const pre = await prerollOf(p, sampleRate, buffers, { limiter: false, mastering: 'off' }); // 1.7.7: see renderMix
  const ctx = new OfflineAudioContext(2, pre.n + Math.ceil((end + tail) * sampleRate), sampleRate);
  await ensureWorklets(ctx);
  const graph = new MixGraph(ctx, { meters: false, limiter: false, mastering: 'off', buffers });
  graph.sync(p);
  const at = pre.n / sampleRate;
  scheduleClips(ctx, graph, p, buffers, at, 0, { earliest: 0 });
  graph.syncTempo?.(at, 0);
  const out = await ctx.startRendering();
  return trimTail(dropPreroll(out, pre.n), Math.round(end * sampleRate));
}

/**
 * Mastering of a finished mix buffer: the same EQ -> glue compressor -> M/S width chain as the live master bus
 * (audio/mastering.js), then exact loudness normalisation + true-peak limiter on the whole song (worker).
 * @returns {{buffer: AudioBuffer, before: object, after: object, gainDb: number}}
 */
export async function master(mixBuf, settings) {
  const sr = mixBuf.sampleRate, d = Math.round(COMPRESSOR_DELAY * sr);
  const ctx = new OfflineAudioContext(2, mixBuf.length + d, sr);
  await ensureWorklets(ctx);
  const src = ctx.createBufferSource(); src.buffer = mixBuf;
  const m = buildMastering(ctx, settings, { limiter: false, makeup: false });
  src.connect(m.input); m.output.connect(ctx.destination);
  src.start();
  const rendered = await ctx.startRendering();
  // drop the compressor's fixed look-ahead so the master lines up with the mix (A/B and exports stay in sync)
  const processed = bufferOf(chansOf(rendered).map(c => c.subarray(d, d + mixBuf.length)), sr);
  const before = await analyze(mixBuf);
  const chans = chansOf(processed);
  const r = await workerCall(dspWorker(), { cmd: 'finish', chans, sr, target: settings.targetLufs ?? -14, ceilingDb: settings.ceilingDb ?? -1 }, chans.map(c => c.buffer));
  return { buffer: bufferOf(r.chans, sr), before, after: r.after, gainDb: r.gainDb };
}

/**
 * 1.6.6 live loudness: measure the song through the mastering EQ/compression (no makeup, no limiter) and return the
 * makeup gain that brings it to the target (clamped ±12 dB). The live limiter then holds the ceiling.
 */
export async function measureMasteringGain(project, { sampleRate = 32000 } = {}) {
  const mix = await renderMix(project, { sampleRate, mastering: 'pre', limiter: false, tail: 1 });
  const st = await analyze(mix);
  if (!Number.isFinite(st.lufs)) throw new Error('The mix is silent — nothing to master.');
  const gainDb = Math.max(-12, Math.min(12, (project.mastering.targetLufs ?? -14) - st.lufs));
  return { gainDb: Math.round(gainDb * 10) / 10, lufs: st.lufs };
}

/**
 * Automatic mastering choice: measures the mix's tonal balance (low < 150 Hz, high > 6 kHz energy relative to the full
 * band) and crest factor, then picks the preset that compensates. Returns {preset, intensity, why, stats}.
 */
export async function suggestMastering(mix) {
  const band = async (type, f) => {
    const ctx = new OfflineAudioContext(1, mix.length, mix.sampleRate), src = ctx.createBufferSource(); src.buffer = mix;
    let node = src; if (type) { const b1 = ctx.createBiquadFilter(), b2 = ctx.createBiquadFilter(); b1.type = b2.type = type; b1.frequency.value = b2.frequency.value = f; src.connect(b1).connect(b2); node = b2; }
    node.connect(ctx.destination); src.start(); const d = (await ctx.startRendering()).getChannelData(0);
    let e = 0, pk = 0; for (let i = 0; i < d.length; i++) { e += d[i] * d[i]; const a = Math.abs(d[i]); if (a > pk) pk = a; } return { rms: Math.sqrt(e / d.length), pk };
  };
  const full = await band(null), lo = await band('lowpass', 150), hi = await band('highpass', 6000);
  if (full.rms < 1e-5) throw new Error('The mix is silent — record or add something first.');
  const lowR = 20 * Math.log10(lo.rms / full.rms), highR = 20 * Math.log10(Math.max(1e-9, hi.rms) / full.rms), crest = 20 * Math.log10(full.pk / full.rms);
  let preset = 'Universal', why = 'Balanced tone — a clean, open master.';
  if (lowR > -3) { preset = 'Vocal'; why = 'Lots of low end — tightening lows and bringing the vocal forward.'; }
  else if (lowR < -14) { preset = 'Warm'; why = 'Thin low end — adding warmth and body.'; }
  else if (highR < -26) { preset = 'Pop'; why = 'Dull top end — adding brightness and air.'; }
  else if (highR > -12) { preset = 'Balanced'; why = 'Already bright — gentle, transparent glue.'; }
  if (crest > 20 && preset === 'Universal') { preset = 'Acoustic'; why = 'Very dynamic material — keeping it natural.'; }
  const intensity = crest > 18 ? 40 : crest < 10 ? 35 : 50;
  return { preset, intensity, why, stats: { lowR, highR, crest } };
}

/** Encode an AudioBuffer. format: 'wav' | 'mp3' | 'flac'; channels: 'stereo' | 'mono' (downmix) */
export async function encode(buf, { format = 'wav', bitDepth = 24, kbps = 192, channels = 'stereo' } = {}, onProgress) {
  let chans = chansOf(buf);
  if (channels === 'mono' && chans.length > 1) { const m = new Float32Array(chans[0].length); for (let i = 0; i < m.length; i++) m[i] = (chans[0][i] + chans[1][i]) * 0.5; chans = [m]; }
  if (format === 'flac') return workerCall(dspWorker(), { cmd: 'flac', chans, sr: buf.sampleRate, bitDepth: bitDepth === 16 ? 16 : 24 }, chans.map(c => c.buffer), onProgress);
  if (format === 'mp3') return workerCall(mp3Worker(), { chans, sr: buf.sampleRate, kbps }, chans.map(c => c.buffer), onProgress);
  return new Blob([encodeWav(chans, buf.sampleRate, bitDepth)], { type: 'audio/wav' });
}

/** Full export pipeline used by the Export sheet and the track menu. Track FX + master FX always; mastering on top when asked. */
export async function renderForExport(project, { sampleRate = 48000, trackIds, withMastering = false } = {}) {
  if (withMastering && !trackIds) {
    const mix = await renderMix(project, { sampleRate, mastering: 'off', limiter: false });
    return (await master(mix, project.mastering)).buffer;
  }
  return renderMix(project, { sampleRate, trackIds, masterFx: !trackIds, mastering: 'off' });
}

export { bufferOf, chansOf };

let measureTimer = null;
/** 1.6.6: re-measure the live mastering loudness gain shortly after a mastering change (debounced, background) */
export function autoMeasureMastering(project, onDone, delay = 600) {
  clearTimeout(measureTimer);
  if (!project?.mastering?.enabled || !project.clips.length) return;
  measureTimer = setTimeout(async () => {
    try { const { gainDb } = await measureMasteringGain(project); project.mastering.gainDb = gainDb; onDone?.(gainDb); } catch (e) { console.warn('mastering measure', e); }
  }, delay);
}

/** 1.6.6 clip tools: run a clip op (reverse / stretch / transpose / denoise) in the DSP worker */
export async function clipOp(op, chans, sr, params = {}) {
  return workerCall(dspWorker(), { cmd: 'clipop', op, chans, sr, params }, chans.map(c => c.buffer));
}

/** 1.7.8: key + tempo of a clip region (Key / Speed rows) */
export async function clipInfoOf(chans, sr) { return workerCall(dspWorker(), { cmd: 'clipinfo', chans, sr }); }
/** 1.7.8 Edit pitch: pitch track + note blobs of a clip region (the channels are copied, not transferred) */
export async function pitchAnalyzeOf(chans, sr, params = {}) { return workerCall(dspWorker(), { cmd: 'pitchanalyze', chans, sr, params }); }
