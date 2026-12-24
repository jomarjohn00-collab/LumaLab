// Two-stem player for the Splitter: per-stem fader + mute/solo, seek, loop, and speed and pitch that work
// independently. Speed = playbackRate (varispeed), and the existing delay-line pitch-shifter worklet (lumalab-pitch)
// corrects the pitch by 2^(st/12) / speed, so changing speed keeps the key and changing pitch keeps the tempo.
import { engine } from './engine.js';

export class StemPlayer extends EventTarget {
  constructor() {
    super();
    this.buffers = null; this.duration = 0; this.sources = []; this.playing = false; this.offset = 0; this.t0 = 0;
    this.speed = 1; this.semitones = 0; this.loop = false;
    this.stems = { vocals: { gain: 1, mute: false, solo: false }, others: { gain: 1, mute: false, solo: false } };
    this.nodes = null;
  }

  get ctx() { return engine.ctx; }

  _graph() {
    if (this.nodes && this.nodes.ctx === this.ctx) return this.nodes;
    const ctx = this.ctx, out = ctx.createGain(), n = { ctx, out, pitch: null, strips: {} };
    for (const k of ['vocals', 'others']) { const g = ctx.createGain(); g.connect(out); n.strips[k] = g; }
    out.connect(ctx.destination);
    this.nodes = n; this._applyPitch(); this._applyGains();
    return n;
  }

  /** {vocals: AudioBuffer, others: AudioBuffer} */
  load(buffers) { this.stop(); this.buffers = buffers; this.duration = buffers.vocals.duration; this.offset = 0; this.dispatchEvent(new Event('change')); }

  effectiveGain(k) {
    const s = this.stems[k], anySolo = this.stems.vocals.solo || this.stems.others.solo;
    if (s.mute) return 0; if (anySolo && !s.solo) return 0; return s.gain;
  }
  _applyGains() { if (!this.nodes) return; for (const k of ['vocals', 'others']) this.nodes.strips[k].gain.setTargetAtTime(this.effectiveGain(k), this.ctx.currentTime, 0.015); }
  setStem(k, patch) { Object.assign(this.stems[k], patch); this._applyGains(); this.dispatchEvent(new Event('change')); }

  /** pitch-shift ratio the worklet must apply so that speed and pitch stay independent */
  get pitchRatio() { return Math.pow(2, this.semitones / 12) / this.speed; }
  _applyPitch() {
    const n = this.nodes; if (!n) return;
    const r = this.pitchRatio, need = Math.abs(r - 1) > 1e-4;
    if (need && !n.pitch) {
      n.pitch = new AudioWorkletNode(this.ctx, 'lumalab-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ratio: r } });
      n.out.disconnect(); n.out.connect(n.pitch).connect(this.ctx.destination);
    } else if (!need && n.pitch) {
      n.out.disconnect(); n.pitch.disconnect(); n.pitch = null; n.out.connect(this.ctx.destination);
    } else if (n.pitch) n.pitch.port.postMessage({ ratio: r });
  }

  get position() { if (!this.playing) return this.offset; const p = this.offset + (this.ctx.currentTime - this.t0) * this.speed; return this.loop ? p % this.duration : Math.min(this.duration, p); }

  async play(from = this.offset) {
    if (!this.buffers) return;
    await engine.init(); await engine.resume();
    if (engine.playing) engine.stop();
    this._stopSources();
    const n = this._graph(), when = this.ctx.currentTime + 0.03;
    if (from >= this.duration - 0.01) from = 0;
    this.sources = ['vocals', 'others'].map(k => {
      const s = this.ctx.createBufferSource(); s.buffer = this.buffers[k]; s.playbackRate.value = this.speed;
      if (this.loop) { s.loop = true; s.loopStart = 0; s.loopEnd = this.duration; }
      s.connect(n.strips[k]); s.start(when, from); return s;
    });
    this.sources[0].onended = () => { if (this.playing && !this.loop) { this.playing = false; this.offset = 0; this._stopSources(); this.dispatchEvent(new Event('ended')); this.dispatchEvent(new Event('change')); } };
    this.offset = from; this.t0 = when; this.playing = true;
    this.dispatchEvent(new Event('change'));
  }
  _stopSources() { for (const s of this.sources) { try { s.onended = null; s.stop(); s.disconnect(); } catch { /* */ } } this.sources = []; }
  pause() { if (!this.playing) return; this.offset = this.position; this.playing = false; this._stopSources(); this.dispatchEvent(new Event('change')); }
  stop() { this.playing = false; this._stopSources(); this.offset = 0; this.dispatchEvent(new Event('change')); }
  toggle() { return this.playing ? this.pause() : this.play(); }
  seek(t) { t = Math.max(0, Math.min(this.duration, t)); if (this.playing) this.play(t); else { this.offset = t; this.dispatchEvent(new Event('change')); } }

  setSpeed(v) {
    v = Math.max(0.5, Math.min(1.5, Math.round(v * 100) / 100)); if (v === this.speed) return;
    const at = this.position; this.speed = v;
    if (this.playing) { this.offset = at; this.t0 = this.ctx.currentTime; for (const s of this.sources) s.playbackRate.setValueAtTime(v, this.ctx.currentTime); }
    this._applyPitch(); this.dispatchEvent(new Event('change'));
  }
  setPitch(st) { this.semitones = Math.max(-12, Math.min(12, Math.round(st))); this._applyPitch(); this.dispatchEvent(new Event('change')); }
  setLoop(on) { this.loop = !!on; for (const s of this.sources) { s.loop = this.loop; s.loopStart = 0; s.loopEnd = this.duration; } this.dispatchEvent(new Event('change')); }
  dispose() { this.stop(); try { this.nodes?.out.disconnect(); this.nodes?.pitch?.disconnect(); } catch { /* */ } this.nodes = null; }
}
