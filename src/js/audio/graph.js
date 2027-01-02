// Mixer graph shared by live playback and offline rendering (1.6.6 signal flow):
//   clip sources -> strip.input -> [track FX chain | frozen: no FX] -> volume -> pan -> mute/solo -> (meters) -> master.input
//   master.input -> [master FX chain] -> master fader -> [MASTERING stage | latency-matched dry path] -> out
//   out -> (live key shift) -> final -> SAFETY brickwall limiter (-0.3 dBFS) -> destination
// Track FX, master FX and mastering are three independent stages: any combination can be on at the same time.
import { buildChain, disposeChain, when, ensureWorklets } from './effects.js';
import { audibleTrackIds } from '../model/project.js';
import { customSignature, fxTailSeconds } from '../model/custom-fx.js';
import { buildMastering } from './mastering.js';
import { trackChain, tuneBlend } from '../model/tune.js';

const EFFECT_SYNC = new Set(['glitch', 'stutter', 'tapestop']);
const fxSignature = fx => JSON.stringify((fx || []).map(f => [f.id, f.type, f.enabled, f.type === 'pitch' ? f.params.mode : 0, f.type === 'phaser' ? f.params.stages : 0, f.type === 'custom' ? customSignature(f.custom || { slots: [] }) : 0]));
/** 1.6.5: crossfade time for chain rebuilds (bypass, add, remove, reorder) — short enough to feel instant, long enough not to click */
export const XFADE = 0.012;
/** 1.6.6: the safety limiter's ceiling — nothing that leaves LumaLab goes over this (sample peak) */
export const SAFETY_CEILING_DB = -0.3;
export const safetyLatency = sr => (Math.max(4, Math.round(sr * 0.001)) + 4) / sr; // + the true-peak detector (1.8.5)
export { fxSignature };

/** 1.7.0 ducking amount 0..1 -> sidechain compressor settings (deeper and faster to react as the amount rises) */
export const duckParams = d => { const a = Math.max(0, Math.min(1, d?.amount ?? 0.6)); return { threshold: -36 - a * 6, ratio: 2 + a * 14, attack: 6, release: 260 - a * 80 }; };

