// 1.7.7 FX + styles sweep (used by tests/e2e/v177_fxsweep.py; runs in any browser, nothing here runs during normal use).
// For EVERY effect in the catalogue: build it, move every knob across its whole range WHILE audio runs — through the
// same update path the studio uses when a knob is dragged (graph._updateParams -> inst.update) — and check that nothing
// throws, the output never turns NaN / silent, and the effect audibly changes the signal. For every vocal style /
// preset / mastering preset: render it and check it is finite, not silent and different from the dry sound.
import { ensureWorklets, buildChain, buildEffect } from './effects.js';
import { EFFECTS, newFx } from '../model/effects-def.js';
import { testSignal, features, distance, residual, AUDIT_SR, renderDry, renderMaster } from './fxaudit.js';
import { buildMastering } from './mastering.js';

/** the values a knob is swept through: every option of a choice, else min · 25 % · 50 % · 75 % · max (log knobs on a log scale) */
export function knobValues(p) {
  if (p.options) return p.options.map(o => o[0]);
  const lerp = k => (p.log && p.min > 0 ? p.min * Math.pow(p.max / p.min, k) : p.min + (p.max - p.min) * k);
  return [0, 0.25, 0.5, 0.75, 1].map(lerp);
}
export const sweepKnobs = type => Object.entries(EFFECTS[type]?.params || {}).filter(([k, p]) => !p.hidden && k !== 'bpm');

const peakOf = (a, from = 0, to = a.length) => { let m = 0; for (let i = from; i < to; i++) { const v = Math.abs(a[i]); if (!(v === v) || v === Infinity) return NaN; if (v > m) m = v; } return m; };

/**
 * One effect: render the test signal while every knob is moved, one at a time, to each of its values (a change every
 * few milliseconds of audio). `partial` sends only the stored params like a project saved by an older version would
 * (missing keys), which is what the live graph passes to update().
 */
export async function sweepEffect(type, { partial = false } = {}) {
  const sr = AUDIT_SR, [L, R] = testSignal(sr), n = L.length;
  const ctx = new OfflineAudioContext(2, n, sr); await ensureWorklets(ctx);
  const buf = ctx.createBuffer(2, n, sr); buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const fx = newFx(type); fx.params.bpm ??= 120;
  const errors = [];
  const ch = buildChain(ctx, [fx], src, ctx.destination);
  const inst = ch.instances[0];
  if (!inst) return { type, errors: ['did not build'], moves: 0 };
  const knobs = sweepKnobs(type), moves = [];
  for (const [k, p] of knobs) for (const v of knobValues(p)) moves.push([k, v]);
  moves.push(...knobs.map(([k, p]) => [k, p.def])); // back to the defaults at the end
  const t0 = 0.05, span = (n / sr - 0.3) - t0, step = Math.max(128 / sr, span / Math.max(1, moves.length));
  const quantum = 128 / sr; let rebuilds = 0;
  moves.forEach(([k, v], i) => {
    const t = Math.ceil((t0 + i * step) / quantum) * quantum;
    ctx.suspend(t).then(() => {
      fx.params[k] = v;
      const sent = partial ? { [k]: v, mix: fx.params.mix } : { ...fx.params };
      try { if (inst.update(sent, fx) === false) rebuilds++; } catch (e) { errors.push(`${k}=${v}: ${e.message}`); }
      ctx.resume();
    });
  });
  src.start();
  let out;
  try { out = await ctx.startRendering(); } catch (e) { return { type, errors: [...errors, 'render: ' + e.message], moves: moves.length }; }
  const a = out.getChannelData(0), b = out.getChannelData(1), pk = Math.max(peakOf(a), peakOf(b));
  if (!Number.isFinite(pk)) errors.push('output not finite (NaN / Infinity)');
  else if (pk < 1e-4) errors.push('output silent');
  return { type, errors, moves: moves.length, rebuilds, peak: pk };
}

/** render the test signal through one effect with some knobs set (fresh build) */
export async function renderWith(type, params) {
  const sr = AUDIT_SR, [L, R] = testSignal(sr), n = L.length;
  const ctx = new OfflineAudioContext(2, n, sr); await ensureWorklets(ctx);
  const buf = ctx.createBuffer(2, n, sr); buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const fx = newFx(type, params); fx.params.bpm ??= 120;
  buildChain(ctx, [fx], src, ctx.destination); src.start();
  const out = await ctx.startRendering();
  return { L: out.getChannelData(0).slice(), R: out.getChannelData(1).slice() };
}

