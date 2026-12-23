// Module worker: loudness analysis and the final mastering stage, off the UI thread.
import { finishMaster, loudnessStats } from '../dsp/finish.js';

self.onmessage = e => {
  const { id, cmd, chans, sr } = e.data;
  try {
    if (cmd === 'analyze') { self.postMessage({ id, result: loudnessStats(chans, sr) }); return; }
    if (cmd === 'finish') {
      const r = finishMaster(chans, sr, { target: e.data.target, ceilingDb: e.data.ceilingDb });
      self.postMessage({ id, result: r }, r.chans.map(c => c.buffer));
      return;
    }
    throw new Error('unknown cmd ' + cmd);
  } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); }
};
