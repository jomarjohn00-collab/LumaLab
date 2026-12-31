// Import the audio of an audio OR video file (MP4, MOV, M4V, WebM, 3GP …) as an AudioBuffer.
// Strategy, cheapest first, so a 100+ MB phone video never has to sit in memory:
//   1. MP4 family: read only the index + audio samples (dsp/mp4demux.js) and decode that small AAC/MP3 stream.
//   2. Whole-file decodeAudioData when the file fits this device's memory budget (WAV/MP3/FLAC/OGG/WebM…).
//   3. Fallback: play the file silently through a hidden <video>/<audio> element into Web Audio and capture it
//      (real-time, with progress and Cancel) — works for anything the WebView can play.
// Nothing about the picture is kept: LumaLab has no video editor.
import { extractMp4Audio, blobReader, MediaError } from '../dsp/mp4demux.js';
import { validateMedia, memoryLimits, checkDuration, pcmBytes } from '../model/media.js';
import { ensureWorklets } from './effects.js';

const fail = (code, msg) => new MediaError(code, msg);
const copyBuf = u8 => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const decode = (ctx, ab) => new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p?.then) p.then(res, rej); });

/**
 * @param {File} file
 * @param {BaseAudioContext} ctx
 * @param {{onProgress?:(fraction:number, stage:string)=>void, signal?:AbortSignal, deviceMemory?:number}} opts
 * @returns {Promise<{buffer:AudioBuffer, kind:string, method:string, codec:string}>}
 */
export async function decodeMediaFile(file, ctx, { onProgress = () => { }, signal, deviceMemory = navigator.deviceMemory || 4 } = {}) {
  const v = validateMedia(file);
  if (!v.ok) throw fail('invalid', v.error);
  const limits = memoryLimits(deviceMemory);
  const guard = seconds => { const m = checkDuration(seconds, limits); if (m) throw fail('too-long', m); };
  let lastErr = null;

  // 1) MP4/MOV/M4V/3GP/M4A: extract only the audio samples
  if (v.mp4) {
    try {
      onProgress(0, 'Reading audio track');
      const x = await extractMp4Audio(blobReader(file), { signal, onProgress: f => onProgress(f * 0.6, 'Reading audio track') });
      guard(x.duration);
      onProgress(0.65, 'Decoding audio');
      const buffer = await decode(ctx, copyBuf(x.bytes));
      if (!buffer?.length) throw fail('decode', 'empty');
      return { buffer, kind: v.kind, method: 'demux', codec: x.codec.toUpperCase() };
    } catch (e) {
      if (['no-audio', 'aborted', 'too-long', 'invalid'].includes(e?.code)) throw e;
      lastErr = e; console.warn('MP4 audio extraction failed, falling back', e);
    }
  }
  if (signal?.aborted) throw fail('aborted', 'Import cancelled');

  // 2) whole file (fits in memory)
  if (file.size <= limits.wholeFileBytes) {
    try {
      onProgress(0.1, 'Loading file');
      const ab = await file.arrayBuffer();
      if (signal?.aborted) throw fail('aborted', 'Import cancelled');
      onProgress(0.4, 'Decoding audio');
      const buffer = await decode(ctx, ab);
      if (!buffer?.length) throw fail('decode', 'empty');
      guard(buffer.duration);
      return { buffer, kind: v.kind, method: 'decode', codec: v.ext.toUpperCase() };
    } catch (e) {
      if (['aborted', 'too-long'].includes(e?.code)) throw e;
      lastErr = e; console.warn('decodeAudioData failed, trying the media element', e);
    }
  }
  if (signal?.aborted) throw fail('aborted', 'Import cancelled');

  // 3) media element capture
  try { return { ...(await captureWithMediaElement(file, ctx, { onProgress, signal, limits })), kind: v.kind, method: 'element', codec: v.ext.toUpperCase() }; }
  catch (e) { if (['no-audio', 'aborted', 'too-long'].includes(e?.code)) throw e; throw lastErr?.code === 'no-audio' ? lastErr : (e?.code ? e : fail('unsupported', e?.message || 'unsupported')); }
}

