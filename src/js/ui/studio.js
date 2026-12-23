// Studio: multitrack timeline, clip editing, transport, recording panel and mixer.
import { $, $$, h, esc, icon, toast, sheet, menu, prompt, confirmDlg, fmtTime } from './dom.js';
import { app, commit, changed, track, undo, redo, saveProject, snapshotForUndo, newProject } from '../state.js';
import { engine } from '../audio/engine.js';
import { recorder, Recorder } from '../audio/recorder.js';
import { store, audioRecord } from '../store/db.js';
import { createTrack, addAudioClip, addPatternClip, splitClip, duplicateClip, deleteClip, trimClip, moveClip, duplicateTrack, moveTrack, deleteTrack, projectDuration, refreshPatternClips, TRACK_COLORS, TRACK_TYPES, uid } from '../model/project.js';
import { secPerBar, snapTime } from '../dsp/music.js';
import { NOTE_NAMES, SCALE_LABELS } from '../dsp/scales.js';
import { peaksFor, drawPeaks, drawPattern, LivePeaks } from './waveform.js';
import { openFxPanel } from './fxpanel.js';
import { openDrumEditor, openPianoRoll } from './editors.js';
import { openExportSheet, exportTrack } from './exporter.js';
import { nativeInputs, micPermission, requestMic, openAppSettings, isNative } from '../audio/native.js';

const ROW_H = 76;
let root = null, mode = 'tracks', raf = 0, live = null, followScroll = true;
const headW = () => (innerWidth < 640 ? 152 : 220);
const pps = () => app.settings.zoom;

const typeIcon = t => ({ audio: 'mic', drums: 'drums', synth: 'keys', bass: 'bass' }[t] || 'mic');

export function mountStudio(container) {
  root = container;
  if (!app.project) {
    root.innerHTML = `<div class="empty-state glass"><div class="logo-mark big"></div><h2>No project open</h2><p class="muted">Start a new session or open one from Projects.</p><button class="btn primary" data-new>${icon('plus')} New project</button></div>`;
    $('[data-new]', root).onclick = async () => { await newProject(); mountStudio(root); };
    return;
  }
  root.innerHTML = `
  <div class="studio">
    <header class="st-top">
      <button class="icon-btn" data-act="save" title="Save project" aria-label="Save">${icon('check')}</button>
      <button class="st-title" data-act="rename" title="Rename project"></button>
      <div class="seg glass" role="tablist">
        <button data-mode="tracks" role="tab" aria-label="Tracks">${icon('studio')}</button>
        <button data-mode="mixer" role="tab" aria-label="Mixer">${icon('mixer')}</button>
      </div>
      <button class="icon-btn" data-act="export" title="Export / share" aria-label="Export">${icon('share')}</button>
    </header>
    <div class="st-bar">
      <span class="time mono" id="st-time">00:00.0</span>
      <button class="chip" data-act="bpm" title="Tempo"></button>
      <button class="chip" data-act="sig" title="Time signature"></button>
      <button class="chip" data-act="key" title="Project key (used by AutoPitch, harmony and piano roll)"></button>
      <button class="chip toggle" data-act="countin" title="Count-in before recording"></button>
      <button class="chip toggle" data-act="snap" title="Snap to grid">${icon('magnet')}</button>
      <span class="spacer"></span>
      <button class="icon-btn sm" data-act="zoomout" aria-label="Zoom out">${icon('zoomOut')}</button>
      <button class="icon-btn sm" data-act="zoomin" aria-label="Zoom in">${icon('zoomIn')}</button>
    </div>
    <div class="st-main" id="st-main"></div>
    <div class="clipbar glass" id="clipbar" hidden>
      <button data-clip="split">${icon('split')}<span>Split</span></button>
      <button data-clip="dup">${icon('copy')}<span>Duplicate</span></button>
      <button data-clip="edit">${icon('edit')}<span>Edit</span></button>
      <button data-clip="gain">${icon('mixer')}<span>Gain</span></button>
      <button data-clip="del" class="danger">${icon('trash')}<span>Delete</span></button>
    </div>
    <div class="recpanel glass" id="recpanel" hidden></div>
    <footer class="transport glass">
      <button class="icon-btn" data-act="mixer" aria-label="Mixer">${icon('mixer')}</button>
      <button class="icon-btn" data-act="undo" aria-label="Undo">${icon('undo')}</button>
      <button class="icon-btn" data-act="start" aria-label="Back to start">${icon('toStart')}</button>
      <button class="rec-btn" data-act="rec" aria-label="Record">${icon('rec')}</button>
      <button class="icon-btn play" data-act="play" aria-label="Play">${icon('play')}</button>
      <button class="icon-btn" data-act="redo" aria-label="Redo">${icon('redo')}</button>
      <button class="icon-btn" data-act="metro" aria-label="Metronome">${icon('metro')}</button>
    </footer>
  </div>`;
  root.onclick = onClick;
  renderHeader();
  renderMain();
  updateTransport();
  startLoop();
}

export function unmountStudio() { cancelAnimationFrame(raf); raf = 0; }

function renderHeader() {
  const p = app.project; if (!root || !p) return;
  $('.st-title', root).textContent = p.name + (app.dirty ? ' •' : '');
  $('[data-act=bpm]', root).textContent = `${p.bpm} BPM`;
  $('[data-act=sig]', root).textContent = `${p.beatsPerBar}/${p.beatUnit}`;
  $('[data-act=key]', root).textContent = `${NOTE_NAMES[p.key]} ${p.scale === 'minor' ? 'min' : p.scale === 'major' ? 'maj' : SCALE_LABELS[p.scale] || ''}`;
  const ci = app.settings.countIn;
  const cib = $('[data-act=countin]', root); cib.textContent = ci ? `Count-in ${ci}` : 'No count-in'; cib.classList.toggle('on', !!ci);
  $('[data-act=snap]', root).classList.toggle('on', app.settings.snap);
  $('[data-act=metro]', root).classList.toggle('on', engine.metronome);
  $$('[data-mode]', root).forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('[data-act=undo]', root).disabled = !app.history.canUndo;
  $('[data-act=redo]', root).disabled = !app.history.canRedo;
}

export function refreshStudio() {
  if (!root || !app.project || !$('.studio', root)) return;
  renderHeader(); renderMain(); updateClipbar();
  if (live?.el) $(`.tl-row[data-track="${live.trackId}"] .tl-lane`, root)?.appendChild(live.el); // keep the growing take visible
}

