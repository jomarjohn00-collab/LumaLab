// 1.7.1 individual effect editors: every effect opens its own full editor — icon, name, on/off, presets (built-in + your
// own), rotary knobs with numeric entry, sliders and switches for every parameter, reset, save preset, live preview and
// Apply. Visuals per effect: a reverb room, a 10-band EQ curve with draggable bands over a live spectrum analyzer, a
// compressor transfer curve with a live gain-reduction meter, delay taps, an AutoTune piano. Phones get a full-screen
// editor; tablets and desktop a multi-column one. All edits drive the real engine (the track's live effect instance).
import { $, $$, esc, sheet, toast, prompt } from './dom.js';
import { app, commit, changed, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, FX_PRESETS, AUTOTUNE_MODES, defaultParams, newFx, EQ10_BANDS, delaySeconds } from '../model/effects-def.js';
import { NOTE_NAMES, SCALES, maskPcs, tunerScale } from '../dsp/scales.js';
import { fmt } from './fxfmt.js';
import { ICON, typeIcon } from './fxicons.js';
import { shortDesc } from '../model/fx-library.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const toN = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min));
const fromN = (p, n) => { n = clamp(n, 0, 1); let v = p.log ? p.min * Math.pow(p.max / p.min, n) : p.min + n * (p.max - p.min); const st = p.step || 0.01; v = Math.round(v / st) * st; return +clamp(v, p.min, p.max).toFixed(6); };
export const knobArc = n => { const a0 = -225, a = a0 + 270 * clamp(n, 0, 1), r = 25, cx = 32, cy = 32, pt = d => [cx + r * Math.cos(d * Math.PI / 180), cy + r * Math.sin(d * Math.PI / 180)];
  const [x0, y0] = pt(a0), [x1, y1] = pt(a), [xe, ye] = pt(45); const large = a - a0 > 180 ? 1 : 0;
  return { trk: `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 1 1 ${xe.toFixed(2)} ${ye.toFixed(2)}`, val: n <= 0.001 ? '' : `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`, ang: a + 90 }; };
/** rotary knob markup (drag up/right, arrows, double-click = default, tap the value to type a number) */
export function knobHtml(key, p, v, { size = '' } = {}) {
  const n = toN(p, v), a = knobArc(n);
  return `<div class="lk ${size}" data-k="${esc(key)}" role="slider" tabindex="0" aria-label="${esc(p.label)}" aria-valuemin="${p.min}" aria-valuemax="${p.max}" aria-valuenow="${v}">
    <svg viewBox="0 0 64 64" aria-hidden="true"><path class="lk-trk" d="${a.trk}"/><path class="lk-val" d="${a.val}"/><circle class="lk-cap" cx="32" cy="32" r="17"/><line class="lk-ptr" x1="32" y1="32" x2="32" y2="19" transform="rotate(${a.ang.toFixed(1)} 32 32)"/></svg>
    <b class="lk-lab">${esc(p.label)}</b><button type="button" class="lk-v" data-kv="${esc(key)}">${esc(fmt(p, v))}</button></div>`;
}
function updateKnob(el, p, v) {
  const n = toN(p, v), a = knobArc(n); el.setAttribute('aria-valuenow', v);
  $('.lk-val', el).setAttribute('d', a.val); $('.lk-ptr', el).setAttribute('transform', `rotate(${a.ang.toFixed(1)} 32 32)`); const t = $('.lk-v', el); if (t && !t.querySelector('input')) t.textContent = fmt(p, v);
}
/** wire knob dragging inside `root`; get(k) -> value, set(k, v) */
export function wireKnobs(root, defs, get, set) {
  let drag = null;
  root.addEventListener('pointerdown', e => {
    const el = e.target.closest('.lk'); if (!el || e.target.closest('.lk-v')) return;
    const k = el.dataset.k, p = defs[k]; if (!p) return; e.preventDefault();
    drag = { el, k, p, x: e.clientX, y: e.clientY, n0: toN(p, get(k)), id: e.pointerId }; el.setPointerCapture?.(e.pointerId); el.classList.add('drag');
  });
  root.addEventListener('pointermove', e => { if (!drag || e.pointerId !== drag.id) return; const d = (e.clientX - drag.x - (e.clientY - drag.y)) / (e.shiftKey ? 900 : 220); const v = fromN(drag.p, drag.n0 + d); set(drag.k, v); updateKnob(drag.el, drag.p, v); });
  const end = e => { if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return; drag.el.classList.remove('drag'); drag = null; };
  root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end);
  root.addEventListener('dblclick', e => { const el = e.target.closest('.lk'); if (!el || e.target.closest('.lk-v')) return; const p = defs[el.dataset.k]; set(el.dataset.k, p.def); updateKnob(el, p, p.def); });
  root.addEventListener('keydown', e => { const el = e.target.closest?.('.lk'); if (!el || e.target !== el) return; const p = defs[el.dataset.k], d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key]; if (!d) return; e.preventDefault(); const v = fromN(p, toN(p, get(el.dataset.k)) + d * 0.01); set(el.dataset.k, v); updateKnob(el, p, v); });
  root.addEventListener('click', e => {
    const b = e.target.closest('.lk-v'); if (!b || b.querySelector('input')) return; const k = b.dataset.kv, p = defs[k], el = b.closest('.lk');
    const disp = p.pct ? +(get(k) * 100).toFixed(1) : p.unit === 's' ? +(get(k) * 1000).toFixed(0) : get(k);
    b.innerHTML = `<input type="number" inputmode="decimal" value="${disp}" step="any" aria-label="${esc(p.label)} value${p.pct ? ' (%)' : p.unit === 's' ? ' (ms)' : p.unit ? ` (${esc(p.unit)})` : ''}">`;
    const inp = $('input', b); inp.focus(); inp.select();
    const done = ok => { if (!b.querySelector('input')) return; let v = parseFloat(inp.value); b.textContent = ''; if (ok && Number.isFinite(v)) { if (p.pct) v /= 100; else if (p.unit === 's') v /= 1000; v = clamp(v, p.min, p.max); set(k, v); } updateKnob(el, p, get(k)); };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); }); inp.addEventListener('blur', () => done(true));
  });
}

