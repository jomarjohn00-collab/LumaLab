// Effect-chain editor for a track or the master bus, plus the add-effect picker.
import { $, $$, esc, icon, sheet, toast, prompt, confirmDlg } from './dom.js';
import { app, commit, changed, snapshotForUndo, track, undo } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, FX_CATEGORIES, CHAIN_PRESETS, AUTOTUNE_PRESETS, FX_PRESETS, STYLE_GROUPS, findStyle, styleChain, newFx, ADD_DEFAULTS, chainFromPreset, defaultParams, CHAIN_CATEGORIES, exportPresets, duplicateName } from '../model/effects-def.js';
import { midiName, tunerScale } from '../dsp/scales.js';

const TUNERS = ['autotune', 'pitchcorrect'];
const targetOf = id => (id === 'master' ? app.project.master : track(id));
// 1.6.5: shared with the Custom FX builder
import { fmt, toSlider, fromSlider } from './fxfmt.js';
import { newCustomFx, customParamDefs, customFromChain } from '../model/custom-fx.js';
const CUSTOM_TAG = 'Custom FX';
/** catalogue-or-custom definition of a chain item (custom items describe their own knobs) */
const defOf = f => (f.type === 'custom' ? { name: f.custom?.name || 'Custom FX', tag: `${CUSTOM_TAG} · ${f.custom?.category || ''}`, desc: `${(f.custom?.slots || []).length} effects ${f.custom?.routing === 'parallel' ? 'in parallel' : 'in series'}: ${(f.custom?.slots || []).map(x => EFFECTS[x.type]?.name || x.type).join(f.custom?.routing === 'parallel' ? ' + ' : ' → ')}${f.custom?.desc ? ' — ' + f.custom.desc : ''}`, params: customParamDefs(f.custom || { macros: [] }) } : EFFECTS[f.type]);
/** chain -> preset storage: [type, params, enabled, customDefinition?] */
export const chainToPreset = fx => fx.map(f => (f.type === 'custom' ? [f.type, { ...f.params }, f.enabled, structuredClone(f.custom)] : [f.type, { ...f.params }, f.enabled]));

