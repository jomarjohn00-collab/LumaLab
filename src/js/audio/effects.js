// Web Audio implementations of every effect in model/effects-def.js. Each builder works on any BaseAudioContext
// (live AudioContext and OfflineAudioContext for export/mastering) and returns
//   { input, output, update(params) -> bool (false = needs rebuild), latency (seconds), dispose() }
import { generateImpulse, driveCurve, shaperGain } from '../dsp/generators.js';
import { Psola } from '../dsp/psola.js';
import { DelayLinePitchShifter } from '../dsp/pitchshift.js';
import { dbToLin } from '../dsp/dynamics.js';
import { HARMONY_VOICES, EFFECTS, tuneStyle, EQ10_BANDS, delaySeconds } from '../model/effects-def.js';
import { resolveSlots, parallelWeights, rackLatency } from '../model/custom-fx.js';

const workletReady = new WeakMap();
export function ensureWorklets(ctx) {
  if (!workletReady.has(ctx)) workletReady.set(ctx, ctx.audioWorklet.addModule(new URL('./worklets.js', import.meta.url)));
  return workletReady.get(ctx);
}

const latencyCache = {};
const autotuneLatency = sr => (latencyCache['a' + sr] ??= new Psola(sr, { minFreq: 60 }).latency / sr);
export const limiterLatency = sr => (Math.max(4, Math.round(sr * 1.5 / 1000)) + 4) / sr; // + the true-peak detector (1.8.5)
const pitchLatency = sr => (latencyCache['p' + sr] ??= new DelayLinePitchShifter(sr, 50).latency / sr);

const irCache = new Map();
function impulse(ctx, p) {
  const key = `${ctx.sampleRate}|${p.character || 'room'}|${p.decay.toFixed(2)}|${p.preDelay.toFixed(3)}|${p.damping.toFixed(2)}|${p.size.toFixed(2)}`;
  let chans = irCache.get(key);
  if (!chans) { chans = generateImpulse(ctx.sampleRate, p); irCache.set(key, chans); if (irCache.size > 24) irCache.delete(irCache.keys().next().value); }
  const b = ctx.createBuffer(2, chans[0].length, ctx.sampleRate);
  b.copyToChannel(chans[0], 0); b.copyToChannel(chans[1], 1);
  return b;
}

// 1.6.5 (zipper-free parameters): every live change ramps (exponential approach, 15 ms; 50 ms for k-rate params such
// as the compressor's threshold/ratio, which only update once per 128-frame block and would step audibly otherwise).
// Live changes start a few ms ahead of currentTime: the main thread's clock lags the audio thread, and a ramp whose
// start time is already in the past jumps part of the way at once.
export const isLive = ctx => typeof AudioContext !== 'undefined' && ctx instanceof AudioContext;
export const LOOKAHEAD = 0.006;
/**
 * 1.8.2 (crackle root cause): how far ahead of ctx.currentTime a live event must be scheduled. The main thread's
 * currentTime is only updated once per audio callback, so it can lag the audio thread by a whole output buffer. 1.8.1
 * made the large 'playback' buffer the default (Android WebView: 20–120 ms), but fades, stops and ramps were still
 * scheduled 3–6 ms ahead — already in the past when they reached the audio thread, so an 8 ms fade-out became an
 * instant cut (a click) and a ramp jumped part of the way at once. The lead now follows the context's real buffer
 * (baseLatency) + a margin, capped at 120 ms. Offline renders use exact times (0).
 */
export const lead = ctx => { if (!isLive(ctx)) return 0; const b = Number(ctx.baseLatency); return Math.min(0.12, Math.max(LOOKAHEAD, (Number.isFinite(b) ? b : 0) + 0.004)); };
export const when = ctx => ctx.currentTime + lead(ctx);
// 1.7.7: a value that is not a finite number (a knob of an effect saved by an older version, a preset missing a key)
// is ignored instead of throwing inside the audio graph update — that TypeError is what crashed the studio when a
// Delay / Reverb knob was moved. buildEffect() also fills every missing parameter with its default before update().
const set = (param, v, ctx) => { v = +v; if (!Number.isFinite(v)) return; try { param.setTargetAtTime(v, when(ctx), param.automationRate === 'k-rate' ? 0.05 : 0.015); } catch { try { param.value = v; } catch { /* out of range */ } } };
const setNow = (param, v) => { v = +v; if (!Number.isFinite(v)) return; try { param.value = v; } catch { /* out of range */ } };

/** 1.8.0: the fixed look-ahead of a DynamicsCompressorNode (Chromium / WebKit: 6 ms) */
export const COMP_LOOKAHEAD = 0.006;
/** 1.8.0: an oversampled WaveShaper delays its output by its resampler: 128 samples at 2x, 192 at 4x (Chromium, any rate) */
export const shaperLatency = (sr, os = '4x') => ({ '2x': 128, '4x': 192 }[os] || 0) / sr;
/** 1.8.0: delay the dry side of a wetDry() by the wet path's latency, so Mix blends two aligned signals (no comb / flam) */
function alignDry(ctx, w, lat) {
  if (!(lat > 0)) return 0;
  const d = ctx.createDelay(Math.max(0.1, lat + 0.01)); d.delayTime.value = lat;
  try { w.input.disconnect(w.dry); } catch { /* */ } w.input.connect(d).connect(w.dry);
  return lat;
}
function wetDry(ctx) {
  const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
  input.connect(dry).connect(output); wet.connect(output);
  return { input, output, dry, wet, mix(m, live = true) { const fn = live ? (p, v) => set(p, v, ctx) : setNow; fn(dry.gain, Math.cos(m * Math.PI / 2)); fn(wet.gain, Math.sin(m * Math.PI / 2)); } };
}

/**
 * 1.6.5 studio-clean waveshaper: two 4x-oversampled shapers in parallel. A new curve is written into the idle one and
 * the outputs crossfade (~10 ms), so turning a drive knob never steps the waveform (swapping `curve` on a playing
 * WaveShaper clicks). Each branch carries its own auto gain-match (1 / the curve's gain for a typical level), so the
 * crossfade blends two level-matched signals and drive changes colour, not loudness. Live curve swaps are rate-limited
 * to one per 40 ms while a knob is dragged (the last value always lands). A 10 Hz DC blocker follows (asymmetric
 * "tube" curves add DC).
 */
export function cleanShaper(ctx, { oversample = '4x', dcBlock = true } = {}) {
  const input = ctx.createGain(), sum = ctx.createGain();
  const sh = [ctx.createWaveShaper(), ctx.createWaveShaper()], g = [ctx.createGain(), ctx.createGain()];
  sh.forEach((x, i) => { x.oversample = oversample; input.connect(x).connect(g[i]).connect(sum); g[i].gain.value = 0; });
  let output = sum;
  if (dcBlock) { const dc = ctx.createBiquadFilter(); dc.type = 'highpass'; dc.frequency.value = 10; dc.Q.value = 0.5; sum.connect(dc); output = dc; }
  let active = 0, first = true, lastSwap = -1, pending = null, timer = null;
  const swap = ([c, k]) => {
    // both shapers get a curve from the start: a WaveShaper without a curve bypasses its oversampler, and switching that
    // on mid-stream delays its output by the resampler's latency (an audible step)
    if (first) { sh[0].curve = c; sh[1].curve = c; g[active].gain.value = k; first = false; return; }
    // assigning a curve restarts that shaper's oversampler (its first ~2–4 ms are not valid audio), so the crossfade
    // starts once the idle shaper has settled
    const next = 1 - active; sh[next].curve = c; const t = when(ctx) + 0.008;
    for (const [i, v] of [[next, k], [active, 0]]) { g[i].gain.cancelScheduledValues(t); g[i].gain.setTargetAtTime(v, t, 0.005); }
    active = next; lastSwap = performance.now();
  };
  return {
    input, output, latency: shaperLatency(ctx.sampleRate, oversample),
    /** set a new curve; `pre` = the gain in front of the shaper (for the gain match); autoGain 0 turns the match off */
    setCurve(curve, { pre = 1, autoGain = 1 } = {}) {
      const g = 1 / shaperGain(curve, pre), job = [curve, +autoGain && Number.isFinite(g) ? Math.max(0.12, Math.min(2, g)) : 1];
      const wait = first || !isLive(ctx) ? 0 : 40 - (performance.now() - lastSwap); // offline renders apply changes at exact times
      if (wait <= 0) { pending = null; swap(job); return; }
      pending = job; if (!timer) timer = setTimeout(() => { timer = null; if (pending) { const x = pending; pending = null; swap(x); } }, wait);
    },
    dispose() { clearTimeout(timer); },
  };
}

function lfo(ctx, rate, depth, type = 'sine') {
  const osc = ctx.createOscillator(), g = ctx.createGain();
  osc.type = type; osc.frequency.value = rate; g.gain.value = depth; osc.connect(g); osc.start();
  return { osc, gain: g };
}

