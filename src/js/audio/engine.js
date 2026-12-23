// Live audio engine: one AudioContext, the mixer graph, transport (play/stop/seek), metronome and buffer cache.
import { MixGraph, scheduleClips } from './graph.js';
import { ensureWorklets } from './effects.js';
import { renderPatternClip } from './instruments.js';
import { metronomeTicks } from '../dsp/music.js';
import { store } from '../store/db.js';

export class Engine extends EventTarget {
  constructor() {
    super();
    this.ctx = null; this.graph = null; this.project = null;
    this.buffers = new Map(); this.sources = [];
    this.playing = false; this.pos = 0; this.t0 = 0; this.from = 0;
    this.metronome = false; this.metroTimer = null; this.metroNext = 0;
  }

  async init(opts = {}) {
    if (this.ctx) return this.ctx;
    const o = { latencyHint: opts.latencyHint || 'interactive' };
    if (opts.sampleRate) o.sampleRate = opts.sampleRate;
    this.ctx = new AudioContext(o);
    await ensureWorklets(this.ctx);
    this.graph = new MixGraph(this.ctx);
    this.metroBus = this.ctx.createGain(); this.metroBus.gain.value = 0.6; this.metroBus.connect(this.ctx.destination);
    this.ctx.onstatechange = () => this.dispatchEvent(new Event('statechange'));
    return this.ctx;
  }

  async resume() { if (this.ctx && this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch { /* user gesture needed */ } } }

  setProject(p) {
    this.stop();
    this.project = p; this.pos = 0;
    if (this.graph) { this.graph.dispose(); this.graph = new MixGraph(this.ctx); this.graph.sync(p); }
  }

  sync() { if (this.graph && this.project) this.graph.sync(this.project); }

  /** load audio buffers for clips + render pattern clips */
  async prepare(project = this.project) {
    const sr = this.ctx.sampleRate;
    for (const c of project.clips) {
      if (c.kind === 'audio') {
        if (!this.buffers.has(c.audioId)) { const b = await this.loadAudio(c.audioId); if (b) this.buffers.set(c.audioId, b); }
      } else {
        const inst = project.tracks.find(t => t.id === c.trackId)?.instrument;
        this.buffers.set(c.id, await renderPatternClip(c, project.bpm, sr, inst));
      }
    }
  }

  async loadAudio(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const rec = await store.getAudio(id); if (!rec) return null;
    const b = new AudioBuffer({ numberOfChannels: rec.channels.length, length: rec.length, sampleRate: rec.sampleRate });
    rec.channels.forEach((ab, i) => b.copyToChannel(new Float32Array(ab), i));
    this.buffers.set(id, b);
    return b;
  }

  cacheBuffer(id, buffer) { this.buffers.set(id, buffer); }

  get position() { return this.playing ? this.from + (this.ctx.currentTime - this.t0) : this.pos; }

  async play(from = this.pos, { at } = {}) {
    if (!this.ctx || !this.project) return;
    await this.resume();
    this.stopSources();
    this.graph.sync(this.project);
    await this.prepare();
    const when = at ?? this.ctx.currentTime + 0.06;
    this.sources = scheduleClips(this.ctx, this.graph, this.project, this.buffers, when, from);
    this.t0 = when; this.from = from; this.playing = true;
    if (this.metronome) this._startMetro();
    this.dispatchEvent(new Event('transport'));
    return when;
  }

  stopSources() { for (const s of this.sources) { try { s.stop(); } catch { /* */ } try { s.disconnect(); } catch { /* */ } } this.sources = []; }

  stop() {
    if (this.playing) this.pos = Math.max(0, this.position);
    this.playing = false;
    this.stopSources(); this._stopMetro();
    this.dispatchEvent(new Event('transport'));
  }

  seek(t) {
    const was = this.playing;
    if (was) this.stop();
    this.pos = Math.max(0, t);
    if (was) this.play(this.pos);
    this.dispatchEvent(new Event('transport'));
  }

  setMetronome(on) { this.metronome = on; if (on && this.playing) this._startMetro(); else if (!on) this._stopMetro(); }

  click(time, accent) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175; o.type = 'square';
    g.gain.setValueAtTime(0.0001, time); g.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, time + 0.001); g.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    o.connect(g).connect(this.metroBus); o.start(time); o.stop(time + 0.06);
  }

  /** count-in clicks ending at `end` (ctx time); returns the start time */
  countIn(end, bars = 1) {
    const p = this.project, beat = (60 / p.bpm) * (4 / p.beatUnit), n = p.beatsPerBar * bars;
    for (let i = 0; i < n; i++) this.click(end - (n - i) * beat, i % p.beatsPerBar === 0);
    return end - n * beat;
  }

  _startMetro() {
    this._stopMetro();
    const look = 0.12;
    let scheduledTo = this.position;
    const tick = () => {
      if (!this.playing) return;
      const p = this.project, now = this.position, to = now + look;
      for (const t of metronomeTicks(Math.max(scheduledTo, now), to, p.bpm, p.beatsPerBar, p.beatUnit)) this.click(this.t0 + (t.time - this.from), t.accent);
      scheduledTo = to;
    };
    tick(); this.metroTimer = setInterval(tick, 30);
  }
  _stopMetro() { clearInterval(this.metroTimer); this.metroTimer = null; }
}

export const engine = new Engine();
