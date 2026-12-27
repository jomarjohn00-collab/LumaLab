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

import { GALLERY, MAX_CHAIN, RECOMMENDED, shortDesc, hardOf, tuneFromHard } from '../model/studio172.js';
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
  return s;
}

const T = () => track(st?.trackId);
const chainOf = t => (t?.fx || []).filter(f => !isTuner(f));

function render() {
  if (!st) return; const t = T(); if (!t) { st.s.close(); return; }
  const wrap = $('.pfx-wrap', st.s.body);
  $('.sheet-head h2', st.s.el).textContent = st.view === 'add' ? 'Add effect' : 'Presets & effects';
  st.s.el.querySelector('.sheet')?.classList.toggle('pfx-add', st.view === 'add');
  wrap.innerHTML = playerHtml(t) + (st.view === 'add' ? addHtml(t) : tabsHtml(t) + `<div class="pfx-body">${tabBody(t)}</div>` + footerHtml(t));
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
  const n = chainOf(t).length + (t.fx.some(isTuner) ? 1 : 0);
  const tabs = [['vocal', 'Vocal'], ['mine', 'My presets'], ['library', `${icon('globe')}Library`], ['plugins', 'Plug-ins'], ['chain', `Chain${n ? ` <i class="pfx-badge">${n}</i>` : ''}`]];
  return `<nav class="pfx-tabs" role="tablist">${tabs.map(([id, l]) => `<button class="${id === st.tab ? 'on' : ''}" data-ptab="${id}" role="tab" aria-selected="${id === st.tab}">${l}</button>`).join('')}</nav>`;
}
function tabBody(t) {
  if (st.tab === 'chain') return chainHtml(t);
  if (st.tab === 'library') return galleryHtml(GALLERY.map(g => ({ ...g, kind: 'gallery' })), { search: true });
  if (st.tab === 'vocal') return Object.entries(CHAIN_CATEGORIES).map(([cat, names]) => `<h3 class="pfx-h">${esc(cat)}</h3>` + galleryHtml(names.filter(n => CHAIN_PRESETS[n]).map((n, i) => ({ name: n, desc: chainSummary(CHAIN_PRESETS[n]), chain: CHAIN_PRESETS[n], art: artFor(n, i), kind: 'chain' })))).join('');
  if (st.tab === 'mine') {
    const ups = app.settings.userPresets || [];
    return ups.length ? galleryHtml(ups.map((u, i) => ({ name: u.name, desc: u.desc || chainSummary(u.chain || []), chain: u.chain || [], art: artFor(u.name, i), kind: 'user' })))
      : `<div class="pfx-empty"><p><b>No presets yet</b></p><p class="muted small">Build a chain on the Chain tab and tap <b>Save preset</b>.</p><button class="btn ll-outline" data-ptab="chain">Open chain</button></div>`;
  }
  if (st.tab === 'plugins') return effectList(t, 'plugins');
  return '';
}
const chainSummary = ch => (ch || []).map(([ty]) => EFFECTS[ty]?.name).filter(Boolean).slice(0, 3).join(' · ');
function artFor(name, i) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; const G = GALLERY[(h + i) % GALLERY.length].art; return [G[(h >> 3) % 3], G[(h >> 5) % 3 === (h >> 3) % 3 ? ((h >> 5) + 1) % 3 : (h >> 5) % 3], G[2]]; }
function galleryHtml(items, { search = false } = {}) {
  const t = T(), cur = t?.fxPreset || '';
  return `${search ? `<div class="pfx-search"><label class="ll-search">${icon('search')}<input data-pq placeholder="Search presets or effects" value="${esc(st.q)}" aria-label="Search presets or effects"></label><button class="link" data-pcreate>${icon('plus')} Create</button></div>` : ''}
    <div class="pfx-gal">${items.filter(g => !st.q || (g.name + ' ' + g.desc).toLowerCase().includes(st.q.toLowerCase())).map(g => `<button class="pg-card ${cur === g.name || cur === 'u:' + g.name ? 'on' : ''}" data-pkind="${g.kind}" data-pname="${esc(g.name)}"><span class="pg-art" style="${artCss(g.art)}"><i class="pg-n">${g.chain.length} FX</i></span><b>${esc(g.name)}</b><small>${esc(g.desc)}</small></button>`).join('')}</div>`;
}

