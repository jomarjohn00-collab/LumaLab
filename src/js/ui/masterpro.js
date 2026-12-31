// 1.7.1 mastering controls (EQ, compression, width, saturation, limiter, output) + live loudness / true-peak meters.
// Meters read the master bus analysers of the live graph: momentary loudness (K-weighted, ~370 ms), short-term (3 s
// average of momentary blocks), integrated (gated running average while playing) and true peak per side (4x
// oversampled with a cubic interpolator over the analyser block), with peak hold.
import { $, esc } from './dom.js';
import { engine } from '../audio/engine.js';
import { MASTER_CONTROLS } from '../model/mastering-def.js';

const val = (m, k) => (k === 'width' ? (m.width ?? 1.06) : k === 'compAmount' ? (m.compAmount ?? 1) : k === 'limiter' ? m.limiter !== false : (m[k] ?? 0));
const show = (k, v, u) => (u === '%' ? `${Math.round(v * 100)}%` : u === 'x' ? `${(+v).toFixed(2)}×` : `${(+v).toFixed(1)} ${u}`);
export function masterControlsHtml(m) {
  return `<div class="glass pad-box mpro"><h3>Controls</h3><div class="fxe-sliders">${MASTER_CONTROLS.map(([k, l, a, b, st, u]) => `<label class="fxe-sl"><span>${esc(l)}</span><input type="range" min="${a}" max="${b}" step="${st}" value="${val(m, k)}" data-mc="${k}" aria-label="${esc(l)}"><b class="mono" data-mcv="${k}">${show(k, val(m, k), u)}</b></label>`).join('')}</div>
    <label class="switch"><input type="checkbox" role="switch" data-mlim ${m.limiter !== false ? 'checked' : ''}><span></span>Limiter (look-ahead, at the true-peak ceiling)</label>
    <button type="button" class="btn ghost sm" data-mcreset>Reset controls</button></div>
  <div class="glass pad-box mmeters"><h3>Loudness &amp; peak</h3><div class="mm-grid">
    <div class="mm-num"><small>Momentary</small><b data-mm="m">—</b><small>Short-term</small><b data-mm="s">—</b><small>Integrated</small><b data-mm="i">—</b><small class="muted">LUFS</small></div>
    <div class="mm-num"><small>True peak</small><b data-mm="tp">—</b><small class="muted">dBTP (hold)</small></div>
    <div class="mm-bars" aria-label="Level meters"><div class="mm-bar"><i data-mb="L"></i><em data-mh="L"></em><span>L</span></div><div class="mm-bar"><i data-mb="R"></i><em data-mh="R"></em><span>R</span></div><div class="mm-bar lufs"><i data-mb="LU"></i><span>LU</span></div></div>
  </div><p class="small muted">Play the studio to measure. The ceiling line is your true-peak limit; keep the integrated value near the loudness target.</p></div>`;
}
export function wireMasterControls(el, save) {
  el.addEventListener('input', e => { const k = e.target.dataset.mc; if (!k) return; const c = MASTER_CONTROLS.find(x => x[0] === k); $(`[data-mcv="${k}"]`, el).textContent = show(k, +e.target.value, c[5]); });
  el.addEventListener('change', e => { const k = e.target.dataset.mc; if (k) save(`Mastering ${k}`, ms => { ms[k] = +e.target.value; }); if (e.target.dataset.mlim !== undefined) save('Mastering limiter', ms => { ms.limiter = e.target.checked; }); });
  el.addEventListener('click', e => { if (e.target.closest('[data-mcreset]')) save('Reset mastering controls', ms => { for (const [k] of MASTER_CONTROLS) delete ms[k]; ms.limiter = true; }); });
}
/** cubic (Catmull-Rom) 4x oversampled peak of a block — an estimate of the true (inter-sample) peak */
export function truePeakBlock(x) {
  let p = 0; for (let i = 1; i < x.length - 2; i++) { const a = x[i - 1], b = x[i], c = x[i + 1], d = x[i + 2]; for (let k = 0; k < 4; k++) { const t = k / 4, v = 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t), av = Math.abs(v); if (av > p) p = av; } }
  return p;
}
export function startMeters(el, getCeil) {
  let raf = 0, last = 0, blocks = [], integ = { sum: 0, n: 0 }, hold = { L: 0, R: 0, t: 0 }, tpHold = -Infinity;
  const db = v => 20 * Math.log10(Math.max(1e-9, v)), pct = d => Math.max(0, Math.min(100, (d + 48) / 48 * 100));
  const fr = now => {
    raf = requestAnimationFrame(fr); if (!el.isConnected) return cancelAnimationFrame(raf); if (now - last < 50) return; last = now;
    const g = engine.graph, m = g?.master; if (!g || !m?.anL) return;
    const mom = engine.playing ? g.readLoudness(m) : -Infinity;
    if (engine.playing && Number.isFinite(mom)) { blocks.push(mom); if (blocks.length > 60) blocks.shift(); if (mom > -70) { integ.sum += Math.pow(10, mom / 10); integ.n++; } }
    const st = blocks.length ? 10 * Math.log10(blocks.reduce((s, x) => s + Math.pow(10, x / 10), 0) / blocks.length) : -Infinity;
    const it = integ.n ? 10 * Math.log10(integ.sum / integ.n) : -Infinity;
    const buf = m.meterBuf, out = {};
    for (const [k, an] of [['L', m.anL], ['R', m.anR]]) { an.getFloatTimeDomainData(buf); out[k] = engine.playing ? truePeakBlock(buf) : 0; }
    const tp = db(Math.max(out.L, out.R)); if (engine.playing && tp > -120 && tp > tpHold) tpHold = tp; /* 1.7.8: no audio = no reading ("—") */ if (now - hold.t > 1500) { hold = { L: 0, R: 0, t: now }; }
    for (const k of ['L', 'R']) { if (out[k] > hold[k]) hold[k] = out[k]; const bar = $(`[data-mb="${k}"]`, el), h = $(`[data-mh="${k}"]`, el); if (bar) bar.style.height = pct(db(out[k])) + '%'; if (h) h.style.bottom = pct(db(hold[k])) + '%'; }
    const lu = $('[data-mb="LU"]', el); if (lu) lu.style.height = pct(mom) + '%';
    const f = v => (Number.isFinite(v) ? v.toFixed(1) : '—');
    const set = (k, v) => { const n = $(`[data-mm="${k}"]`, el); if (n) n.textContent = v; };
    set('m', f(mom)); set('s', f(st)); set('i', f(it)); set('tp', f(tpHold));
    const tpn = $('[data-mm="tp"]', el); if (tpn) tpn.classList.toggle('over', tpHold > (getCeil?.() ?? -1) + 0.05);
    if (!engine.playing) { blocks = []; }
  };
  raf = requestAnimationFrame(fr);
  return () => cancelAnimationFrame(raf);
}
