// Mixer graph shared by live playback and offline rendering:
//   clip sources -> strip.input -> [track FX chain] -> volume -> pan -> mute/solo -> (meters) -> master.input
//   master.input -> [master FX chain] -> master volume -> (meters) -> destination
import { buildChain, disposeChain } from './effects.js';
import { audibleTrackIds } from '../model/project.js';

const fxSignature = fx => JSON.stringify((fx || []).map(f => [f.id, f.type, f.enabled, f.type === 'pitch' ? f.params.mode : 0, f.type === 'phaser' ? f.params.stages : 0]));

export class MixGraph {
  constructor(ctx, { meters = true, destination } = {}) {
    this.ctx = ctx; this.meters = meters; this.strips = new Map();
    const m = this.master = {};
    m.input = ctx.createGain(); m.post = ctx.createGain(); m.volume = ctx.createGain();
    this._blendNodes(m); m.chain = buildChain(ctx, [], m.input, m.wet); m.sig = fxSignature([]);
    m.post.connect(m.volume).connect(destination || ctx.destination);
    if (meters) this._attachMeters(m, m.volume);
  }

  /** chain Blend (wet/dry): input -> [chain] -> wet -> post, and input -> latency-matched delay -> dry -> post */
  _blendNodes(obj) {
    const ctx = this.ctx;
    obj.wet = ctx.createGain(); obj.dry = ctx.createGain(); obj.dryDelay = ctx.createDelay(1); obj.dry.gain.value = 0;
    obj.wet.connect(obj.post); obj.input.connect(obj.dryDelay).connect(obj.dry).connect(obj.post);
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
    s.post.connect(s.volume).connect(s.pan).connect(s.mute).connect(this.master.input);
    if (this.meters) this._attachMeters(s, s.mute);
    this._blendNodes(s); s.chain = buildChain(ctx, track.fx, s.input, s.wet); s.sig = fxSignature(track.fx); s.dryDelay.delayTime.value = s.chain.latency;
    this.strips.set(track.id, s);
    return s;
  }

  _rebuild(obj, fx) {
    disposeChain(obj.chain);
    try { obj.input.disconnect(); } catch { /* */ }
    obj.input.connect(obj.dryDelay);
    obj.chain = buildChain(this.ctx, fx, obj.input, obj.wet); obj.dryDelay.delayTime.value = obj.chain.latency;
    obj.sig = fxSignature(fx);
  }

  _updateParams(obj, fx) {
    const enabled = (fx || []).filter(f => f.enabled);
    for (let i = 0; i < enabled.length; i++) {
      const inst = obj.chain.instances.find(x => x.id === enabled[i].id);
      if (inst && inst.update({ ...enabled[i].params }) === false) return false;
    }
    return true;
  }

  /** bring the graph in line with the project (cheap when nothing structural changed) */
  sync(project) {
    const ctx = this.ctx, live = ctx instanceof AudioContext;
    const audible = audibleTrackIds(project);
    const set = (p, v) => (live ? p.setTargetAtTime(v, ctx.currentTime, 0.02) : (p.value = v));
    for (const t of project.tracks) {
      let s = this.strips.get(t.id);
      if (!s) s = this._createStrip(t);
      else if (s.sig !== fxSignature(t.fx)) this._rebuild(s, t.fx);
      else if (!this._updateParams(s, t.fx)) this._rebuild(s, t.fx);
      const bl = t.fxBlend ?? 1; set(s.wet.gain, bl); set(s.dry.gain, 1 - bl);
      const au = this.autoRunning ? t.auto : null; // while automation plays, its lanes own volume / pan
      if (!au?.volume?.length) set(s.volume.gain, t.volume);
      if (!au?.pan?.length) set(s.pan.pan, t.pan);
      set(s.mute.gain, audible.has(t.id) ? 1 : 0);
    }
    for (const [id, s] of this.strips) if (!project.tracks.some(t => t.id === id)) {
      disposeChain(s.chain); try { s.mute.disconnect(); s.input.disconnect(); } catch { /* */ }
      this.strips.delete(id);
    }
    const m = this.master;
    if (m.sig !== fxSignature(project.master.fx)) this._rebuild(m, project.master.fx);
    else if (!this._updateParams(m, project.master.fx)) this._rebuild(m, project.master.fx);
    const mb = project.master.fxBlend ?? 1; set(m.wet.gain, mb); set(m.dry.gain, 1 - mb);
    set(m.volume.gain, project.master.volume);
  }

  trackLatency(trackId) { return (this.strips.get(trackId)?.chain.latency || 0) + this.master.chain.latency; }

  dispose() {
    for (const s of this.strips.values()) disposeChain(s.chain);
    disposeChain(this.master.chain);
    try { this.master.volume.disconnect(); } catch { /* */ }
  }
}

/**
 * Schedule every clip of the project into a graph.
 * @param {Map<string,AudioBuffer>} buffers  audioId or pattern clip id -> buffer
 * @returns {AudioBufferSourceNode[]}
 */
export function scheduleClips(ctx, graph, project, buffers, when, fromSec, { trackFilter, rate = 1 } = {}) {
  // rate = varispeed playback (tape style: pitch follows speed). Timeline seconds map to context seconds / rate.
  const sources = [];
  for (const c of project.clips) {
    if (trackFilter && !trackFilter.has(c.trackId)) continue;
    const s = graph.strip(c.trackId); if (!s) continue;
    const buf = buffers.get(c.kind === 'audio' ? c.audioId : c.id); if (!buf) continue;
    const lat = graph.trackLatency(c.trackId);
    let start = when + (c.start - fromSec) / rate - lat, offset = c.offset, dur = Math.min(c.duration, buf.duration - c.offset);
    if (start + dur / rate <= when) continue;
    if (start < when) { const skip = (when - start) * rate; offset += skip; dur -= skip; start = when; }
    if (dur <= 0.001) continue;
    const src = ctx.createBufferSource(); src.buffer = buf; if (rate !== 1) src.playbackRate.value = rate;
    const len = dur / rate;
    const g = ctx.createGain(); g.gain.value = c.gain ?? 1;
    // 3 ms fades at clip edges avoid clicks at split/trim points
    const f = Math.min(0.003, len / 4);
    g.gain.setValueAtTime(0, start); g.gain.linearRampToValueAtTime(c.gain ?? 1, start + f);
    g.gain.setValueAtTime(c.gain ?? 1, start + len - f); g.gain.linearRampToValueAtTime(0, start + len);
    src.connect(g).connect(s.input);
    src.start(start, offset, dur);
    src.fadeGain = g; sources.push(src);
  }
  return sources;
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
  for (const t of project.tracks) {
    const s = graph.strip(t.id); if (!s || !t.auto) continue;
    for (const [lane, param, v] of [['volume', s.volume.gain, t.volume], ['pan', s.pan.pan, t.pan]]) {
      if (!t.auto[lane]?.length) continue;
      try { param.cancelScheduledValues(0); param.setValueAtTime(v, ctx.currentTime); } catch { /* */ }
    }
  }
}