const TIPS = { proReverb: 'Tip: try changing the size and decay for a bigger space.', proDelay: 'Tip: turn on BPM sync so the echoes follow the song tempo.', eq10: 'Tip: drag a point on the curve; cut before you boost.', proComp: 'Tip: aim for 3–6 dB of gain reduction on vocals.', autotune: 'Tip: fast retune = hard tune; slow retune + Flex Tune = natural.' };
const fxDefaults = type => defaultParams(type);
const userPresets = type => (app.settings.fxPresets || {})[type] || {};

/**
 * open the editor. o = { fx: {type, params, enabled, id?}, targetId, mode: 'add' | 'track' | 'slot', onApply(fx), onChange(fx), onClose(), applyLabel }
 *  add   — the effect is inserted (temporarily) on the target so you hear it live; Apply keeps it (undoable), Close removes it
 *  track — edits an effect already on a track/master live; Close without Apply restores the original settings
 *  slot  — edits a slot of a Custom FX (the custom FX editor previews it); Apply hands the settings back
 */
export function openEffectEditor(o) {
  const type = o.fx.type, def = EFFECTS[type]; if (!def) return null;
  const fx = { id: o.fx.id || newFx(type).id, type, enabled: o.fx.enabled !== false, params: { ...fxDefaults(type), ...structuredClone(o.fx.params || {}) } };
  const mode = o.mode || 'slot', proj = app.project, tgtId = o.targetId || (proj ? (track(app.selectedTrack) ? app.selectedTrack : 'master') : '');
  const target = () => (tgtId === 'master' ? app.project?.master : track(tgtId));
  let original = null, applied = false, temp = null, preset = '';
  if (mode === 'add' && proj && target()) { if ('bpm' in def.params) fx.params.bpm = proj.bpm; if ('key' in def.params && proj.key != null) { fx.params.key = proj.key; if (def.params.scale) fx.params.scale = tunerScale(proj.scale) === 'chromatic' ? fx.params.scale : tunerScale(proj.scale); } temp = fx; target().fx.push(temp); changed({ render: false }); }
  if (mode === 'track') { const cur = target()?.fx.find(x => x.id === fx.id); original = cur ? structuredClone(cur) : null; }
  const live = () => (mode === 'track' ? target()?.fx.find(x => x.id === fx.id) : mode === 'add' ? temp : null);
  const push = () => { const { _mode, ...q } = fx.params, l = live(); if (l) { l.params = q; l.enabled = fx.enabled; changed({ render: false }); } o.onChange?.({ ...structuredClone(fx), params: { ...q } }); };
  const P = Object.entries(def.params).filter(([k, p]) => p.type !== 'track' && !p.hidden && !(type === 'proDelay' && k === 'bpm'));
  const knobKeys = P.filter(([, p]) => !p.type && p.knob).map(([k]) => k), numKeys = P.filter(([, p]) => !p.type).map(([k]) => k);
  const knobs = type === 'autotune' ? ['speed', 'humanize', 'strength', 'flex', 'transition', 'vibrato', 'mix'] : type === 'eq10' ? [] : (knobKeys.length ? knobKeys : numKeys.slice(0, 6));
  const sliders = type === 'eq10' ? ['hp', 'lp'] : numKeys.filter(k => !knobs.includes(k) && !(type === 'autotune' && ['formant', 'shift', 'vibRate', 'mask'].includes(k)) );
  const atExtra = type === 'autotune' ? ['formant', 'shift', 'vibRate'] : [];
  const choices = P.filter(([k, p]) => p.type === 'choice' && !(type === 'autotune' && ['key', 'scale'].includes(k))).map(([k]) => k);
  const defsAll = def.params;
  const pr = () => ({ ...(FX_PRESETS[type] || {}), ...userPresets(type) });

  const s = sheet(`<div class="fxe fxe-${type}" data-type="${type}"></div>`, { title: def.name, full: true, cls: 'fxed', onClose: () => close(false) });
  const box = $('.fxe', s.body);
  const vis = { proReverb: 'Reverb Room', eq10: 'Spectrum + EQ curve', proComp: 'Gain reduction', proDelay: 'Echoes', autotune: 'Key & scale' }[type] || (def.visual ? 'Output' : '');
  const sliderRow = k => { const p = defsAll[k], v = fx.params[k], n = toN(p, v); return `<label class="fxe-sl" data-sl="${k}"><span>${esc(p.label)}</span><input type="range" min="0" max="1000" step="1" value="${Math.round(n * 1000)}" data-slk="${k}" aria-label="${esc(p.label)}"><b class="mono" data-slv="${k}">${esc(fmt(p, v))}</b></label>`; };
  const choiceRow = k => { const p = defsAll[k], v = fx.params[k];
    if (p.options.length === 2 && p.options.some(x => /^(on|off)$/i.test(x[1]))) { const on = p.options.find(x => /on/i.test(x[1]))[0], off = p.options.find(x => /off/i.test(x[1]))[0];
      return `<label class="fxe-sw switch"><input type="checkbox" data-sw="${k}" data-on="${on}" data-off="${off}" ${String(v) === String(on) ? 'checked' : ''}><span></span>${esc(p.label)}</label>`; }
    if (p.options.length <= 5) return `<div class="fxe-ch"><span>${esc(p.label)}</span><div class="seg">${p.options.map(([ov, l]) => `<button type="button" class="${String(ov) === String(v) ? 'on' : ''}" data-ch="${k}" data-v="${esc(ov)}">${esc(l)}</button>`).join('')}</div></div>`;
    return `<label class="fxe-ch"><span>${esc(p.label)}</span><select class="field sm" data-sel="${k}">${p.options.map(([ov, l]) => `<option value="${esc(ov)}" ${String(ov) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`; };
  const tuneHead = () => `<div class="fxe-at">
      <div class="fxe-at-row"><label class="fxe-ch"><span>Key</span><select class="field sm" data-sel="key">${NOTE_NAMES.map((n, i) => `<option value="${i}" ${+fx.params.key === i ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="fxe-ch"><span>Scale</span><select class="field sm" data-sel="scale">${defsAll.scale.options.map(([v, l]) => `<option value="${v}" ${fx.params.scale === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <button type="button" class="btn ghost sm" data-detect>${ICON.sparkle}<span>Detect key</span></button></div>
      <div class="fxe-modes" role="group" aria-label="Mode">${Object.entries(AUTOTUNE_MODES).map(([k, m]) => `<button type="button" class="chip ${fx.params._mode === k ? 'on' : ''}" data-mode="${k}">${esc(m.label)}</button>`).join('')}</div></div>`;
  const piano = () => { const pcs = fx.params.scale === 'custom' ? maskPcs(fx.params.mask) : (SCALES[fx.params.scale] || SCALES.chromatic); const lit = new Set(pcs.map(i => (i + +fx.params.key) % 12));
    return `<div class="fxe-piano" aria-label="Scale notes">${NOTE_NAMES.map((n, i) => `<button type="button" class="pk ${n.includes('#') ? 'blk' : 'wht'} ${lit.has(i) ? 'lit' : ''} ${i === +fx.params.key ? 'root' : ''}" data-pk="${i}" aria-pressed="${lit.has(i)}" title="${n}">${n.includes('#') ? '' : n}</button>`).join('')}</div>
      <p class="small muted">${fx.params.scale === 'custom' ? 'Custom scale: tap keys to choose which notes the voice snaps to.' : 'Lit keys are the notes of the scale. Pick “Custom” to choose your own notes.'}</p>`; };
  const eqBandRow = () => { const b = selBand; return `<div class="fxe-band"><div class="seg sm">${EQ10_BANDS.map((f, i) => `<button type="button" class="${i + 1 === b ? 'on' : ''}" data-band="${i + 1}">${f >= 1000 ? f / 1000 + 'k' : f}</button>`).join('')}</div>
      <div class="fxe-knobs n3">${['f', 'g', 'q'].map(x => knobHtml(x + b, { ...defsAll[x + b], label: { f: 'Frequency', g: 'Gain', q: 'Q' }[x] }, fx.params[x + b])).join('')}</div></div>`; };
  let selBand = 1;
  function render() {
    const ps = pr();
    box.innerHTML = `<header class="fxe-head"><span class="fxe-ic">${typeIcon(type)}</span><div class="fxe-title"><h2>${esc(o.title || def.name)}</h2><p>${esc(o.subtitle || shortDesc(type))}</p></div>
      <label class="fxe-on" title="On / off"><input type="checkbox" data-onoff ${fx.enabled ? 'checked' : ''}><span class="pill"><i></i></span><b>${fx.enabled ? 'On' : 'Off'}</b></label>
      <button type="button" class="btn ghost sm fxe-reset" data-reset>${ICON.reset}<span>Reset</span></button><button type="button" class="icon-btn fxe-x" data-x aria-label="Close">${ICON.x}</button></header>
      <div class="fxe-body ${vis ? 'has-vis' : ''}">
        <aside class="fxe-presets"><h3>${ICON.star}<span>Presets</span></h3><div class="fxe-plist">${Object.keys(ps).length ? Object.keys(ps).map(n => `<button type="button" class="fxe-p ${preset === n ? 'on' : ''}" data-preset="${esc(n)}"><span>${esc(n)}</span>${preset === n ? ICON.check : ''}</button>`).join('') : '<p class="small muted">No presets yet.</p>'}</div>
          <button type="button" class="btn ghost sm wide" data-savep>${ICON.plus}<span>Save preset</span></button></aside>
        <section class="fxe-main">${type === 'autotune' ? tuneHead() : ''}${type === 'eq10' ? eqBandRow() : ''}
          ${knobs.length ? `<div class="fxe-knobs n${Math.min(knobs.length, 4)}">${knobs.map(k => knobHtml(k, defsAll[k], fx.params[k])).join('')}</div>` : ''}
          ${sliders.length || atExtra.length ? `<div class="fxe-sliders">${[...sliders, ...atExtra].map(sliderRow).join('')}</div>` : ''}
          ${choices.length ? `<div class="fxe-choices">${choices.map(choiceRow).join('')}</div>` : ''}
          ${type === 'proDelay' ? `<p class="small muted" data-dtime>${+fx.params.sync ? `Synced: ${(delaySeconds(fx.params) * 1000).toFixed(0)} ms at ${fx.params.bpm} BPM` : 'Free time (BPM sync off)'}</p>` : ''}</section>
        ${vis ? `<section class="fxe-vis"><h3>${esc(vis)}</h3>${type === 'autotune' ? piano() : `<canvas class="fxe-cv" aria-hidden="true"></canvas>`}${type === 'proComp' ? '<div class="fxe-gr"><span>GR</span><i><b data-gr></b></i><em class="mono" data-grv>0.0 dB</em></div>' : ''}</section>` : ''}
      </div>
      <footer class="fxe-foot"><p class="small muted fxe-tip">${ICON.info}<span>${esc(TIPS[type] || def.desc)}</span></p>
        ${mode !== 'slot' && app.project ? `<button type="button" class="btn ghost" data-play>${engine.playing ? ICON.stop : ICON.play}<span>${engine.playing ? 'Stop' : 'Preview'}</span></button>` : ''}
        <button type="button" class="btn primary" data-apply>${ICON.check}<span>${esc(o.applyLabel || (mode === 'add' ? 'Apply' : mode === 'slot' ? 'Done' : 'Apply'))}</span></button></footer>`;
  }
  const defsKnob = () => (type === 'eq10' ? { ['f' + selBand]: defsAll['f' + selBand], ['g' + selBand]: defsAll['g' + selBand], ['q' + selBand]: defsAll['q' + selBand] } : Object.fromEntries(knobs.map(k => [k, defsAll[k]])));
  render();
  wireKnobs(box, new Proxy({}, { get: (_, k) => defsKnob()[k] }), k => fx.params[k], (k, v) => { fx.params[k] = v; preset = ''; fx.params._mode = undefined; push(); });
  box.addEventListener('input', e => { const k = e.target.dataset.slk; if (!k) return; const p = defsAll[k], v = fromN(p, e.target.value / 1000); fx.params[k] = v; $(`[data-slv="${k}"]`, box).textContent = fmt(p, v); preset = ''; push(); });
  box.addEventListener('change', e => {
    const d = e.target.dataset;
    if (d.onoff !== undefined) { fx.enabled = e.target.checked; $('.fxe-on b', box).textContent = fx.enabled ? 'On' : 'Off'; push(); return; }
    if (d.sw) { fx.params[d.sw] = coerce(d.sw, e.target.checked ? d.on : d.off); push(); return; }
    if (d.sel) { fx.params[d.sel] = coerce(d.sel, e.target.value); push(); if (type === 'autotune') render(); return; }
  });
  const coerce = (k, v) => { const p = defsAll[k]; const o2 = p.options?.find(x => String(x[0]) === String(v)); return o2 ? o2[0] : v; };
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.x !== undefined) return s.close();
    if (d.ch) { fx.params[d.ch] = coerce(d.ch, d.v); push(); render(); return; }
    if (d.band) { selBand = +d.band; render(); return; }
    if (d.preset) { const q = pr()[d.preset]; fx.params = { ...fxDefaults(type), ...(type === 'autotune' ? fx.params : {}), ...q, ...(fx.params.bpm ? { bpm: fx.params.bpm } : {}) }; preset = d.preset; push(); render(); return; }
    if (d.reset !== undefined) { const keep = {}; for (const k of ['key', 'scale', 'bpm']) if (k in fx.params) keep[k] = fx.params[k]; fx.params = { ...fxDefaults(type), ...keep }; preset = ''; push(); render(); toast('Reset to defaults', 1200); return; }
    if (d.savep !== undefined) { const n = await prompt('Save preset', preset || `My ${def.name}`, { placeholder: 'Preset name' }); if (!n) return; const all = { ...(app.settings.fxPresets || {}) }; const { _mode, ...q } = fx.params; all[type] = { ...(all[type] || {}), [n.slice(0, 32)]: q }; app.saveSettings({ fxPresets: all }); preset = n.slice(0, 32); render(); toast(`Preset “${preset}” saved`); return; }
    if (d.mode) { const { label, ...m } = AUTOTUNE_MODES[d.mode]; Object.assign(fx.params, m); fx.params._mode = d.mode; push(); render(); return; }
    if (d.pk !== undefined && type === 'autotune') { const pc = (+d.pk - +fx.params.key + 12) % 12; if (fx.params.scale !== 'custom') { fx.params.mask = (SCALES[fx.params.scale] || SCALES.chromatic).reduce((m, i) => m | (1 << i), 0); fx.params.scale = 'custom'; } fx.params.mask ^= (1 << pc); if (!fx.params.mask) fx.params.mask = 1; push(); render(); return; }
    if (d.detect !== undefined) { const t = track(tgtId); if (!t) return toast('Select a vocal track first'); b.disabled = true; try { const { autoDetectKey } = await import('./autopitch.js'); const r = await autoDetectKey(t); fx.params.key = r.key; fx.params.scale = tunerScale(r.scale); push(); render(); toast(r.confident ? `Detected ${r.name}` : `Best guess ${r.name} (change it if needed)`); } catch (err) { toast(err.message); } b.disabled = false; return; }
    if (d.play !== undefined) { if (!app.project?.clips.length) return toast('Record or import audio to hear the preview'); await engine.init(); await engine.resume(); if (engine.playing) engine.stop(); else await engine.play(engine.pos); render(); return; }
    if (d.apply !== undefined) { applied = true; s.close(); }
  });
  function close() {
    cancelAnimationFrame(raf); untap();
    const { _mode, ...clean } = fx.params; fx.params = clean;
    if (mode === 'add' && temp) {
      const t = target(); if (t) { t.fx = t.fx.filter(x => x !== temp); changed({ render: false }); }
      if (applied && t) { const f = { ...structuredClone(fx), id: newFx(type).id }; commit(`Add ${def.name}`, () => { const tt = target(); tt.fx.push(f); tt.fxPreset = ''; tt.style = null; }); app.saveSettings({ recentFx: [type, ...(app.settings.recentFx || []).filter(x => x !== type)].slice(0, 12) }); toast(`${def.name} added to ${tgtId === 'master' ? 'the master bus' : esc(track(tgtId)?.name || 'track')}`); o.onApply?.(f); }
    } else if (mode === 'track' && original) {
      const t = target(), i = t?.fx.findIndex(x => x.id === fx.id) ?? -1;
      if (i >= 0) { t.fx[i] = structuredClone(original); changed({ render: false }); if (applied) commit(`Edit ${def.name}`, () => { const tt = target(), j = tt.fx.findIndex(x => x.id === fx.id); if (j >= 0) tt.fx[j] = { ...tt.fx[j], params: { ...fx.params }, enabled: fx.enabled }; }); }
      if (applied) o.onApply?.(fx);
    } else if (applied) o.onApply?.(structuredClone(fx));
    o.onClose?.(applied);
  }

  /* ---------- visuals (~30 fps while open) ---------- */
  let raf = 0, taps = null, last = 0;
  const instFor = () => { if (mode === 'slot') return null; const strip = tgtId === 'master' ? engine.graph?.master : engine.graph?.strip(tgtId); const outer = strip?.chain?.instances?.find(x => x.id === fx.id); return outer ? { outer, inner: outer.inner || outer } : null; };
  function untap() { if (!taps) return; try { taps.outer.output.disconnect(taps.an); } catch { /* */ } taps = null; }
  function frame(now) {
    raf = requestAnimationFrame(frame); if (!box.isConnected) return; if (now - last < 33) return; last = now;
    const cv = $('.fxe-cv', box); const x = fx.enabled && engine.playing ? instFor() : null;
    if (!x) untap(); else if (!taps || taps.outer !== x.outer) { untap(); try { const an = engine.ctx.createAnalyser(); an.fftSize = 2048; an.smoothingTimeConstant = 0.75; x.outer.output.connect(an); taps = { ...x, an, f: new Float32Array(an.frequencyBinCount) }; } catch { taps = null; } }
    if (type === 'proComp') { const gr = taps?.inner?.reduction ? Math.max(0, -taps.inner.reduction()) : 0, bar = $('[data-gr]', box); if (bar) { bar.style.width = `${Math.min(100, gr / 20 * 100)}%`; $('[data-grv]', box).textContent = `-${gr.toFixed(1)} dB`; } }
    if (!cv) return; const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return; const dpr = Math.min(2, devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const css = getComputedStyle(box), ac = css.getPropertyValue('--accent').trim() || '#f31b2c', ac2 = css.getPropertyValue('--accent-2').trim() || ac, mu = css.getPropertyValue('--muted').trim() || '#888';
    if (taps && type !== 'proReverb') drawSpectrum(g, W, H, taps, ac, type === 'eq10' ? 0.35 : 0.8);
    if (type === 'proReverb') drawRoom(g, W, H, fx.params, ac, ac2, now);
    else if (type === 'eq10') drawEq(g, W, H, fx.params, ac, ac2, mu, selBand);
    else if (type === 'proComp') drawComp(g, W, H, fx.params, ac, mu);
    else if (type === 'proDelay') drawDelay(g, W, H, fx.params, ac, ac2, mu);
    else if (!taps) { g.fillStyle = mu; g.font = '12px system-ui'; g.textAlign = 'center'; g.fillText(engine.playing ? 'Switch the effect on to see its output' : 'Press Preview to see the output', W / 2, H / 2); }
  }
  raf = requestAnimationFrame(frame);
  // EQ: drag the band points on the curve
  const cv0 = () => $('.fxe-cv', box);
  if (type === 'eq10') {
    let dragB = 0;
    const fx2x = (f, W) => (Math.log10(f / 20) / Math.log10(1000)) * W, x2f = (x, W) => 20 * Math.pow(1000, clamp(x / W, 0, 1)), g2y = (gdb, H) => H / 2 - (gdb / 15) * (H / 2 - 10), y2g = (y, H) => clamp(-((y - H / 2) / (H / 2 - 10)) * 15, -15, 15);
    box.addEventListener('pointerdown', e => { const cv = e.target.closest('.fxe-cv'); if (!cv) return; const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = 0, bd = 26; for (let i = 1; i <= 10; i++) { const dx = fx2x(fx.params['f' + i], r.width) - x, dy = g2y(fx.params['g' + i], r.height) - y, dd = Math.hypot(dx, dy); if (dd < bd) { bd = dd; best = i; } } if (!best) return; dragB = best; selBand = best; cv.setPointerCapture?.(e.pointerId); e.preventDefault(); });
    box.addEventListener('pointermove', e => { if (!dragB) return; const cv = cv0(); if (!cv) return; const r = cv.getBoundingClientRect(); fx.params['f' + dragB] = Math.round(clamp(x2f(e.clientX - r.left, r.width), 20, 20000)); fx.params['g' + dragB] = Math.round(y2g(e.clientY - r.top, r.height) * 2) / 2; push(); });
    box.addEventListener('pointerup', () => { if (dragB) { dragB = 0; const keep = cv0()?.parentElement.scrollTop; render(); } });
  }
  return { close: () => s.close(), fx };
}

/* ---------- drawing ---------- */
function drawSpectrum(g, W, H, taps, color, alpha) {
  taps.an.getFloatFrequencyData(taps.f); const n = taps.f.length, sr = taps.an.context.sampleRate; g.globalAlpha = alpha; g.fillStyle = color;
  for (let x = 0; x < W; x += 3) { const f = 20 * Math.pow(1000, x / W), i = Math.min(n - 1, Math.round(f / (sr / 2) * n)), db = taps.f[i]; const h = clamp((db + 100) / 80, 0, 1) * H; g.fillRect(x, H - h, 2, h); }
  g.globalAlpha = 1;
}
function drawRoom(g, W, H, p, ac, ac2, now) {
  const depth = 0.25 + p.size * 0.45, cx = W / 2, cy = H / 2, iw = W * (1 - depth), ih = H * (1 - depth), x0 = cx - iw / 2, y0 = cy - ih / 2;
  g.strokeStyle = ac; g.lineWidth = 1; g.globalAlpha = 0.85; g.strokeRect(4, 4, W - 8, H - 8); g.strokeRect(x0, y0, iw, ih);
  for (const [a, b] of [[[4, 4], [x0, y0]], [[W - 4, 4], [x0 + iw, y0]], [[4, H - 4], [x0, y0 + ih]], [[W - 4, H - 4], [x0 + iw, y0 + ih]]]) { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }
  g.globalAlpha = 0.25; for (let i = 1; i < 6; i++) { const t = i / 6; g.beginPath(); g.moveTo(4 + (x0 - 4) * t, H - 4 + (y0 + ih - H + 4) * t); g.lineTo(W - 4 + (x0 + iw - W + 4) * t, H - 4 + (y0 + ih - H + 4) * t); g.stroke(); g.beginPath(); g.moveTo(4 + (W - 8) * t, H - 4); g.lineTo(x0 + iw * t, y0 + ih); g.stroke(); }
  const pulse = 0.5 + 0.5 * Math.sin(now / (300 + p.decay * 200)), r = 4 + p.mix * 10 + pulse * 3, gr = g.createRadialGradient(cx, cy, 0, cx, cy, ih * 0.9 * (0.4 + p.width * 0.4));
  gr.addColorStop(0, ac2); gr.addColorStop(1, 'transparent'); g.globalAlpha = 0.25 + p.mix * 0.5; g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.globalAlpha = 1; g.fillStyle = ac2; g.beginPath(); g.arc(cx, cy, r * 0.5, 0, 7); g.fill();
  if (+p.freeze) { g.fillStyle = ac2; g.font = 'bold 11px system-ui'; g.textAlign = 'right'; g.fillText('FREEZE', W - 10, 18); }
}
let eqCtx = null;
function eqResponse(p, W) {
  eqCtx ||= (engine.ctx || new OfflineAudioContext(1, 1, 48000));
  const fr = new Float32Array(W), mag = new Float32Array(W), ph = new Float32Array(W), tot = new Float32Array(W).fill(0);
  for (let x = 0; x < W; x++) fr[x] = 20 * Math.pow(1000, x / W);
  const add = (type, f, q, gain) => { const b = eqCtx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = gain; b.getFrequencyResponse(fr, mag, ph); for (let x = 0; x < W; x++) tot[x] += 20 * Math.log10(Math.max(1e-6, mag[x])); };
  add('highpass', p.hp, 0.707, 0); add('lowpass', p.lp, 0.707, 0); for (let i = 1; i <= 10; i++) if (Math.abs(p['g' + i]) > 0.01) add('peaking', p['f' + i], p['q' + i], p['g' + i]);
  return tot;
}
function drawEq(g, W, H, p, ac, ac2, mu, sel) {
  const y = db => H / 2 - (clamp(db, -18, 18) / 15) * (H / 2 - 10);
  g.strokeStyle = mu; g.globalAlpha = 0.25; g.lineWidth = 1; for (const db of [-12, -6, 0, 6, 12]) { g.beginPath(); g.moveTo(0, y(db)); g.lineTo(W, y(db)); g.stroke(); }
  for (const f of [100, 1000, 10000]) { const x = (Math.log10(f / 20) / 3) * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  g.globalAlpha = 1; const tot = eqResponse(p, Math.max(2, Math.round(W)));
  const grd = g.createLinearGradient(0, 0, W, 0); grd.addColorStop(0, ac); grd.addColorStop(1, ac2);
  g.strokeStyle = grd; g.lineWidth = 2.5; g.beginPath(); for (let x = 0; x < tot.length; x++) { const yy = y(tot[x]); x ? g.lineTo(x, yy) : g.moveTo(x, yy); } g.stroke();
  for (let i = 1; i <= 10; i++) { const x = (Math.log10(p['f' + i] / 20) / 3) * W, yy = y(p['g' + i]); g.fillStyle = i === sel ? '#fff' : ac2; g.beginPath(); g.arc(x, yy, i === sel ? 6 : 4.5, 0, 7); g.fill(); }
  g.fillStyle = mu; g.font = '10px system-ui'; g.textAlign = 'left'; g.fillText('+12', 4, y(12) - 2); g.fillText('-12', 4, y(-12) - 2);
}
function drawComp(g, W, H, p, ac, mu) {
  const S = Math.min(W, H) - 16, ox = (W - S) / 2, oy = 8, map = db => (db + 60) / 60 * S;
  g.strokeStyle = mu; g.globalAlpha = 0.3; g.strokeRect(ox, oy, S, S); g.beginPath(); g.moveTo(ox, oy + S); g.lineTo(ox + S, oy); g.stroke(); g.globalAlpha = 1;
  g.strokeStyle = ac; g.lineWidth = 2.5; g.beginPath();
  for (let i = 0; i <= 120; i++) { const x = -60 + i * 0.5, k = p.knee, t = p.threshold; let yv; if (x < t - k / 2) yv = x; else if (x > t + k / 2) yv = t + (x - t) / p.ratio; else { const d = x - t + k / 2; yv = x + (1 / p.ratio - 1) * d * d / (2 * Math.max(0.01, k)); }
    yv += p.makeup; const px = ox + map(x), py = oy + S - map(clamp(yv, -60, 0)); i ? g.lineTo(px, py) : g.moveTo(px, py); }
  g.stroke(); g.fillStyle = mu; g.font = '10px system-ui'; g.fillText(`${p.threshold} dB · ${(+p.ratio).toFixed(1)}:1`, ox + 6, oy + 14);
}
function drawDelay(g, W, H, p, ac, ac2, mu) {
  const t = delaySeconds(p), span = Math.max(1.2, t * 6), base = H / 2; g.strokeStyle = mu; g.globalAlpha = 0.3; g.beginPath(); g.moveTo(0, base); g.lineTo(W, base); g.stroke(); g.globalAlpha = 1;
  let a = 1, k = 0; g.fillStyle = ac; g.fillRect(8, base - H * 0.4, 4, H * 0.8);
  for (let tt = t; tt < span && a > 0.03; tt += t, k++) { a *= p.feedback || 0.01; const amp = (k === 0 ? 1 : a / (p.feedback || 1)) * p.mix * 1.4, side = +p.pingpong ? (k % 2 ? 1 : -1) : 0, x = 8 + (tt / span) * (W - 20), h = clamp(amp, 0.04, 1) * H * 0.4;
    g.fillStyle = k % 2 ? ac2 : ac; g.fillRect(x, side > 0 ? base : base - h, 4, side ? h : h * 2); if (!side) g.fillRect(x, base, 4, 0); if (k > 40) break; }
  g.fillStyle = mu; g.font = '10px system-ui'; g.fillText(`${Math.round(t * 1000)} ms · ${Math.round(p.feedback * 100)}% feedback${+p.pingpong ? ' · ping-pong' : ''}`, 16, 14);
}