function renderMain() {
  const main = $('#st-main', root);
  if (mode === 'mixer') return renderMixer(main);
  const p = app.project, HW = headW();
  const dur = Math.max(projectDuration(p) + secPerBar(p.bpm, p.beatsPerBar, p.beatUnit) * 4, 60);
  const W = Math.ceil(dur * pps());
  const prevScroll = $('#tl', main) ? [$('#tl', main).scrollLeft, $('#tl', main).scrollTop] : null;
  main.innerHTML = `<div class="tl-scroll" id="tl"><div class="tl-inner" style="width:${HW + W}px;--hw:${HW}px">
    <div class="tl-ruler"><div class="tl-corner"><span class="muted small">${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'}</span></div><div class="tl-ticks" style="width:${W}px">${rulerHtml(p, dur)}</div></div>
    ${p.tracks.map(t => rowHtml(t, W)).join('')}
    <div class="tl-row add-row"><div class="tl-head"><button class="btn ghost add-track" data-act="addtrack">${icon('plus')} Track</button></div><div class="tl-lane empty-lane" style="width:${W}px"></div></div>
    <div class="tl-playhead" id="playhead"></div>
  </div></div>`;
  const tl = $('#tl', main);
  if (prevScroll) { tl.scrollLeft = prevScroll[0]; tl.scrollTop = prevScroll[1]; }
  drawClips();
  bindTimeline(tl);
  placePlayhead();
  if (!p.tracks.length) $('.add-row .tl-lane', main).innerHTML = `<div class="lane-hint">Tap <b>+ Track</b> to add a voice, drum machine, synth or bass track — or hit record.</div>`;
}

function rulerHtml(p, dur) {
  const bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit), px = bar * pps();
  const every = px < 28 ? 4 : px < 56 ? 2 : 1;
  let s = '';
  for (let i = 0; i * bar < dur; i++) {
    const beats = px > 90 ? Array.from({ length: p.beatsPerBar - 1 }, (_, b) => `<i style="left:${((b + 1) / p.beatsPerBar) * 100}%"></i>`).join('') : '';
    s += `<div class="bar" style="left:${i * px}px;width:${px}px">${i % every === 0 ? `<span>${i + 1}</span>` : ''}${beats}</div>`;
  }
  return s;
}

function rowHtml(t, W) {
  const fxCount = t.fx.filter(f => f.enabled).length;
  const fxLabel = t.fxPreset ? `Fx ${esc(t.fxPreset)}` : fxCount ? `Fx ${fxCount} effect${fxCount > 1 ? 's' : ''}` : '+ Fx';
  const sel = app.selectedTrack === t.id;
  return `<div class="tl-row ${sel ? 'sel' : ''}" data-track="${t.id}" style="--c:${t.color};height:${ROW_H}px">
    <div class="tl-head">
      <button class="trk-icon" data-act="arm" title="${t.type === 'audio' ? 'Input & record settings' : 'Edit pattern'}" aria-label="Track input">${icon(typeIcon(t.type))}</button>
      <div class="trk-meta">
        <button class="trk-name" data-act="trackmenu">${esc(t.name)}</button>
        <button class="fx-chip ${fxCount ? 'has' : ''}" data-act="fx">${fxLabel}</button>
      </div>
      <div class="ms"><button class="m ${t.mute ? 'on' : ''}" data-act="mute" aria-label="Mute">M</button><button class="s ${t.solo ? 'on' : ''}" data-act="solo" aria-label="Solo">S</button></div>
    </div>
    <div class="tl-lane" style="width:${W}px"></div>
  </div>`;
}

function drawClips() {
  const p = app.project;
  for (const t of p.tracks) {
    const lane = $(`.tl-row[data-track="${t.id}"] .tl-lane`, root); if (!lane) continue;
    lane.innerHTML = '';
    for (const c of p.clips.filter(c => c.trackId === t.id)) lane.appendChild(clipEl(c, t));
  }
}

function clipEl(c, t) {
  const el = h(`<div class="clip ${app.selectedClip === c.id ? 'sel' : ''}" data-clip-id="${c.id}" style="left:${c.start * pps()}px;width:${Math.max(4, c.duration * pps())}px;--c:${t.color}">
    <div class="clip-name">${esc(c.name || '')}</div><canvas></canvas><div class="edge l"></div><div class="edge r"></div></div>`);
  requestAnimationFrame(() => paintClip(el, c));
  return el;
}

async function paintClip(el, c) {
  const cv = $('canvas', el); if (!cv || !el.isConnected) return;
  if (c.kind === 'audio') {
    const buf = await engine.loadAudio(c.audioId);
    if (buf && el.isConnected) drawPeaks(cv, peaksFor(c.audioId, buf), c.offset, c.duration, 'rgba(0,0,0,.62)', c.gain ?? 1);
  } else drawPattern(cv, c, app.project.bpm, 'rgba(0,0,0,.6)');
}

function placePlayhead() {
  const ph = $('#playhead', root); if (!ph) return;
  const t = recorder.state === 'recording' ? live?.pos ?? engine.position : engine.position;
  ph.style.transform = `translateX(${headW() + t * pps()}px)`;
  const tm = $('#st-time', root); if (tm) tm.textContent = fmtTime(t);
  if (engine.playing && followScroll) {
    const tl = $('#tl', root); if (!tl) return;
    const x = t * pps(), view = tl.clientWidth - headW();
    if (x - tl.scrollLeft > view * 0.85 || x < tl.scrollLeft) tl.scrollLeft = Math.max(0, x - view * 0.2);
  }
}

/* ---------- timeline interaction ---------- */
function bindTimeline(tl) {
  const ticks = $('.tl-ticks', tl);
  const seekAt = e => { const r = ticks.getBoundingClientRect(); let t = (e.clientX - r.left) / pps(); if (app.settings.snap) t = snapTime(t, app.project.bpm, 1); engine.seek(Math.max(0, t)); placePlayhead(); };
  ticks.addEventListener('pointerdown', e => {
    if (recorder.state !== 'idle') return;
    ticks.setPointerCapture(e.pointerId); seekAt(e);
    const mv = ev => seekAt(ev); ticks.addEventListener('pointermove', mv);
    ticks.addEventListener('pointerup', () => ticks.removeEventListener('pointermove', mv), { once: true });
  });
  tl.addEventListener('pointerdown', onClipPointer);
  tl.addEventListener('scroll', () => { followScroll = !engine.playing ? true : followScroll; }, { passive: true });
  tl.addEventListener('dblclick', e => {
    const lane = e.target.closest('.tl-lane'), row = e.target.closest('.tl-row[data-track]');
    if (!lane || !row || e.target.closest('.clip')) return;
    const t = track(row.dataset.track); if (!t || t.type === 'audio') return;
    const r = lane.getBoundingClientRect(), bar = secPerBar(app.project.bpm, app.project.beatsPerBar, app.project.beatUnit);
    const at = Math.floor((e.clientX - r.left) / pps() / bar) * bar;
    addPattern(t, at);
  });
}