export class MixGraph {
  /**
   * @param {object} o
   * @param {boolean} [o.limiter=true]   safety brickwall at the very end
   * @param {'live'|'pre'|'off'} [o.mastering='live']  'live' = full mastering stage (makeup + limiter) when the project
   *   has mastering on; 'pre' = EQ/compression/width only (exports finish loudness + true peak on the whole song); 'off' = never
   * @param {Map} [o.buffers] decoded buffers (frozen tracks play their frozen audio only when it is loaded)
   */
  constructor(ctx, { meters = true, destination, smooth, limiter = true, mastering = 'live', buffers } = {}) {
    this.ctx = ctx; this.meters = meters; this.strips = new Map(); this.buffers = buffers || null;
    // smooth: crossfade chain rebuilds and let removed effects ring out (live playback). Offline renders build once.
    this.smooth = smooth ?? (typeof AudioContext !== 'undefined' && ctx instanceof AudioContext);
    this.masteringMode = mastering; this.masterBypass = false;
    const m = this.master = {};
    m.input = ctx.createGain(); m.post = ctx.createGain(); m.volume = ctx.createGain();
    this._blendNodes(m); this._newChain(m, []); m.sig = fxSignature([]);
    // mastering stage: wet = mastering chain, dry = delayed by the same latency, so switching is a seamless crossfade
    m.out = ctx.createGain(); m.final = ctx.createGain(); m.mLatency = 0;
    m.post.connect(m.volume);
    if (mastering !== 'off') {
      m.mst = buildMastering(ctx, { preset: 'Universal', intensity: 50, ceilingDb: -1, gainDb: 0 }, { limiter: mastering === 'live', makeup: mastering === 'live' });
      m.mWet = ctx.createGain(); m.mDry = ctx.createGain(); m.mDelay = ctx.createDelay(0.1);
      m.mWet.gain.value = 0; m.mLatency = m.mst.latency; m.mDelay.delayTime.value = m.mLatency;
      m.volume.connect(m.mst.input); m.mst.output.connect(m.mWet).connect(m.out);
      m.volume.connect(m.mDelay).connect(m.mDry).connect(m.out);
      m.mOn = false;
    } else m.volume.connect(m.out);
    m.out.connect(m.final);
    if (limiter) {
      m.safety = new AudioWorkletNode(ctx, 'lumalab-fx', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { kind: 'brickwall', params: { ceilingDb: SAFETY_CEILING_DB, releaseMs: 60, lookaheadMs: 1 } } });
      m.final.connect(m.safety).connect(destination || ctx.destination); m.mLatency += safetyLatency(ctx.sampleRate);
    } else m.final.connect(destination || ctx.destination);
    const tap = m.safety || m.final;
    if (meters) { this._attachMeters(m, tap); this._attachLoudness(m, tap); }
  }

  /** a MixGraph needs the LumaLab worklets in its context (effects, limiters) */
  static async create(ctx, o) { await ensureWorklets(ctx); return new MixGraph(ctx, o); }

  /** is this track playing its frozen audio (frozen and the frozen buffer is loaded)? */
  isFrozen(t) { return !!(this.pre?.has(t?.id) || (t?.frozen?.audioId && this.buffers?.has(t.frozen.audioId))); }
  /** 1.7.4: the audio a frozen track plays — its own frozen audio, or the engine's pre-rendered FX audio ("Smooth FX playback") */
  frozenAudio(t) { return this.pre?.get(t.id) || t.frozen?.audioId; }

  /** 1.6.5 live loudness: K-weighting (BS.1770 shelf + high-pass) -> ~370 ms analysers = momentary loudness */
  _attachLoudness(obj, node) {
    const ctx = this.ctx, shelf = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(), sp = ctx.createChannelSplitter(2);
    shelf.type = 'highshelf'; shelf.frequency.value = 1681; shelf.gain.value = 4; hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.5;
    node.connect(shelf).connect(hp).connect(sp);
    obj.kL = ctx.createAnalyser(); obj.kR = ctx.createAnalyser(); obj.kL.fftSize = obj.kR.fftSize = 16384;
    sp.connect(obj.kL, 0); sp.connect(obj.kR, 1); obj.kBuf = new Float32Array(16384);
  }
  /** momentary loudness in LUFS (−∞ when silent), or null without a loudness tap */
  readLoudness(obj = this.master) {
    if (!obj?.kL) return null;
    let sum = 0;
    for (const an of [obj.kL, obj.kR]) { an.getFloatTimeDomainData(obj.kBuf); let e = 0; for (let i = 0; i < obj.kBuf.length; i++) e += obj.kBuf[i] * obj.kBuf[i]; sum += e / obj.kBuf.length; }
    return sum > 1e-10 ? -0.691 + 10 * Math.log10(sum) : -Infinity;
  }

  /** chain Blend (wet/dry): input -> [chain] -> wet -> post, and input -> latency-matched delay -> dry -> post */
  _blendNodes(obj) {
    const ctx = this.ctx;
    obj.wet = ctx.createGain(); obj.dry = ctx.createGain(); obj.dryDelay = ctx.createGain(); /* 1.8.2: a plain sum point — each chain brings its own delay */ obj.dry.gain.value = 0;
    // 1.7.8: the dry side is fed by each chain (see _newChain) — after Tune, so Blend never mixes the untuned voice back in
    obj.wet.connect(obj.post); obj.dryDelay.connect(obj.dry).connect(obj.post);
  }

  _attachMeters(obj, node) {
    const sp = this.ctx.createChannelSplitter(2);
    obj.anL = this.ctx.createAnalyser(); obj.anR = this.ctx.createAnalyser();
    obj.anL.fftSize = obj.anR.fftSize = 512;
    node.connect(sp); sp.connect(obj.anL, 0); sp.connect(obj.anR, 1);
    obj.meterBuf = new Float32Array(512); obj.clip = false; obj.hold = 0;
  }

  /** peak (linear) of the last ~10 ms on each side */
  readMeter(obj) {
    if (!obj?.anL) return [0, 0];
    const out = [];
    for (const an of [obj.anL, obj.anR]) {
      an.getFloatTimeDomainData(obj.meterBuf);
      let p = 0; for (let i = 0; i < obj.meterBuf.length; i++) { const a = Math.abs(obj.meterBuf[i]); if (a > p) p = a; }
      out.push(p);
    }
    if (out[0] >= 1 || out[1] >= 1) obj.clip = true;
    return out;
  }

  strip(trackId) { return this.strips.get(trackId); }

  _createStrip(track) {
    const ctx = this.ctx, s = { id: track.id };
    s.input = ctx.createGain(); s.post = ctx.createGain(); s.volume = ctx.createGain(); s.pan = ctx.createStereoPanner(); s.mute = ctx.createGain();
    // 1.7.0: post -> direct -> volume; a ducker (sidechain worklet keyed by another track) is crossfaded in beside `direct`
    s.direct = ctx.createGain(); s.post.connect(s.direct).connect(s.volume); s.volume.connect(s.pan).connect(s.mute).connect(this.master.input);
    // 1.8.5 consistent level: the pan stage always gets stereo. A StereoPannerNode lowers a MONO input by 3 dB at centre
    // (equal-power law) but passes stereo unchanged, so a mono take played 3 dB quieter than it was recorded and
    // monitored, and any effect with a mono output (AutoPitch / Pitch Shift worklets) dropped a stereo track by 3 dB
    // while reverbs / wideners (stereo out) did not — switching presets jumped in level. Up-mixing here (mono → the same
    // signal left and right) makes every source and every chain reach the panner the same way.
    s.volume.channelCount = 2; s.volume.channelCountMode = 'explicit'; s.volume.channelInterpretation = 'speakers';
    if (this.meters) this._attachMeters(s, s.mute);
    const fx = this.isFrozen(track) ? [] : trackChain(track); s.tuneBlend = tuneBlend(track.tune); this._blendNodes(s); this._newChain(s, fx); s.sig = fxSignature(fx);
    this.strips.set(track.id, s);
    return s;
  }

  /** every chain hangs off its own input gate: obj.input -> gate -> [effects] -> obj.wet */
  _newChain(obj, fx) {
    // 1.8.4 (speed-up + crack root cause): clip sources no longer enter through obj.input (shared by every chain), they
    // connect straight to the chain they were scheduled for (chain.head). Before, a chain swap while playing crossfaded
    // the INPUT from the old chain to the new one at one instant: audio already inside the old chain came out with the
    // old latency and everything after it with the new latency, so adding a 55 ms Tune or a look-ahead compressor left a
    // hole (silence, then a hard restart = crack) and removing one overlapped two song positions (the "sped up" jump),
    // before the engine's re-schedule jumped again. Now old sources finish in the old chain, new sources start in the new
    // chain exactly one latency earlier, and the engine crossfades the two where their OUTPUTS line up (engine._handover).
    // obj.input (live monitor, instrument notes, drum hits) still crossfades through the gates.
    const gate = this.ctx.createGain(), head = this.ctx.createGain(); obj.input.connect(gate).connect(head);
    // 1.7.8: Tune is not part of the FX Blend. gate -> [Tune] -> mid -> [FX] -> wet, and mid -> dry delay (latency of the
    // FX part only), so turning Blend down mixes the TUNED dry voice with the effects — never the untuned recording.
    const { tunePart, fxPart } = splitTune(fx);
    const mid = this.ctx.createGain();
    // 1.8.3 Vocal Styles Blend: gate -> [Tune] -> tw -> mid, and — only while Blend < 100 % — gate -> latency-matched
    // tdd -> td -> mid (the dry voice). At 100 % there is no dry tap at all (exactly the 1.8.2 graph); crossing 100 % is a
    // crossfaded rebuild, moves below it are smoothed gain changes.
    let a, tw = null, td = null, tdd = null;
    if (tunePart.some(f => f.enabled)) {
      tw = this.ctx.createGain(); td = this.ctx.createGain(); const bl = obj.tuneBlend ?? 1; tw.gain.value = bl; td.gain.value = 1 - bl;
      a = buildChain(this.ctx, tunePart, head, tw); tw.connect(mid);
      if (bl < 1) { tdd = this.ctx.createDelay(1); tdd.delayTime.value = a.latency; head.connect(tdd).connect(td).connect(mid); }
    } else a = buildChain(this.ctx, tunePart, head, mid);
    const b = buildChain(this.ctx, fxPart, mid, obj.wet);
    // 1.8.2 (crackle root cause): each chain has its OWN latency-matched dry delay (mid -> dd -> obj.dryDelay, now a
    // plain sum point). Before, a rebuild during playback set the shared dryDelay.delayTime to the new latency in one step —
    // a jump in a delay line playing audio is a discontinuity (a click whenever Blend < 100 %). Now the old chain's dry
    // part fades out with its gate and the new one fades in with its own delay, like the wet side.
    const dd = this.ctx.createDelay(1); dd.delayTime.value = b.latency;
    mid.connect(dd).connect(obj.dryDelay);
    obj.chain = { instances: [...a.instances, ...b.instances], latency: a.latency + b.latency, fxLatency: b.latency, gate, head, mid, dd, tw, td, tdd, fx };
    return obj.chain;
  }

  /**
   * Structural change (bypass toggle, effect added / removed / reordered, routing change). 1.6.5: instead of tearing the
   * old chain down mid-waveform (a click), the new chain is built beside it and the INPUTS crossfade over ~12 ms; the
   * old chain keeps running until its reverb / delay tails have rung out, then it is disposed.
   */
  _rebuild(obj, fx) {
    const old = obj.chain, ctx = this.ctx;
    this.rebuilt?.add(obj === this.master ? 'master' : obj.id); // 1.8.4: the engine hands this strip's sources over
    if (!this.smooth || !old?.gate) {
      disposeChain(old); try { old?.gate?.disconnect(); old?.head?.disconnect(); old?.mid?.disconnect(); old?.dd?.disconnect(); old?.tw?.disconnect(); old?.tdd?.disconnect(); old?.td?.disconnect(); obj.input.disconnect(old?.gate); } catch { /* */ }
      this._newChain(obj, fx); obj.sig = fxSignature(fx); return;
    }
    const t = Math.max(when(ctx), this.rebuildAt || 0), nu = this._newChain(obj, fx); // 1.8.0: a pre-render → live swap switches after its sources have faded
    nu.gate.gain.setValueAtTime(0, t); nu.gate.gain.linearRampToValueAtTime(1, t + XFADE);
    old.gate.gain.cancelScheduledValues(t); old.gate.gain.setValueAtTime(old.gate.gain.value, t); old.gate.gain.linearRampToValueAtTime(0, t + XFADE);
    obj.sig = fxSignature(fx); // the dry delay belongs to each chain (no delay-time jump)
    // 1.8.4: the old chain keeps playing its own sources until the engine's hand-over point (up to lead + the longest
    // latency ahead), so it is kept at least `retireAfter` seconds before it is disposed
    const tail = Math.max(0.05, ...(old.fx || []).filter(f => f.enabled).map(fxTailSeconds)) + XFADE + (old.latency || 0) + (this.retireAfter ?? 0.6);
    (obj.retired ??= []).push(old);
    old.timer = setTimeout(() => { disposeChain(old); try { old.gate.disconnect(); old.head?.disconnect(); old.mid?.disconnect(); old.dd?.disconnect(); old.tw?.disconnect(); old.tdd?.disconnect(); old.td?.disconnect(); obj.input.disconnect(old.gate); } catch { /* */ } obj.retired = obj.retired.filter(c => c !== old); }, tail * 1000 + 50);
  }

  _updateParams(obj, fx) {
    const enabled = (fx || []).filter(f => f.enabled);
    for (let i = 0; i < enabled.length; i++) {
      const inst = obj.chain.instances.find(x => x.id === enabled[i].id);
      if (!inst) continue;
      // 1.7.7: an effect that can't take a knob move is rebuilt with the new settings instead of breaking the sync
      try { if (inst.update({ ...enabled[i].params }, enabled[i]) === false) return false; } catch (e) { console.warn('effect update failed — rebuilding', enabled[i].type, e); return false; }
    }
    return true;
  }

  /** bring the graph in line with the project (cheap when nothing structural changed) */
  sync(project) {
    const ctx = this.ctx, live = ctx instanceof AudioContext;
    const audible = audibleTrackIds(project);
    const set = (p, v) => (live ? p.setTargetAtTime(v, when(ctx), 0.02) : (p.value = v));
    for (const t of project.tracks) {
      let s = this.strips.get(t.id);
      const frozen = this.isFrozen(t), fx = frozen ? [] : trackChain(t); // 1.7.6: Tune (track.tune) runs first, then the FX rack; 1.6.6 frozen: the FX are baked into the frozen audio
      const tb = frozen ? 1 : tuneBlend(t.tune); // 1.8.3 Vocal Styles Blend
      if (!s) s = this._createStrip(t);
      else if ((s.tuneBlend = tb), s.sig !== fxSignature(fx) || (tb < 1) !== !!s.chain?.tdd) this._rebuild(s, fx);
      else if (!this._updateParams(s, fx)) this._rebuild(s, fx);
      const bl = frozen ? 1 : t.fxBlend ?? 1; set(s.wet.gain, bl); set(s.dry.gain, 1 - bl);
      if (s.chain?.tw) { set(s.chain.tw.gain, s.chain.tdd ? tb : 1); set(s.chain.td.gain, s.chain.tdd ? 1 - tb : 0); }
      const au = this.autoRunning ? t.auto : null; // while automation plays, its lanes own volume / pan
      if (!au?.volume?.length) set(s.volume.gain, t.volume);
      if (!au?.pan?.length) set(s.pan.pan, t.pan);
      set(s.mute.gain, audible.has(t.id) ? 1 : 0);
    }
    for (const [id, s] of this.strips) if (!project.tracks.some(t => t.id === id)) {
      disposeChain(s.chain); for (const c of s.retired || []) { clearTimeout(c.timer); disposeChain(c); } try { s.mute.disconnect(); s.input.disconnect(); s.ducker?.port.close?.(); s.ducker?.disconnect(); } catch { /* */ }
      this.strips.delete(id);
      for (const o of this.strips.values()) if (o.duckKey === s.mute) { try { s.mute.disconnect(o.ducker, 0, 1); } catch { /* */ } o.duckKey = null; }
    }
    const m = this.master;
    if (m.sig !== fxSignature(project.master.fx)) this._rebuild(m, project.master.fx);
    else if (!this._updateParams(m, project.master.fx)) this._rebuild(m, project.master.fx);
    const mb = project.master.fxBlend ?? 1; set(m.wet.gain, mb); set(m.dry.gain, 1 - mb);
    set(m.volume.gain, project.master.volume);
    this._syncMastering(project.mastering);
    this._wireSidechains();
    this._syncDucking(project);
  }

  /**
   * 1.7.0 track ducking ("Duck under …" in the effects sheet): the track's post-FX signal runs through a sidechain
   * compressor whose key is the other track's post-fader signal, so it dips whenever that track plays (real sidechain
   * ducking, also in exports). The ducker is created the first time it is needed and crossfaded in/out (no click).
   */
  _syncDucking(project) {
    const ctx = this.ctx, live = ctx instanceof AudioContext, t0 = when(ctx);
    const ramp = (g, v) => { if (!live) { g.gain.value = v; return; } g.gain.cancelScheduledValues(t0); g.gain.setValueAtTime(g.gain.value, t0); g.gain.linearRampToValueAtTime(v, t0 + XFADE); };
    const byId = new Map(project.tracks.map(t => [t.id, t]));
    for (const t of project.tracks) {
      const s = this.strips.get(t.id); if (!s) continue;
      const src = t.duck?.source && t.duck.source !== t.id ? byId.get(t.duck.source) : null;
      // refuse a loop (the key track is itself ducked under this one): Web Audio would silence the cycle
      const want = src && src.duck?.source !== t.id ? this.strips.get(src.id) : null;
      if (want && !s.ducker) {
        s.ducker = new AudioWorkletNode(ctx, 'lumalab-fx', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { kind: 'sidechain', params: duckParams(t.duck) } });
        s.duckG = ctx.createGain(); s.duckG.gain.value = 0; s.post.connect(s.ducker).connect(s.duckG).connect(s.volume);
      }
      if (s.ducker) {
        s.ducker.port.postMessage({ params: duckParams(t.duck || {}) });
        if (s.duckKey !== (want?.mute || null)) {
          if (s.duckKey) { try { s.duckKey.disconnect(s.ducker, 0, 1); } catch { /* */ } }
          s.duckKey = want?.mute || null; if (s.duckKey) s.duckKey.connect(s.ducker, 0, 1);
        }
        const on = !!want;
        if (on !== !!s.duckOn) { s.duckOn = on; ramp(s.duckG, on ? 1 : 0); ramp(s.direct, on ? 0 : 1); }
      }
    }
  }
  /** is the track currently ducked under another track? (for tests / UI) */
  duckingOf(trackId) { const s = this.strips.get(trackId); return s?.duckOn ? s.duckKey : null; }

  /** every effect instance (unwrapping auto-mix wrappers) with the strip it lives on */
  *instances() {
    for (const [id, s] of [...this.strips, ['master', this.master]]) for (const i of s.chain?.instances || []) {
      yield { strip: id, inst: i.inner || i, outer: i };
      for (const x of i.slots || []) yield { strip: id, inst: x.inst.inner || x.inst, outer: x.inst }; // custom FX slots
    }
  }

  /** 1.6.5 sidechain compressor: feed the key track's post-fader signal into input 1 of the worklet */
  _wireSidechains() {
    for (const { strip, inst } of this.instances()) {
      if (inst.sidechainFrom === undefined) continue;
      const src = inst.sidechainFrom && inst.sidechainFrom !== strip ? this.strips.get(inst.sidechainFrom) : null;
      if (inst._keyNode === (src?.mute || null)) continue;
      if (inst._keyNode) { try { inst._keyNode.disconnect(inst.node, 0, 1); } catch { /* */ } inst._keyNode = null; }
      // refuse a loop (the key track is itself ducked by this track): Web Audio would silence the cycle
      const loops = src && [...this.instances()].some(x => x.strip === inst.sidechainFrom && x.inst.sidechainFrom === strip);
      if (src && !loops) { src.mute.connect(inst.node, 0, 1); inst._keyNode = src.mute; }
    }
  }

  /** 1.6.5 tempo-synced effects (stutter, glitch, tape stop): align their beat grid with the song position */
  syncTempo(when, songPos) {
    for (const { inst } of this.instances()) if (inst.tempoSync || (inst.node && EFFECT_SYNC.has(inst.type))) inst.node?.port.postMessage({ sync: { at: when, songPos } });
  }

  /** 1.6.6: mastering on/off is a crossfade between the mastering chain and the dry path; it never touches any FX */
  _syncMastering(ms) {
    const m = this.master; if (!m.mst || !ms) return;
    const on = !!ms.enabled && !this.masterBypass;
    m.mst.update(ms);
    // 1.7.6 loudness-matched A/B: while comparing, the mastered side is turned down by its measured loudness gain
    const wetG = on ? Math.pow(10, -Math.max(0, Math.min(18, this.abMatchDb || 0)) / 20) : 0;
    if (on === m.mOn && wetG === m.mWetG) return;
    m.mOn = on; m.mWetG = wetG;
    const live = this.ctx instanceof AudioContext;
    for (const [g, v] of [[m.mWet.gain, wetG], [m.mDry.gain, on ? 0 : 1]]) {
      if (live) { const t = when(this.ctx); g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + XFADE); } else g.value = v;
    }
  }
  /** A/B: hear the mix without mastering (the project setting is not changed) */
  setMasteringBypass(on, project, { matchDb } = {}) { this.masterBypass = !!on; if (matchDb !== undefined) this.abMatchDb = matchDb || 0; if (project) this._syncMastering(project.mastering); }
  get masteringActive() { return !!this.master.mOn; }

  /**
   * 1.7.7: the longest latency any track's audio goes through (its chain — Tune's pitch corrector + harmony voices +
   * FX — plus the master chain and mastering). Clips are started that much EARLY so their output lines up with the
   * timeline; a render or a playback start needs at least this much pre-roll, or the beginning of every clip that
   * starts at the render / play position is skipped (the "tuned vocals lose their first beat in exports" bug).
   */
  maxLatency(project) { let m = 0; for (const t of project?.tracks || []) m = Math.max(m, this.trackLatency(t.id)); return Math.min(2, m); }
  trackLatency(trackId) { return (this.strips.get(trackId)?.chain.latency || 0) + this.master.chain.latency + (this.master.mLatency || 0); }

  dispose() {
    for (const s of [...this.strips.values(), this.master]) { disposeChain(s.chain); for (const c of s.retired || []) { clearTimeout(c.timer); disposeChain(c); } }
    try { this.master.mst?.dispose(); } catch { /* */ } try { this.master.safety?.port.close?.(); this.master.safety?.disconnect(); } catch { /* */ }
    try { this.master.volume.disconnect(); this.master.final.disconnect(); } catch { /* */ }
  }
}