const builders = {
  reverb(ctx, p) {
    // 1.6.5: three convolvers rotate between "active", "ringing out" and "parked". A new impulse (decay/size/damping/
    // pre-delay change) loads into the parked one and the INPUT crossfades to it, so the previous reverb's tail rings
    // out naturally instead of being cut; the convolver that was ringing before that is faded out smoothly (30 ms) and
    // parked for the next change. While a knob is dragged, impulses are regenerated at most every 120 ms (the last
    // value always lands). Nothing is ever cut mid-tail, so nothing clicks.
    const w = wetDry(ctx);
    const conv = [0, 1, 2].map(() => ctx.createConvolver()), gin = conv.map(() => ctx.createGain()), gout = conv.map(() => ctx.createGain());
    conv.forEach((c, i) => { c.normalize = false; w.input.connect(gin[i]).connect(c).connect(gout[i]).connect(w.wet); gin[i].gain.value = gout[i].gain.value = i ? 0 : 1; });
    conv[0].buffer = impulse(ctx, p); w.mix(p.mix, false);
    let active = 0, ringing = -1, last = { ...p }, timer = null, lastLoad = 0, want = null;
    const ramp = (prm, v, t, tc) => { prm.cancelScheduledValues(t); prm.setTargetAtTime(v, t, tc); };
    // 1.6.6 CPU: a parked convolver is disconnected from the input, so it stops convolving silence (three long
    // impulses running at once was one of the overloads that crackled on low-end phones)
    const plugged = [true, false, false]; [1, 2].forEach(i => { try { w.input.disconnect(gin[i]); } catch { /* */ } });
    const park = i => { if (i < 0 || i === active || i === ringing || !plugged[i]) return; try { w.input.disconnect(gin[i]); } catch { /* */ } plugged[i] = false; };
    const load = q => {
      const t = when(ctx), parked = [0, 1, 2].find(i => i !== active && i !== ringing);
      if (!plugged[parked]) { w.input.connect(gin[parked]); plugged[parked] = true; }
      const wasRinging = ringing;
      if (wasRinging >= 0 && isLive(ctx)) setTimeout(() => park(wasRinging), 250);
      conv[parked].buffer = impulse(ctx, q);
      ramp(gout[parked].gain, 1, t, 0.005); ramp(gin[parked].gain, 1, t, 0.01);
      ramp(gin[active].gain, 0, t, 0.01);
      if (ringing >= 0) ramp(gout[ringing].gain, 0, t, 0.03);
      ringing = active; active = parked; lastLoad = performance.now();
    };
    return { input: w.input, output: w.output, update(q) {
      w.mix(q.mix);
      if (q.decay !== last.decay || q.preDelay !== last.preDelay || q.damping !== last.damping || q.size !== last.size) {
        const wait = isLive(ctx) ? 120 - (performance.now() - lastLoad) : 0;
        if (wait <= 0) load(q); else { want = { ...q }; if (!timer) timer = setTimeout(() => { timer = null; if (want) { const x = want; want = null; load(x); } }, wait); }
      }
      last = { ...q }; return true;
    }, dispose() { clearTimeout(timer); } };
  },

  studioReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'studio' }); },
  hallReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'hall' }); },
  plateReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'plate' }); },
  pitchcorrect(ctx, p) { return builders.autotune(ctx, { ...p, formant: 0, shift: 0 }); },

  echo(ctx, p) {
    // tape echo: delay line whose feedback loop runs through band-limiting filters and a soft saturator, so every
    // repeat is darker and grittier; a slow LFO on the delay time adds wow/flutter
    const w = wetDry(ctx), d = ctx.createDelay(2), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), shp = cleanShaper(ctx), fb = ctx.createGain(), pre = ctx.createGain();
    hp.type = 'highpass'; hp.frequency.value = 160; lp.type = 'lowpass';
    const wow = lfo(ctx, 0.6, 0), flutter = lfo(ctx, 6.5, 0);
    wow.gain.connect(d.delayTime); flutter.gain.connect(d.delayTime);
    w.input.connect(pre).connect(d); d.connect(hp).connect(lp).connect(shp.input); shp.output.connect(fb).connect(d); shp.output.connect(w.wet);
    let lastDrive = -1;
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(d.delayTime, q.time); fn(lp.frequency, q.tone); fn(fb.gain, q.feedback);
      if (live) pre.gain.setTargetAtTime(1 + q.drive, when(ctx), 0.04); else pre.gain.value = 1 + q.drive; // slower: it feeds the repeats
      fn(wow.gain.gain, q.wow * 0.0025); fn(flutter.gain.gain, q.wow * 0.0004);
      if (q.drive !== lastDrive) { shp.setCurve(driveCurve(0.05 + q.drive * 0.5, 'soft'), { pre: 1 + q.drive, autoGain: q.autoGain ?? 1 }); lastDrive = q.drive; }
      w.mix(q.mix, live);
    };
    apply(p, false);
    // 1.7.7: update() no longer uses `this` — wrappers (Analog Delay, the rack's M-Delay …) call it detached, which
    // threw "Cannot set properties of undefined (setting 'tail')" on every knob move
    const tailOf = q => Math.min(8, q.time * Math.log(0.001) / Math.log(Math.max(0.01, Math.min(0.99, q.feedback))));
    const inst = { input: w.input, output: w.output, tail: tailOf(p), update(q) { apply(q, true); inst.tail = tailOf(q); return true }, dispose() { shp.dispose(); try { wow.osc.stop(); flutter.osc.stop(); } catch { /* */ } } };
    return inst;
  },

  geq(ctx, p) {
    const bands = [100, 200, 400, 800, 1600, 3200, 6400, 12800].map(f => { const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = f; b.Q.value = 1.41; return [f, b]; });
    const out = ctx.createGain();
    bands.reduce((a, [, b]) => (a ? a.connect(b) : b), null).connect(out);
    const apply = (q, live) => { const fn = live ? (a, v) => set(a, v, ctx) : setNow; for (const [f, b] of bands) fn(b.gain, q['g' + f] || 0); fn(out.gain, dbToLin(q.output || 0)); };
    apply(p, false);
    return { input: bands[0][1], output: out, update(q) { apply(q, true); return true; } };
  },

  limiter(ctx, p) {
    // 1.6.6: true look-ahead brickwall (dsp/dynamics.js StreamLimiter in the 'lumalab-fx' worklet): gain reduction only,
    // no clipper, so loud passages stay clean instead of fuzzy; 1.5 ms look-ahead is reported as latency and compensated
    const map = q => ({ gainDb: q.gain, ceilingDb: q.ceiling, releaseMs: q.release });
    const node = fxNode(ctx, 'brickwall', map(p));
    return { input: node, output: node, node, latency: limiterLatency(ctx.sampleRate), update(q) { node.port.postMessage({ params: map(q) }); return true; }, dispose() { node.port.close?.(); } };
  },

  enhancer(ctx, p) {
    const input = ctx.createGain(), output = ctx.createGain();
    const hp = ctx.createBiquadFilter(), body = ctx.createBiquadFilter(), pres = ctx.createBiquadFilter(), air = ctx.createBiquadFilter(), comp = ctx.createDynamicsCompressor(), mk = ctx.createGain();
    hp.type = 'highpass'; hp.frequency.value = 80; hp.Q.value = 0.7; body.type = 'peaking'; body.frequency.value = 220; body.Q.value = 0.8;
    pres.type = 'peaking'; pres.frequency.value = 3500; pres.Q.value = 0.9; air.type = 'highshelf'; air.frequency.value = 10000;
    comp.attack.value = 0.01; comp.release.value = 0.15; comp.knee.value = 8;
    input.connect(hp).connect(body).connect(pres).connect(air).connect(comp).connect(mk).connect(output);
    // exciter: harmonics generated from the top band only, added in parallel
    const xhp = ctx.createBiquadFilter(), xsh = ctx.createWaveShaper(), xg = ctx.createGain(), xhp2 = ctx.createBiquadFilter();
    xhp.type = xhp2.type = 'highpass'; xhp.frequency.value = 3000; xhp2.frequency.value = 2500; xsh.curve = driveCurve(0.6, 'tube'); xsh.oversample = '4x';
    const xal = ctx.createDelay(0.05); xal.delayTime.value = Math.max(0, COMP_LOOKAHEAD - shaperLatency(ctx.sampleRate, '4x')); // 1.8.0: exciter lands with the compressed body
    hp.connect(xhp).connect(xsh).connect(xhp2).connect(xal).connect(xg).connect(output);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow, a = q.amount;
      fn(body.gain, q.body * 3 * a * 2); fn(pres.gain, q.presence * 6 * a * 1.4); fn(air.gain, q.air * 7 * a * 1.4);
      fn(comp.threshold, -14 - a * 12); fn(comp.ratio, 1.5 + a * 2.5); fn(mk.gain, dbToLin(a * 4)); fn(xg.gain, a * q.air * 0.12);
    };
    apply(p, false);
    return { input, output, latency: COMP_LOOKAHEAD, update(q) { apply(q, true); return true; } };
  },

  delay(ctx, p) {
    // normal: both sides echo with their own feedback; ping-pong: echoes alternate L -> R -> L
    const w = wetDry(ctx), merge = ctx.createChannelMerger(2), mono = ctx.createGain();
    mono.channelCount = 1; mono.channelCountMode = 'explicit';
    const g = () => ctx.createGain();
    const dL = ctx.createDelay(2), dR = ctx.createDelay(2), tL = ctx.createBiquadFilter(), tR = ctx.createBiquadFilter();
    tL.type = tR.type = 'lowpass';
    const inL = g(), inR = g(), fLL = g(), fLR = g(), fRR = g(), fRL = g();
    w.input.connect(mono); mono.connect(inL).connect(dL); mono.connect(inR).connect(dR);
    dL.connect(tL); tL.connect(fLL).connect(dL); tL.connect(fLR).connect(dR);
    dR.connect(tR); tR.connect(fRR).connect(dR); tR.connect(fRL).connect(dL);
    dL.connect(merge, 0, 0); dR.connect(merge, 0, 1); merge.connect(w.wet);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow, pp = Number(q.pingpong) === 1, fb = q.feedback;
      fn(dL.delayTime, q.time); fn(dR.delayTime, q.time); fn(tL.frequency, q.tone); fn(tR.frequency, q.tone);
      fn(inL.gain, 1); fn(inR.gain, pp ? 0 : 1);
      fn(fLL.gain, pp ? 0 : fb); fn(fRR.gain, pp ? 0 : fb); fn(fLR.gain, pp ? fb : 0); fn(fRL.gain, pp ? fb : 0);
      w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },

  chorus(ctx, p) {
    const w = wetDry(ctx), merge = ctx.createChannelMerger(2);
    const voices = [0, 1].map(i => {
      const d = ctx.createDelay(0.1), l = lfo(ctx, p.rate * (i ? 1.13 : 1), 0);
      l.gain.connect(d.delayTime); w.input.connect(d); d.connect(merge, 0, i);
      return { d, l };
    });
    merge.connect(w.wet);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      voices.forEach((v, i) => { fn(v.d.delayTime, q.delay / 1000 * (i ? 1.2 : 1)); fn(v.l.gain.gain, q.depth * 0.004); fn(v.l.osc.frequency, q.rate * (i ? 1.13 : 1)); });
      w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { voices.forEach(v => v.l.osc.stop()); } };
  },

  flanger(ctx, p) {
    const w = wetDry(ctx), d = ctx.createDelay(0.05), fb = ctx.createGain(), l = lfo(ctx, p.rate, 0);
    l.gain.connect(d.delayTime); w.input.connect(d); d.connect(fb).connect(d); d.connect(w.wet);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(d.delayTime, q.delay / 1000); fn(l.gain.gain, q.depth * q.delay / 1000 * 0.9); fn(l.osc.frequency, q.rate); fn(fb.gain, q.feedback); w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { l.osc.stop(); } };
  },

  phaser(ctx, p) {
    const w = wetDry(ctx), stages = Number(p.stages) || 6, fb = ctx.createGain();
    const aps = Array.from({ length: stages }, () => { const f = ctx.createBiquadFilter(); f.type = 'allpass'; f.Q.value = 0.6; return f; });
    const l = lfo(ctx, p.rate, 0);
    aps.forEach((f, i) => { l.gain.connect(f.frequency); if (i) aps[i - 1].connect(f); });
    w.input.connect(aps[0]); aps[stages - 1].connect(w.wet); aps[stages - 1].connect(fb).connect(aps[0]);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      aps.forEach(f => fn(f.frequency, q.base)); fn(l.gain.gain, q.base * 0.8 * q.depth); fn(l.osc.frequency, q.rate); fn(fb.gain, q.feedback); w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { if ((Number(q.stages) || 6) !== stages) return false; apply(q, true); return true; }, dispose() { l.osc.stop(); } };
  },

  distortion(ctx, p) {
    const w = wetDry(ctx), pre = ctx.createGain(), shp = cleanShaper(ctx), tone = ctx.createBiquadFilter(), out = ctx.createGain();
    tone.type = 'lowpass';
    w.input.connect(pre).connect(shp.input); shp.output.connect(tone).connect(out).connect(w.wet);
    let last = {};
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      if (q.drive !== last.drive || q.type !== last.type || q.autoGain !== last.autoGain) shp.setCurve(driveCurve(q.drive, q.type), { pre: 1 + q.drive * 3, autoGain: q.autoGain ?? 1 });
      fn(pre.gain, 1 + q.drive * 3); fn(tone.frequency, q.tone); fn(out.gain, dbToLin(q.output)); w.mix(q.mix, live); last = { ...q };
    };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },

  saturation(ctx, p) {
    const w = wetDry(ctx), shp = cleanShaper(ctx), out = ctx.createGain();
    w.input.connect(shp.input); shp.output.connect(out).connect(w.wet);
    let last = {};
    const apply = (q, live) => {
      if (q.drive !== last.drive || q.autoGain !== last.autoGain) shp.setCurve(driveCurve(q.drive * 0.35, 'tube'), { autoGain: q.autoGain ?? 1 });
      (live ? (a, v) => set(a, v, ctx) : setNow)(out.gain, dbToLin(q.output)); w.mix(q.mix, live); last = { ...q };
    };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },

  // 1.6.6 Tape Saturation: soft 4x-oversampled level-matched shaper -> head bump (low shelf) -> high roll-off
  tape(ctx, p) {
    const w = wetDry(ctx), shp = cleanShaper(ctx), bump = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter();
    bump.type = 'lowshelf'; bump.frequency.value = 90; lp.type = 'lowpass'; lp.Q.value = 0.6;
    w.input.connect(shp.input); shp.output.connect(bump).connect(lp).connect(w.wet);
    let last = {};
    const apply = (q, live) => {
      const fn = liveSet(ctx, live);
      if (q.drive !== last.drive || q.autoGain !== last.autoGain) shp.setCurve(driveCurve(q.drive * 0.3, 'soft'), { autoGain: q.autoGain ?? 1 });
      fn(bump.gain, q.bump); fn(lp.frequency, q.tone); w.mix(q.mix, live); last = { ...q };
    };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },

  compressor(ctx, p) {
    const c = ctx.createDynamicsCompressor(), mk = ctx.createGain();
    c.connect(mk);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(c.threshold, q.threshold); fn(c.ratio, q.ratio); fn(c.attack, q.attack / 1000); fn(c.release, q.release / 1000); fn(c.knee, q.knee); fn(mk.gain, dbToLin(q.makeup));
    };
    apply(p, false);
    // 1.8.0: DynamicsCompressorNode delays its output by a fixed 6 ms look-ahead. It was not reported, so every chain
    // with a compressor (all Hip Hop styles) played 6 ms late and its mix / Blend combed against the dry voice
    return { input: c, output: mk, node: c, latency: COMP_LOOKAHEAD, reduction: () => c.reduction, update(q) { apply(q, true); return true; } };
  },

  eq3(ctx, p) {
    const lo = ctx.createBiquadFilter(), mid = ctx.createBiquadFilter(), hi = ctx.createBiquadFilter();
    lo.type = 'lowshelf'; mid.type = 'peaking'; hi.type = 'highshelf';
    lo.connect(mid).connect(hi);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(lo.gain, q.low); fn(lo.frequency, q.lowFreq); fn(mid.gain, q.mid); fn(mid.frequency, q.midFreq); fn(mid.Q, q.midQ); fn(hi.gain, q.high); fn(hi.frequency, q.highFreq);
    };
    apply(p, false);
    return { input: lo, output: hi, update(q) { apply(q, true); return true; } };
  },

  deesser(ctx, p) {
    // split-band: lows pass untouched, the sibilant band is compressed hard, then summed
    const input = ctx.createGain(), output = ctx.createGain();
    const lp1 = ctx.createBiquadFilter(), lp2 = ctx.createBiquadFilter(), hp1 = ctx.createBiquadFilter(), hp2 = ctx.createBiquadFilter();
    lp1.type = lp2.type = 'lowpass'; hp1.type = hp2.type = 'highpass';
    [lp1, lp2, hp1, hp2].forEach(f => (f.Q.value = Math.SQRT1_2)); // 4th-order Linkwitz-Riley-style crossover
    const comp = ctx.createDynamicsCompressor(); comp.attack.value = 0.001; comp.release.value = 0.06; comp.knee.value = 3;
    input.connect(lp1).connect(lp2).connect(output);
    input.connect(hp1).connect(hp2).connect(comp).connect(output);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      [lp1, lp2, hp1, hp2].forEach(f => fn(f.frequency, q.frequency)); fn(comp.threshold, q.threshold); fn(comp.ratio, q.amount);
    };
    apply(p, false);
    return { input, output, reduction: () => comp.reduction, update(q) { apply(q, true); return true; } };
  },

  highpass(ctx, p) { return filter(ctx, 'highpass', p); },
  lowpass(ctx, p) { return filter(ctx, 'lowpass', p); },

  widener(ctx, p) {
    // M/S: L' = M + w*S, R' = M - w*S  with M=(L+R)/2, S=(L-R)/2 ; Haas delays the right side for mono sources
    const input = ctx.createGain(), output = ctx.createChannelMerger(2), split = ctx.createChannelSplitter(2);
    input.channelCount = 2; input.channelCountMode = 'explicit'; input.channelInterpretation = 'speakers';
    input.connect(split);
    const g = () => ctx.createGain();
    const lM = g(), rM = g(), lS = g(), rS = g(), sumL = g(), sumR = g(), haas = ctx.createDelay(0.05);
    lM.gain.value = 0.5; rM.gain.value = 0.5;
    split.connect(lM, 0); split.connect(rM, 1); split.connect(lS, 0); split.connect(rS, 1);
    lM.connect(sumL); rM.connect(sumL); lM.connect(sumR); rM.connect(sumR);
    // S contributions: to L: +w*(L-R)/2 ; to R: -w*(L-R)/2
    const sL1 = g(), sL2 = g(), sR1 = g(), sR2 = g();
    lS.connect(sL1).connect(sumL); rS.connect(sL2).connect(sumL); lS.connect(sR1).connect(sumR); rS.connect(sR2).connect(sumR);
    sumL.connect(output, 0, 0); sumR.connect(haas).connect(output, 0, 1);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow, k = q.width / 2;
      fn(sL1.gain, k); fn(sL2.gain, -k); fn(sR1.gain, -k); fn(sR2.gain, k); fn(haas.delayTime, q.haas / 1000);
    };
    apply(p, false);
    return { input, output, update(q) { apply(q, true); return true; } };
  },

  harmony(ctx, p) {
    // Lead (delayed to line up with the voices) + one PSOLA voice per non-zero interval, panned alternately for width.
    const input = ctx.createGain(), output = ctx.createGain(), lat = autotuneLatency(ctx.sampleRate);
    const dryDelay = ctx.createDelay(1), lead = ctx.createGain(); dryDelay.delayTime.value = lat;
    input.connect(dryDelay).connect(lead).connect(output);
    const active = HARMONY_VOICES.filter(([k]) => p[k] > 0).map(([k]) => k);
    const voices = active.map((k, i) => {
      const iv = HARMONY_VOICES.find(v => v[0] === k)[1];
      const node = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: voiceParams(p, iv) } });
      const g = ctx.createGain(), pan = ctx.createStereoPanner();
      input.connect(node).connect(g).connect(pan).connect(output);
      return { k, iv, node, g, pan, side: i % 2 ? 1 : -1, rank: Math.floor(i / 2) + 1 };
    });
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow; fn(lead.gain, q.lead);
      for (const v of voices) { fn(v.g.gain, q[v.k] * q.blend); fn(v.pan.pan, v.side * Math.min(1, q.width * (0.5 + 0.25 * v.rank))); if (live) v.node.port.postMessage({ params: voiceParams(q, v.iv) }); }
    };
    apply(p, false);
    return { input, output, latency: lat, voices: active.join(','),
      update(q) { if (HARMONY_VOICES.filter(([k]) => q[k] > 0).map(([k]) => k).join(',') !== active.join(',')) return false; apply(q, true); return true; },
      dispose() { voices.forEach(v => v.node.port.close?.()); } };
  },

  gate(ctx, p) {
    const node = new AudioWorkletNode(ctx, 'lumalab-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { params: p } });
    return { input: node, output: node, update(q) { node.port.postMessage({ params: q }); return true; }, dispose() { node.port.close?.(); } };
  },

  autotune(ctx, p) {
    const node = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: { ...p, key: Number(p.key), correct: true } } });
    const fx = { input: node, output: node, latency: autotuneLatency(ctx.sampleRate), node, onPitch: null,
      update(q) { node.port.postMessage({ params: { ...q, key: Number(q.key), correct: true } }); return true; } };
    node.port.onmessage = e => { if (e.data && 'freq' in e.data && fx.onPitch) fx.onPitch(e.data); };
    return fx;
  },

  pitch(ctx, p) {
    const semis = q => q.semitones + q.fine / 100;
    if (p.mode === 'voice') {
      const node = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: { correct: false, shift: semis(p), formant: p.formant, mix: p.mix } } });
      return { input: node, output: node, latency: autotuneLatency(ctx.sampleRate), mode: 'voice',
        update(q) { if (q.mode !== 'voice') return false; node.port.postMessage({ params: { correct: false, shift: semis(q), formant: q.formant, mix: q.mix } }); return true; } };
    }
    const w = wetDry(ctx), lat = pitchLatency(ctx.sampleRate);
    const node = new AudioWorkletNode(ctx, 'lumalab-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ratio: Math.pow(2, semis(p) / 12) } });
    const dryDelay = ctx.createDelay(1); dryDelay.delayTime.value = lat;
    w.input.disconnect(); w.input.connect(dryDelay).connect(w.dry); w.input.connect(node).connect(w.wet); w.mix(p.mix, false);
    return { input: w.input, output: w.output, latency: lat, mode: 'any',
      update(q) { if (q.mode !== 'any') return false; node.port.postMessage({ ratio: Math.pow(2, semis(q) / 12) }); w.mix(q.mix); return true; } };
  },
};

