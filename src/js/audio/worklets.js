// All LumaLab AudioWorklet processors, loaded once per AudioContext / OfflineAudioContext with addModule().
// DSP lives in ../dsp/*.js (pure, unit-tested); these classes only adapt it to the 128-frame render quantum.
import { AutoTuneCore } from '../dsp/autotune.js';
import { NoiseGate } from '../dsp/dynamics.js';
import { DelayLinePitchShifter } from '../dsp/pitchshift.js';
import { FX_KINDS } from '../dsp/fx.js';
import { InputMonitor } from '../dsp/recdiag.js';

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
    this.ins = []; // 1.6.9: reused every block (out.map() allocated a new array 375×/s per gate → GC pauses → clicks)
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { for (const o of out) o.fill(0); return true; }
    const ins = this.ins; ins.length = out.length;
    for (let c = 0; c < out.length; c++) ins[c] = inp[c < inp.length ? c : inp.length - 1];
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
// 1.6.5 (crackle work): no allocation on the audio thread while recording — chunks come from a pool that the main
// thread hands back after copying (a garbage-collection pause on the audio thread is one cause of clicks); every
// chunk carries its start frame so the main thread can verify that no samples were dropped; and the input is analysed
// for clipping, dropouts and clicks (dsp/recdiag.js) without changing it.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = options.processorOptions?.channels || 1;
    this.state = 'idle'; this.startFrame = Infinity; this.stopFrame = Infinity;
    this.chunk = 4096; this.pool = []; this.cur = null; this.fill = 0; this.allocs = 0; this.chunkStart = 0;
    for (let i = 0; i < 24; i++) this.pool.push(this._newSet());
    this.mon = new InputMonitor(); this.reportCount = 0;
    this.port.onmessage = e => {
      const d = e.data || {};
      if (d.cmd === 'start') { this.startFrame = Math.round(d.at * sampleRate); this.stopFrame = Infinity; this.state = 'armed'; this._take(); }
      else if (d.cmd === 'pause') { this.stopFrame = Math.round(d.at * sampleRate); }
      else if (d.cmd === 'stop') { this.stopFrame = Math.round(d.at * sampleRate); this.final = true; }
      else if (d.recycle) { for (const set of d.recycle) if (set?.[0]?.length === this.chunk && this.pool.length < 48) this.pool.push(set); }
      else if (d.cmd === 'resetStats') this.mon.reset();
    };
  }
  _newSet() { return Array.from({ length: this.channels }, () => new Float32Array(this.chunk)); }
  _take() { this.cur = this.pool.pop() || (this.allocs++, this._newSet()); this.fill = 0; }
  _flush(done) {
    if (this.fill > 0 && this.cur) {
      const set = this.cur, n = this.fill;
      this.port.postMessage({ data: set, n, start: this.chunkStart, sr: sampleRate }, set.map(d => d.buffer));
      this._take();
    } else if (!this.cur) this._take();
    if (done) this.port.postMessage({ done: true, final: !!this.final });
  }
  process(inputs, outputs) {
    const inp = inputs[0];
    const n = 128;
    if (inp && inp.length) this.mon.process(inp, inp[0].length);
    if (++this.reportCount >= 16) { // ~23 Hz meter + diagnostics
      const m = this.mon;
      this.port.postMessage({ peak: Math.max(m.peak[0], m.peak[1]), peakL: m.peak[0], peakR: m.peak[1], clipped: m.clipped, dropouts: m.dropouts, clicks: m.clicks, allocs: this.allocs, pool: this.pool.length, frame: currentFrame });
      m.peak[0] = m.peak[1] = 0; this.reportCount = 0;
    }
    if (this.state === 'armed' || this.state === 'rec') {
      const f0 = currentFrame, f1 = currentFrame + n;
      const from = Math.max(f0, this.startFrame), to = Math.min(f1, this.stopFrame);
      if (to > from && inp && inp.length) {
        if (this.fill === 0) this.chunkStart = from;
        this.state = 'rec';
        let buf = this.cur; const C = this.channels, last = inp.length - 1;
        for (let i = from - f0; i < to - f0; i++) {
          for (let c = 0; c < C; c++) buf[c][this.fill] = inp[c > last ? last : c][i];
          if (++this.fill >= this.chunk) { this._flush(false); buf = this.cur; this.chunkStart = f0 + i + 1; }
        }
      }
      if (f1 >= this.stopFrame) { this.state = 'idle'; this.startFrame = Infinity; this._flush(true); this.final = false; }
    }
    if (outputs[0] && outputs[0][0]) outputs[0][0].fill(0);
    return true;
  }
}

// 1.6.5: one processor for the effects in dsp/fx.js (expander, breath control, transient shaper, dynamic EQ, bitcrusher,
// reverse delay, stutter/glitch, vinyl noise, sidechain compressor). Input 0 = signal, input 1 = sidechain key.
class FxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {}, K = FX_KINDS[o.kind];
    this.fx = K ? new K(sampleRate, o.params || {}) : null;
    this.silent = [new Float32Array(128), new Float32Array(128)];
    this.ins = [null, null];
    this.sync = null;
    this.port.onmessage = e => {
      if (e.data?.params && this.fx) this.fx.set(e.data.params);
      // tempo-synced effects: at context time `at` the song is at `songPos` seconds -> align the beat grid
      if (e.data?.sync) this.sync = { frame: Math.round(e.data.sync.at * sampleRate), pos: Math.round(e.data.sync.songPos * sampleRate) };
    };
  }
  process(inputs, outputs) {
    const out = outputs[0]; if (!out?.length) return true;
    if (this.sync && this.fx && 'pos' in this.fx && currentFrame + 128 > this.sync.frame) { this.fx.pos = this.sync.pos - (this.sync.frame - currentFrame); this.sync = null; }
    const inp = inputs[0]?.length ? inputs[0] : null;
    if (!this.fx) { for (let c = 0; c < out.length; c++) out[c].set(inp ? inp[Math.min(c, inp.length - 1)] : this.silent[0]); return true; }
    const n = out[0].length; if (this.silent[0].length !== n) this.silent = [new Float32Array(n), new Float32Array(n)];
    let ins = this.silent;
    if (inp) { ins = this.ins; ins[0] = inp[0]; ins[1] = inp[1] || inp[0]; } // 1.6.9: no per-block array allocation
    this.fx.process(ins, out, inputs[1]?.length ? inputs[1] : null);
    return true;
  }
}

registerProcessor('lumalab-fx', FxProcessor);
registerProcessor('lumalab-autotune', AutoTuneProcessor);
registerProcessor('lumalab-gate', GateProcessor);
registerProcessor('lumalab-pitch', PitchProcessor);
registerProcessor('lumalab-capture', CaptureProcessor);
