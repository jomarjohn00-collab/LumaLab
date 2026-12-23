// Web Audio implementations of every effect in model/effects-def.js. Each builder works on any BaseAudioContext
// (live AudioContext and OfflineAudioContext for export/mastering) and returns
//   { input, output, update(params) -> bool (false = needs rebuild), latency (seconds), dispose() }
import { generateImpulse, driveCurve } from '../dsp/generators.js';
import { Psola } from '../dsp/psola.js';
import { DelayLinePitchShifter } from '../dsp/pitchshift.js';
import { dbToLin } from '../dsp/dynamics.js';
import { HARMONY_VOICES } from '../model/effects-def.js';

const workletReady = new WeakMap();
export function ensureWorklets(ctx) {
  if (!workletReady.has(ctx)) workletReady.set(ctx, ctx.audioWorklet.addModule(new URL('./worklets.js', import.meta.url)));
  return workletReady.get(ctx);
}

const latencyCache = {};
const autotuneLatency = sr => (latencyCache['a' + sr] ??= new Psola(sr, { minFreq: 60 }).latency / sr);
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

const set = (param, v, ctx) => { try { param.setTargetAtTime(v, ctx.currentTime, 0.015); } catch { param.value = v; } };
const setNow = (param, v) => { param.value = v; };

function wetDry(ctx) {
  const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
  input.connect(dry).connect(output); wet.connect(output);
  return { input, output, dry, wet, mix(m, live = true) { const fn = live ? (p, v) => set(p, v, ctx) : setNow; fn(dry.gain, Math.cos(m * Math.PI / 2)); fn(wet.gain, Math.sin(m * Math.PI / 2)); } };
}

function lfo(ctx, rate, depth, type = 'sine') {
  const osc = ctx.createOscillator(), g = ctx.createGain();
  osc.type = type; osc.frequency.value = rate; g.gain.value = depth; osc.connect(g); osc.start();
  return { osc, gain: g };
}