/**
 * Schedule every clip of the project into a graph.
 * @param {Map<string,AudioBuffer>} buffers  audioId or pattern clip id -> buffer
 * @returns {AudioBufferSourceNode[]}
 */
export function scheduleClips(ctx, graph, project, buffers, when, fromSec, { trackFilter, rate = 1, earliest = when } = {}) {
  // `when` = the context time at which song time `fromSec` is HEARD; each clip starts its track's latency earlier.
  // 1.7.7: `earliest` = the first context time a source may start (renders pass 0 and play `when` after a pre-roll).
  // It used to be `when` itself, so every clip at the play / render position lost its first `latency` seconds.
  // rate = varispeed playback (tape style: pitch follows speed). Timeline seconds map to context seconds / rate.
  const sources = [];
  // 1.6.6 frozen tracks: their clips are replaced by one pre-rendered buffer (clips + FX), starting at song time 0
  const frozenIds = new Set(project.tracks.filter(t => graph.isFrozen?.(t)).map(t => t.id));
  const frozenClips = project.tracks.filter(t => frozenIds.has(t.id)).map(t => { const a = graph.frozenAudio ? graph.frozenAudio(t) : t.frozen.audioId; return { id: 'frz_' + t.id, trackId: t.id, kind: 'audio', audioId: a, start: 0, offset: 0, duration: buffers.get(a)?.duration || 0, gain: 1, frozen: true }; });
  for (const c of [...project.clips.filter(c => !frozenIds.has(c.trackId)), ...frozenClips]) {
    if (trackFilter && !trackFilter.has(c.trackId)) continue;
    const s = graph.strip(c.trackId); if (!s) continue;
    const buf = buffers.get(c.kind === 'audio' ? c.audioId : c.id); if (!buf) continue;
    const lat = graph.trackLatency(c.trackId);
    // 1.6.9: a looped clip is played as one source per repetition, each with its own micro-fades. A single looping
    // source (1.6.6) jumped from the loop end straight back to the loop start — a click at every seam unless both
    // happened to be zero crossings.
    for (const seg of clipSegments(c, buf.duration)) {
      let start = when + (seg.t0 - fromSec) / rate - lat, offset = seg.offset, dur = seg.t1 - seg.t0, skip = 0;
      if (start + dur / rate <= earliest) continue;
      if (start < earliest) { skip = (earliest - start) * rate; offset += skip; dur -= skip; start = earliest; }
      if (dur <= 0.001) continue;
      const src = ctx.createBufferSource(); src.buffer = buf; if (rate !== 1) src.playbackRate.value = rate;
      const len = dur / rate;
      const g = ctx.createGain(); g.gain.value = 0;
      // short fades at clip / segment edges avoid clicks at split, trim and loop points; 1.6.6 clip fade in/out on top
      const f = Math.min(0.006, len / 4); // 1.7.6: 6 ms (spec 5-10 ms)
      for (const [at, v] of clipGainPoints(c, seg.t0 + skip, seg.t0 + skip + dur, f * rate)) {
        if (at <= 0) g.gain.setValueAtTime(v, start); else g.gain.linearRampToValueAtTime(v, start + at / rate);
      }
      src.connect(g).connect(s.chain?.head || s.input); // 1.8.4: into the chain it was timed for (see _newChain)
      src.start(start, offset, dur);
      src.fadeGain = g; src.lat = lat; src.trackId = c.trackId; src.chain = s.chain; sources.push(src);
    }
  }
  return sources;
}