/* ======================= 1.6.5 builders ======================= */
const fxNode = (ctx, kind, params, { key = false } = {}) => new AudioWorkletNode(ctx, 'lumalab-fx', { numberOfInputs: key ? 2 : 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { kind, params } });
const liveSet = (ctx, live) => (live ? (a, v) => set(a, v, ctx) : setNow);
/** worklet effect from dsp/fx.js, wet/dry mixed (dry delayed by nothing: these are zero-latency) */
function fxWorklet(ctx, kind, p, map = q => q, { key = false } = {}) {
  const w = wetDry(ctx), node = fxNode(ctx, kind, map(p), { key });
  w.input.connect(node).connect(w.wet); w.mix(p.mix ?? 1, false);
  return { input: w.input, output: w.output, node, keyInput: key ? 1 : undefined, update(q) { node.port.postMessage({ params: map(q) }); w.mix(q.mix ?? 1); return true; }, dispose() { node.port.close?.(); } };
}
function biquad(ctx, type, f, q = 0.707, g = 0) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g; return b; }
function series(...nodes) { nodes.reduce((a, b) => (a.connect(b), b)); return nodes; }

Object.assign(builders, {
  formant(ctx, p) {
    const prm = q => ({ correct: false, shift: 0, formant: q.formant, mix: q.mix });
    const node = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: prm(p) } });
    return { input: node, output: node, latency: autotuneLatency(ctx.sampleRate), update(q) { node.port.postMessage({ params: prm(q) }); return true; } };
  },

  doubler(ctx, p) {
    // ADT: two copies, each a delay line whose time is slowly modulated (= slight detune), panned apart
    const input = ctx.createGain(), output = ctx.createGain(); input.connect(output);
    const voices = [-1, 1].map((side, i) => {
      const d = ctx.createDelay(0.1), l = lfo(ctx, 0.31 + i * 0.17, 0), g = ctx.createGain(), pan = ctx.createStereoPanner();
      l.gain.connect(d.delayTime); input.connect(d).connect(g).connect(pan).connect(output); return { d, l, g, pan, side, i };
    });
    const apply = (q, live) => { const fn = liveSet(ctx, live); for (const v of voices) { fn(v.d.delayTime, q.delay / 1000 * (v.i ? 1.37 : 1)); fn(v.l.gain.gain, 0.0004 + q.detune * 0.0025); fn(v.g.gain, q.amount * 0.8); fn(v.pan.pan, v.side * q.spread); } };
    apply(p, false);
    return { input, output, update(q) { apply(q, true); return true; }, dispose() { voices.forEach(v => v.l.osc.stop()); } };
  },

  vocalcomp(ctx, p) {
    // detector ignores lows (no pumping on plosives), soft knee, make-up gain follows the amount
    const c = ctx.createDynamicsCompressor(), mk = ctx.createGain(); c.connect(mk);
    const T = { fast: [0.002, 0.06], medium: [0.008, 0.15], slow: [0.02, 0.35] };
    const apply = (q, live) => { const fn = liveSet(ctx, live), [a, r] = T[q.speed] || T.medium; fn(c.threshold, -10 - q.amount * 22); fn(c.ratio, 1.5 + q.amount * 5.5); fn(c.knee, 10); fn(c.attack, a); fn(c.release, r); fn(mk.gain, dbToLin(q.amount * 9 + q.output)); };
    apply(p, false);
    return { input: c, output: mk, node: c, latency: COMP_LOOKAHEAD, update(q) { apply(q, true); return true; } };
  },

  clarity(ctx, p) {
    const [hp, mud, pres, air] = series(biquad(ctx, 'highpass', 80), biquad(ctx, 'peaking', 320, 1.1), biquad(ctx, 'peaking', 3200, 0.9), biquad(ctx, 'highshelf', 9000));
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(mud.frequency, q.mudFreq); fn(mud.gain, -7 * q.amount); fn(pres.gain, 6 * q.amount * q.presence); fn(air.gain, 7 * q.amount * q.air); fn(hp.frequency, 60 + 60 * q.amount); };
    apply(p, false);
    return { input: hp, output: air, update(q) { apply(q, true); return true; } };
  },

  breath(ctx, p) { return fxWorklet(ctx, 'breath', p); },
  springReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'spring' }); },
  reverseReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'reverse' }); },
  convolution(ctx, p) {
    const inst = builders.reverb(ctx, { ...p, character: p.ir }), ir = p.ir;
    const up = inst.update; inst.update = q => (q.ir !== ir ? false : up({ ...q, character: q.ir })); return inst;
  },

  shimmer(ctx, p) {
    // reverb whose output is pitch-shifted up and fed back into the reverb (the delay node makes the loop legal)
    const w = wetDry(ctx), conv = ctx.createConvolver(), fb = ctx.createGain(), loopDelay = ctx.createDelay(0.2), lp = biquad(ctx, 'lowpass', 9000);
    const shifter = new AudioWorkletNode(ctx, 'lumalab-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { ratio: Math.pow(2, Number(p.interval) / 12) } });
    conv.normalize = false; let key = '';
    const ir = q => { const k = `${q.decay}|${q.damping}`; if (k !== key) { conv.buffer = impulse(ctx, { decay: q.decay, preDelay: 0.03, damping: q.damping, size: 0.9, character: 'hall' }); key = k; } };
    w.input.connect(conv); conv.connect(w.wet); conv.connect(shifter).connect(lp).connect(fb).connect(loopDelay).connect(conv); loopDelay.delayTime.value = 0.05;
    const apply = (q, live) => { ir(q); liveSet(ctx, live)(fb.gain, q.shimmer * 0.55); shifter.port.postMessage({ ratio: Math.pow(2, Number(q.interval) / 12) }); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { shifter.port.close?.(); } };
  },

  earlyRef(ctx, p) {
    const w = wetDry(ctx), taps = [0.007, 0.011, 0.017, 0.023, 0.031, 0.041, 0.053, 0.067], damp = biquad(ctx, 'lowpass', 8000);
    const out = ctx.createGain(); w.input.connect(damp);
    const nodes = taps.map((t, i) => { const d = ctx.createDelay(0.5), g = ctx.createGain(), pan = ctx.createStereoPanner(); damp.connect(d).connect(g).connect(pan).connect(out); return { d, g, pan, t, i }; });
    out.connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(damp.frequency, 16000 - q.damping * 12000); for (const n of nodes) { fn(n.d.delayTime, n.t * (0.4 + q.size * 2.2)); fn(n.g.gain, 0.75 * Math.pow(0.82, n.i)); fn(n.pan.pan, (n.i % 2 ? 1 : -1) * q.width * (0.4 + 0.6 * (n.i / nodes.length))); } w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },

  pingpong(ctx, p) { const i = builders.delay(ctx, { ...p, pingpong: 1 }), up = i.update; i.update = q => up({ ...q, pingpong: 1 }); return i; },
  digitalDelay(ctx, p) { const i = builders.delay(ctx, { ...p, tone: 20000, pingpong: 0 }), up = i.update; i.update = q => up({ ...q, tone: 20000, pingpong: 0 }); return i; },
  slapback(ctx, p) {
    // 1.7.7: its own single echo with the Tone filter ON the echo — on the shared delay the tone filter only sits in
    // the feedback loop, and with no feedback the Tone knob did nothing
    const w = wetDry(ctx), d = ctx.createDelay(1), lp = biquad(ctx, 'lowpass', p.tone), hp = biquad(ctx, 'highpass', 120, 0.6);
    series(w.input, d, lp, hp, w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(d.delayTime, q.time); fn(lp.frequency, q.tone); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },
  analogDelay(ctx, p) {
    const map = q => ({ time: q.time, feedback: q.feedback, tone: q.tone, drive: 0.15, wow: q.mod * 0.5, mix: q.mix });
    const i = builders.echo(ctx, map(p)), up = i.update; i.update = q => up(map(q)); return i;
  },
  dualDelay(ctx, p) {
    const w = wetDry(ctx), split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2), inG = ctx.createGain();
    inG.channelCount = 2; inG.channelCountMode = 'explicit'; w.input.connect(inG).connect(split);
    const sides = [0, 1].map(c => { const d = ctx.createDelay(2), t = biquad(ctx, 'lowpass', 7000), fb = ctx.createGain(); split.connect(d, c); d.connect(t).connect(fb).connect(d); t.connect(merge, 0, c); return { d, t, fb }; });
    merge.connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); sides.forEach((s, c) => { fn(s.d.delayTime, c ? q.timeR : q.timeL); fn(s.t.frequency, q.tone); fn(s.fb.gain, q.feedback); }); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },
  reverseDelay(ctx, p) { return fxWorklet(ctx, 'revdelay', p); },
  multitap(ctx, p) {
    const w = wetDry(ctx), tone = biquad(ctx, 'lowpass', 6000), out = ctx.createGain(); w.input.connect(tone);
    const taps = [1, 2, 3, 4].map((n, i) => { const d = ctx.createDelay(2), g = ctx.createGain(), pan = ctx.createStereoPanner(); tone.connect(d).connect(g).connect(pan).connect(out); return { n, d, g, pan, i }; });
    out.connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(tone.frequency, q.tone); for (const t of taps) { fn(t.d.delayTime, q['tap' + t.n]); fn(t.g.gain, Math.pow(q.decay, t.i)); fn(t.pan.pan, [-0.7, 0.7, -0.35, 0.35][t.i]); } w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },

  parametric(ctx, p) {
    const lc = biquad(ctx, 'highpass', 20), b = [1, 2, 3, 4].map(() => biquad(ctx, 'peaking', 1000)), hc = biquad(ctx, 'lowpass', 20000);
    series(lc, ...b, hc);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(lc.frequency, q.lowCut); fn(hc.frequency, Math.min(q.highCut, ctx.sampleRate / 2 - 100)); b.forEach((f, i) => { fn(f.frequency, q['f' + (i + 1)]); fn(f.gain, q['g' + (i + 1)]); fn(f.Q, q['q' + (i + 1)]); }); };
    apply(p, false);
    return { input: lc, output: hc, update(q) { apply(q, true); return true; } };
  },
  eq5(ctx, p) {
    const lo = biquad(ctx, 'lowshelf', 100), lm = biquad(ctx, 'peaking', 400, 1), md = biquad(ctx, 'peaking', 1200, 1), hm = biquad(ctx, 'peaking', 3500, 1), hi = biquad(ctx, 'highshelf', 9000);
    series(lo, lm, md, hm, hi);
    const apply = (q, live) => { const fn = liveSet(ctx, live); for (const [n, g, f] of [[lo, 'low', 'lowFreq'], [lm, 'lm', 'lmFreq'], [md, 'mid', 'midFreq'], [hm, 'hm', 'hmFreq'], [hi, 'high', 'highFreq']]) { fn(n.gain, q[g]); fn(n.frequency, q[f]); } };
    apply(p, false);
    return { input: lo, output: hi, update(q) { apply(q, true); return true; } };
  },
  eq8(ctx, p) {
    const bands = Array.from({ length: 8 }, (_, i) => biquad(ctx, i === 0 ? 'lowshelf' : i === 7 ? 'highshelf' : 'peaking', 1000, 1.1));
    series(...bands);
    const apply = (q, live) => { const fn = liveSet(ctx, live); bands.forEach((b, i) => { fn(b.gain, q['g' + (i + 1)]); fn(b.frequency, q['f' + (i + 1)]); }); };
    apply(p, false);
    return { input: bands[0], output: bands[7], update(q) { apply(q, true); return true; } };
  },
  dynamicEq(ctx, p) { return fxWorklet(ctx, 'dyneq', p); },
  bandpass(ctx, p) { return filter(ctx, 'bandpass', p); },
  notch(ctx, p) { return filter(ctx, 'notch', p); },

  multiband(ctx, p) {
    // 4th-order (two cascaded Butterworth) crossovers -> three compressors -> sum
    const input = ctx.createGain(), output = ctx.createGain(), mk = ctx.createGain(); mk.connect(output);
    const lp = f => [biquad(ctx, 'lowpass', f), biquad(ctx, 'lowpass', f)], hp = f => [biquad(ctx, 'highpass', f), biquad(ctx, 'highpass', f)];
    const lowLP = lp(200), midHP = hp(200), midLP = lp(4000), highHP = hp(4000);
    const comps = [0, 1, 2].map(() => { const c = ctx.createDynamicsCompressor(); c.knee.value = 6; c.connect(mk); return c; });
    series(input, ...lowLP, comps[0]); series(input, ...midHP, ...midLP, comps[1]); series(input, ...highHP, comps[2]);
    const T = [[0.02, 0.25], [0.008, 0.15], [0.003, 0.08]];
    const apply = (q, live) => { const fn = liveSet(ctx, live); [...lowLP, ...midHP].forEach(f => fn(f.frequency, q.lowX)); [...midLP, ...highHP].forEach(f => fn(f.frequency, q.highX));
      comps.forEach((c, i) => { fn(c.threshold, [q.lowThr, q.midThr, q.highThr][i]); fn(c.ratio, q.ratio); fn(c.attack, T[i][0]); fn(c.release, T[i][1]); }); fn(mk.gain, dbToLin(q.makeup)); };
    apply(p, false);
    return { input, output, latency: COMP_LOOKAHEAD, update(q) { apply(q, true); return true; } };
  },
  expander(ctx, p) { return fxWorklet(ctx, 'expander', p); },
  rider(ctx, p) { return fxWorklet(ctx, 'rider', p); },
  transient(ctx, p) { return fxWorklet(ctx, 'transient', p); },
  sidechain(ctx, p) { const i = fxWorklet(ctx, 'sidechain', p, q => q, { key: true }); i.sidechainFrom = p.source || ''; const up = i.update; i.update = q => ((q.source || '') !== i.sidechainFrom ? false : up(q)); return i; },
  maximizer(ctx, p) {
    // gain = -threshold into the limiter (20:1, soft-clip safety) with optional tube warmth before it
    const shp = cleanShaper(ctx), map = q => ({ gain: -q.threshold, ceiling: q.ceiling, release: q.release });
    const lim = builders.limiter(ctx, map(p)); shp.output.connect(lim.input);
    let last = -1; const curve = q => { if (q.character !== last) { shp.setCurve(driveCurve(q.character * 0.25, 'soft'), { autoGain: 1 }); last = q.character; } };
    curve(p);
    return { input: shp.input, output: lim.output, latency: lim.latency + shp.latency, update(q) { curve(q); return lim.update(map(q)); }, dispose() { shp.dispose(); lim.dispose(); } };
  },

  tremolo(ctx, p) {
    const input = ctx.createGain(), vca = ctx.createGain(); input.connect(vca);
    const osc = ctx.createOscillator(), depth = ctx.createGain(); osc.type = p.shape; osc.connect(depth).connect(vca.gain); osc.start();
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(osc.frequency, q.rate); fn(depth.gain, q.depth / 2); fn(vca.gain, 1 - q.depth / 2); if (osc.type !== q.shape) osc.type = q.shape; };
    apply(p, false);
    return { input, output: vca, update(q) { apply(q, true); return true; }, dispose() { osc.stop(); } };
  },
  vibrato(ctx, p) {
    const d = ctx.createDelay(0.05), l = lfo(ctx, p.rate, 0); l.gain.connect(d.delayTime);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(d.delayTime, 0.006); fn(l.gain.gain, q.depth * 0.004); fn(l.osc.frequency, q.rate); };
    apply(p, false);
    return { input: d, output: d, latency: 0.006, update(q) { apply(q, true); return true; }, dispose() { l.osc.stop(); } };
  },
  rotary(ctx, p) {
    // crossover at 800 Hz: horn (highs) and drum (lows) each get doppler (delay mod), amplitude mod and panning
    const w = wetDry(ctx), out = ctx.createGain(); out.connect(w.wet);
    const mk = (type, rateS, rateF) => {
      const f = biquad(ctx, type, 800), d = ctx.createDelay(0.02), am = ctx.createGain(), pan = ctx.createStereoPanner();
      const l = lfo(ctx, rateS, 0), la = ctx.createGain(), lp = ctx.createGain(); l.osc.connect(la).connect(am.gain); l.osc.connect(lp).connect(pan.pan);
      l.gain.connect(d.delayTime); w.input.connect(f).connect(d).connect(am).connect(pan).connect(out); d.delayTime.value = 0.003;
      return { l, la, lp, am, rateS, rateF };
    };
    const parts = [mk('highpass', 0.8, 6.7), mk('lowpass', 0.67, 5.8)];
    const apply = (q, live) => { const fn = liveSet(ctx, live); for (const r of parts) { fn(r.l.osc.frequency, q.speed === 'fast' ? r.rateF : r.rateS); fn(r.l.gain.gain, 0.0012 * q.depth); fn(r.la.gain, 0.35 * q.depth); fn(r.am.gain, 1 - 0.35 * q.depth); fn(r.lp.gain, 0.8 * q.depth); } w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { parts.forEach(r => r.l.osc.stop()); } };
  },
  autopan(ctx, p) {
    const pan = ctx.createStereoPanner(), l = lfo(ctx, p.rate, 0); l.gain.connect(pan.pan);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(l.osc.frequency, q.rate); fn(l.gain.gain, q.depth); };
    apply(p, false);
    return { input: pan, output: pan, update(q) { apply(q, true); return true; }, dispose() { l.osc.stop(); } };
  },

  lofi(ctx, p) {
    // narrow band + bitcrush + tape wobble (modulated delay)
    const w = wetDry(ctx), hp = biquad(ctx, 'highpass', 200), lp = biquad(ctx, 'lowpass', 4000), d = ctx.createDelay(0.05), l = lfo(ctx, 0.9, 0);
    const crush = fxNode(ctx, 'bitcrusher', { bits: p.bits, downsample: 1 + Math.round(p.amount * 3) }), shp = cleanShaper(ctx);
    l.gain.connect(d.delayTime); d.delayTime.value = 0.008;
    series(w.input, hp, lp, crush, shp.input); series(shp.output, d, w.wet);
    let lastAg = null;
    const apply = (q, live) => { const fn = liveSet(ctx, live); if (q.autoGain !== lastAg) { shp.setCurve(driveCurve(0.3, 'tube'), { autoGain: q.autoGain ?? 1 }); lastAg = q.autoGain; } fn(lp.frequency, q.tone); fn(hp.frequency, 80 + 300 * q.amount); fn(l.gain.gain, q.wobble * 0.0018); crush.port.postMessage({ params: { bits: q.bits, downsample: 1 + Math.round(q.amount * 3) } }); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, 0.008 + shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); l.osc.stop(); crush.port.close?.(); } };
  },
  radio(ctx, p) {
    const w = wetDry(ctx), hp = biquad(ctx, 'highpass', 450, 0.9), lp = biquad(ctx, 'lowpass', 3800, 0.9), shp = cleanShaper(ctx), out = ctx.createGain(), noise = fxNode(ctx, 'vinyl', { crackle: p.noise * 0.6, hiss: p.noise * 3, rumble: 0 }); // 1.7.7: start with the knob's noise (a port message can arrive after an offline export has started)
    series(w.input, hp, lp, shp.input); series(shp.output, noise, out, w.wet);
    let last = {};
    const apply = (q, live) => { if (q.drive !== last.drive || q.autoGain !== last.autoGain) { shp.setCurve(driveCurve(0.1 + q.drive * 0.5, 'hard'), { autoGain: q.autoGain ?? 1 }); last = { ...q }; } noise.port.postMessage({ params: { crackle: q.noise * 0.6, hiss: q.noise * 3, rumble: 0 } }); liveSet(ctx, live)(out.gain, +(q.autoGain ?? 1) ? 1 : dbToLin(-3 - q.drive * 4)); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); noise.port.close?.(); } };
  },
  telephone(ctx, p) {
    const w = wetDry(ctx), hp1 = biquad(ctx, 'highpass', 300, 1), hp2 = biquad(ctx, 'highpass', 300, 1), lp1 = biquad(ctx, 'lowpass', 3400, 1), lp2 = biquad(ctx, 'lowpass', 3400, 1), mid = biquad(ctx, 'peaking', 1500, 1, 4), shp = cleanShaper(ctx);
    series(w.input, hp1, hp2, lp1, lp2, mid, shp.input); shp.output.connect(w.wet);
    let last = {}; const apply = (q, live) => { if (q.drive !== last.drive || q.autoGain !== last.autoGain) { shp.setCurve(driveCurve(0.05 + q.drive * 0.4, 'tube'), { pre: 1.4, autoGain: q.autoGain ?? 1 }); last = { ...q }; } w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },
  robot(ctx, p) {
    // ring modulation (carrier into a gain's AudioParam) + short feedback comb for the metallic ring
    const w = wetDry(ctx), ring = ctx.createGain(), osc = ctx.createOscillator(), comb = ctx.createDelay(0.05), fb = ctx.createGain();
    ring.gain.value = 0; osc.connect(ring.gain); osc.start();
    w.input.connect(ring); ring.connect(comb); comb.connect(fb).connect(comb); comb.connect(w.wet); ring.connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(osc.frequency, q.freq); fn(comb.delayTime, 1 / Math.max(20, q.freq * 2)); fn(fb.gain, q.metal); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { osc.stop(); } };
  },
  alien(ctx, p) {
    const w = wetDry(ctx), prm = q => ({ correct: false, shift: q.pitch, formant: q.formant, mix: 1 });
    const ps = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: prm(p) } });
    const ring = ctx.createGain(), osc = ctx.createOscillator(), rg = ctx.createGain(), dry2 = ctx.createGain(), lat = autotuneLatency(ctx.sampleRate), dd = ctx.createDelay(1);
    ring.gain.value = 0; osc.frequency.value = 37; osc.connect(ring.gain); osc.start();
    w.input.disconnect(); w.input.connect(dd).connect(w.dry); dd.delayTime.value = lat;
    w.input.connect(ps); ps.connect(dry2).connect(w.wet); ps.connect(ring).connect(rg).connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); ps.port.postMessage({ params: prm(q) }); fn(rg.gain, q.ring); fn(dry2.gain, 1 - q.ring * 0.5); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: lat, update(q) { apply(q, true); return true; }, dispose() { osc.stop(); } };
  },
  deepVoice(ctx, p) {
    const w = wetDry(ctx), prm = q => ({ correct: false, shift: q.pitch, formant: q.formant, mix: 1 }), lat = autotuneLatency(ctx.sampleRate), dd = ctx.createDelay(1);
    const ps = new AudioWorkletNode(ctx, 'lumalab-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { params: prm(p) } });
    const low = biquad(ctx, 'lowshelf', 160), comp = ctx.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3;
    w.input.disconnect(); w.input.connect(dd).connect(w.dry); dd.delayTime.value = lat; series(w.input, ps, low, comp, w.wet);
    const apply = (q, live) => { ps.port.postMessage({ params: prm(q) }); liveSet(ctx, live)(low.gain, q.weight * 8); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: lat, update(q) { apply(q, true); return true; } };
  },
  brightVoice(ctx, p) {
    const map = q => ({ amount: q.amount, body: 0.1, presence: 0.5 + q.amount * 0.5, air: q.air });
    const w = wetDry(ctx), hp = biquad(ctx, 'highpass', 140), enh = builders.enhancer(ctx, map(p)); series(w.input, hp, enh.input); enh.output.connect(w.wet); w.mix(p.mix, false);
    return { input: w.input, output: w.output, update(q) { enh.update(map(q)); w.mix(q.mix); return true; } };
  },
  glitch(ctx, p) { return fxWorklet(ctx, 'stutter', p, q => ({ bpm: q.bpm, division: Number(q.division), slice: Number(q.division) / 2, chance: q.chance, glitch: 1, seed: q.seed })); },
  stutter(ctx, p) { return fxWorklet(ctx, 'stutter', p, q => ({ bpm: q.bpm, division: Number(q.division), slice: Number(q.slice), chance: q.chance, glitch: 0 })); },
  tapestop(ctx, p) { return fxWorklet(ctx, 'tapestop', p, q => ({ bpm: q.bpm, every: Number(q.every), length: Number(q.length), curve: q.curve })); },
  vinyl(ctx, p) {
    const w = wetDry(ctx), hp = biquad(ctx, 'highpass', 40), lp = biquad(ctx, 'lowpass', 7000), d = ctx.createDelay(0.05), l = lfo(ctx, 0.55, 0), n = fxNode(ctx, 'vinyl', { crackle: p.crackle, hiss: p.hiss, rumble: 0.3 });
    l.gain.connect(d.delayTime); d.delayTime.value = 0.006; series(w.input, hp, lp, d, n, w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(lp.frequency, q.tone); fn(l.gain.gain, q.wow * 0.0012); n.port.postMessage({ params: { crackle: q.crackle, hiss: q.hiss, rumble: 0.3 } }); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: 0.006, update(q) { apply(q, true); return true; }, dispose() { l.osc.stop(); n.port.close?.(); } };
  },
  bitcrusher(ctx, p) { return fxWorklet(ctx, 'bitcrusher', p); },
  overdrive(ctx, p) {
    const w = wetDry(ctx), push = biquad(ctx, 'peaking', 800, 0.8, 6), pre = ctx.createGain(), shp = cleanShaper(ctx), tone = biquad(ctx, 'lowpass', 4000), out = ctx.createGain();
    series(w.input, push, pre, shp.input); series(shp.output, tone, out, w.wet);
    let last = {}; const apply = (q, live) => { const fn = liveSet(ctx, live); if (q.drive !== last.drive || q.autoGain !== last.autoGain) { shp.setCurve(driveCurve(q.drive * 0.6, 'tube'), { pre: (1 + q.drive * 4) * 1.4, autoGain: q.autoGain ?? 1 }); last = { ...q }; } fn(pre.gain, 1 + q.drive * 4); fn(tone.frequency, q.tone); fn(out.gain, dbToLin(q.output)); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },
  fuzz(ctx, p) {
    const w = wetDry(ctx), pre = ctx.createGain(), shp = cleanShaper(ctx), tone = biquad(ctx, 'lowpass', 3000), out = ctx.createGain();
    series(w.input, pre, shp.input); series(shp.output, tone, out, w.wet);
    let last = {}; const apply = (q, live) => { const fn = liveSet(ctx, live); if (q.fuzz !== last.fuzz || q.autoGain !== last.autoGain) { shp.setCurve(driveCurve(0.3 + q.fuzz * 0.7, 'fuzz'), { pre: 2 + q.fuzz * 10, autoGain: q.autoGain ?? 1 }); last = { ...q }; } fn(pre.gain, 2 + q.fuzz * 10); fn(tone.frequency, q.tone); fn(out.gain, dbToLin(q.output)); w.mix(q.mix, live); };
    apply(p, false);
    return { input: w.input, output: w.output, latency: alignDry(ctx, w, shp.latency), update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },
});

/* ======================= 1.7.0 Studio rack builders ======================= */
// Each maps its 0..1 knobs onto one of the engines above; nothing here is a fake control.
/** wrap an inner builder whose parameters are derived from the knobs */
function mapped(inner, map) {
  return { ...inner, update(q, item) { return inner.update(map(q), item); }, dispose() { inner.dispose?.(); } };
}
const HARMONY_OFF = Object.fromEntries(HARMONY_VOICES.map(([k]) => [k, 0]));
const rackMaps = {
  deEsser: q => ({ frequency: 4000 + q.tone * 6000, threshold: -12 - q.amount * 36, amount: 1.5 + q.amount * 14.5 }),
  chorusPro: q => ({ rate: 0.15 + q.speed * 3.85, depth: q.depth, delay: 14, mix: 0.5 }),
  eqTone: q => ({ low: q.low, lowFreq: 120, mid: q.mid, midFreq: 1500, midQ: 0.8, high: q.high, highFreq: 6000 }),
  roomVerb: q => ({ mix: q.amount * 0.75, decay: 0.3 + q.length * 5.7, preDelay: 0.008 + q.length * 0.03, damping: q.darkness, size: 0.15 + q.length * 0.85 }),
  mDelay: q => ({ time: 0.04 + q.time * 0.96, feedback: q.feedback * 0.85, tone: 7500 - q.feedback * 3500, mix: q.amount, pingpong: 1 }),
};
/** Filter knob: 0 = low-pass at 200 Hz … 0.5 = open … 1 = high-pass at 4 kHz */
export function sweepFilterSettings(cutoff, resonance) {
  const c = Math.max(0, Math.min(1, cutoff)), Q = 0.707 + Math.max(0, Math.min(1, resonance)) * 7, dead = Math.abs(c - 0.5) < 0.03;
  if (dead) return { lp: 20000, hp: 10, lpQ: 0.707, hpQ: 0.707 };
  return c < 0.5 ? { lp: 200 * Math.pow(100, c / 0.5), hp: 10, lpQ: Q, hpQ: 0.707 } : { lp: 20000, hp: 10 * Math.pow(400, (c - 0.5) / 0.5), lpQ: 0.707, hpQ: Q };
}
/** Balancer: threshold / ratio from Amount, automatic make-up + Volume trim */
export function balancerSettings(amount, volume) {
  const threshold = -8 - amount * 30, ratio = 1.5 + amount * 6;
  return { threshold, ratio, makeupDb: -threshold * (1 - 1 / ratio) * 0.35 + (volume - 0.5) * 24 };
}
/** Punch grit curve: exactly linear at 0, blends into an asymmetric tube curve */
function gritCurve(g, n = 2048) {
  const c = new Float32Array(n), t = driveCurve(0.12 + g * 0.6, 'tube', n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = (1 - g) * x + g * t[i]; }
  return c;
}
Object.assign(builders, {
  deEsser(ctx, p) { return mapped(builders.deesser(ctx, rackMaps.deEsser(p)), rackMaps.deEsser); },
  chorusPro(ctx, p) { return mapped(builders.chorus(ctx, rackMaps.chorusPro(p)), rackMaps.chorusPro); },
  eqTone(ctx, p) { return mapped(builders.eq3(ctx, rackMaps.eqTone(p)), rackMaps.eqTone); },
  roomVerb(ctx, p) { return mapped(builders.reverb(ctx, rackMaps.roomVerb(p)), rackMaps.roomVerb); },
  mDelay(ctx, p) { return mapped(builders.delay(ctx, rackMaps.mDelay(p)), rackMaps.mDelay); },
  noiseRemover(ctx, p) {
    const hp = biquad(ctx, 'highpass', 70, 0.6);
    const map = q => ({ threshold: -62 + q.amount * 36, ratio: 1.5 + q.amount * 3, attack: 2, release: 40 + q.fade * 600, range: -(4 + q.amount * 40) }); // 1.7.7: threshold sits above a phone's noise floor from Amount 30 % up (it never closed at the default before)
    const node = fxNode(ctx, 'expander', map(p)); hp.connect(node);
    const apply = (q, live) => liveSet(ctx, live)(hp.frequency, 40 + q.amount * 50);
    apply(p, false);
    return { input: hp, output: node, node, update(q) { apply(q, true); node.port.postMessage({ params: map(q) }); return true; }, dispose() { node.port.close?.(); } };
  },
  sweepFilter(ctx, p) {
    const lp = biquad(ctx, 'lowpass', 20000), hp = biquad(ctx, 'highpass', 10); lp.connect(hp);
    const apply = (q, live) => { const fn = liveSet(ctx, live), st = sweepFilterSettings(q.cutoff, q.resonance); fn(lp.frequency, st.lp); fn(hp.frequency, st.hp); fn(lp.Q, st.lpQ); fn(hp.Q, st.hpQ); };
    apply(p, false);
    return { input: lp, output: hp, update(q) { apply(q, true); return true; } };
  },
  balancer(ctx, p) {
    const c = ctx.createDynamicsCompressor(), mk = ctx.createGain(); c.knee.value = 10; c.attack.value = 0.008; c.release.value = 0.2; c.connect(mk);
    const apply = (q, live) => { const fn = liveSet(ctx, live), st = balancerSettings(q.amount, q.volume); fn(c.threshold, st.threshold); fn(c.ratio, st.ratio); fn(mk.gain, dbToLin(st.makeupDb)); };
    apply(p, false);
    // 1.8.0: DynamicsCompressorNode delays its output by a fixed 6 ms look-ahead. It was not reported, so every chain
    // with a compressor (all Hip Hop styles) played 6 ms late and its mix / Blend combed against the dry voice
    return { input: c, output: mk, node: c, latency: COMP_LOOKAHEAD, reduction: () => c.reduction, update(q) { apply(q, true); return true; } };
  },
  punch(ctx, p) {
    const map = q => ({ attack: q.punch * 0.9, sustain: -q.punch * 0.25, speed: 0.4 });
    const tr = fxNode(ctx, 'transient', map(p)), shp = cleanShaper(ctx), out = ctx.createGain();
    tr.connect(shp.input); shp.output.connect(out);
    let lastGrit = -1;
    const apply = (q, live) => {
      if (Math.abs(q.grit - lastGrit) > 1e-4) { shp.setCurve(gritCurve(q.grit), { autoGain: 1 }); lastGrit = q.grit; }
      liveSet(ctx, live)(out.gain, dbToLin((q.volume - 0.5) * 24));
    };
    apply(p, false);
    return { input: tr, output: out, node: tr, latency: shp.latency, update(q) { tr.port.postMessage({ params: map(q) }); apply(q, true); return true; }, dispose() { shp.dispose(); tr.port.close?.(); } };
  },
  tunePro(ctx, p) {
    const sig = q => { const st = tuneStyle(q.style); return `${st.harmony ? q.style : ''}|${st.highpass ? 'hp' : ''}`; };
    const atP = q => { const st = tuneStyle(q.style, q.strength); return { key: Number(q.key), scale: q.scale, strength: st.strength, speed: st.speed, humanize: st.humanize, formant: st.formant, shift: 0, mix: 1 }; };
    const hP = q => { const st = tuneStyle(q.style, q.strength); return { ...HARMONY_OFF, ...st.harmony, lead: 1, blend: 1, inKey: 1, key: Number(q.key), scale: q.scale }; };
    const at = builders.autotune(ctx, atP(p)), st = tuneStyle(p.style, p.strength), s0 = sig(p);
    let output = at.output, latency = at.latency, harm = null;
    if (st.harmony) { harm = builders.harmony(ctx, hP(p)); at.output.connect(harm.input); output = harm.output; latency += harm.latency; }
    if (st.highpass) { const hp = biquad(ctx, 'highpass', st.highpass, 0.707); output.connect(hp); output = hp; }
    const inst = { input: at.input, output, latency, node: at.node,
      update(q) { if (sig(q) !== s0) return false; at.update(atP(q)); if (harm && harm.update(hP(q)) === false) return false; return true; },
      dispose() { harm?.dispose?.(); } };
    Object.defineProperty(inst, 'onPitch', { get: () => at.onPitch, set: v => { at.onPitch = v; } });
    return inst;
  },
});

// 1.7.1 professional effects (all real Web Audio DSP, live-updatable without clicks)
Object.assign(builders, {
  proReverb(ctx, p) {
    // input -> [low cut -> high cut] -> feed (Freeze closes it) -> convolution reverb (wet only) + early reflections -> M/S width -> wet
    const w = wetDry(ctx), lc = biquad(ctx, 'highpass', p.lowCut, 0.707), hc = biquad(ctx, 'lowpass', p.highCut, 0.707), feed = ctx.createGain();
    const rv = q => ({ mix: 1, decay: +q.freeze ? 12 : q.decay, preDelay: q.preDelay, damping: q.damping, size: q.size, character: q.character || 'room' });
    const core = builders.reverb(ctx, rv(p)), er = builders.earlyRef(ctx, { mix: 1, size: p.size, damping: p.damping, width: 1 }), erG = ctx.createGain();
    const wid = builders.widener(ctx, { width: p.width, haas: 0 }), sum = ctx.createGain();
    w.input.connect(lc).connect(hc).connect(feed); feed.connect(core.input); core.output.connect(sum); feed.connect(er.input); er.output.connect(erG).connect(sum);
    sum.connect(wid.input); wid.output.connect(w.wet);
    const apply = (q, live) => {
      const fn = liveSet(ctx, live); fn(lc.frequency, q.lowCut); fn(hc.frequency, Math.min(q.highCut, ctx.sampleRate / 2 - 100)); fn(feed.gain, +q.freeze ? 0 : 1);
      fn(erG.gain, q.early * 0.8); w.mix(q.mix, live); wid.update({ width: q.width, haas: 0 });
      if (live) { core.update(rv(q)); er.update({ mix: 1, size: q.size, damping: q.damping, width: 1 }); }
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { if ((q.character || 'room') !== (p.character || 'room')) return false; apply(q, true); return true; }, dispose() { core.dispose?.(); } };
  },
  proDelay(ctx, p) {
    // input -> low cut -> stereo delay (feedback darkened by High cut, optional ping-pong) -> width -> wet
    const w = wetDry(ctx), lc = biquad(ctx, 'highpass', p.lowCut, 0.707);
    const dq = q => ({ time: delaySeconds(q), feedback: q.feedback, tone: Math.min(q.highCut, 20000), mix: 1, pingpong: +q.pingpong });
    const core = builders.delay(ctx, dq(p)), wid = builders.widener(ctx, { width: 0.6 + p.width * 1.0, haas: p.width * 8 });
    w.input.connect(lc).connect(core.input); core.output.connect(wid.input); wid.output.connect(w.wet);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(lc.frequency, q.lowCut); w.mix(q.mix, live); if (live) core.update(dq(q)); wid.update({ width: 0.6 + q.width, haas: q.width * 8 }); };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },
  proComp(ctx, p) {
    // DynamicsCompressor (6 ms look-ahead) + make-up; the parallel dry path is delayed by the same 6 ms so Mix never combs
    const input = ctx.createGain(), c = ctx.createDynamicsCompressor(), mk = ctx.createGain(), wet = ctx.createGain(), dry = ctx.createGain(), dd = ctx.createDelay(0.05), output = ctx.createGain();
    dd.delayTime.value = 0.006; input.connect(c).connect(mk).connect(wet).connect(output); input.connect(dd).connect(dry).connect(output);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(c.threshold, q.threshold); fn(c.ratio, q.ratio); fn(c.attack, q.attack / 1000); fn(c.release, q.release / 1000); fn(c.knee, q.knee); fn(mk.gain, dbToLin(q.makeup)); fn(wet.gain, q.mix); fn(dry.gain, 1 - q.mix); };
    apply(p, false);
    return { input, output, node: c, latency: COMP_LOOKAHEAD, reduction: () => c.reduction, update(q) { apply(q, true); return true; } };
  },
  eq10(ctx, p) {
    const hp = biquad(ctx, 'highpass', p.hp, 0.707), bands = EQ10_BANDS.map(f => biquad(ctx, 'peaking', f, 1.1, 0)), lp = biquad(ctx, 'lowpass', p.lp, 0.707);
    series(hp, ...bands, lp);
    const apply = (q, live) => { const fn = liveSet(ctx, live); fn(hp.frequency, q.hp); fn(lp.frequency, Math.min(q.lp, ctx.sampleRate / 2 - 100)); bands.forEach((b, i) => { const n = i + 1; fn(b.frequency, Math.min(q['f' + n], ctx.sampleRate / 2 - 100)); fn(b.gain, q['g' + n]); fn(b.Q, q['q' + n]); }); };
    apply(p, false);
    return { input: hp, output: lp, filters: [hp, ...bands, lp], update(q) { apply(q, true); return true; } };
  },
  exciter(ctx, p) {
    const input = ctx.createGain(), output = ctx.createGain(), hp1 = biquad(ctx, 'highpass', p.freq, 0.707), shp = cleanShaper(ctx), hp2 = biquad(ctx, 'highpass', p.freq, 0.707), amt = ctx.createGain();
    const direct = ctx.createDelay(0.05); direct.delayTime.value = shp.latency; // 1.8.0: harmonics land on the voice, not 4 ms after it
    input.connect(direct).connect(output); input.connect(hp1).connect(shp.input); shp.output.connect(hp2).connect(amt).connect(output);
    let last = {};
    const apply = (q, live) => { const fn = liveSet(ctx, live); if (q.drive !== last.drive) shp.setCurve(driveCurve(0.2 + q.drive * 0.6, 'tube'), { pre: 1 }); fn(hp1.frequency, q.freq); fn(hp2.frequency, q.freq); fn(amt.gain, q.amount * 0.9); last = { ...q }; };
    apply(p, false);
    return { input, output, latency: shp.latency, update(q) { apply(q, true); return true; }, dispose() { shp.dispose(); } };
  },
});

