// Home, Projects, Effects browser, Mastering and Settings screens.
import { $, $$, esc, icon, toast, sheet, prompt, confirmDlg, fmtDate, fmtTime, fmtDb, pickFiles } from './dom.js';
import { app, openProject, newProject, saveProject, commit, changed, track, restoreVersion, engineOpts } from '../state.js';
import { store, audioRecord } from '../store/db.js';
import { engine } from '../audio/engine.js';
import { createProject, createTrack, projectDuration, audioIdsOf, uid, addPatternClip, addAudioClip } from '../model/project.js';
import { EFFECTS, FX_CATEGORIES, CHAIN_PRESETS, AUTOTUNE_PRESETS, STYLE_GROUPS, CHAIN_CATEGORIES, exportPresets, importPresets } from '../model/effects-def.js';
import { MASTERING_PRESETS, LUFS_TARGETS, MASTER_QUICK } from '../model/mastering-def.js';
import { addEffect, applyPreset, applyStyle, applyUserPreset, previewChain, editUserPreset, addCustom } from './fxpanel.js';
import { exportCustomFx, importCustomFx } from '../model/custom-fx.js';
import { engine as engine181 } from '../audio/engine.js';
import { estimateNow } from '../audio/latency.js';
import { latencyBoxHtml, bindLatencyBox } from './latencybox.js';
// 1.8.1: the studio module (and its effect editors) loads when the studio opens — not with Home
const importAudioFile = (...a) => import('./studio.js').then(m => m.importAudioFile(...a));
const autoLatencyMs = () => estimateNow(); // 1.8.5: base + output + input latency (+ Android's figure / Bluetooth)
import { MEDIA_ACCEPT } from '../model/media.js';
import { renderMix, master, encode, suggestMastering, autoMeasureMastering } from '../audio/render.js';
import { shareOrDownload, isNative, micPermission, requestMic, openAppSettings, nativeInputs, nativeAudioInfo } from '../audio/native.js';
import { Recorder, recoverableTakes } from '../audio/recorder.js';
import { applyTheme, VERSION } from '../theme.js';
import { t, LANGS } from '../i18n.js';
import { LIB_TOP, LIB_GRID, libAgo } from '../model/library.js';
import { mountFxBrowser } from './fxbrowser.js';
import { masterControlsHtml, wireMasterControls, startMeters } from './masterpro.js';
import { bandSpectrum, fitMatchEq, normMatch, MATCH_BANDS, MATCH_MAX_GAIN } from '../dsp/matcheq.js';
import { ACCENT_PRESETS, THEMES, normHex } from '../model/appearance.js';

const go = v => app.emit('navigate', v);

/* ---------------- Home ---------------- */
export async function mountHome(el) {
  const projects = await store.listProjects();
  const rec = await store.listRecovery();
  const recoverable = rec.filter(r => { const p = projects.find(x => x.id === r.id); return !p || r.time > p.updated + 1000; });
  const takes = await recoverableTakes().catch(() => []); // 1.6.5: recordings interrupted before they were saved
  el.innerHTML = `<div class="home">
    <header class="home-top"><span class="home-hello">Studio</span><span class="spacer"></span>
      <button class="icon-btn" data-goto="people" aria-label="Search people">${icon('search')}</button><button class="icon-btn badge-host" data-goto="inbox" aria-label="Notifications">${icon('bell')}<i class="badge" data-badge="inbox" hidden></i></button><button class="icon-btn" data-goto="account" aria-label="Account">${icon('user')}</button><button class="icon-btn" data-goto="settings" aria-label="Settings">${icon('settings')}</button></header>
    <section class="hero glass">
      <img class="hero-logo" src="icons/hero-264.webp" srcset="icons/hero-264.webp 2x, icons/hero-396.webp 3x" width="132" height="132" alt="LumaLab" decoding="async" fetchpriority="high">
      <div class="hero-txt"><h1 class="brand">LumaLab <span>Studio</span></h1>
      <p class="tagline">RECORD. MIX. MASTER.</p>
      <p class="muted">${t('Your voice deserves a studio.')}</p></div>
    </section>
    ${recoverable.map(r => `<div class="banner glass warn"><div><b>Unsaved changes found</b><small>“${esc(r.project.name)}” · ${fmtDate(r.time)} — LumaLab closed before saving.</small></div><button class="btn primary sm" data-recover="${r.id}">Recover</button><button class="btn ghost sm" data-discard="${r.id}">Discard</button></div>`).join('')}
    ${takes.map(t => `<div class="banner glass warn"><div><b>Unfinished recording found</b><small>${t.seconds.toFixed(1)} s${t.meta.projectName ? ` in “${esc(t.meta.projectName)}”` : ''} · ${fmtDate(t.time)} — the recording was interrupted before it was saved.</small></div><button class="btn primary sm" data-take="${t.take}">Recover</button><button class="btn ghost sm" data-droptake="${t.take}">Discard</button></div>`).join('')}
    <section class="quick">
      <button class="qa glass" data-q="record"><span class="qa-ic rec">${icon('mic')}</span><b>${t('Record vocals')}</b><small>${t('New session, ready to record')}</small></button>
      <button class="qa glass" data-q="beat"><span class="qa-ic">${icon('drums')}</span><b>${t('Make a beat')}</b><small>${t('Drum machine + bass')}</small></button>
      <button class="qa glass" data-q="import"><span class="qa-ic">${icon('upload')}</span><b>${t('Import audio')}</b><small>${t('Start from a file')} · MP4/MOV/WebM too</small></button>
      <button class="qa glass" data-q="master"><span class="qa-ic">${icon('master')}</span><b>${t('Master a song')}</b><small>${t('Import & master a track')}</small></button>
    </section>
    <div data-homefeed></div>
    <button class="banner glass fx-link" data-goto="splitter">${icon('stems')}<div><b>Splitter</b><small>Separate the vocals and the music of any song — then sing over it or remix it</small></div>${icon('chevron')}</button>
    <button class="banner glass fx-link" data-stretch>${icon('stretch')}<div><b>Audio Stretch</b><small>Slow down or speed up any song or video without changing the pitch — or change the key — to learn it or practice</small></div>${icon('chevron')}</button>
    <button class="banner glass fx-link" data-goto="effects">${icon('fx')}<div><b>Effects & vocal presets</b><small>AutoPitch, reverbs, EQ, compressor and 20+ presets — preview them on your track</small></div>${icon('chevron')}</button>
    <section><div class="sec-head"><h2>${t('Recent projects')}</h2><button class="link" data-goto="projects">${t('See all')}</button></div>
      <div class="plist">${projects.slice(0, 5).map(projectCard).join('') || `<p class="muted">${t('Nothing yet — your sessions will appear here.')}</p>`}</div></section>
  </div>`;
  el.onclick = async e => {
    const b = e.target.closest('[data-q],[data-stretch],[data-open],[data-goto],[data-recover],[data-discard],[data-take],[data-droptake]'); if (!b || b.tagName === 'INPUT') return;
    // 1.7.6: Import audio / Master a song are real buttons; the file picker opens right inside the tap (before any await)
    if ('stretch' in b.dataset) return import('./stretch.js').then(m => m.openStretch()); // 1.8.5
    if (b.dataset.q === 'import') return importIntoNewProject(pickFiles({ accept: MEDIA_ACCEPT, multiple: true }));
    if (b.dataset.q === 'master') return masterASong(pickFiles({ accept: MEDIA_ACCEPT }));
    if (b.dataset.droptake) { if (await confirmDlg('Discard recording?', 'The unfinished recording is deleted.', { ok: 'Discard', danger: true })) { await store.clearTake(b.dataset.droptake); mountHome(el); } return; }
    if (b.dataset.take) { await recoverTake(takes.find(t => t.take === b.dataset.take)); return; }
    if (b.dataset.goto) return go(b.dataset.goto);
    if (b.dataset.open) { const p = await store.getProject(b.dataset.open); if (p) { await openProject(p); go('studio'); } return; }
    if (b.dataset.recover) { const r = await store.getRecovery(b.dataset.recover); await store.saveProject(r.project); await openProject(r.project); toast('Project recovered'); go('studio'); return; }
    if (b.dataset.discard) { await store.clearRecovery(b.dataset.discard); mountHome(el); return; }
    const q = b.dataset.q;
    if (q === 'record') { await newProject(); commit('Add track', p => createTrack(p, 'audio', 'Vocals')); go('studio'); toast('Tap ● to start recording'); }
    if (q === 'beat') return makeABeat({ bass: true });
  };
  // 1.6.9 Home music feed (published music; loads lazily, section by section)
  import('./feed.js').then(m => { const box = $('[data-homefeed]', el); if (box?.isConnected) m.mountHomeFeed(box); }).catch(err => console.warn('feed', err));
}

/** put a recovered take back: on its original track/project when it still exists, otherwise in a new project */
async function recoverTake(t) {
  if (!t) return;
  let p = t.meta.projectId && (await store.getProject(t.meta.projectId));
  if (p) await openProject(p); else { await newProject(`Recovered ${new Date(t.time).toLocaleDateString()}`); p = app.project; }
  const id = uid('aud');
  await store.putAudio(audioRecord(id, `Recovered take ${new Date(t.time).toLocaleTimeString()}`, t.sampleRate, t.channels));
  commit('Recover take', pr => {
    let tr = pr.tracks.find(x => x.id === t.meta.trackId) || createTrack(pr, 'audio', 'Recovered take');
    addAudioClip(pr, tr.id, id, t.meta.timelineStart || 0, t.channels[0].length / t.sampleRate, 'Recovered take');
  });
  await saveProject({ quiet: true }); await store.clearTake(t.take);
  toast(`Recovered ${t.seconds.toFixed(1)} s`); go('studio');
}

const projectCard = p => `<button class="pcard glass" data-open="${p.id}"><span class="pcard-art" style="--c:${p.tracks[0]?.color || 'var(--accent)'}">${icon('studio')}</span>
  <span class="pcard-meta"><b>${esc(p.name)}</b><small>${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'} · ${fmtTime(projectDuration(p), false)} · ${fmtDate(p.updated)}${p.folder ? ' · ' + esc(p.folder) : ''}</small></span>${icon('chevron')}</button>`;

