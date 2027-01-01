// Live audio engine: one AudioContext, the mixer graph, transport (play/stop/seek), metronome and buffer cache.
import { MixGraph, scheduleClips, scheduleAutomation, clearAutomation } from './graph.js';
import { ensureWorklets, lead as leadOf, when as whenOf } from './effects.js';
import { renderPatternClip } from './instruments.js';
import { metronomeTicks } from '../dsp/music.js';
import { store } from '../store/db.js';
import { atRate } from './rate.js';
import { trackChain } from '../model/tune.js';

/** 1.8.4: crossfade length when a track's sources move to a rebuilt chain — the same 6 ms as a clip-edge fade */
export const HANDOVER_X = 0.006;

export class Engine extends EventTarget {
  constructor() {
    super();
    this.ctx = null; this.graph = null; this.project = null;
    this.buffers = new Map(); this.raw = new Map(); this.sources = []; // buffers: what plays (at the context rate); raw: as stored
    this.playing = false; this.pos = 0; this.t0 = 0; this.from = 0;
    // 1.7.6: play generation — every play()/stop()/seek() bumps it, and a play() that was overtaken while it awaited
    // resume()/prepare() gives up (no doubled audio on a double tap or fast seek, and Stop during loading wins)
    this._gen = 0; this.starting = false;
    this.metronome = false; this.metroTimer = null; this.metroNext = 0;
    // v1.3.0 transport extras (live playback only; export always renders at 1x / original pitch)
    this.rate = 1; this.pitch = 0; this.pitchNode = null; this.loopTimer = null; this.nextLoop = null;
    // 1.7.4 Smooth FX playback: tracks with effects play a pre-rendered copy (rendered offline, faster than real time)
    this.smoothFx = true; this.preCache = new Map(); this.preFailed = new Set(); this.preTimer = 0; this.preBusy = false; this.preN = 0; this.holdPre = false;
  }