/** 1.7.8: Tune items (track.tune, marked tune: true) run before the Blend split; the FX rack after it */
export const splitTune = fx => { const list = fx || [], n = list.findIndex(f => !f?.tune); const k = n < 0 ? list.length : n; return { tunePart: list.slice(0, k), fxPart: list.slice(k) }; };

/**
 * 1.6.9: the pieces of a clip as [{t0, t1, offset}] — timeline seconds and the buffer offset each starts at. A normal clip
 * is one piece; a looped clip (loopLen) is one piece per repetition, split at the loop seams.
 */
export function clipSegments(c, bufDuration = Infinity) {
  const L = c.loopLen && c.loopLen > 0.01 ? Math.min(c.loopLen, bufDuration - c.offset) : 0;
  if (!L) return [{ t0: c.start, t1: c.start + Math.min(c.duration, bufDuration - c.offset), offset: c.offset }];
  const out = [], ph = ((c.loopPhase || 0) % L + L) % L;
  let u = 0;
  while (u < c.duration - 1e-6 && out.length < 4096) {
    const into = (u + ph) % L, next = Math.min(c.duration, u + (L - into));
    out.push({ t0: c.start + u, t1: c.start + next, offset: c.offset + into });
    u = next;
  }
  return out;
}

/**
 * 1.6.6 clip gain envelope for the part of a clip played from timeline time `t0` to `t1`: [[seconds after t0, gain]].
 * Edge micro-fades (`edge` s) + the clip's own fadeIn / fadeOut (seconds, linear) + clip gain.
 */
