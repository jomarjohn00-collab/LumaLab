// Module worker: loudness analysis and the final mastering stage, off the UI thread.
import { finishMaster, loudnessStats } from '../dsp/finish.js';
import { encodeFlac } from '../dsp/flac.js';
import { runClipOp, clipInfo, pitchAnalysis } from '../dsp/clipops.js';
import { resampleChannels } from '../dsp/resample.js';

self.onmessage = e => {
  const { id, cmd, chans, sr } = e.data;
  try {
    if (cmd === 'analyze') { self.postMessage({ id, result: loudnessStats(chans, sr) }); return; }
    if (cmd === 'finish') {
      const r = finishMaster(chans, sr, { target: e.data.target, ceilingDb: e.data.ceilingDb });
      self.postMessage({ id, result: r }, r.chans.map(c => c.buffer));
      return;
    }
    if (cmd === 'clipop') { const out = runClipOp(e.data.op, chans, sr, e.data.params || {}); self.postMessage({ id, result: out }, out.map(c => c.buffer)); return; }
    if (cmd === 'clipinfo') { self.postMessage({ id, result: clipInfo(chans, sr) }); return; } // 1.7.8 Key / Speed rows
    if (cmd === 'pitchanalyze') { self.postMessage({ id, result: pitchAnalysis(chans, sr, e.data.params || {}) }); return; } // 1.7.8 Edit pitch
    if (cmd === 'resample') { const r = resampleChannels(chans, sr, e.data.to); self.postMessage({ id, result: r.channels }, r.channels.map(c => c.buffer)); return; } // 1.6.9
    if (cmd === 'flac') {
      const bytes = encodeFlac(chans, sr, e.data.bitDepth, { onProgress: x => self.postMessage({ id, progress: x }) });
      self.postMessage({ id, result: new Blob([bytes], { type: 'audio/flac' }) }); return;
    }
    throw new Error('unknown cmd ' + cmd);
  } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); }
};
