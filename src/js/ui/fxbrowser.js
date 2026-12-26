// 1.7.1 professional FX browser: categories (All, Vocal, Reverb, Delay, Modulation, Dynamics, Filter, Special, Genre
// presets, My FX, Favorites, Recent), search, sort, favorites, recently used, the My FX library with cover art, Create
// Custom FX, the AI tools (Luma AI assistant, AI Vocal Enhancer, Smart Auto-Mix) and the earlier preset libraries.
// Clicking any effect opens its full editor (live on the selected track); clicking a custom FX opens its own editor.
import { $, esc, toast, confirmDlg } from './dom.js';
import { app, track } from '../state.js';
import { EFFECTS, CHAIN_PRESETS, CHAIN_CATEGORIES, STYLE_GROUPS, importPresets, exportPresets } from '../model/effects-def.js';
import { GENRE_PRESETS } from '../model/genre-presets.js';
import { BROWSER_CATS, SORTS, browseEffects, browseCustom, toggleIn } from '../model/fx-library.js';
import { CUSTOM_CATEGORIES, importCustomFx, exportCustomFx, restoreCustom } from '../model/custom-fx.js';
import { ICON, typeIcon } from './fxicons.js';
import { openEffectEditor } from './fxeditor.js';
import { myFx, saveMyFx, coverFor, openCustomFxCreator, openCustomFxEditor } from './customfx.js';
import { applyPreset, applyStyle, applyUserPreset, previewChain, editUserPreset } from './fxpanel.js';

const st = { cat: 'all', q: '', sort: 'featured', mycat: '' };
const target = () => (app.project ? (track(app.selectedTrack) ? app.selectedTrack : 'master') : '');
const tName = () => { const t = track(app.selectedTrack); return t ? t.name : app.project ? 'the master bus' : ''; };
const shareOrDownload = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };

export function mountFxBrowser(el) {
  const favs = app.settings.favorites || [], recent = (app.settings.recentFx || []).filter(id => EFFECTS[id]);
  const list = myFx(), mine = browseCustom(list, { q: st.q, category: st.mycat, sort: st.sort });
  const cards = ['myfx', 'genre'].includes(st.cat) ? [] : browseEffects({ cat: st.cat, q: st.q, sort: st.sort, favorites: favs, recent });
  const coverCard = c => `<div class="fxb-cover" data-cfx="${esc(c.id)}"><button type="button" class="fxb-cimg" data-copen="${esc(c.id)}" aria-label="Open ${esc(c.name)}"><img alt="" loading="lazy" src="${esc(coverFor(c))}">${c.favorite ? `<i class="fxb-fav">${ICON.heart}</i>` : ''}</button><b>${esc(c.name)}</b><small>${esc(c.category)}</small></div>`;
  const fxCard = x => `<div class="fxb-card" data-type="${x.type}"><button type="button" class="fxb-open" data-fx="${x.type}" aria-label="Open ${esc(x.name)} settings"><span class="fxb-ic">${typeIcon(x.type)}</span><span class="fxb-txt"><b>${esc(x.name)}</b><small>${esc(x.desc)}</small></span><span class="fxb-go">${ICON.chevron}</span></button><button type="button" class="fxb-star ${x.fav ? 'on' : ''}" data-star="${x.type}" aria-label="${x.fav ? 'Remove from' : 'Add to'} favorites" aria-pressed="${x.fav}">${ICON.star}</button></div>`;
  const ql = st.q.toLowerCase(), match = s => !ql || s.toLowerCase().includes(ql);
  const trash = app.settings.customFxTrash || [], ups = app.settings.userPresets || [];
  el.innerHTML = `<div class="fxb">
    <header class="fxb-head"><span class="fxb-logo">${ICON.eq}</span><h1>Effects <span class="muted">— FX</span></h1>
      <label class="fxb-search">${ICON.search}<input placeholder="Search FX…" value="${esc(st.q)}" data-q aria-label="Search effects"></label>
      <label class="fxb-sort"><span class="sr">Sort</span><select class="field sm" data-sort aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}" ${st.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></header>
    <nav class="fxb-cats" aria-label="Categories">${BROWSER_CATS.map(([v, l]) => `<button type="button" class="chip ${st.cat === v ? 'on' : ''}" data-cat="${v}">${esc(l)}</button>`).join('')}</nav>
    <p class="small muted fxb-target">${app.project ? `Effects open on <b>${esc(tName())}</b> so you hear them live — tap Apply to keep them. Pick another track in the Studio to change the target.` : 'Open a project to hear effects live and apply them. You can still create and edit Custom FX.'}</p>
    ${st.cat === 'all' && !st.q ? `<div class="fxb-ai">
      <button type="button" class="fxb-tool" data-ai>${ICON.wand}<span><b>Luma AI Vocal Assistant</b><small>Ask for a sound — it builds a real, editable FX chain</small></span></button>
      <button type="button" class="fxb-tool" data-enh>${ICON.vocal}<span><b>AI Vocal Enhancer</b><small>Light · Studio · Advanced, with A/B against the original</small></span></button>
      <button type="button" class="fxb-tool" data-automix>${ICON.mix}<span><b>Smart Auto-Mix</b><small>Balance vocals and beat, then save a new version</small></span></button></div>` : ''}
    ${['all', 'myfx'].includes(st.cat) ? `<section class="fxb-sec"><div class="sec-head"><h2>My FX</h2>${st.cat === 'all' && list.length ? `<button type="button" class="link" data-cat="myfx">See all</button>` : ''}</div>
      ${st.cat === 'myfx' ? `<div class="chips">${['', ...CUSTOM_CATEGORIES.filter(c => list.some(x => x.category === c))].map(c => `<button type="button" class="chip sm ${st.mycat === c ? 'on' : ''}" data-mycat="${esc(c)}">${esc(c || 'All categories')}</button>`).join('')}</div>` : ''}
      <div class="fxb-covers ${st.cat === 'myfx' ? 'grid' : ''}">${(st.cat === 'all' ? mine.slice(0, 8) : mine).map(coverCard).join('')}<button type="button" class="fxb-cover fxb-new" data-cnew><span class="fxb-cimg">${ICON.plus}</span><b>Create Custom FX</b><small>Artwork, name, chain</small></button></div>
      ${st.cat === 'myfx' ? `<div class="row-gap fxb-io"><label class="btn ghost sm">${ICON.upload}<span>Import</span><input type="file" accept=".json,application/json" hidden data-cimport></label><button type="button" class="btn ghost sm" data-cexport ${list.length ? '' : 'disabled'}>${ICON.download}<span>Export all</span></button><span class="small muted">${list.length} saved · unlimited (device storage)${app.settings.customFxSyncedAt ? ' · synced to your account' : ''}</span></div>
        ${trash.length ? `<details class="fxb-trash"><summary>Recently deleted (${trash.length})</summary>${trash.map(c => `<div class="row-gap"><span>${esc(c.name)}</span><button type="button" class="btn ghost sm" data-restore="${esc(c.id)}">${ICON.reset}<span>Restore</span></button></div>`).join('')}</details>` : ''}
        <h3 class="small muted">My chain presets</h3>${ups.filter(u => match(u.name)).length ? `<div class="fxb-list">${ups.filter(u => match(u.name)).map(u => `<div class="fxb-row"><button type="button" class="fxb-open" data-upreset="${esc(u.name)}"><span class="fxb-txt"><b>${esc(u.name)}</b><small>${esc(u.chain.map(([t]) => EFFECTS[t]?.name || t).join(' → '))}</small></span></button><button type="button" class="icon-btn sm" data-preview="user:${esc(u.name)}" aria-label="Preview">${ICON.play}</button><button type="button" class="icon-btn sm" data-upedit="${esc(u.name)}" aria-label="Edit">${ICON.edit}</button></div>`).join('')}</div>` : '<p class="small muted">Save a track’s chain with “Save as preset” in its effects.</p>'}
        <div class="row-gap"><label class="btn ghost sm">${ICON.upload}<span>Import presets</span><input type="file" accept=".json,application/json" hidden data-pimport></label><button type="button" class="btn ghost sm" data-pexport ${ups.length ? '' : 'disabled'}>${ICON.download}<span>Export presets</span></button></div>` : ''}
    </section>` : ''}
    ${st.cat === 'all' && !st.q ? `<button type="button" class="fxb-builder" data-cnew><span class="fxb-ic">${ICON.wand}</span><span class="fxb-txt"><b>Custom FX</b><small>Build your own effect chain</small></span><span class="btn ghost sm">Open Builder ${ICON.chevron}</span></button>` : ''}
    ${st.cat === 'genre' ? `<section class="fxb-sec">${Object.entries(GENRE_PRESETS).map(([g, ps]) => { const l = ps.filter(p => match(p.name + ' ' + g + ' ' + p.desc)); return l.length ? `<h2>${esc(g)}</h2><div class="fxb-grid">${l.map(p => `<div class="fxb-card preset"><button type="button" class="fxb-open" data-preset="${esc(p.presetName)}"><span class="fxb-ic">${ICON.vocal}</span><span class="fxb-txt"><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></span></button><button type="button" class="fxb-star" data-preview="preset:${esc(p.presetName)}" aria-label="Preview ${esc(p.name)}">${ICON.play}</button></div>`).join('')}</div>` : ''; }).join('')}
      <h2>Vocal styles</h2><div class="fxb-grid">${STYLE_GROUPS.flatMap(g => g.styles).filter(x => match(x.name + ' ' + x.desc)).map(x => `<div class="fxb-card preset"><button type="button" class="fxb-open" data-style="${esc(x.name)}"><span class="fxb-ic">${ICON.tune}</span><span class="fxb-txt"><b>${esc(x.name)}</b><small>${esc(x.desc)}</small></span></button><button type="button" class="fxb-star" data-preview="style:${esc(x.name)}" aria-label="Preview">${ICON.play}</button></div>`).join('')}</div>
      <h2>More chain presets</h2>${Object.entries(CHAIN_CATEGORIES).filter(([c]) => !c.startsWith('Genre')).map(([cat, names]) => { const l = names.filter(n => match(n + ' ' + cat)); return l.length ? `<h3 class="small muted">${esc(cat)}</h3><div class="fxb-grid">${l.map(n => `<div class="fxb-card preset"><button type="button" class="fxb-open" data-preset="${esc(n)}"><span class="fxb-txt"><b>${esc(n)}</b><small>${esc(CHAIN_PRESETS[n].map(([t]) => EFFECTS[t]?.name || t).join(' → '))}</small></span></button><button type="button" class="fxb-star" data-preview="preset:${esc(n)}" aria-label="Preview">${ICON.play}</button></div>`).join('')}</div>` : ''; }).join('')}</section>` : ''}
    ${cards.length ? `<section class="fxb-sec">${st.cat === 'all' ? '<h2>All Effects</h2>' : ''}<div class="fxb-grid">${cards.map(fxCard).join('')}</div></section>` : (!['myfx', 'genre'].includes(st.cat) ? `<p class="muted fxb-empty">${st.cat === 'favorites' ? 'No favorites yet — tap the star on any effect.' : st.cat === 'recent' ? 'Effects you use appear here.' : 'No effects match.'}</p>` : '')}
  </div>`;
  const rerender = () => { const y = document.scrollingElement?.scrollTop; mountFxBrowser(el); if (document.scrollingElement) document.scrollingElement.scrollTop = y; };
  el.oninput = e => { if (e.target.dataset.q === undefined) return; st.q = e.target.value; const pos = e.target.selectionStart; mountFxBrowser(el); const n = $('[data-q]', el); n.focus(); n.setSelectionRange(pos, pos); };
  el.onchange = async e => {
    const d = e.target.dataset;
    if (d.sort !== undefined) { st.sort = e.target.value; return rerender(); }
    const f = e.target.files?.[0]; if (!f) return; e.target.value = '';
    try {
      if (d.cimport !== undefined) { const add = importCustomFx(await f.text(), myFx()); if (!add.length) return toast('No usable custom effects in that file'); saveMyFx([...add, ...myFx()]); toast(`Imported ${add.length} custom FX`); }
      if (d.pimport !== undefined) { const add = importPresets(await f.text(), app.settings.userPresets || []); if (!add.length) return toast('No usable presets in that file'); app.saveSettings({ userPresets: [...add, ...(app.settings.userPresets || [])] }); toast(`Imported ${add.length} preset${add.length > 1 ? 's' : ''}`); }
    } catch (err) { toast(err.message || 'Could not read that file'); }
    rerender();
  };
  el.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.cat) { st.cat = d.cat; return rerender(); }
    if (d.mycat !== undefined) { st.mycat = d.mycat; return rerender(); }
    if (d.star) { app.saveSettings({ favorites: toggleIn(app.settings.favorites || [], d.star) }); return rerender(); }
    if (d.fx) return openEffectEditor({ fx: { type: d.fx }, mode: app.project ? 'add' : 'slot', targetId: target(), applyLabel: app.project ? 'Apply' : 'Close', onClose: rerender });
    if (d.cnew !== undefined) return openCustomFxCreator({ onSaved: rerender });
    if (d.copen) return openCustomFxEditor(d.copen, { onChange: rerender });
    if (d.restore) { const r = restoreCustom(myFx(), app.settings.customFxTrash || [], d.restore); app.saveSettings({ customFxTrash: r.trash }); saveMyFx(r.list); toast('Restored'); return rerender(); }
    if (d.cexport !== undefined) return shareOrDownload(new Blob([JSON.stringify(exportCustomFx(myFx()), null, 2)], { type: 'application/json' }), 'LumaLab My FX.json');
    if (d.pexport !== undefined) return shareOrDownload(new Blob([JSON.stringify(exportPresets(app.settings.userPresets || []), null, 2)], { type: 'application/json' }), 'LumaLab presets.json');
    if (d.upedit) return editUserPreset(d.upedit, rerender);
    if (d.ai !== undefined || d.enh !== undefined || d.automix !== undefined) {
      if (!app.project) return toast('Open or create a project first');
      if (d.ai !== undefined) { if (!track(app.selectedTrack)) return toast('Select a vocal track in the Studio first'); return import('./fxai.js').then(m => m.openFxAI(app.selectedTrack)); }
      if (d.enh !== undefined) return import('./enhancer.js').then(m => m.openEnhancer(app.selectedTrack));
      return import('./automix.js').then(m => m.openAutoMix());
    }
    if (!app.project) return toast('Open or create a project first');
    const tg = target();
    if (d.preview) { const [kind, ...rest] = d.preview.split(':'); if (kind === 'style' && tg === 'master') return toast('Select a vocal track in the Studio first'); return previewChain(tg, kind, rest.join(':')); }
    if (d.preset) { applyPreset(tg, d.preset); return rerender(); }
    if (d.style) { if (tg === 'master') return toast('Select a vocal track in the Studio first'); applyStyle(tg, d.style); return rerender(); }
    if (d.upreset) { applyUserPreset(tg, d.upreset); return rerender(); }
  };
}
export const browserState = st;