// One harmony voice: fixed interval, optionally snapped to the key/scale (diatonic harmony), fully wet.
function voiceParams(q, iv) { return +q.inKey ? { correct: false, harmonize: true, shift: iv, key: Number(q.key), scale: q.scale, speed: 15, formant: 0, mix: 1 } : { correct: false, harmonize: false, shift: iv, formant: 0, mix: 1 }; }

function filter(ctx, type, p) {
  const f = ctx.createBiquadFilter(); f.type = type;
  const apply = (q, live) => { const fn = live ? (a, v) => set(a, v, ctx) : setNow; fn(f.frequency, q.frequency); fn(f.Q, q.q); };
  apply(p, false);
  return { input: f, output: f, update(q) { apply(q, true); return true; } };
}

/** Build one effect instance. Disabled effects are not built (true bypass). */
export function buildEffect(ctx, fx) {
  if (fx.type === 'custom') return Object.assign(buildCustom(ctx, fx), { type: 'custom', tempoSync: false });
  const b = builders[fx.type];
  if (!b) throw new Error('Unknown effect ' + fx.type);
  const def = EFFECTS[fx.type], params = fullParams(def, fx.params); // older projects: fill new params
  let inst = b(ctx, params);
  inst.latency = inst.latency || 0;
  if (def?.autoMix) inst = withMix(ctx, inst, params.mix ?? 1);
  // 1.7.7: knob moves get the same treatment as the build — missing / non-numeric values become the defaults — so an
  // effect stored by an older version (or a preset without every key) can't throw when a knob is moved
  const raw = inst.update.bind(inst);
  inst.update = (q, item) => raw(fullParams(def, q), item);
  inst.type = fx.type; inst.tempoSync = !!def?.tempoSync;
  return inst;
}
const defaultsOf = def => Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, p.def]));
/** every catalogue parameter present, numeric knobs as finite numbers (strings from inputs are converted) */
export function fullParams(def, q = {}) {
  if (!def) return { ...q };
  const out = { ...defaultsOf(def), ...q };
  for (const [k, p] of Object.entries(def.params)) {
    const v = out[k];
    if (p.type === 'choice') { if (v === undefined || v === null || v === '') out[k] = p.def; else if (typeof p.def === 'number' && Number.isFinite(+v)) out[k] = +v; continue; }
    if (p.type === 'track') continue;
    const n = typeof v === 'number' ? v : (v === '' || v === null || v === undefined ? NaN : +v);
    out[k] = Number.isFinite(n) ? n : p.def;
  }
  return out;
}
/** 1.6.5: wet/dry around an effect that has no mix of its own; the dry path is delayed by the effect's latency */
function withMix(ctx, inner, mix) {
  const w = wetDry(ctx), dd = ctx.createDelay(1); dd.delayTime.value = inner.latency || 0;
  w.input.disconnect(); w.input.connect(dd).connect(w.dry); w.input.connect(inner.input); inner.output.connect(w.wet); w.mix(mix, false);
  return { ...inner, input: w.input, output: w.output, inner, update(q, item) { const r = inner.update(q, item); if (r === false) return false; w.mix(q.mix ?? 1); return true; }, dispose() { inner.dispose?.(); } };
}

