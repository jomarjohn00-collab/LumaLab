// 1.6.9 PUBLISH MUSIC — Studio-only publishing in six steps:
//   1 Select a project from your LumaLab Studio  2 Single / EP / Album (+ the album builder)  3 Information
//   4 Artwork (built-in editor)  5 Preview  6 Publish (Public · Followers only · Private · Unlisted · Save as draft)
// Every track is rendered by the Studio's own export pipeline from a Studio project and validated by the server before it
// can be published (supabase/migrations/…_v169_releases.sql). There is no way to pick an audio file here.
import { $, $$, esc, icon, toast, sheet, fmtDate, findSheet, singleFlight } from './dom.js';
import { app, newProject, commit, saveProject } from '../state.js';
import { store } from '../store/db.js';
import { createTrack } from '../model/project.js';
import {
  RELEASE_KINDS, VISIBILITY, CONTENT_TYPES, GENRES, MOODS, LANGUAGES, CREDIT_ROLES, LIMITS, contentDuration, projectType, PROJECT_TYPE_LABEL,
  projectStatus, releasePayload, releaseErrors, moveItem, fmtDur, cleanList, releaseUrl,
} from '../model/publishing.js';
import { newArtwork, normalizeArtwork, drawArtwork, hitLayer, layerBox, textLayer, shapeLayer, TEMPLATES, FONTS, SWATCHES, SHAPES, ART_SIZE, ADJUST_DEFAULTS } from '../model/artwork.js';

const cloudOn = () => !!(window.LUMALAB_CONFIG?.SUPABASE_URL || window.LUMALAB_TEST_CLOUD);
const data = () => import('../releases.js');
const STEPS = ['Project', 'Release', 'Info', 'Artwork', 'Preview', 'Publish'];
const go = v => app.emit('navigate', v);

/** "Sign in to publish" / "Local mode" explanation */
function needAccountSheet(localMode) {
  const s = sheet(`<div class="dlg pub-gate"><div class="perm-ic">${icon('master')}</div>
    <p><b>${localMode ? 'Publishing needs LumaLab cloud' : 'Sign in to publish your music'}</b></p>
    <p class="muted small">${localMode ? 'This build runs in Local mode (no cloud configured), so releases can’t be stored or shared. Your projects stay on this device.' : 'Releases live on your LumaLab profile. Your Studio projects stay on this device and in your own cloud space.'}</p>
    <div class="row-end"><button class="btn ghost" data-c>Close</button>${localMode ? '' : '<button class="btn primary" data-in>Sign in</button>'}</div></div>`, { title: 'Publish music', key: 'publish-gate' });
  if (s.wired) return s; s.wired = true;
  $('[data-c]', s.body).onclick = () => s.close();
  $('[data-in]', s.body)?.addEventListener('click', () => { s.close(); go('account'); });
}

/**
 * Open the publish wizard. o.projectId preselects a Studio project; o.releaseId continues a draft release.
 */
