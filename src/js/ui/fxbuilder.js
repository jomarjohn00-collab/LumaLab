// 1.6.5 Custom FX builder: stack any of the catalogue effects, reorder them, tweak every parameter, pick serial or
// parallel routing, set a mix and level per slot, map macro knobs to several parameters at once, then name it, give it
// a category and save it to "My custom FX". Everything is free and unlimited apart from a sane rack size.
import { $, $$, esc, icon, sheet, toast, confirmDlg } from './dom.js';
import { app, changed, commit, snapshotForUndo, track } from '../state.js';
import { EFFECTS, FX_CATEGORIES } from '../model/effects-def.js';
import { MAX_SLOTS, MAX_MACROS, CUSTOM_CATEGORIES, ROUTINGS, newSlot, newCustomDef, sanitizeCustomDef, newCustomFx, macroTargetsFor, paramRange, exportCustomFx, resolveSlots } from '../model/custom-fx.js';
import { fmt, toSlider, fromSlider } from './fxfmt.js';

const COLORS = ['', '#f31b2c', '#ff7a3d', '#ffc23d', '#2bd98f', '#22c3e6', '#3d8bff', '#8b5cff', '#ff5cc8'];
const targetOf = id => (id === 'master' ? app.project?.master : track(id));
const SLOT_MIX = { label: 'Mix', min: 0, max: 1, step: 0.01, pct: true }, SLOT_LEVEL = { label: 'Level', min: -24, max: 12, step: 0.5, unit: 'dB' };
const slider = (p, v, attrs) => `<label class="ctl"><span>${esc(p.label)} <b>${fmt(p, v)}</b></span><input type="range" ${attrs} min="${p.log ? 0 : p.min}" max="${p.log ? 1 : p.max}" step="${p.log ? 0.001 : p.step}" value="${toSlider(p, v)}"></label>`;

export const customList = () => app.settings.customFx || [];
export function saveCustomList(list) { app.saveSettings({ customFx: list }); }

/**
 * Open the builder.
 * @param {object} o
 * @param {object} [o.def]       definition to edit (a saved custom effect or the copy inside a chain item)
 * @param {string} [o.savedName] name it is saved under in My custom FX (editing an existing one)
 * @param {string} [o.targetId]  track id or 'master' — enables "Add to track" and live audition
 * @param {string} [o.itemId]    chain item (type 'custom') on the target that follows every edit live
 */