/** 1.7.6: import audio / video files into a NEW project (the picker was opened by the caller, inside the tap) */
export async function importIntoNewProject(filesP) {
  const fs = await filesP; if (!fs.length) return false;
  await newProject(fs[0].name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Import'); go('studio');
  for (const f of fs) await importAudioFile(f, { newTrack: true });
  return true;
}
/** 1.7.6 "Master a song": pick the mix → new project with it → the Mastering sheet opens over the studio */
export async function masterASong(filesP) {
  const fs = await filesP; if (!fs.length) return false;
  await newProject(`${fs[0].name.replace(/\.[^.]+$/, '').slice(0, 50) || 'Song'} (master)`); go('studio');
  await importAudioFile(fs[0], { newTrack: true });
  if (!app.project?.clips.some(c => c.kind === 'audio')) return false; // the import failed (it already said why)
  const { masteringSheet } = await import('./projectflow.js');
  masteringSheet();
  return true;
}
/** 1.7.6 "Make a beat": a drum track and the Beat Maker open on it (not whichever panel was used last) */
export async function makeABeat({ bass = false } = {}) {
  await newProject('Beat');
  commit('Add drums', p => { const d = createTrack(p, 'drums', 'Drums'); addPatternClip(p, d.id, 'drums', 0); if (bass) { const b2 = createTrack(p, 'bass', 'Bass'); addPatternClip(p, b2.id, 'notes', 0); } app.selectedTrack = d.id; });
  go('studio');
  const { openBeatMaker } = await import('./studio.js'); openBeatMaker();
}

/** the red (+) Create button in the middle of the bottom bar: start something new, or publish what you made */
export function openCreateSheet() {
  const s = sheet(`<div class="create-main">
    <button class="cm-big" data-c="audio"><span class="nt-ic" style="--c:var(--accent)">${icon('mic')}</span><b>${t('Record')}</b><small>${t('New vocal session')}</small></button>
    <button class="cm-big" data-c="beat"><span class="nt-ic" style="--c:#ffb020">${icon('drums')}</span><b>${t('Make a beat')}</b><small>${t('Drum machine + bass')}</small></button>
    <button class="cm-big" data-c="import"><span class="nt-ic" style="--c:#8b5cff">${icon('importAudio')}</span><b>${t('Import audio')}</b><small>${t('Audio or video sound')}</small></button>
    <button class="cm-big" data-c="splitter"><span class="nt-ic" style="--c:#22c3e6">${icon('stems')}</span><b>${t('Splitter')}</b><small>${t('Vocals / instrumental')}</small></button>
  </div>
  <button class="cm-publish" data-c="publish"><span class="nt-ic" style="--c:var(--accent)">${icon('master')}</span><span><b>${t('Publish music')}</b><small>${t('Release a Studio project as a single, EP or album')}</small></span>${icon('chevron')}</button>
  <h3 class="muted small">${t('More')}</h3>
  <div class="newtrack create">
    <button class="nt" data-c="synth"><span class="nt-ic" style="--c:#2bd98f">${icon('keys')}</span><b>Virtual Instruments</b><small>Synths, keys and the on-screen/MIDI keyboard</small></button>
    <button class="nt" data-c="bass"><span class="nt-ic" style="--c:#3d8bff">${icon('bass')}</span><b>Bass</b><small>Sub, 808 and acid bass</small></button>
    <button class="nt" data-c="stretch"><span class="nt-ic" style="--c:#7C6CFF">${icon('stretch')}</span><b>Audio Stretch</b><small>Change speed or key of any song</small></button>
    <button class="nt" data-c="master"><span class="nt-ic" style="--c:#ff5cc8">${icon('master')}</span><b>Master a song</b><small>Import a mix and master it</small></button>
  </div>${app.project ? `<p class="small muted">Record, beat and import start a <b>new project</b>. To add a track to “${esc(app.project.name)}”, use <b>+</b> in the Studio.</p>` : ''}`, { title: t('Create'), cls: 'create-sheet' });
  s.body.onclick = async e => {
    const b = e.target.closest('[data-c]'); if (!b) return; const c = b.dataset.c;
    if (c === 'import') { const fp = pickFiles({ accept: MEDIA_ACCEPT, multiple: true }); s.close(); return importIntoNewProject(fp); } // picker first: it must open inside the tap
    if (c === 'master') { const fp = pickFiles({ accept: MEDIA_ACCEPT }); s.close(); return masterASong(fp); }
    s.close();
    if (c === 'audio') { await newProject(); commit('Add track', p => createTrack(p, 'audio', 'Vocals')); go('studio'); toast('Tap ● to start recording'); }
    if (c === 'beat') return makeABeat();
    if (c === 'synth' || c === 'bass') { await newProject(c === 'synth' ? 'Keys' : 'Bassline'); commit('Add track', p => { const tr = createTrack(p, c); addPatternClip(p, tr.id, 'notes', 0); }); go('studio'); }
    if (c === 'splitter') go('splitter');
    if (c === 'stretch') import('./stretch.js').then(m => m.openStretch());
    if (c === 'publish') import('./publish.js').then(m => m.openPublish());
  };
  // importing audio/video INTO a new Studio project is a creation tool (to sing over, remix or master) — it can never be
  // published as-is: only a Studio render of a project can (see ui/publish.js)
}

/* ---------------- Projects (library) ---------------- */
// 1.7.9 Library in the manner of the reference: a big "Library" title with search, import and your avatar; underline
// tabs (Projects · Singles · Albums · EPs · Collaborations); under Projects a grid of shortcut buttons (My Projects ·
// Collaborations · Recent · Liked Music · Drafts · Invitations · Archived); an "All ▾ · Updated" filter bar with sort
// and a white "+ New" pill; then project rows with a cover, the name with a lock (private), "You · 23h ago", a
// Studio button and ⋮. Tapping a row opens the Project page (current version, versions, collaborators, Studio).
// Tabs kept from 1.6.9: My Studio Projects · Published Singles · My Albums · My EPs · Draft Releases · Collaborations · Liked Music (+ Invitations · Recent · Archived)
const LIB_TABS = [['mine', 'My Studio Projects'], ['singles', 'Published Singles'], ['albums', 'My Albums'], ['eps', 'My EPs'], ['drafts', 'Draft Releases'], ['shared', 'Collaborations'], ['liked', 'Liked Music'], ['invites', 'Invitations'], ['recent', 'Recent'], ['archived', 'Archived']];
const PROJECT_SECTION = new Set(['mine', 'recent', 'archived', 'drafts', 'liked', 'invites']);
const RELEASE_TABS = new Set(['singles', 'albums', 'eps', 'drafts', 'liked']);
const LOCK = '<svg class="lib-lock" viewBox="0 0 24 24" width="14" height="14" aria-label="Private" role="img"><rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>';
const libCover = p => {
  const color = p.tracks?.find(t => (p.clips || []).some(c => c.trackId === t.id))?.color || p.tracks?.[0]?.color || 'var(--accent)';
  return p.cover ? `<span class="lib-cover"><img src="${esc(p.cover)}" alt="" loading="lazy"></span>` : `<span class="lib-cover gen" style="--c:${esc(color)}">${icon('waveBars')}</span>`;
};
const libRow = p => `<div class="prow lib-row ${app.project?.id === p.id ? 'current' : ''}">
  <button class="lib-open" data-page="${p.id}" aria-label="Open the project page of ${esc(p.name)}">${libCover(p)}<span class="lib-meta"><b><span class="lib-name">${esc(p.name)}</span>${p.cloud?.owner ? '' : LOCK}</b><small>${p.cloud?.owner && p.cloud?.role && p.cloud.role !== 'owner' ? esc(p.cloud.ownerName || 'Shared') : 'You'} · ${esc(libAgo(p.updated))}${p.folder ? ' · ' + esc(p.folder) : ''}</small></span></button>
  <button class="icon-btn lib-studio" data-open="${p.id}" aria-label="Open ${esc(p.name)} in the Studio" title="Open in Studio">${icon('studio')}</button>
  <button class="icon-btn" data-menu="${p.id}" aria-label="Project actions">${icon('more')}</button></div>`;
export async function mountProjects(el) {
  const projects = await store.listProjects();
  const tab = el.dataset.tab || 'mine', q = (el.dataset.q || '').toLowerCase(), sort = el.dataset.sort || 'updated';
  const folders = [...new Set(projects.filter(p => !p.archived).map(p => p.folder || ''))].sort();
  let filter = el.dataset.filter ?? 'all';
  const recentIds = (() => { try { return JSON.parse(localStorage.getItem('lumalab.recent') || '[]'); } catch { return []; } })();
  let list = projects.filter(p => (tab === 'archived' ? !!p.archived : !p.archived));
  if (tab === 'mine') list = list.filter(p => filter === 'all' || (p.folder || '') === filter);
  if (tab === 'recent') list = recentIds.map(r => list.find(p => p.id === r.id)).filter(Boolean).slice(0, 12);
  if (q) list = list.filter(p => p.name.toLowerCase().includes(q) || (p.folder || '').toLowerCase().includes(q));
  if (tab !== 'recent') list.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : sort === 'created' ? (a, b) => (b.created || 0) - (a.created || 0) : (a, b) => (b.updated || 0) - (a.updated || 0));
  const local = tab === 'mine' || tab === 'recent' || tab === 'archived';
  const topOn = k => (k === 'mine' ? PROJECT_SECTION.has(tab) : k === tab);
  const searching = el.dataset.searching === '1' || !!q;
  const sortLabel = { updated: 'Updated', created: 'Newest', name: 'Name' }[sort];
  const title = (LIB_TABS.find(([k]) => k === tab) || [, ''])[1];
  el.innerHTML = `<div class="projects lib2">
    <header class="lib-head"><h1>Library</h1><span class="spacer"></span>
      <button class="icon-btn" data-search aria-label="Search projects" aria-pressed="${searching}">${icon('search')}</button>
      <label class="icon-btn" title="Import a .lumalab project" aria-label="Import a project">${icon('upload')}<input type="file" accept=".lumalab,application/json" hidden data-import></label>
      <button class="lib-avatar" data-goto="account" aria-label="Your profile">${icon('user')}</button></header>
    ${searching ? `<label class="searchbar sm lib-search">${icon('search')}<input class="field" type="search" data-q placeholder="Search projects" value="${esc(el.dataset.q || '')}"></label>` : ''}
    <nav class="lib-top lib-tabs" role="tablist">${LIB_TOP.map(([k, l]) => `<button class="${topOn(k) ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${topOn(k)}">${t(l)}</button>`).join('')}</nav>
    ${PROJECT_SECTION.has(tab) ? `<div class="lib-grid">${LIB_GRID.map(([k, ic, l]) => `<button class="lib-g ${k === tab ? 'on' : ''}" data-tab="${k}">${icon(ic)}<span>${t(l)}</span>${k === 'invites' ? '<i class="badge" data-badge="inbox" hidden></i>' : ''}</button>`).join('')}</div>` : ''}
    <div class="lib-bar">${tab === 'mine' ? `<button class="lib-filter" data-filtermenu aria-haspopup="menu">${esc(filter === 'all' ? 'All' : filter || 'No folder')} ${icon('chevDown')}</button>` : `<b class="lib-sec">${esc(t(title))}</b>`}
      ${local ? `<span class="lib-upd"><i></i>${esc(sortLabel)}</span>` : ''}<span class="spacer"></span>
      ${local && tab !== 'recent' ? `<button class="icon-btn" data-sortmenu aria-label="Sort: ${esc(sortLabel)}" aria-haspopup="menu">${icon('sliders')}</button>` : ''}
      <button class="lib-new" data-new>${icon('plus')}<span>New</span></button></div>
    <div class="plist lib-list" data-list>${local ? list.map(libRow).join('') || `<p class="muted pad">${q ? 'No projects match your search.' : tab === 'archived' ? 'Nothing archived. Archive a project from its ⋮ menu to tuck it away without deleting it.' : tab === 'recent' ? 'Projects you open show up here.' : 'No projects yet. Tap + New to start one.'}</p>` : '<p class="muted small">Loading…</p>'}</div>
    ${local ? '<p class="small muted lib-note">Projects are stored privately on this device and survive restarts. Export one as a .lumalab file from its ⋮ menu to back it up.</p>' : ''}
  </div>`;
  if (RELEASE_TABS.has(tab)) import('./feed.js').then(m => m.renderLibraryReleases($('[data-list]', el), tab)).catch(e => { $('[data-list]', el).innerHTML = `<p class="warn small">${esc(e.message)}</p>`; });
  else if (!local) import('./social.js').then(async m => {
    const box = $('[data-list]', el);
    if (tab !== 'shared') return m.renderInvitationsTab(box);
    await m.renderSharedTab(box); // shared Studio projects, then the releases that came out of collaborations
    if (!cloudOn()) return;
    const rel = document.createElement('div'); rel.className = 'rel-grid'; box.after(Object.assign(document.createElement('h3'), { textContent: 'Collaboration releases' }), rel);
    (await import('./feed.js')).renderLibraryReleases(rel, 'shared');
  }).catch(e => { $('[data-list]', el).innerHTML = `<p class="warn small">${esc(e.message)}</p>`; });
  if (window.__lumalabSocial) import('./social.js').then(m => m.updateBadge()).catch(() => { });
  const qi = $('[data-q]', el);
  if (qi) { if (el.dataset.searching === '1' && !el.dataset.q) setTimeout(() => qi.focus(), 30); let tm = 0; qi.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { el.dataset.q = qi.value; mountProjects(el).then(() => { const n = $('[data-q]', el); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 250); }; }
  el.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tab) { el.dataset.tab = b.dataset.tab; return mountProjects(el); }
    if (b.dataset.search !== undefined) { const on = !(el.dataset.searching === '1' || el.dataset.q); el.dataset.searching = on ? '1' : ''; if (!on) el.dataset.q = ''; return mountProjects(el); }
    if (b.dataset.goto) return go(b.dataset.goto);
    if (b.dataset.new !== undefined) { const n = await prompt('New project', '', { placeholder: 'Project name', ok: 'Create' }); if (n) { await newProject(n); go('studio'); } return; }
    if (b.dataset.filtermenu !== undefined) { const { menu } = await import('./dom.js'); return menu(b, ['all', ...folders].map(f => ({ label: f === 'all' ? 'All projects' : f || 'No folder', icon: f === filter ? 'check' : 'folder', action: () => { el.dataset.filter = f; mountProjects(el); } }))); }
    if (b.dataset.sortmenu !== undefined) { const { menu } = await import('./dom.js'); return menu(b, [['updated', 'Last updated'], ['created', 'Newest'], ['name', 'Name (A–Z)']].map(([k, l]) => ({ label: l, icon: k === sort ? 'check' : 'sliders', action: () => { el.dataset.sort = k; mountProjects(el); } }))); }
    if (b.dataset.filter !== undefined) { el.dataset.filter = b.dataset.filter; return mountProjects(el); }
    if (b.dataset.page) { const id = b.dataset.page; if (app.project?.id === id && app.dirty) await saveProject({ quiet: true }); return (await import('./projectflow.js')).openProjectPage(id); }
    if (b.dataset.open) { const p = await store.getProject(b.dataset.open); await openProject(p); go('studio'); return; }
    if (b.dataset.menu) return projectMenu(b, b.dataset.menu, el);
  };
  $('[data-import]', el).onchange = async e => { const f = e.target.files[0]; if (f) { await importProjectFile(f); mountProjects(el); } };
}
const cloudOn = () => !!(window.LUMALAB_CONFIG?.SUPABASE_URL || window.LUMALAB_TEST_CLOUD);

