// Waveform peak cache + clip drawing helpers.
import { drumEvents, noteEvents, DRUM_ROWS } from '../dsp/music.js';

const peakCache = new Map(); // audioId -> {rate, min: Float32Array, max: Float32Array}
const PEAK_RATE = 200; // peaks per second
// 1.6.9: a long clip zoomed in used to get a canvas as wide as the clip (100 000+ px: over the browser's canvas limit,
// tens of MB of pixels and a long main-thread paint). The bitmap is capped; CSS stretches it across the clip.
export const MAX_CANVAS_W = 8192;

export function peaksFor(id, buffer) {
  let p = peakCache.get(id);
  if (p) return p;
  const sr = buffer.sampleRate, step = Math.max(1, Math.floor(sr / PEAK_RATE)), n = Math.ceil(buffer.length / step);
  const min = new Float32Array(n), max = new Float32Array(n);
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  for (let k = 0; k < n; k++) {
    let lo = 1, hi = -1;
    const s = k * step, e = Math.min(buffer.length, s + step);
    for (const d of chans) for (let i = s; i < e; i += 2) { const v = d[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    min[k] = lo > hi ? 0 : lo; max[k] = lo > hi ? 0 : hi;
  }
  p = { rate: sr / step, min, max };
  peakCache.set(id, p);
  return p;
}
export const dropPeaks = id => peakCache.delete(id);

/** live-recording peaks (appendable) */
export class LivePeaks {
  constructor(sr) { this.step = Math.floor(sr / PEAK_RATE); this.rate = sr / this.step; this.min = []; this.max = []; this.acc = 0; this.lo = 1; this.hi = -1; }
  push(data) {
    const d = data[0];
    for (let i = 0; i < d.length; i++) {
      const v = d[i]; if (v < this.lo) this.lo = v; if (v > this.hi) this.hi = v;
      if (++this.acc >= this.step) { this.min.push(this.lo); this.max.push(this.hi); this.acc = 0; this.lo = 1; this.hi = -1; }
    }
  }
}

export function drawPeaks(canvas, peaks, offsetSec, durSec, color = 'rgba(255,255,255,.85)', gain = 1, loopLen = 0, loopPhase = 0) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.min(MAX_CANVAS_W, Math.round(canvas.clientWidth * dpr))), hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w) canvas.width = w; if (canvas.height !== hgt) canvas.height = hgt;
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, hgt); g.fillStyle = color;
  const mid = hgt / 2, n = peaks.min.length;
  for (let x = 0; x < w; x++) {
    let t0 = offsetSec + (x / w) * durSec, t1 = offsetSec + ((x + 1) / w) * durSec;
    if (loopLen > 0) { const a0 = ((x / w) * durSec + loopPhase) % loopLen; t1 = offsetSec + a0 + (t1 - t0); t0 = offsetSec + a0; } // 1.6.6 looped clip repeats
    let a = Math.floor(t0 * peaks.rate), b = Math.max(a + 1, Math.floor(t1 * peaks.rate));
    let lo = 0, hi = 0;
    for (let k = a; k < b && k < n; k++) { if (peaks.min[k] < lo) lo = peaks.min[k]; if (peaks.max[k] > hi) hi = peaks.max[k]; }
    const y1 = mid - Math.min(1, hi * gain) * mid * 0.95, y2 = mid - Math.max(-1, lo * gain) * mid * 0.95;
    g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
}

export function drawPattern(canvas, clip, bpm, color = 'rgba(255,255,255,.85)') {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.min(MAX_CANVAS_W, Math.round(canvas.clientWidth * dpr))), hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
  canvas.width = w; canvas.height = hgt;
  const g = canvas.getContext('2d'); g.fillStyle = color;
  const pxs = w / clip.duration;
  if (clip.kind === 'drums') {
    const rows = DRUM_ROWS.map(r => r.id), rh = hgt / rows.length;
    for (const e of drumEvents(clip.pattern, bpm)) {
      const x = (e.time - clip.offset) * pxs; if (x < 0 || x > w) continue;
      g.globalAlpha = e.vel; g.fillRect(x, rows.indexOf(e.row) * rh + 1, Math.max(2, 3 * dpr), Math.max(1, rh - 2));
    }
  } else {
    const ev = noteEvents(clip.pattern, bpm);
    if (!ev.length) return;
    let lo = Math.min(...ev.map(e => e.midi)), hi = Math.max(...ev.map(e => e.midi)); if (hi - lo < 12) { lo -= 6; hi += 6; }
    const rh = hgt / (hi - lo + 1);
    for (const e of ev) {
      const x = (e.time - clip.offset) * pxs; if (x + e.dur * pxs < 0 || x > w) continue;
      g.fillRect(x, (hi - e.midi) * rh, Math.max(2, e.dur * pxs - 1), Math.max(2, rh));
    }
  }
}