/**
 * 1.6.5 Custom FX: a rack of catalogue effects in series or in parallel, each with its own mix and level, macro knobs
 * resolved by model/custom-fx.js, an overall mix (dry path latency-matched) and output gain.
 *   serial:   in -> [slot: dry(delayed) + wet(effect -> level)] -> [slot] … -> wet
 *   parallel: in -> each slot -> weight -> align delay (to the slowest branch) -> sum -> wet
 */
function buildCustom(ctx, fx) {
  const def = fx.custom || { slots: [], macros: [], routing: 'serial' };
  const fn = (a, v) => set(a, v, ctx);
  const resolved = resolveSlots(def, fx.params || {});
  const w = wetDry(ctx), outG = ctx.createGain(); w.output.connect(outG);
  const slots = [];
  resolved.forEach((r, i) => {
    if (!r.enabled) return;
    try { const inst = buildEffect(ctx, { type: r.type, params: r.params }); slots.push({ i, inst, lat: inst.latency || 0 }); }
    catch (e) { console.warn('custom slot failed', r.type, e); }
  });
  const latency = rackLatency(def.routing, slots.map(x => x.lat));
  w.input.disconnect(); const dd = ctx.createDelay(Math.max(1, latency + 0.01)); dd.delayTime.value = latency; w.input.connect(dd).connect(w.dry);
  if (def.routing === 'parallel') {
    const sum = ctx.createGain(); sum.connect(w.wet);
    for (const x of slots) {
      x.weight = ctx.createGain(); x.align = ctx.createDelay(Math.max(1, latency + 0.01)); x.align.delayTime.value = latency - x.lat;
      w.input.connect(x.inst.input); x.inst.output.connect(x.weight).connect(x.align).connect(sum);
    }
    if (!slots.length) w.input.connect(sum);
  } else {
    let node = w.input;
    for (const x of slots) {
      const sw = wetDry(ctx), sd = ctx.createDelay(1); sd.delayTime.value = x.lat; x.level = ctx.createGain(); x.sw = sw;
      sw.input.disconnect(); sw.input.connect(sd).connect(sw.dry); sw.input.connect(x.inst.input); x.inst.output.connect(x.level).connect(sw.wet);
      node.connect(sw.input); node = sw.output;
    }
    node.connect(w.wet);
  }
  const apply = (q, rs, isLive) => {
    const f = isLive ? fn : setNow;
    if (def.routing === 'parallel') { const wts = parallelWeights(rs); for (const x of slots) f(x.weight.gain, wts[x.i]); }
    else for (const x of slots) { x.sw.mix(rs[x.i].mix, isLive); f(x.level.gain, dbToLin(rs[x.i].level)); }
    w.mix(q.mix ?? 1, isLive); f(outG.gain, dbToLin(q.output ?? 0));
  };
  apply(fx.params || {}, resolved, false);
  return {
    input: w.input, output: outG, latency, slots,
    update(q, item) {
      const d = item?.custom || def, rs = resolveSlots(d, q);
      for (const x of slots) if (x.inst.update({ ...rs[x.i].params }) === false) return false;
      apply(q, rs, true); return true;
    },
    dispose() { for (const x of slots) { try { x.inst.dispose?.(); } catch { /* */ } } },
  };
}