async function projectMenu(anchor, id, el) {
  const { menu } = await import('./dom.js');
  const p = await store.getProject(id);
  const isOpen = app.project?.id === id;
  menu(anchor, [
    { label: 'Open', icon: 'studio', action: async () => { await openProject(p); go('studio'); } },
    { label: 'Rename', icon: 'edit', action: async () => { const n = await prompt('Rename project', p.name); if (!n) return; if (isOpen) { app.project.name = n; await saveProject(); } else { p.name = n; await store.saveProject(p); } mountProjects(el); } },
    { label: 'Move to folder', icon: 'folder', action: async () => { const n = await prompt('Folder name (empty = none)', p.folder || '', { ok: 'Move' }); const v = n ?? ''; if (isOpen) { app.project.folder = v; await saveProject(); } else { p.folder = v; await store.saveProject(p); } mountProjects(el); } },
    { label: 'Duplicate', icon: 'copy', action: async () => { const src = isOpen ? app.project : p; const d = { ...structuredClone(src), id: uid('prj'), name: src.name + ' copy', created: Date.now() }; await store.saveProject(d); toast('Project duplicated'); mountProjects(el); } },
    { label: 'Project page', icon: 'folder', action: async () => { if (isOpen && app.dirty) await saveProject({ quiet: true }); (await import('./projectflow.js')).openProjectPage(id); } },
    { label: 'Version history', icon: 'history', action: () => versionSheet(id, el) },
    { label: 'Publish music', icon: 'master', action: async () => { if (isOpen && app.dirty) await saveProject({ quiet: true }); (await import('./publish.js')).openPublish({ projectId: id }); } },
    { label: 'Invite collaborators', icon: 'userPlus', action: async () => { const { inviteSheet } = await import('./social.js'); if (isOpen) await saveProject({ quiet: true }); inviteSheet(isOpen ? app.project : p); } },
    ...(p.cloud?.owner ? [{ label: 'Project chat', icon: 'chat', action: async () => (await import('./social.js')).chatSheet(isOpen ? app.project : p) }] : []),
    { label: 'Share / export .lumalab', icon: 'share', action: () => exportProjectFile(isOpen ? app.project : p) },
    { label: p.archived ? 'Unarchive' : 'Archive', icon: 'archive', action: async () => { const v = !p.archived; if (isOpen) { app.project.archived = v; await saveProject({ quiet: true }); } else { p.archived = v; await store.saveProject(p); } toast(v ? 'Archived — find it in the Archived tab' : 'Moved back to My Projects'); mountProjects(el); } },
    { label: 'Delete', icon: 'trash', danger: true, action: async () => { if (!(await confirmDlg('Delete project?', `“${p.name}” and its recordings will be permanently deleted from this device.`, { ok: 'Delete', danger: true }))) return; if (isOpen) { engine.stop(); app.project = null; } await store.deleteProject(id); await store.clearRecovery(id); await store.garbageCollect(); toast('Project deleted'); mountProjects(el); } },
  ]);
}

export async function versionSheet(id, el) {
  if (app.project?.id === id && app.dirty) await saveProject({ quiet: true });
  const list = await store.listVersions(id);
  const s = sheet(`<div class="versions">${list.length ? list.map(v => `<div class="vrow glass"><div><b>${fmtDate(v.time)}</b><small class="muted">${esc(v.reason === 'manual' ? 'Saved' : v.reason === 'auto' ? 'Auto-save' : v.reason)} · ${v.tracks} track${v.tracks === 1 ? '' : 's'} · ${v.clips} clip${v.clips === 1 ? '' : 's'}</small></div>
      <button class="btn ghost sm" data-copy="${esc(v.vid)}">Open as copy</button><button class="btn primary sm" data-restore="${esc(v.vid)}">Restore</button></div>`).join('') : '<p class="muted pad">No earlier versions yet. LumaLab keeps a version each time you save and every 5 minutes of auto-save (up to 30).</p>'}</div>`, { title: 'Version history' });
  s.body.onclick = async e => {
    const r = e.target.closest('[data-restore]'), c = e.target.closest('[data-copy]'); if (!r && !c) return;
    if (r && !(await confirmDlg('Restore this version?', 'The current state is kept in the history first, so you can come back to it.', { ok: 'Restore' }))) return;
    try { const p = await restoreVersion((r || c).dataset.restore || (r || c).dataset.copy, { asCopy: !!c }); toast(c ? `Opened copy “${p.name}”` : 'Version restored'); s.close(); if (c) { await openProject(p); go('studio'); } else if (el) mountProjects(el); }
    catch (err) { toast(err.message); }
  };
}

