// Effect-chain editor for a track or the master bus, plus the add-effect picker.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, FX_CATEGORIES, CHAIN_PRESETS, AUTOTUNE_PRESETS, newFx, chainFromPreset } from '../model/effects-def.js';
import { midiName } from '../dsp/scales.js';

const targetOf = id => (id === 'master' ? app.project.master : track(id));
const fmt = (p, v) => {
  if (p.type === 'choice') return '';
  if (p.pct) return Math.round(v * 100) + '%';
  if (p.unit === 'Hz') return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
  if (p.unit === 's') return v < 1 ? Math.round(v * 1000) + ' ms' : v.toFixed(2) + ' s';
  const d = p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2;
  return (+v).toFixed(d) + (p.unit ? ' ' + p.unit : '');
};
// log-scaled sliders for frequencies
const toSlider = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : v);
const fromSlider = (p, s) => { if (!p.log) return +s; const v = p.min * Math.pow(p.max / p.min, +s); return p.step >= 1 ? Math.round(v / p.step) * p.step : v; };

export function openFxPanel(targetId) {
  const tgt = targetOf(targetId); if (!tgt) return;
  const title = targetId === 'master' ? 'Master effects' : `Effects — ${tgt.name}`;
  const s = sheet('<div class="fxpanel"></div>', { title, full: true, onClose: () => { pitchTimer && clearInterval(pitchTimer); app.emit('change'); } });
  const box = $('.fxpanel', s.body);
  let pitchTimer = null, open = new Set(tgt.fx.slice(-1).map(f => f.id));

  const render = () => {
    const t = targetOf(targetId); if (!t) return s.close();
    box.innerHTML = `
      <div class="fx-presets">
        <label class="ctl inline"><span>Preset</span><select class="field" data-preset>
          <option value="">${t.fxPreset ? 'Custom' : 'Choose a preset…'}</option>
          ${Object.keys(CHAIN_PRESETS).map(n => `<option ${t.fxPreset === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
        </select></label>
        <button class="btn primary sm" data-add>${icon('plus')} Add effect</button>
      </div>
      ${t.fx.length ? '' : '<p class="muted pad">No effects yet. Pick a preset or add effects one by one — they run top to bottom.</p>'}
      <div class="fx-list">${t.fx.map((f, i) => card(f, i, t.fx.length)).join('')}</div>`;
    bindPitchReadout();
  };

  const card = (f, i, n) => {
    const def = EFFECTS[f.type], isOpen = open.has(f.id);
    const params = Object.entries(def.params).map(([k, p]) => p.type === 'choice'
      ? `<label class="ctl"><span>${esc(p.label)}</span><select class="field" data-fx="${f.id}" data-k="${k}">${p.options.map(([v, l]) => `<option value="${esc(v)}" ${String(f.params[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : `<label class="ctl"><span>${esc(p.label)} <b data-val="${f.id}-${k}">${fmt(p, f.params[k])}</b></span><input type="range" data-fx="${f.id}" data-k="${k}" min="${p.log ? 0 : p.min}" max="${p.log ? 1 : p.max}" step="${p.log ? 0.001 : p.step}" value="${toSlider(p, f.params[k])}"></label>`).join('');
    const atPresets = f.type === 'autotune' ? `<div class="chips">${Object.keys(AUTOTUNE_PRESETS).map(n => `<button class="chip" data-atp="${esc(n)}" data-fxid="${f.id}">${esc(n)}</button>`).join('')}</div><div class="pitch-read small mono" data-pitch="${f.id}">Pitch: —</div>` : '';
    return `<div class="fx-card glass ${f.enabled ? '' : 'off'} ${isOpen ? 'open' : ''}" data-card="${f.id}">
      <div class="fx-head">
        <label class="switch sm" title="On/off"><input type="checkbox" data-en="${f.id}" ${f.enabled ? 'checked' : ''}><span></span></label>
        <button class="fx-title" data-toggle="${f.id}"><b>${esc(def.name)}</b><small>${esc(def.tag)}</small></button>
        <button class="icon-btn sm" data-up="${f.id}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${icon('back')}</button>
        <button class="icon-btn sm" data-down="${f.id}" ${i === n - 1 ? 'disabled' : ''} aria-label="Move down">${icon('chevron')}</button>
        <button class="icon-btn sm danger" data-rm="${f.id}" aria-label="Remove">${icon('trash')}</button>
      </div>
      <div class="fx-body">${atPresets}<p class="small muted">${esc(def.desc)}</p><div class="params">${params}</div></div></div>`;
  };

  const bindPitchReadout = () => {
    clearInterval(pitchTimer);
    const t = targetOf(targetId);
    const at = t.fx.find(f => f.type === 'autotune' && f.enabled); if (!at) return;
    const strip = targetId === 'master' ? engine.graph?.master : engine.graph?.strip(targetId);
    const inst = strip?.chain.instances.find(x => x.id === at.id); if (!inst) return;
    inst.onPitch = d => { const el = $(`[data-pitch="${at.id}"]`, box); if (el) el.textContent = d.freq > 0 ? `Pitch: ${d.freq.toFixed(1)} Hz → ${d.target >= 0 ? midiName(d.target) : '—'} (${d.shift >= 0 ? '+' : ''}${(d.shift * 100).toFixed(0)} ct)` : 'Pitch: — (play or monitor a voice)'; };
  };

  let gesture = null;
  box.addEventListener('input', e => {
    const el = e.target, t = targetOf(targetId);
    if (el.dataset.fx) {
      const f = t.fx.find(x => x.id === el.dataset.fx), p = EFFECTS[f.type].params[el.dataset.k];
      const g = f.id + el.dataset.k; if (gesture !== g) { snapshotForUndo(`${EFFECTS[f.type].name} ${p.label}`); gesture = g; }
      f.params[el.dataset.k] = p.type === 'choice' ? (typeof p.def === 'number' ? Number(el.value) : el.value) : fromSlider(p, el.value);
      const lab = $(`[data-val="${f.id}-${el.dataset.k}"]`, box); if (lab) lab.textContent = fmt(p, f.params[el.dataset.k]);
      t.fxPreset = '';
      changed({ render: false });
      if (p.type === 'choice') bindPitchReadout();
    }
  });
  box.addEventListener('change', e => {
    gesture = null;
    const el = e.target, t = targetOf(targetId);
    if (el.dataset.preset !== undefined && el.value) {
      const name = el.value;
      commit(`Preset ${name}`, () => { t.fx = chainFromPreset(name); t.fxPreset = name; if (targetId !== 'master') t.fx.forEach(f => { if (f.type === 'autotune') { f.params.key = app.project.key; f.params.scale = ['major', 'minor', 'chromatic'].includes(app.project.scale) ? app.project.scale : 'chromatic'; } }); });
      open = new Set(); render(); toast(`Preset: ${name}`);
    } else if (el.dataset.en) {
      commit('Toggle effect', () => { const f = t.fx.find(x => x.id === el.dataset.en); f.enabled = el.checked; t.fxPreset = ''; });
      render();
    }
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const t = targetOf(targetId), d = b.dataset;
    if (d.add !== undefined) return openPicker(targetId, f => { open.add(f.id); render(); });
    if (d.toggle) { open.has(d.toggle) ? open.delete(d.toggle) : open.add(d.toggle); $(`[data-card="${d.toggle}"]`, box).classList.toggle('open'); return; }
    if (d.up || d.down) {
      const id = d.up || d.down, i = t.fx.findIndex(f => f.id === id), j = i + (d.up ? -1 : 1);
      commit('Reorder effects', () => { const [f] = t.fx.splice(i, 1); t.fx.splice(j, 0, f); t.fxPreset = ''; }); render(); return;
    }
    if (d.rm) { commit('Remove effect', () => { t.fx = t.fx.filter(f => f.id !== d.rm); t.fxPreset = ''; }); render(); return; }
    if (d.atp) {
      commit(`AutoTune ${d.atp}`, () => { const f = t.fx.find(x => x.id === d.fxid); Object.assign(f.params, AUTOTUNE_PRESETS[d.atp]); t.fxPreset = ''; });
      render(); toast(`AutoTune: ${d.atp}`);
    }
  });
  render();
}

/** effect picker: categories -> effects. cb(newFx) after adding */
export function openPicker(targetId, cb) {
  const s = sheet(`<div class="picker">${FX_CATEGORIES.map(c => `<section><h3>${esc(c.name)}</h3><p class="small muted">${esc(c.desc)}</p>
      <div class="fx-grid">${Object.entries(EFFECTS).filter(([, d]) => d.category === c.id).map(([k, d]) => `<button class="fx-tile glass" data-type="${k}"><span class="tag">${esc(d.tag)}</span><b>${esc(d.name)}</b><small>${esc(d.desc)}</small></button>`).join('')}</div></section>`).join('')}</div>`, { title: 'Add effect', full: true });
  s.body.onclick = e => {
    const b = e.target.closest('[data-type]'); if (!b) return;
    const f = addEffect(targetId, b.dataset.type);
    s.close(); cb?.(f);
  };
}

export function addEffect(targetId, type) {
  const extra = type === 'autotune' ? { key: app.project.key, scale: ['major', 'minor', 'chromatic'].includes(app.project.scale) ? app.project.scale : 'chromatic' } : {};
  const f = newFx(type, extra);
  commit(`Add ${EFFECTS[type].name}`, () => { const t = targetOf(targetId); t.fx.push(f); t.fxPreset = ''; });
  toast(`${EFFECTS[type].name} added`);
  return f;
}

export function applyPreset(targetId, name) {
  commit(`Preset ${name}`, () => { const t = targetOf(targetId); t.fx = chainFromPreset(name); t.fxPreset = name; });
  toast(`Preset “${name}” applied`);
}
export { $$ };
