// 1.7.5 FX / mastering audit (used by tests/e2e/v175_fx.py; runs in any browser, nothing here runs during normal use).
// Renders one test signal through every effect type and every mastering preset with an OfflineAudioContext — the same
// builders the studio uses live (audio/effects.js, audio/mastering.js) — and measures how each output differs from the
// dry signal and from every other output: tonal balance, level envelope, stereo width and the time-aligned waveform.
import { ensureWorklets, buildChain } from './effects.js';
import { buildMastering } from './mastering.js';
import { EFFECTS, newFx } from '../model/effects-def.js';
import { FFT } from '../dsp/fft.js';

export const AUDIT_SR = 44100;
const DUR = 2.4;

/** sung-like phrase with vibrato and a glide, two kick-like hits, an "sss" burst, then silence for tails */
export function testSignal(sr = AUDIT_SR, { stereo = false } = {}) {
  const n = Math.round(DUR * sr), L = new Float32Array(n), R = new Float32Array(n);
  let ph = 0, seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  let hp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let x = 0;
    if (t < 1.4) {
      const f0 = (200 + 60 * Math.min(1, t / 1.4)) * (1 + 0.012 * Math.sin(2 * Math.PI * 5.5 * t));
      ph += 2 * Math.PI * f0 / sr;
      const env = Math.min(1, t / 0.03, (1.4 - t) / 0.05) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 1.3 * t));
      for (let k = 1; k <= 12; k++) x += Math.sin(k * ph) / k * (k === 3 || k === 4 ? 1.6 : 1);
      x *= 0.22 * env;
    }
    for (const h of [0.3, 1.0]) { const d = t - h; if (d >= 0 && d < 0.25) x += 0.5 * Math.exp(-d * 18) * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-d * 30)) * d) + (d < 0.003 ? 0.3 * rnd() : 0); }
    if (t >= 1.5 && t < 1.66) { const w = rnd(); hp = 0.9 * (hp + w - prev); prev = w; x += 0.15 * hp * Math.sin(Math.PI * (t - 1.5) / 0.16); }
    const hiss = 0.004 * rnd();                // a phone recording's noise floor (about -48 dBFS)
    // mastering gets a stereo mix: a pad whose voices differ left and right
    const padL = stereo ? 0.06 * (Math.sin(2 * Math.PI * 130.8 * t) + Math.sin(2 * Math.PI * 196 * t + 1)) : 0, padR = stereo ? 0.06 * (Math.sin(2 * Math.PI * 164.8 * t + 2) + Math.sin(2 * Math.PI * 247 * t)) : 0;
    L[i] = x + hiss + padL; R[i] = x * 0.92 + 0.8 * hiss + padR + 0.02 * Math.sin(2 * Math.PI * 330 * t) * (t < 1.4 ? 1 : 0);
  }
  return [L, R];
}

async function renderWith(build, sr = AUDIT_SR, stereo = false) {
  const [L, R] = testSignal(sr, { stereo }), n = L.length;
  const ctx = new OfflineAudioContext(2, n, sr); await ensureWorklets(ctx);
  const buf = ctx.createBuffer(2, n, sr); buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const latency = build(ctx, src) || 0;
  src.start();
  const out = await ctx.startRendering();
  return { L: out.getChannelData(0).slice(), R: out.getChannelData(1).slice(), latency };
}
export const renderDry = (stereo = false) => renderWith((ctx, src) => { src.connect(ctx.destination); return 0; }, AUDIT_SR, stereo);
export function renderEffect(type, params = {}) {
  return renderWith((ctx, src) => { const fx = newFx(type, params); fx.params.bpm ??= 120; const ch = buildChain(ctx, [fx], src, ctx.destination); return ch.latency; });
}
export function renderMaster(preset, intensity = 50) {
  return renderWith((ctx, src) => { const m = buildMastering(ctx, { enabled: true, preset, intensity, ceilingDb: -1, gainDb: 0 }, { limiter: true, makeup: false }); src.connect(m.input); m.output.connect(ctx.destination); return m.latency; }, AUDIT_SR, true);
}

const NB = 32, FMIN = 40, FMAX = 18000, FS = 2048, HOP = 1024;
/** features: spectral profile (dB per log band, level removed), overall level, level envelope, stereo width */
export function features({ L, R }, sr = AUDIT_SR) {
  const fft = new FFT(FS), re = new Float64Array(FS), im = new Float64Array(FS), win = new Float64Array(FS);
  for (let i = 0; i < FS; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FS);
  const edges = Array.from({ length: NB + 1 }, (_, b) => FMIN * Math.pow(FMAX / FMIN, b / NB));
  const band = new Float64Array(NB), env = [];
  let mid = 0, side = 0;
  for (let s = 0; s + FS <= L.length; s += HOP) {
    let e = 0;
    for (let i = 0; i < FS; i++) { const m = 0.5 * (L[s + i] + R[s + i]); re[i] = m * win[i]; im[i] = 0; e += m * m; }
    env.push(10 * Math.log10(e / FS + 1e-10));
    fft.transform(re, im);
    for (let k = 1; k < FS / 2; k++) { const f = k * sr / FS; if (f < FMIN || f >= FMAX) continue; let b = 0; while (f >= edges[b + 1]) b++; band[b] += re[k] * re[k] + im[k] * im[k]; }
  }
  for (let i = 0; i < L.length; i++) { const m = L[i] + R[i], d = L[i] - R[i]; mid += m * m; side += d * d; }
  const db = Array.from(band, v => 10 * Math.log10(v + 1e-12)), mean = db.reduce((a, b) => a + b, 0) / NB;
  let rms = 0; for (let i = 0; i < L.length; i++) rms += L[i] * L[i] + R[i] * R[i];
  return { profile: db.map(v => v - mean), level: 10 * Math.log10(rms / (2 * L.length) + 1e-12), env, width: side / (mid + 1e-12) };
}

