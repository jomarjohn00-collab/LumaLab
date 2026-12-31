// 1.7.4 saving and project flow (modelled on the flow in the user's reference video):
//  • the studio's cloud button opens Project Actions (Save · Save & Auto-Mix · Publish · Export · Project page)
//  • the first manual Save of a project opens New Project: cover, Name, Description (0/250), Mastering, Genres, Additional settings, ✓
//  • after saving, a "Project saved · View" bar opens the Project page: cover, name, owner, collaborators, Current Version
//    (Studio · Export · Publish) and Version History (Restore / Open as copy)
//  • the Mastering sheet: on/off, Reset, EQ, 8 preset tiles, Intensity (Light · Normal · Heavy), a preview player with the
//    song's waveform (plays the real mix through the mastering stage), Apply
import { $, $$, esc, icon, sheet, toast, menu, confirmDlg, fmtDate, fmtTime } from './dom.js';
import { app, commit, saveProject, openProject, restoreVersion } from '../state.js';
import { store } from '../store/db.js';
import { engine } from '../audio/engine.js';
import { projectDuration } from '../model/project.js';
import { MASTERING_PRESETS, QUICK_MASTERS, INTENSITY_STEPS, intensityLabel } from '../model/mastering-def.js';
import { PROJECT_GENRES, MAX_GENRES, DESC_MAX, NAME_MAX, needsDetails, isDefaultName, cleanGenres, detailsError, applyDetails } from '../model/project-details.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { syncStatus, syncLabel } from '../sync.js';

const go = v => app.emit('navigate', v);
const TILE_ICON = {
  Universal: '<path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/>',
  Fire: '<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>',
  Clarity: '<path d="M6 4h12l3 5-9 11L3 9z"/><path d="M3 9h18M9 4l3 16 3-16"/>',
  Tape: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="8.5" cy="12" r="2"/><circle cx="15.5" cy="12" r="2"/><path d="M8.5 14h7"/>',
  Natural: '<path d="M12 20V10M12 10c0-4 3-6 7-6 0 4-3 6-7 6zM12 13c0-3-2-5-6-5 0 3 2 5 6 5z"/>',
  Spatial: '<circle cx="12" cy="12" r="3"/><path d="M12 5a7 7 0 1 1-7 7M12 2a10 10 0 1 1-10 10"/>',
  Cinematic: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="7.5" r="1.6"/><circle cx="12" cy="16.5" r="1.6"/><circle cx="7.5" cy="12" r="1.6"/><circle cx="16.5" cy="12" r="1.6"/>',
  Punch: '<path d="M12 2l2.2 6.6H21l-5.5 4 2.1 6.6L12 15.2 6.4 19.2l2.1-6.6L3 8.6h6.8z"/>',
};
const tileSvg = k => `<svg viewBox="0 0 24 24" class="mt-ic" aria-hidden="true">${TILE_ICON[k] || TILE_ICON.Universal}</svg>`;

/* ---------------- snackbar ---------------- */
export function snack(text, action, onAction, ms = 5000) {
  document.querySelector('.ll-snack')?.remove();
  const el = document.createElement('div'); el.className = 'll-snack'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
  document.body.appendChild(el); requestAnimationFrame(() => el.classList.add('show'));
  const kill = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
  if (action) el.querySelector('button').onclick = () => { kill(); onAction?.(); };
  setTimeout(kill, ms);
  return el;
}

/* ---------------- saving ---------------- */
/** Save button: the first manual save asks for the project's details, later saves are one tap */
export async function saveFlow({ ask } = {}) {
  const p = app.project; if (!p) return toast('Open a project first');
  if (app.readOnly) return toast('This project is read-only');
  if (ask ?? needsDetails(p)) return newProjectSheet({ onSaved: () => saved() });
  await saveProject(); saved();
}
function saved() { const id = app.project?.id; snack('Project saved', 'View', () => openProjectPage(id)); }