/**
 * Build an effect chain between `input` and `output` nodes.
 * @returns {{instances: object[], latency: number}}
 */
export function buildChain(ctx, fxList, input, output) {
  const instances = [];
  let node = input, latency = 0;
  for (const fx of fxList || []) {
    if (!fx.enabled) continue;
    try {
      const inst = buildEffect(ctx, fx);
      inst.id = fx.id;
      if ('trim' in fx) withTrim(ctx, inst, fx.trim); // 1.8.5 preset level match: a make-up / trim gain after this effect
      node.connect(inst.input); node = inst.output; latency += inst.latency; instances.push(inst);
    } catch (e) { console.warn('effect failed', fx.type, e); }
  }
  node.connect(output);
  return { instances, latency };
}

/**
 * 1.8.5 loudness-matched presets: an effect item can carry `trim` (dB, ±24) — a gain right after the effect, set by the
 * preset / Vocal Style level table (model/preset-levels.js) so every preset plays at the same loudness as your dry
 * voice. It is part of the chain data, so live monitoring, playback, freeze and export all apply the same number.
 * Knob moves (Vocal Style Intensity) update it in place with a short ramp — no rebuild, no zipper noise.
 */
export const trimLin = db => Math.pow(10, Math.max(-24, Math.min(24, Number.isFinite(+db) ? +db : 0)) / 20);
function withTrim(ctx, inst, db) {
  const g = ctx.createGain(); g.gain.value = trimLin(db);
  inst.output.connect(g); inst.output = g; inst.trimNode = g;
  const up = inst.update;
  inst.update = (q, item) => { const r = up(q, item); if (r === false) return false; if (item && 'trim' in item) set(g.gain, trimLin(item.trim), ctx); return r; };
  const dis = inst.dispose; inst.dispose = () => { dis?.(); try { g.disconnect(); } catch { /* */ } };
  return inst;
}

export function disposeChain(chain) {
  for (const i of chain?.instances || []) { try { i.dispose?.(); } catch { /* ignore */ } try { i.output.disconnect(); } catch { /* ignore */ } try { i.input.disconnect(); } catch { /* ignore */ } }
}
export const EFFECT_TYPES = Object.keys(builders);