/* ---------- chain ---------- */
const AT_SCALES = [['chromatic', 'Chromatic'], ...Object.entries(SCALE_LABELS).filter(([k]) => k !== 'chromatic')];
function autoTuneCard(t) {
  if (t.type !== 'audio') return '';
  const f = t.fx.find(isTuner), on = !!f?.enabled, x = f ? hardOf(f) : 0.7, amt = Math.round((f?.params.strength ?? 0.9) * 100);
  const sc = f ? (AT_SCALES.find(s => s[0] === f.params.scale)?.[1] || SCALE_LABELS[f.params.scale] || f.params.scale) : 'Chromatic';
  const ticks = Array.from({ length: 33 }, (_, i) => `<i class="${i % 4 === 0 ? 'big' : ''}"></i>`).join('');
  return `<div class="pfx-at ${on ? 'on' : ''}">
    <div class="at-head"><button class="at-title" data-atopen aria-expanded="${!!st.atOpen}">${icon('tune')}<b>Auto Tune</b><span class="at-amt">${on ? amt + '%' : 'Off'}</span><span class="at-sc">${esc(sc)}</span>${icon(st.atOpen ? 'chevUp' : 'chevDown')}</button>
      <label class="ll-switch"><input type="checkbox" data-aton ${on ? 'checked' : ''} aria-label="Auto Tune"><span></span></label></div>
    <div class="at-slider"><span>Natural</span><div class="at-track" data-athard style="--x:${x}"><div class="at-ticks">${ticks}</div><b class="at-thumb"></b></div><span>Hard</span></div>
    ${st.atOpen && f ? `<div class="at-more"><label class="ctl"><span>Scale</span><span class="dd"><select data-atscale>${AT_SCALES.map(([k, l]) => `<option value="${k}" ${f.params.scale === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${icon('chevDown')}</span></label>
      <label class="ctl"><span>Key</span><span class="dd"><select data-atkey>${NOTE_NAMES.map((n, i) => `<option value="${i}" ${+f.params.key === i ? 'selected' : ''}>${n}</option>`).join('')}</select>${icon('chevDown')}</span></label>
      <label class="ctl wide"><span>Amount <b>${amt}%</b></span><input type="range" class="ll-range" min="0" max="100" step="1" value="${amt}" data-atamt style="--v:${amt}%"></label></div>` : ''}
  </div>`;
}
function chainHtml(t) {
  const ch = chainOf(t), sel = ch.find(f => f.id === st.sel) || null, bl = Math.round((t.fxBlend ?? 1) * 100);
  return `${autoTuneCard(t)}
    <h2 class="pfx-title">${esc(presetLabel(t))}</h2>
    <div class="pfx-chainhead"><b>Effect chain</b><span class="muted">${ch.length} / ${MAX_CHAIN}</span><span class="spacer"></span><button class="link" data-rack title="Big-knob rack with live meters">${icon('gauge')} Knobs</button><button class="link" data-padd ${ch.length >= MAX_CHAIN ? 'disabled' : ''}>${icon('plus')} Add effect</button></div>
    <div class="pfx-chain">${ch.map((f, i) => `<div class="pfx-fx ${f.id === st.sel ? 'sel' : ''} ${f.enabled ? '' : 'off'}" data-fxid="${f.id}">
        <button class="pfx-pow ${f.enabled ? 'on' : ''}" data-fxpow aria-label="${f.enabled ? 'Turn off' : 'Turn on'}" aria-pressed="${f.enabled}">${icon('power')}</button>
        <button class="pfx-name" data-fxsel><i>${String(i + 1).padStart(2, '0')}</i><b>${esc(fxName(f))}</b></button>
        <button class="icon-btn sm" data-fxup aria-label="Move up" ${i === 0 ? 'disabled' : ''}>${icon('arrowUp')}</button><button class="icon-btn sm" data-fxdown aria-label="Move down" ${i === ch.length - 1 ? 'disabled' : ''}>${icon('arrowDown')}</button><button class="icon-btn sm" data-fxdel aria-label="Remove">${icon('trash')}</button></div>`).join('') || `<button class="pfx-addrow" data-padd>${icon('plus')} Add your first effect</button>`}</div>
    <label class="pfx-blend"><span>Blend <b>${bl}%</b></span><input type="range" class="ll-range" min="0" max="100" step="1" value="${bl}" data-pblend style="--v:${bl}%" aria-label="Blend"></label>
    <div class="pfx-btns"><button class="btn ll-outline" data-psave>${icon('bookmark')} Save preset</button><button class="btn ll-outline" data-ppost>${icon('send')} Post preset</button></div>
    ${sel ? paramCard(sel) : ''}`;
}
const fxName = f => (f.type === 'custom' ? f.custom?.name : EFFECTS[f.type]?.name) || f.type;
const presetLabel = t => (t.fxPreset ? t.fxPreset.replace(/^u:/, '') : t.style?.name || 'Custom chain');
function paramCard(f) {
  const def = EFFECTS[f.type]; if (!def) return `<div class="pfx-param"><h3>${esc(fxName(f))}</h3><p class="muted small">Custom effect — open it from My FX to edit.</p></div>`;
  const rows = Object.entries(def.params).filter(([k, p]) => !p.hidden && !['key', 'scale', 'source', 'mask'].includes(k)).map(([k, p]) => {
    const v = f.params[k] ?? p.def;
    if (p.type === 'choice') return `<div class="pp-row"><span class="pp-l">${esc(p.label)}</span><div class="pp-seg">${p.options.map(([ov, ol]) => `<button class="${String(ov) === String(v) ? 'on' : ''}" data-pchoice="${k}" data-v="${esc(String(ov))}">${esc(ol)}</button>`).join('')}</div></div>`;
    const sv = toSlider(p, v), lo = p.log ? 0 : p.min, hi = p.log ? 1 : p.max, pc = ((sv - lo) / (hi - lo)) * 100;
    return `<label class="pp-row"><span class="pp-l">${esc(p.label)}<b data-pv="${k}">${esc(fmt(p, v))}</b></span><input type="range" class="ll-range" min="${lo}" max="${hi}" step="${p.log ? 0.001 : p.step}" value="${sv}" data-pparam="${k}" style="--v:${pc}%"></label>`;
  }).join('');
  return `<div class="pfx-param" data-pfx="${f.id}"><div class="pp-head"><h3>${esc(def.name)}</h3><button class="icon-btn sm" data-preset-reset aria-label="Reset to default">${icon('reset')}</button></div><p class="muted">${esc(shortDesc(def.desc))}</p>${rows}</div>`;
}
function footerHtml(t) {
  const n = t.fx.filter(f => f.enabled).length;
  return `<footer class="pfx-foot"><div><b>${esc(t.name)}</b><small>${esc(presetLabel(t))} · ${n} FX</small></div><button class="btn primary pfx-apply" data-papply>${icon('check')} Apply to track</button></footer>`;
}

/* ---------- add effect ---------- */
function addHtml(t) {
  const all = Object.keys(EFFECTS).length;
  const chips = [['presets', `${icon('globe')}Preset library`], ['plugins', 'Plug-ins'], ['all', `All (${all})`], ['recommended', 'Recommended']];
  return `<div class="pfx-addbar"><button class="link" data-pback>${icon('arrowLeft')} Chain</button><label class="ll-search">${icon('search')}<input data-pfind placeholder="Search effects" value="${esc(st.q)}" aria-label="Search effects"></label></div>
    <div class="pfx-chips">${chips.map(([id, l]) => `<button class="${st.filter === id ? 'on' : ''}" data-pfilter="${id}">${l}</button>`).join('')}</div>
    <div class="pfx-list">${st.filter === 'presets' ? presetRows() : effectList(t, st.filter)}</div>`;
}
function effectList(t, filter) {
  const favs = app.settings.favorites || [], q = st.q.toLowerCase();
  let types = Object.keys(EFFECTS);
  if (filter === 'plugins') types = types.filter(k => EFFECTS[k].pro || EFFECTS[k].rack);
  if (filter === 'recommended') types = (RECOMMENDED[t.type] || RECOMMENDED.audio).filter(k => EFFECTS[k]);
  if (q) types = types.filter(k => (EFFECTS[k].name + ' ' + EFFECTS[k].desc + ' ' + (EFFECTS[k].tag || '')).toLowerCase().includes(q));
  if (filter !== 'recommended') types.sort((a, b) => (favs.includes(b) - favs.includes(a)) || EFFECTS[a].name.localeCompare(EFFECTS[b].name));
  return `<div class="pfx-list">${types.map(k => `<div class="pfx-item" data-type="${k}"><button class="pfx-plus" data-padd-type="${k}" aria-label="Add ${esc(EFFECTS[k].name)}">${icon('plus')}</button><button class="pfx-itxt" data-padd-type="${k}"><b>${esc(EFFECTS[k].name)}</b><small>${esc(shortDesc(EFFECTS[k].desc))}</small></button><button class="pfx-star ${favs.includes(k) ? 'on' : ''}" data-pstar="${k}" aria-label="Favorite" aria-pressed="${favs.includes(k)}">${icon('star')}</button></div>`).join('') || '<p class="muted small pad">No effects match.</p>'}</div>`;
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
    if (d.pplay !== undefined) { await engine.init(); await engine.resume(); if (engine.playing) engine.stop(); else await engine.play(engine.pos); return; }
    if (d.pmon !== undefined) { app.saveSettings({ monitoring: !app.settings.monitoring }); b.classList.toggle('on', !!app.settings.monitoring); return toast(app.settings.monitoring ? 'Monitoring on — use headphones' : 'Monitoring off', 1400); }
    if (d.pbypass !== undefined) {
      if (st.bypass) restoreBypass(); else { st.bypass = Object.fromEntries(t.fx.map(f => [f.id, f.enabled])); t.fx.forEach(f => (f.enabled = false)); changed({ render: false }); }
      b.classList.toggle('on', !!st.bypass); b.setAttribute('aria-pressed', String(!!st.bypass)); return;
    }
    if (d.ptab) { st.tab = d.ptab; st.q = ''; return render(); }
    if (d.rack !== undefined) { const { openFxSheet } = await import('./fxsheet.js'); restoreBypass(); s.close(); return openFxSheet(t.id); } // the big-knob rack replaces this sheet
    if (d.pcreate !== undefined) { const m = await import('./customfx.js'); return (m.openCustomFxCreator || m.openCreator || (() => toast('Open Effects → My FX to create one')))(); }
    if (locked && (d.pkind || d.paddType || d.fxpow !== undefined || d.fxup !== undefined || d.fxdown !== undefined || d.fxdel !== undefined || d.psave !== undefined || d.presetReset !== undefined || d.pchoice)) { restoreBypass(); return toast('You cannot edit this track'); }
    if (d.pkind) {
      restoreBypass();
      if (d.pkind === 'gallery') applyGallery(t, d.pname); else if (d.pkind === 'user') applyUserPreset(t.id, d.pname); else applyPreset(t.id, d.pname);
      st.view = 'main'; st.tab = 'chain'; st.sel = chainOf(T())[0]?.id || null; render(); return toastFx(`Preset “${d.pname}” applied`);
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
    if (d.psave !== undefined) {
      const n = await prompt('Save preset', presetLabel(t) === 'Custom chain' ? `${t.name} preset` : presetLabel(t)); if (!n) return;
      const ups = (app.settings.userPresets || []).filter(u => u.name !== n);
      ups.unshift({ name: n, desc: chainSummary(t.fx.map(f => [f.type])), chain: t.fx.map(f => [f.type, { ...f.params }, f.enabled, f.custom]) });
      app.saveSettings({ userPresets: ups }); commit('Preset name', () => { t.fxPreset = 'u:' + n; }); render(); return toast(`Saved “${n}” to My presets`);
    }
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
    if (d.pblend !== undefined) { if (gesture !== 'blend') { snapshotForUndo('Blend'); gesture = 'blend'; } t.fxBlend = +r.value / 100; r.previousElementSibling.querySelector('b').textContent = r.value + '%'; pct(); return changed({ render: false }); }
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