const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };

export async function exportProjectFile(p) {
  toast('Packing project…');
  const audio = [];
  for (const id of audioIdsOf(p)) { const a = await store.getAudio(id); if (a) audio.push({ ...a, channels: a.channels.map(b64) }); }
  const blob = new Blob([JSON.stringify({ format: 'lumalab-project', version: 1, app: VERSION, project: p, audio })], { type: 'application/json' });
  await shareOrDownload(blob, `${p.name.replace(/[^\w\- ]+/g, '').trim() || 'project'}.lumalab`);
}

async function importProjectFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 'lumalab-project') throw new Error('Not a LumaLab project file');
    for (const a of data.audio) await store.putAudio({ ...a, channels: a.channels.map(unb64) });
    const p = data.project; p.id = uid('prj'); p.name += ' (imported)';
    await store.saveProject(p); toast(`Imported “${p.name}”`);
  } catch (err) { toast(err.message || 'Import failed'); }
}

/* ---------------- Effects browser ---------------- */
export function mountEffects(el) { return mountFxBrowser(el); } // 1.7.1 professional FX browser
/** the 1.7.0 effects page (kept for reference / fallback) */
export function mountEffectsClassic(el) {
  const favs = new Set(app.settings.favorites);
  let q = el.dataset.q || '';
  const match = (k, d) => !q || (d.name + ' ' + d.desc + ' ' + d.tag).toLowerCase().includes(q.toLowerCase());
  const tile = ([k, d]) => `<div class="fx-tile glass"><button class="fx-add" data-fx="${k}"><span class="tag">${esc(d.tag)}</span><b>${esc(d.name)}</b><small>${esc(d.desc)}</small></button><button class="star ${favs.has(k) ? 'on' : ''}" data-star="${k}" aria-label="Favorite">${icon('star')}</button></div>`;
  const favList = Object.entries(EFFECTS).filter(([k, d]) => favs.has(k) && match(k, d));
  const ql = q.toLowerCase(), ups = app.settings.userPresets || [];
  const styleList = STYLE_GROUPS.flatMap(g => g.styles).filter(x => !q || (x.name + ' ' + x.desc).toLowerCase().includes(ql));
  const myList = ups.filter(u => !q || u.name.toLowerCase().includes(ql));
  const cfx = app.settings.customFx || [], cfxList = cfx.filter(c => !q || (c.name + ' ' + c.category + ' ' + c.desc).toLowerCase().includes(ql));
  const rec = q ? [] : (app.settings.recentFx || []).map(id => id.startsWith('s:') ? { k: 'style', id: id.slice(2), n: id.slice(2), t: 'Style' } : id.startsWith('c:') ? cfx.some(c => 'c:' + c.name === id) && { k: 'custom', id: id.slice(2), n: id.slice(2), t: 'Custom FX' } : id.startsWith('u:') ? ups.some(u => 'u:' + u.name === id) && { k: 'upreset', id: id.slice(2), n: id.slice(2), t: 'My preset' } : EFFECTS[id] ? { k: 'fx', id, n: EFFECTS[id].name, t: EFFECTS[id].tag } : CHAIN_PRESETS[id] ? { k: 'preset', id, n: id, t: 'Preset' } : null).filter(Boolean).slice(0, 8);
  const recentHtml = rec.length ? `<section><h2>Recently used</h2><div class="chips">${rec.map(r => `<button class="chip" data-${r.k}="${esc(r.id)}">${esc(r.n)} <small class="muted">${esc(r.t)}</small></button>`).join('')}</div></section>` : '';
  el.innerHTML = `<div class="effects">
    <div class="sec-head"><h1>Effects</h1></div>
    <label class="search glass">${icon('search')}<input placeholder="Search effects" value="${esc(q)}" data-search></label>
    <button class="banner glass fx-link" data-fxai>${icon('wand')}<div><b>LUMA FX AI</b><small>Describe a sound (“warm R&B vocal”, “remove background noise”, “cinematic reverb”) and get an editable effect chain</small></div>${icon('chevron')}</button>
    <p class="small muted">${app.project ? `Tap an effect to add it to <b>${esc(track(app.selectedTrack)?.name || 'the master bus')}</b>. Change the target by selecting a track in the Studio.` : 'Open a project to add effects to a track.'}</p>
    <div class="chips cats"><button class="chip" data-jump="styles">Vocal styles</button><button class="chip" data-jump="custom">My custom FX</button><button class="chip" data-jump="mine">My presets</button>${FX_CATEGORIES.map(c => `<button class="chip" data-jump="${c.id}">${esc(c.name)}</button>`).join('')}<button class="chip" data-jump="presets">Presets</button></div>
    ${recentHtml}
    ${favList.length ? `<section><h2>Favorites</h2><div class="fx-grid">${favList.map(tile).join('')}</div></section>` : ''}
    ${styleList.length ? `<section id="cat-styles"><h2>Vocal styles</h2><p class="small muted">One-tap vocal sounds. Fine-tune the Intensity knob in the track's effects.</p>${STYLE_GROUPS.map(g => { const l = g.styles.filter(x => styleList.includes(x)); return l.length ? `<h3 class="small muted">${esc(g.name)}</h3><div class="fx-grid">${l.map(x => `<button class="fx-tile glass preset" data-style="${esc(x.name)}"><span class="tag">Style</span><b>${esc(x.name)}</b><small>${esc(x.desc)}</small></button>`).join('')}</div>` : ''; }).join('')}</section>` : ''}
    <section id="cat-custom"><div class="sec-head"><h2>My custom FX</h2><div class="row-gap">
        <button class="btn primary sm" data-cnew>${icon('plus')}<span>Build</span></button>
        <label class="btn ghost sm">${icon('upload')}<span>Import</span><input type="file" accept=".json,application/json" hidden data-cimport></label>
        <button class="btn ghost sm" data-cexport ${cfx.length ? '' : 'disabled'}>${icon('download')}<span>Export all</span></button></div></div>
      <p class="small muted">Build your own effects from any of the 71 effects: stack and reorder them, serial or parallel, a mix per slot and macro knobs. Free and unlimited.</p>
      ${cfxList.length ? `<div class="fx-grid">${cfxList.map(c => `<div class="fx-tile glass preset" ${c.color ? `style="--pc:${esc(c.color)}"` : ''}><button class="fx-add" data-custom="${esc(c.name)}"><span class="tag">${esc(c.category || 'Custom FX')}</span><b>${esc(c.name)}</b>${c.desc ? `<small class="pdesc">${esc(c.desc)}</small>` : ''}<small>${c.slots.map(x => EFFECTS[x.type]?.name || x.type).join(c.routing === 'parallel' ? ' + ' : ' → ')}${c.macros.length ? ` · ${c.macros.length} macro${c.macros.length > 1 ? 's' : ''}` : ''}</small></button><div class="tile-acts"><button class="icon-btn sm" data-cedit="${esc(c.name)}" aria-label="Edit">${icon('edit')}</button><button class="icon-btn sm danger" data-cdel="${esc(c.name)}" aria-label="Delete">${icon('trash')}</button></div></div>`).join('')}</div>`
        : `<p class="small muted">${q ? 'No custom effects match.' : 'Nothing yet — tap Build to make your first one.'}</p>`}</section>
    <section id="cat-mine"><div class="sec-head"><h2>My presets</h2><div class="row-gap">
        <label class="btn ghost sm">${icon('upload')}<span>Import</span><input type="file" accept=".json,application/json" hidden data-pimport></label>
        <button class="btn ghost sm" data-pexport ${ups.length ? '' : 'disabled'}>${icon('download')}<span>Export all</span></button></div></div>
      ${myList.length ? `<div class="fx-grid">${myList.map(u => `<div class="fx-tile glass preset" style="--pc:${u.color || 'var(--accent)'}"><button class="fx-add" data-upreset="${esc(u.name)}"><span class="tag">${esc(u.category || 'My preset')}</span><b>${esc(u.name)}</b>${u.desc ? `<small class="pdesc">${esc(u.desc)}</small>` : ''}<small>${u.chain.map(([t]) => EFFECTS[t]?.name || t).join(' → ')}</small></button><span class="tile-acts"><button class="icon-btn sm" data-preview="user:${esc(u.name)}" aria-label="Preview ${esc(u.name)}">${icon('play')}</button><button class="icon-btn sm" data-upedit="${esc(u.name)}" aria-label="Edit ${esc(u.name)}">${icon('edit')}</button></span></div>`).join('')}</div>`
        : `<p class="small muted">${q ? 'No saved presets match.' : 'Create one with “Save as preset” in a track’s effects, or import a .json preset file someone shared with you.'}</p>`}</section>
    <section id="cat-presets"><h2>Preset library</h2><p class="small muted">Complete effect chains by genre — applying one replaces the track's current chain (undo is available).</p>
      ${Object.entries(CHAIN_CATEGORIES).map(([cat, names]) => { const l = names.filter(n => !q || (n + ' ' + cat).toLowerCase().includes(ql)); return l.length ? `<h3 class="small muted">${esc(cat)}</h3><div class="fx-grid">${l.map(n => `<div class="fx-tile glass preset"><button class="fx-add" data-preset="${esc(n)}"><span class="tag">${esc(cat)}</span><b>${esc(n)}</b><small>${CHAIN_PRESETS[n].map(([t]) => EFFECTS[t].name).join(' → ')}</small></button><span class="tile-acts"><button class="icon-btn sm" data-preview="preset:${esc(n)}" aria-label="Preview ${esc(n)}">${icon('play')}</button></span></div>`).join('')}</div>` : ''; }).join('')}
      ${(() => { const inCat = new Set(Object.values(CHAIN_CATEGORIES).flat()), rest = Object.keys(CHAIN_PRESETS).filter(n => !inCat.has(n) && (!q || n.toLowerCase().includes(ql))); return rest.length ? `<h3 class="small muted">More</h3><div class="fx-grid">${rest.map(n => `<div class="fx-tile glass preset"><button class="fx-add" data-preset="${esc(n)}"><span class="tag">Preset</span><b>${esc(n)}</b><small>${CHAIN_PRESETS[n].map(([t]) => EFFECTS[t].name).join(' → ')}</small></button></div>`).join('')}</div>` : ''; })()}</section>
    ${FX_CATEGORIES.map(c => { const items = Object.entries(EFFECTS).filter(([k, d]) => d.category === c.id && !d.hidden && match(k, d)); return items.length ? `<section id="cat-${c.id}"><h2>${esc(c.name)}</h2><p class="small muted">${esc(c.desc)}</p><div class="fx-grid">${items.map(tile).join('')}</div>${c.id === 'vocal' ? '<p class="small muted">Pitch correction is LumaTune: open a project and tap Tune in the studio tool row.</p>' : ''}</section>` : ''; }).join('')}
  </div>`;
  const s = $('[data-search]', el);
  s.oninput = () => { el.dataset.q = s.value; const pos = s.selectionStart; mountEffects(el); const n = $('[data-search]', el); n.focus(); n.setSelectionRange(pos, pos); };
  $('[data-pimport]', el).onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const add = importPresets(await f.text(), app.settings.userPresets || []); if (!add.length) return toast('No usable presets in that file');
      app.saveSettings({ userPresets: [...add, ...(app.settings.userPresets || [])] }); toast(`Imported ${add.length} preset${add.length > 1 ? 's' : ''}`); mountEffects(el); }
    catch (err) { toast(err.message || 'Could not read that file'); }
  };
  $('[data-cimport]', el).onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const add = importCustomFx(await f.text(), app.settings.customFx || []); if (!add.length) return toast('No usable custom effects in that file');
      app.saveSettings({ customFx: [...add, ...(app.settings.customFx || [])] }); toast(`Imported ${add.length} custom effect${add.length > 1 ? 's' : ''}`); mountEffects(el); }
    catch (err) { toast(err.message || 'Could not read that file'); }
  };
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const tgtNow = () => (app.project ? (track(app.selectedTrack) ? app.selectedTrack : 'master') : '');
    if (b.dataset.cnew !== undefined) return import('./fxbuilder.js').then(m => m.openFxBuilder({ targetId: tgtNow(), onDone: () => mountEffects(el) }));
    if (b.dataset.cedit) { const c = (app.settings.customFx || []).find(x => x.name === b.dataset.cedit); return c && import('./fxbuilder.js').then(m => m.openFxBuilder({ def: c, savedName: c.name, targetId: tgtNow(), onDone: () => mountEffects(el) })); }
    if (b.dataset.cdel) { const n = b.dataset.cdel; return confirmDlg('Delete custom FX?', `“${n}” will be removed from My custom FX. Tracks that use it keep their copy.`, { ok: 'Delete', danger: true }).then(ok => { if (!ok) return; app.saveSettings({ customFx: (app.settings.customFx || []).filter(c => c.name !== n) }); toast(`Deleted “${n}”`); mountEffects(el); }); }
    if (b.dataset.cexport !== undefined) { const blob = new Blob([JSON.stringify(exportCustomFx(app.settings.customFx || []), null, 2)], { type: 'application/json' }); return shareOrDownload(blob, 'LumaLab custom FX.json'); }
    if (b.dataset.jump) return $(`#cat-${b.dataset.jump}`, el)?.scrollIntoView({ behavior: 'smooth' });
    if (b.dataset.upedit) return editUserPreset(b.dataset.upedit, () => mountEffects(el));
    if (b.dataset.fxai !== undefined) { if (!app.project) { toast('Open or create a project first'); return go('projects'); } if (!track(app.selectedTrack)) return toast('Select a track in the Studio first'); return import('./fxai.js').then(m => m.openFxAI(app.selectedTrack)); }
    if (b.dataset.pexport !== undefined) { const blob = new Blob([JSON.stringify(exportPresets(app.settings.userPresets || []), null, 2)], { type: 'application/json' }); return shareOrDownload(blob, 'LumaLab presets.json'); }
    if (b.dataset.preview) {
      if (!app.project) { toast('Open or create a project first'); return go('projects'); }
      const tgt = track(app.selectedTrack) ? app.selectedTrack : 'master', [kind, ...rest] = b.dataset.preview.split(':');
      if (kind === 'style' && tgt === 'master') return toast('Select a vocal track in the Studio first');
      return previewChain(tgt, kind, rest.join(':'));
    }
    if (b.dataset.updel) { const n = b.dataset.updel; app.saveSettings({ userPresets: (app.settings.userPresets || []).filter(u => u.name !== n) }); toast(`Deleted “${n}”`); return mountEffects(el); }
    if (b.dataset.star) { favs.has(b.dataset.star) ? favs.delete(b.dataset.star) : favs.add(b.dataset.star); app.saveSettings({ favorites: [...favs] }); return mountEffects(el); }
    if (!app.project) { toast('Open or create a project first'); return go('projects'); }
    const target = track(app.selectedTrack) ? app.selectedTrack : 'master';
    if (b.dataset.fx) addEffect(target, b.dataset.fx);
    if (b.dataset.preset) applyPreset(target, b.dataset.preset);
    if (b.dataset.style) { if (target === 'master') { toast('Select a vocal track in the Studio first'); return; } applyStyle(target, b.dataset.style); }
    if (b.dataset.upreset) applyUserPreset(target, b.dataset.upreset);
    if (b.dataset.custom) addCustom(target, b.dataset.custom);
    const keep = [el, el.parentElement, document.scrollingElement].map(x => [x, x?.scrollTop]); mountEffects(el); keep.forEach(([x, y]) => { if (x) x.scrollTop = y; });
  };
}

