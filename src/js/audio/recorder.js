// Microphone / USB-mic recorder: device selection (MediaDevices deviceId), input gain, live level + waveform,
// monitoring, count-in, sample-accurate punch-in via the capture worklet, pause/resume, disconnect handling.
import { engine } from './engine.js';
import { setRecordRoute } from './native.js';

export class Recorder extends EventTarget {
  constructor() {
    super();
    this.stream = null; this.source = null; this.gain = null; this.analyser = null; this.capture = null; this.monitor = null;
    this.deviceId = ''; this.channels = 1; this.state = 'idle'; // idle | counting | recording | paused
    this.chunks = []; this.frames = 0; this.peak = 0; this.recStartCtx = 0; this.timelineStart = 0;
    this._onDeviceChange = () => this._checkDevice();
  }

  static async listInputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'audioinput').map(d => ({ deviceId: d.deviceId, label: d.label || 'Microphone', groupId: d.groupId, usb: /usb/i.test(d.label) }));
  }

  get isOpen() { return !!this.stream; }

  async open({ deviceId = '', channels = 1, gain = 1, bluetoothMic = false } = {}) {
    await engine.init(); await engine.resume();
    this.close();
    const constraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: { ideal: channels },
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        latency: { ideal: 0.01 },
      },
    };
    try { this.stream = await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
      else throw e;
    }
    // Android + Bluetooth earbuds: put audio back in media mode so you still hear the song while recording
    this.routeReady = setRecordRoute(bluetoothMic ? 'bluetoothMic' : 'media');
    const track = this.stream.getAudioTracks()[0];
    const settings = track.getSettings?.() || {};
    this.deviceId = settings.deviceId || deviceId; this.deviceLabel = track.label;
    this.channels = Math.min(2, Math.max(1, channels === 2 && (settings.channelCount || 1) >= 2 ? 2 : 1));
    track.onended = () => this._lost();
    const ctx = engine.ctx;
    this.source = ctx.createMediaStreamSource(this.stream);
    this.gain = ctx.createGain(); this.gain.gain.value = gain;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    this.capture = new AudioWorkletNode(ctx, 'lumalab-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: this.channels, channelCountMode: 'explicit', processorOptions: { channels: this.channels } });
    this.capture.port.onmessage = e => this._onCapture(e.data);
    this.monitor = ctx.createGain(); this.monitor.gain.value = 0;
    const sink = ctx.createGain(); sink.gain.value = 0;
    this.source.connect(this.gain);
    this.gain.connect(this.analyser); this.gain.connect(this.capture); this.capture.connect(sink).connect(ctx.destination);
    this.gain.connect(this.monitor);
    this.monitorTarget = null;
    navigator.mediaDevices.addEventListener?.('devicechange', this._onDeviceChange);
    this.dispatchEvent(new CustomEvent('open', { detail: { label: this.deviceLabel, settings } }));
    return settings;
  }

  close() {
    navigator.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    try { this.source?.disconnect(); this.gain?.disconnect(); this.capture?.disconnect(); this.monitor?.disconnect(); } catch { /* */ }
    const had = !!this.stream;
    this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    if (had) setRecordRoute('media');
    this.stream = null; this.source = null; this.capture = null;
  }

  setGain(v) { if (this.gain) this.gain.gain.setTargetAtTime(v, engine.ctx.currentTime, 0.02); }

  /** route the input to a track strip's FX input (monitor through effects) or straight out */
  setMonitoring(on, strip) {
    if (!this.monitor) return;
    try { this.monitor.disconnect(); } catch { /* */ }
    if (on) this.monitor.connect(strip?.input || engine.graph.master.input);
    this.monitor.gain.setTargetAtTime(on ? 1 : 0, engine.ctx.currentTime, 0.02);
  }

  waveform(buf) { this.analyser?.getFloatTimeDomainData(buf); return buf; }

  _onCapture(d) {
    if ('peak' in d) { this.peak = d.peak; if (d.peak >= 0.999) this.clipped = true; return; }
    if (d.data) { this.chunks.push(d.data); this.frames += d.data[0].length; this.dispatchEvent(new CustomEvent('data', { detail: d.data })); }
    if (d.done && d.final && this._resolveStop) { const r = this._resolveStop; this._resolveStop = null; r(); }
  }

  /**
   * Start recording at timeline position `from` (seconds). Plays the rest of the project for overdubbing.
   * @param {{countInBars:number}} o
   */
  async start(from, { countInBars = 0 } = {}) {
    if (!this.capture) throw new Error('Input not open');
    this.chunks = []; this.frames = 0; this.clipped = false; this.timelineStart = from;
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

  /** seconds captured so far */
  get elapsed() { return this.frames / (engine.ctx?.sampleRate || 48000) + (this.state === 'recording' ? 0 : 0); }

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

  /** stop and return {channels: Float32Array[], sampleRate, timelineStart} */
  async stop() {
    clearTimeout(this._countTimer);
    const ctx = engine.ctx;
    if (this.state === 'recording' || this.state === 'counting') {
      const done = new Promise(r => (this._resolveStop = r));
      this.capture.port.postMessage({ cmd: 'stop', at: ctx.currentTime });
      await Promise.race([done, new Promise(r => setTimeout(r, 1500))]);
    }
    engine.stop();
    this.state = 'idle'; this.dispatchEvent(new Event('state'));
    if (!this.frames) return null;
    const chans = [];
    for (let c = 0; c < this.channels; c++) {
      const out = new Float32Array(this.frames); let o = 0;
      for (const ch of this.chunks) { out.set(ch[c] || ch[0], o); o += ch[0].length; }
      chans.push(out);
    }
    this.chunks = [];
    return { channels: chans, sampleRate: ctx.sampleRate, timelineStart: this.timelineStart };
  }

  async _checkDevice() {
    const list = await Recorder.listInputs();
    this.dispatchEvent(new CustomEvent('devices', { detail: list }));
    if (this.deviceId && this.deviceId !== 'default' && !list.some(d => d.deviceId === this.deviceId)) this._lost();
  }

  _lost() {
    if (!this.stream) return;
    this.dispatchEvent(new CustomEvent('lost', { detail: { wasRecording: this.state === 'recording' || this.state === 'paused' } }));
  }
}

export const recorder = new Recorder();