function onClipPointer(e) {
  const clipNode = e.target.closest('.clip');
  const row = e.target.closest('.tl-row[data-track]');
  if (!clipNode) {
    if (e.target.closest('.tl-lane') && row) { app.selectedClip = null; selectTrack(row.dataset.track, false); updateClipbar(); $$('.clip.sel', root).forEach(n => n.classList.remove('sel')); }
    return;
  }
  if (recorder.state !== 'idle') return;
  const c = app.project.clips.find(x => x.id === clipNode.dataset.clipId); if (!c) return;
  const wasSelected = app.selectedClip === c.id;
  if (!wasSelected) { app.selectedClip = c.id; selectTrack(c.trackId, false); $$('.clip.sel', root).forEach(n => n.classList.remove('sel')); clipNode.classList.add('sel'); updateClipbar(); }
  // touch: first tap selects, drag only once selected (so the timeline can still be scrolled); mouse drags right away
  if (!wasSelected && e.pointerType !== 'mouse') return;
  const edge = e.target.classList.contains('edge') ? (e.target.classList.contains('l') ? 'left' : 'right') : null;
  const startX = e.clientX, orig = { start: c.start, duration: c.duration, offset: c.offset, trackId: c.trackId };
  let moved = false;
  clipNode.setPointerCapture(e.pointerId);
  const bpm = app.project.bpm;
  const onMove = ev => {
    const dx = ev.clientX - startX;
    if (!moved && Math.abs(dx) < 4 && Math.abs(ev.clientY - e.clientY) < 6) return;
    if (!moved) { moved = true; snapshotForUndo(edge ? 'Trim clip' : 'Move clip'); }
    let dt = dx / pps();
    Object.assign(c, orig);
    if (edge) {
      let tt = (edge === 'left' ? orig.start : orig.start + orig.duration) + dt;
      if (app.settings.snap) tt = snapTime(tt, bpm, 4);
      trimClip(app.project, c.id, edge, tt);
    } else {
      let ns = orig.start + dt; if (app.settings.snap) ns = snapTime(ns, bpm, 4);
      const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.tl-row[data-track]');
      moveClip(app.project, c.id, ns, under?.dataset.track);
    }
    clipNode.style.left = c.start * pps() + 'px'; clipNode.style.width = Math.max(4, c.duration * pps()) + 'px';
    if (c.trackId !== orig.trackId || clipNode.parentElement !== $(`.tl-row[data-track="${c.trackId}"] .tl-lane`, root)) {
      $(`.tl-row[data-track="${c.trackId}"] .tl-lane`, root)?.appendChild(clipNode);
      clipNode.style.setProperty('--c', track(c.trackId)?.color);
    }
    if (edge) paintClip(clipNode, c);
  };
  const onUp = () => {
    clipNode.removeEventListener('pointermove', onMove);
    if (moved) { changed(); }
  };
  clipNode.addEventListener('pointermove', onMove);
  clipNode.addEventListener('pointerup', onUp, { once: true });
  clipNode.addEventListener('pointercancel', onUp, { once: true });
}

function selectTrack(id, rerender = true) {
  app.selectedTrack = id;
  $$('.tl-row[data-track]', root).forEach(r => r.classList.toggle('sel', r.dataset.track === id));
  if (rerender) refreshStudio();
}

function updateClipbar() {
  const bar = $('#clipbar', root); if (!bar) return;
  const c = app.project?.clips.find(x => x.id === app.selectedClip);
  bar.hidden = !c || recorder.state !== 'idle' || mode !== 'tracks';
  if (c) $('[data-clip=edit]', bar).hidden = c.kind === 'audio';
}

/* ---------- actions ---------- */
async function onClick(e) {
  const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
  const act = b.dataset.act, row = b.closest('[data-track]'), t = row ? track(row.dataset.track) : null;
  if (b.dataset.mode) { mode = b.dataset.mode; renderHeader(); renderMain(); updateClipbar(); return; }
  if (b.dataset.clip) return clipAction(b.dataset.clip);
  if (b.dataset.mtrk) return; // mixer handled separately
  switch (act) {
    case 'play': return togglePlay();
    case 'rec': return toggleRecord();
    case 'start': engine.seek(0); placePlayhead(); $('#tl', root) && ($('#tl', root).scrollLeft = 0); return;
    case 'undo': { const l = undo(); if (l) toast(`Undo: ${l}`); return; }
    case 'redo': { const l = redo(); if (l) toast(`Redo: ${l}`); return; }
    case 'metro': engine.setMetronome(!engine.metronome); renderHeader(); toast(engine.metronome ? 'Metronome on' : 'Metronome off', 1200); return;
    case 'mixer': mode = mode === 'mixer' ? 'tracks' : 'mixer'; renderHeader(); renderMain(); updateClipbar(); return;
    case 'save': await saveProject(); toast('Project saved'); return;
    case 'rename': { const n = await prompt('Rename project', app.project.name); if (n) commit('Rename project', p => (p.name = n)); return; }
    case 'export': return openExportSheet();
    case 'bpm': return editTempo();
    case 'sig': return editSignature();
    case 'key': return editKey();
    case 'countin': app.saveSettings({ countIn: (app.settings.countIn + 1) % 3 }); renderHeader(); return;
    case 'snap': app.saveSettings({ snap: !app.settings.snap }); renderHeader(); return;
    case 'zoomin': app.saveSettings({ zoom: Math.min(400, Math.round(pps() * 1.4)) }); renderMain(); return;
    case 'zoomout': app.saveSettings({ zoom: Math.max(8, Math.round(pps() / 1.4)) }); renderMain(); return;
    case 'addtrack': return openNewTrackSheet();
    case 'mute': return commit(t.mute ? 'Unmute' : 'Mute', () => (t.mute = !t.mute));
    case 'solo': return commit(t.solo ? 'Unsolo' : 'Solo', () => (t.solo = !t.solo));
    case 'fx': selectTrack(t.id, false); return openFxPanel(t.id);
    case 'arm': selectTrack(t.id, false); return t.type === 'audio' ? openInputSheet() : editTrackPattern(t);
    case 'trackmenu': selectTrack(t.id, false); return trackMenu(b, t);
    case 'masterfx': return openFxPanel('master');
  }
}

