// 1.7.1 Custom FX Creator + Custom FX editor. A custom FX has its own identity (square cover artwork, name, description,
// category, creator, dates) and a fully editable effect chain. Clicking a custom FX card opens its editor (it is never
// applied blindly): artwork, name, description, on/off, the chain with per-effect editors, a starting-preset picker, live
// preview, Save changes, Save as new FX, Reset, Apply FX and Close. The saved original is only replaced by Save changes.
import { $, esc, sheet, toast, confirmDlg, menu } from './dom.js';
import { app, commit, changed, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, CHAIN_PRESETS } from '../model/effects-def.js';
import { allGenrePresets } from '../model/genre-presets.js';
import { newCustomDef, newSlot, sanitizeCustomDef, newCustomFx, CUSTOM_CATEGORIES, upsertCustom, duplicateCustom, deleteCustom, uniqueCustomName, exportCustomFx, migrateCustomList, MAX_SLOTS } from '../model/custom-fx.js';
import { browseEffects } from '../model/fx-library.js';
import { ICON, typeIcon } from './fxicons.js';
import { openEffectEditor } from './fxeditor.js';
import { queueFxSync } from '../fxsync.js';

export const myFx = () => migrateCustomList(app.settings.customFx || []);
export function saveMyFx(list) { app.saveSettings({ customFx: list }); queueFxSync(); }

