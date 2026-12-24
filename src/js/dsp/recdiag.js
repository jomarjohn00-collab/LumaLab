// Recording diagnostics (pure, unit-tested): what the capture worklet measures on every input block, the rules that
// turn measurements into plain-language troubleshooting, feedback ("howl") detection for live monitoring and
// headroom advice. Nothing here changes the recorded audio.

/**
 * Per-block input analysis, run inside the capture AudioWorklet (no allocation):
 *  - peak per channel, clipped samples (|x| >= 0.999 for 3+ samples in a row = real clipping, not one hot sample)
 *  - dropouts: a run of >= 64 exactly-zero samples between non-silent audio (a lost buffer looks like that)
 *  - clicks: an isolated sample whose second difference is far above the local signal (discontinuity / crackle)
 */
export class InputMonitor {
  constructor() { this.reset(); this.prev = [0, 0]; this.prev2 = [0, 0]; this.zeroRun = 0; this.lastAbs = 0; this.env = [0, 0]; this.clipRun = [0, 0]; }
  reset() { this.peak = [0, 0]; this.clipped = 0; this.dropouts = 0; this.clicks = 0; this.frames = 0; }
  process(chans, n) {
    for (let c = 0; c < chans.length && c < 2; c++) {
      const x = chans[c]; if (!x) continue;
      let pk = this.peak[c], p1 = this.prev[c], p2 = this.prev2[c], env = this.env[c], run = this.clipRun[c];
      for (let i = 0; i < n; i++) {
        const v = x[i], a = v < 0 ? -v : v;
        if (a > pk) pk = a;
        if (a >= 0.999) { if (++run === 3) this.clipped++; } else run = 0;
        const d2 = v - 2 * p1 + p2, ad = d2 < 0 ? -d2 : d2;
        env = env * 0.995 + a * 0.005;                     // slow level estimate
        if (ad > 0.5 && ad > 25 * (env + 0.002)) this.clicks++; // jump far bigger than the music around it
        if (c === 0) {
          if (v === 0) this.zeroRun++;
          else { if (this.zeroRun >= 64 && this.lastAbs > 1e-3 && a > 1e-3) this.dropouts++; this.zeroRun = 0; this.lastAbs = a; }
        }
        p2 = p1; p1 = v;
      }
      this.peak[c] = pk; this.prev[c] = p1; this.prev2[c] = p2; this.env[c] = env; this.clipRun[c] = run;
    }
    this.frames += n;
  }
}

/** dBFS of a linear peak */
export const dbfs = v => (v > 1e-9 ? 20 * Math.log10(v) : -Infinity);

/** gain advice so the loudest peak sits around -6 dBFS (safe headroom, nothing is changed automatically) */
export function headroomAdvice(peakLin, { target = -6 } = {}) {
  const db = dbfs(peakLin);
  if (!Number.isFinite(db) || db < -40) return { level: 'low', db, changeDb: null, text: 'No input signal yet — sing or play to check the level.' };
  if (db >= -0.5) return { level: 'clip', db, changeDb: Math.round(target - db), text: `Clipping: lower the input gain by about ${Math.round(db - target)} dB.` };
  if (db > -3) return { level: 'hot', db, changeDb: Math.round(target - db), text: `Very hot (${db.toFixed(1)} dBFS): lower the gain by about ${Math.round(db - target)} dB for headroom.` };
  if (db < -24) return { level: 'quiet', db, changeDb: Math.round(target - db), text: `Quiet (${db.toFixed(1)} dBFS): move closer or raise the gain by about ${Math.round(target - db)} dB.` };
  return { level: 'ok', db, changeDb: 0, text: `Good level (${db.toFixed(1)} dBFS peak).` };
}

/**
 * Feedback detection while monitoring: a howl is one narrow peak towering over the rest of the spectrum, loud, and
 * staying at the same frequency. Feed it magnitude spectra (dB) every ~100 ms; returns true once confirmed.
 */
export class HowlDetector {
  constructor({ marginDb = 30, minDb = -30, hits = 4 } = {}) { this.marginDb = marginDb; this.minDb = minDb; this.need = hits; this.bin = -1; this.count = 0; }
  push(specDb) {
    let max = -Infinity, at = -1; for (let i = 2; i < specDb.length; i++) if (specDb[i] > max) { max = specDb[i]; at = i; }
    const sorted = Array.from(specDb).filter(Number.isFinite).sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)] ?? -120;
    const peaky = max > this.minDb && max - median > this.marginDb;
    if (peaky && this.bin >= 0 && Math.abs(at - this.bin) <= 2) this.count++; else this.count = peaky ? 1 : 0;
    this.bin = peaky ? at : -1;
    return this.count >= this.need;
  }
}