function clipAction(a) {
  const p = app.project, c = p.clips.find(x => x.id === app.selectedClip); if (!c) return;
  if (a === 'split') {
    const at = engine.position;
    if (at <= c.start || at >= c.start + c.duration) return toast('Move the playhead inside the clip to split it');
    commit('Split clip', pp => splitClip(pp, c.id, at)); toast('Clip split');
  } else if (a === 'dup') { const d = commit('Duplicate clip', pp => duplicateClip(pp, c.id)); app.selectedClip = d?.id || null; refreshStudio(); }
  else if (a === 'del') { commit('Delete clip', pp => deleteClip(pp, c.id)); app.selectedClip = null; updateClipbar(); }
  else if (a === 'edit') editClip(c);
  else if (a === 'gain') clipGainSheet(c);
}

function clipGainSheet(c) {
  const db = v => (20 * Math.log10(v)).toFixed(1);
  const s = sheet(`<div class="dlg"><label class="ctl"><span>Clip gain <b id="cg-v">${db(c.gain ?? 1)} dB</b></span><input type="range" min="-24" max="12" step="0.5" value="${db(c.gain ?? 1)}" id="cg"></label>
    <label class="ctl"><span>Name</span><input class="field" id="cg-name" value="${esc(c.name || '')}" maxlength="40"></label></div>`, { title: 'Clip' });
  let pushed = false;
  $('#cg', s.body).oninput = e => { if (!pushed) { snapshotForUndo('Clip gain'); pushed = true; } c.gain = Math.pow(10, e.target.value / 20); $('#cg-v', s.body).textContent = `${(+e.target.value).toFixed(1)} dB`; changed(); };
  $('#cg-name', s.body).onchange = e => commit('Rename clip', () => (c.name = e.target.value.trim()));
}

function editClip(c) {
  const t = track(c.trackId);
  if (c.kind === 'drums') openDrumEditor(c.id); else if (c.kind === 'notes') openPianoRoll(c.id, t);
}

function editTrackPattern(t) {
  const c = app.project.clips.find(x => x.trackId === t.id && x.id === app.selectedClip) || app.project.clips.find(x => x.trackId === t.id);
  if (c) { app.selectedClip = c.id; editClip(c); } else addPattern(t, snapTime(engine.position, app.project.bpm, 1), true);
}

function addPattern(t, at, open = true) {
  const kind = t.type === 'drums' ? 'drums' : 'notes';
  const c = commit('Add pattern', p => addPatternClip(p, t.id, kind, at));
  app.selectedClip = c.id; refreshStudio();
  if (open) editClip(c);
}

async function editTempo() {
  const p = app.project;
  const v = await prompt('Tempo (BPM)', String(p.bpm), { ok: 'Set tempo' });
  const n = Math.round(Number(v)); if (!v) return;
  if (!(n >= 30 && n <= 300)) return toast('Tempo must be 30–300 BPM');
  commit('Change tempo', pp => { const old = pp.bpm; pp.bpm = n; refreshPatternClips(pp, old); });
}

function editSignature() {
  const opts = [[4, 4], [3, 4], [6, 8], [2, 4], [5, 4], [7, 8], [12, 8]];
  const s = sheet(`<div class="grid-buttons">${opts.map(([a, b]) => `<button class="btn ${app.project.beatsPerBar === a && app.project.beatUnit === b ? 'primary' : 'ghost'}" data-s="${a}/${b}">${a}/${b}</button>`).join('')}</div>`, { title: 'Time signature' });
  s.body.onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; const [a, u] = b.dataset.s.split('/').map(Number); commit('Time signature', p => { p.beatsPerBar = a; p.beatUnit = u; }); s.close(); };
}

function editKey() {
  const p = app.project;
  const s = sheet(`<div class="dlg"><p class="muted small">The project key is the default for new AutoPitch effects and highlights notes in the piano roll.</p>
    <div class="grid-buttons keys">${NOTE_NAMES.map((n, i) => `<button class="btn ${p.key === i ? 'primary' : 'ghost'}" data-k="${i}">${n}</button>`).join('')}</div>
    <div class="grid-buttons">${Object.entries(SCALE_LABELS).map(([k, l]) => `<button class="btn ${p.scale === k ? 'primary' : 'ghost'}" data-sc="${k}">${l}</button>`).join('')}</div></div>`, { title: 'Key & scale' });
  s.body.onclick = e => {
    const k = e.target.closest('[data-k]'), sc = e.target.closest('[data-sc]');
    if (k) commit('Key', pp => (pp.key = +k.dataset.k)); if (sc) commit('Scale', pp => (pp.scale = sc.dataset.sc));
    if (k || sc) { $$('[data-k]', s.body).forEach(b => b.className = `btn ${+b.dataset.k === app.project.key ? 'primary' : 'ghost'}`); $$('[data-sc]', s.body).forEach(b => b.className = `btn ${b.dataset.sc === app.project.scale ? 'primary' : 'ghost'}`); }
  };
}

export function openNewTrackSheet() {
  const s = sheet(`<div class="newtrack">
    <button class="nt" data-type="audio"><span class="nt-ic">${icon('mic')}</span><b>Voice / Audio</b><small>Record vocals or instruments with any mic, incl. USB</small></button>
    <button class="nt" data-type="drums"><span class="nt-ic">${icon('drums')}</span><b>Drum Machine</b><small>Step-sequence beats with the LumaLab kit</small></button>
    <button class="nt" data-type="synth"><span class="nt-ic">${icon('keys')}</span><b>Synth</b><small>Leads, pads, plucks & keys in a piano roll</small></button>
    <button class="nt" data-type="bass"><span class="nt-ic">${icon('bass')}</span><b>Bass</b><small>Sub, 808 and acid bass</small></button>
    <label class="nt"><span class="nt-ic">${icon('upload')}</span><b>Import audio</b><small>WAV, MP3, M4A, OGG… from your device</small><input type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac" hidden multiple></label>
  </div>`, { title: 'New track' });
  s.body.onclick = e => {
    const b = e.target.closest('[data-type]'); if (!b) return;
    const type = b.dataset.type;
    const t = commit('Add track', p => createTrack(p, type));
    app.selectedTrack = t.id; s.close();
    if (type !== 'audio') addPattern(t, 0, true); else refreshStudio();
  };
  $('input[type=file]', s.body).onchange = async e => { s.close(); for (const f of e.target.files) await importAudioFile(f); };
}