  /**
   * 1.7.4 Smooth FX playback (crackle + "speed-up" fix). Heavy live effects (AutoPitch / Auto Tune / harmony voices /
   * stacked FX) run on the phone's real-time audio thread; when a block takes longer than its ~2.7 ms budget the output
   * underruns (crackle), and every time an effect is switched on/off the chain latency changes. Instead, a track whose
   * effects are settled is rendered once through the SAME effect chain in an OfflineAudioContext (not real time, so it can
   * never underrun) and that audio is played with no live FX — exactly like a frozen track. Any edit to the track's
   * effects or clips switches it straight back to the live chain (what you hear while tweaking is live), and ~0.7 s after
   * the last edit it is rendered again. Recording / monitoring always uses the live chain.
   */
  preSig(t, p = this.project) {
    const clips = p.clips.filter(c => c.trackId === t.id);
    return JSON.stringify([t.fx, t.tune || null, t.fxBlend ?? 1, clips, p.bpm, p.key, p.scale, this.ctx?.sampleRate || 0]);
  }
  preEligible(t, p = this.project) {
    const ch = trackChain(t || {});
    if (!t || t.type !== 'audio' || t.frozen || !ch.some(f => f.enabled)) return false;
    if (ch.some(f => f.enabled && (f.type === 'sidechain' || f.duck))) return false; // keyed by other tracks: stays live
    const clips = p.clips.filter(c => c.trackId === t.id && c.kind === 'audio'); if (!clips.length) return false;
    return Math.max(...clips.map(c => c.start + c.duration)) < 600; // at most 10 minutes per pre-rendered track
  }
  _applyPre() {
    const g = this.graph, p = this.project; if (!g || !p) return;
    const m = new Map(), was = g.pre || new Map(), playing = this.playing || this.starting;
    // 1.8.0 crackle / "speed-up" fix: while the song plays a track never switches FROM its live chain TO pre-rendered
    // audio (that swap tore the live chain down while its early-started sources were still running: ~50–110 ms of raw,
    // un-tuned voice played AHEAD of the beat, then a jump back). It switches at the next Play instead.
    if (this.smoothFx) for (const t of p.tracks) { if (this.liveHold?.has(t.id)) continue; if (playing && !was.has(t.id)) continue; /* 1.7.8: the effect rack is open on this track — its meters need the live chain */ const c = this.preCache.get(t.id); if (c && this.buffers.has(c.id) && this.preEligible(t, p) && c.sig === this.preSig(t, p)) m.set(t.id, c.id); }
    g.pre = m;
  }
  _queuePre(delay = 700) {
    clearTimeout(this.preTimer);
    if (this.playing || this.starting) delay = Math.max(delay, 1500); // 1.8.0: no offline renders competing with the audio thread while playing
    if (!this.smoothFx || !this.ctx || typeof OfflineAudioContext === 'undefined') return;
    this.preTimer = setTimeout(() => this._runPre(), delay);
  }
  async _runPre(force = false) {
    if (this.preBusy) return this._queuePre(400);
    if (this.holdPre || this.playing || (this.starting && !force)) return this._queuePre(1500); // 1.8.0: render only while stopped
    this.preBusy = true;
    try {
      for (let guard = 0; guard < 16; guard++) {
        const p = this.project; if (!p || !this.smoothFx || this.playing) break;
        const todo = p.tracks.find(t => { if (!this.preEligible(t, p)) return false; const sig = this.preSig(t, p); return this.preCache.get(t.id)?.sig !== sig && !this.preFailed.has(sig); });
        if (!todo) break;
        const sig = this.preSig(todo, p);
        let buf;
        try { const { renderFreeze } = await import('./render.js'); buf = await renderFreeze(p, todo.id, { sampleRate: this.ctx.sampleRate }); }
        catch (e) { console.warn('smooth FX render', e); this.preFailed.add(sig); continue; }
        if (this.project !== p || !p.tracks.includes(todo) || this.preSig(todo, p) !== sig) continue; // edited meanwhile: render again
        const old = this.preCache.get(todo.id); if (old) this.buffers.delete(old.id);
        const id = `pre_${todo.id}_${++this.preN}`; this.buffers.set(id, buf); this.preCache.set(todo.id, { sig, id });
        this.preRenders = (this.preRenders || 0) + 1;
        this.sync({ fromPre: true });
        this.dispatchEvent(new Event('prerender'));
      }
      for (const [tid, c] of this.preCache) if (!this.project?.tracks.some(t => t.id === tid)) { this.buffers.delete(c.id); this.preCache.delete(tid); }
    } finally { this.preBusy = false; }
  }
  /** 1.8.0: wait (at most `ms`) until no smooth-FX render is pending or running */
  async _awaitPre(ms = 1200) {
    if (!this.smoothFx || typeof OfflineAudioContext === 'undefined' || this.holdPre) return;
    const p = this.project, need = () => p && p.tracks.some(t => this.preEligible(t, p) && this.preCache.get(t.id)?.sig !== this.preSig(t, p) && !this.preFailed.has(this.preSig(t, p)));
    if (!need()) return;
    if (!this.preBusy) { clearTimeout(this.preTimer); this._runPre(true); }
    const t0 = performance.now();
    while (this.preBusy && performance.now() - t0 < ms) await new Promise(r => setTimeout(r, 30));
  }
  setSmoothFx(on) { this.smoothFx = !!on; if (!on) { for (const c of this.preCache.values()) this.buffers.delete(c.id); this.preCache.clear(); } this.sync(); }
  /** is this track currently playing its pre-rendered FX audio? */
  isPrerendered(trackId) { return !!this.graph?.pre?.has(trackId); }

  async init(opts = {}) {
    if (this.ctx) return this.ctx;
    // 1.6.6: 'balanced' by default — 'interactive' asks low-end Android for the smallest buffer (256 frames), which underruns
    // (crackles) as soon as a few effects run; recording stays aligned through the measured latency compensation
    const o = { latencyHint: opts.latencyHint || 'playback' }; // 1.8.1: the underrun-free buffer unless asked otherwise
    if (opts.sampleRate) o.sampleRate = opts.sampleRate;
    this.ctx = new AudioContext(o); this.latencyHint = o.latencyHint;
    await ensureWorklets(this.ctx);
    this.metroBus = this.ctx.createGain(); this.metroBus.gain.value = 0.6;
    this._newGraph();
    this.ctx.onstatechange = () => this.dispatchEvent(new Event('statechange'));
    if (opts.outputDeviceId) this.setOutput(opts.outputDeviceId);
    return this.ctx;
  }

  /**
   * 1.6.5: recreate the AudioContext (e.g. at the microphone's own sample rate so the input is not resampled).
   * Decoded audio is kept (AudioBuffers work in any context); the mixer graph and worklets are rebuilt.
   */
  async restart(opts = {}) {
    this.stop();
    const p = this.project;
    try { this.graph?.dispose(); } catch { /* */ }
    try { await this.ctx?.close(); } catch { /* */ }
    this.ctx = null; this.graph = null; this.pitchNode = null;
    await this.init(opts);
    if (p) this.setProject(p);
    this.dispatchEvent(new Event('restart'));
    return this.ctx;
  }

