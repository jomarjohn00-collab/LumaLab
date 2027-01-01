// Microphone / USB-mic recorder: device selection (MediaDevices deviceId), input gain, live level + waveform,
// monitoring, count-in, sample-accurate punch-in via the capture worklet, pause/resume, disconnect handling.
// 1.6.5 recording-engine work (crackling / popping):
//  * one input stream at a time (concurrent open() calls are serialised), always closed before reopening
//  * the mic is asked for the engine's sample rate (no resampling when the device allows it) and the real rate,
//    channel count and latency are read back and shown in Diagnostics
//  * recording starts only after the mic and the Android audio route have settled (a route switch right at the start
//    of a take produced pops on some phones)
//  * capture chunks are recycled back to the worklet (no allocation on the audio thread) and checked for continuity
//  * clipping / dropouts / clicks are measured in the worklet (dsp/recdiag.js) without touching the audio
//  * optional peak protection (labelled, off by default), browser noise suppression / echo cancellation / AGC are
//    user choices (off by default for music), monitoring has a volume and a Direct (dry, lowest latency) mode
//  * the take is written to IndexedDB every few seconds so an interrupted recording can be recovered
// 1.7.3 live monitoring (Android: "monitoring on, but I hear nothing"):
//  * the monitor no longer goes through the track strip (a muted track, another soloed track or the strip's own
//    mute/solo gate silenced it) nor through the mastering stage (look-ahead latency). It has its own path:
//    mic -> monitor volume -> [a private copy of the track's effect chain = the voice preset] -> master.final
//    (after mastering, before the -0.3 dBFS safety limiter, so a loud voice can't hurt your ears) -> output
//  * the chain follows effect / preset changes while you listen, and re-attaches when the mixer graph is rebuilt
import { engine } from './engine.js';
import { buildChain, disposeChain, when as whenOf } from './effects.js';
import { fxSignature } from './graph.js';
import { setRecordRoute } from './native.js';
import { store } from '../store/db.js';