const builders = {
  reverb(ctx, p) {
    const w = wetDry(ctx), conv = ctx.createConvolver();
    conv.normalize = false; conv.buffer = impulse(ctx, p);
    w.input.connect(conv).connect(w.wet); w.mix(p.mix, false);
    let last = { ...p };
    return { input: w.input, output: w.output, update(q) {
      w.mix(q.mix);
      if (q.decay !== last.decay || q.preDelay !== last.preDelay || q.damping !== last.damping || q.size !== last.size) conv.buffer = impulse(ctx, q);
      last = { ...q }; return true;
    } };
  },

  studioReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'studio' }); },
  hallReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'hall' }); },
  plateReverb(ctx, p) { return builders.reverb(ctx, { ...p, character: 'plate' }); },
  pitchcorrect(ctx, p) { return builders.autotune(ctx, { ...p, formant: 0, shift: 0 }); },

  echo(ctx, p) {
    // tape echo: delay line whose feedback loop runs through band-limiting filters and a soft saturator, so every
    // repeat is darker and grittier; a slow LFO on the delay time adds wow/flutter
    const w = wetDry(ctx), d = ctx.createDelay(2), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), sh = ctx.createWaveShaper(), fb = ctx.createGain(), pre = ctx.createGain();
    hp.type = 'highpass'; hp.frequency.value = 160; lp.type = 'lowpass'; sh.oversample = '2x';
    const wow = lfo(ctx, 0.6, 0), flutter = lfo(ctx, 6.5, 0);
    wow.gain.connect(d.delayTime); flutter.gain.connect(d.delayTime);
    w.input.connect(pre).connect(d); d.connect(hp).connect(lp).connect(sh); sh.connect(fb).connect(d); sh.connect(w.wet);
    let lastDrive = -1;
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(d.delayTime, q.time); fn(lp.frequency, q.tone); fn(fb.gain, q.feedback); fn(pre.gain, 1 + q.drive);
      fn(wow.gain.gain, q.wow * 0.0025); fn(flutter.gain.gain, q.wow * 0.0004);
      if (q.drive !== lastDrive) { sh.curve = driveCurve(0.05 + q.drive * 0.5, 'soft'); lastDrive = q.drive; }
      w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; }, dispose() { try { wow.osc.stop(); flutter.osc.stop(); } catch { /* */ } } };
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
    // input gain -> 20:1 compressor (Web Audio's built-in ~6 ms look-ahead) with threshold at the ceiling -> soft clipper
    // scaled so its knee sits just under the ceiling (guarantees no overs) -> back to unity
    const inG = ctx.createGain(), c = ctx.createDynamicsCompressor(), up = ctx.createGain(), sh = ctx.createWaveShaper(), down = ctx.createGain();
    c.ratio.value = 20; c.knee.value = 0; c.attack.value = 0.001;
    const curve = new Float32Array(1025); for (let i = 0; i < 1025; i++) { const x = (i / 512) - 1, a = Math.abs(x); curve[i] = Math.sign(x) * (a < 0.9 ? a : 0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1)); }
    sh.curve = curve; sh.oversample = '4x';
    inG.connect(c).connect(up).connect(sh).connect(down);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow, ceil = dbToLin(q.ceiling);
      fn(inG.gain, dbToLin(q.gain)); fn(c.threshold, q.ceiling - 0.5); fn(c.release, q.release / 1000); fn(up.gain, 1 / ceil); fn(down.gain, ceil);
    };
    apply(p, false);
    return { input: inG, output: down, node: c, update(q) { apply(q, true); return true; } };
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
    xhp.type = xhp2.type = 'highpass'; xhp.frequency.value = 3000; xhp2.frequency.value = 2500; xsh.curve = driveCurve(0.6, 'tube'); xsh.oversample = '2x';
    hp.connect(xhp).connect(xsh).connect(xhp2).connect(xg).connect(output);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow, a = q.amount;
      fn(body.gain, q.body * 3 * a * 2); fn(pres.gain, q.presence * 6 * a * 1.4); fn(air.gain, q.air * 7 * a * 1.4);
      fn(comp.threshold, -14 - a * 12); fn(comp.ratio, 1.5 + a * 2.5); fn(mk.gain, dbToLin(a * 4)); fn(xg.gain, a * q.air * 0.12);
    };
    apply(p, false);
    return { input, output, update(q) { apply(q, true); return true; } };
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
    const w = wetDry(ctx), pre = ctx.createGain(), sh = ctx.createWaveShaper(), tone = ctx.createBiquadFilter(), out = ctx.createGain();
    sh.oversample = '4x'; tone.type = 'lowpass';
    w.input.connect(pre).connect(sh).connect(tone).connect(out).connect(w.wet);
    let last = {};
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      if (q.drive !== last.drive || q.type !== last.type) sh.curve = driveCurve(q.drive, q.type);
      fn(pre.gain, 1 + q.drive * 3); fn(tone.frequency, q.tone); fn(out.gain, dbToLin(q.output)); w.mix(q.mix, live); last = { ...q };
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },

  saturation(ctx, p) {
    const w = wetDry(ctx), sh = ctx.createWaveShaper(), out = ctx.createGain();
    sh.oversample = '2x';
    w.input.connect(sh).connect(out).connect(w.wet);
    let lastDrive = -1;
    const apply = (q, live) => {
      if (q.drive !== lastDrive) { sh.curve = driveCurve(q.drive * 0.35, 'tube'); lastDrive = q.drive; }
      (live ? (a, v) => set(a, v, ctx) : setNow)(out.gain, dbToLin(q.output)); w.mix(q.mix, live);
    };
    apply(p, false);
    return { input: w.input, output: w.output, update(q) { apply(q, true); return true; } };
  },

  compressor(ctx, p) {
    const c = ctx.createDynamicsCompressor(), mk = ctx.createGain();
    c.connect(mk);
    const apply = (q, live) => {
      const fn = live ? (a, v) => set(a, v, ctx) : setNow;
      fn(c.threshold, q.threshold); fn(c.ratio, q.ratio); fn(c.attack, q.attack / 1000); fn(c.release, q.release / 1000); fn(c.knee, q.knee); fn(mk.gain, dbToLin(q.makeup));
    };
    apply(p, false);
    return { input: c, output: mk, node: c, update(q) { apply(q, true); return true; } };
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
    return { input, output, update(q) { apply(q, true); return true; } };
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
  const b = builders[fx.type];
  if (!b) throw new Error('Unknown effect ' + fx.type);
  const inst = b(ctx, { ...fx.params });
  inst.latency = inst.latency || 0;
  inst.type = fx.type;
  return inst;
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
      node.connect(inst.input); node = inst.output; latency += inst.latency; instances.push(inst);
    } catch (e) { console.warn('effect failed', fx.type, e); }
  }
  node.connect(output);
  return { instances, latency };
}

export function disposeChain(chain) {
  for (const i of chain?.instances || []) { try { i.dispose?.(); } catch { /* ignore */ } try { i.output.disconnect(); } catch { /* ignore */ } try { i.input.disconnect(); } catch { /* ignore */ } }
}
export const EFFECT_TYPES = Object.keys(builders);