// knobs that only do something together with another one (a harmony voice level needs the voice switched on …)
const EXT_BASE = { harmony: { thirdUp: 0.5 }, autotune: { vibrato: 60 }, maximizer: { threshold: -18 }, shimmer: { shimmer: 0.8 } };
/** context a knob needs to be heard: a band's frequency / Q needs that band's gain away from 0 dB */
const baseFor = (type, k) => { const m = /^[fq](\d+)$/.exec(k), b = { ...(EXT_BASE[type] || {}) }; if (m && EFFECTS[type].params['g' + m[1]]) b['g' + m[1]] = 9; return b; };
// knobs whose job is not to change a short phrase: tempo-free timing on beat effects, a sidechain key, display-only
const EXT_QUIET = new Set(['harmony.key', 'harmony.scale', 'harmony.inKey']);
/** each knob at both ends of its range: finite and not silent at either end; `moves` = how much the two ends differ */
export async function extremes(type) {
  const errors = [], moves = {};
  for (const [k, p] of sweepKnobs(type)) {
    const vals = knobValues(p), ends = p.options ? vals : [vals[0], vals[vals.length - 1]], fs = [];
    for (const v of ends) {
      try {
        const r = await renderWith(type, { ...baseFor(type, k), [k]: v }), pk = Math.max(peakOf(r.L), peakOf(r.R));
        if (!Number.isFinite(pk)) errors.push(`${k}=${v}: NaN`);
        else if (pk < 1e-4 && !(k === 'mix' && v === 0) && !/output|gain|volume|level|wet/i.test(k)) errors.push(`${k}=${v}: silent`);
        else fs.push({ r, f: features(r) });
      } catch (e) { errors.push(`${k}=${v}: ${e.message}`); }
    }
    if (fs.length >= 2 && !EXT_QUIET.has(type + '.' + k)) {
      let best = 0;
      for (let i = 1; i < fs.length; i++) { let d = distance(fs[0].f, fs[i].f, 0).score; if (d < 0.5) d = distance(fs[0].f, fs[i].f, residual(fs[0].r, fs[i].r).residual).score; best = Math.max(best, d); }
      moves[k] = +best.toFixed(3);
    }
  }
  return { errors, moves };
}

/** live AudioContext: knob moves through the real-time update path (timers, look-ahead ramps) must not throw */
export async function liveUpdates(type) {
  const ctx = new AudioContext({ sampleRate: 44100 }); await ensureWorklets(ctx);
  const errors = [];
  const onErr = e => errors.push('async: ' + (e.message || e.reason?.message || e.reason));
  addEventListener('error', onErr); addEventListener('unhandledrejection', onErr);
  try {
    const fx = newFx(type); fx.params.bpm ??= 120;
    const src = ctx.createOscillator(); const ch = buildChain(ctx, [fx], src, ctx.destination); src.start();
    const inst = ch.instances[0];
    for (const [k, p] of sweepKnobs(type)) for (const v of knobValues(p)) {
      fx.params[k] = v;
      for (const sent of [{ ...fx.params }, { [k]: v }]) { try { inst.update(sent, fx); } catch (e) { errors.push(`${k}=${v}${Object.keys(sent).length === 1 ? ' (stored params)' : ''}: ${e.message}`); } }
    }
    await new Promise(r => setTimeout(r, 300)); // let throttled impulse / curve swaps run
    src.stop(); inst.dispose?.();
  } catch (e) { errors.push('build: ' + e.message); }
  removeEventListener('error', onErr); removeEventListener('unhandledrejection', onErr);
  await ctx.close();
  return errors;
}