export function openProjectActions() {
  if (!app.project) return toast('Open a project first');
  const s = sheet(`<div class="pact">
      <button class="pact-row" data-a="save">${icon('cloud')}<span><b>Save</b><small>${app.dirty ? 'Unsaved changes' : 'Everything is saved'}</small><small class="sync-row" data-syncrow><i class="dot ${syncStatus()}"></i>${esc(syncLabel())}</small></span></button>
      <button class="pact-row" data-a="automix">${icon('sparkle')}<span><b>Save &amp; Auto-Mix</b><small>Balance the mix, keep the version before</small></span></button>
      <button class="pact-row" data-a="publish">${icon('globe')}<span><b>Publish</b><small>Release as a single, EP or album</small></span></button>
      <button class="pact-row" data-a="export">${icon('download')}<span><b>Export</b><small>WAV, MP3, FLAC or stems</small></span></button>
      <button class="pact-row" data-a="details">${icon('edit')}<span><b>Project details</b><small>Name, cover, description, genres</small></span></button>
      <button class="pact-row" data-a="page">${icon('folder')}<span><b>Project page</b><small>Versions and collaborators</small></span></button>
    </div>`, { title: 'Project Actions', cls: 'pact-sheet' });
  s.body.onclick = async e => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return; s.close();
    if (a === 'save') return saveFlow();
    if (a === 'automix') return import('./automix.js').then(m => m.openAutoMix({ fromSave: true }));
    if (a === 'publish') { if (app.dirty) await saveProject({ quiet: true }); return import('./publish.js').then(m => m.openPublish({ projectId: app.project.id })); }
    if (a === 'export') return import('./exporter.js').then(m => m.openExportSheet());
    if (a === 'details') return newProjectSheet({ edit: true, onSaved: () => toast('Project details saved') });
    if (a === 'page') { if (app.dirty) await saveProject({ quiet: true }); return openProjectPage(app.project.id); }
  };
  return s;
}