/** play the file through a hidden element into Web Audio and record it (real time) */
export function captureWithMediaElement(file, ctx, { onProgress = () => { }, signal, limits = memoryLimits() } = {}) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(/^audio\//.test(file.type) ? 'audio' : 'video');
    el.preload = 'auto'; el.playsInline = true; el.setAttribute('playsinline', ''); el.muted = false; el.volume = 1;
    el.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:-10px';
    document.body.appendChild(el);
    let src = null, proc = null, sink = null, captureDone = false, captureDoneCb = null, finished = false, timer = 0, chunks = [[], []], frames = 0, heard = false;
    const cleanup = () => {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      try { el.pause(); } catch { } try { proc && (proc.port.onmessage = null); src?.disconnect(); proc?.disconnect(); sink?.disconnect(); } catch { }
      el.removeAttribute('src'); el.load?.(); el.remove(); URL.revokeObjectURL(url);
    };
    const done = (err, val) => { if (finished) return; finished = true; cleanup(); err ? reject(err) : resolve(val); };
    const onAbort = () => done(fail('aborted', 'Import cancelled'));
    signal?.addEventListener('abort', onAbort);
    el.onerror = () => done(fail('unsupported', el.error?.code === 4 ? 'codec not supported' : 'could not read the file'));
    timer = setTimeout(() => done(fail('unsupported', 'timed out reading the file')), 20000);
    el.onloadedmetadata = async () => {
      clearTimeout(timer);
      const dur = el.duration;
      if (Number.isFinite(dur) && dur / 60 > limits.maxMinutes) return done(fail('too-long', checkDuration(dur, limits)));
      if (el.audioTracks && el.audioTracks.length === 0) return done(fail('no-audio', 'This video has no audio track'));
      if (el.mozHasAudio === false) return done(fail('no-audio', 'This video has no audio track'));
      try {
        // 1.8.1: captured on the audio thread by the AudioWorklet recorder (no main-thread ScriptProcessor, which
        // glitched playback and dropped blocks whenever the UI was busy)
        await ensureWorklets(ctx);
        src = ctx.createMediaElementSource(el);
        proc = new AudioWorkletNode(ctx, 'lumalab-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { channels: 2 } });
        sink = ctx.createGain(); sink.gain.value = 0; // runs the processor without making a sound
        proc.port.onmessage = e => {
          const d = e.data || {};
          if (d.done) { captureDone = true; captureDoneCb?.(); return; }
          if (!d.data) return;
          for (let c = 0; c < 2; c++) chunks[c].push(d.data[Math.min(c, d.data.length - 1)].subarray(0, d.n));
          frames += d.n;
          if (!heard) { const x = d.data[0]; for (let i = 0; i < d.n; i += 16) if (x[i] !== 0) { heard = true; break; } }
          if (pcmBytes(frames / ctx.sampleRate, ctx.sampleRate, 2) > limits.wholeFileBytes * 4) done(fail('too-long', checkDuration(limits.maxMinutes * 60 + 1, limits)));
        };
        proc.port.postMessage({ cmd: 'start', at: ctx.currentTime });
        src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
        if (ctx.state !== 'running') await ctx.resume().catch(() => { });
        await el.play();
      } catch (e) { return done(fail('unsupported', e?.message || 'playback blocked')); }
      // no-audio check: after 3 s of playback, nothing decoded and the browser says no audio bytes
      setTimeout(() => { if (!finished && !heard && el.webkitAudioDecodedByteCount === 0) done(fail('no-audio', 'This video has no audio track')); }, 3000);
      el.ontimeupdate = () => { if (Number.isFinite(dur) && dur > 0) onProgress(Math.min(0.99, el.currentTime / dur), 'Reading audio (real time)'); };
      el.onended = () => { try { proc.port.postMessage({ cmd: 'stop', at: ctx.currentTime + 0.05 }); } catch { } let fin = false; const finish = () => { if (fin) return; fin = true; assemble(); }; captureDoneCb = finish; setTimeout(finish, 700); };
      const assemble = () => {
        if (!frames) return done(fail('no-audio', 'This video has no audio track'));
        const n = Number.isFinite(dur) ? Math.min(frames, Math.ceil(dur * ctx.sampleRate)) : frames;
        const buf = ctx.createBuffer(2, n, ctx.sampleRate);
        for (let c = 0; c < 2; c++) { const out = buf.getChannelData(c); let o = 0; for (const ch of chunks[c]) { if (o >= n) break; out.set(ch.subarray(0, n - o), o); o += ch.length; } }
        chunks = [[], []];
        done(null, { buffer: buf });
      };
    };
    el.src = url;
  });
}
