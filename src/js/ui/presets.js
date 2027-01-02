// 1.7.2 Presets & effects: a full-screen sheet per track — player bar (play / scrub / track / monitor / Bypass), tabs
// Vocal · My presets · Library · Plug-ins · Chain, the Auto Tune card (Natural ↔ Hard), the custom effect chain (power,
// reorder, delete, up to 12), Blend, Save / Post preset, the selected effect's parameters and "Apply to track".
// "Add effect" lists every effect in the engine with a one-line description. Every effect is the real WebAudio /
// AudioWorklet effect of the LumaLab engine — changes are heard live while the song plays.
import { $, $$, esc, icon, toast, sheet, prompt, fmtTime } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, CHAIN_PRESETS, CHAIN_CATEGORIES, newFx, defaultParams, exportPresets } from '../model/effects-def.js';
import { SCALE_LABELS, NOTE_NAMES, tunerScale } from '../dsp/scales.js';
import { projectDuration } from '../model/project.js';
import { fmt, toSlider, fromSlider } from './fxfmt.js';
import { addEffect, applyPreset, applyUserPreset } from './fxpanel.js';
import { listPresets, savePreset, deletePreset, toggleFavorite, presetImage, presetNameError, blobToDataUrl, syncPresets, PRESET_NAME_MAX } from '../model/fx-presets.js';

import { GALLERY, MAX_CHAIN, RECOMMENDED, shortDesc, hardOf, tuneFromHard } from '../model/studio172.js';
import { PRESET_TABS, presetTabs, EFFECT_SECTIONS, effectSection } from '../model/fx-library.js';
import { typeIcon } from './fxicons.js';
export { GALLERY, MAX_CHAIN };
const artCss = a => `background: radial-gradient(120% 90% at 15% 15%, ${a[0]} 0%, transparent 55%), radial-gradient(90% 90% at 85% 30%, ${a[1]} 0%, transparent 60%), radial-gradient(100% 100% at 50% 110%, ${a[2]} 0%, transparent 65%), linear-gradient(135deg, ${a[1]}, #0d0d14);`;
const isTuner = f => f.type === 'autotune';

let st = null; // { s, trackId, tab, view, sel, filter, q, bypass }

export function openPresets(trackId, { tab = 'chain' } = {}) {
  st?.s?.close();
  const s = sheet('<div class="pfx-wrap"></div>', { title: 'Presets & effects', full: true, cls: 'pfx', onClose: () => { restoreBypass(); st = null; } });
  st = { s, trackId, tab, view: 'main', sel: null, filter: 'all', q: '', bypass: null };
  const t = track(trackId); st.sel = t?.fx.find(f => !isTuner(f))?.id || null;
  bind(s);
  render();
  cloudSyncPresets();
  return s;
}

const T = () => track(st?.trackId);
const isGridTab = tab => ['fav', 'mine', 'new', 'vocal', 'recent', 'library'].includes(tab) || /^c-/.test(tab);
const chainOf = t => (t?.fx || []).filter(f => !isTuner(f));

function render() {
  if (!st) return; const t = T(); if (!t) { st.s.close(); return; }
  const wrap = $('.pfx-wrap', st.s.body);
  $('.sheet-head h2', st.s.el).textContent = st.view === 'add' ? 'Add effect' : 'Presets & effects';
  st.s.el.querySelector('.sheet')?.classList.toggle('pfx-add', st.view === 'add');
  const grid = isGridTab(st.tab);
  wrap.innerHTML = playerHtml(t) + (st.view === 'add' ? addHtml(t) : (st.tab === 'chain' ? '' : tabsHtml(t)) + `<div class="pfx-body">${tabBody(t)}</div>` + (grid ? dockHtml(selBarHtml(t)) : footerHtml(t)));
  updatePlayer();
}