/* ---------------- New Project / details ---------------- */
async function coverDataUrl() {
  const { pickAndCrop } = await import('./artist.js');
  const blob = await pickAndCrop('artwork'); if (!blob) return null;
  const img = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = c.height = 400;
  c.getContext('2d').drawImage(img, 0, 0, 400, 400);
  return c.toDataURL('image/jpeg', 0.82);
}
export function newProjectSheet({ edit = false, onSaved } = {}) {
  const p = app.project; if (!p) return;
  const st = { name: isDefaultName(p.name) && !edit ? '' : p.name, description: p.description || '', genres: cleanGenres(p.genres), cover: p.cover || null, bpm: p.bpm, key: p.key, scale: p.scale };
  const s = sheet(`<div class="newproj">
      <button type="button" class="np-cover" data-cover aria-label="Choose a cover image">${st.cover ? `<img src="${esc(st.cover)}" alt="">` : icon('note')}<i>${icon('edit')}</i></button>
      <label class="np-f"><span>Name</span><input class="field" data-name maxlength="${NAME_MAX}" placeholder="Untitled" value="${esc(st.name)}" autocomplete="off"></label>
      <label class="np-f"><span>Description <em data-dc>${st.description.length}/${DESC_MAX}</em></span><textarea class="field" data-desc rows="4" maxlength="${DESC_MAX}" placeholder="What is this song about?">${esc(st.description)}</textarea></label>
      <div class="np-f"><span>Mastering</span><button type="button" class="np-row" data-mastering>${icon('sliders')}<b data-mlabel></b>${icon('chevron')}</button></div>
      <div class="np-f"><span>Genres <em data-gc></em></span><div class="np-genres">${PROJECT_GENRES.map(g => `<button type="button" class="chip np-g ${st.genres.includes(g) ? 'on' : ''}" data-g="${esc(g)}" aria-pressed="${st.genres.includes(g)}">${esc(g)}</button>`).join('')}</div>
        <small class="muted">Choose the right genre to find your target audience.</small></div>
      <details class="np-more"><summary>Additional settings</summary>
        <div class="np-grid"><label class="np-f"><span>Tempo (BPM)</span><input class="field" type="number" min="40" max="240" data-bpm value="${st.bpm}"></label>
        <label class="np-f"><span>Key</span><select class="field" data-key>${NOTE_NAMES.map((n, i) => `<option value="${i}" ${i === st.key ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="np-f"><span>Scale</span><select class="field" data-scale><option value="major" ${st.scale === 'major' ? 'selected' : ''}>Major</option><option value="minor" ${st.scale === 'minor' ? 'selected' : ''}>Minor</option></select></label></div>
      </details>
      <p class="warn small" data-err hidden></p>
    </div>`, { title: edit ? 'Project details' : 'New Project', full: true, cls: 'np-sheet' });
  // ✓ in the header, like the reference
  const head = $('.sheet-head', s.el), okB = document.createElement('button');
  okB.className = 'icon-btn np-ok'; okB.setAttribute('aria-label', 'Save project'); okB.dataset.npok = ''; okB.innerHTML = icon('check');
  head.insertBefore(okB, $('.sheet-close', head));
  const q = sel => $(sel, s.body);
  const mLabel = () => { const m = app.project.mastering; q('[data-mlabel]').textContent = m?.enabled ? `${m.preset} · ${intensityLabel(m.intensity ?? 50)}` : 'None'; };
  const gCount = () => { q('[data-gc]').textContent = `${st.genres.length}/${MAX_GENRES}`; };
  mLabel(); gCount();
  s.body.addEventListener('input', e => { if (e.target.matches('[data-desc]')) q('[data-dc]').textContent = `${e.target.value.length}/${DESC_MAX}`; });
  s.body.addEventListener('click', async e => {
    const g = e.target.closest('[data-g]');
    if (g) { const v = g.dataset.g, on = st.genres.includes(v); if (!on && st.genres.length >= MAX_GENRES) return toast(`Pick up to ${MAX_GENRES} genres`); st.genres = on ? st.genres.filter(x => x !== v) : [...st.genres, v]; g.classList.toggle('on', !on); g.setAttribute('aria-pressed', String(!on)); gCount(); return; }
    if (e.target.closest('[data-cover]')) { const url = await coverDataUrl(); if (url) { st.cover = url; q('[data-cover]').innerHTML = `<img src="${url}" alt=""><i>${icon('edit')}</i>`; } return; }
    if (e.target.closest('[data-mastering]')) return masteringSheet({ onApply: mLabel });
  });
  okB.onclick = async () => {
    const d = { name: q('[data-name]').value, description: q('[data-desc]').value, genres: st.genres, cover: st.cover };
    const err = detailsError(d); const eb = q('[data-err]');
    if (err) { eb.textContent = err; eb.hidden = false; q('[data-name]').focus(); return; }
    const bpm = Math.max(40, Math.min(240, Math.round(+q('[data-bpm]').value || app.project.bpm))), key = +q('[data-key]').value, scale = q('[data-scale]').value;
    commit(edit ? 'Project details' : 'New project details', pr => { applyDetails(pr, d); pr.bpm = bpm; pr.key = key; pr.scale = scale; });
    await saveProject(); s.close(); onSaved?.();
  };
  setTimeout(() => { if (!st.name) q('[data-name]')?.focus(); }, 80);
  return s;
}

/* ---------------- Project page ---------------- */
export async function openProjectPage(id = app.project?.id) {
  let p = app.project?.id === id ? app.project : await store.getProject(id);
  if (!p) return toast('Project not found');
  let user = null; try { const c = await import('../cloud.js'); user = (await c.auth?.user?.()) || null; } catch { /* local mode */ }
  const s = sheet('<div class="ppage" data-pp></div>', { title: 'Project', full: true, cls: 'pp-sheet' });
  const body = $('[data-pp]', s.body);
  const render = async () => {
    p = app.project?.id === id ? app.project : await store.getProject(id);
    const vers = await store.listVersions(id);
    const me = user?.user_metadata?.username || user?.email?.split('@')[0] || 'You';
    const collab = p.cloud?.members || [];
    body.innerHTML = `<div class="pp-head"><span class="pp-cover">${p.cover ? `<img src="${esc(p.cover)}" alt="">` : icon('note')}</span>
        <div><h3>${esc(p.name)}</h3><small class="muted">${icon('user')} ${esc(me)}${p.genres?.length ? ' · ' + esc(p.genres.join(', ')) : ''}</small>${p.description ? `<p class="small">${esc(p.description)}</p>` : ''}</div></div>
      <h4>Collaborators</h4>
      <div class="pp-collab">${collab.length ? collab.map(m => `<span class="av sm" title="${esc(m.username || '')}"><b>${esc((m.username || '?')[0].toUpperCase())}</b></span>`).join('') : `<span class="av sm"><b>${esc(me[0].toUpperCase())}</b></span>`}
        <button class="btn ghost sm" data-invite>${icon('userPlus')} Invite</button></div>
      <h4>Current Version</h4>
      <div class="pp-ver cur"><div><b>${fmtDate(p.updated || Date.now())}</b><small class="muted">${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'} · ${fmtTime(projectDuration(p), false)}${p.mastering?.enabled ? ` · mastered (${esc(p.mastering.preset)})` : ''}</small></div>
        <div class="pp-acts"><button class="icon-btn" data-export aria-label="Export">${icon('download')}</button><button class="icon-btn" data-publish aria-label="Publish">${icon('globe')}</button><button class="btn primary sm" data-studio>${icon('studio')} Studio</button></div></div>
      <h4>Version History</h4>
      <div class="pp-list">${vers.length ? vers.map(v => `<div class="pp-ver"><div><b>${fmtDate(v.time)}</b><small class="muted">${esc(v.reason === 'manual' ? 'Saved' : v.reason === 'auto' ? 'Auto-save' : v.reason)} · ${v.tracks} track${v.tracks === 1 ? '' : 's'}</small></div><button class="icon-btn" data-vmenu="${esc(v.vid)}" aria-label="Version options">${icon('dots')}</button></div>`).join('') : '<p class="small muted">Each save keeps a version here (up to 30).</p>'}</div>`;
  };
  await render();
  body.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.studio !== undefined) { if (app.project?.id !== id) await openProject(p); s.close(); go('studio'); return; }
    if (b.dataset.export !== undefined) { if (app.project?.id !== id) await openProject(p); return import('./exporter.js').then(m => m.openExportSheet()); }
    if (b.dataset.publish !== undefined) return import('./publish.js').then(m => m.openPublish({ projectId: id }));
    if (b.dataset.invite !== undefined) { const { inviteSheet } = await import('./social.js'); return inviteSheet(p); }
    if (b.dataset.vmenu) return menu(b, [
      { label: 'Restore this version', icon: 'history', action: async () => { if (!(await confirmDlg('Restore this version?', 'The current state is kept in the history first.', { ok: 'Restore' }))) return; await restoreVersion(b.dataset.vmenu); toast('Version restored'); render(); } },
      { label: 'Open as a copy', icon: 'copy', action: async () => { const c = await restoreVersion(b.dataset.vmenu, { asCopy: true }); await openProject(c); s.close(); go('studio'); toast(`Opened copy “${c.name}”`); } },
    ]);
  };
  return s;
}

/* ---------------- Mastering ---------------- */
/** peaks of the song for the preview waveform (clip audio, pre-mix), `n` bins over the whole song */
async function songPeaks(p, n = 160) {
  const dur = Math.max(1, projectDuration(p)), out = new Float32Array(n);
  for (const c of p.clips) {
    if (c.kind !== 'audio') continue;
    const b = await engine.loadAudio(c.audioId).catch(() => null); if (!b) continue;
    const d = b.getChannelData(0), sr = b.sampleRate;
    for (let i = 0; i < n; i++) {
      const t0 = i * dur / n, t1 = (i + 1) * dur / n; if (t1 < c.start || t0 > c.start + c.duration) continue;
      const a = Math.max(0, Math.floor((Math.max(t0, c.start) - c.start + c.offset) * sr)), z = Math.min(d.length, Math.floor((Math.min(t1, c.start + c.duration) - c.start + c.offset) * sr));
      let m = 0; for (let k = a; k < z; k += 16) { const v = Math.abs(d[k]); if (v > m) m = v; }
      out[i] = Math.max(out[i], m * (c.gain ?? 1));
    }
  }
  const mx = Math.max(1e-6, ...out); return [...out].map(v => v / mx);
}
export function masteringSheet({ onApply } = {}) {
  const p = app.project; if (!p) return toast('Open a project first');
  const orig = structuredClone(p.mastering || {});
  // opening Mastering turns it on for the audition; Apply keeps it, closing without Apply restores what was there
  const cur = { enabled: true, preset: QUICK_MASTERS.includes(orig.preset) ? orig.preset : 'Universal', intensity: orig.intensity ?? 50 };
  let applied = false, raf = 0, startedHere = false;
  const s = sheet(`<div class="mst">
      <div class="mst-top"><label class="switch"><input type="checkbox" role="switch" data-on ${cur.enabled ? 'checked' : ''}><span></span><b>Mastering</b></label><span class="spacer"></span>
        <button class="btn ghost sm" data-reset>Reset</button><button class="btn ghost sm" data-eq>${icon('sliders')} EQ</button></div>
      <div class="mst-grid">${QUICK_MASTERS.map(k => `<button type="button" class="mst-tile ${k === cur.preset ? 'on' : ''}" data-p="${k}" title="${esc(MASTERING_PRESETS[k].desc)}">${tileSvg(k)}<span>${k}</span></button>`).join('')}</div>
      <p class="small muted" data-desc></p>
      <div class="mst-int"><div class="mst-int-h"><b>Intensity</b><small class="muted" data-il></small></div>
        <input type="range" min="0" max="100" step="1" value="${cur.intensity}" data-int aria-label="Intensity">
        <div class="mst-ticks">${INTENSITY_STEPS.map(([l, v]) => `<button type="button" data-iv="${v}">${l}</button>`).join('')}</div></div>
      <div class="mst-prev"><button class="icon-btn play" data-play aria-label="Play preview">${icon('play')}</button>
        <div class="mst-wave" data-wave><canvas></canvas><i data-head></i></div></div>
      <div class="mst-time small muted"><span data-t>00:00</span><span data-d>${fmtTime(projectDuration(p), false)}</span></div>
      <button class="btn primary block" data-apply>Apply</button>
    </div>`, { title: 'Mastering', full: true, cls: 'mst-sheet', onClose: () => { cancelAnimationFrame(raf); if (startedHere && engine.playing) engine.stop(); if (!applied) { p.mastering = orig; engine.sync(); } } });
  const q = sel => $(sel, s.body);
  const live = () => { p.mastering = { ...orig, ...cur, preset: cur.preset, intensity: cur.intensity, enabled: cur.enabled }; engine.sync(); }; // audition (not an undo step)
  const ui = () => {
    $$('.mst-tile', s.body).forEach(b => { b.classList.toggle('on', b.dataset.p === cur.preset); b.disabled = !cur.enabled; });
    q('[data-desc]').textContent = cur.enabled ? MASTERING_PRESETS[cur.preset].desc : 'Mastering is off: the mix plays as it is.';
    q('[data-il]').textContent = intensityLabel(cur.intensity); q('[data-int]').disabled = !cur.enabled;
    $$('[data-iv]', s.body).forEach(b => b.classList.toggle('on', intensityLabel(+b.dataset.iv) === intensityLabel(cur.intensity)));
  };
  ui(); live();
  // waveform
  const cv = $('canvas', q('[data-wave]'));
  songPeaks(p).then(pk => { const r = cv.parentElement.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
    const g = cv.getContext('2d'), w = cv.width / pk.length; g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#a59bff';
    pk.forEach((v, i) => { const hh = Math.max(1, v * cv.height * 0.9); g.fillRect(i * w + 0.5, (cv.height - hh) / 2, Math.max(1, w - 1), hh); }); });
  const tick = () => { raf = requestAnimationFrame(tick); const d = Math.max(1, projectDuration(p)), pos = engine.position || 0; q('[data-head]').style.left = `${Math.min(100, pos / d * 100)}%`; q('[data-t]').textContent = fmtTime(pos, false); q('[data-play]').innerHTML = icon(engine.playing ? 'pause' : 'play'); };
  tick();
  s.body.addEventListener('input', e => { if (e.target.matches('[data-int]')) { cur.intensity = +e.target.value; ui(); } });
  s.body.addEventListener('change', e => {
    if (e.target.matches('[data-int]')) live();
    if (e.target.matches('[data-on]')) { cur.enabled = e.target.checked; ui(); live(); }
  });
  q('[data-wave]').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); engine.seek(Math.max(0, (e.clientX - r.left) / r.width) * projectDuration(p)); };
  s.body.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.p) { cur.preset = b.dataset.p; ui(); live(); return; }
    if (b.dataset.iv) { cur.intensity = +b.dataset.iv; q('[data-int]').value = cur.intensity; ui(); live(); return; }
    if (b.dataset.reset !== undefined) { cur.preset = 'Universal'; cur.intensity = 50; q('[data-int]').value = 50; ui(); live(); return; }
    if (b.dataset.eq !== undefined) { const { masterControlsHtml, wireMasterControls } = await import('./masterpro.js'); const es = sheet(masterControlsHtml(p.mastering), { title: 'Mastering EQ & controls' }); wireMasterControls(es.body, (label, fn) => { fn(p.mastering); engine.sync(); }); return; }
    if (b.dataset.play !== undefined) {
      if (engine.playing) { engine.stop(); return; }
      if (!p.clips.length) return toast('Record or import something first');
      await engine.init(); await engine.resume(); startedHere = true; await engine.play(engine.pos >= projectDuration(p) ? 0 : engine.pos); return;
    }
    if (b.dataset.apply !== undefined) {
      const fin = { ...p.mastering }; p.mastering = orig; applied = true;
      commit(fin.enabled ? `Mastering: ${fin.preset}` : 'Mastering off', pr => { pr.mastering = fin; });
      toast(fin.enabled ? `Mastering applied — ${fin.preset}, ${intensityLabel(fin.intensity).toLowerCase()}` : 'Mastering off'); onApply?.(); s.close();
    }
  });
  return s;
}