export async function importAudioFile(file, { newTrack = false } = {}) {
  try {
    await engine.init(); await engine.resume();
    toast(`Importing ${file.name}…`);
    const buf = await engine.ctx.decodeAudioData(await file.arrayBuffer());
    const id = uid('aud');
    const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i).slice());
    await store.putAudio(audioRecord(id, file.name, buf.sampleRate, chans));
    engine.cacheBuffer(id, buf);
    let t = !newTrack && track(app.selectedTrack);
    commit('Import audio', p => {
      if (!t || t.type !== 'audio') { t = createTrack(p, 'audio', file.name.replace(/\.[^.]+$/, '').slice(0, 28)); }
      addAudioClip(p, t.id, id, engine.position, buf.duration, file.name.replace(/\.[^.]+$/, '').slice(0, 28));
    });
    app.selectedTrack = t.id; refreshStudio();
    toast(`Imported ${file.name} (${buf.duration.toFixed(1)} s)`);
  } catch (err) { console.error(err); toast(`Couldn't import ${file.name}: unsupported or damaged file`); }
}

function trackMenu(anchor, t) {
  const items = [
    { label: 'Effects', icon: 'fx', action: () => openFxPanel(t.id) },
    ...(t.type !== 'audio' ? [{ label: 'New pattern at playhead', icon: 'plus', action: () => addPattern(t, snapTime(engine.position, app.project.bpm, 1)) }] : []),
    { label: 'Duplicate', icon: 'copy', action: () => { commit('Duplicate track', p => duplicateTrack(p, t.id)); } },
    { label: 'Move up', icon: 'back', action: () => commit('Move track', p => moveTrack(p, t.id, -1)) },
    { label: 'Move down', icon: 'chevron', action: () => commit('Move track', p => moveTrack(p, t.id, 1)) },
    { label: 'Rename', icon: 'edit', action: async () => { const n = await prompt('Rename track', t.name); if (n) commit('Rename track', () => (t.name = n)); } },
    { label: 'Change color', icon: 'star', action: () => colorSheet(t) },
    { label: 'Export as WAV', icon: 'download', action: () => exportTrack(t.id) },
    { label: 'Delete track', icon: 'trash', danger: true, action: async () => { if (await confirmDlg('Delete track?', `“${t.name}” and its clips will be removed. You can undo this.`, { ok: 'Delete', danger: true })) commit('Delete track', p => deleteTrack(p, t.id)); } },
  ];
  menu(anchor, items);
}

function colorSheet(t) {
  const s = sheet(`<div class="swatches">${TRACK_COLORS.map(c => `<button class="swatch ${c === t.color ? 'on' : ''}" style="--c:${c}" data-c="${c}" aria-label="${c}"></button>`).join('')}</div>`, { title: 'Track color' });
  s.body.onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; commit('Track color', () => (t.color = b.dataset.c)); s.close(); };
}

/* ---------- transport ---------- */
async function togglePlay() {
  if (recorder.state !== 'idle') return toggleRecord();
  await engine.init(); await engine.resume();
  if (engine.playing) engine.stop(); else { followScroll = true; await engine.play(engine.pos); }
  updateTransport();
}

export function updateTransport() {
  if (!root || !$('.studio', root)) return;
  const play = $('[data-act=play]', root), rec = $('[data-act=rec]', root);
  const recording = recorder.state !== 'idle';
  play.innerHTML = engine.playing || recording ? icon(recording ? 'stop' : 'pause') : icon('play');
  play.setAttribute('aria-label', recording ? 'Stop recording' : engine.playing ? 'Pause' : 'Play');
  rec.classList.toggle('on', recording);
  document.body.classList.toggle('is-recording', recording);
  renderHeader(); updateClipbar();
}

function startLoop() {
  cancelAnimationFrame(raf);
  let last = 0;
  const frame = ts => {
    raf = requestAnimationFrame(frame);
    const low = document.documentElement.classList.contains('lowfx');
    if (low && ts - last < 33) return; last = ts;
    if (!root?.isConnected) return;
    if (engine.playing || recorder.state !== 'idle') placePlayhead();
    if (mode === 'mixer' && (engine.playing || recorder.isOpen)) updateMeters();
    if (recorder.state !== 'idle' || $('#recpanel', root)?.dataset.open) updateRecPanel();
  };
  raf = requestAnimationFrame(frame);
}

/* ---------- recording ---------- */
async function ensureMic() {
  const state = await micPermission();
  if (state === 'granted') return true;
  return new Promise(res => {
    const s = sheet(`<div class="dlg perm"><div class="perm-ic">${icon('mic')}</div>
      <p><b>LumaLab needs your microphone to record.</b></p>
      <p class="muted small">Audio is processed and stored only on this device. Nothing is uploaded. You can use the built-in mic, a headset, or a USB microphone (USB-C / OTG).</p>
      ${state === 'denied' ? `<p class="warn small">Microphone access was denied. ${isNative() ? 'Open app settings → Permissions → Microphone → Allow.' : 'Allow it from the address-bar site settings.'}</p>` : ''}
      <div class="row-end"><button class="btn ghost" data-c>Not now</button>${state === 'denied' && isNative() ? '<button class="btn" data-set>Open settings</button>' : ''}<button class="btn primary" data-ok>Allow microphone</button></div></div>`, { title: 'Microphone access', onClose: () => res(false) });
    $('[data-c]', s.body).onclick = () => s.close();
    $('[data-set]', s.body) && ($('[data-set]', s.body).onclick = () => openAppSettings());
    $('[data-ok]', s.body).onclick = async () => { const r = await requestMic(); if (r === 'granted') { res(true); s.close(); } else toast('Microphone permission was not granted'); };
  });
}