/* ---------------- Mastering ---------------- */
const MGLYPH = { Universal: '◎', Warm: '☀', Balanced: '⚖', Vocal: '🎤', 'Hip-Hop': '⚡', Pop: '✦', 'R&B': '♥', Electronic: '◈', Acoustic: '♪', Streaming: '▶', Rap: '✎', Bright: '✧' };
let mres = null, abSrc = null, abState = { which: 'B', playing: false, t0: 0, off: 0 };
export function mountMastering(el) {
  if (!app.project) {
    el.innerHTML = `<div class="empty-state glass"><div class="perm-ic">${icon('master')}</div><h2>Mastering</h2><p class="muted">Open a project (or import a finished song into a new one) to master it. Everything runs on your device — free, no uploads.</p><button class="btn primary" data-goto="projects">Choose a project</button></div>`;
    el.onclick = e => { if (e.target.closest('[data-goto]')) go('projects'); };
    return;
  }
  const m = app.project.mastering;
  if (mres && mres.projectId !== app.project.id) mres = null;
  el.innerHTML = `<div class="mastering">
    <div class="sec-head m-head"><button class="icon-btn" data-mback aria-label="Back to the studio" title="Back to the studio">${icon('back')}</button><h1>Mastering</h1><span class="muted small">${esc(app.project.name)} · full mix</span></div>
    <div class="m-quick" role="radiogroup" aria-label="Main masters">${MASTER_QUICK.map(n => `<button class="m-qbtn ${m.preset === n ? 'on' : ''}" data-mquick="${n}" role="radio" aria-checked="${m.preset === n}"><b>${n}</b><small>${MASTERING_PRESETS[n].target} LUFS</small></button>`).join('')}</div>
    <div class="row-gap m-bypass-row"><button class="chip ${engine.graph?.masterBypass ? 'on' : ''}" data-mbypass aria-pressed="${!!engine.graph?.masterBypass}">${icon('power')} Bypass</button><span class="small muted">Hear the mix without mastering (the setting stays). Mastering only processes the full mix at the very end — it never changes a track's Tune or FX.</span></div>
    <details class="m-more" ${MASTER_QUICK.includes(m.preset) ? "" : "open"}><summary class="small">All mastering presets</summary><div class="m-presets">${Object.entries(MASTERING_PRESETS).map(([n, p]) => `<button class="m-preset glass ${m.preset === n ? 'on' : ''}" data-preset="${esc(n)}"><span class="m-glyph" aria-hidden="true">${MGLYPH[n] || '◆'}</span><b>${esc(n)}</b><small>${esc(p.desc)}</small></button>`).join('')}</div></details>
    <div class="glass pad-box">
      <div class="row-gap auto-row"><button class="btn" data-auto>${icon('sparkle')} Automatic mastering</button><span class="small muted" data-autowhy>Analyzes your mix's tonal balance and dynamics, then picks a preset.</span></div>
      <div class="seg-tabs">${[['Light', 25], ['Normal', 50], ['Heavy', 85]].map(([l, v]) => `<button class="chip ${Math.abs(m.intensity - v) < 13 ? 'on' : ''}" data-mint="${v}">${l}</button>`).join('')}</div>
      <label class="ctl"><span>Intensity <b id="m-int">${m.intensity}</b></span><input type="range" min="0" max="100" step="1" value="${m.intensity}" data-int></label>
      <div class="two"><label class="ctl"><span>Loudness target</span><select class="field" data-target>${LUFS_TARGETS.map(([v, l]) => `<option value="${v}" ${m.targetLufs === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="ctl"><span>True-peak ceiling</span><select class="field" data-ceil>${[-0.3, -0.5, -1, -1.5, -2].map(v => `<option value="${v}" ${m.ceilingDb === v ? 'selected' : ''}>${v} dBTP</option>`).join('')}</select></label></div>
      <label class="switch"><input type="checkbox" role="switch" data-enabled ${m.enabled ? 'checked' : ''}><span></span>Mastering on — in the studio and in exports (your track FX stay on)</label>
      <p class="small muted" data-mgain>${m.enabled ? (Number.isFinite(m.gainDb) ? `Live loudness gain ${m.gainDb >= 0 ? '+' : ''}${(+m.gainDb).toFixed(1)} dB (measured), limiter at ${m.ceilingDb} dB.` : 'Live loudness gain not measured yet — tap Master preview.') : 'Off: the studio plays your mix with its track and master FX only.'}</p>
      <button class="btn primary wide" data-run>${icon('wand')} Master preview</button>
      <div class="progress" hidden><i></i><span></span></div>
    </div>
    <div class="glass pad-box ${mres ? '' : 'hidden'}" id="m-result">${mres ? resultHtml(mres) : ''}</div>
    <div class="glass pad-box m-ref" data-mrefbox>${refHtml(m)}</div>
    <div class="mpro-wrap">${masterControlsHtml(m)}</div>
    <button class="banner glass fx-link" data-automix>${icon('sparkle')}<div><b>Smart Auto-Mix</b><small>Balance vocals and beat (volume, EQ, compression, peaks) before mastering — saved as a new version</small></div>${icon('chevron')}</button>
    <p class="small muted">Signal flow: every track's FX → track volume/pan → master FX → <b>mastering</b> (high-pass → 3-band EQ → reference match EQ → glue compressor → mid/side width → loudness gain → look-ahead limiter) → safety limiter. Track FX and mastering always run together. Exports finish with exact loudness normalisation (ITU-R BS.1770 / EBU R128 gating) and a true-peak limiter. A/B plays the studio live: A = mastering bypassed, B = mastered.</p>
  </div>`;
  const save = (label, fn) => { commit(label, () => fn(app.project.mastering), { render: false }); remeasure(el); };
  wireMasterControls($('.mpro-wrap', el), save); startMeters(el, () => app.project?.mastering?.ceilingDb ?? -1);
  el.oninput = e => { if (e.target.dataset.int !== undefined) $('#m-int', el).textContent = e.target.value; if (e.target.dataset.mrefamount !== undefined) $('[data-mrefamt]', el).textContent = e.target.value + '%'; };
  el.onchange = e => {
    const d = e.target.dataset;
    if (d.int !== undefined) save('Mastering intensity', ms => (ms.intensity = +e.target.value));
    if (d.target !== undefined) save('Loudness target', ms => (ms.targetLufs = +e.target.value));
    if (d.ceil !== undefined) save('Ceiling', ms => (ms.ceilingDb = +e.target.value));
    if (d.enabled !== undefined) save('Mastering on/off', ms => (ms.enabled = e.target.checked));
    if (d.mrefamount !== undefined) save('Reference match amount', ms => { if (ms.match) ms.match.amount = +e.target.value / 100; });
    if (d.mrefon !== undefined) { save(e.target.checked ? 'Reference match on' : 'Reference match off', ms => { if (ms.match) ms.match.on = e.target.checked; }); $('[data-mrefbox]', el).innerHTML = refHtml(app.project.mastering); }
  };
  el.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mback !== undefined) { abStop(); return go('studio'); }
    if (b.dataset.mbypass !== undefined) { await engine.init(); const on = !engine.graph?.masterBypass; engine.graph?.setMasteringBypass(on, app.project); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); return toast(on ? 'Mastering bypassed' : 'Mastering on', 1200); }
    if (b.dataset.mquick) { const n = b.dataset.mquick; save(`Master ${n}`, ms => { ms.preset = n; ms.targetLufs = MASTERING_PRESETS[n].target; ms.ceilingDb = -1; ms.enabled = true; }); return mountMastering(el); }
    if (b.dataset.preset) { save('Mastering preset', ms => { ms.preset = b.dataset.preset; ms.targetLufs = MASTERING_PRESETS[b.dataset.preset].target; }); return mountMastering(el); }
    if (b.dataset.run !== undefined) return runMaster(el);
    if (b.dataset.mref !== undefined) return matchReference(el, pickFiles({ accept: MEDIA_ACCEPT })); // picker inside the tap
    if (b.dataset.mrefclear !== undefined) { save('Clear reference match', ms => { delete ms.match; }); $('[data-mrefbox]', el).innerHTML = refHtml(app.project.mastering); return toast('Reference match cleared', 1200); }
    if (b.dataset.automix !== undefined) return import('./automix.js').then(x => x.openAutoMix());
    if (b.dataset.mint) { save('Mastering intensity', ms => (ms.intensity = +b.dataset.mint)); return mountMastering(el); }
    if (b.dataset.auto !== undefined) {
      b.disabled = true; $('[data-autowhy]', el).textContent = 'Analyzing your mix…';
      try { const mix = await renderMix(app.project, { sampleRate: engine.ctx?.sampleRate || 48000, mastering: 'off', limiter: false }); const s = await suggestMastering(mix); save('Automatic mastering', ms => { ms.preset = s.preset; ms.intensity = s.intensity; ms.targetLufs = MASTERING_PRESETS[s.preset].target; ms.enabled = true; }); mountMastering(el); $('[data-autowhy]', el).textContent = `${s.preset} · ${s.intensity}: ${s.why}`; return runMaster(el); }
      catch (err) { toast(err.message); b.disabled = false; $('[data-autowhy]', el).textContent = ''; }
      return;
    }
    if (b.dataset.ab) return abToggle(el, b.dataset.ab);
    if (b.dataset.abmatch !== undefined) { abState.match = !abState.match; abApply(); $('#m-result', el).innerHTML = resultHtml(mres); return; }
    if (b.dataset.abplay !== undefined) return abPlay(el);
    if (b.dataset.mexp) return exportMastered(b.dataset.mexp);
  };
}

// 1.7.8: a true peak with no measurement shows "—" (not −∞ or −180); the A/B player shows its timecode
export const fmtTp = v => (Number.isFinite(v) && v > -120 ? v.toFixed(1) : '—');
const mtc = () => `${fmtTime(engine.position)} / ${fmtTime(mres?.buffer?.duration || projectDuration(app.project))}`;
const resultHtml = r => `<div class="m-stats">
    <div><small>Before (A)</small><b>${fmtDb(r.before.lufs)} LUFS</b><span>${fmtTp(r.before.truePeakDb)} dBTP</span></div>
    <div class="arrow">→</div>
    <div class="after"><small>After (B)</small><b>${fmtDb(r.after.lufs)} LUFS</b><span>${fmtTp(r.after.truePeakDb)} dBTP</span></div></div>
  <div class="ab"><button class="btn primary" data-abplay>${icon(abState.playing ? 'stop' : 'play')}<span>${abState.playing ? 'Stop' : 'Play'}</span></button><span class="m-tc mono" data-mtc aria-label="Preview position">${mtc()}</span>
    <div class="seg glass"><button data-ab="A" class="${abState.which === 'A' ? 'on' : ''}">A · Original</button><button data-ab="B" class="${abState.which === 'B' ? 'on' : ''}">B · Mastered</button></div>
    <button class="chip ${abState.match !== false ? 'on' : ''}" data-abmatch aria-pressed="${abState.match !== false}" title="loudness-matched A/B: B is turned down by the mastering loudness gain so you compare the sound, not the volume">Match loudness</button></div>
  <p class="small muted">${esc(r.preset)} · intensity ${r.intensity} · gain ${r.gainDb >= 0 ? '+' : ''}${r.gainDb.toFixed(1)} dB before limiting</p>
  <div class="row-gap"><button class="btn ghost sm" data-mexp="wav">${icon('download')} Export WAV</button><button class="btn ghost sm" data-mexp="mp3">${icon('download')} Export MP3</button></div>`;

async function runMaster(el) {
  const prog = $('.progress', el), bar = $('i', prog), lab = $('span', prog);
  const step = (t, x) => { prog.hidden = false; lab.textContent = t; bar.style.width = x * 100 + '%'; };
  try {
    await engine.init(); await engine.resume();
    step('Rendering your mix (track FX + master FX)…', 0.15);
    const sr = engine.ctx.sampleRate;
    const mix = await renderMix(app.project, { sampleRate: sr, mastering: 'off', limiter: false });
    step('Mastering (EQ, compression, loudness, limiter)…', 0.5);
    const r = await master(mix, app.project.mastering);
    mres = { ...r, projectId: app.project.id, preset: app.project.mastering.preset, intensity: app.project.mastering.intensity };
    // 1.6.6: the measured loudness gain drives the LIVE mastering stage too, and Master preview switches mastering on
    commit('Master preview', () => { const ms = app.project.mastering; ms.gainDb = Math.round(Math.max(-12, Math.min(12, r.gainDb)) * 10) / 10; ms.enabled = true; }, { render: false });
    step('Done', 1); setTimeout(() => (prog.hidden = true), 500);
    const sw = $('[data-enabled]', el); if (sw) sw.checked = true; showGain(el);
    const box = $('#m-result', el); box.classList.remove('hidden'); box.innerHTML = resultHtml(mres);
  } catch (err) { console.error(err); toast(err.message || 'Mastering failed'); prog.hidden = true; }
}
/* 1.7.7 Mastering Reference Matching: fit up to 8 EQ bands so the mix's tonal balance moves toward a reference song */
const hz = f => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${f}`);
function refHtml(m) {
  const mt = normMatch(m?.match);
  return `<h3>Reference matching</h3><p class="small muted">Pick a finished song whose sound you like. LumaLab compares its tonal balance with your mix and fits up to ${MATCH_BANDS} EQ bands (±${MATCH_MAX_GAIN} dB) so yours moves toward it. Loudness still follows the target above. The song stays on your device.</p>
    <div class="row-gap"><button class="btn" data-mref>${icon('upload')} ${mt ? 'Match another reference' : 'Match a reference'}</button>${mt ? '<button class="chip" data-mrefclear>Clear</button>' : ''}</div>
    ${mt ? `<label class="switch"><input type="checkbox" role="switch" data-mrefon ${mt.on ? 'checked' : ''}><span></span>Match “${esc(mt.name)}”</label>
    <label class="ctl"><span>Match amount <b data-mrefamt>${Math.round(mt.amount * 100)}%</b></span><input type="range" min="0" max="100" step="5" value="${Math.round(mt.amount * 100)}" data-mrefamount aria-label="Match amount"></label>
    <div class="m-ref-bands" data-mrefbands>${mt.bands.length ? mt.bands.map(b => `<span class="chip sm mono">${hz(b.freq)} Hz ${b.gain > 0 ? '+' : ''}${b.gain.toFixed(1)}</span>`).join('') : '<span class="small muted">Your mix already matches this reference closely — no bands needed.</span>'}</div>` : ''}
    <div class="progress" hidden data-mrefprog><i></i><span></span></div>`;
}
async function matchReference(el, filesP) {
  const [file] = await filesP; if (!file) return;
  const box = $('[data-mrefbox]', el), prog = $('[data-mrefprog]', box), step = (t, f) => { prog.hidden = false; $('span', prog).textContent = t; $('i', prog).style.width = `${f * 100}%`; };
  $$('button', box).forEach(x => (x.disabled = true));
  try {
    await engine.init(); step('Reading the reference…', 0.1);
    const { decodeMediaFile } = await import('../audio/media-import.js');
    const ref = (await decodeMediaFile(file, engine.ctx)).buffer;
    step('Rendering your mix…', 0.35);
    const p = structuredClone(app.project); delete p.mastering.match; p.mastering.enabled = true;
    const mix = await renderMix(p, { sampleRate: engine.ctx?.sampleRate || 48000, mastering: 'pre', limiter: false });
    step('Comparing the spectra…', 0.75);
    const chans = b => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));
    const a = bandSpectrum(chans(mix), mix.sampleRate), r = bandSpectrum(chans(ref), ref.sampleRate);
    if (!a.frames || !r.frames) throw new Error(!r.frames ? 'The reference is silent.' : 'Your mix is silent.');
    const fit = fitMatchEq(a.db, r.db, { sr: mix.sampleRate });
    const name = file.name.replace(/\.[^.]+$/, '');
    commit('Match reference', () => { const ms = app.project.mastering; ms.match = { name, amount: ms.match?.amount ?? 1, on: true, bands: fit.bands }; ms.enabled = true; }, { render: false });
    box.innerHTML = refHtml(app.project.mastering); const en = $('[data-enabled]', el); if (en) en.checked = true; remeasure(el);
    toast(fit.bands.length ? `Matched to “${name}” with ${fit.bands.length} EQ band${fit.bands.length > 1 ? 's' : ''}` : `Your mix already sounds close to “${name}”`, 2500);
  } catch (err) { console.error(err); toast(err.message || 'Could not match that reference'); box.innerHTML = refHtml(app.project.mastering); }
}
const showGain = el => { const m = app.project?.mastering, n = $('[data-mgain]', el); if (!m || !n) return; n.textContent = m.enabled ? (Number.isFinite(m.gainDb) ? `Live loudness gain ${m.gainDb >= 0 ? '+' : ''}${(+m.gainDb).toFixed(1)} dB (measured), limiter at ${m.ceilingDb} dB.` : 'Measuring loudness…') : 'Off: the studio plays your mix with its track and master FX only.'; };
/** 1.6.6: after a mastering change, re-measure the loudness gain for live playback in the background */
function remeasure(el) {
  showGain(el);
  const p = app.project; autoMeasureMastering(p, () => { if (app.project === p) { changed({ render: false }); showGain(el); } });
}