export function openFxPanel(targetId) {
  const tgt = targetOf(targetId); if (!tgt) return;
  const title = targetId === 'master' ? 'Master effects' : `Effects — ${tgt.name}`;
  const s = sheet('<div class="fxpanel"></div>', { title, full: true, onClose: () => { pitchTimer && clearInterval(pitchTimer); app.emit('change'); } });
  const box = $('.fxpanel', s.body);
  let pitchTimer = null, open = new Set(tgt.fx.slice(-1).map(f => f.id));

  let group = (t0 => STYLE_GROUPS.find(g => g.styles.some(x => x.name === t0?.style?.name))?.id || 'essentials')(tgt);
  const styleHtml = t => {
    const cur = t.style?.name, k = t.style?.intensity ?? app.settings.styleIntensity, g = STYLE_GROUPS.find(x => x.id === group);
    const deg = -135 + 270 * k, C = 2 * Math.PI * 44, arc = C * 0.75;
    return `<section class="vstyle glass">
      <div class="vs-head"><b>Vocal style</b><small class="muted">${cur ? esc(cur) : 'Off — pick a style'}</small></div>
      <div class="vs-knob ${cur ? '' : 'idle'}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="44" style="stroke-dasharray:${arc} ${C}"/><circle class="val" cx="50" cy="50" r="44" style="stroke-dasharray:${arc * k} ${C}"/></svg>
        <i class="vs-needle" style="transform:rotate(${deg}deg)"></i>
        <input type="range" min="0" max="100" step="1" value="${Math.round(k * 100)}" data-intensity aria-label="Style intensity" ${cur ? '' : 'disabled'}>
        <span class="vs-pct" data-ipct>${cur ? Math.round(k * 100) + '%' : 'Off'}</span><small class="vs-lab muted">Intensity</small></div>
      <div class="chips vs-groups" role="tablist">${STYLE_GROUPS.map(x => `<button class="chip ${x.id === group ? 'on' : ''}" data-sgroup="${x.id}" role="tab" aria-selected="${x.id === group}">${esc(x.name)}</button>`).join('')}</div>
      <div class="vs-styles">${cur ? `<button class="vs-btn" data-style=""><span class="vs-ic">✕</span><small>Off</small></button>` : ''}${g.styles.map(x => `<button class="vs-btn ${x.name === cur ? 'on' : ''}" data-style="${esc(x.name)}" title="${esc(x.desc)}"><span class="vs-ic">${esc(x.name.slice(0, 1))}</span><small>${esc(x.name)}</small></button>`).join('')}</div>
    </section>`;
  };
  const applyIntensity = (t, k) => { const st = findStyle(t.style?.name); if (!st) return; const c = styleChain(st, k, app.project).filter(f => f.type !== 'autotune'); // 1.7.6: Tune is not in the rack
    if (c.length !== t.fx.length || c.some((f, i) => f.type !== t.fx[i].type)) return false;
    c.forEach((f, i) => { Object.assign(t.fx[i].params, f.params); t.fx[i].enabled = f.enabled; }); t.style.intensity = k; return true; };

  const render = () => {
    const t = targetOf(targetId); if (!t) return s.close();
    const ups = app.settings.userPresets || [];
    box.innerHTML = `${targetId === 'master' ? '' : styleHtml(t)}
      <div class="fx-presets">
        <label class="ctl inline"><span>Preset</span><select class="field" data-preset>
          <option value="">${t.fxPreset ? 'Custom' : 'Choose a preset…'}</option>
          ${ups.length ? `<optgroup label="My presets">${ups.map(u => `<option value="u:${esc(u.name)}" ${t.fxPreset === 'u:' + u.name ? 'selected' : ''}>★ ${esc(u.name)}</option>`).join('')}</optgroup>` : ''}
          ${Object.entries(CHAIN_CATEGORIES).map(([c, names]) => `<optgroup label="${esc(c)}">${names.map(n => `<option value="${esc(n)}" ${t.fxPreset === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')}
          <optgroup label="More LumaLab presets">${Object.keys(CHAIN_PRESETS).filter(n => !Object.values(CHAIN_CATEGORIES).flat().includes(n)).map(n => `<option ${t.fxPreset === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>
        </select></label>
        <button class="btn primary sm" data-add>${icon('plus')} Add effect</button>
        <button class="btn ghost sm" data-savepreset ${t.fx.length ? '' : 'disabled'}>${icon('star')} Save as preset</button>
        <button class="btn ghost sm" data-build>${icon('wand')} Build custom FX</button>
        ${targetId !== 'master' && t.type === 'audio' ? `<button class="btn ghost sm" data-autovocal title="Measures this track's recording and builds a vocal chain from the numbers">${icon('sparkle')} Auto Vocal</button>` : ''}
      </div>
      ${t.fx.length ? `<label class="ctl blend glass"><span>Blend <small class="muted">wet / dry for the whole chain</small> <b data-blendv>${Math.round((t.fxBlend ?? 1) * 100)}%</b></span><input type="range" min="0" max="100" step="1" value="${Math.round((t.fxBlend ?? 1) * 100)}" data-blend aria-label="Chain blend"></label>` : ''}
      ${t.fx.length ? '' : '<p class="muted pad">No effects yet. Pick a preset or add effects one by one — they run top to bottom.</p>'}
      <div class="fx-list">${t.fx.map((f, i) => card(f, i, t.fx.length)).join('')}</div>`;
    bindPitchReadout();
    $('.vs-btn.on', box)?.scrollIntoView({ block: 'nearest', inline: 'center' });
  };

  const card = (f, i, n) => {
    const def = defOf(f), isOpen = open.has(f.id);
    const params = Object.entries(def.params).map(([k, p]) => p.type === 'track'
      ? `<label class="ctl"><span>${esc(p.label)}</span><select class="field" data-fx="${f.id}" data-k="${k}"><option value="">— choose a track —</option>${app.project.tracks.filter(x => x.id !== targetId).map(x => `<option value="${esc(x.id)}" ${f.params[k] === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`
      : p.type === 'choice'
      ? `<label class="ctl"><span>${esc(p.label)}</span><select class="field" data-fx="${f.id}" data-k="${k}">${p.options.map(([v, l]) => `<option value="${esc(v)}" ${String(f.params[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : `<label class="ctl"><span>${esc(p.label)} <b data-val="${f.id}-${k}">${fmt(p, f.params[k])}</b></span><input type="range" data-fx="${f.id}" data-k="${k}" min="${p.log ? 0 : p.min}" max="${p.log ? 1 : p.max}" step="${p.log ? 0.001 : p.step}" value="${toSlider(p, f.params[k])}"></label>`).join('');
    // 1.6.5: every effect has presets + Reset (back to defaults); AutoPitch keeps its pitch readout
    const fxp = f.type === 'custom' ? {} : FX_PRESETS[f.type] || {};
    const atPresets = `${f.type !== 'custom' ? `<div class="row-gap"><button class="btn ghost sm" data-proed="${f.id}">${icon('sliders') || icon('fx')} Open full editor</button></div>` : ''}${f.type === 'custom' ? `<div class="row-gap"><button class="btn ghost sm" data-cedit="${f.id}">${icon('edit')} Open in builder</button><button class="btn ghost sm" data-csave="${f.id}">${icon('star')} Save to My custom FX</button></div>` : ''}<div class="chips fx-pre">${Object.keys(fxp).map(n => `<button class="chip" data-fxp="${esc(n)}" data-fxid="${f.id}">${esc(n)}</button>`).join('')}<button class="chip ghost" data-reset="${f.id}" title="Back to the default settings">Reset</button></div>${TUNERS.includes(f.type) ? `<div class="pitch-read small mono" data-pitch="${f.id}">Pitch: —</div>` : ''}`;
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
    const at = t.fx.find(f => TUNERS.includes(f.type) && f.enabled); if (!at) return;
    const strip = targetId === 'master' ? engine.graph?.master : engine.graph?.strip(targetId);
    const inst = strip?.chain.instances.find(x => x.id === at.id); if (!inst) return;
    inst.onPitch = d => { const el = $(`[data-pitch="${at.id}"]`, box); if (el) el.textContent = d.freq > 0 ? `Pitch: ${d.freq.toFixed(1)} Hz → ${d.target >= 0 ? midiName(d.target) : '—'} (${d.shift >= 0 ? '+' : ''}${(d.shift * 100).toFixed(0)} ct)` : 'Pitch: — (play or monitor a voice)'; };
  };

  let gesture = null;
  box.addEventListener('input', e => {
    const el = e.target, t = targetOf(targetId);
    if (el.dataset.intensity !== undefined) {
      const k = +el.value / 100; if (gesture !== 'intensity') { snapshotForUndo('Style intensity'); gesture = 'intensity'; }
      if (applyIntensity(t, k) === false) { t.style = null; toast('The chain was edited, so the style was detached'); render(); return; }
      const knob = el.closest('.vs-knob'), C = 2 * Math.PI * 44; $('.val', knob).style.strokeDasharray = `${C * 0.75 * k} ${C}`; $('.vs-needle', knob).style.transform = `rotate(${-135 + 270 * k}deg)`; $('[data-ipct]', knob).textContent = Math.round(k * 100) + '%';
      changed({ render: false }); return;
    }
    if (el.dataset.blend !== undefined) {
      if (gesture !== 'blend') { snapshotForUndo('Chain blend'); gesture = 'blend'; }
      t.fxBlend = +el.value / 100; $('[data-blendv]', box).textContent = el.value + '%'; changed({ render: false }); return;
    }
    if (el.dataset.fx) {
      const f = t.fx.find(x => x.id === el.dataset.fx), p = defOf(f).params[el.dataset.k];
      const g = f.id + el.dataset.k; if (gesture !== g) { snapshotForUndo(`${defOf(f).name} ${p.label}`); gesture = g; }
      f.params[el.dataset.k] = p.type === 'track' ? el.value : p.type === 'choice' ? (typeof p.def === 'number' ? Number(el.value) : el.value) : fromSlider(p, el.value);
      const lab = $(`[data-val="${f.id}-${el.dataset.k}"]`, box); if (lab) lab.textContent = fmt(p, f.params[el.dataset.k]);
      t.fxPreset = ''; t.style = null;
      changed({ render: false });
      if (p.type === 'choice') bindPitchReadout();
    }
  });
  box.addEventListener('change', e => {
    gesture = null;
    const el = e.target, t = targetOf(targetId);
    if (el.dataset.preset !== undefined && el.value.startsWith('u:')) {
      const u = (app.settings.userPresets || []).find(x => 'u:' + x.name === el.value); if (!u) return;
      commit(`Preset ${u.name}`, () => { t.fx = userChain(u); t.fxPreset = el.value; t.style = null; });
      open = new Set(); render(); toast(`Preset: ${u.name}`); app.saveSettings({ recentFx: recent(el.value) });
    } else if (el.dataset.preset !== undefined && el.value) {
      const name = el.value;
      commit(`Preset ${name}`, () => { t.style = null; t.fx = chainFromPreset(name); t.fxPreset = name; if (targetId !== 'master') t.fx.forEach(f => { if (TUNERS.includes(f.type)) { f.params.key = app.project.key; f.params.scale = tunerScale(app.project.scale); } }); });
      open = new Set(); render(); toast(`Preset: ${name}`);
    } else if (el.dataset.en) {
      commit('Toggle effect', () => { const f = t.fx.find(x => x.id === el.dataset.en); f.enabled = el.checked; t.fxPreset = ''; t.style = null; });
      render();
    }
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const t = targetOf(targetId), d = b.dataset;
    if (d.add !== undefined) return openPicker(targetId, f => { if (f) open.add(f.id); render(); });
    if (d.sgroup) { group = d.sgroup; render(); return; }
    if (d.style !== undefined) {
      if (!d.style) { commit('Vocal style off', () => { t.fx = []; t.style = null; t.fxPreset = ''; }); open = new Set(); render(); toast('Vocal style off'); return; }
      const st = findStyle(d.style), k = t.style?.intensity ?? app.settings.styleIntensity;
      const go = () => { commit(`Style ${st.name}`, () => { t.fx = styleChain(st, k, app.project); t.style = { name: st.name, intensity: k }; t.fxPreset = ''; }); open = new Set(); render(); toast(`Style: ${st.name}`); app.saveSettings({ recentFx: recent('s:' + st.name) }); };
      return go(); // applies instantly; Undo restores the previous chain
    }
    if (d.autovocal !== undefined) return autoVocal(targetId, render);
    if (d.savepreset !== undefined) {
      prompt('Save preset', t.style?.name ? `My ${t.style.name}` : 'My preset', { placeholder: 'Preset name' }).then(name => {
        name = (name || '').trim(); if (!name) return; const ups = (app.settings.userPresets || []).filter(u => u.name !== name);
        ups.unshift({ name, created: Date.now(), chain: chainToPreset(t.fx) }); app.saveSettings({ userPresets: ups });
        commit('Save preset', () => { t.fxPreset = 'u:' + name; }); render(); toast(`Saved “${name}” to My presets`); });
      return;
    }
    if (d.build !== undefined) {
      // empty builder, or start from this chain when it has effects (each becomes a slot)
      const start = t.fx.length && t.fx.every(f => f.type !== 'custom') ? customFromChain(t.fx, t.fxPreset ? t.fxPreset.replace(/^u:/, '') + ' FX' : 'My FX') : undefined;
      return import('./fxbuilder.js').then(m => m.openFxBuilder({ def: start, targetId, onDone: render }));
    }
    if (d.proed) { const f = t.fx.find(x => x.id === d.proed); if (f) return import('./fxeditor.js').then(m => m.openEffectEditor({ fx: f, mode: 'track', targetId, onClose: () => render() })); } // 1.7.1
    if (d.cedit) { const f = t.fx.find(x => x.id === d.cedit); return import('./fxbuilder.js').then(m => m.openFxBuilder({ def: f.custom, savedName: (app.settings.customFx || []).some(x => x.name === f.custom?.name) ? f.custom.name : '', targetId, itemId: f.id, onDone: render })); }
    if (d.csave) {
      const f = t.fx.find(x => x.id === d.csave), list = app.settings.customFx || [], c = { ...structuredClone(f.custom), mix: f.params.mix, output: f.params.output, macros: (f.custom.macros || []).map((m, i) => ({ ...m, value: f.params['m' + i] ?? m.value })), edited: Date.now() };
      app.saveSettings({ customFx: [c, ...list.filter(x => x.name !== c.name)] }); toast(`Saved “${c.name}” to My custom FX`); return;
    }
    if (d.toggle) { open.has(d.toggle) ? open.delete(d.toggle) : open.add(d.toggle); $(`[data-card="${d.toggle}"]`, box).classList.toggle('open'); return; }
    if (d.up || d.down) {
      const id = d.up || d.down, i = t.fx.findIndex(f => f.id === id), j = i + (d.up ? -1 : 1);
      commit('Reorder effects', () => { const [f] = t.fx.splice(i, 1); t.fx.splice(j, 0, f); t.fxPreset = ''; t.style = null; }); render(); return;
    }
    if (d.rm) { commit('Remove effect', () => { t.fx = t.fx.filter(f => f.id !== d.rm); t.fxPreset = ''; t.style = null; }); render(); return; }
    if (d.fxp) {
      const f = t.fx.find(x => x.id === d.fxid), pr = (FX_PRESETS[f.type] || {})[d.fxp]; if (!pr) return;
      commit(`${EFFECTS[f.type].name}: ${d.fxp}`, () => { Object.assign(f.params, defaultParams(f.type), keepKey(f), pr); t.fxPreset = ''; t.style = null; });
      render(); toast(`${EFFECTS[f.type].name}: ${d.fxp}`); return;
    }
    if (d.reset) {
      const f = t.fx.find(x => x.id === d.reset), def = defOf(f);
      commit(`Reset ${def.name}`, () => { f.params = f.type === 'custom' ? Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, p.def])) : { ...defaultParams(f.type), ...keepKey(f) }; t.fxPreset = ''; t.style = null; });
      render(); toast(`${def.name} reset`);
    }
  });
  render();
}

/** effect picker: categories -> effects. cb(newFx) after adding */
export function openPicker(targetId, cb) {
  const mine = app.settings.customFx || [];
  const s = sheet(`<div class="picker"><section><h3>My custom FX</h3><p class="small muted">Your own effects built from any of the 71 effects — free and unlimited.</p>
      <div class="fx-grid"><button class="fx-tile glass preset" data-newcustom><span class="tag">New</span><b>${icon('plus')} Build a custom FX</b><small>Stack, reorder and tweak effects, add macro knobs, save it with a name.</small></button>${mine.map(c => `<button class="fx-tile glass preset" ${c.color ? `style="--pc:${esc(c.color)}"` : ''} data-custom="${esc(c.name)}"><span class="tag">${esc(c.category || CUSTOM_TAG)}</span><b>${esc(c.name)}</b><small>${esc(c.desc || c.slots.map(x => EFFECTS[x.type]?.name || x.type).join(c.routing === 'parallel' ? ' + ' : ' → '))}</small></button>`).join('')}</div></section>${FX_CATEGORIES.map(c => `<section><h3>${esc(c.name)}</h3><p class="small muted">${esc(c.desc)}</p>
      <div class="fx-grid">${Object.entries(EFFECTS).filter(([, d]) => d.category === c.id && !d.hidden).map(([k, d]) => `<button class="fx-tile glass" data-type="${k}"><span class="tag">${esc(d.tag)}</span><b>${esc(d.name)}</b><small>${esc(d.desc)}</small></button>`).join('')}</div></section>`).join('')}</div>`, { title: 'Add effect', full: true });
  s.body.onclick = e => {
    if (e.target.closest('[data-newcustom]')) { s.close(); return import('./fxbuilder.js').then(m => m.openFxBuilder({ targetId, onDone: () => cb?.() })); }
    const c = e.target.closest('[data-custom]');
    if (c) { const f = addCustom(targetId, c.dataset.custom); s.close(); if (f) cb?.(f); return; }
    const b = e.target.closest('[data-type]'); if (!b) return;
    const f = addEffect(targetId, b.dataset.type);
    s.close(); cb?.(f);
  };
}

export function addEffect(targetId, type) {
  const extra = TUNERS.includes(type) || type === 'harmony' ? { key: app.project.key, scale: tunerScale(app.project.scale) } : {};
  if ('bpm' in EFFECTS[type].params) extra.bpm = app.project.bpm; // beat-synced effects start at the song tempo
  const f = newFx(type, { ...(ADD_DEFAULTS[type] || {}), ...extra });
  commit(`Add ${EFFECTS[type].name}`, () => { const t = targetOf(targetId); t.fx.push(f); t.fxPreset = ''; t.style = null; });
  app.saveSettings({ recentFx: recent(type) });
  toast(`${EFFECTS[type].name} added`);
  return f;
}

/** add a saved custom effect to a track or the master bus */
export function addCustom(targetId, name) {
  const c = (app.settings.customFx || []).find(x => x.name === name); if (!c) return null;
  const f = newCustomFx(c);
  commit(`Add ${c.name}`, () => { const t = targetOf(targetId); t.fx.push(f); t.fxPreset = ''; t.style = null; });
  app.saveSettings({ recentFx: recent('c:' + name) }); toast(`${c.name} added`);
  return f;
}

export function applyPreset(targetId, name) {
  commit(`Preset ${name}`, () => { const t = targetOf(targetId); t.fx = chainFromPreset(name); t.fxPreset = name; t.style = null; });
  app.saveSettings({ recentFx: recent(name) });
  toast(`Preset “${name}” applied`);
}
export { $$ };

/** 1.6.6 Auto Vocal: measure the track's recording (up to 60 s), build the chain from the numbers, show why, apply */
async function autoVocal(targetId, onDone) {
  const t = targetOf(targetId); if (!t) return;
  toast('Analyzing the recording…', 2500);
  try {
    const { measureTrack } = await import('./fxai.js'), { autoVocalChain } = await import('../model/autovocal.js');
    const a = await measureTrack(targetId); if (!a) return toast('Record or import audio on this track first');
    const r = autoVocalChain(a, { key: app.project.key, scale: app.project.scale });
    const s = sheet(`<div class="clip-ai"><p class="small muted">Measured: voice ${a.loudDb.toFixed(0)} dBFS · peak ${a.peakDb.toFixed(1)} dBFS · noise floor ${a.noiseFloorDb.toFixed(0)} dBFS · crest ${a.crestDb.toFixed(0)} dB · brightness ${Math.round(a.centroidHz)} Hz · sibilance ${Math.round(a.sibilance * 100)} %</p><ul class="small">${r.chain.map(f => `<li><b>${esc(f.name)}</b> — ${esc(f.why)}</li>`).join('')}</ul><div class="row-end"><button class="btn ghost" data-c>Cancel</button><button class="btn primary" data-ok>${t.fx.length ? 'Replace FX with this chain' : 'Apply'}</button></div></div>`, { title: 'Auto Vocal' });
    $('[data-c]', s.body).onclick = () => s.close();
    $('[data-ok]', s.body).onclick = () => { s.close(); commit('Auto Vocal', () => { t.fx = r.fx(); t.fxPreset = 'Auto Vocal'; t.style = null; }); onDone?.(); toast('Auto Vocal applied — undo restores your previous FX'); };
  } catch (e) { toast(e.message || 'Analysis failed'); }
}

/** most-recent-first list of used effects ("type"), presets ("Name" / "u:Name") and styles ("s:Name"), max 12 */
export const recent = id => [id, ...(app.settings.recentFx || []).filter(x => x !== id)].slice(0, 12);

/** apply a vocal style or a saved preset from outside the panel (Effects page) */
export function applyStyle(targetId, name) {
  const st = findStyle(name); if (!st) return; const k = app.settings.styleIntensity;
  commit(`Style ${name}`, () => { const t = targetOf(targetId); t.fx = styleChain(st, k, app.project); t.style = { name, intensity: k }; t.fxPreset = ''; });
  app.saveSettings({ recentFx: recent('s:' + name) }); toast(`Style “${name}” applied`);
}
export function applyUserPreset(targetId, name) {
  const u = (app.settings.userPresets || []).find(x => x.name === name); if (!u) return;
  commit(`Preset ${name}`, () => { const t = targetOf(targetId); t.fx = userChain(u); t.fxPreset = 'u:' + name; t.style = null; });
  app.saveSettings({ recentFx: recent('u:' + name) }); toast(`Preset “${name}” applied`);
}

// (1.6.4 had `userChain = u => userChain(u)`, which recursed forever: applying a saved preset crashed)
const userChain = u => (u.chain || []).filter(([ty, , , c]) => EFFECTS[ty] || (ty === 'custom' && c)).map(([ty, params, enabled, c]) => { const f = ty === 'custom' ? Object.assign(newCustomFx(c), { params: { ...newCustomFx(c).params, ...params } }) : newFx(ty, params); if (enabled === false) f.enabled = false; return f; });
/** settings that follow the project, kept through presets / reset: key + scale for tuners, tempo for synced effects, sidechain source */
const keepKey = f => { const o = {}; for (const k of ['key', 'scale', 'source', 'bpm']) if (k in f.params && k in (EFFECTS[f.type]?.params || {})) o[k] = f.params[k]; return o; };

/**
 * Audition a preset/style on a track: it is applied (one undo step), playback starts if stopped, and a bar offers
 * Keep or Revert. Revert undoes exactly the preview; Keep leaves it applied.
 */
export async function previewChain(targetId, kind, name) {
  const t = targetOf(targetId); if (!t) return;
  const label = kind === 'style' ? `Style ${name}` : `Preset ${name}`;
  const before = JSON.stringify(t.fx);
  if (kind === 'style') applyStyle(targetId, name); else if (kind === 'user') applyUserPreset(targetId, name); else applyPreset(targetId, name);
  if (JSON.stringify(targetOf(targetId).fx) === before) return;
  let started = false;
  if (!engine.playing && app.project.clips.length) {
    await engine.init(); await engine.resume();
    const c = app.project.clips.find(x => x.trackId === targetId && x.id === app.selectedClip) || app.project.clips.find(x => x.trackId === targetId) || app.project.clips[0];
    await engine.play(c ? c.start : engine.pos); started = true;
  }
  const bar = sheet(`<div class="dlg preview-bar"><p>Previewing <b>${esc(name)}</b> on <b>${esc(t.name)}</b>${app.project.clips.length ? '' : ' — record or import audio to hear it'}.</p>
    <div class="row-end"><button class="btn ghost" data-revert>Revert</button><button class="btn primary" data-keep>Keep</button></div></div>`, { title: 'Preview', cls: 'compact', onClose: () => { if (started && engine.playing) engine.stop(); } });
  $('[data-revert]', bar.body).onclick = () => { if (app.history.canUndo) { undo(); toast(`Reverted ${label}`); } bar.close(); };
  $('[data-keep]', bar.body).onclick = () => { toast(`Kept ${label}`); bar.close(); };
}

const PRESET_COLORS = ['#f31b2c', '#ff7a3d', '#ffc23d', '#2bd98f', '#22c3e6', '#3d8bff', '#8b5cff', '#ff5cc8', '#e0e0e0'];
/** Preset details: rename, description, colour, replace its chain with the selected track's chain, or delete. */
export function editUserPreset(name, onDone) {
  const ups = app.settings.userPresets || [], u = ups.find(x => x.name === name); if (!u) return;
  const tgt = app.project && targetOf(app.selectedTrack);
  const s = sheet(`<div class="dlg preset-details">
    <label class="ctl"><span>Name</span><input class="field" data-n value="${esc(u.name)}" maxlength="40"></label>
    <label class="ctl"><span>Description <small class="muted" data-cnt>${(u.desc || '').length}/80</small></span><textarea class="field" data-d maxlength="80" rows="2" placeholder="Describe your preset in a few words…">${esc(u.desc || '')}</textarea></label>
    <label class="ctl"><span>Category</span><select class="field" data-cat><option value="">None</option>${Object.keys(CHAIN_CATEGORIES).map(c => `<option ${u.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <div class="swatches">${PRESET_COLORS.map(c => `<button class="swatch ${c === (u.color || PRESET_COLORS[0]) ? 'on' : ''}" style="--c:${c}" data-c="${c}" aria-label="Colour ${c}"></button>`).join('')}</div>
    <p class="small muted">${u.chain.length} effect${u.chain.length === 1 ? '' : 's'}: ${esc(u.chain.map(([ty, , , c]) => (ty === 'custom' ? c?.name : EFFECTS[ty]?.name) || ty).join(' → '))}</p>
    ${tgt?.fx?.length ? `<label class="check"><input type="checkbox" data-upd> Replace the chain with the effects on “${esc(tgt.name)}” (${tgt.fx.length})</label>` : ''}
    <div class="row-gap"><button class="btn ghost sm" data-dup>${icon('copy')} Duplicate</button><button class="btn ghost sm" data-share>${icon('share')} Share / export</button></div>
    <div class="row-end"><button class="btn ghost danger" data-del>${icon('trash')} Delete</button><button class="btn primary" data-save>Save</button></div></div>`, { title: 'Preset details' });
  let color = u.color || PRESET_COLORS[0];
  $('[data-d]', s.body).oninput = e => { $('[data-cnt]', s.body).textContent = `${e.target.value.length}/80`; };
  s.body.addEventListener('click', async e => {
    const c = e.target.closest('[data-c]'); if (c) { color = c.dataset.c; $$('.swatch', s.body).forEach(b => b.classList.toggle('on', b === c)); return; }
    if (e.target.closest('[data-dup]')) {
      const list = app.settings.userPresets || [], copyName = duplicateName(u.name, list);
      app.saveSettings({ userPresets: [{ ...structuredClone(u), name: copyName, created: Date.now() }, ...list] }); toast(`Duplicated as “${copyName}”`); s.close(); onDone?.(); return;
    }
    if (e.target.closest('[data-share]')) {
      const blob = new Blob([JSON.stringify(exportPresets([u]), null, 2)], { type: 'application/json' });
      const { shareOrDownload } = await import('../audio/native.js'); await shareOrDownload(blob, `${u.name.replace(/[\\/:*?"<>|]/g, '_')}.lumalab-preset.json`, { preferShare: true }); return;
    }
    if (e.target.closest('[data-del]')) {
      if (!(await confirmDlg('Delete preset?', `“${u.name}” will be removed from My presets.`, { ok: 'Delete', danger: true }))) return;
      app.saveSettings({ userPresets: (app.settings.userPresets || []).filter(x => x.name !== u.name) }); toast(`Deleted “${u.name}”`); s.close(); onDone?.(); return;
    }
    if (e.target.closest('[data-save]')) {
      const n = $('[data-n]', s.body).value.trim(); if (!n) return toast('Give the preset a name');
      if (n !== u.name && ups.some(x => x.name === n)) return toast(`You already have a preset called “${n}”`);
      const upd = { ...u, name: n, desc: $('[data-d]', s.body).value.trim(), color, category: $('[data-cat]', s.body).value, edited: Date.now() };
      if ($('[data-upd]', s.body)?.checked) upd.chain = chainToPreset(tgt.fx);
      app.saveSettings({ userPresets: (app.settings.userPresets || []).map(x => (x.name === u.name ? upd : x)) });
      if (n !== u.name && app.project) for (const t of app.project.tracks) if (t.fxPreset === 'u:' + u.name) t.fxPreset = 'u:' + n;
      toast(`Saved “${n}”`); s.close(); onDone?.();
    }
  });
}