const SETTLE_MS = 400;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class Recorder extends EventTarget {
  constructor() {
    super();
    this.stream = null; this.source = null; this.gain = null; this.analyser = null; this.capture = null; this.monitor = null; this.protect = null;
    this.deviceId = ''; this.channels = 1; this.state = 'idle'; // idle | counting | recording | paused
    this.chunks = []; this.frames = 0; this.peak = 0; this.recStartCtx = 0; this.timelineStart = 0;
    this.info = {}; this.stats = this._freshStats(); this.disconnects = 0; this.monitorMode = 'fx'; this.monitorVolume = 0.8;
    this._opening = null; this._persist = Promise.resolve(); this._pending = []; this._pendingFrames = 0; this._onDeviceChange = () => this._checkDevice();
    engine.addEventListener?.('graph', () => this.reattachMonitor());
  }
  _freshStats() { return { clipped: 0, dropouts: 0, clicks: 0, allocs: 0, gaps: 0, maxLagMs: 0, peakHold: 0, peakL: 0, peakR: 0 }; }

  static async listInputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'audioinput').map(d => ({ deviceId: d.deviceId, label: d.label || 'Microphone', groupId: d.groupId, usb: /usb/i.test(d.label) }));
  }

  get isOpen() { return !!this.stream; }

  /** serialised: a second call waits for the first, so two streams are never opened at once */
  open(opts = {}) { this.lastOpenOpts = opts; const run = () => this._open(opts); this._opening = (this._opening || Promise.resolve()).then(run, run); return this._opening; }

  async _open({ deviceId = '', channels = 1, gain = 1, bluetoothMic = false, processing = {}, peakProtect = false } = {}) {
    await engine.init(); await engine.resume();
    this.close();
    const ctx = engine.ctx;
    const proc = { echoCancellation: !!processing.echoCancellation, noiseSuppression: !!processing.noiseSuppression, autoGainControl: !!processing.autoGainControl };
    const constraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: { ideal: channels },
        sampleRate: { ideal: ctx.sampleRate },   // avoid a resampler between mic and engine when the device supports it
        sampleSize: { ideal: 24 },
        ...proc,
        latency: { ideal: 0.01 },
      },
    };
    try { this.stream = await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { ...proc } }); }
      else throw e;
    }
    // Android + Bluetooth earbuds: put audio back in media mode so you still hear the song while recording
    this.routeReady = setRecordRoute(bluetoothMic ? 'bluetoothMic' : 'media');
    const track = this.stream.getAudioTracks()[0];
    const settings = track.getSettings?.() || {};
    this.track = track;
    this.deviceId = settings.deviceId || deviceId; this.deviceLabel = track.label;
    this.channels = Math.min(2, Math.max(1, channels === 2 && (settings.channelCount || 1) >= 2 ? 2 : 1));
    this.info = {
      label: track.label, deviceId: this.deviceId, usb: /usb/i.test(track.label || ''), inputRate: settings.sampleRate || null, contextRate: ctx.sampleRate,
      channelCount: settings.channelCount || null, recordChannels: this.channels, latency: typeof settings.latency === 'number' ? settings.latency : null,
      processing: { echoCancellation: settings.echoCancellation ?? proc.echoCancellation, noiseSuppression: settings.noiseSuppression ?? proc.noiseSuppression, autoGainControl: settings.autoGainControl ?? proc.autoGainControl },
      peakProtect: !!peakProtect,
    };
    this.info.resampling = !!(this.info.inputRate && this.info.inputRate !== ctx.sampleRate);
    this._settings = { sampleRate: settings.sampleRate, channelCount: settings.channelCount };
    track.onended = () => this._lost();
    this.source = ctx.createMediaStreamSource(this.stream);
    this.gain = ctx.createGain(); this.gain.gain.value = gain;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    this.capture = new AudioWorkletNode(ctx, 'lumalab-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: this.channels, channelCountMode: 'explicit', processorOptions: { channels: this.channels } });
    this.capture.port.onmessage = e => this._onCapture(e.data);
    this.monitor = ctx.createGain(); this.monitor.gain.value = 0;
    this.monOut = ctx.createGain(); this.monChain = null; this.monSig = '';
    const sink = ctx.createGain(); sink.gain.value = 0;
    this.source.connect(this.gain);
    let pre = this.gain;
    if (peakProtect) { // optional, labelled: a fast limiter just under 0 dBFS before the recorder (changes the take only when it would clip)
      const c = ctx.createDynamicsCompressor(); c.threshold.value = -2; c.knee.value = 0; c.ratio.value = 20; c.attack.value = 0.001; c.release.value = 0.08;
      this.gain.connect(c); pre = c; this.protect = c;
    }
    pre.connect(this.analyser); pre.connect(this.capture); this.capture.connect(sink).connect(ctx.destination);
    pre.connect(this.monitor);
    this.monitorTarget = null;
    navigator.mediaDevices.addEventListener?.('devicechange', this._onDeviceChange);
    await Promise.race([this.routeReady, sleep(800)]).catch(() => { });
    this.openedAt = performance.now();
    this.stats = this._freshStats();
    this.dispatchEvent(new CustomEvent('open', { detail: { label: this.deviceLabel, settings } }));
    return settings;
  }

  close() {
    navigator.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    try { this.source?.disconnect(); this.gain?.disconnect(); this.protect?.disconnect(); this.capture?.disconnect(); this.monitor?.disconnect(); this.monOut?.disconnect(); } catch { /* */ }
    try { disposeChain(this.monChain); } catch { /* */ }
    this.monChain = null; this.monSig = ''; this.monOut = null; this.monitoring = false;
    if (this.capture) this.capture.port.onmessage = null;
    const had = !!this.stream;
    this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    if (had) setRecordRoute('media');
    this.stream = null; this.source = null; this.capture = null; this.protect = null; this.track = null;
  }

  setGain(v) { if (this.gain) this.gain.gain.setTargetAtTime(v, whenOf(engine.ctx), 0.02); }

  /**
   * Live monitoring. mode 'fx': through a private copy of the track's effects (its voice preset) · 'direct': dry,
   * lowest latency. Both end at master.final (post-mastering, pre safety limiter) — never through the track strip, so
   * mute / solo can't silence it. Volume is capped at 100 % to protect your ears.
   * @param {boolean} on
   * @param {object} [strip]  the track strip (kept for latency info / older callers)
   * @param {{mode?:string, volume?:number, fx?:object[]}} [o]  fx: the track's effect list for mode 'fx'
   */
  setMonitoring(on, strip, { mode = this.monitorMode, volume = this.monitorVolume, fx } = {}) {
    if (!this.monitor) return;
    const ctx = engine.ctx;
    this.monitorMode = mode; this.monitorVolume = Math.max(0, Math.min(1, volume)); this.monitoring = !!on;
    this.monitorStrip = strip || null;
    if (fx !== undefined) this.monFx = fx || [];
    if (!this.monOut) { this.monOut = ctx.createGain(); }
    try { this.monOut.disconnect(); } catch { /* */ }
    this.monOut.connect(engine.graph?.master?.final || ctx.destination);
    this._routeMonitor(mode === 'fx' ? (this.monFx || []) : []);
    const t0 = whenOf(ctx); // 1.8.2: a ramp that starts in the past jumps (a click when monitoring turns on / off)
    this.monitor.gain.cancelScheduledValues(t0);
    this.monitor.gain.setTargetAtTime(on ? this.monitorVolume : 0, t0, 0.02);
  }
  /** (re)build the monitor path for an effect list; cheap when the chain's structure didn't change */
  _routeMonitor(fx) {
    const ctx = engine.ctx, list = (fx || []).filter(f => f && f.enabled !== false), sig = fxSignature(list);
    if (this.monChain && sig === this.monSig) { // same structure: update parameters in place
      for (const f of list) { const inst = this.monChain.instances?.find(x => x.id === f.id); try { inst?.update?.({ ...f.params }, f); } catch { /* */ } }
      return;
    }
    try { this.monitor.disconnect(); } catch { /* */ }
    try { disposeChain(this.monChain); } catch { /* */ }
    this.monChain = null; this.monSig = sig;
    if (list.length) {
      try { this.monChain = buildChain(ctx, list, this.monitor, this.monOut); return; }
      catch (e) { console.warn('monitor chain', e); this.monChain = null; }
    }
    this.monitor.connect(this.monOut);
  }
  /** the monitored track's effects changed (preset picked, effect edited) */
  updateMonitorFx(fx) { this.monFx = fx || []; if (this.monitoring && this.monitor && this.monitorMode === 'fx') this._routeMonitor(this.monFx); }
  /** the mixer graph was rebuilt (another project): re-attach the monitor output */
  reattachMonitor() { if (!this.monOut || !engine.ctx) return; try { this.monOut.disconnect(); } catch { /* */ } try { this.monOut.connect(engine.graph?.master?.final || engine.ctx.destination); } catch { /* */ } }
  setMonitorVolume(v) { this.monitorVolume = Math.max(0, Math.min(1, v)); if (this.monitoring && this.monitor) this.monitor.gain.setTargetAtTime(this.monitorVolume, whenOf(engine.ctx), 0.02); }

  /** estimated time from voice to ear while monitoring (ms), from what the platform reports */
  monitorLatencyMs() {
    const ctx = engine.ctx; if (!ctx) return null;
    const fx = this.monitorMode === 'fx' ? (this.monChain?.latency || 0) : 0;
    return Math.round(((this.info.latency || 0) + (ctx.baseLatency || 0) + (ctx.outputLatency || 0) + fx) * 1000);
  }

  waveform(buf) { this.analyser?.getFloatTimeDomainData(buf); return buf; }
  spectrum(buf) { this.analyser?.getFloatFrequencyData(buf); return buf; }

  /** browser-reported input frame counters (Chrome: MediaStreamTrack.stats), when available */
  trackStats() { try { const s = this.track?.stats; if (!s) return null; const total = s.totalFrames ?? null, delivered = s.deliveredFrames ?? null; return total != null && delivered != null ? { totalFrames: total, deliveredFrames: delivered, droppedFrames: Math.max(0, total - delivered) } : null; } catch { return null; } }

  _onCapture(d) {
    if ('peak' in d) {
      this.peak = d.peak; const st = this.stats;
      st.peakL = d.peakL; st.peakR = d.peakR; if (d.peak > st.peakHold) st.peakHold = d.peak;
      st.clipped = d.clipped; st.dropouts = d.dropouts; st.clicks = d.clicks; st.allocs = d.allocs;
      if (d.clipped > 0) this.clipped = true; else if (d.peak >= 0.999) this.clipped = true;
      return;
    }
    if (d.data) {
      const n = d.n ?? d.data[0].length, sr = d.sr || engine.ctx.sampleRate;
      const copy = d.data.map(ch => ch.slice(0, n));
      this.capture?.port.postMessage({ recycle: [d.data] }, d.data.map(x => x.buffer)); // hand the buffers back (no GC on the audio thread)
      if (this._expect != null && d.start !== this._expect) this.stats.gaps++;            // continuity: every sample accounted for
      this._expect = d.start + n;
      const lagMs = (engine.ctx.currentTime * sr - (d.start + n)) / sr * 1000; if (lagMs > this.stats.maxLagMs) this.stats.maxLagMs = lagMs;
      this.chunks.push(copy); this.frames += n; this._pending.push(copy); this._pendingFrames += n;
      if (this._pendingFrames >= sr * 5) this._persistPending();
      this.dispatchEvent(new CustomEvent('data', { detail: copy }));
    }
    if (d.done) { this._expect = null; if (d.final && this._resolveStop) { const r = this._resolveStop; this._resolveStop = null; r(); } }
  }

  /** crash safety: append the newest audio of this take to IndexedDB (in the background, writes never overlap) */
  _persistPending() {
    if (!this._pending.length || !this.takeId) return;
    const chunks = this._pending, frames = this._pendingFrames, seq = this._seq++, take = this.takeId, meta = this.takeMeta, ch = this.channels, sr = engine.ctx.sampleRate;
    this._pending = []; this._pendingFrames = 0;
    this._persist = this._persist.then(async () => {
      const chans = Array.from({ length: ch }, (_, c) => { const out = new Float32Array(frames); let o = 0; for (const x of chunks) { out.set(x[c] || x[0], o); o += x[0].length; } return out.buffer; });
      try { await store.putTakeChunk({ key: `${take}:${String(seq).padStart(5, '0')}`, take, seq, sr, frames, channels: chans, meta, time: Date.now() }); } catch (e) { console.warn('take backup failed', e); }
    });
  }

  /**
   * Start recording at timeline position `from` (seconds). Plays the rest of the project for overdubbing.
   * @param {{countInBars:number, meta?:object}} o
   */
  async start(from, { countInBars = 0, meta = {} } = {}) {
    if (!this.capture) throw new Error('Input not open');
    const wait = SETTLE_MS - (performance.now() - (this.openedAt || 0)); if (wait > 0) await sleep(wait); // let the mic + route settle
    this.chunks = []; this.frames = 0; this.clipped = false; this.timelineStart = from; this._expect = null;
    this.stats = this._freshStats(); this.capture.port.postMessage({ cmd: 'resetStats' });
    this.takeId = `take_${Date.now().toString(36)}`; this.takeMeta = { ...meta, timelineStart: from, channels: this.channels, started: Date.now() }; this._seq = 0; this._pending = []; this._pendingFrames = 0;
    const ctx = engine.ctx, p = engine.project;
    const bar = (60 / p.bpm) * (4 / p.beatUnit) * p.beatsPerBar;
    const startAt = ctx.currentTime + 0.15 + countInBars * bar;
    if (countInBars) engine.countIn(startAt, countInBars);
    this.state = countInBars ? 'counting' : 'recording';
    this.recStartCtx = startAt;
    this.capture.port.postMessage({ cmd: 'start', at: startAt });
    await engine.play(from, { at: startAt });
    if (countInBars) this._countTimer = setTimeout(() => { if (this.state === 'counting') { this.state = 'recording'; this.dispatchEvent(new Event('state')); } }, (startAt - ctx.currentTime) * 1000);
    this.dispatchEvent(new Event('state'));
    return startAt;
  }

  /**
   * 1.8.5 latency calibration: play `probe` (AudioBuffer) through the speaker and capture the microphone from the very
   * same context time, through the same capture path a take uses — so the delay found in the capture is exactly the
   * delay a take has. Nothing is saved (no take, no crash backup). Returns the mono capture (Float32Array).
   */
  async probe(probe, { tail = 0.9, gain = 1 } = {}) {
    if (!this.capture) throw new Error('Input not open');
    if (this.state !== 'idle') throw new Error('Busy recording');
    const wait = SETTLE_MS - (performance.now() - (this.openedAt || 0)); if (wait > 0) await sleep(wait);
    const ctx = engine.ctx, keepTake = this.takeId; this.takeId = null; this.chunks = []; this.frames = 0; this._expect = null; this._pending = []; this._pendingFrames = 0;
    const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = probe; g.gain.value = gain; src.connect(g).connect(ctx.destination);
    const at = ctx.currentTime + Math.max(0.15, (ctx.baseLatency || 0) + 0.05);
    this.state = 'probing';
    try {
      this.capture.port.postMessage({ cmd: 'start', at }); src.start(at);
      await sleep((probe.duration + tail + (at - ctx.currentTime)) * 1000);
      const done = new Promise(r => (this._resolveStop = r));
      this.capture.port.postMessage({ cmd: 'stop', at: ctx.currentTime });
      await Promise.race([done, sleep(1500)]);
    } finally { try { src.stop(); src.disconnect(); g.disconnect(); } catch { /* */ } this.state = 'idle'; this.takeId = keepTake; }
    const out = new Float32Array(this.frames); let o = 0; for (const ch of this.chunks) { out.set(ch[0], o); o += ch[0].length; }
    this.chunks = []; this.frames = 0; this._pending = []; this._pendingFrames = 0;
    return out;
  }

  /** seconds captured so far */
  get elapsed() { return this.frames / (engine.ctx?.sampleRate || 48000); }

  pause() {
    if (this.state !== 'recording') return;
    const at = engine.ctx.currentTime;
    this.capture.port.postMessage({ cmd: 'pause', at });
    this.pausedPos = engine.position;
    engine.stop();
    this.state = 'paused'; this.dispatchEvent(new Event('state'));
  }

  async resume() {
    if (this.state !== 'paused') return;
    const at = engine.ctx.currentTime + 0.1;
    this.capture.port.postMessage({ cmd: 'start', at });
    await engine.play(this.timelineStart + this.frames / engine.ctx.sampleRate, { at });
    this.state = 'recording'; this.dispatchEvent(new Event('state'));
  }

  /** stop and return {channels: Float32Array[], sampleRate, timelineStart, takeId, stats} */
  async stop() {
    clearTimeout(this._countTimer);
    const ctx = engine.ctx;
    if (this.state === 'recording' || this.state === 'counting' || this.state === 'paused') {
      if (this.state !== 'paused') {
        const done = new Promise(r => (this._resolveStop = r));
        this.capture?.port.postMessage({ cmd: 'stop', at: ctx.currentTime });
        await Promise.race([done, sleep(1500)]);
      }
    }
    engine.stop();
    this.state = 'idle'; this.dispatchEvent(new Event('state'));
    if (!this.frames) { if (this.takeId) store.clearTake(this.takeId).catch(() => { }); return null; }
    const chans = [];
    for (let c = 0; c < this.channels; c++) {
      const out = new Float32Array(this.frames); let o = 0;
      for (const ch of this.chunks) { out.set(ch[c] || ch[0], o); o += ch[0].length; }
      chans.push(out);
    }
    this.chunks = []; this._pending = []; this._pendingFrames = 0;
    return { channels: chans, sampleRate: ctx.sampleRate, timelineStart: this.timelineStart, takeId: this.takeId, stats: { ...this.stats } };
  }

  /** the take was saved into the project: drop its crash backup */
  async discardBackup(takeId = this.takeId) { await this._persist; if (takeId) await store.clearTake(takeId).catch(() => { }); }

  async _checkDevice() {
    const list = await Recorder.listInputs();
    this.dispatchEvent(new CustomEvent('devices', { detail: list }));
    const s = this.track?.getSettings?.();
    if (s && this._settings && (s.sampleRate !== this._settings.sampleRate || s.channelCount !== this._settings.channelCount)) { this.deviceChanged = true; this.dispatchEvent(new CustomEvent('changed', { detail: s })); }
    if (this.deviceId && this.deviceId !== 'default' && !list.some(d => d.deviceId === this.deviceId)) this._lost();
  }

  _lost() {
    if (!this.stream) return;
    this.disconnects++; this.deviceChanged = true;
    this.dispatchEvent(new CustomEvent('lost', { detail: { wasRecording: this.state === 'recording' || this.state === 'paused' } }));
  }
}

/** rebuild unfinished takes from their IndexedDB backup: [{take, meta, sampleRate, channels: Float32Array[], seconds}] */
export async function recoverableTakes() {
  const all = (await store.listTakeChunks()) || [], by = new Map();
  for (const r of all) { if (!by.has(r.take)) by.set(r.take, []); by.get(r.take).push(r); }
  const out = [];
  for (const [take, parts] of by) {
    parts.sort((a, b) => a.seq - b.seq);
    const frames = parts.reduce((a, p) => a + p.frames, 0), ch = parts[0].channels.length, sr = parts[0].sr;
    const channels = Array.from({ length: ch }, (_, c) => { const o = new Float32Array(frames); let k = 0; for (const p of parts) { o.set(new Float32Array(p.channels[c]), k); k += p.frames; } return o; });
    out.push({ take, meta: parts[0].meta || {}, sampleRate: sr, channels, seconds: frames / sr, time: parts[parts.length - 1].time });
  }
  return out;
}

export const recorder = new Recorder();
if (typeof window !== 'undefined') window.__lumalabRecording = () => recorder.state !== 'idle';