async function openInput() {
  if (recorder.isOpen) return true;
  if (!(await ensureMic())) return false;
  try {
    const st = app.settings;
    await recorder.open({ deviceId: st.inputDeviceId, channels: st.recordChannels, gain: st.inputGain });
    if (st.inputDeviceId && recorder.deviceId !== st.inputDeviceId) toast('Saved input not found — using the default microphone');
    bindRecorderEvents();
    return true;
  } catch (err) { console.error(err); toast(err.name === 'NotAllowedError' ? 'Microphone permission denied' : `Couldn't open the microphone (${err.name || err.message})`); return false; }
}

let recEventsBound = false;
function bindRecorderEvents() {
  if (recEventsBound) return; recEventsBound = true;
  recorder.addEventListener('lost', async e => {
    toast(e.detail.wasRecording ? 'Input disconnected — the take so far has been saved' : 'Input disconnected');
    if (e.detail.wasRecording) await finishRecording();
    recorder.close(); renderRecPanel();
  });
  recorder.addEventListener('devices', async e => {
    const list = e.detail, st = app.settings;
    if (!recorder.isOpen && st.inputLabel && list.some(d => d.label === st.inputLabel)) return;
    const back = list.find(d => d.label && d.label === st.inputLabel && d.deviceId !== recorder.deviceId);
    if (back && recorder.state === 'idle') { toast(`${back.label} reconnected`); app.saveSettings({ inputDeviceId: back.deviceId }); await recorder.open({ deviceId: back.deviceId, channels: st.recordChannels, gain: st.inputGain }); renderRecPanel(); }
  });
  recorder.addEventListener('data', e => { if (live) { live.peaks.push(e.detail); } });
}

function recordTarget() {
  let t = track(app.selectedTrack);
  if (!t || t.type !== 'audio') t = app.project.tracks.find(x => x.type === 'audio' && !app.project.clips.some(c => c.trackId === x.id));
  if (!t) t = commit('Add track', p => createTrack(p, 'audio', `Voice ${p.tracks.filter(x => x.type === 'audio').length + 1}`));
  app.selectedTrack = t.id;
  return t;
}

async function toggleRecord() {
  if (recorder.state === 'recording' || recorder.state === 'paused' || recorder.state === 'counting') return finishRecording();
  await engine.init(); await engine.resume();
  if (!(await openInput())) return;
  if (engine.playing) engine.stop();
  const t = recordTarget();
  refreshStudio();
  const strip = engine.graph.strip(t.id);
  recorder.setMonitoring(app.settings.monitoring, strip);
  const from = engine.pos;
  live = { trackId: t.id, from, pos: from, peaks: new LivePeaks(engine.ctx.sampleRate), el: null };
  const lane = $(`.tl-row[data-track="${t.id}"] .tl-lane`, root);
  if (lane) { live.el = h(`<div class="clip live" style="left:${from * pps()}px;width:2px;--c:${t.color}"><div class="clip-name">Recording…</div><canvas></canvas></div>`); lane.appendChild(live.el); }
  try { navigator.wakeLock?.request('screen').then(l => (live.wake = l)).catch(() => { }); } catch { /* */ }
  await recorder.start(from, { countInBars: app.settings.countIn });
  renderRecPanel(true);
  updateTransport();
}

async function finishRecording() {
  const L = live; live = null;
  const res = await recorder.stop();
  try { L?.wake?.release(); } catch { /* */ }
  L?.el?.remove();
  updateTransport();
  renderRecPanel(false);
  if (!res || !L) return;
  const latency = (app.settings.latencyMs ?? autoLatencyMs()) / 1000;
  const skip = Math.min(Math.max(0, latency), res.channels[0].length / res.sampleRate - 0.05);
  const id = uid('aud');
  await store.putAudio(audioRecord(id, `Take ${new Date().toLocaleTimeString()}`, res.sampleRate, res.channels));
  const buf = new AudioBuffer({ numberOfChannels: res.channels.length, length: res.channels[0].length, sampleRate: res.sampleRate });
  res.channels.forEach((c, i) => buf.copyToChannel(c, i));
  engine.cacheBuffer(id, buf);
  const dur = buf.duration;
  if (dur < 0.1) return toast('Take too short — discarded');
  const takeNo = app.project.clips.filter(c => c.trackId === L.trackId).length + 1;
  const clip = commit('Record take', p => { const c = addAudioClip(p, L.trackId, id, res.timelineStart, dur, `Take ${takeNo}`); c.offset = skip; c.duration = dur - skip; return c; });
  app.selectedClip = clip.id;
  engine.pos = res.timelineStart + clip.duration;
  refreshStudio();
  toast(`Recorded ${clip.duration.toFixed(1)} s${recorder.clipped ? ' — input clipped, lower the gain' : ''}`);
  saveProject({ quiet: true });
}

export const autoLatencyMs = () => Math.round(((engine.ctx?.baseLatency || 0) + (engine.ctx?.outputLatency || 0)) * 1000 + 10);

function renderRecPanel(force) {
  const panel = $('#recpanel', root); if (!panel) return;
  const show = force ?? (recorder.state !== 'idle');
  panel.hidden = !show; if (!show) { delete panel.dataset.open; return; }
  panel.dataset.open = '1';
  const st = app.settings;
  panel.innerHTML = `<div class="rp-top"><span class="rp-dot"></span><span class="rp-state" id="rp-state">Ready</span><span class="mono rp-timer" id="rp-timer">00:00.0</span>
      <span class="spacer"></span><button class="btn ghost sm" data-rp="pause">${icon('pause')}<span>Pause</span></button><button class="btn danger sm" data-rp="stop">${icon('stop')}<span>Stop</span></button></div>
    <canvas class="rp-wave" id="rp-wave"></canvas>
    <div class="rp-row"><span class="small muted rp-dev" title="Input device">${icon(/usb/i.test(recorder.deviceLabel || '') ? 'usb' : 'mic')} ${esc(recorder.deviceLabel || 'Microphone')}</span>
      <label class="rp-gain small">Gain <input type="range" min="0" max="4" step="0.01" value="${st.inputGain}" id="rp-gain"></label>
      <div class="meter h" id="rp-meter"><i></i><b class="clipled"></b></div></div>`;
  $('#rp-gain', panel).oninput = e => { recorder.setGain(+e.target.value); app.saveSettings({ inputGain: +e.target.value }); };
  panel.onclick = e => {
    const b = e.target.closest('[data-rp]'); if (!b) return;
    if (b.dataset.rp === 'stop') finishRecording();
    else if (recorder.state === 'paused') recorder.resume().then(() => { $('[data-rp=pause] span', panel).textContent = 'Pause'; });
    else if (recorder.state === 'recording') { recorder.pause(); $('[data-rp=pause] span', panel).textContent = 'Resume'; }
  };
  $('#rp-meter', panel).onclick = () => { recorder.clipped = false; };
}