export function openFxBuilder({ def, savedName = '', targetId = '', itemId = '', onDone } = {}) {
  let d = sanitizeCustomDef(def ? structuredClone(def) : newCustomDef(nextName()));
  let open = new Set(d.slots.length ? [] : []), itemRef = itemId, dirty = false;
  if (itemRef) snapshotForUndo('Edit custom FX');
  const s = sheet('<div class="fxb"></div>', { title: savedName ? `Edit “${savedName}”` : 'Custom FX builder', full: true, onClose: () => { app.emit('change'); onDone?.(); } });
  const box = $('.fxb', s.body);

  const item = () => { const t = targetOf(targetId); return t?.fx.find(f => f.id === itemRef) || null; };
  /** keep the linked chain item in sync: the audio engine rebuilds only on structural changes */
  const push = () => {
    dirty = true; const it = item(); if (!it) return;
    it.custom = sanitizeCustomDef(d); it.params.mix = d.mix; it.params.output = d.output;
    d.macros.forEach((m, i) => { it.params['m' + i] = m.value; });
    for (const k of Object.keys(it.params)) if (/^m\d+$/.test(k) && +k.slice(1) >= d.macros.length) delete it.params[k];
    const t = targetOf(targetId); if (t) { t.fxPreset = ''; t.style = null; }
    changed({ render: false });
  };

  const slotCard = (sl, i) => {
    const def = EFFECTS[sl.type], isOpen = open.has(i), n = d.slots.length;
    const ctl = Object.entries(def.params).filter(([, p]) => p.type !== 'track').map(([k, p]) => p.type === 'choice'
      ? `<label class="ctl"><span>${esc(p.label)}</span><select class="field" data-s="${i}" data-k="${k}">${p.options.map(([v, l]) => `<option value="${esc(v)}" ${String(sl.params[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : slider(p, sl.params[k], `data-s="${i}" data-k="${k}"`)).join('');
    return `<div class="fx-card glass ${sl.enabled ? '' : 'off'} ${isOpen ? 'open' : ''}" data-slot="${i}">
      <div class="fx-head">
        <label class="switch sm" title="On/off"><input type="checkbox" data-sen="${i}" ${sl.enabled ? 'checked' : ''}><span></span></label>
        <button class="fx-title" data-stoggle="${i}"><b>${i + 1}. ${esc(def.name)}</b><small>${esc(def.tag)}${d.routing === 'parallel' ? ' · parallel' : ''}</small></button>
        <button class="icon-btn sm" data-sup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${icon('back')}</button>
        <button class="icon-btn sm" data-sdown="${i}" ${i === n - 1 ? 'disabled' : ''} aria-label="Move down">${icon('chevron')}</button>
        <button class="icon-btn sm" data-sdup="${i}" ${n >= MAX_SLOTS ? 'disabled' : ''} aria-label="Duplicate">${icon('copy')}</button>
        <button class="icon-btn sm danger" data-srm="${i}" aria-label="Remove">${icon('trash')}</button>
      </div>
      <div class="fx-body"><p class="small muted">${esc(def.desc)}</p>
        <div class="params">${d.routing === 'parallel' ? slider({ ...SLOT_MIX, label: 'Branch amount' }, sl.mix, `data-smix="${i}"`) : ''}${slider(SLOT_LEVEL, sl.level, `data-slev="${i}"`)}</div>
        <div class="params">${ctl}</div></div></div>`;
  };

  const macroCard = (m, mi) => `<div class="fxb-macro glass" data-macro="${mi}">
      <div class="row-gap"><input class="field" data-mname="${mi}" value="${esc(m.name)}" maxlength="20" aria-label="Macro name">
        <button class="icon-btn sm danger" data-mrm="${mi}" aria-label="Remove macro">${icon('trash')}</button></div>
      ${slider({ label: 'Position', min: 0, max: 1, step: 0.01, pct: true }, m.value, `data-mval="${mi}"`)}
      ${m.targets.map((t, ti) => {
        const sl = d.slots[t.slot], opts = macroTargetsFor(sl.type), [lo, hi] = paramRange(sl.type, t.param), p = EFFECTS[sl.type].params[t.param], step = p?.type === 'choice' ? 1 : (t.param === 'level' ? 0.5 : p?.step || 0.01);
        return `<div class="fxb-target row-gap">
          <select class="field" data-tslot="${mi}:${ti}" aria-label="Effect">${d.slots.map((x, j) => `<option value="${j}" ${j === t.slot ? 'selected' : ''}>${j + 1}. ${esc(EFFECTS[x.type].name)}</option>`).join('')}</select>
          <select class="field" data-tparam="${mi}:${ti}" aria-label="Parameter">${opts.map(([k, l]) => `<option value="${k}" ${k === t.param ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
          <label class="mini">from <input class="field" type="number" data-tmin="${mi}:${ti}" min="${lo}" max="${hi}" step="${step}" value="${+t.min.toFixed(3)}"></label>
          <label class="mini">to <input class="field" type="number" data-tmax="${mi}:${ti}" min="${lo}" max="${hi}" step="${step}" value="${+t.max.toFixed(3)}"></label>
          <button class="icon-btn sm" data-trm="${mi}:${ti}" aria-label="Remove target">${icon('x')}</button></div>`;
      }).join('')}
      <button class="btn ghost sm" data-tadd="${mi}" ${d.slots.length ? '' : 'disabled'}>${icon('plus')} Control another parameter</button></div>`;

  const render = () => {
    const tgt = targetId && targetOf(targetId);
    box.innerHTML = `
      <section class="glass fxb-meta">
        <label class="ctl"><span>Name</span><input class="field" data-meta="name" value="${esc(d.name)}" maxlength="40"></label>
        <div class="row-gap"><label class="ctl grow"><span>Category</span><select class="field" data-meta="category">${CUSTOM_CATEGORIES.map(c => `<option ${c === d.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
          <label class="ctl grow"><span>Routing</span><select class="field" data-meta="routing">${ROUTINGS.map(([v, l]) => `<option value="${v}" ${v === d.routing ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
        <label class="ctl"><span>Description</span><input class="field" data-meta="desc" value="${esc(d.desc)}" maxlength="120" placeholder="What does it sound like?"></label>
        <div class="swatches">${COLORS.map(c => `<button class="swatch ${c === d.color ? 'on' : ''}" style="--c:${c || 'var(--accent)'}" data-color="${c}" aria-label="Colour ${c || 'default'}"></button>`).join('')}</div>
        <div class="params">${slider({ label: 'Mix (whole effect)', min: 0, max: 1, step: 0.01, pct: true }, d.mix, 'data-dmix')}${slider({ label: 'Output', min: -24, max: 12, step: 0.5, unit: 'dB' }, d.output, 'data-dout')}</div>
      </section>
      <div class="sec-head"><h3>Effects <small class="muted">${d.slots.length}/${MAX_SLOTS} · ${d.routing === 'parallel' ? 'side by side' : 'top to bottom'}</small></h3><button class="btn primary sm" data-addslot ${d.slots.length >= MAX_SLOTS ? 'disabled' : ''}>${icon('plus')} Add effect</button></div>
      ${d.slots.length ? '' : '<p class="muted small">Add effects from the full catalogue (all 71). Stack them, reorder them and fine-tune every parameter.</p>'}
      <div class="fx-list">${d.slots.map(slotCard).join('')}</div>
      <div class="sec-head"><h3>Macro knobs <small class="muted">${d.macros.length}/${MAX_MACROS}</small></h3><button class="btn ghost sm" data-addmacro ${d.macros.length >= MAX_MACROS || !d.slots.length ? 'disabled' : ''}>${icon('plus')} Add macro</button></div>
      <p class="small muted">A macro is one knob that moves several parameters at once (e.g. “Space” = reverb mix up + delay feedback up). Macros show as knobs on the effect in your chain.</p>
      ${d.macros.map(macroCard).join('')}
      <div class="row-end fxb-actions">
        <button class="icon-btn" data-export ${d.slots.length ? '' : 'disabled'} aria-label="Share / export" title="Share / export">${icon('share')}</button>
        ${tgt && !item() ? `<button class="btn ghost sm" data-addtrack ${d.slots.length ? '' : 'disabled'} title="Add to ${esc(tgt.name || 'master')}">${icon('plus')} Add to track</button>` : ''}
        <button class="btn primary sm" data-save ${d.slots.length ? '' : 'disabled'}>${icon('star')} Save</button>
      </div>`;
  };

  const onLabel = el => { const lab = el.closest('label')?.querySelector('b'); return lab; };
  box.addEventListener('input', e => {
    const el = e.target, ds = el.dataset;
    if (ds.s !== undefined && ds.k) {
      const sl = d.slots[+ds.s], p = EFFECTS[sl.type].params[ds.k];
      sl.params[ds.k] = p.type === 'choice' ? (typeof p.def === 'number' ? Number(el.value) : el.value) : fromSlider(p, el.value);
      const b = onLabel(el); if (b && p.type !== 'choice') b.textContent = fmt(p, sl.params[ds.k]);
      if (p.type === 'choice') render(); return push();
    }
    if (ds.smix !== undefined) { d.slots[+ds.smix].mix = +el.value; onLabel(el).textContent = fmt(SLOT_MIX, +el.value); return push(); }
    if (ds.slev !== undefined) { d.slots[+ds.slev].level = +el.value; onLabel(el).textContent = fmt(SLOT_LEVEL, +el.value); return push(); }
    if (ds.dmix !== undefined) { d.mix = +el.value; onLabel(el).textContent = Math.round(d.mix * 100) + '%'; return push(); }
    if (ds.dout !== undefined) { d.output = +el.value; onLabel(el).textContent = fmt(SLOT_LEVEL, d.output); return push(); }
    if (ds.mval !== undefined) { d.macros[+ds.mval].value = +el.value; onLabel(el).textContent = Math.round(+el.value * 100) + '%'; return push(); }
    if (ds.mname !== undefined) { d.macros[+ds.mname].name = el.value.slice(0, 20); return push(); }
    if (ds.meta === 'name' || ds.meta === 'desc') { d[ds.meta] = el.value; dirty = true; return; }
  });
  box.addEventListener('change', e => {
    const el = e.target, ds = el.dataset;
    if (ds.meta === 'category') { d.category = el.value; dirty = true; return; }
    if (ds.meta === 'routing') { d.routing = el.value; render(); return push(); }
    if (ds.sen !== undefined) { d.slots[+ds.sen].enabled = el.checked; render(); return push(); }
    const tgt = ds.tslot || ds.tparam || ds.tmin || ds.tmax;
    if (tgt) {
      const [mi, ti] = tgt.split(':').map(Number), t = d.macros[mi].targets[ti];
      if (ds.tslot) { t.slot = +el.value; t.param = macroTargetsFor(d.slots[t.slot].type)[0][0]; [t.min, t.max] = paramRange(d.slots[t.slot].type, t.param); }
      else if (ds.tparam) { t.param = el.value; [t.min, t.max] = paramRange(d.slots[t.slot].type, t.param); }
      else { const [lo, hi] = paramRange(d.slots[t.slot].type, t.param), v = Math.max(lo, Math.min(hi, +el.value || 0)); if (ds.tmin) t.min = v; else t.max = v; }
      render(); return push();
    }
  });
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const ds = b.dataset;
    if (ds.color !== undefined) { d.color = ds.color; $$('.swatch', box).forEach(x => x.classList.toggle('on', x === b)); dirty = true; return; }
    if (ds.addslot !== undefined) return pickEffect(type => { d.slots.push(newSlot(type, type in { autotune: 1, pitchcorrect: 1, harmony: 1 } && app.project ? { key: app.project.key } : 'bpm' in EFFECTS[type].params && app.project ? { bpm: app.project.bpm } : {})); open.add(d.slots.length - 1); render(); push(); });
    if (ds.stoggle !== undefined) { const i = +ds.stoggle; open.has(i) ? open.delete(i) : open.add(i); $(`[data-slot="${i}"]`, box).classList.toggle('open'); return; }
    const move = (i, j) => { const [x] = d.slots.splice(i, 1); d.slots.splice(j, 0, x); remapTargets(i, j); open = new Set([j]); render(); push(); };
    if (ds.sup !== undefined) return move(+ds.sup, +ds.sup - 1);
    if (ds.sdown !== undefined) return move(+ds.sdown, +ds.sdown + 1);
    if (ds.sdup !== undefined) { const i = +ds.sdup; d.slots.splice(i + 1, 0, structuredClone(d.slots[i])); shiftTargets(i + 1, +1); open = new Set([i + 1]); render(); return push(); }
    if (ds.srm !== undefined) { const i = +ds.srm; d.slots.splice(i, 1); dropTargets(i); open = new Set(); render(); return push(); }
    if (ds.addmacro !== undefined) { const sl = d.slots[0], k = macroTargetsFor(sl.type)[0][0], [lo, hi] = paramRange(sl.type, k); d.macros.push({ name: `Macro ${d.macros.length + 1}`, value: 0.5, targets: [{ slot: 0, param: k, min: lo, max: hi }] }); render(); return push(); }
    if (ds.mrm !== undefined) { d.macros.splice(+ds.mrm, 1); render(); return push(); }
    if (ds.tadd !== undefined) { const m = d.macros[+ds.tadd], slot = Math.min(d.slots.length - 1, m.targets.length), k = macroTargetsFor(d.slots[slot].type)[0][0], [lo, hi] = paramRange(d.slots[slot].type, k); m.targets.push({ slot, param: k, min: lo, max: hi }); render(); return push(); }
    if (ds.trm) { const [mi, ti] = ds.trm.split(':').map(Number); d.macros[mi].targets.splice(ti, 1); render(); return push(); }
    if (ds.export !== undefined) {
      const blob = new Blob([JSON.stringify(exportCustomFx([d]), null, 2)], { type: 'application/json' });
      const { shareOrDownload } = await import('../audio/native.js'); return shareOrDownload(blob, `${d.name.replace(/[\\/:*?"<>|]/g, '_')}.lumalab-fx.json`, { preferShare: true });
    }
    if (ds.addtrack !== undefined) {
      const f = newCustomFx(d); commit(`Add ${d.name}`, () => { const t = targetOf(targetId); t.fx.push(f); t.fxPreset = ''; t.style = null; });
      itemRef = f.id; render(); toast(`${d.name} added — edits here play live`); return;
    }
    if (ds.save !== undefined) {
      const name = d.name.trim(); if (!name) return toast('Give your effect a name');
      const list = customList();
      if (name !== savedName && list.some(x => x.name === name) && !(await confirmDlg('Replace?', `You already have a custom effect called “${name}”. Replace it?`, { ok: 'Replace' }))) return;
      const clean = { ...sanitizeCustomDef({ ...d, name }), edited: Date.now() };
      saveCustomList([clean, ...list.filter(x => x.name !== name && x.name !== savedName)]);
      savedName = name; dirty = false; toast(`Saved “${name}” to My custom FX`);
      const it = item(); if (it) { it.custom = clean; changed({ render: false }); }
    }
  });
  // macro targets follow their effect when slots move
  const remapTargets = (i, j) => { for (const m of d.macros) for (const t of m.targets) { if (t.slot === i) t.slot = j; else if (i < j && t.slot > i && t.slot <= j) t.slot--; else if (i > j && t.slot >= j && t.slot < i) t.slot++; } };
  const shiftTargets = (from, by) => { for (const m of d.macros) for (const t of m.targets) if (t.slot >= from) t.slot += by; };
  const dropTargets = i => { for (const m of d.macros) m.targets = m.targets.filter(t => t.slot !== i).map(t => ({ ...t, slot: t.slot > i ? t.slot - 1 : t.slot })); };
  render();
  return { close: s.close, get def() { return d; }, get dirty() { return dirty; }, resolved: () => resolveSlots(d, {}) };
}

function nextName() { const names = new Set(customList().map(x => x.name)); let i = 1; while (names.has(`My FX ${i}`)) i++; return `My FX ${i}`; }

/** effect picker for a builder slot: every catalogue effect, searchable, grouped by category */
export function pickEffect(cb) {
  const s = sheet(`<div class="picker"><label class="search glass">${icon('search')}<input placeholder="Search all effects" data-q></label><div data-list></div></div>`, { title: 'Add effect to your custom FX', full: true });
  const list = $('[data-list]', s.body), q = $('[data-q]', s.body);
  const draw = () => {
    const ql = q.value.trim().toLowerCase(), m = d => !ql || (d.name + ' ' + d.tag + ' ' + d.desc).toLowerCase().includes(ql);
    list.innerHTML = FX_CATEGORIES.map(c => { const items = Object.entries(EFFECTS).filter(([k, d]) => d.category === c.id && k !== 'sidechain' && !d.hidden && m(d)); return items.length ? `<section><h3>${esc(c.name)}</h3><div class="fx-grid">${items.map(([k, d]) => `<button class="fx-tile glass" data-type="${k}"><span class="tag">${esc(d.tag)}</span><b>${esc(d.name)}</b><small>${esc(d.desc)}</small></button>`).join('')}</div></section>` : ''; }).join('') || '<p class="muted">No effect matches.</p>';
  };
  q.oninput = draw; draw();
  list.onclick = e => { const b = e.target.closest('[data-type]'); if (!b) return; s.close(); cb(b.dataset.type); };
}
