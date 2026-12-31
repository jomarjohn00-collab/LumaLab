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
export const dropPeaks = id => peakCache.delete(id); // the old peaks object goes, so its cached bitmaps are never hit again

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

/**
 * 1.7.9 clip waveform: one filled, mirrored shape centred on the clip, drawn from the real peak
 * data — a smooth rounded outline (peak) in the clip colour, a brighter body (average level) inside it and a hairline
 * centre so silence still reads. Crisp on high-DPI screens (devicePixelRatio up to 3), and every finished bitmap is
 * cached per clip / zoom / size / colour, so scrolling and redraws reuse it instead of walking the peaks again.
 * `peaks` = { rate, min, max } (peaksFor or a growing LivePeaks while recording; live peaks are never cached).
 */
const waveCache = new Map(); // key -> canvas (LRU)
const WAVE_CACHE_MAX = 160;
const peakIds = new WeakMap(); let peakSeq = 0;
const idOf = pk => { let v = peakIds.get(pk); if (!v) { v = ++peakSeq; peakIds.set(pk, v); } return v; };
export const waveCacheSize = () => waveCache.size;
export const clearWaveCache = () => waveCache.clear();
export const waveDpr = () => Math.min(3, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));

/** per-column envelope: [peak, body] amplitudes (0..1) for `cols` columns — pure (unit-tested) */
export function waveColumns(peaks, offsetSec, durSec, cols, gain = 1, loopLen = 0, loopPhase = 0) {
  const pk = new Float32Array(cols), body = new Float32Array(cols), n = peaks.min.length, rate = peaks.rate;
  for (let x = 0; x < cols; x++) {
    let t0 = offsetSec + (x / cols) * durSec, t1 = offsetSec + ((x + 1) / cols) * durSec;
    if (loopLen > 0) { const a0 = ((x / cols) * durSec + loopPhase) % loopLen; t1 = offsetSec + a0 + (t1 - t0); t0 = offsetSec + a0; }
    const a = Math.max(0, Math.floor(t0 * rate)), b = Math.max(a + 1, Math.floor(t1 * rate));
    let hi = 0, sum = 0, k = a;
    for (; k < b && k < n; k++) { const v = Math.max(peaks.max[k], -peaks.min[k]); if (v > hi) hi = v; sum += v; }
    const cnt = Math.max(1, Math.min(b, n) - a);
    pk[x] = Math.min(1, hi * gain); body[x] = Math.min(1, (sum / cnt) * gain * 0.78);
  }
  // light 3-tap smoothing: rounded edges without losing transients
  const sm = arr => { const o = new Float32Array(cols); for (let x = 0; x < cols; x++) { const l = arr[Math.max(0, x - 1)], r = arr[Math.min(cols - 1, x + 1)]; o[x] = Math.max(arr[x] * 0.7, l * 0.2 + arr[x] * 0.6 + r * 0.2); } return o; };
  return { peak: sm(pk), body: sm(body) };
}

function paintWave(g, w, h, env, color) {
  const mid = h / 2, amp = mid * 0.94, cols = env.peak.length, step = w / cols;
  const shape = arr => {
    const xs = i => i * step + step / 2, ys = i => arr[i] * amp;
    g.beginPath(); g.moveTo(0, mid - ys(0));
    for (let i = 0; i < cols - 1; i++) g.quadraticCurveTo(xs(i), mid - ys(i), (xs(i) + xs(i + 1)) / 2, mid - (ys(i) + ys(i + 1)) / 2);
    g.lineTo(w, mid - ys(cols - 1)); g.lineTo(w, mid + ys(cols - 1));
    for (let i = cols - 1; i > 0; i--) g.quadraticCurveTo(xs(i), mid + ys(i), (xs(i) + xs(i - 1)) / 2, mid + (ys(i) + ys(i - 1)) / 2);
    g.lineTo(0, mid + ys(0)); g.closePath(); g.fill();
  };
  g.lineJoin = 'round';
  g.fillStyle = color; g.globalAlpha = 1; shape(env.peak);
  g.fillStyle = 'rgba(255,255,255,.16)'; shape(env.body);
  g.globalAlpha = 0.55; g.fillStyle = color; g.fillRect(0, mid - Math.max(0.5, h / 160), w, Math.max(1, h / 80)); g.globalAlpha = 1;
}

export function drawPeaks(canvas, peaks, offsetSec, durSec, color = 'rgba(255,255,255,.85)', gain = 1, loopLen = 0, loopPhase = 0, { live = false } = {}) {
  const dpr = waveDpr();
  const w = Math.max(1, Math.min(MAX_CANVAS_W, Math.round(canvas.clientWidth * dpr))), hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w) canvas.width = w; if (canvas.height !== hgt) canvas.height = hgt;
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, hgt);
  if (!peaks || !peaks.min?.length || durSec <= 0) return;
  const key = live ? '' : [idOf(peaks), offsetSec.toFixed(4), durSec.toFixed(4), w, hgt, color, (+gain).toFixed(3), loopLen, loopPhase].join('|');
  let bmp = key && waveCache.get(key);
  if (bmp) { waveCache.delete(key); waveCache.set(key, bmp); g.drawImage(bmp, 0, 0); return 'cached'; }
  // one column per ~1.5 device px keeps the outline smooth; never more columns than peaks in view
  const cols = Math.max(2, Math.min(Math.ceil(w / 1.5), Math.ceil(durSec * peaks.rate) * 2));
  const env = waveColumns(peaks, offsetSec, durSec, cols, gain, loopLen, loopPhase);
  if (!key) { paintWave(g, w, hgt, env, color); return 'live'; }
  bmp = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, hgt) : Object.assign(document.createElement('canvas'), { width: w, height: hgt });
  paintWave(bmp.getContext('2d'), w, hgt, env, color);
  waveCache.set(key, bmp); if (waveCache.size > WAVE_CACHE_MAX) waveCache.delete(waveCache.keys().next().value);
  g.drawImage(bmp, 0, 0);
  return 'drawn';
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