export const FADE_SHAPES = [['linear', 'Linear'], ['smooth', 'S-curve'], ['fast', 'Fast'], ['slow', 'Slow']];
/** 1.7.8 fade shapes: gain 0..1 at u = 0..1 of the fade (fade-outs read u backwards from the clip end) */
export function fadeCurve(u, shape = 'linear') {
  u = Math.max(0, Math.min(1, u));
  if (shape === 'smooth') return 0.5 - 0.5 * Math.cos(Math.PI * u); // S-curve
  if (shape === 'fast') return Math.sin(Math.PI * u / 2);            // equal-power: up quickly, then eases
  if (shape === 'slow') return u * u;                                // exponential-style: stays low, then rises
  if (shape === 'exp') return u <= 0 ? 0 : (Math.pow(10, 3 * (u - 1)) - 1e-3) / (1 - 1e-3); // 1.8.5: exponential (straight line in dB over 60 dB)
  return u;
}
/** 1.8.5 Fade panel curves (stored in fadeInShape / fadeOutShape): BandLab-style names over the same shapes */
export const FADE_CURVES = [['linear', 'Linear'], ['fast', 'Smooth'], ['exp', 'Exponential'], ['smooth', 'S-curve']];
/** 1.8.5: the clip's fade gain 0..1 at timeline time t (fades only — no clip gain, no edge micro-fades) */
export function fadeGainAt(c, t) {
  const cs = c.start, ce = c.start + c.duration, fi = Math.max(0, c.fadeIn || 0), fo = Math.max(0, c.fadeOut || 0);
  if (t < cs || t > ce) return 0;
  return Math.max(0, Math.min(1, fi > 0 ? fadeCurve((t - cs) / fi, c.fadeInShape || 'linear') : 1, fo > 0 ? fadeCurve((ce - t) / fo, c.fadeOutShape || 'linear') : 1));
}
/**
 * 1.8.5: the per-sample gain a clip's source gets, exactly as scheduleClips programs it (setValueAtTime at the first
 * point, linear ramps between clipGainPoints) — used by tests and offline checks so live, freeze and exports agree.
 */