const waveBuf = new Float32Array(2048);
function updateRecPanel() {
  const panel = $('#recpanel', root); if (!panel || panel.hidden) return;
  const stEl = $('#rp-state', panel), tEl = $('#rp-timer', panel);
  const sr = engine.ctx?.sampleRate || 48000;
  if (recorder.state === 'counting') { const left = recorder.recStartCtx - engine.ctx.currentTime; stEl.textContent = `Count-in ${Math.max(1, Math.ceil(left / (60 / app.project.bpm)))}`; }
  else stEl.textContent = { recording: 'Recording', paused: 'Paused', idle: 'Input' }[recorder.state] || '';
  panel.classList.toggle('recording', recorder.state === 'recording');
  tEl.textContent = fmtTime(recorder.frames / sr);
  if (live && recorder.state === 'recording') {
    live.pos = live.from + recorder.frames / sr;
    if (live.el) {
      const w = (live.pos - live.from) * pps(); live.el.style.width = Math.max(2, w) + 'px';
      const cv = $('canvas', live.el); const pk = live.peaks;
      if (pk.min.length) drawPeaks(cv, { rate: pk.rate, min: pk.min, max: pk.max }, 0, live.pos - live.from, 'rgba(0,0,0,.6)');
    }
  }
  // live waveform (oscilloscope) + meter
  const cv = $('#rp-wave', panel); if (!cv) return;
  recorder.waveform(waveBuf);
  const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth * dpr, hh = cv.clientHeight * dpr;
  if (cv.width !== w) cv.width = w; if (cv.height !== hh) cv.height = hh;
  const g = cv.getContext('2d'); g.clearRect(0, 0, w, hh);
  g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#f31b2c'; g.lineWidth = 2 * dpr; g.beginPath();
  for (let x = 0; x < w; x++) { const v = waveBuf[Math.floor(x / w * waveBuf.length)] || 0; const y = hh / 2 - v * hh * 0.45; x ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  const m = $('#rp-meter', panel), db = 20 * Math.log10(Math.max(1e-5, recorder.peak));
  m.firstElementChild.style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
  m.classList.toggle('clip', !!recorder.clipped);
}

/* ---------- input sheet ---------- */
export async function openInputSheet() {
  await engine.init(); await engine.resume();
  if (!(await openInput())) return;
  const st = app.settings;
  const s = sheet(`<div class="dlg input-sheet">
    <label class="ctl"><span>Input device</span><select class="field" id="in-dev"></select></label>
    <div id="in-native" class="small muted"></div>
    <label class="ctl"><span>Input gain <b id="in-gv">${(20 * Math.log10(st.inputGain || 1)).toFixed(1)} dB</b></span><input type="range" id="in-gain" min="0" max="4" step="0.01" value="${st.inputGain}"></label>
    <div class="meter h big" id="in-meter"><i></i><b class="clipled"></b></div>
    <canvas class="rp-wave" id="in-wave"></canvas>
    <div class="toggles">
      <label class="switch"><input type="checkbox" id="in-mon" ${st.monitoring ? 'checked' : ''}><span></span>Monitor through headphones (with track FX)</label>
      <label class="switch"><input type="checkbox" id="in-st" ${st.recordChannels === 2 ? 'checked' : ''}><span></span>Record in stereo (if the device supports it)</label>
    </div>
    <p class="small muted">Use headphones while monitoring to avoid feedback. Latency compensation: ${st.latencyMs ?? autoLatencyMs()} ms (change in Settings).</p>
  </div>`, { title: 'Input & recording', onClose: () => { cancelAnimationFrame(loop); if (recorder.state === 'idle') recorder.setMonitoring(false); } });
  const fill = async () => {
    const list = await Recorder.listInputs(), sel = $('#in-dev', s.body);
    sel.innerHTML = list.map(d => `<option value="${esc(d.deviceId)}" ${d.deviceId === recorder.deviceId ? 'selected' : ''}>${d.usb ? 'USB · ' : ''}${esc(d.label)}</option>`).join('') || '<option value="">Default microphone</option>';
    const nat = await nativeInputs();
    const usb = nat.filter(d => d.isUsb);
    $('#in-native', s.body).innerHTML = nat.length ? `${icon('usb')} Android sees ${nat.length} input${nat.length > 1 ? 's' : ''}: ${nat.map(d => `${esc(d.name)} <span class="tag">${esc(d.typeName)}</span>`).join(', ')}${usb.length ? '' : ' — plug in a USB mic (USB-C / OTG) and it appears here.'}` : '';
  };
  await fill();
  const onDev = () => fill(); recorder.addEventListener('devices', onDev);
  $('#in-dev', s.body).onchange = async e => {
    const id = e.target.value, label = e.target.selectedOptions[0]?.textContent.replace(/^USB · /, '') || '';
    app.saveSettings({ inputDeviceId: id, inputLabel: label });
    await recorder.open({ deviceId: id, channels: app.settings.recordChannels, gain: app.settings.inputGain });
    recorder.setMonitoring(app.settings.monitoring, engine.graph.strip(app.selectedTrack));
    toast(`Input: ${recorder.deviceLabel}`);
  };
  $('#in-gain', s.body).oninput = e => { const v = +e.target.value; recorder.setGain(v); app.saveSettings({ inputGain: v }); $('#in-gv', s.body).textContent = `${(20 * Math.log10(Math.max(1e-4, v))).toFixed(1)} dB`; };
  $('#in-mon', s.body).onchange = e => { app.saveSettings({ monitoring: e.target.checked }); recorder.setMonitoring(e.target.checked, engine.graph.strip(app.selectedTrack)); };
  $('#in-st', s.body).onchange = async e => { app.saveSettings({ recordChannels: e.target.checked ? 2 : 1 }); await recorder.open({ deviceId: app.settings.inputDeviceId, channels: app.settings.recordChannels, gain: app.settings.inputGain }); };
  recorder.setMonitoring(app.settings.monitoring, engine.graph.strip(app.selectedTrack));
  $('#in-meter', s.body).onclick = () => (recorder.clipped = false);
  let loop = 0;
  const buf = new Float32Array(2048);
  const draw = () => {
    loop = requestAnimationFrame(draw);
    if (!s.el.isConnected) { cancelAnimationFrame(loop); recorder.removeEventListener('devices', onDev); return; }
    const m = $('#in-meter', s.body), db = 20 * Math.log10(Math.max(1e-5, recorder.peak));
    m.firstElementChild.style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%'; m.classList.toggle('clip', !!recorder.clipped);
    const cv = $('#in-wave', s.body); recorder.waveform(buf);
    const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth * dpr, hh = cv.clientHeight * dpr; if (cv.width !== w) cv.width = w; if (cv.height !== hh) cv.height = hh;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, hh); g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent'); g.lineWidth = 2 * dpr; g.beginPath();
    for (let x = 0; x < w; x++) { const v = buf[Math.floor(x / w * buf.length)] || 0, y = hh / 2 - v * hh * 0.45; x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke();
  };
  draw();
}

/* ---------- mixer ---------- */
function renderMixer(main) {
  const p = app.project;
  const row = (t, i) => `<div class="mx-row" data-track="${t.id}" style="--c:${t.color}">
    <div class="mx-top"><span class="mx-n">${i + 1}</span><span class="mx-name">${esc(t.name)}</span>
      <button class="fx-chip ${t.fx.some(f => f.enabled) ? 'has' : ''}" data-act="fx">${t.fxPreset ? 'Fx ' + esc(t.fxPreset) : t.fx.some(f => f.enabled) ? 'Fx ' + t.fx.filter(f => f.enabled).length : '+ Fx'}</button>
      <div class="ms"><button class="m ${t.mute ? 'on' : ''}" data-act="mute">M</button><button class="s ${t.solo ? 'on' : ''}" data-act="solo">S</button></div>
      <button class="icon-btn sm" data-act="trackmenu" aria-label="Track menu">${icon('more')}</button></div>
    <div class="mx-ctl"><input type="range" class="vol" min="0" max="1.5" step="0.01" value="${t.volume}" data-vol aria-label="Volume">
      <span class="mx-db mono">${(20 * Math.log10(Math.max(1e-4, t.volume))).toFixed(1)}</span>
      <label class="pan"><span>L</span><input type="range" min="-1" max="1" step="0.01" value="${t.pan}" data-pan aria-label="Pan"><span>R</span></label></div>
    <div class="meter st" data-meter="${t.id}"><i></i><i></i><b class="clipled"></b></div></div>`;
  const m = p.master, ms = p.mastering;
  main.innerHTML = `<div class="mixer">${p.tracks.map(row).join('') || '<p class="muted pad">No tracks yet.</p>'}
    <div class="mx-row master"><div class="mx-top"><span class="mx-n">M</span><span class="mx-name">Master</span>
      <button class="fx-chip ${m.fx.some(f => f.enabled) ? 'has' : ''}" data-act="masterfx">${m.fx.some(f => f.enabled) ? 'Fx ' + m.fx.filter(f => f.enabled).length : '+ Fx'}</button></div>
      <div class="mx-ctl"><input type="range" class="vol" min="0" max="1.5" step="0.01" value="${m.volume}" data-mvol aria-label="Master volume"><span class="mx-db mono">${(20 * Math.log10(Math.max(1e-4, m.volume))).toFixed(1)}</span></div>
      <div class="meter st" data-meter="master"><i></i><i></i><b class="clipled"></b></div></div>
    <button class="mx-row mastering-row" data-go="mastering"><span>${icon('master')}</span><div><b>Mastering</b><small>${ms.enabled ? `${esc(ms.preset)} · ${ms.intensity}` : 'Off — tap to master your mix'}</small></div>${icon('chevron')}</button>
    <button class="btn ghost add-track" data-act="addtrack">${icon('plus')} Add track</button></div>`;
  let pushed = null;
  main.oninput = e => {
    const r = e.target, row = r.closest('[data-track]'); const t = row && track(row.dataset.track);
    const key = (row?.dataset.track || 'm') + (r.dataset.pan !== undefined ? 'p' : 'v');
    if (pushed !== key) { snapshotForUndo(r.dataset.pan !== undefined ? 'Pan' : 'Volume'); pushed = key; }
    if (r.dataset.vol !== undefined && t) { t.volume = +r.value; r.nextElementSibling.textContent = (20 * Math.log10(Math.max(1e-4, t.volume))).toFixed(1); }
    else if (r.dataset.pan !== undefined && t) t.pan = +r.value;
    else if (r.dataset.mvol !== undefined) { p.master.volume = +r.value; r.nextElementSibling.textContent = (20 * Math.log10(Math.max(1e-4, p.master.volume))).toFixed(1); }
    changed({ render: false });
  };
  main.onchange = () => { pushed = null; };
  main.onclick = e => {
    const go = e.target.closest('[data-go]'); if (go) { app.emit('navigate', go.dataset.go); return; }
    const led = e.target.closest('.meter'); if (led) { const id = led.dataset.meter; const s = id === 'master' ? engine.graph.master : engine.graph.strip(id); if (s) s.clip = false; led.classList.remove('clip'); }
    const b = e.target.closest('button[data-act]'); if (b?.dataset.act === 'mute' || b?.dataset.act === 'solo') setTimeout(() => refreshStudio(), 0);
  };
}

function updateMeters() {
  const g = engine.graph; if (!g) return;
  const set = (el, obj) => {
    if (!el || !obj) return;
    const [l, r] = g.readMeter(obj), bars = el.children;
    const pc = v => Math.max(0, Math.min(100, (20 * Math.log10(Math.max(1e-5, v)) + 60) / 60 * 100)) + '%';
    bars[0].style.width = pc(l); bars[1].style.width = pc(r); el.classList.toggle('clip', obj.clip);
  };
  for (const t of app.project.tracks) set($(`[data-meter="${t.id}"]`, root), g.strip(t.id));
  set($('[data-meter="master"]', root), g.master);
}

export function stopAllAudio() { if (recorder.state !== 'idle') finishRecording(); engine.stop(); updateTransport(); }
export function studioKey(e) {
  if (!root?.isConnected || e.target.closest('input,textarea,select')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'r' || e.key === 'R') toggleRecord();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && app.selectedClip) clipAction('del');
  else if (e.key === 's' && !e.ctrlKey && !e.metaKey && app.selectedClip) clipAction('split');
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject().then(() => toast('Project saved')); }
}