/** A/B is the live studio graph: A bypasses only the mastering stage, B is mastered — the track FX play in both */
function abStop() { if (abState.playing) engine.stop(); engine.graph?.setMasteringBypass(false, app.project, { matchDb: 0 }); abState.playing = false; }
/** loudness-matched A/B (default on): B plays turned down by the measured loudness gain, so A and B are equally loud */
function abApply() { const g = abState.match !== false && Number.isFinite(mres?.gainDb) ? Math.max(0, mres.gainDb) : 0; engine.graph?.setMasteringBypass(abState.which === 'A', app.project, { matchDb: g }); }
async function abPlay(el) {
  if (!mres) return;
  if (abState.playing) abStop();
  else {
    await engine.init(); await engine.resume();
    abApply();
    await engine.play(engine.pos); abState.playing = true;
    const tick = () => { if (!abState.playing) return; const n = $('[data-mtc]', el); if (n) n.textContent = mtc(); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    const h = () => { if (!engine.playing) { abState.playing = false; engine.removeEventListener('transport', h); const box = $('#m-result', el); if (box && mres) box.innerHTML = resultHtml(mres); } };
    engine.addEventListener('transport', h);
  }
  $('#m-result', el).innerHTML = resultHtml(mres);
}
function abToggle(el, which) {
  abState.which = which;
  abApply();
  $('#m-result', el).innerHTML = resultHtml(mres);
}
async function exportMastered(format) {
  if (!mres) return;
  toast(format === 'mp3' ? 'Encoding MP3…' : 'Writing WAV…');
  const blob = await encode(mres.buffer, { format, bitDepth: app.settings.bitDepth, kbps: app.settings.mp3kbps });
  await shareOrDownload(blob, `${app.project.name.replace(/[^\w\- ]+/g, '').trim() || 'master'}_mastered.${format}`, { preferShare: true });
}
export const stopMasteringPreview = abStop;

/* ---------------- Settings ---------------- */
const ACCENTS = ['#f31b2c', '#8b5cff', '#ff3b6b', '#22c3e6', '#2bd98f', '#ffc23d', '#ff7a3d', '#3d8bff', '#ff5cc8', '#ffffff'];
export async function mountSettings(el) {
  const st = app.settings;
  const est = await store.estimate();
  const perm = await micPermission();
  el.innerHTML = `<div class="settings">
    <div class="sec-head"><h1>Settings</h1></div>
    <section class="glass pad-box"><h2>${t('Appearance')}</h2>
      <div class="two"><label class="ctl"><span>${t('Theme')}</span><select class="field" data-theme>${THEMES.map(([v, l]) => `<option value="${v}" ${st.theme === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="ctl"><span>${t('Font size')}</span><select class="field" data-fontsize>${[['s', 'Small'], ['m', 'Default'], ['l', 'Large'], ['xl', 'Extra large']].map(([v, l]) => `<option value="${v}" ${st.fontSize === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div class="two"><label class="ctl"><span>${t('Studio layout')}</span><select class="field" data-layout>${[['compact', 'Compact (more tracks on screen)'], ['standard', 'Standard'], ['large', 'Large (big touch targets)']].map(([v, l]) => `<option value="${v}" ${st.layout === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="ctl"><span>${t('Reduced motion')}</span><select class="field" data-rmotion>${[['auto', 'Follow system'], ['on', 'On'], ['off', 'Off']].map(([v, l]) => `<option value="${v}" ${st.reducedMotion === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <label class="switch"><input type="checkbox" role="switch" data-inspector ${st.inspector !== false ? 'checked' : ''}><span></span>Tablet/desktop: show the docked mixer & effects panel beside the timeline</label>
      <label class="ctl"><span>${t('Language')}</span><select class="field" data-lang>${LANGS.map(([v, l]) => `<option value="${v}" ${st.language === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="ctl"><span>${t('Accent color')} <small class="muted">— used everywhere: buttons, knobs, meters, waveforms</small></span><div class="accent-presets">${ACCENT_PRESETS.map(([n, c]) => `<button class="acc-p ${normHex(st.accent) === c ? 'on' : ''}" style="--c:${c}" data-accent="${c}" aria-pressed="${normHex(st.accent) === c}"><i></i><span>${esc(n)}${c === '#f31b2c' ? ' <small class="muted">(default)</small>' : ''}</span></button>`).join('')}</div>
        <div class="acc-custom"><label class="swatch custom" title="Any color"><input type="color" value="${normHex(st.accent) || '#f31b2c'}" data-accent-custom aria-label="Pick any color"></label><input class="field sm mono" value="${esc(normHex(st.accent) || '')}" maxlength="7" data-accent-hex aria-label="Hex color" placeholder="#RRGGBB"><button class="btn ghost sm" data-accent="#f31b2c">Reset to LumaLab default</button></div>
        <div class="acc-preview" aria-hidden="true"><span class="btn primary sm">Primary</span><span class="chip on">Selected</span><span class="acc-knob"></span><span class="acc-meter"><i></i></span></div></div>
      <label class="ctl"><span>${t('Performance mode')}</span><select class="field" data-lowpower><option value="auto" ${st.lowPower === 'auto' ? 'selected' : ''}>Auto (detect low-end devices)</option><option value="on" ${st.lowPower === 'on' ? 'selected' : ''}>Light — no blur/animations</option><option value="off" ${st.lowPower === 'off' ? 'selected' : ''}>Full effects</option></select></label>
    </section>
    <section class="glass pad-box"><h2>${t('Recording')}</h2>
      <div class="row-between"><span>Microphone permission: <b>${esc(perm)}</b></span>${perm !== 'granted' ? `<button class="btn sm" data-perm>${perm === 'denied' && isNative() ? 'Open app settings' : 'Allow'}</button>` : ''}</div>
      <label class="ctl"><span>Default input</span><select class="field" data-input><option value="">System default</option></select></label>
      <label class="ctl"><span>Audio output</span><select class="field" data-output ${'setSinkId' in AudioContext.prototype ? '' : 'disabled'}><option value="">System default</option></select></label>
      ${'setSinkId' in AudioContext.prototype ? '' : '<p class="small muted">Choosing the output device isn\'t supported by this browser/WebView — LumaLab plays through the system output (change it in your device\'s sound settings).</p>'}
      <div class="small muted" id="set-native"></div>
      <div class="two"><label class="ctl"><span>Channels</span><select class="field" data-ch><option value="1" ${st.recordChannels === 1 ? 'selected' : ''}>Mono</option><option value="2" ${st.recordChannels === 2 ? 'selected' : ''}>Stereo</option></select></label>
      <label class="ctl"><span>Count-in</span><select class="field" data-countin>${[0, 1, 2].map(v => `<option value="${v}" ${st.countIn === v ? 'selected' : ''}>${v ? v + ' bar' + (v > 1 ? 's' : '') : 'Off'}</option>`).join('')}</select></label></div>
      <label class="ctl"><span>Latency compensation <b id="lat-v">${st.latencyMs ?? autoLatencyMs()} ms${st.latencyMs == null ? ' (auto)' : ''}</b></span><input type="range" min="0" max="400" step="1" value="${st.latencyMs ?? autoLatencyMs()}" data-lat></label>
      <div class="row-gap"><button class="btn ghost sm" data-latauto>Use auto estimate</button></div>
      <p class="small muted">Recorded takes are shifted earlier by this amount so they line up with the beat. If your vocals sound late against the track, increase it. Leave it on auto to use the delay detected for each output (below).</p>
      ${latencyBoxHtml()}
      <label class="switch"><input type="checkbox" role="switch" data-mon ${st.monitoring ? 'checked' : ''}><span></span>Monitor input while recording (headphones recommended)</label>
    </section>
    <section class="glass pad-box"><h2>${t('Audio engine')}</h2>
      <div class="two"><label class="ctl"><span>Sample rate</span><select class="field" data-sr>${['auto', 44100, 48000].map(v => `<option value="${v}" ${String(st.sampleRate) === String(v) ? 'selected' : ''}>${v === 'auto' ? 'Device default' : v / 1000 + ' kHz'}</option>`).join('')}</select></label>
      <label class="ctl"><span>Buffer</span><select class="field" data-lh><option value="auto" ${(st.latencyHint || 'auto') === 'auto' ? 'selected' : ''}>Auto — stable, low latency while monitoring (recommended)</option><option value="interactive" ${st.latencyHint === 'interactive' ? 'selected' : ''}>Low latency (may crackle on slower phones)</option><option value="balanced" ${st.latencyHint === 'balanced' ? 'selected' : ''}>Balanced</option><option value="playback" ${st.latencyHint === 'playback' ? 'selected' : ''}>Stable (fewer dropouts)</option></select></label></div>
      <p class="small muted" id="eng-info"></p>
    </section>
    <section class="glass pad-box"><h2>${t('Projects & export')}</h2>
      <label class="switch"><input type="checkbox" role="switch" data-smoothfx ${st.smoothFx !== false ? 'checked' : ''}><span></span>Smooth FX playback — tracks with AutoPitch / effects play a pre-rendered copy (no crackle, exact timing); edits switch back to live FX until the new copy is ready</label>
      <label class="switch"><input type="checkbox" role="switch" data-autosave ${st.autosave ? 'checked' : ''}><span></span>Autosave projects (crash-recovery snapshots are always kept)</label>
      <p class="small muted">Storage used: ${est ? `${(est.usage / 1048576).toFixed(1)} MB of ${(est.quota / 1073741824).toFixed(1)} GB available` : 'unknown'}.</p>
      <button class="btn ghost sm" data-gc>Clean up unused recordings</button>
    </section>
    <section class="glass pad-box" id="set-bug"><h2>Help & feedback</h2>
      <p class="small muted">Found something broken? Send a bug report with an optional screenshot — the app version and device details are added automatically.</p>
      <button class="btn primary sm" data-bug>${icon('flag')} Report a bug</button>
    </section>
    <section class="glass pad-box"><h2>About LumaLab ${VERSION}</h2>
      <p>LumaLab Studio — record, mix, master. Your voice deserves a studio.</p>
      <p class="small muted">Free and private: recording, effects, mastering and export all run on your device. An account is optional and only needed for cloud projects, sharing and the AI assistant. MP3 encoding by lamejs (LGPL); FLAC encoder built in.</p>
      <details><summary>Browser vs Android app</summary><ul class="small muted limits">
        <li><b>USB microphones:</b> Android app lists every input via AudioManager (USB flagged) and reacts to plug/unplug. Browsers only show what MediaDevices exposes; labels appear after mic permission.</li>
        <li><b>Latency:</b> both use the Web Audio engine; round-trip latency depends on the device. Use latency compensation above.</li>
        <li><b>Background:</b> recording/playback may pause when the app or tab goes to the background (Android may suspend the WebView; browsers throttle hidden tabs).</li>
        <li><b>Export:</b> Android opens the share sheet; browsers download or use Web Share. AAC isn't available (no built-in encoder).</li>
        <li><b>Storage:</b> browser storage can be cleared by the browser under pressure; LumaLab requests persistent storage. Back up with .lumalab export.</li>
      </ul></details>
    </section>
  </div>`;
  const sel = $('[data-input]', el);
  if ('setSinkId' in AudioContext.prototype) navigator.mediaDevices?.enumerateDevices().then(ds => { $('[data-output]', el).insertAdjacentHTML('beforeend', ds.filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default').map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === st.outputDeviceId ? 'selected' : ''}>${esc(d.label || 'Output ' + (i + 1))}</option>`).join('')); }).catch(() => { });
  Recorder.listInputs().then(list => { sel.insertAdjacentHTML('beforeend', list.filter(d => d.deviceId && d.deviceId !== 'default').map(d => `<option value="${esc(d.deviceId)}" ${d.deviceId === st.inputDeviceId ? 'selected' : ''}>${d.usb ? 'USB · ' : ''}${esc(d.label)}</option>`).join('')); });
  nativeInputs().then(n => { if (n.length) $('#set-native', el).innerHTML = `Android inputs: ${n.map(d => `${esc(d.name)} <span class="tag">${esc(d.typeName)}${d.sampleRates?.length ? ' · ' + d.sampleRates.map(r => r / 1000 + 'k').join('/') : ''}</span>`).join(', ')}`; });
  const info = $('#eng-info', el);
  if (engine.ctx) info.textContent = `Running at ${engine.ctx.sampleRate} Hz · output latency ≈ ${Math.round(((engine.ctx.baseLatency || 0) + (engine.ctx.outputLatency || 0)) * 1000)} ms. Changes apply after restarting the app.`;
  nativeAudioInfo().then(a => { if (a) info.textContent += ` Device native rate ${a.outputSampleRate} Hz, ${a.framesPerBuffer} frames/buffer${a.lowLatency ? ', low-latency audio supported' : ''}${a.proAudio ? ', pro-audio' : ''}.`; });
  bindLatencyBox(el); // 1.8.5 Auto-detect delay + fine-tune
  el.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.accent) { app.saveSettings({ accent: b.dataset.accent, appearanceSetAt: Date.now() }); applyTheme(); import('../fxsync.js').then(m => m.saveAppearanceToProfile()).catch(() => { }); mountSettings(el); }
    if (b.dataset.perm !== undefined) { if ((await micPermission()) === 'denied' && isNative()) openAppSettings(); else { const r = await requestMic(); toast(r === 'granted' ? 'Microphone allowed' : 'Permission not granted'); mountSettings(el); } }
    if (b.dataset.latauto !== undefined) { app.saveSettings({ latencyMs: null }); mountSettings(el); }
    if (b.dataset.gc !== undefined) { await store.garbageCollect(); toast('Unused recordings removed'); mountSettings(el); }
    if (b.dataset.bug !== undefined) (await import('./bugreport.js')).openBugReport(); // 1.7.0
  };
  el.oninput = e => { const d = e.target.dataset; if (d.lat !== undefined) $('#lat-v', el).textContent = e.target.value + ' ms'; if (d.accentCustom !== undefined) { app.saveSettings({ accent: e.target.value, appearanceSetAt: Date.now() }); applyTheme(); const hx = $('[data-accent-hex]', el); if (hx) hx.value = e.target.value; } if (d.accentHex !== undefined) { const c = normHex(e.target.value); if (c) { app.saveSettings({ accent: c, appearanceSetAt: Date.now() }); applyTheme(); } } };
  el.onchange = e => {
    const d = e.target.dataset, v = e.target.value;
    if (d.bg !== undefined) { app.saveSettings({ background: v }); applyTheme(); }
    if (d.theme !== undefined) { app.saveSettings({ theme: v, appearanceSetAt: Date.now() }); import('../fxsync.js').then(m => m.saveAppearanceToProfile()).catch(() => { }); }
    if (d.accentCustom !== undefined || d.accentHex !== undefined) import('../fxsync.js').then(m => m.saveAppearanceToProfile()).catch(() => { });
    if (d.fontsize !== undefined) app.saveSettings({ fontSize: v });
    if (d.layout !== undefined) app.saveSettings({ layout: v });
    if (d.rmotion !== undefined) app.saveSettings({ reducedMotion: v });
    if (d.inspector !== undefined) app.saveSettings({ inspector: e.target.checked });
    if (d.lang !== undefined) app.saveSettings({ language: v });
    if (d.output !== undefined) { app.saveSettings({ outputDeviceId: v }); engine.setOutput(v).then(ok => toast(ok ? 'Output device changed' : 'Could not switch output device')); }
    if (d.lowpower !== undefined) { app.saveSettings({ lowPower: v }); applyTheme(); }
    if (d.input !== undefined) app.saveSettings({ inputDeviceId: v, inputLabel: e.target.selectedOptions[0]?.textContent.replace(/^USB · /, '') || '' });
    if (d.ch !== undefined) app.saveSettings({ recordChannels: +v });
    if (d.countin !== undefined) app.saveSettings({ countIn: +v });
    if (d.lat !== undefined) app.saveSettings({ latencyMs: +v });
    if (d.mon !== undefined) app.saveSettings({ monitoring: e.target.checked });
    if (d.sr !== undefined) { app.saveSettings({ sampleRate: v }); toast('Restart LumaLab to apply'); }
    if (d.lh !== undefined) { app.saveSettings({ latencyHint: v }); if (engine.ctx && !engine.playing) engine.restart(engineOpts()).then(() => toast('Audio buffer applied')); else toast('Applies the next time playback stops'); }
    if (d.autosave !== undefined) app.saveSettings({ autosave: e.target.checked });
    if (d.smoothfx !== undefined) { app.saveSettings({ smoothFx: e.target.checked }); engine.setSmoothFx(e.target.checked); }
  };
}
export { createProject, audioRecord, sheet, $$ };