export function clipEnvelope(c, sampleRate = 48000, edge = 0.006) {
  const n = Math.max(1, Math.round(c.duration * sampleRate)), out = new Float32Array(n);
  const pts = clipGainPoints(c, c.start, c.start + c.duration, edge);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    while (j < pts.length - 2 && pts[j + 1][0] <= t) j++;
    const [t0, v0] = pts[j], [t1, v1] = pts[Math.min(j + 1, pts.length - 1)];
    out[i] = t1 > t0 ? v0 + (v1 - v0) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : v1;
  }
  return out;
}
/** 1.8.5: apply a clip's envelope to rendered channels in place (offline helper; same gain as playback) */
export function applyClipEnvelope(chans, c, sampleRate = 48000, edge = 0.006) {
  const env = clipEnvelope(c, sampleRate, edge);
  for (const ch of chans) for (let i = 0; i < ch.length && i < env.length; i++) ch[i] *= env[i];
  return chans;
}
export function clipGainPoints(c, t0, t1, edge = 0.003) {
  const G = c.gain ?? 1, cs = c.start, ce = c.start + c.duration, fi = Math.max(0, c.fadeIn || 0), fo = Math.max(0, c.fadeOut || 0);
  const si = c.fadeInShape || 'linear', so = c.fadeOutShape || 'linear';
  const env = t => G * Math.max(0, Math.min(1, fi > 0 ? fadeCurve((t - cs) / fi, si) : 1, fo > 0 ? fadeCurve((ce - t) / fo, so) : 1));
  const len = t1 - t0, e = Math.min(edge, len / 4);
  const curvePts = [];
  const nIn = si === 'exp' ? 32 : 16, nOut = so === 'exp' ? 32 : 16;
  if (fi > 0 && si !== 'linear') for (let k = 1; k < nIn; k++) curvePts.push(cs + fi * k / nIn);
  if (fo > 0 && so !== 'linear') for (let k = 1; k < nOut; k++) curvePts.push(ce - fo * k / nOut);
  const ts = [t0 + e, cs + fi, ce - fo, t1 - e, ...curvePts].filter(t => t >= t0 + e && t <= t1 - e).sort((a, b) => a - b);
  const pts = [[0, 0]];
  for (const t of ts) pts.push([t - t0, env(t)]);
  pts.push([len, 0]);
  return pts;
}

