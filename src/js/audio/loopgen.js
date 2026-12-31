// 1.8.1 Loop Library renderer: plays a loop's pattern through LumaLab's own instruments in an OfflineAudioContext at the
// app's sample rate, wraps the ringing tail onto the start (seamless repeat) and scales it to a −6 dBFS peak. Cached per
// loop / tempo / key / rate, so a preview and the Add that follows render once.
import { scheduleDrums, scheduleNotes } from './instruments.js';
import { drumPatternLength, notePatternLength } from '../dsp/music.js';
import { loopPattern, loopKey, wrapLoop } from '../model/loops.js';

const cache = new Map();
/** → Promise<{ chans: Float32Array[], sr, seconds, peaks: Float32Array }> */
export function renderLoop(loop, project, sr = 48000) {
  const key = loopKey(loop, project, sr);
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const bpm = project?.bpm || 100, pat = loopPattern(loop, project?.key ?? 0, project?.scale || 'major');
    const len = loop.kind === 'drums' ? drumPatternLength(pat, bpm) : notePatternLength(pat, bpm), n = Math.round(len * sr), tail = 2.5;
    const ctx = new OfflineAudioContext(2, n + Math.round(tail * sr), sr), bus = ctx.createGain(); bus.connect(ctx.destination);
    if (loop.kind === 'drums') scheduleDrums(ctx, bus, pat, bpm, 0); else scheduleNotes(ctx, bus, pat, bpm, 0, 0, Infinity, pat.instrument);
    const buf = await ctx.startRendering();
    const chans = wrapLoop([buf.getChannelData(0), buf.getChannelData(1)], n);
    return { chans, sr, seconds: n / sr, peaks: peaksOf(chans[0], 120) };
  })();
  cache.set(key, p); p.catch(() => cache.delete(key));
  if (cache.size > 48) cache.delete(cache.keys().next().value);
  return p;
}
/** max |x| in `bins` equal slices (the row's mini waveform) */
export function peaksOf(x, bins) { const out = new Float32Array(bins), w = x.length / bins; for (let b = 0; b < bins; b++) { let m = 0; for (let i = Math.floor(b * w), e = Math.floor((b + 1) * w); i < e; i++) { const v = Math.abs(x[i]); if (v > m) m = v; } out[b] = m; } return out; }