/* ---------- player bar ---------- */
function playerHtml(t) {
  const p = app.project, dur = Math.max(projectDuration(p), 1);
  return `<div class="pfx-player"><button class="pfx-play" data-pplay aria-label="${engine.playing ? 'Pause' : 'Play'}">${icon(engine.playing ? 'pause' : 'play')}</button>
    <input type="range" class="ll-range pfx-scrub" min="0" max="${dur.toFixed(2)}" step="0.01" value="${Math.min(dur, engine.position).toFixed(2)}" data-pscrub aria-label="Position">
    <label class="dd pfx-track"><select data-ptrack aria-label="Track">${p.tracks.map(x => `<option value="${x.id}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>${icon('chevDown')}</label>
    <button class="icon-btn sm pfx-hp ${app.settings.monitoring ? 'on' : ''}" data-pmon aria-label="Monitor with headphones" title="Hear yourself while recording (use headphones)">${icon('headphones')}</button>
    <button class="pfx-bypass ${st.bypass ? 'on' : ''}" data-pbypass aria-pressed="${!!st.bypass}">Bypass</button></div>`;
}
let playerRaf = 0;
function updatePlayer() {
  cancelAnimationFrame(playerRaf);
  const tick = () => {
    if (!st?.s?.el?.isConnected) return;
    const r = $('[data-pscrub]', st.s.el); if (r && !r._drag) { r.value = Math.min(+r.max, engine.position); r.style.setProperty('--v', (Math.min(1, engine.position / +r.max) * 100) + '%'); }
    const b = $('[data-pplay]', st.s.el); if (b && b._p !== engine.playing) { b._p = engine.playing; b.innerHTML = icon(engine.playing ? 'pause' : 'play'); }
    playerRaf = requestAnimationFrame(tick);
  };
  playerRaf = requestAnimationFrame(tick);
}
function restoreBypass() {
  const t = st && T(); if (!t || !st.bypass) return;
  for (const f of t.fx) if (f.id in st.bypass) f.enabled = st.bypass[f.id];
  st.bypass = null; changed({ render: false });
}

/* ---------- tabs ---------- */
function tabsHtml(t) {
  const n = chainOf(t).length; // 1.7.6: Tune never counts as an effect
  // 1.7.5: preset browser like the reference — ★ favourites · My Presets · New · Recommended, then the library, plug-ins and the chain
  // 1.7.7: the reference's tab strip — My Presets · New · Recommended · Recent · Vocals · Enhanced · Modulated · Pushed ·
  // Amped · Vintage · Tones · Ambient, then the whole library, plug-ins and the chain editor
  const tabs = [['fav', `${icon('star')}<span class="sr">Favourites</span>`], ['mine', 'My Presets'], ['new', 'New <i class="pfx-dot"></i>'], ['vocal', 'Recommended'], ...((app.settings.recentPresets || []).length ? [['recent', 'Recent']] : []), ...PRESET_TABS, ['library', 'Library'], ['plugins', 'Plug-ins'], ['chain', `Chain${n ? ` <i class="pfx-badge">${n}</i>` : ''}`]];
  return `<nav class="pfx-tabs" role="tablist">${tabs.map(([id, l]) => `<button class="${id === st.tab ? 'on' : ''}" data-ptab="${id}" role="tab" aria-selected="${id === st.tab}" ${id === 'fav' ? 'aria-label="Favourites"' : ''}>${l}</button>`).join('')}</nav>`;
}
const myPresets = () => listPresets(app.settings.userPresets || []);
const favGallery = () => app.settings.favPresets || [];
const userItem = (u, i) => ({ id: u.id, name: u.name, desc: u.desc || chainSummary(u.chain || []), chain: u.chain || [], art: artFor(u.name, i), image: presetImage(u), kind: 'user', fav: !!u.fav, mine: true });
const galleryItem = g => ({ ...g, kind: 'gallery', fav: favGallery().includes(g.name) });
function tabBody(t) {
  if (st.tab === 'chain') return chainHtml(t);
  if (st.tab === 'library') return galleryHtml(GALLERY.map(galleryItem), { search: true });
  if (st.tab === 'new') return galleryHtml(GALLERY.slice(-9).reverse().map(g => ({ ...galleryItem(g), isNew: true })));
  if (st.tab === 'vocal') return Object.entries(CHAIN_CATEGORIES).map(([cat, names]) => `<h3 class="pfx-h">${esc(cat)}</h3>` + galleryHtml(names.filter(n => CHAIN_PRESETS[n]).map((n, i) => ({ name: n, desc: chainSummary(CHAIN_PRESETS[n]), chain: CHAIN_PRESETS[n], art: artFor(n, i), kind: 'chain', fav: favGallery().includes(n) })))).join('');
  if (st.tab === 'fav') {
    const items = [...myPresets().filter(u => u.fav).map(userItem), ...GALLERY.filter(g => favGallery().includes(g.name)).map(galleryItem), ...Object.keys(CHAIN_PRESETS).filter(n => favGallery().includes(n)).map((n, i) => ({ name: n, desc: chainSummary(CHAIN_PRESETS[n]), chain: CHAIN_PRESETS[n], art: artFor(n, i), kind: 'chain', fav: true }))];
    return items.length ? galleryHtml(items) : `<div class="pfx-empty"><p><b>No favourites yet</b></p><p class="muted small">Tap the ${icon('star')} on any preset to keep it here.</p></div>`;
  }
  if (st.tab === 'mine') {
    const ups = myPresets(), bar = `<div class="row-gap sfx-bar"><button class="btn ghost sm" data-pshared>${icon('share')} Shared presets</button><button class="btn ghost sm" data-pimport>${icon('download')} Import link or code</button></div>`; // 1.8.5 Share FX
    return bar + (ups.length ? galleryHtml(ups.map(userItem), { create: true })
      : `<div class="pfx-empty"><p><b>No presets yet</b></p><p class="muted small">Build a chain, then tap <b>Create</b> to save it with a name and a photo.</p><button class="btn primary" data-pcreate>${icon('plus')} Create preset</button></div>`);
  }
  if (st.tab === 'plugins') return effectList(t, 'plugins');
  if (st.tab === 'recent') { const pool = presetPool(), items = (app.settings.recentPresets || []).map(k => pool.find(x => x.key === k)).filter(Boolean); return items.length ? galleryHtml(items) : '<p class="muted small pad">Presets you apply show up here.</p>'; }
  if (/^c-/.test(st.tab)) { const items = presetPool().filter(x => presetTabs(x.chain).includes(st.tab)); return items.length ? galleryHtml(items, { search: false }) : '<p class="muted small pad">No presets in this group yet.</p>'; }
  return '';
}
/** 1.7.7: every preset the browser can show — My Presets, the photo gallery and the named chains — with a stable key */
function presetPool() {
  return [...myPresets().map(userItem).map(x => ({ ...x, key: 'u:' + x.name })), ...GALLERY.map(galleryItem).map(x => ({ ...x, key: 'g:' + x.name })),
    ...Object.keys(CHAIN_PRESETS).map((n, i) => ({ name: n, desc: chainSummary(CHAIN_PRESETS[n]), chain: CHAIN_PRESETS[n], art: artFor(n, i), kind: 'chain', fav: favGallery().includes(n), key: 'c:' + n }))];
}
/** 1.7.7 selected-preset bar (reference): the applied preset's photo, name, author and the Blend 0–100 % slider */
function selBarHtml(t) {
  if (!t.fxPreset && !t.fx.length) return '';
  const u = t.fxPreset?.startsWith('u:') ? myPresets().find(x => x.name === t.fxPreset.slice(2)) : null, img = u && presetImage(u), bl = Math.round((t.fxBlend ?? 1) * 100);
  const g = GALLERY.find(x => x.name === t.fxPreset), art = img ? `background-image:url('${esc(img)}')` : artCss(g?.art || artFor(presetLabel(t), 0));
  return `<div class="pfx-sel"><span class="art" style="${art}"></span><div class="pfx-headrow">${img ? `<img class="pfx-headimg" src="${esc(img)}" alt="" hidden>` : ''}<b class="pfx-title">${esc(presetLabel(t))}</b></div>
    <button class="icon-btn sm" data-ptab="chain" aria-label="Edit the effect chain" title="Edit the chain">${icon('sliders')}</button>
    <small>${u ? `by ${esc(app.settings.username ? '@' + app.settings.username : 'you')}` : t.fxPreset ? 'LumaLab preset' : `${chainOf(t).length} effects`}</small>
    <label class="blend"><span>Blend</span><input type="range" class="ll-range" min="0" max="100" step="1" value="${bl}" data-pblend style="--v:${bl}%" aria-label="Blend"><output>${bl} %</output></label></div>`;
}
const chainSummary = ch => (ch || []).map(([ty]) => EFFECTS[ty]?.name).filter(Boolean).slice(0, 3).join(' · ');
function artFor(name, i) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; const G = GALLERY[(h + i) % GALLERY.length].art, a = (h >>> 3) % 3, b0 = (h >>> 5) % 3, b = b0 === a ? (b0 + 1) % 3 : b0; return [G[a], G[b], G[2]]; } // 1.7.7: unsigned shifts (a negative index left some tiles blank)
function galleryHtml(items, { search = false, create = false } = {}) {
  const t = T(), cur = t?.fxPreset || '', q = st.q.toLowerCase();
  const card = g => `<div class="pg-card ${cur === g.name || cur === 'u:' + g.name ? 'on' : ''}">
      <button class="pg-hit" data-pkind="${g.kind}" data-pname="${esc(g.name)}" aria-label="Apply ${esc(g.name)}"><span class="pg-art ${g.image ? 'photo' : ''}" style="${g.image ? '' : artCss(g.art)}">${g.image ? `<img src="${esc(g.image)}" alt="" loading="lazy" decoding="async">` : `<i class="pg-n">${g.chain.length} FX</i>`}${g.isNew ? '<i class="pg-new">New</i>' : ''}</span><b>${esc(g.name)}</b></button>
      <button class="pg-star ${g.fav ? 'on' : ''}" data-pfav="${esc(g.kind === 'user' ? g.id : g.name)}" data-pfkind="${g.kind}" aria-label="${g.fav ? 'Remove from favourites' : 'Add to favourites'}" aria-pressed="${!!g.fav}">${icon('star')}</button>
      ${g.mine ? `<button class="pg-more" data-pmore="${esc(g.id)}" aria-label="Preset options for ${esc(g.name)}">${icon('more')}</button>` : ''}</div>`;
  const list = items.filter(g => !q || (g.name + ' ' + (g.desc || '')).toLowerCase().includes(q));
  return `${search || st.searchOpen ? `<div class="pfx-search"><label class="ll-search">${icon('search')}<input data-pq placeholder="Search presets" value="${esc(st.q)}" aria-label="Search presets"></label></div>` : ''}
    <div class="pfx-gal">${create ? `<button class="pg-card pg-create" data-pcreate aria-label="Create preset"><span class="pg-art">${icon('plus')}</span><b>Create</b></button>` : ''}${list.map(card).join('')}</div>
    ${list.length || create ? '' : '<p class="muted small pad">Nothing matches.</p>'}`;
}
/** bottom bar of the preset browser: Generate (AI) · Create · Search */
function dockHtml(top = '') {
  return `<div class="pfx-dock ${top ? 'has-sel' : ''}">${top}<button class="pfx-gen" data-pgen>${icon('sparkle')} Generate <i>AI</i></button><button class="pfx-new" data-pcreate>${icon('plus')} Create</button><button class="icon-btn pfx-find ${st.searchOpen ? 'on' : ''}" data-psearch aria-label="Search presets">${icon('search')}</button></div>`;
}

/* ---------- create / edit a preset with a name and a photo ---------- */
async function presetSheet(t, id = null) {
  const u = id ? myPresets().find(x => x.id === id) : null;
  let image = u ? presetImage(u) : '', imgChanged = false;
  const s = sheet(`<div class="dlg preset-make">
      <button class="pm-photo ${image ? 'has' : ''}" data-pmphoto aria-label="${image ? 'Change photo' : 'Add photo'}">${image ? `<img src="${esc(image)}" alt="">` : `${icon('image')}<span>Add photo</span>`}</button>
      ${image ? '<button class="link danger small" data-pmnophoto>Remove photo</button>' : ''}
      <label class="ctl"><span>Name <small class="muted" data-pmcnt>${(u?.name || '').length}/${PRESET_NAME_MAX}</small></span><input class="field" data-pmname maxlength="${PRESET_NAME_MAX}" value="${esc(u?.name || (presetLabel(t) === 'Custom chain' ? '' : presetLabel(t)))}" placeholder="My vocal preset" autocomplete="off"></label>
      <p class="small muted">${u ? `${u.chain.length} effect${u.chain.length === 1 ? '' : 's'}: ${esc(u.chain.map(([ty, , , c]) => (ty === 'custom' ? c?.name : EFFECTS[ty]?.name) || ty).join(' → '))}` : `Saves the ${t.fx.length} effect${t.fx.length === 1 ? '' : 's'} on “${esc(t.name)}” and its Blend.`}</p>
      ${u && t.fx.length ? `<label class="check"><input type="checkbox" data-pmupd> Replace its effects with the ones on “${esc(t.name)}”</label>` : ''}
      <div class="row-end">${u ? `<button class="btn ghost danger" data-pmdel>${icon('trash')} Delete</button>` : ''}<button class="btn primary" data-pmsave>${icon('check')} Save</button></div></div>`, { title: u ? 'Edit preset' : 'Create preset', cls: 'compact' });
  const name = $('[data-pmname]', s.body); name.oninput = () => { $('[data-pmcnt]', s.body).textContent = `${name.value.length}/${PRESET_NAME_MAX}`; };
  const paint = () => { const b = $('[data-pmphoto]', s.body); b.classList.toggle('has', !!image); b.innerHTML = image ? `<img src="${esc(image)}" alt="">` : `${icon('image')}<span>Add photo</span>`; };
  s.body.addEventListener('click', async e => {
    if (e.target.closest('[data-pmphoto]')) { const { pickAndCrop } = await import('./artist.js'); const blob = await pickAndCrop('preset'); if (!blob) return; image = await blobToDataUrl(blob); imgChanged = true; paint(); return; }
    if (e.target.closest('[data-pmnophoto]')) { image = ''; imgChanged = true; paint(); e.target.closest('[data-pmnophoto]').remove(); return; }
    if (e.target.closest('[data-pmdel]')) { const { confirmDlg } = await import('./dom.js'); if (confirmDlg && !(await confirmDlg('Delete preset?', `“${u.name}” will be removed from My Presets.`, { ok: 'Delete', danger: true }))) return; removePreset(u.id); s.close(); return; }
    if (e.target.closest('[data-pmsave]')) {
      const n = name.value.trim(), err = presetNameError(n, app.settings.userPresets || [], u?.id || null); if (err) return toast(err);
      const patch = { id: u?.id, name: n, author: app.settings.username || '' };
      if (!u || $('[data-pmupd]', s.body)?.checked) { patch.chain = t.fx.map(f => [f.type, { ...f.params }, f.enabled, f.custom]); patch.blend = t.fxBlend ?? 1; patch.desc = chainSummary(t.fx.map(f => [f.type])); }
      if (imgChanged) { patch.image = image || null; patch.imageUrl = ''; }
      const list = savePreset(app.settings.userPresets || [], patch);
      app.saveSettings({ userPresets: list });
      if (u && u.name !== n && app.project) for (const x of app.project.tracks) if (x.fxPreset === 'u:' + u.name) x.fxPreset = 'u:' + n;
      if (!u || $('[data-pmupd]', s.body)?.checked) commit('Preset name', () => { t.fxPreset = 'u:' + n; });
      s.close(); st && (st.tab = 'mine'); render(); toast(`Saved “${n}” to My Presets`); cloudSyncPresets(); return;
    }
  });
  return s;
}
function removePreset(id) {
  const { list, removed } = deletePreset(app.settings.userPresets || [], id); if (!removed) return;
  app.saveSettings({ userPresets: list, presetTrash: [...(app.settings.presetTrash || []), { id, at: Date.now() }].slice(-200) });
  render(); toast(`Deleted “${removed.name}”`); cloudSyncPresets();
}
function presetActions(t, id) {
  const u = myPresets().find(x => x.id === id); if (!u) return;
  const s = sheet(`<div class="plist pm-actions"><div class="pm-head">${presetImage(u) ? `<img src="${esc(presetImage(u))}" alt="">` : ''}<b>${esc(u.name)}</b></div>
    <button class="vrow card" data-pa="apply">${icon('check')}<div><b>Apply to “${esc(t.name)}”</b></div></button>
    <button class="vrow card" data-pa="edit">${icon('edit')}<div><b>Edit name &amp; photo</b></div></button>
    <button class="vrow card" data-pa="share">${icon('share')}<div><b>Share</b><small class="muted">Link, code or system share — only the effect settings</small></div></button>
    <button class="vrow card" data-pa="send">${icon('share')}<div><b>Send to @username</b></div></button>
    <button class="vrow card" data-pa="fav">${icon('star')}<div><b>${u.fav ? 'Remove from favourites' : 'Add to favourites'}</b></div></button>
    <button class="vrow card danger" data-pa="delete">${icon('trash')}<div><b>Delete</b></div></button></div>`, { title: 'Preset', cls: 'compact' });
  s.body.onclick = async e => {
    const b = e.target.closest('[data-pa]'); if (!b) return; const a = b.dataset.pa; s.close();
    if (a === 'apply') { applyUserPreset(t.id, u.name); if (u.blend != null) commit('Blend', () => { T().fxBlend = u.blend; }); st.tab = 'chain'; st.sel = chainOf(T())[0]?.id || null; return render(); }
    if (a === 'share' || a === 'send') { const m = await import('./sharefx.js'); const sh = await m.openShareSheet(u); if (a === 'send') sh?.body?.querySelector('[data-suser]')?.focus(); return; } // 1.8.5
    if (a === 'edit') return presetSheet(t, u.id);
    if (a === 'fav') { app.saveSettings({ userPresets: toggleFavorite(app.settings.userPresets || [], u.id) }); return render(); }
    if (a === 'delete') { const { confirmDlg } = await import('./dom.js'); if (confirmDlg && !(await confirmDlg('Delete preset?', `“${u.name}” will be removed from My Presets.`, { ok: 'Delete', danger: true }))) return; removePreset(u.id); }
  };
}
let syncing = false;
/** push / pull My Presets to the account (quietly; works offline without it) */
export async function cloudSyncPresets() {
  if (syncing) return; syncing = true;
  try {
    const C = await import('../cloud.js'); if (!C.cloudConfigured) return;
    const u = await C.auth.user().catch(() => null); if (!u) return;
    const r = await syncPresets({ list: app.settings.userPresets || [], trash: app.settings.presetTrash || [], client: await C.client(), userId: u.id });
    app.saveSettings({ userPresets: r.list, presetTrash: r.trash, presetsSyncedAt: Date.now() }); if (st && ['mine', 'fav'].includes(st.tab)) render();
  } catch (e) { console.warn('preset sync', e); } finally { syncing = false; }
}

/* ---------- chain ---------- */
const AT_SCALES = [['chromatic', 'Chromatic'], ...Object.entries(SCALE_LABELS).filter(([k]) => k !== 'chromatic')];
function autoTuneCard(t) {
  // 1.7.6: Tune is not part of the FX chain — this card only shows its state and opens the LumaTune panel
  if (t.type !== 'audio') return '';
  const on = !!t.tune?.enabled;
  return `<button class="pfx-at tune-link ${on ? 'on' : ''}" data-opentune>${icon('tune')}<b>LumaTune</b><span class="at-amt">${on ? Math.round((t.tune.strength ?? 0.85) * 100) + '%' : 'Off'}</span><small class="muted">Separate from effects — not in the chain</small>${icon('chevron')}</button>`;
}
function chainHtml(t) {
  // 1.7.7 chain editor like the reference: back · name, Blend, a row of effect-slot thumbnails with +, and the selected
  // effect as a card — on/off, info, move, delete — with labelled sliders and a value box for every control
  const ch = chainOf(t), sel = ch.find(f => f.id === st.sel) || ch[0] || null, bl = Math.round((t.fxBlend ?? 1) * 100);
  if (sel && st.sel !== sel.id) st.sel = sel.id;
  return `<div class="ce-head"><button class="icon-btn sm" data-ptab="${st.back || 'mine'}" aria-label="Back to presets">${icon('arrowLeft')}</button>${presetHead(t)}<span class="spacer"></span>
      <button class="link" data-rack title="Effect rack: every effect as a card with live in / out meters, bypass and its knobs">${icon('gauge')} Rack</button></div>
    ${autoTuneCard(t)}
    <label class="ce-blend"><span>Blend</span><input type="range" class="ll-range" min="0" max="100" step="1" value="${bl}" data-pblend style="--v:${bl}%" aria-label="Blend"><output>${bl} %</output></label>
    <div class="pfx-chainhead"><b>Effect chain</b><span class="muted">${ch.length} / ${MAX_CHAIN}</span></div>
    <div class="ce-slots pfx-chain" role="listbox" aria-label="Effects in the chain">${ch.map((f, i) => `<button class="ce-slot pfx-fx ${f.id === sel?.id ? 'sel' : ''} ${f.enabled ? '' : 'off'}" data-fxid="${f.id}" data-fxsel role="option" aria-selected="${f.id === sel?.id}" aria-label="${i + 1}. ${esc(fxName(f))}${f.enabled ? '' : ' (off)'}" title="${esc(fxName(f))}"><i>${i + 1}</i>${typeIcon(f.type)}</button>`).join('')}
      <button class="ce-slot add" data-padd ${ch.length >= MAX_CHAIN ? 'disabled' : ''} aria-label="Add effect">${icon('plus')}</button></div>
    ${sel ? paramCard(sel, ch.indexOf(sel), ch.length) : `<button class="pfx-addrow" data-padd>${icon('plus')} Add your first effect</button>`}
    <div class="ce-foot pfx-btns"><button class="btn ll-outline" data-psave>${icon('bookmark')} Save preset</button><button class="btn ll-outline" data-ppost>${icon('send')} Post preset</button></div>`;
}
function presetHead(t) {
  const u = t.fxPreset?.startsWith('u:') ? myPresets().find(x => x.name === t.fxPreset.slice(2)) : null, img = u && presetImage(u);
  return `<div class="pfx-headrow">${img ? `<img class="pfx-headimg" src="${esc(img)}" alt="">` : ''}<div><h2 class="pfx-title">${esc(presetLabel(t))}</h2>${u ? `<small class="muted">by ${esc(app.settings.username ? '@' + app.settings.username : 'you')}</small>` : ''}</div></div>`;
}
const fxName = f => (f.type === 'custom' ? f.custom?.name : EFFECTS[f.type]?.name) || f.type;
const presetLabel = t => (t.fxPreset ? t.fxPreset.replace(/^u:/, '') : t.style?.name || 'Custom chain');
function paramCard(f, i = 0, n = 1) {
  const def = EFFECTS[f.type];
  const head = `<div class="ce-card-head"><button class="ce-tog pfx-pow ${f.enabled ? 'on' : ''}" data-fxpow role="switch" aria-checked="${f.enabled}" aria-label="${f.enabled ? 'Turn off' : 'Turn on'}"></button>
      <button class="icon-btn sm" data-fxinfo aria-label="About this effect" aria-expanded="${!!st.info}">${icon('info')}</button>
      <div class="ttl"><b>${esc(fxName(f))}</b><small>${esc(def?.tag || 'Custom')}</small></div>
      <button class="icon-btn sm" data-fxup aria-label="Move left" ${i === 0 ? 'disabled' : ''}>${icon('back')}</button><button class="icon-btn sm" data-fxdown aria-label="Move right" ${i >= n - 1 ? 'disabled' : ''}>${icon('chevron')}</button>
      <button class="icon-btn sm" data-fxdel aria-label="Remove">${icon('trash')}</button></div>`;
  if (!def) return `<div class="ce-card pfx-param ${f.enabled ? '' : 'off'}" data-fxid="${f.id}">${head}<p class="muted small">Custom effect — open it from My FX to edit.</p></div>`;
  const rows = Object.entries(def.params).filter(([k, p]) => !p.hidden && !['key', 'scale', 'source', 'mask'].includes(k)).map(([k, p]) => {
    const v = f.params[k] ?? p.def;
    if (p.type === 'choice') return `<div class="ce-row pp-row"><span class="lab">${esc(p.label)}</span><span></span><div class="seg pp-seg">${p.options.map(([ov, ol]) => `<button class="${String(ov) === String(v) ? 'on' : ''}" data-pchoice="${k}" data-v="${esc(String(ov))}">${esc(ol)}</button>`).join('')}</div></div>`;
    const sv = toSlider(p, v), lo = p.log ? 0 : p.min, hi = p.log ? 1 : p.max, pc = ((sv - lo) / (hi - lo)) * 100;
    return `<label class="ce-row pp-row"><span class="lab">${esc(p.label)}</span><b class="val" data-pv="${k}">${esc(fmt(p, v))}</b><input type="range" class="ll-range" min="${lo}" max="${hi}" step="${p.log ? 0.001 : p.step}" value="${sv}" data-pparam="${k}" style="--v:${pc}%" aria-label="${esc(p.label)}"></label>`;
  }).join('');
  return `<div class="ce-card pfx-param ${f.enabled ? '' : 'off'}" data-fxid="${f.id}" data-pfx="${f.id}">${head}${st.info ? `<p class="ce-info">${esc(def.desc)}</p>` : ''}${rows}
    <div class="row-end"><button class="link small" data-preset-reset>${icon('reset')} Reset</button></div></div>`;
}
function footerHtml(t) {
  const n = t.fx.filter(f => f.enabled).length;
  return `<footer class="pfx-foot"><div><b>${esc(t.name)}</b><small>${esc(presetLabel(t))} · ${n} FX</small></div><button class="btn primary pfx-apply" data-papply>${icon('check')} Apply to track</button></footer>`;
}

/* ---------- add effect ---------- */
function addHtml(t) {
  // 1.7.7 effects browser like the reference: back · Effects · search, category tabs (Recommended · One Knobs · Polish ·
  // Amps · Limiter · Rhythmic · Reverb …), each section with its one-line explanation and list cards (type tag, name,
  // one-line description, favourite star). "Preset library" keeps the named chains.
  const cats = [...EFFECT_SECTIONS.map(([id, l]) => [id, l]), ['presets', 'Preset library']];
  if (!cats.some(c => c[0] === st.filter)) st.filter = 'recommended';
  return `<div class="pfx-addbar"><button class="link" data-pback>${icon('arrowLeft')} Effects</button><label class="ll-search">${icon('search')}<input data-pfind placeholder="Search effects" value="${esc(st.q)}" aria-label="Search effects"></label></div>
    <nav class="eb-cats pfx-chips" role="tablist">${cats.map(([id, l]) => `<button class="${st.filter === id ? 'on' : ''}" data-pfilter="${id}" role="tab" aria-selected="${st.filter === id}">${esc(l)}</button>`).join('')}</nav>
    <div class="pfx-list">${st.filter === 'presets' ? presetRows() : effectList(t, st.filter)}</div>`;
}
function effectList(t, filter) {
  const favs = app.settings.favorites || [], q = st.q.toLowerCase();
  let types = Object.keys(EFFECTS).filter(k => !EFFECTS[k].hidden);
  if (q) types = types.filter(k => (EFFECTS[k].name + ' ' + EFFECTS[k].desc + ' ' + (EFFECTS[k].tag || '')).toLowerCase().includes(q));
  const card = k => `<div class="eb-card pfx-item" data-type="${k}"><button class="eb-ic" data-padd-type="${k}" aria-label="Add ${esc(EFFECTS[k].name)}">${typeIcon(k)}</button><button class="eb-tx pfx-itxt" data-padd-type="${k}"><span class="eb-tag">${esc(EFFECTS[k].tag || EFFECTS[k].category)}</span><b>${esc(EFFECTS[k].name)}</b><small>${esc(shortDesc(EFFECTS[k].desc))}</small></button><button class="eb-star pfx-star ${favs.includes(k) ? 'on' : ''}" data-pstar="${k}" aria-label="Favorite" aria-pressed="${favs.includes(k)}">${icon('star')}</button></div>`;
  const sortF = list => list.sort((a, b) => (favs.includes(b) - favs.includes(a)) || EFFECTS[a].name.localeCompare(EFFECTS[b].name));
  if (filter === 'plugins') return `<div class="pfx-list">${sortF(types.filter(k => EFFECTS[k].pro || EFFECTS[k].rack)).map(card).join('')}</div>`;
  if (q) return `<div class="pfx-list">${sortF(types).map(card).join('') || '<p class="muted small pad">No effects match.</p>'}</div>`;
  const sec = EFFECT_SECTIONS.find(x => x[0] === filter) || EFFECT_SECTIONS[0];
  const list = sec[0] === 'recommended' ? (RECOMMENDED[t.type] || RECOMMENDED.audio).filter(k => EFFECTS[k] && !EFFECTS[k].hidden) : sortF(types.filter(k => effectSection(k, EFFECTS[k]) === sec[0]));
  return `<section class="eb-sec"><h3>${esc(sec[1])}</h3><p>${esc(sec[2])}</p>${list.map(card).join('') || '<p class="muted small pad">Nothing here yet.</p>'}</section>`;
}
function presetRows() {
  const q = st.q.toLowerCase(), names = [...GALLERY.map(g => g.name), ...Object.keys(CHAIN_PRESETS)].filter(n => !q || n.toLowerCase().includes(q));
  return names.map(n => { const g = GALLERY.find(x => x.name === n), ch = g ? g.chain : CHAIN_PRESETS[n]; return `<div class="pfx-item"><button class="pfx-plus" data-pkind="${g ? 'gallery' : 'chain'}" data-pname="${esc(n)}" aria-label="Apply ${esc(n)}">${icon('plus')}</button><button class="pfx-itxt" data-pkind="${g ? 'gallery' : 'chain'}" data-pname="${esc(n)}"><b>${esc(n)}</b><small>${esc(g ? g.desc : chainSummary(ch))} · ${ch.length} FX</small></button></div>`; }).join('');
}

/* ---------- actions ---------- */
function toastFx(msg = 'Track effects updated') { toast(msg, 1600); }
function applyGallery(t, name) {
  const g = GALLERY.find(x => x.name === name); if (!g) return;
  commit(`Preset ${name}`, () => {
    const keep = t.fx.find(isTuner);
    t.fx = [...(keep ? [keep] : []), ...g.chain.map(([ty, p]) => newFx(ty, ty === 'harmony' ? { ...p, key: app.project.key, scale: tunerScale(app.project.scale) } : p))];
    t.fxPreset = name; t.style = null;
  });
}
function bind(s) {
  const body = s.body;
  body.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || !st) return;
    const t = T(); if (!t) return; const d = b.dataset;
    const locked = app.readOnly || !app.canEditTrack(t);
    if (d.opentune !== undefined) { const m = await import('./tune.js'); m.openTune(t.id); return; }
    if (d.pplay !== undefined) { await engine.init(); await engine.resume(); if (engine.playing) engine.stop(); else await engine.play(engine.pos); return; }
    if (d.pmon !== undefined) { const S = await import('./studio.js'); await S.setMonitoring(!app.settings.monitoring, { trackId: t.id }); b.classList.toggle('on', !!app.settings.monitoring); return; } // 1.7.3: really opens the mic
    if (d.pbypass !== undefined) {
      if (st.bypass) restoreBypass(); else { st.bypass = Object.fromEntries(t.fx.map(f => [f.id, f.enabled])); t.fx.forEach(f => (f.enabled = false)); changed({ render: false }); }
      b.classList.toggle('on', !!st.bypass); b.setAttribute('aria-pressed', String(!!st.bypass)); return;
    }
    if (d.ptab) { if (d.ptab === 'chain' && st.tab !== 'chain') st.back = st.tab; st.tab = d.ptab; st.q = ''; return render(); }
    if (d.fxinfo !== undefined) { st.info = !st.info; return render(); }
    if (d.rack !== undefined) { const { openFxSheet } = await import('./fxsheet.js'); restoreBypass(); s.close(); return openFxSheet(t.id); } // the big-knob rack replaces this sheet
    if (d.pcreate !== undefined) { if (locked) return toast('You cannot edit this track'); return presetSheet(t); } // 1.7.5: name + photo
    if (locked && (d.pkind || d.paddType || d.fxpow !== undefined || d.fxup !== undefined || d.fxdown !== undefined || d.fxdel !== undefined || d.psave !== undefined || d.presetReset !== undefined || d.pchoice)) { restoreBypass(); return toast('You cannot edit this track'); }
    if (d.pfav) {
      if (d.pfkind === 'user') app.saveSettings({ userPresets: toggleFavorite(app.settings.userPresets || [], d.pfav) });
      else { const f = favGallery(); app.saveSettings({ favPresets: f.includes(d.pfav) ? f.filter(x => x !== d.pfav) : [...f, d.pfav] }); }
      return render();
    }
    if (d.pmore) return presetActions(t, d.pmore);
    if (d.pshared !== undefined) return import('./sharefx.js').then(m => m.openBrowse()); // 1.8.5 Share FX
    if (d.pimport !== undefined) return import('./sharefx.js').then(m => m.importFromPaste());
    if (d.pgen !== undefined) { const { openFxAI } = await import('./fxai.js'); return openFxAI(t.id); }
    if (d.psearch !== undefined) { st.searchOpen = !st.searchOpen; if (!st.searchOpen) st.q = ''; render(); $('[data-pq]', st.s.body)?.focus(); return; }
    if (d.pkind) {
      restoreBypass();
      if (d.pkind === 'gallery') applyGallery(t, d.pname); else if (d.pkind === 'user') applyUserPreset(t.id, d.pname); else applyPreset(t.id, d.pname);
      const key = (d.pkind === 'user' ? 'u:' : d.pkind === 'gallery' ? 'g:' : 'c:') + d.pname; app.saveSettings({ recentPresets: [key, ...(app.settings.recentPresets || []).filter(x => x !== key)].slice(0, 24) });
      // 1.7.7: like the reference, the browser stays open with the selected-preset bar (Blend + edit); the chain is one tap away
      st.view = 'main'; st.sel = chainOf(T())[0]?.id || null; render(); return toastFx(`Preset “${d.pname}” applied`);
    }
    if (d.padd !== undefined) { st.view = 'add'; st.q = ''; return render(); }
    if (d.pback !== undefined) { st.view = 'main'; st.q = ''; return render(); }
    if (d.pfilter) { st.filter = d.pfilter; return render(); }
    if (d.pstar) { const f = app.settings.favorites || []; app.saveSettings({ favorites: f.includes(d.pstar) ? f.filter(x => x !== d.pstar) : [...f, d.pstar] }); b.classList.toggle('on'); return; }
    if (d.paddType) {
      if (chainOf(t).length >= MAX_CHAIN) return toast(`An effect chain holds up to ${MAX_CHAIN} effects`);
      restoreBypass(); const f = addEffect(t.id, d.paddType); st.sel = f?.id || st.sel; st.view = 'main'; st.tab = 'chain'; st.q = ''; return render();
    }
    if (d.atopen !== undefined) { st.atOpen = !st.atOpen; return render(); }
    const row = b.closest('[data-fxid]'), f = row && t.fx.find(x => x.id === row.dataset.fxid);
    if (f) {
      if (d.fxsel !== undefined) { st.sel = f.id; return render(); }
      if (d.fxpow !== undefined) { restoreBypass(); commit(f.enabled ? 'Effect off' : 'Effect on', () => { f.enabled = !f.enabled; t.fxPreset = ''; }); return render(); }
      if (d.fxup !== undefined || d.fxdown !== undefined) {
        const ch = chainOf(t), i = ch.indexOf(f), j = i + (d.fxup !== undefined ? -1 : 1); if (j < 0 || j >= ch.length) return;
        commit('Reorder effects', () => { const a = t.fx.indexOf(ch[i]), bb = t.fx.indexOf(ch[j]); [t.fx[a], t.fx[bb]] = [t.fx[bb], t.fx[a]]; t.fxPreset = ''; }); return render();
      }
      if (d.fxdel !== undefined) { commit(`Remove ${fxName(f)}`, () => { t.fx = t.fx.filter(x => x !== f); t.fxPreset = ''; }); if (st.sel === f.id) st.sel = chainOf(t)[0]?.id || null; render(); return toast(`${fxName(f)} removed — Undo brings it back`, 1800); }
    }
    if (d.presetReset !== undefined) { const pf = t.fx.find(x => x.id === st.sel); if (!pf || !EFFECTS[pf.type]) return; const keep = {}; for (const k of ['key', 'scale', 'bpm', 'source']) if (k in pf.params) keep[k] = pf.params[k]; commit(`Reset ${fxName(pf)}`, () => { pf.params = { ...defaultParams(pf.type), ...keep }; }); return render(); }
    if (d.pchoice) { const pf = t.fx.find(x => x.id === st.sel); if (!pf) return; const p = EFFECTS[pf.type].params[d.pchoice], v = p.options.find(o => String(o[0]) === d.v)?.[0]; commit(p.label, () => { pf.params[d.pchoice] = v; t.fxPreset = ''; }); return render(); }
    if (d.psave !== undefined) return presetSheet(t); // 1.7.5: name + photo, synced to the account
    if (d.ppost !== undefined) {
      const name = presetLabel(t), blob = new Blob([JSON.stringify(exportPresets([{ name, desc: chainSummary(t.fx.map(f => [f.type])), chain: t.fx.map(f => [f.type, { ...f.params }, f.enabled, f.custom]) }]), null, 2)], { type: 'application/json' });
      const file = new File([blob], `${name}.lumalab-preset.json`, { type: 'application/json' });
      try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: `${name} — LumaLab preset` }); return; } } catch (err) { if (err?.name === 'AbortError') return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); return toast('Preset file saved — share it with anyone using LumaLab');
    }
    if (d.papply !== undefined) { restoreBypass(); s.close(); return toastFx(); }
  });
  let gesture = null;
  body.addEventListener('input', e => {
    const r = e.target, d = r.dataset, t = T(); if (!t || !st) return;
    if (d.pq !== undefined || d.pfind !== undefined) { st.q = r.value; const pos = r.selectionStart; render(); const n = $(d.pq !== undefined ? '[data-pq]' : '[data-pfind]', st.s.body); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return; }
    if (d.pscrub !== undefined) { r._drag = true; engine.seek(+r.value); r.style.setProperty('--v', (+r.value / +r.max) * 100 + '%'); return; }
    if (app.readOnly || !app.canEditTrack(t)) return;
    const pct = () => r.style.setProperty('--v', ((+r.value - +r.min) / (+r.max - +r.min)) * 100 + '%');
    if (d.pblend !== undefined) { if (gesture !== 'blend') { snapshotForUndo('Blend'); gesture = 'blend'; } t.fxBlend = +r.value / 100; const lb = r.previousElementSibling?.querySelector?.('b') || r.nextElementSibling; if (lb) lb.textContent = r.value + (lb.tagName === 'OUTPUT' ? ' %' : '%'); pct(); return changed({ render: false }); }
    if (d.pparam) {
      const f = t.fx.find(x => x.id === st.sel); if (!f) return; const p = EFFECTS[f.type].params[d.pparam];
      if (gesture !== f.id + d.pparam) { snapshotForUndo(p.label); gesture = f.id + d.pparam; }
      f.params[d.pparam] = fromSlider(p, r.value); t.fxPreset = ''; pct();
      const lab = $(`[data-pv="${d.pparam}"]`, st.s.body); if (lab) lab.textContent = fmt(p, f.params[d.pparam]);
      return changed({ render: false });
    }
    if (d.atamt !== undefined) { const f = t.fx.find(isTuner); if (!f) return; if (gesture !== 'atamt') { snapshotForUndo('Auto Tune amount'); gesture = 'atamt'; } f.params.strength = +r.value / 100; pct(); r.previousElementSibling.querySelector('b').textContent = r.value + '%'; const a = $('.at-amt', st.s.body); if (a) a.textContent = r.value + '%'; return changed({ render: false }); }
  });
  body.addEventListener('change', async e => {
    const r = e.target, d = r.dataset, t = T(); if (!t || !st) return; gesture = null;
    if (d.pscrub !== undefined) { r._drag = false; return; }
    if (d.ptrack !== undefined) { restoreBypass(); st.trackId = r.value; app.selectedTrack = r.value; st.sel = chainOf(T())[0]?.id || null; app.emit('change'); return render(); }
    if (app.readOnly || !app.canEditTrack(t)) return;
    if (d.aton !== undefined) {
      const m = await import('./autopitch.js'); restoreBypass();
      const f = t.fx.find(isTuner);
      if (!f && r.checked) m.ensureAutoPitch(t);
      else if (f) commit(r.checked ? 'Auto Tune on' : 'Auto Tune off', () => { f.enabled = r.checked; });
      render(); return toastFx();
    }
    if (d.atscale !== undefined || d.atkey !== undefined) { const f = t.fx.find(isTuner); if (!f) return; commit('Auto Tune key', () => { if (d.atscale !== undefined) f.params.scale = r.value; else f.params.key = +r.value; }); return render(); }
  });
  // Natural ↔ Hard: drag along the tick ruler (retune speed 200 ms → 0 ms, strength 60 % → 100 %)
  body.addEventListener('pointerdown', e => {
    const tr = e.target.closest('[data-athard]'); if (!tr || !st) return; const t = T(); if (!t || app.readOnly || !app.canEditTrack(t)) return;
    e.preventDefault(); tr.setPointerCapture?.(e.pointerId);
    let f = t.fx.find(isTuner);
    if (!f) { import('./autopitch.js').then(m => { m.ensureAutoPitch(t); render(); }); return; }
    snapshotForUndo('Auto Tune style');
    const set = ev => { const rc = tr.getBoundingClientRect(), x = Math.max(0, Math.min(1, (ev.clientX - rc.left) / rc.width)); tr.style.setProperty('--x', x); f.enabled = true; Object.assign(f.params, tuneFromHard(x)); const a = $('.at-amt', st.s.body); if (a) a.textContent = Math.round(f.params.strength * 100) + '%'; changed({ render: false }); };
    set(e);
    const mv = ev => set(ev), up = () => { tr.removeEventListener('pointermove', mv); tr.removeEventListener('pointerup', up); tr.removeEventListener('pointercancel', up); render(); };
    tr.addEventListener('pointermove', mv); tr.addEventListener('pointerup', up); tr.addEventListener('pointercancel', up);
  });
  // undo / redo from elsewhere keep the sheet in step
  const onChange = () => { if (!st?.s?.el?.isConnected) return app.removeEventListener('change', onChange); if (!document.activeElement?.matches?.('input[type=range]')) render(); };
  app.addEventListener('change', onChange);
}