/**
 * Plain-language troubleshooting from the measured state. Each item: {id, level: 'error'|'warn'|'info', text}.
 * Only reports what was actually measured; unknown values are skipped, never guessed.
 */
export function diagnose(s = {}) {
  const out = [], add = (id, level, text) => out.push({ id, level, text });
  if (s.inputOpen === false) add('closed', 'info', 'The microphone is closed. It opens when you record or open Input & recording.');
  if (s.contextState && s.contextState !== 'running') add('ctx', 'warn', `The audio engine is ${s.contextState}. Tap anywhere or press Play to wake it; if a phone call or another app took the audio, end it first.`);
  if (s.clipped > 0 || dbfs(s.peak || 0) >= -0.5) add('clip', 'error', 'Input gain is too high: the input clipped (digital distortion). Lower the input gain (or the gain knob on your USB mic/interface) until peaks stay below −6 dBFS.');
  else if (dbfs(s.peak || 0) > -3) add('hot', 'warn', 'The input is very hot. Lower the gain a little to keep headroom.');
  if (s.dropouts > 0) add('dropout', 'error', `${s.dropouts} audio dropout(s) detected (gaps of silence inside the signal). The device could not deliver audio in time: close other apps, turn on Low-power mode in Settings, switch monitoring to Direct, and avoid heavy effects (AutoPitch, Harmony, Shimmer) while recording.`);
  if (s.clicks > 3) add('clicks', 'warn', `${s.clicks} clicks/crackles detected in the input. If they're not in the sound itself: check the cable/USB connection, lower the gain, and try a different sample rate (Input & recording → Recording quality).`);
  if (s.droppedFrames > 0) add('dropped', 'error', `The system dropped ${s.droppedFrames} input frames before they reached LumaLab (reported by the browser). This usually means the CPU is overloaded or the USB connection is unstable.`);
  if (s.underruns > 0) add('underrun', 'error', `${s.underruns} output buffer underrun(s) — the audio buffer was insufficient. Raise "Latency" to Balanced/Playback in Settings, close other apps and reduce effects.`);
  if (s.renderLoad != null && s.renderLoad > 0.85) add('cpu', 'error', `Audio CPU is overloaded (${Math.round(s.renderLoad * 100)} % of the time budget). Remove or bypass heavy effects, or freeze tracks by exporting them.`);
  else if (s.longTasks > 5) add('ui', 'warn', 'The screen is busy (the interface froze several times). Recording itself keeps going in the audio thread, but turn on Low-power mode if you hear glitches.');
  if (s.mainThreadLagMs > 500) add('lag', 'warn', `Captured audio reached the app ${Math.round(s.mainThreadLagMs)} ms late (busy interface). No audio is lost — it is buffered — but avoid switching screens during long takes.`);
  if (s.inputRate && s.contextRate && s.inputRate !== s.contextRate) add('resample', 'warn', `The microphone runs at ${s.inputRate / 1000} kHz but the audio engine at ${s.contextRate / 1000} kHz, so the browser resamples the input. On some Android phones this causes crackles — set Recording quality to "Match the microphone" (${s.inputRate / 1000} kHz).`);
  if (s.deviceChanged) add('device', 'warn', 'The audio device configuration changed (a device was plugged in/out or the sample rate changed). The input was re-opened — check the selected microphone.');
  if (s.unstable) add('unstable', 'error', 'The microphone connection is unstable (it disconnected during the session). Re-seat the USB/OTG cable or try another port/cable.');
  if (s.monitoring && s.monitorLatencyMs > 40) add('monlat', 'warn', `Monitoring latency is about ${Math.round(s.monitorLatencyMs)} ms, which you will hear as an echo. Use wired headphones, switch monitoring to Direct, or turn monitoring off and rely on latency compensation.`);
  if (s.monitoring && s.bluetoothOutput) add('btmon', 'warn', 'Bluetooth headphones add 150–300 ms of delay, so live monitoring will sound late. Use wired headphones to monitor.');
  if (s.processingFx > 3 && s.monitoring && s.monitorMode === 'fx') add('fxload', 'info', `${s.processingFx} effects run on the monitored track. If you hear glitches, monitor Direct while recording and add the effects afterwards — the recording is always saved clean.`);
  if (!out.some(x => x.level !== 'info')) add('ok', 'info', 'No problems measured.');
  return out;
}