function xcorrLag(a, b, maxLag) { // lag of b relative to a that maximises the correlation (coarse on a decimated copy, then fine)
  const dec = 4, A = [], B = [];
  for (let i = 0; i < a.length; i += dec) { A.push(a[i]); B.push(b[i]); }
  let best = 0, bv = -Infinity;
  for (let l = -Math.ceil(maxLag / dec); l <= Math.ceil(maxLag / dec); l++) { let s = 0; for (let i = Math.max(0, -l); i < A.length && i + l < B.length; i++) s += A[i] * B[i + l]; if (s > bv) { bv = s; best = l * dec; } }
  let fine = best; bv = -Infinity;
  for (let l = best - dec; l <= best + dec; l++) { let s = 0; for (let i = Math.max(0, -l); i < a.length && i + l < b.length; i++) s += a[i] * b[i + l]; if (s > bv) { bv = s; fine = l; } }
  return fine;
}
/** time-aligned, level-matched residual of b against a: 0 = same waveform, 1 = nothing in common */
export function residual(x, y, maxLag = 6000) {
  const a = x.L.map((v, i) => v + x.R[i]), b = y.L.map((v, i) => v + y.R[i]), lag = xcorrLag(a, b, maxLag);
  let ab = 0, bb = 0, aa = 0;
  for (let i = Math.max(0, -lag); i < a.length && i + lag < b.length; i++) { ab += a[i] * b[i + lag]; bb += b[i + lag] * b[i + lag]; aa += a[i] * a[i]; }
  const g = bb > 0 ? ab / bb : 0; let r = 0;
  for (let i = Math.max(0, -lag); i < a.length && i + lag < b.length; i++) { const d = a[i] - g * b[i + lag]; r += d * d; }
  return { residual: Math.sqrt(r / (aa + 1e-12)), lag };
}
/** one number: >= 1 means "clearly different" (any of: tone, dynamics, width, waveform, level) */
export function distance(fa, fb, res) {
  const n = Math.min(fa.env.length, fb.env.length); let spec = 0, envd = 0, cnt = 0;
  for (let b = 0; b < NB; b++) spec += (fa.profile[b] - fb.profile[b]) ** 2; spec = Math.sqrt(spec / NB);
  const lvl = fa.level - fb.level;
  for (let i = 0; i < n; i++) if (Math.max(fa.env[i], fb.env[i]) > -60) { envd += (fa.env[i] - fb.env[i] - lvl) ** 2; cnt++; }
  envd = cnt ? Math.sqrt(envd / cnt) : 0;
  const width = Math.abs(Math.sqrt(fa.width) - Math.sqrt(fb.width));
  const parts = { spec: spec / 1.0, env: envd / 1.5, width: width / 0.08, wave: res / 0.3, level: Math.abs(lvl) / 3 };
  return { score: Math.max(...Object.values(parts)), parts: { spec, env: envd, width, res, level: lvl } };
}

/** run the whole audit; returns {effects: [{type, vsDry}], pairs: [{a, b, score}], masters: [...]} (no audio) */
export async function runAudit({ types = Object.keys(EFFECTS), masters = [], onProgress } = {}) {
  const out = { effects: [], pairs: [], masters: [], errors: [] };
  const run = async (list, render, key) => {
    const dry = await renderDry(key === 'master'), fd = features(dry);
    const items = [];
    for (const name of list) {
      try { const r = await render(name); const f = features(r); const d = distance(f, fd, residual(dry, r).residual); items.push({ name, r, f, vsDry: d, peak: Math.max(...r.L.map(Math.abs)), finite: r.L.every(Number.isFinite) }); }
      catch (e) { out.errors.push({ name, error: String(e.message || e) }); }
      onProgress?.(key, name);
    }
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      let d = distance(items[i].f, items[j].f, 0);                       // cheap features first
      if (d.score < 1) d = distance(items[i].f, items[j].f, residual(items[i].r, items[j].r).residual); // then the waveform
      out.pairs.push({ kind: key, a: items[i].name, b: items[j].name, score: d.score, parts: d.parts });
    }
    return items.map(x => ({ name: x.name, vsDry: x.vsDry.score, parts: x.vsDry.parts, peak: x.peak, finite: x.finite }));
  };
  out.effects = await run(types, t => renderEffect(t), 'fx');
  out.masters = await run(masters, m => renderMaster(m), 'master');
  return out;
}