  /** route playback to an output device (AudioContext.setSinkId, Chromium 110+); returns false when unsupported/failed */
  async setOutput(deviceId) {
    if (!this.ctx || typeof this.ctx.setSinkId !== 'function') return false;
    try { await this.ctx.setSinkId(deviceId || ''); return true; } catch (e) { console.warn('setSinkId', e); return false; }
  }

  /** 1.6.7: fade the whole output out and back in around an output route change (Bluetooth connect/disconnect) */
  duck(holdMs = 350) {
    const g = this.graph?.master?.final?.gain, ctx = this.ctx; if (!g || !ctx) return;
    const t = whenOf(ctx); // 1.8.2: ahead of the output buffer
    try { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.03); g.setValueAtTime(0, t + holdMs / 1000); g.linearRampToValueAtTime(1, t + holdMs / 1000 + 0.06); } catch { /* */ }
  }

  async resume() { if (this.ctx && this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch { /* user gesture needed */ } } }

  setProject(p) {
    this.stop();
    this.project = p; this.pos = 0;
    for (const c of this.preCache.values()) this.buffers.delete(c.id); this.preCache.clear(); this.preFailed.clear(); // 1.7.4
    if (this.ctx) this.prepare(p).catch(() => { }); // 1.6.9: decode / rate-convert in the background so Play starts at once
    if (this.graph) { this.graph.dispose(); this.pitchNode = null; this._newGraph(); this.graph.sync(p); if (this.pitch) this.setPitch(this.pitch); this._queuePre(); }
  }

  /** 1.6.6: one mixer graph per project; the metronome joins after the mastering stage, before the safety limiter */
  _newGraph() {
    this.graph = new MixGraph(this.ctx, { buffers: this.buffers });
    this.dispatchEvent(new Event('graph')); // 1.7.3: the live monitor re-attaches to the new graph
    try { this.metroBus.disconnect(); } catch { /* */ }
    this.metroBus.connect(this.graph.master.final);
  }

  /**
   * 1.7.1 AutoTune timing fix. Clips are started EARLY by their track's processing latency (AutoTune/PSOLA ~55 ms, each
   * harmony layer the same again, look-ahead limiters…) so the processed vocal lines up with the beat. Before 1.7.1 a
   * latency CHANGE while playing (AutoPitch switched on/off, a pitch-correction style with/without harmony voices, an
   * effect added or removed) only swapped the effect chain: the already-running sources kept the old offset, so the vocal
   * suddenly ran 55-110 ms ahead of the beat (rushed, "faster") or dragged behind, until the next stop/play. Now any
   * latency change re-schedules the sources at the same song position with a 4 ms crossfade, so timing never moves.
   */
  sync({ fromPre = false } = {}) {
    if (!this.graph || !this.project) return;
    const playing = this.playing, g = this.graph;
    const latBefore = playing ? this._latMap() : null;
    this._applyPre();
    // 1.8.4 (speed-up + crack fix): every chain rebuilt while playing (an effect added / removed / bypassed, Tune or
    // AutoPitch switched, a style with other voices, a pre-rendered track going live) is reported by the graph, and only
    // THAT track's sources are handed over to the new chain at a point where old and new output line up. Before, the
    // input was switched at once (a latency-sized hole or overlap) and then every track was re-scheduled with new sources
    // starting early enough to overlap the old ones (+6 dB doubled audio), which is what cracked and "sped up".
    g.rebuilt = new Set(); g.retireAfter = playing ? this.lead() + Math.min(2, g.maxLatency(this.project)) + 0.6 : 0.3;
    try { g.sync(this.project); } finally { g.retireAfter = undefined; }
    const rebuilt = g.rebuilt; g.rebuilt = null;
    if (playing) {
      const latAfter = this._latMap(), ids = new Set();
      for (const [id, l] of latAfter) if (rebuilt.has(id) || Math.abs(l - (latBefore.get(id) ?? l)) > 1e-6) ids.add(id);
      // a master-chain change moves every track (their latency includes the master chain's)
      if (rebuilt.has('master') && [...latAfter].some(([id, l]) => Math.abs(l - (latBefore.get(id) ?? l)) > 1e-6)) this._handover(null);
      else if (ids.size) this._handover(ids);
    }
    if (!fromPre) this._queuePre();
  }
  /** per-track total latency (seconds) */
  _latMap() { return new Map((this.project?.tracks || []).map(t => [t.id, this.graph.trackLatency(t.id)])); }
  /**
   * 1.8.4 hand-over: the sources of these tracks (null = every track) are replaced at ONE output moment `when` without
   * touching the song clock (t0 / from stay): each old source fades out over HANDOVER_X where its own chain's output
   * reaches `when`, each new source starts exactly its new latency before `when` and fades in over the same HANDOVER_X
   * (the clip-edge fade). Both play the same song position at the same output instant, so the linear crossfade sums to
   * the original level — no gap, no doubled audio, no jump in time.
   */
  _handover(ids) {
    const ctx = this.ctx, g = this.graph, p = this.project, X = HANDOVER_X;
    const when = ctx.currentTime + this.lead() + Math.max(0.03, g.maxLatency(p) + 0.012);
    const pos = this.from + (when - this.t0) * this.rate;
    const take = s => !ids || ids.has(s.trackId);
    const fadeOut = list => list.filter(s => {
      if (!take(s)) return true;
      try {
        const e = Math.max(ctx.currentTime + this.lead() + 0.003, when - (s.lat || 0)), gn = s.fadeGain?.gain;
        if (gn) { if (gn.cancelAndHoldAtTime) gn.cancelAndHoldAtTime(e); else { gn.cancelScheduledValues(e); gn.setValueAtTime(gn.value, e); } gn.linearRampToValueAtTime(0, e + X); }
        s.stop(e + X + 0.002); s.onended = () => { try { s.disconnect(); s.fadeGain?.disconnect(); } catch { /* */ } };
      } catch { /* */ }
      return false;
    });
    const fresh = [];
    for (const t of p.tracks) {
      if (ids && !ids.has(t.id)) continue;
      const lat = g.trackLatency(t.id);
      fresh.push(...scheduleClips(ctx, g, p, this.buffers, when, pos, { rate: this.rate, earliest: when - lat, trackFilter: new Set([t.id]) }));
    }
    this.sources = [...fadeOut(this.sources), ...fresh];
    const L = this.loop;
    if (this.nextLoop && L) {
      // the next loop pass was scheduled for the old chains: reschedule these tracks' part of it the same way
      this.nextLoop.sources = this.nextLoop.sources.filter(s => { if (!take(s)) return true; try { s.stop(); s.disconnect(); s.fadeGain?.disconnect(); } catch { /* */ } return false; });
      for (const t of p.tracks) { if (ids && !ids.has(t.id)) continue; const lat = g.trackLatency(t.id); this.nextLoop.sources.push(...scheduleClips(ctx, g, p, this.buffers, this.nextLoop.when, L.start, { rate: this.rate, earliest: Math.max(ctx.currentTime + this.lead() + 0.005, this.nextLoop.when - lat), trackFilter: new Set([t.id]) })); }
    }
    this.resyncs = (this.resyncs || 0) + 1; this.handovers = (this.handovers || 0) + 1;
    this.lastHandover = { when, pos, tracks: ids ? [...ids] : 'all' };
  }
  /** 1.8.0: seconds ahead of currentTime that a live start / fade / stop must be scheduled (follows the output buffer) */
  lead() { return this.ctx ? leadOf(this.ctx) : 0; }
  _latSig() { const sr = this.ctx?.sampleRate || 48000; return (this.project?.tracks || []).map(t => `${t.id}:${Math.round(this.graph.trackLatency(t.id) * sr)}`).join('|'); }
  /** re-schedule every track at the current song position (used after new audio was loaded while playing) */
  _resync() { if (this.playing) this._handover(null); }

  /** load audio buffers for clips + render pattern clips */
  async prepare(project = this.project) {
    const sr = this.ctx.sampleRate;
    // 1.6.9: every buffer plays at the context's sample rate (converted once, windowed sinc) — see audio/rate.js
    const ready = async id => { let b = this.buffers.get(id); if (b && b.sampleRate === sr) return; const raw = this.raw.get(id) || b || await this.loadAudio(id); if (raw) this.buffers.set(id, await atRate(id, raw, sr)); };
    for (const t of project.tracks) if (t.frozen?.audioId) await ready(t.frozen.audioId);
    for (const c of project.clips) {
      if (c.kind === 'audio') {
        await ready(c.audioId);
      } else {
        const inst = project.tracks.find(t => t.id === c.trackId)?.instrument;
        this.buffers.set(c.id, await renderPatternClip(c, project.bpm, sr, inst)); // cached inside renderPatternClip
      }
    }
  }

  async loadAudio(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const rec = await store.getAudio(id); if (!rec) return null;
    const b = new AudioBuffer({ numberOfChannels: rec.channels.length, length: rec.length, sampleRate: rec.sampleRate });
    rec.channels.forEach((ab, i) => b.copyToChannel(new Float32Array(ab), i));
    if (!this.buffers.has(id)) this.buffers.set(id, b);
    this.raw.set(id, b);
    return this.buffers.get(id);
  }
  /** the audio as stored (its own sample rate) — for renders at another rate */
  async rawAudio(id) { if (this.raw.has(id)) return this.raw.get(id); await this.loadAudio(id); return this.raw.get(id) || this.buffers.get(id) || null; }

  cacheBuffer(id, buffer) { this.buffers.set(id, buffer); this.raw.set(id, buffer); }

  get position() { return this.playing ? this.from + Math.max(0, this.ctx.currentTime - this.t0) * this.rate : this.pos; }

  /** loop region of the project, when enabled and valid */
  get loop() { const L = this.project?.loop; return L && L.on && L.end - L.start > 0.05 ? L : null; }

  setRate(r) { r = Math.max(0.5, Math.min(1.5, Math.round(r * 100) / 100)); if (r === this.rate) return; const was = this.playing, at = this.position; if (was) this.stop(); this.rate = r; if (was) this.play(at); this.dispatchEvent(new Event('transport')); }

  /** live key shift (semitones) on the master output via the delay-line pitch shifter worklet */
  setPitch(semis) {
    this.pitch = Math.max(-12, Math.min(12, Math.round(semis)));
    if (!this.graph) return;
    // 1.6.6: the key shift sits after mastering and before the safety limiter (master.out -> pitch -> master.final)
    const ratio = Math.pow(2, this.pitch / 12), out = this.graph.master.out, fin = this.graph.master.final;
    if (this.pitch === 0) { if (this.pitchNode) { try { out.disconnect(this.pitchNode); this.pitchNode.disconnect(); } catch { /* */ } this.pitchNode = null; out.connect(fin); } return; }
    if (!this.pitchNode) {
      this.pitchNode = new AudioWorkletNode(this.ctx, 'lumalab-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ratio } });
      try { out.disconnect(fin); } catch { /* */ }
      out.connect(this.pitchNode).connect(fin);
    } else this.pitchNode.port.postMessage({ ratio });
  }

  async play(from = this.pos, { at } = {}) {
    if (!this.ctx || !this.project) return;
    const gen = ++this._gen;
    if (this.playing) { this.pos = Math.max(0, this.position); this.playing = false; this._stopMetro(); this._stopLoopWatch(); }
    this.stopSources();
    this.starting = true; this.pos = from;
    try {
      await this.resume();
      if (gen !== this._gen) return;
      await this.prepare(); // before sync: frozen tracks switch to their frozen audio once it is loaded
      if (gen !== this._gen) return;
      await this._awaitPre(1200); // 1.8.0: a render that is about to finish is waited for, so playback starts on smooth audio
      if (gen !== this._gen) return;
    } finally { if (gen === this._gen) this.starting = false; }
    from = this.pos; // a seek() while loading moves the start
    this.stopSources();
    this._applyPre(); this.graph.sync(this.project);
    const ld = this.lead(), when = at ?? this.ctx.currentTime + ld + Math.max(0.06, this.graph.maxLatency(this.project) + 0.01); // 1.8.2: + the output buffer, so nothing starts in the past // 1.7.7: pre-roll ≥ the longest track latency, so a clip at the play position starts whole (Tune / FX latency)
    const L = this.loop; if (L && at === undefined && (from >= L.end || from < L.start - 1e-6)) from = L.start;
    this.sources = scheduleClips(this.ctx, this.graph, this.project, this.buffers, when, from, { rate: this.rate, earliest: at ?? this.ctx.currentTime + ld + 0.02 });
    this.graph.syncTempo?.(when, from); // beat-synced effects line up with the song's bars
    this.graph.autoRunning = true; scheduleAutomation(this.ctx, this.graph, this.project, when, from, { rate: this.rate, until: L?.on !== false && L ? L.end : Infinity });
    this.t0 = when; this.from = from; this.playing = true;
    if (this.metronome) this._startMetro();
    this._startLoopWatch();
    this.dispatchEvent(new Event('transport'));
    return when;
  }

  /** 1.6.6 click-free stop: every playing clip fades out over 8 ms before its source stops (no cut mid-waveform) */
  stopSources() {
    const t = this.ctx ? this.ctx.currentTime + this.lead() + 0.003 : 0; // 1.8.2: a fade that starts in the past is an instant cut (click)
    for (const s of this.sources) {
      try { const g = s.fadeGain?.gain; if (g) { if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); } g.linearRampToValueAtTime(0, t + 0.008); s.stop(t + 0.01); } else s.stop(); } catch { try { s.stop(); } catch { /* */ } }
      s.onended = () => { try { s.disconnect(); s.fadeGain?.disconnect(); } catch { /* */ } };
    }
    this.sources = [];
  }

  /** true while playing or while a play() is still loading */
  get busy() { return this.playing || this.starting; }
  /** play/stop toggle that is safe against double taps (a tap while loading cancels the pending start) */
  toggle(from = this.pos) { if (this.busy) { this.stop(); return null; } return this.play(from); }

  stop() {
    this._gen++; this.starting = false;
    if (this.playing) this.pos = Math.max(0, this.position);
    this.playing = false;
    this.stopSources(); this._stopMetro(); this._stopLoopWatch();
    if (this.graph) { this.graph.autoRunning = false; clearAutomation(this.ctx, this.graph, this.project); }
    if (this.ctx && this.project) this._queuePre(120); // 1.8.0: render the tracks you changed while it played, now that it is stopped
    this.dispatchEvent(new Event('transport'));
  }

  seek(t) {
    t = Math.max(0, +t || 0);
    if (this.starting && !this.playing) { this.pos = t; this.dispatchEvent(new Event('transport')); return; } // the pending play() picks it up
    const was = this.playing;
    if (was) this.stop();
    this.pos = t;
    if (was) this.play(this.pos);
    this.dispatchEvent(new Event('transport'));
  }

  /** seamless looping: shortly before the loop end, the loop start is scheduled to begin exactly at the end time */
  _startLoopWatch() {
    this._stopLoopWatch();
    this.loopTimer = setInterval(() => {
      const L = this.loop; if (!this.playing || !L) return;
      const now = this.ctx.currentTime;
      if (this.nextLoop && now >= this.nextLoop.when) {
        for (const s of this.sources) { try { s.disconnect(); s.fadeGain?.disconnect(); } catch { /* */ } }
        this.sources = this.nextLoop.sources; this.t0 = this.nextLoop.when; this.from = L.start; this.nextLoop = null;
        if (this.metronome) this._startMetro();
        this.dispatchEvent(new Event('loop'));
        return;
      }
      const endAt = this.t0 + (L.end - this.from) / this.rate;
      if (!this.nextLoop && this.from < L.end && now > endAt - Math.max(0.2, 2 * this.lead() + 0.1)) {
        // 1.7.7: each source runs its track's latency early, so it ends that much before the loop end is heard
        for (const s of this.sources) { try { const e = endAt - (s.lat || 0); s.fadeGain?.gain.cancelScheduledValues(e - 0.004); s.fadeGain?.gain.setValueAtTime(s.fadeGain.gain.value, e - 0.004); s.fadeGain?.gain.linearRampToValueAtTime(0, e); s.stop(e + 0.001); } catch { /* */ } }
        this.nextLoop = { when: endAt, sources: scheduleClips(this.ctx, this.graph, this.project, this.buffers, endAt, L.start, { rate: this.rate, earliest: now + this.lead() + 0.005 }) };
        scheduleAutomation(this.ctx, this.graph, this.project, endAt, L.start, { rate: this.rate, until: L.end });
        this.graph.syncTempo?.(endAt, L.start);
      }
    }, 25);
  }
  _stopLoopWatch() { clearInterval(this.loopTimer); this.loopTimer = null; if (this.nextLoop) { for (const s of this.nextLoop.sources) { try { s.stop(); s.disconnect(); s.fadeGain?.disconnect(); } catch { /* */ } } this.nextLoop = null; } }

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
      for (const t of metronomeTicks(Math.max(scheduledTo, now), to, p.bpm, p.beatsPerBar, p.beatUnit)) { const L = this.loop; if (L && t.time >= L.end - 1e-6) continue; this.click(this.t0 + (t.time - this.from) / this.rate, t.accent); }
      scheduledTo = to;
    };
    tick(); this.metroTimer = setInterval(tick, 30);
  }
  _stopMetro() { clearInterval(this.metroTimer); this.metroTimer = null; }
}

export const engine = new Engine();