/* ---------- artwork ---------- */
const ART = 320;
const hash = s => [...String(s || 'fx')].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
export const ART_ASSETS = ['Moon', 'City', 'Waves', 'Grid', 'Neon', 'Sunset', 'Galaxy', 'Vinyl'];
/** draw a cover (procedural, deterministic): kind = one of ART_ASSETS, seed = text */
export function drawCover(g, S, kind, seed = '', accent = '') {
  const h = hash(seed + kind), rnd = (() => { let s = h || 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const css = getComputedStyle(document.documentElement), ac = accent || css.getPropertyValue('--accent').trim() || '#873bff', ac2 = css.getPropertyValue('--accent-2').trim() || '#b17aff';
  const bg = g.createLinearGradient(0, 0, 0, S); bg.addColorStop(0, '#05050a'); bg.addColorStop(1, '#0d0d18'); g.fillStyle = bg; g.fillRect(0, 0, S, S);
  const glow = (x, y, r, c, a) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, c); gr.addColorStop(1, 'transparent'); g.globalAlpha = a; g.fillStyle = gr; g.fillRect(0, 0, S, S); g.globalAlpha = 1; };
  for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(255,255,255,${0.2 + rnd() * 0.6})`; g.fillRect(rnd() * S, rnd() * S * 0.7, rnd() * 1.6 + 0.4, rnd() * 1.6 + 0.4); }
  if (kind === 'Moon' || kind === 'Galaxy') { glow(S * 0.55, S * 0.4, S * 0.6, ac, 0.75); g.fillStyle = ac2; g.globalAlpha = 0.9; g.beginPath(); g.arc(S * 0.55, S * 0.4, S * 0.24, 0, 7); g.fill(); g.globalAlpha = 0.35; g.fillStyle = '#000'; g.beginPath(); g.arc(S * 0.62, S * 0.34, S * 0.22, 0, 7); g.fill(); g.globalAlpha = 1; }
  if (kind === 'Galaxy') for (let i = 0; i < 400; i++) { const a = rnd() * 6.28, r = rnd() * S * 0.45; g.fillStyle = `rgba(255,255,255,${rnd() * 0.5})`; g.fillRect(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r * 0.4, 1.2, 1.2); }
  if (kind === 'City' || kind === 'Sunset') { glow(S / 2, S * 0.62, S * 0.7, kind === 'Sunset' ? '#ff7a1a' : ac, 0.7); g.fillStyle = '#04040a'; let x = 0; while (x < S) { const w = S * (0.05 + rnd() * 0.08), hh = S * (0.2 + rnd() * 0.35); g.fillRect(x, S - hh, w, hh); for (let k = 0; k < 6; k++) { g.fillStyle = rnd() > 0.5 ? ac2 : '#04040a'; g.fillRect(x + 3 + rnd() * (w - 6), S - hh + 4 + rnd() * (hh - 8), 2, 3); } g.fillStyle = '#04040a'; x += w + 1; } }
  if (kind === 'Waves' || kind === 'Neon') { glow(S / 2, S / 2, S * 0.6, ac, 0.5); g.lineWidth = 2; for (let k = 0; k < 7; k++) { g.strokeStyle = k % 2 ? ac : ac2; g.globalAlpha = 0.35 + k * 0.08; g.beginPath(); for (let x = 0; x <= S; x += 4) { const y = S * 0.5 + Math.sin(x / S * 6.28 * (1 + k * 0.3) + k) * S * (0.06 + 0.02 * k) * (kind === 'Neon' ? Math.sin(x / S * 3.14) : 1); x ? g.lineTo(x, y + (k - 3) * 8) : g.moveTo(x, y); } g.stroke(); } g.globalAlpha = 1; }
  if (kind === 'Grid') { glow(S / 2, S * 0.45, S * 0.5, ac, 0.8); g.strokeStyle = ac2; g.globalAlpha = 0.6; g.lineWidth = 1; const hz = S * 0.55; for (let i = -10; i <= 10; i++) { g.beginPath(); g.moveTo(S / 2 + i * 6, hz); g.lineTo(S / 2 + i * S * 0.15, S); g.stroke(); } for (let j = 1; j < 9; j++) { const y = hz + (S - hz) * Math.pow(j / 9, 1.8); g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); } g.globalAlpha = 1; }
  if (kind === 'Vinyl') { glow(S / 2, S / 2, S * 0.55, ac, 0.6); g.fillStyle = '#060608'; g.beginPath(); g.arc(S / 2, S / 2, S * 0.38, 0, 7); g.fill(); g.strokeStyle = 'rgba(255,255,255,.07)'; for (let r = S * 0.12; r < S * 0.37; r += 4) { g.beginPath(); g.arc(S / 2, S / 2, r, 0, 7); g.stroke(); } g.fillStyle = ac; g.beginPath(); g.arc(S / 2, S / 2, S * 0.1, 0, 7); g.fill(); }
}
const coverCache = new Map();
export function coverFor(c) {
  if (c.artwork) return c.artwork; if (c.artUrl) return c.artUrl;
  const k = `${c.id}|${c.name}|${getComputedStyle(document.documentElement).getPropertyValue('--accent')}`; if (coverCache.has(k)) return coverCache.get(k);
  const cv = document.createElement('canvas'); cv.width = cv.height = 160; const g = cv.getContext('2d'); drawCover(g, 160, ART_ASSETS[hash(c.name) % ART_ASSETS.length], c.name);
  const u = cv.toDataURL('image/jpeg', 0.8); coverCache.set(k, u); return u;
}
async function loadImage(src) { const im = new Image(); im.decoding = 'async'; im.src = src; await im.decode(); return im; }
/** square crop of an image: zoom >= 1, x/y in -1..1 (pan) -> JPEG data URL */
export function cropToCover(im, { zoom = 1, x = 0, y = 0 } = {}, size = ART) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size; const g = cv.getContext('2d');
  const s = Math.min(im.naturalWidth || im.width, im.naturalHeight || im.height) / zoom, iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  const cx = iw / 2 + x * (iw - s) / 2, cy = ih / 2 + y * (ih - s) / 2; g.drawImage(im, cx - s / 2, cy - s / 2, s, s, 0, 0, size, size);
  return cv.toDataURL('image/jpeg', 0.86);
}

/* ---------- live preview on the selected track ---------- */
function previewer(targetId) {
  let temp = null;
  const tgt = () => (targetId === 'master' ? app.project?.master : track(targetId));
  return {
    set(def, on = true) { const t = tgt(); if (!t) return false; if (!temp) { temp = newCustomFx(def); temp.preview = true; t.fx.push(temp); } else { temp.custom = sanitizeCustomDef(def); temp.params.mix = temp.custom.mix; temp.params.output = temp.custom.output; } temp.enabled = on; changed({ render: false }); return true; },
    clear() { const t = tgt(); if (t && temp) { t.fx = t.fx.filter(x => x !== temp); changed({ render: false }); } temp = null; },
    get on() { return !!temp; },
  };
}
const canPreview = () => app.project && app.project.clips.length;
async function togglePlay() { if (!canPreview()) { toast('Record or import audio to hear the preview'); return false; } await engine.init(); await engine.resume(); if (engine.playing) { engine.stop(); return false; } await engine.play(engine.pos); return true; }
const defaultTarget = () => (app.project ? (track(app.selectedTrack) ? app.selectedTrack : app.project.tracks.find(t => t.kind === 'audio')?.id || 'master') : '');
export function applyCustomToTrack(def, targetId = defaultTarget()) {
  if (!app.project) { toast('Open a project first'); return null; }
  const t = targetId === 'master' ? app.project.master : track(targetId); if (!t) { toast('Select a track first'); return null; }
  const f = newCustomFx(def); commit(`Apply ${def.name}`, () => { const tt = targetId === 'master' ? app.project.master : track(targetId); tt.fx.push(f); tt.fxPreset = ''; tt.style = null; });
  app.saveSettings({ recentFx: ['c:' + def.name, ...(app.settings.recentFx || []).filter(x => x !== 'c:' + def.name)].slice(0, 12) });
  toast(`${def.name} applied to ${targetId === 'master' ? 'the master bus' : t.name}`); return f;
}

/* ---------- chain list (shared) ---------- */
const chainHtml = (d, editable) => `<ol class="cfx-chain">${d.slots.map((s, i) => `<li class="cfx-slot ${s.enabled ? '' : 'off'}" data-slot="${i}">
    ${editable ? `<span class="cfx-move"><button type="button" class="icon-btn xs" data-up="${i}" aria-label="Move up" ${i ? '' : 'disabled'}>${ICON.up}</button><button type="button" class="icon-btn xs" data-down="${i}" aria-label="Move down" ${i < d.slots.length - 1 ? '' : 'disabled'}>${ICON.down}</button></span>` : `<span class="cfx-grip">${ICON.drag}</span>`}
    <button type="button" class="cfx-sname" data-open="${i}"><span class="ic">${typeIcon(s.type)}</span><b>${esc(EFFECTS[s.type]?.name || s.type)}</b></button>
    <label class="mini-sw" title="On / off"><input type="checkbox" data-en="${i}" ${s.enabled ? 'checked' : ''}><span></span></label>
    ${editable ? `<button type="button" class="icon-btn xs" data-rm="${i}" aria-label="Remove">${ICON.trash}</button>` : ''}</li>`).join('')}</ol>`;

function pickEffect(cb) {
  let q = '';
  const s = sheet('<div class="cfx-pick"></div>', { title: 'Add effect', cls: 'cfx-picksheet' }), box = $('.cfx-pick', s.body);
  const draw = () => { box.innerHTML = `<label class="search glass">${ICON.search}<input placeholder="Search effects" value="${esc(q)}" data-q></label><div class="cfx-pgrid">${browseEffects({ q }).map(x => `<button type="button" class="cfx-pi" data-t="${x.type}"><span class="ic">${typeIcon(x.type)}</span><b>${esc(x.name)}</b><small>${esc(x.desc)}</small></button>`).join('')}</div>`; };
  draw(); box.oninput = e => { if (e.target.dataset.q !== undefined) { q = e.target.value; const pos = e.target.selectionStart; draw(); const n = $('[data-q]', box); n.focus(); n.setSelectionRange(pos, pos); } };
  box.onclick = e => { const b = e.target.closest('[data-t]'); if (b) { s.close(); cb(b.dataset.t); } };
}

/* ---------- creator (new or edit identity + chain) ---------- */
export function openCustomFxCreator({ def: start = null, onSaved, targetId = defaultTarget() } = {}) {
  const editing = !!start;
  const d = start ? sanitizeCustomDef(structuredClone(start)) : (() => { const n = newCustomDef('My FX'); n.creator = app.settings.displayName || ''; n.slots = ['autotune', 'eq10', 'proComp', 'proReverb'].map(t => newSlot(t)); return n; })();
  let srcImg = null, crop = { zoom: 1, x: 0, y: 0 }, playing = false; const prev = previewer(targetId);
  const s = sheet('<div class="cfx-create"></div>', { title: editing ? 'Edit Custom FX' : 'Create Custom FX', full: true, cls: 'cfxsheet', onClose: () => { prev.clear(); if (playing && engine.playing) engine.stop(); } });
  const box = $('.cfx-create', s.body);
  const refreshCover = async () => { if (srcImg) d.artwork = cropToCover(srcImg, crop); const im = $('.cfx-art img', box); if (im) im.src = d.artwork || coverFor(d); };
  const draw = () => {
    box.innerHTML = `<div class="cfx-grid">
      <section class="cfx-artcol"><div class="cfx-art" data-pan>${'<img alt="FX cover" draggable="false" src="' + esc(d.artwork || coverFor(d)) + '">'}<label class="cfx-cam" title="Upload artwork">${ICON.camera}<input type="file" accept="image/*" hidden data-file></label></div>
        <div class="cfx-artbtns"><label class="btn ghost sm">${ICON.upload}<span>Upload</span><input type="file" accept="image/*" hidden data-file></label><button type="button" class="btn ghost sm" data-gen>${ICON.sparkle}<span>Generate</span></button><button type="button" class="btn ghost sm" data-rmart ${d.artwork ? '' : 'disabled'}>${ICON.trash}<span>Remove</span></button></div>
        ${srcImg ? `<label class="fxe-sl"><span>Zoom</span><input type="range" min="1" max="3" step="0.01" value="${crop.zoom}" data-zoom aria-label="Zoom artwork"><b class="mono">${crop.zoom.toFixed(2)}×</b></label><p class="small muted">Drag the cover to reposition it.</p>` : ''}
        <div class="cfx-assets" aria-label="Artwork from LumaLab">${ART_ASSETS.map(a => `<button type="button" class="cfx-asset" data-asset="${a}" title="${a}"><canvas width="64" height="64" data-acv="${a}"></canvas></button>`).join('')}</div></section>
      <section class="cfx-form">
        <label class="ctl"><span>FX name</span><input class="field" maxlength="40" value="${esc(d.name)}" data-name></label>
        <label class="ctl"><span>Description</span><textarea class="field" rows="2" maxlength="120" data-desc placeholder="Warm, smooth and atmospheric R&B vocal chain.">${esc(d.desc)}</textarea></label>
        <div class="two"><label class="ctl"><span>Category</span><select class="field" data-cat>${CUSTOM_CATEGORIES.map(c => `<option ${c === d.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label class="ctl"><span>Creator</span><input class="field" maxlength="40" value="${esc(d.creator)}" data-creator placeholder="Your name"></label></div>
        <div class="sec-head"><h3>Effect chain <small class="muted">${d.slots.length}/${MAX_SLOTS}</small></h3><button type="button" class="btn ghost sm" data-add ${d.slots.length >= MAX_SLOTS ? 'disabled' : ''}>${ICON.plus}<span>Add effect</span></button></div>
        ${d.slots.length ? chainHtml(d, true) : '<p class="small muted">Add effects to build the chain. Tap an effect to customise it.</p>'}
        <p class="small muted">Created ${new Date(d.created).toLocaleDateString()}${d.creator ? ` by ${esc(d.creator)}` : ''}</p></section></div>
      <footer class="fxe-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button>${app.project ? `<button type="button" class="btn ghost" data-play>${playing && engine.playing ? ICON.stop : ICON.play}<span>${playing && engine.playing ? 'Stop' : 'Preview'}</span></button>` : ''}<button type="button" class="btn primary" data-save>${ICON.check}<span>Save FX</span></button></footer>`;
    for (const cv of box.querySelectorAll('[data-acv]')) drawCover(cv.getContext('2d'), 64, cv.dataset.acv, d.name);
  };
  const live = () => { if (prev.on) prev.set(d); };
  draw();
  box.addEventListener('input', e => { const t = e.target.dataset; if (t.name !== undefined) d.name = e.target.value; if (t.desc !== undefined) d.desc = e.target.value; if (t.creator !== undefined) d.creator = e.target.value; if (t.zoom !== undefined) { crop.zoom = +e.target.value; e.target.nextElementSibling.textContent = crop.zoom.toFixed(2) + '×'; refreshCover(); } });
  box.addEventListener('change', async e => {
    const t = e.target.dataset;
    if (t.cat !== undefined) d.category = e.target.value;
    if (t.en !== undefined) { d.slots[+t.en].enabled = e.target.checked; live(); draw(); }
    if (t.file !== undefined) { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (!/^image\//.test(f.type)) return toast('Pick an image file'); try { srcImg = await loadImage(URL.createObjectURL(f)); crop = { zoom: 1, x: 0, y: 0 }; await refreshCover(); draw(); toast('Artwork added — zoom or drag to frame it'); } catch { toast('Could not open that image'); } }
  });
  let pan = null;
  box.addEventListener('pointerdown', e => { if (!srcImg || !e.target.closest('[data-pan]') || e.target.closest('label')) return; pan = { x: e.clientX, y: e.clientY, c: { ...crop } }; e.target.closest('[data-pan]').setPointerCapture?.(e.pointerId); });
  box.addEventListener('pointermove', e => { if (!pan) return; const w = $('.cfx-art', box).clientWidth || 200; crop.x = Math.max(-1, Math.min(1, pan.c.x - (e.clientX - pan.x) / w * 2 * crop.zoom)); crop.y = Math.max(-1, Math.min(1, pan.c.y - (e.clientY - pan.y) / w * 2 * crop.zoom)); refreshCover(); });
  box.addEventListener('pointerup', () => { pan = null; });
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const t = b.dataset;
    if (t.cancel !== undefined) return s.close();
    if (t.gen !== undefined || t.asset) { const cv = document.createElement('canvas'); cv.width = cv.height = ART; drawCover(cv.getContext('2d'), ART, t.asset || ART_ASSETS[(hash(d.name + Date.now()) >> 3) % ART_ASSETS.length], d.name + (t.asset ? '' : Date.now())); d.artwork = cv.toDataURL('image/jpeg', 0.86); srcImg = null; draw(); return; }
    if (t.rmart !== undefined) { d.artwork = ''; srcImg = null; draw(); return; }
    if (t.add !== undefined) return pickEffect(type => { d.slots.push(newSlot(type)); live(); draw(); });
    if (t.rm !== undefined) { d.slots.splice(+t.rm, 1); live(); draw(); return; }
    if (t.up !== undefined || t.down !== undefined) { const i = +(t.up ?? t.down), j = t.up !== undefined ? i - 1 : i + 1; [d.slots[i], d.slots[j]] = [d.slots[j], d.slots[i]]; live(); draw(); return; }
    if (t.open !== undefined) { const i = +t.open, sl = d.slots[i]; return openEffectEditor({ fx: { type: sl.type, params: sl.params, enabled: sl.enabled }, mode: 'slot', subtitle: `${d.name} · effect ${i + 1} of ${d.slots.length}`, onChange: f => { d.slots[i] = { ...d.slots[i], params: f.params, enabled: f.enabled }; live(); }, onApply: f => { d.slots[i] = { ...d.slots[i], params: f.params, enabled: f.enabled }; live(); draw(); } }); }
    if (t.play !== undefined) { if (!prev.on && !prev.set(d)) return toast('Select a track to preview on'); playing = await togglePlay(); draw(); return; }
    if (t.save !== undefined) {
      if (!d.name.trim()) return toast('Give your FX a name'); if (!d.slots.length) return toast('Add at least one effect');
      const list = myFx(); d.name = uniqueCustomName(d.name, list, d.id); const saved = sanitizeCustomDef({ ...d, updated: Date.now() });
      saveMyFx(upsertCustom(list, saved)); toast(`“${saved.name}” saved to My FX`); s.close(); onSaved?.(saved);
    }
  });
  return s;
}

/* ---------- custom FX editor (opens when a custom FX card is clicked) ---------- */
export function openCustomFxEditor(id, { targetId = defaultTarget(), onChange } = {}) {
  const saved = myFx().find(x => x.id === id); if (!saved) { toast('That custom FX no longer exists'); return null; }
  let d = structuredClone(saved), enabled = true, playing = false, base = 'original'; const prev = previewer(targetId);
  const s = sheet('<div class="cfx-edit"></div>', { title: saved.name, full: true, cls: 'cfxsheet', onClose: () => { prev.clear(); if (playing && engine.playing) engine.stop(); onChange?.(); } });
  const box = $('.cfx-edit', s.body);
  const dirty = () => JSON.stringify({ ...d, updated: 0 }) !== JSON.stringify({ ...myFx().find(x => x.id === id), updated: 0 });
  const presets = () => [['original', 'Saved version'], ...allGenrePresets().map(p => [p.presetName, `${p.genre} · ${p.name}`])];
  const draw = () => {
    box.innerHTML = `<header class="cfx-hero"><img class="cfx-cover" alt="" src="${esc(d.artwork || coverFor(d))}"><div class="cfx-meta"><h2>${esc(d.name)}</h2><p class="small"><span class="accent">${esc(d.category)}</span> · Custom FX${d.creator ? ` · by ${esc(d.creator)}` : ''}</p><p class="small muted">${esc(d.desc || 'No description yet.')}</p></div>
        <div class="cfx-hacts"><button type="button" class="icon-btn ${d.favorite ? 'on' : ''}" data-fav aria-label="Favorite" aria-pressed="${d.favorite}">${ICON.heart}</button><button type="button" class="icon-btn" data-more aria-label="More">⋯</button></div></header>
      <div class="cfx-tools"><label class="fxe-on"><input type="checkbox" data-onoff ${enabled ? 'checked' : ''}><span class="pill"><i></i></span><b>${enabled ? 'Enabled' : 'Bypassed'}</b></label>
        <label class="fxe-ch"><span>Preset</span><select class="field sm" data-base>${presets().map(([v, l]) => `<option value="${esc(v)}" ${v === base ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
      <div class="sec-head"><h3>Effect Chain</h3><button type="button" class="btn ghost sm" data-edit>${ICON.edit}<span>Edit</span></button></div>
      ${chainHtml(d, false)}
      <p class="small muted">Tap an effect to open its settings. ${dirty() ? '<b class="accent">Unsaved changes</b> — the saved version stays as it was until you tap Save changes.' : ''}</p>
      <footer class="fxe-foot cfx-foot"><button type="button" class="btn ghost" data-reset ${dirty() ? '' : 'disabled'}>${ICON.reset}<span>Reset</span></button><button type="button" class="btn ghost" data-saveas>${ICON.copy}<span>Save as new</span></button><button type="button" class="btn ghost" data-savech ${dirty() ? '' : 'disabled'}>${ICON.save}<span>Save changes</span></button>
        ${app.project ? `<button type="button" class="btn ghost" data-play>${playing && engine.playing ? ICON.stop : ICON.play}<span>${playing && engine.playing ? 'Stop' : 'Preview'}</span></button>` : ''}<button type="button" class="btn primary" data-apply>${ICON.check}<span>Apply FX</span></button></footer>`;
  };
  const live = () => { if (prev.on) prev.set(d, enabled); };
  draw();
  box.addEventListener('change', e => {
    const t = e.target.dataset;
    if (t.onoff !== undefined) { enabled = e.target.checked; live(); draw(); }
    if (t.en !== undefined) { d.slots[+t.en].enabled = e.target.checked; live(); draw(); }
    if (t.base !== undefined) { base = e.target.value; if (base === 'original') d.slots = structuredClone(myFx().find(x => x.id === id).slots); else d.slots = (CHAIN_PRESETS[base] || []).map(([ty, p]) => newSlot(ty, p)); live(); draw(); }
  });
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const t = b.dataset;
    if (t.open !== undefined) { const i = +t.open, sl = d.slots[i]; return openEffectEditor({ fx: { type: sl.type, params: sl.params, enabled: sl.enabled }, mode: 'slot', subtitle: `${d.name} · effect ${i + 1} of ${d.slots.length}`, onChange: f => { d.slots[i] = { ...d.slots[i], params: f.params, enabled: f.enabled }; live(); }, onApply: () => draw(), onClose: () => draw() }); }
    if (t.fav !== undefined) { d.favorite = !d.favorite; const list = myFx(); saveMyFx(list.map(x => (x.id === id ? { ...x, favorite: d.favorite, updated: Date.now() } : x))); draw(); return; }
    if (t.edit !== undefined) { return openCustomFxCreator({ def: d, targetId, onSaved: nd => { d = structuredClone(nd); live(); draw(); } }); }
    if (t.reset !== undefined) { d = structuredClone(myFx().find(x => x.id === id)); base = 'original'; live(); draw(); toast('Back to the saved version', 1400); return; }
    if (t.savech !== undefined) { saveMyFx(upsertCustom(myFx(), d)); draw(); toast('Changes saved'); return; }
    if (t.saveas !== undefined) { const list = myFx(), nd = sanitizeCustomDef({ ...structuredClone(d), id: undefined, name: uniqueCustomName(`${d.name} (new)`, list), created: Date.now(), favorite: false }); nd.id = newIdFrom(); saveMyFx(upsertCustom(list, nd)); toast(`Saved as “${nd.name}”`); d = structuredClone(myFx().find(x => x.id === id)); s.close(); openCustomFxEditor(nd.id, { targetId, onChange }); return; }
    if (t.play !== undefined) { if (!prev.on && !prev.set(d, enabled)) return toast('Select a track to preview on'); playing = await togglePlay(); draw(); return; }
    if (t.apply !== undefined) { prev.clear(); if (playing && engine.playing) engine.stop(); if (applyCustomToTrack(d, targetId)) s.close(); return; }
    if (t.more !== undefined) return menu(b, [
      { label: 'Duplicate', icon: 'copy', action: () => { saveMyFx(duplicateCustom(myFx(), id)); toast('Duplicated'); onChange?.(); } },
      { label: 'Export (.json)', icon: 'download', action: () => { const blob = new Blob([JSON.stringify(exportCustomFx([d]), null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${d.name.replace(/[^\w\- ]+/g, '')}.lumafx.json`; a.click(); } },
      { label: 'Delete', icon: 'trash', danger: true, action: async () => { if (!(await confirmDlg('Delete custom FX?', `“${d.name}” moves to Recently deleted in My FX (restore it there). Tracks that use it keep their copy.`, { ok: 'Delete', danger: true }))) return; const r = deleteCustom(myFx(), id, app.settings.customFxTrash || []); app.saveSettings({ customFxTrash: r.trash }); saveMyFx(r.list); s.close(); toast('Deleted — restore it from My FX'); } },
    ]);
  });
  return s;
}
const newIdFrom = () => `cfx_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