/* ---------- automation (volume / pan lanes) ---------- */
export const AUTO_RANGE = { volume: [0, 1.5], pan: [-1, 1] };
/** value of a lane (sorted [[time, value], …]) at `time`, linear between points, held before the first / after the last */
export function automationValue(points, time, def) {
  if (!points?.length) return def;
  if (time <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) if (time <= points[i][0]) {
    const [t0, v0] = points[i - 1], [t1, v1] = points[i];
    return t1 === t0 ? v1 : v0 + (v1 - v0) * (time - t0) / (t1 - t0);
  }
  return points[points.length - 1][1];
}
/** schedule every track's volume/pan lane onto its strip from timeline second `from` (at context time `when`) */
export function scheduleAutomation(ctx, graph, project, when, from, { rate = 1, until = Infinity } = {}) {
  if (!project) return;
  for (const t of project.tracks) {
    const s = graph.strip(t.id); if (!s) continue;
    for (const [lane, param] of [['volume', s.volume.gain], ['pan', s.pan.pan]]) {
      const pts = t.auto?.[lane]; if (!pts?.length) continue;
      try { param.cancelScheduledValues(when); } catch { /* */ }
      param.setValueAtTime(automationValue(pts, from, lane === 'volume' ? t.volume : t.pan), when);
      for (const [pt, v] of pts) { if (pt <= from || pt > until) continue; param.linearRampToValueAtTime(v, when + (pt - from) / rate); }
    }
  }
}
/** stop automation: drop scheduled ramps and return to the fader values */
export function clearAutomation(ctx, graph, project) {
  if (!project) return; // engine stopped before any project was opened (first launch)
  for (const t of project.tracks) {
    const s = graph.strip(t.id); if (!s || !t.auto) continue;
    for (const [lane, param, v] of [['volume', s.volume.gain, t.volume], ['pan', s.pan.pan, t.pan]]) {
      if (!t.auto[lane]?.length) continue;
      try { param.cancelScheduledValues(0); param.setValueAtTime(v, ctx.currentTime); } catch { /* */ }
    }
  }
}
