// 1.6.9: play and render every audio buffer at the AudioContext's own sample rate. A buffer at another rate used to be
// converted on the fly by AudioBufferSourceNode (linear interpolation: aliasing "grit", extra CPU on every playback, and
// in exports a second lossy conversion). Buffers are now converted once with a windowed-sinc resampler in the DSP worker
// and cached per (audio id, rate).
import { resampleChannels } from '../dsp/resample.js';

const cache = new Map(); // `${id}@${sr}` -> Promise<AudioBuffer>
const MAX = 48;
let worker = null, seq = 0;
const pending = new Map();
function dsp() {
  if (worker !== null) return worker;
  try {
    worker = new Worker(new URL('./dsp-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => { const p = pending.get(e.data.id); if (!p || 'progress' in e.data) return; pending.delete(e.data.id); e.data.error ? p.rej(new Error(e.data.error)) : p.res(e.data.result); };
  } catch { worker = false; }
  return worker;
}
function run(chans, from, to) {
  const w = dsp();
  if (!w) return Promise.resolve(resampleChannels(chans, from, to).channels);
  return new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); w.postMessage({ id, cmd: 'resample', chans, sr: from, to }, chans.map(c => c.buffer)); });
}

/** the buffer at sample rate `sr` (the same object when it already is) */
export function atRate(id, buf, sr) {
  if (!buf || !sr || buf.sampleRate === sr) return Promise.resolve(buf);
  const key = `${id}@${sr}`;
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice());
    const out = await run(chans, buf.sampleRate, sr);
    const b = new AudioBuffer({ numberOfChannels: out.length, length: out[0].length, sampleRate: sr });
    out.forEach((c, i) => b.copyToChannel(c, i));
    return b;
  })().catch(e => { cache.delete(key); console.warn('resample', e); return buf; }); // fall back to the browser's own conversion
  cache.set(key, p);
  if (cache.size > MAX) cache.delete(cache.keys().next().value);
  return p;
}
export const forgetRate = id => { for (const k of [...cache.keys()]) if (k.startsWith(id + '@')) cache.delete(k); };