/** render a whole chain (a vocal style, a preset) and measure it against the dry sound */
export async function renderChainList(fxList) {
  const sr = AUDIT_SR, [L, R] = testSignal(sr), n = L.length;
  const ctx = new OfflineAudioContext(2, n, sr); await ensureWorklets(ctx);
  const buf = ctx.createBuffer(2, n, sr); buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const list = fxList.map(f => ({ ...f, params: { bpm: 120, ...f.params } }));
  const errs = []; const warn = console.warn; console.warn = (...a) => { errs.push(a.map(String).join(' ')); warn(...a); };
  try { buildChain(ctx, list, src, ctx.destination); } finally { console.warn = warn; }
  src.start();
  const out = await ctx.startRendering();
  return { L: out.getChannelData(0).slice(), R: out.getChannelData(1).slice(), errors: errs };
}
let dryCache = null;
export async function chainVsDry(fxList) {
  dryCache ??= await renderDry(false);
  const r = await renderChainList(fxList), fd = features(dryCache), f = features(r);
  const pk = Math.max(peakOf(r.L), peakOf(r.R));
  return { r, f, peak: pk, finite: Number.isFinite(pk), errors: r.errors, vsDry: distance(f, fd, residual(dryCache, r).residual).score };
}
/** pairwise "how different" for a family of renders (features first, then the waveform when the features are close) */
export function closest(items) {
  const pairs = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    let d = distance(items[i].f, items[j].f, 0);
    if (d.score < 1) d = distance(items[i].f, items[j].f, residual(items[i].r, items[j].r).residual);
    pairs.push({ a: items[i].name, b: items[j].name, score: d.score });
  }
  return pairs;
}
export { renderMaster, buildEffect, buildMastering };

/** every preset / style family, as {family: [{name, chain: fx[]}]} (the same chains the app applies) */
export async function styleFamilies() {
  const E = await import('../model/effects-def.js'), V = await import('../model/voice-presets.js'), G = await import('../model/genre-presets.js');
  const S = await import('../model/studio172.js'), T = await import('../model/tune.js'), N = await import('../model/vocal-enhancer.js');
  const mk = ch => ch.map(([t, p, en]) => ({ ...E.newFx(t, p), enabled: en !== false }));
  const proj = { key: 0, scale: 'major' };
  const fam = {
    vocalStyles: T.VOCAL_STYLES.map(st => { const tr = { id: 'vs', tune: T.defaultTune(proj) }; T.setTuneStyle(tr, st.id, proj); tr.tune.strength = 1; return { name: st.name, chain: T.tuneChain(tr) }; }),
    vocalStylesLight: T.VOCAL_STYLES.map(st => { const tr = { id: 'vs', tune: T.defaultTune(proj) }; T.setTuneStyle(tr, st.id, proj); tr.tune.strength = 0.3; return { name: st.name, chain: T.tuneChain(tr) }; }),
    fxStyles: E.STYLE_GROUPS.flatMap(g => g.styles).map(st => ({ name: st.name, chain: E.styleChain(st, 1, proj) })),
    voicePresets: V.VOICE_PRESETS.map(vp => ({ name: vp.name, chain: V.voicePresetChain(vp, 1, proj) })),
    genrePresets: G.allGenrePresets().map(gp => ({ name: gp.name, chain: mk(gp.chain) })),
    chainPresets: Object.entries(E.CHAIN_PRESETS).map(([n, ch]) => ({ name: n, chain: mk(ch) })),
    gallery: S.GALLERY.map(g => ({ name: g.name, chain: mk(g.chain) })),
    autotunePresets: Object.entries(E.AUTOTUNE_PRESETS).map(([n, q]) => ({ name: n, chain: [E.newFx('autotune', q)] })),
    enhancer: ['light', 'studio', 'advanced'].map(m => ({ name: m, chain: N.enhancerChain(m).chain.map(x => E.newFx(x.type, x.params)) })),
    effectPresets: Object.entries(E.FX_PRESETS).flatMap(([t, ps]) => (E.EFFECTS[t] && t !== 'sidechain' ? Object.entries(ps).map(([n, q]) => ({ name: `${t}: ${n}`, chain: [E.newFx(t, q)] }) ) : [])),
  };
  return fam;
}
/** render every member of a family; returns rows {name, peak, finite, vsDry, errors} and the closest pairs */
export async function auditFamily(list, { pairs = true } = {}) {
  const items = [];
  for (const x of list) {
    try { const r = await chainVsDry(x.chain); items.push({ name: x.name, ...r }); }
    catch (e) { items.push({ name: x.name, errors: [String(e.message || e)], finite: false, peak: 0, vsDry: 0 }); }
  }
  const rows = items.map(x => ({ name: x.name, peak: x.peak, finite: x.finite, vsDry: +(x.vsDry || 0).toFixed(3), errors: x.errors || [] }));
  return { rows, pairs: pairs ? closest(items.filter(x => x.f)) : [] };
}