export function openPublish(o = {}) {
  // 1.7.7: one publish wizard at a time — a tap while it is loading (sign-in check, profile, projects) or while it is
  // open reuses it instead of stacking another sheet on top (the "album/EP create opens several dialogs" bug)
  const open = findSheet('publish') || findSheet('publish-gate'); if (open) return Promise.resolve(open);
  return singleFlight('publish', () => openPublishNow(o));
}
async function openPublishNow(o = {}) {
  if (!cloudOn()) return needAccountSheet(true);
  const m = await data();
  const user = await m.signedInUser();
  if (!user) return needAccountSheet(false);
  let profile = null; try { profile = (await (await import('../social.js')).people.mine()).profile; } catch { /* no 1.5 profile */ }
  const projects = (await store.listProjects()).filter(p => !p.archived);
  const st = {
    step: 1, kind: 'single', releaseId: null, sel: [], tracks: [], projects,
    info: { title: '', artist_name: profile?.artist_name || profile?.display_name || profile?.username || '', featured_artists: '', caption: '', description: '', genre: '', mood: '', language: '', content_type: 'song', credits: {} },
    art: null, artImg: null, artUrl: null, visibility: 'public', release_date: '', publishing: false, done: null,
  };
  if (o.releaseId) {
    try {
      const r = await m.getRelease({ id: o.releaseId }); const rel = r?.release; if (!rel) throw new Error('Release not found');
      Object.assign(st, { releaseId: rel.id, kind: rel.kind, visibility: rel.visibility, release_date: rel.release_date || '', artUrl: rel.artwork_url || null, step: 3 });
      Object.assign(st.info, { title: rel.title, artist_name: rel.artist_name || st.info.artist_name, featured_artists: (rel.featured_artists || []).join(', '), caption: rel.caption || '', description: rel.description || '', genre: rel.genre || '', mood: rel.mood || '', language: rel.language || '', content_type: rel.content_type || 'song', credits: rel.credits || {} });
      st.tracks = (r.tracks || []).map(t => ({ projectId: t.origin_project_id, name: t.title, title: t.title, credits: t.credits || {}, render: { status: 'ready', id: t.render_id, duration: t.duration_s, path: t.path } }));
    } catch (e) { toast(e.message); return; }
  } else if (o.projectId) { const p = projects.find(x => x.id === o.projectId); if (p && projectStatus(p, m.localRender(p.id)).eligible) st.sel = [p.id]; }

  const s = sheet('<div class="pub" data-pub></div>', { title: o.releaseId ? 'Continue draft release' : 'Publish music', full: true, cls: 'pub-sheet', key: 'publish', onClose: () => { aborter.abort(); } });
  const aborter = new AbortController();
  const root = $('[data-pub]', s.body);
  let artApi = null;

  const trackFor = pid => st.tracks.find(t => t.projectId === pid);
  const syncTracks = () => { // selected projects → tracklist (keeps renders, titles and credits of projects still selected)
    const keep = st.tracks.filter(t => !t.projectId || st.sel.includes(t.projectId) || st.releaseId);
    for (const pid of st.sel) if (!keep.some(t => t.projectId === pid)) { const p = projects.find(x => x.id === pid); keep.push({ projectId: pid, name: p.name, title: p.name, credits: {}, render: { status: 'idle' } }); }
    st.tracks = keep.filter(t => !t.projectId || st.sel.includes(t.projectId) || (st.releaseId && !st.sel.length));
    if (st.kind === 'single' && st.tracks.length > 1) st.tracks = st.tracks.slice(0, 1);
  };

  /* ---------- rendering queue (starts as soon as the tracklist is known; runs while the user fills in the rest) ---------- */
  let rendering = false;
  async function renderQueue() {
    if (rendering) return; rendering = true;
    try {
      for (const t of st.tracks) {
        if (aborter.signal.aborted) break;
        if (t.render.status === 'ready' || t.render.status === 'rendering' || t.render.status === 'failed') continue;
        const p = projects.find(x => x.id === t.projectId) || (await store.getProject(t.projectId));
        if (!p) { t.render = { status: 'failed', error: 'Project not found on this device' }; paintRenders(); continue; }
        // the project open in the Studio may have unsaved edits: save them first so the render is what you hear
        if (app.project?.id === p.id && app.dirty) await saveProject({ quiet: true });
        const proj = app.project?.id === p.id ? app.project : p;
        t.render = { status: 'rendering', progress: 0, label: 'Starting…' }; paintRenders();
        try {
          const r = await m.renderForPublishing(proj, (k, x, label) => { t.render.progress = x; t.render.label = label; paintRenders(); }, { signal: aborter.signal });
          t.render = { status: 'ready', id: r.id, duration: r.duration, url: r.url || null, reused: !!r.reused };
          if (r.reused) { try { const mine = await m.myRenders(p.id); t.render.path = mine.find(x => x.id === r.id)?.storage_path || null; } catch { } }
        } catch (e) { t.render = { status: 'failed', error: e.code === 'conflict' ? 'The cloud copy of this project was changed elsewhere — open it in the Studio and sync it first.' : (e.message || 'Render failed'), retry: true }; }
        paintRenders();
      }
    } finally { rendering = false; }
    paintFooter();
  }
  const allReady = () => st.tracks.length && st.tracks.every(t => t.render.status === 'ready');
  function renderStrip() {
    if (!st.tracks.length || st.step < 3) return '';
    return `<div class="pub-renders">${st.tracks.map((t, i) => {
      const r = t.render, pc = Math.round((r.progress || 0) * 100);
      return `<div class="pr-row ${r.status}"><span class="pr-n">${i + 1}</span><span class="pr-name">${esc(t.title || t.name)}</span>
        <span class="pr-st">${r.status === 'ready' ? `${icon('check')} ${r.reused ? 'Rendered' : 'Rendered'}${r.duration ? ' · ' + fmtDur(r.duration) : ''}` : r.status === 'failed' ? `<span class="warn">${esc(r.error || 'Failed')}</span> <button class="btn sm" data-retry="${i}">Retry</button>` : r.status === 'rendering' ? `${esc(r.label || 'Rendering…')} ${pc}%` : 'Waiting…'}</span>
        ${r.status === 'rendering' ? `<i class="pr-bar"><i style="width:${pc}%"></i></i>` : ''}</div>`;
    }).join('')}</div>`;
  }
  function paintRenders() { const box = $('.pub-renders', root); if (box) box.outerHTML = renderStrip(); paintFooter(); }

  /* ---------- steps ---------- */
  const head = () => `<ol class="pub-steps">${STEPS.map((n, i) => `<li class="${i + 1 === st.step ? 'on' : i + 1 < st.step ? 'done' : ''}"><b>${i + 1}</b><span>${n}</span></li>`).join('')}</ol>`;
  function projectCard(p) {
    const status = projectStatus(p, m.localRender(p.id)), on = st.sel.includes(p.id), type = projectType(p);
    const color = p.tracks.find(t => p.clips.some(c => c.trackId === t.id))?.color || 'var(--accent)';
    return `<button class="pub-proj ${on ? 'on' : ''} ${status.eligible ? '' : 'off'}" data-proj="${esc(p.id)}" ${status.eligible ? '' : 'disabled'} aria-pressed="${on}">
      <span class="pp-art" style="--c:${esc(color)}">${icon(type === 'beat' ? 'drums' : type === 'vocals' ? 'mic' : 'studio')}${on ? `<i class="pp-num">${st.sel.indexOf(p.id) + 1}</i>` : ''}</span>
      <span class="pp-meta"><b>${esc(p.name)}</b><small>${fmtDur(status.duration || contentDuration(p))} · ${esc(PROJECT_TYPE_LABEL[type])} · ${esc(fmtDate(p.updated))}</small>
      <small class="pp-status ${status.status}">${esc(status.label)}</small></span></button>`;
  }
  function step1() {
    const list = projects.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0));
    const eligible = list.filter(p => projectStatus(p).eligible);
    return `<p class="pub-lead">Select a project from your LumaLab Studio.</p>
      <p class="muted small">Only music made in LumaLab can be published: each track is rendered by the Studio from your project. Tap projects in track order for an EP or album.</p>
      <div class="chips"><button class="chip ${st.multi ? 'on' : ''}" data-multi>${st.multi ? '✓ ' : ''}Select several (EP / album)</button>${st.sel.length ? `<span class="muted small">${st.sel.length} selected</span>` : ''}</div>
      <div class="pub-projs">${list.map(projectCard).join('') || '<p class="muted pad">No Studio projects yet.</p>'}</div>
      ${eligible.length ? '' : '<p class="muted small">Record something first — empty projects can’t be published.</p>'}
      <button class="btn ghost sm" data-newrec>${icon('mic')} Finish a new recording first</button>`;
  }
  function step2() {
    const n = st.tracks.length;
    const builder = st.kind === 'single' ? '' : `<h3>${st.kind === 'ep' ? 'EP' : 'Album'} tracklist <small class="muted">${n} track${n === 1 ? '' : 's'} · ${fmtDur(st.tracks.reduce((a, t) => a + (t.render.duration || contentDuration(projects.find(p => p.id === t.projectId) || {})), 0))}</small></h3>
      <div class="pub-tracklist">${st.tracks.map((t, i) => `<div class="tl-item card" data-ti="${i}">
        <span class="tl-pos">${i + 1}</span>
        <input class="field" data-tt="${i}" value="${esc(t.title)}" maxlength="${LIMITS.title}" aria-label="Track ${i + 1} title">
        <button class="icon-btn sm" data-up="${i}" ${i ? '' : 'disabled'} aria-label="Move up">▲</button><button class="icon-btn sm" data-down="${i}" ${i < n - 1 ? '' : 'disabled'} aria-label="Move down">▼</button>
        <button class="icon-btn sm" data-tcred="${i}" aria-label="Track credits">${icon('users')}</button><button class="icon-btn sm" data-trm="${i}" aria-label="Remove track">${icon('x')}</button>
        <div class="tl-cred" data-tcredbox="${i}" hidden>${CREDIT_ROLES.map(([k, l]) => `<label class="ctl"><span>${l}</span><input class="field" data-tc="${i}:${k}" value="${esc((t.credits[k] || []).join(', '))}" placeholder="Names, comma separated"></label>`).join('')}</div>
      </div>`).join('')}</div>
      <button class="btn sm" data-addproj>${icon('plus')} Add Studio projects</button>
      <label class="ctl"><span>Release date <small class="muted">(optional — hidden until then)</small></span><input class="field" type="date" data-rdate value="${esc(st.release_date)}"></label>`;
    const k = RELEASE_KINDS[st.kind];
    return `<p class="pub-lead">Create a release</p>
      <div class="pub-kinds">${Object.entries(RELEASE_KINDS).map(([key, v]) => `<button class="pub-kind ${st.kind === key ? 'on' : ''}" data-kind="${key}"><b>${v.label}</b><small>${v.blurb}</small></button>`).join('')}</div>
      ${n < k.min || n > k.max ? `<p class="warn small">${k.min === k.max ? `A single has exactly one track.` : `${k.label} needs ${k.min}–${k.max} tracks — you have ${n}.`}</p>` : ''}
      ${builder}`;
  }
  const opt = (list, v, ph) => `<option value="">${ph}</option>${list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  function step3() {
    const i = st.info;
    return `<p class="pub-lead">Add information</p>
      <form class="pub-form" data-info onsubmit="return false">
      <label class="ctl"><span>${st.kind === 'single' ? 'Song title' : `${RELEASE_KINDS[st.kind].label} title`}</span><input class="field" name="title" maxlength="${LIMITS.title}" value="${esc(i.title || (st.tracks[0] && st.kind === 'single' ? st.tracks[0].title : ''))}" required></label>
      <div class="two"><label class="ctl"><span>Artist name</span><input class="field" name="artist_name" maxlength="${LIMITS.artist}" value="${esc(i.artist_name)}"></label>
        <label class="ctl"><span>Featured artists</span><input class="field" name="featured_artists" value="${esc(i.featured_artists)}" placeholder="Comma separated"></label></div>
      <label class="ctl"><span>Caption <small class="muted" data-cc>${(i.caption || '').length}/${LIMITS.caption}</small></span><textarea class="field" name="caption" rows="2" maxlength="${LIMITS.caption}" placeholder="NEW RELEASE OUT NOW! 🎵">${esc(i.caption)}</textarea></label>
      <label class="ctl"><span>Description</span><textarea class="field" name="description" rows="3" maxlength="${LIMITS.description}">${esc(i.description)}</textarea></label>
      <div class="three"><label class="ctl"><span>Genre</span><select class="field" name="genre">${opt(GENRES, i.genre, 'Choose…')}</select></label>
        <label class="ctl"><span>Mood</span><select class="field" name="mood">${opt(MOODS, i.mood, 'Choose…')}</select></label>
        <label class="ctl"><span>Language</span><select class="field" name="language">${opt(LANGUAGES, i.language, 'Choose…')}</select></label></div>
      <label class="ctl"><span>What is it?</span><select class="field" name="content_type">${Object.entries(CONTENT_TYPES).map(([k, l]) => `<option value="${k}" ${k === i.content_type ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <h3>Credits</h3>
      <div class="two">${CREDIT_ROLES.map(([k, l]) => `<label class="ctl"><span>${l} credits</span><input class="field" name="cr_${k}" value="${esc((i.credits[k] || []).join(', '))}" placeholder="Names, comma separated"></label>`).join('')}</div>
      </form>`;
  }
  function readInfo() {
    const f = $('[data-info]', root); if (!f) return;
    const i = st.info; i.title = f.title.value; i.artist_name = f.artist_name.value; i.featured_artists = f.featured_artists.value; i.caption = f.caption.value; i.description = f.description.value;
    i.genre = f.genre.value; i.mood = f.mood.value; i.language = f.language.value; i.content_type = f.content_type.value;
    i.credits = Object.fromEntries(CREDIT_ROLES.map(([k]) => [k, cleanList(f['cr_' + k].value)]));
    if (st.kind === 'single' && st.tracks[0]) st.tracks[0].title = i.title || st.tracks[0].title;
  }
  function step4() { return `<p class="pub-lead">Album artwork</p><p class="muted small">Design it with the LumaLab artwork editor — templates, backgrounds, shapes, text, colours and photo edits.</p><div data-art></div>`; }
  function credLine(c) { return CREDIT_ROLES.filter(([k]) => (c?.[k] || []).length).map(([k, l]) => `<div><small class="muted">${l}</small> ${esc(c[k].join(', '))}</div>`).join(''); }
  function step5() {
    const i = st.info;
    return `<p class="pub-lead">Preview</p>
      <div class="pub-preview card">
        <div class="pv-art">${st.artPreview ? `<img src="${st.artPreview}" alt="Artwork">` : st.artUrl ? `<img src="${esc(st.artUrl)}" alt="Artwork">` : icon('master')}</div>
        <div class="pv-meta"><small class="muted">${RELEASE_KINDS[st.kind].label}${i.genre ? ' · ' + esc(i.genre) : ''}</small><h2>${esc(i.title || 'Untitled')}</h2>
          <p><b>${esc(i.artist_name)}</b>${cleanList(i.featured_artists).length ? ` <span class="muted">feat. ${esc(cleanList(i.featured_artists).join(', '))}</span>` : ''}</p>
          ${i.caption ? `<p class="pv-cap">${esc(i.caption)}</p>` : ''}</div>
      </div>
      <div class="pv-tracks">${st.tracks.map((t, n) => `<div class="pv-track card"><span class="tl-pos">${n + 1}</span><div><b>${esc(t.title)}</b><small class="muted">${t.render.duration ? fmtDur(t.render.duration) : ''}</small>${credLine(t.credits)}</div>
        ${t.render.status === 'ready' && (t.render.url || t.render.path) ? `<audio controls preload="none" data-pv="${n}" ${t.render.url ? `src="${t.render.url}"` : ''}></audio>` : `<small class="muted">${t.render.status === 'failed' ? 'Render failed' : 'Rendering…'}</small>`}</div>`).join('')}</div>
      ${credLine(i.credits) ? `<div class="card pv-credits"><h3>Credits</h3>${credLine(i.credits)}</div>` : ''}
      ${i.description ? `<div class="card"><h3>Description</h3><p class="small">${esc(i.description)}</p></div>` : ''}`;
  }
  function step6() {
    if (st.done) {
      const url = releaseUrl(location.origin + location.pathname, st.done);
      return `<div class="pub-done"><div class="perm-ic">${icon('check')}</div><h2>${st.done.status === 'draft' ? 'Saved as a draft' : 'Published!'}</h2>
        <p class="muted">${st.done.status === 'draft' ? 'Find it in Library → Draft Releases.' : st.done.visibility === 'public' ? 'It’s on your profile, in your Library and eligible for the Home feed.' : st.done.visibility === 'followers' ? 'Your followers can find it on your profile and Home.' : st.done.visibility === 'unlisted' ? 'Only people with the link can open it.' : 'Only you can see it.'}</p>
        <div class="row-gap center">${st.done.status === 'draft' ? '' : `<button class="btn" data-share-done>${icon('share')} Share</button>`}<button class="btn primary" data-view-done>View release</button></div>
        <p class="small muted">Your Studio project is unchanged — keep editing it any time.</p>${st.done.status === 'draft' ? '' : `<p class="small muted mono">${esc(url)}</p>`}</div>`;
    }
    const errs = releaseErrors(releasePayload({ ...st.info, featured_artists: st.info.featured_artists, kind: st.kind, visibility: st.visibility, tracks: st.tracks.map(t => ({ ...t, render_id: t.render.id || (t.render.status === 'ready' ? 'x' : null) })) }), { forDraft: false });
    return `<p class="pub-lead">Publish</p>
      <div class="pub-vis">${Object.entries(VISIBILITY).map(([k, v]) => `<label class="pub-visopt ${st.visibility === k ? 'on' : ''}"><input type="radio" name="vis" value="${k}" ${st.visibility === k ? 'checked' : ''}><b>${v.label}</b><small>${v.blurb}</small></label>`).join('')}</div>
      ${errs.length ? `<ul class="warn small pub-errs">${errs.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
      ${allReady() ? '' : '<p class="muted small">Publishing unlocks when every track has rendered.</p>'}`;
  }

  /* ---------- paint ---------- */
  function paintFooter() {
    const f = $('.pub-foot', root); if (!f) return;
    const k = RELEASE_KINDS[st.kind];
    let next = true, label = 'Next';
    if (st.step === 1) next = st.sel.length > 0 || (st.releaseId && st.tracks.length);
    if (st.step === 2) next = st.tracks.length >= k.min && st.tracks.length <= k.max;
    if (st.step === 3) { next = true; }
    if (st.step === 6) { if (st.done) { f.innerHTML = `<span class="spacer"></span><button class="btn primary" data-close>Done</button>`; return; }
      const errs = releaseErrors(releasePayload({ ...st.info, kind: st.kind, visibility: st.visibility, tracks: st.tracks.map(t => ({ ...t, render_id: t.render.id })) }));
      f.innerHTML = `<button class="btn ghost" data-back>Back</button><span class="spacer"></span><button class="btn" data-draft ${st.publishing || !st.tracks.some(t => t.render.status === 'ready') && st.tracks.length ? 'disabled' : ''}>Save as draft</button><button class="btn primary" data-publish ${st.publishing || errs.length || !allReady() ? 'disabled' : ''}>${st.publishing ? 'Publishing…' : 'Publish'}</button>`;
      return; }
    f.innerHTML = `${st.step > 1 ? '<button class="btn ghost" data-back>Back</button>' : '<span></span>'}<span class="spacer"></span><button class="btn primary" data-next ${next ? '' : 'disabled'}>${label}</button>`;
  }
  function paint() {
    root.innerHTML = `${head()}${renderStrip()}<div class="pub-body">${[step1, step2, step3, step4, step5, step6][st.step - 1]()}</div><div class="pub-foot"></div>`;
    paintFooter();
    if (st.step === 4) artApi = artworkEditor($('[data-art]', root), st);
    if (st.step === 5) for (const a of $$('audio[data-pv]', root)) { const t = st.tracks[+a.dataset.pv]; if (!a.src && t.render.path) m.audioUrl(t.render.path).then(u => { a.src = u; }).catch(() => { }); }
    $('.pub-body', root)?.scrollTo?.(0, 0);
  }
  async function leaveStep() {
    if (st.step === 3) readInfo();
    if (st.step === 4 && artApi) { st.art = artApi.doc(); st.artPreview = artApi.preview(); }
  }

  root.addEventListener('input', e => {
    const tt = e.target.dataset.tt; if (tt !== undefined) { st.tracks[+tt].title = e.target.value; return; }
    const tc = e.target.dataset.tc; if (tc) { const [i, k] = tc.split(':'); st.tracks[+i].credits[k] = cleanList(e.target.value); return; }
    if (e.target.matches('[data-rdate]')) st.release_date = e.target.value;
    if (e.target.name === 'caption') { const c = $('[data-cc]', root); if (c) c.textContent = `${e.target.value.length}/${LIMITS.caption}`; }
  });
  root.addEventListener('change', e => { if (e.target.name === 'vis') { st.visibility = e.target.value; $$('.pub-visopt', root).forEach(l => l.classList.toggle('on', $('input', l).checked)); paintFooter(); } });
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.proj) {
      const id = b.dataset.proj, i = st.sel.indexOf(id);
      if (i >= 0) st.sel.splice(i, 1); else { if (!st.multi) st.sel = []; st.sel.push(id); }
      paint(); return;
    }
    if (b.dataset.multi !== undefined) { st.multi = !st.multi; if (!st.multi) st.sel = st.sel.slice(0, 1); paint(); return; }
    if (b.dataset.newrec !== undefined) { s.close(); await newProject(); commit('Add track', p => createTrack(p, 'audio', 'Vocals')); go('studio'); toast('Record your song, then Create → Publish music'); return; }
    if (b.dataset.kind) { st.kind = b.dataset.kind; st.multi = st.kind !== 'single'; syncTracks(); paint(); return; }
    if (b.dataset.up) { st.tracks = moveItem(st.tracks, +b.dataset.up, +b.dataset.up - 1); st.sel = st.tracks.map(t => t.projectId); paint(); return; }
    if (b.dataset.down) { st.tracks = moveItem(st.tracks, +b.dataset.down, +b.dataset.down + 1); st.sel = st.tracks.map(t => t.projectId); paint(); return; }
    if (b.dataset.trm) { const t = st.tracks.splice(+b.dataset.trm, 1)[0]; st.sel = st.sel.filter(x => x !== t.projectId); paint(); return; }
    if (b.dataset.tcred) { const box = $(`[data-tcredbox="${b.dataset.tcred}"]`, root); box.hidden = !box.hidden; return; }
    if (b.dataset.addproj !== undefined) { st.multi = true; st.step = 1; paint(); return; }
    if (b.dataset.retry) { const t = st.tracks[+b.dataset.retry]; t.render = { status: 'idle' }; paintRenders(); renderQueue(); return; }
    if (b.dataset.back !== undefined) { await leaveStep(); st.step = Math.max(1, st.step - 1); paint(); return; }
    if (b.dataset.next !== undefined) {
      await leaveStep();
      if (st.step === 1) { if (st.sel.length > 1 && st.kind === 'single') st.kind = st.sel.length > 8 ? 'album' : 'ep'; syncTracks(); }
      if (st.step === 2) { syncTracks(); renderQueue(); }
      if (st.step === 3) { const e2 = releaseErrors(releasePayload({ ...st.info, kind: st.kind, tracks: st.tracks.map(t => ({ ...t, render_id: 'pending' })) }), { forDraft: true }); if (e2.length) return toast(e2[0]); }
      st.step = Math.min(6, st.step + 1); paint(); return;
    }
    if (b.dataset.close !== undefined) { s.close(); return; }
    if (b.dataset.publish !== undefined || b.dataset.draft !== undefined) return publish(b.dataset.draft !== undefined);
    if (b.dataset.viewDone !== undefined) { s.close(); (await import('./feed.js')).openRelease({ id: st.done.id }); return; }
    if (b.dataset.shareDone !== undefined) { (await import('./feed.js')).shareRelease(st.done); return; }
  });

  async function publish(asDraft) {
    if (st.publishing) return;
    const tracks = st.tracks.filter(t => t.render.status === 'ready');
    const payload = releasePayload({ ...st.info, id: st.releaseId, kind: st.kind, visibility: st.visibility, release_date: st.release_date, status: asDraft ? 'draft' : 'published', artwork_url: st.artUrl,
      tracks: (asDraft ? tracks : st.tracks).map(t => ({ render_id: t.render.id, title: t.title, credits: t.credits })) });
    const errs = releaseErrors(payload); if (errs.length) return toast(errs[0]);
    st.publishing = true; paintFooter();
    try {
      if (st.art) { // the artwork made in the editor (exported at full size) is attached to the release
        const blob = await renderArtworkBlob(st.art, st.artImg);
        if (blob) payload.artwork_url = st.artUrl = await m.uploadArtwork(blob);
      }
      const id = await m.publishRelease(payload);
      st.releaseId = id;
      st.done = { id, status: payload.status, visibility: payload.visibility, title: payload.title, artist_name: payload.artist_name };
      toast(asDraft ? 'Draft saved' : 'Published');
      app.emit('releases-changed');
    } catch (e) { toast(e.message || 'Publishing failed'); }
    st.publishing = false; paint();
  }

  paint();
  if (st.step >= 3) renderQueue();
}

/* =============================== artwork editor =============================== */
async function renderArtworkBlob(doc, img, size = ART_SIZE) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  drawArtwork(cv.getContext('2d'), doc, size, img);
  return new Promise(res => cv.toBlob(b => res(b), 'image/jpeg', 0.9));
}

/** the editor, mounted in `box`; st.art (document) and st.artImg (background photo) live on the wizard state */
export function artworkEditor(box, st) {
  let doc = st.art ? normalizeArtwork(st.art) : newArtwork(st.info.title, st.info.artist_name, 'studio');
  let sel = doc.layers.findIndex(l => l.kind === 'text'), tab = 'templates', raf = 0;
  box.innerHTML = `<div class="art-ed">
    <div class="art-stage"><canvas width="720" height="720" aria-label="Artwork preview"></canvas></div>
    <div class="seg-tabs art-tabs">${[['templates', 'Templates'], ['bg', 'Background'], ['text', 'Text'], ['shapes', 'Shapes'], ['photo', 'Photo']].map(([k, l]) => `<button class="chip" data-atab="${k}">${l}</button>`).join('')}</div>
    <div class="art-panel"></div></div>`;
  const cv = $('canvas', box), g = cv.getContext('2d'), panel = $('.art-panel', box);
  const draw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { drawArtwork(g, doc, cv.width, st.artImg); const l = doc.layers[sel]; if (l) { const bx = layerBox(l), S = cv.width; g.save(); g.strokeStyle = 'rgba(255,255,255,.9)'; g.setLineDash([8, 6]); g.lineWidth = 2; g.strokeRect(bx.x0 * S, bx.y0 * S, (bx.x1 - bx.x0) * S, (bx.y1 - bx.y0) * S); g.restore(); } }); };
  const sw = (key, val) => `<div class="art-sw">${SWATCHES.map(c => `<button class="acc ${c === val ? 'on' : ''}" style="--c:${c}" data-sw="${key}" data-c="${c}" aria-label="${c}"></button>`).join('')}<input type="color" class="acc-pick" data-swc="${key}" value="${val}"></div>`;
  const range = (key, label, val, min, max, step = 1) => `<label class="ctl art-r"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-r="${key}"></label>`;
  function layerControls(l) {
    if (!l) return '<p class="muted small">Tap a layer on the artwork to edit it.</p>';
    if (l.kind === 'text') return `<label class="ctl"><span>Text</span><input class="field" data-t="text" maxlength="80" value="${esc(l.text)}"></label>
      <div class="row-gap wrap"><select class="field sm" data-t="font">${FONTS.map(([k, n]) => `<option value="${k}" ${l.font === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <select class="field sm" data-t="align">${['left', 'center', 'right'].map(a => `<option ${l.align === a ? 'selected' : ''}>${a}</option>`).join('')}</select>
      <button class="chip ${l.upper ? 'on' : ''}" data-tog="upper">AA</button><button class="chip ${l.shadow ? 'on' : ''}" data-tog="shadow">Shadow</button><button class="chip ${l.weight >= 700 ? 'on' : ''}" data-tog="bold">Bold</button></div>
      ${sw('layer', l.color)}${range('size', 'Size', l.size, 0.02, 0.25, 0.005)}${range('rotation', 'Rotation', l.rotation, -180, 180)}${range('opacity', 'Opacity', l.opacity, 0.1, 1, 0.05)}
      <div class="row-gap"><button class="btn sm" data-lay="front">Bring to front</button><button class="btn sm danger" data-lay="del">${icon('trash')} Delete</button></div>`;
    return `${sw('layer', l.color)}${range('size', 'Size', l.size, 0.05, 1.4, 0.01)}${range('rotation', 'Rotation', l.rotation, -180, 180)}${range('opacity', 'Opacity', l.opacity, 0.1, 1, 0.05)}
      <div class="row-gap"><button class="btn sm" data-lay="front">Bring to front</button><button class="btn sm danger" data-lay="del">${icon('trash')} Delete</button></div>`;
  }
  function paintPanel() {
    $$('[data-atab]', box).forEach(b => b.classList.toggle('on', b.dataset.atab === tab));
    const l = doc.layers[sel];
    if (tab === 'templates') panel.innerHTML = `<div class="art-tpls">${Object.entries(TEMPLATES).map(([k, t]) => `<button class="art-tpl ${doc.template === k ? 'on' : ''}" data-tpl="${k}"><canvas width="120" height="120"></canvas><small>${t.label}</small></button>`).join('')}</div>`;
    if (tab === 'bg') { const b = doc.bg; panel.innerHTML = `<div class="chips">${[['solid', 'Solid'], ['gradient', 'Gradient'], ['image', 'Photo']].map(([k, n]) => `<button class="chip ${b.type === k ? 'on' : ''}" data-bgt="${k}">${n}</button>`).join('')}</div>
      <small class="muted">Colour 1</small>${sw('bg0', b.colors[0])}${b.type === 'gradient' ? `<small class="muted">Colour 2</small>${sw('bg1', b.colors[1])}${range('angle', 'Angle', b.angle, 0, 360)}` : ''}`; }
    if (tab === 'text') panel.innerHTML = `<button class="btn sm" data-add-text>${icon('plus')} Add text</button>${l?.kind === 'text' ? layerControls(l) : '<p class="muted small">Select a text on the artwork, or add one.</p>'}`;
    if (tab === 'shapes') panel.innerHTML = `<div class="chips">${SHAPES.map(s => `<button class="chip" data-add-shape="${s}">${s}</button>`).join('')}</div>${l?.kind === 'shape' ? layerControls(l) : '<p class="muted small">Add a shape, or select one on the artwork.</p>'}`;
    if (tab === 'photo') { const A = doc.bg.adjust; panel.innerHTML = `<div class="row-gap"><button class="btn sm" data-photo>${icon('upload')} ${st.artImg ? 'Change photo' : 'Choose photo'}</button>${st.artImg ? '<button class="btn ghost sm" data-nophoto>Remove</button>' : ''}</div>
      ${st.artImg ? `${range('zoom', 'Zoom', A.zoom, 1, 4, 0.05)}${range('x', 'Position ←→', A.x, -1, 1, 0.02)}${range('y', 'Position ↑↓', A.y, -1, 1, 0.02)}${range('brightness', 'Brightness', A.brightness, 30, 170)}${range('contrast', 'Contrast', A.contrast, 30, 170)}${range('saturate', 'Saturation', A.saturate, 0, 200)}${range('grayscale', 'Black & white', A.grayscale, 0, 100)}${range('blur', 'Blur', A.blur, 0, 20, 0.5)}${range('darken', 'Darken', A.darken, 0, 80)}` : '<p class="muted small">Use a photo as the background and edit it here (crop, zoom, brightness, contrast, saturation, black & white, blur).</p>'}`; }
    if (tab === 'templates') for (const c of $$('.art-tpl canvas', panel)) { const k = c.parentElement.dataset.tpl; drawArtwork(c.getContext('2d'), newArtwork(st.info.title, st.info.artist_name, k), 120, k === 'photo' ? st.artImg : null); }
  }
  const setLayer = (k, v) => { const l = doc.layers[sel]; if (!l) return; l[k] = v; doc = normalizeArtwork(doc); draw(); };
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.atab) { tab = b.dataset.atab; return paintPanel(); }
    if (b.dataset.tpl) { const keepImg = doc.bg.type === 'image'; doc = newArtwork(st.info.title, st.info.artist_name, b.dataset.tpl); if (keepImg && st.artImg && b.dataset.tpl !== 'photo') { /* template chosen without photo */ } sel = doc.layers.findIndex(l => l.kind === 'text'); draw(); return paintPanel(); }
    if (b.dataset.bgt) { doc.bg.type = b.dataset.bgt; if (b.dataset.bgt === 'image' && !st.artImg) { tab = 'photo'; } draw(); return paintPanel(); }
    if (b.dataset.sw) { const c = b.dataset.c; if (b.dataset.sw === 'layer') setLayer('color', c); else { doc.bg.colors[b.dataset.sw === 'bg0' ? 0 : 1] = c; if (b.dataset.sw === 'bg0' && doc.bg.type === 'solid') doc.bg.colors[1] = c; draw(); } return paintPanel(); }
    if (b.dataset.tog) { const l = doc.layers[sel]; if (!l) return; if (b.dataset.tog === 'bold') l.weight = l.weight >= 700 ? 400 : 800; else l[b.dataset.tog] = !l[b.dataset.tog]; draw(); return paintPanel(); }
    if (b.dataset.lay === 'del') { doc.layers.splice(sel, 1); sel = -1; draw(); return paintPanel(); }
    if (b.dataset.lay === 'front') { const [l] = doc.layers.splice(sel, 1); doc.layers.push(l); sel = doc.layers.length - 1; draw(); return; }
    if (b.dataset.addText !== undefined) { doc.layers.push(textLayer('Your text', { y: 0.5 + (doc.layers.length % 5) * 0.05 })); sel = doc.layers.length - 1; draw(); return paintPanel(); }
    if (b.dataset.addShape) { doc.layers.splice(0, 0, shapeLayer(b.dataset.addShape, { size: b.dataset.addShape === 'line' || b.dataset.addShape === 'wave' ? 1 : 0.35, color: doc.layers.find(l => l.kind === 'shape')?.color || '#f31b2c' })); sel = 0; draw(); return paintPanel(); }
    if (b.dataset.photo !== undefined) {
      const { pickAndCrop } = await import('./artist.js'); const blob = await pickAndCrop('artwork'); if (!blob) return;
      const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode().catch(() => { });
      st.artImg = img; doc.bg.type = 'image'; doc.bg.adjust = { ...ADJUST_DEFAULTS, darken: 20 }; draw(); return paintPanel();
    }
    if (b.dataset.nophoto !== undefined) { st.artImg = null; doc.bg.type = 'gradient'; draw(); return paintPanel(); }
  });
  box.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.swc) { if (t.dataset.swc === 'layer') setLayer('color', t.value); else { doc.bg.colors[t.dataset.swc === 'bg0' ? 0 : 1] = t.value; if (t.dataset.swc === 'bg0' && doc.bg.type === 'solid') doc.bg.colors[1] = t.value; draw(); } return; }
    if (t.dataset.t) { setLayer(t.dataset.t, t.value); return; }
    if (t.dataset.r) { const k = t.dataset.r, v = +t.value; if (k === 'angle') { doc.bg.angle = v; draw(); } else if (k in ADJUST_DEFAULTS) { doc.bg.adjust[k] = v; draw(); } else setLayer(k, v); }
  });
  box.addEventListener('change', e => { if (e.target.dataset.t) setLayer(e.target.dataset.t, e.target.value); });
  // tap selects a layer, drag moves it (fractions of the square)
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, i = hitLayer(doc, x, y);
    sel = i; if (i >= 0) { tab = doc.layers[i].kind === 'text' ? 'text' : 'shapes'; drag = { x, y, lx: doc.layers[i].x, ly: doc.layers[i].y }; cv.setPointerCapture(e.pointerId); }
    draw(); paintPanel();
  });
  cv.addEventListener('pointermove', e => { if (!drag || sel < 0) return; const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height; doc.layers[sel].x = drag.lx + x - drag.x; doc.layers[sel].y = drag.ly + y - drag.y; draw(); });
  cv.addEventListener('pointerup', () => { drag = null; doc = normalizeArtwork(doc); });
  draw(); paintPanel();
  return { doc: () => normalizeArtwork(doc), preview: () => { const c = document.createElement('canvas'); c.width = c.height = 480; drawArtwork(c.getContext('2d'), doc, 480, st.artImg); return c.toDataURL('image/jpeg', 0.85); } };
}
