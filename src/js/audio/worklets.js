// All LumaLab AudioWorklet processors, loaded once per AudioContext / OfflineAudioContext with addModule().
// DSP lives in ../dsp/*.js (pure, unit-tested); these classes only adapt it to the 128-frame render quantum.
import { AutoTuneCore } from '../dsp/autotune.js';
import { NoiseGate } from '../dsp/dynamics.js';
import { DelayLinePitchShifter } from '../dsp/pitchshift.js';

class AutoTuneProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.core = new AutoTuneCore(sampleRate, options.processorOptions?.params || {});
    this.mono = new Float32Array(128);
    this.port.onmessage = e => { if (e.data?.params) this.core.setParams(e.data.params); };
    this.port.postMessage({ latency: this.core.latency });
    this.reportEvery = 0;
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0][0];
    if (!out) return true;
    const n = out.length;
    if (this.mono.length !== n) this.mono = new Float32Array(n);
    const m = this.mono;
    if (inp && inp.length) {
      if (inp.length === 1) m.set(inp[0]);
      else for (let i = 0; i < n; i++) m[i] = 0.5 * (inp[0][i] + inp[1][i]);
    } else m.fill(0);
    this.core.process(m, out);
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (++this.reportEvery >= 32) { // ~12 Hz pitch readout for the UI tuner display
      this.reportEvery = 0;
      this.port.postMessage({ freq: this.core.freq, target: this.core.targetMidi, shift: this.core.curShift });
    }
    return true;
  }
}

class GateProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.gate = new NoiseGate(sampleRate, options.processorOptions?.params || {});
    this.port.onmessage = e => { if (e.data?.params) this.gate.set(e.data.params); };
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { for (const o of out) o.fill(0); return true; }
    const ins = out.map((_, c) => inp[Math.min(c, inp.length - 1)]);
    this.gate.process(ins, out);
    return true;
  }
}

class PitchProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = options.processorOptions?.ratio ?? 1;
    this.shifters = [];
    this.port.onmessage = e => { if (typeof e.data?.ratio === 'number') this.ratio = e.data.ratio; };
    this.port.postMessage({ latency: new DelayLinePitchShifter(sampleRate, 50).latency });
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    for (let c = 0; c < out.length; c++) {
      const src = inp && inp.length ? inp[Math.min(c, inp.length - 1)] : null;
      if (!this.shifters[c]) this.shifters[c] = new DelayLinePitchShifter(sampleRate, 50);
      if (src) this.shifters[c].process(src, out[c], this.ratio); else out[c].fill(0);
    }
    return true;
  }
}

// Recorder tap: forwards input frames between start/stop frame numbers (sample-accurate punch in/out).
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = options.processorOptions?.channels || 1;
    this.state = 'idle'; this.startFrame = Infinity; this.stopFrame = Infinity;
    this.chunk = 4096; this.buf = []; this.fill = 0; this.peak = 0; this.peakCount = 0;
    this.port.onmessage = e => {
      const d = e.data || {};
      if (d.cmd === 'start') { this.startFrame = Math.round(d.at * sampleRate); this.stopFrame = Infinity; this.state = 'armed'; this._alloc(); }
      else if (d.cmd === 'pause') { this.stopFrame = Math.round(d.at * sampleRate); }
      else if (d.cmd === 'stop') { this.stopFrame = Math.round(d.at * sampleRate); this.final = true; }
    };
  }
  _alloc() { this.buf = Array.from({ length: this.channels }, () => new Float32Array(this.chunk)); this.fill = 0; }
  _flush(done) {
    if (this.fill > 0) { const data = this.buf.map(b => b.slice(0, this.fill)); this.port.postMessage({ data }, data.map(d => d.buffer)); }
    this._alloc();
    if (done) this.port.postMessage({ done: true, final: !!this.final });
  }
  process(inputs, outputs) {
    const inp = inputs[0];
    const n = 128;
    // level meter (always on, for the input monitor)
    if (inp && inp[0]) { for (let i = 0; i < inp[0].length; i++) { const a = Math.abs(inp[0][i]); if (a > this.peak) this.peak = a; } }
    if (++this.peakCount >= 8) { this.port.postMessage({ peak: this.peak }); this.peak = 0; this.peakCount = 0; }
    if (this.state === 'armed' || this.state === 'rec') {
      const f0 = currentFrame, f1 = currentFrame + n;
      const from = Math.max(f0, this.startFrame), to = Math.min(f1, this.stopFrame);
      if (to > from && inp && inp.length) {
        this.state = 'rec';
        for (let i = from - f0; i < to - f0; i++) {
          for (let c = 0; c < this.channels; c++) this.buf[c][this.fill] = (inp[Math.min(c, inp.length - 1)] || [])[i] || 0;
          if (++this.fill >= this.chunk) this._flush(false);
        }
      }
      if (f1 >= this.stopFrame) { this.state = 'idle'; this.startFrame = Infinity; this._flush(true); this.final = false; }
    }
    if (outputs[0] && outputs[0][0]) outputs[0][0].fill(0);
    return true;
  }
}

registerProcessor('lumalab-autotune', AutoTuneProcessor);
registerProcessor('lumalab-gate', GateProcessor);
registerProcessor('lumalab-pitch', PitchProcessor);
registerProcessor('lumalab-capture', CaptureProcessor);
