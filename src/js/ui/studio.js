// Studio: multitrack timeline, clip editing, transport, recording panel and mixer.
import { $, $$, h, esc, icon, toast, sheet, menu, prompt, confirmDlg, fmtTime } from './dom.js';
import { app, commit, changed, track, undo, redo, saveProject, snapshotForUndo, newProject, engineOpts } from '../state.js';
import { engine } from '../audio/engine.js';
import { recorder, Recorder } from '../audio/recorder.js';
import { HowlDetector, headroomAdvice } from '../dsp/recdiag.js';
import { openDiagnostics } from './diagnostics.js';
import { store, audioRecord } from '../store/db.js';
import { playNoteLive } from '../audio/instruments.js';
import { canFreeze, freezeTrack as freezeModel, unfreezeTrack, flattenTrack, toggleClipLoop, setClipFades, createTrack, addAudioClip, addPatternClip, splitClip, duplicateClip, deleteClip, trimClip, moveClip, duplicateTrack, moveTrack, deleteTrack, projectDuration, refreshPatternClips, TRACK_COLORS, TRACK_TYPES, uid } from '../model/project.js';
import { secPerBar, snapTime } from '../dsp/music.js';
import { NOTE_NAMES, SCALE_LABELS, tunerScale } from '../dsp/scales.js';
import { peaksFor, drawPeaks, drawPattern, LivePeaks } from './waveform.js';
import { openFxPanel } from './fxpanel.js';
import { openFxSheet } from './fxsheet.js';
import { EFFECTS, CHAIN_PRESETS, newFx, chainFromPreset } from '../model/effects-def.js';
import { MASTERING_PRESETS } from '../model/mastering-def.js';
import { openDrumEditor, openPianoRoll } from './editors.js';
import { openExportSheet, exportTrack } from './exporter.js';
import { autoMeasureMastering, renderFreeze } from '../audio/render.js';
import { openClipMore } from './cliptools.js';
import { renderLyrics, renderProjectPanel, drawLyricsRuler, lyricsAutoScroll } from './lyrics.js';
import { nativeInputs, micPermission, requestMic, openAppSettings, isNative } from '../audio/native.js';
import { bt, compensationMs, BT_DEFAULT_LATENCY_MS, refreshBluetooth } from '../audio/bluetooth.js';
import { clampZoom, pinchDistance, pinchMidX, isPinching, pinchStep, timeAtX, anchoredScroll, wheelZoom, headerMode, headerWidth } from '../model/timeline-zoom.js';
import { logoMark } from './brand.js';
import { renderDockInto, initDock, ensureBeat, beatTick, colorFor, openInstrument } from './dock.js';
import { MEDIA_ACCEPT, classifyMedia, validateMedia, baseName, formatBytes, formatDuration, importErrorText } from '../model/media.js';
import { trackChain, tuneCorrects, findTuneStyle, tuneStyleId, STYLE_CATEGORIES } from '../model/tune.js';
import { styleArt } from '../model/style-art.js';
import { takeLatency, estimateNow, watchRoute } from '../audio/latency.js';
import { applyTakeLatency } from '../model/latency.js';
import { latencyBoxHtml, bindLatencyBox } from './latencybox.js';
import { fadeCurve } from '../audio/graph.js';
import { trackMixerHtml, bindTrackMixer } from './trackmixer.js';

const rowBase = () => ({ compact: 56, standard: 76, large: 96 }[app.settings.layout] || 76);
const rowH = t => (t?.collapsed ? 40 : Math.round(rowBase() * (app.settings.trackScale || 1)));
let root = null, mode = 'tracks', raf = 0, live = null, followScroll = true, autoScrolling = false, ignoreScrollUntil = 0;
// 1.6.9 DAW layout: the track-header column is fixed on the left (wide: name + Fx pill; compact on phones once the song
// scrolls away from 0:00: input icon + Fx badge). Only the timeline to its right scrolls and zooms.
let headMode = 'wide', pinching = false, activeDrag = null;
// 1.7.2: the dock under the timeline (null | 'beat' | 'inst' | 'mix') and the track whose mini strip is open
let dock = null, stripOpen = null;
// 1.8.3 multitrack view: phones keep the full lane header too (colour, name, M / S, volume beside every lane);
// 'compact' (icon + number) is still there as a choice in Project settings
// 1.8.4: phones default to 'auto' again, like the reference: name + FX beside each lane at 0:00, the column folds to an
// icon + Fx badge once the song scrolls, and a tap on a header opens the Track mixer panel (M / S / volume / pan)
const headPref = () => app.settings.trackHeader || 'auto';
/** 1.8.4: phone headers keep just the name + FX (M / S / volume / pan live in the Track mixer panel) unless 'wide' was chosen */
const phoneHead = () => innerWidth < 640 && headPref() !== 'wide';
let tmixOpen = false, tmixDispose = null;
const headW = () => headerWidth(headMode, innerWidth);
// timeline is padded on the left so time 0 can sit under the playhead, which always stays at the centre of the screen
// 1.8.1: #st-main's width is cached (kept current by the studio ResizeObserver) so per-frame code never forces a layout
let mainW = 0, renderGen = 0, tlInnerW = 0, tlPos = -1; // tlPos: last scrollLeft we wrote / saw (no read-after-write)
const mainWidth = () => mainW || (mainW = $('#st-main', root)?.clientWidth || innerWidth);
const padW = () => Math.max(0, Math.round((mainWidth() / 2) - headW()));
const pps = () => app.settings.zoom;
// 1.7.8: the timeline grows while playback / recording runs past its end, so the song keeps scrolling under the line
let extraDur = 0, stRO = null;
const tlDur = p => Math.max(projectDuration(p) + secPerBar(p.bpm, p.beatsPerBar, p.beatUnit) * 4, 60, extraDur);
/** 1.7.8: x of the fixed centre line inside #st-main — the line is NOT in the scrolling content, so it can never drift */
const lineX = () => headW() + padW();
function pinLine(ph) { const x = `translateX(${lineX()}px)`; if (ph.style.transform !== x) ph.style.transform = x; }

const EDIT_ACTS = new Set(['rec', 'undo', 'redo', 'rename', 'bpm', 'sig', 'key', 'selfx', 'styles', 'fxai', 'autopitch', 'addtrack', 'import', 'mute', 'solo', 'fx', 'arm', 'trackmenu', 'masterfx', 'mastering']);
const TRACK_EDIT_ACTS = new Set(['mute', 'solo', 'fx', 'arm', 'trackmenu']);
const PROJECT_EDIT_ACTS = new Set(['rename', 'bpm', 'sig', 'key', 'masterfx', 'mastering']);
const typeIcon = t => ({ audio: 'mic', drums: 'drums', synth: 'keys', bass: 'bass' }[t] || 'mic');

export function mountStudio(container) {
  root = container; extraDur = 0; mainW = 0; headMode = headPref() === 'compact' ? 'compact' : 'wide';
  initDock({ root, refresh: () => refreshStudio(), renderDock: () => renderDock(), setDock: id => setDock(id), repaintClip, openPianoRoll, openKeyboard, openDrumEditor, openFx: id => openPresets(id) });
  if (!app.project) {
    root.innerHTML = `<div class="empty-state glass"><div class="logo-mark big"></div><h2>No project open</h2><p class="muted">Start a new session or open one from Projects.</p><button class="btn primary" data-new>${icon('plus')} New project</button></div>`;
    $('[data-new]', root).onclick = async () => { await newProject(); mountStudio(root); };
    return;
  }
  root.innerHTML = `
  <div class="studio ll ${dock ? 'dock-open' : ''}">
    <header class="st-top">
      <span class="time mono" id="st-time">00:00.0</span>
      <button class="st-brand" data-act="session" aria-label="Project menu" aria-expanded="false">${logoMark(22)}<b>LumaLab</b></button>
      <button class="st-bpm" data-act="bpm" title="Tempo"></button>
    </header>
    <div class="st-nav">
      <button class="icon-btn st-back" data-act="back" aria-label="Back">${icon('arrowLeft')}</button>
      <div class="seg ll-seg" role="tablist" aria-label="Studio views">
        <button data-mode="tracks" role="tab" aria-label="Tracks" title="Tracks">${icon('waveBars')}</button>
        <button data-dock="beat" role="tab" aria-label="Beat Maker" title="Beat Maker">${icon('grid')}</button>
        <button data-dock="inst" role="tab" aria-label="Instruments" title="Instruments">${icon('pianoKeys')}</button>
        <button data-dock="mix" role="tab" aria-label="Mixer" title="Mixer">${icon('sliders')}</button>
      </div>
      <div class="st-navr"><button class="icon-btn st-cloud" data-act="projactions" title="Project actions: save, publish, export" aria-label="Project actions">${icon('cloud')}</button><button class="icon-btn st-loop" data-act="loop" title="Loop playback (set the region in Transport)" aria-label="Loop">${icon('refresh')}</button></div>
    </div>
    <div class="collab st-collab" data-collab hidden></div>
    <div class="st-bar" id="st-bar" role="toolbar" aria-label="Project">
      <button class="st-title" data-act="rename" title="Rename project"></button>
      <button class="chip" data-act="save" title="Save project" aria-label="Save">${icon('check')}<span>Save</span></button>
      <button class="chip" data-act="export" title="Export / share" aria-label="Export">${icon('share')}<span>Export</span></button>
      <button class="chip" data-act="publish" title="Publish music">${icon('upload')}<span>Publish</span></button>
      <button class="chip" data-act="mastering" title="Mastering presets with preview">${icon('sliders')}<span>Mastering</span></button>
      <button class="chip" data-mode="project" title="Project settings" aria-label="Project settings">${icon('hexagon')}<span>Project</span></button>
      <button class="chip" data-act="sig" title="Time signature"></button>
      <button class="chip" data-act="key" title="Project key (used by AutoPitch, harmony and piano roll)"></button>
      <button class="chip toggle" data-act="countin" title="Count-in before recording"></button>
      <button class="chip toggle" data-act="snap" title="Snap to grid">${icon('magnet')}<span>Snap</span></button>
      <button class="chip" data-act="transport" title="Speed, key shift and loop region">${icon('speed')}<span data-rate>1×</span></button>
      <button class="chip toggle" data-act="metro" aria-label="Metronome">${icon('metro')}<span>Click</span></button>
      <button class="chip kbd-btn" data-act="keyboard" aria-label="Keyboard">${icon('piano')}<span>Keys</span></button>
      <button class="chip" data-act="fxai" title="LUMA FX AI — describe a sound, get an effect chain">${icon('wand')}<span>FX AI</span></button>
      <button class="chip toggle" data-act="monitor" title="Hear yourself while recording (use headphones)">${icon('headphones')}<span>Monitor</span></button>
      <button class="chip" data-act="ai" title="AI music assistant" aria-label="AI assistant">${icon('sparkle')}<span>AI</span></button>
      <button class="chip" data-act="bug" title="Report a bug to the LumaLab team" aria-label="Report a bug">${icon('flag')}<span>Report a bug</span></button>
      <button class="chip" data-act="maximize" title="Maximize the studio" aria-label="Maximize studio"><b data-maxi>⤢</b></button>
    </div>
    <div class="st-body"><div class="st-main" id="st-main"></div><aside class="st-insp glass" id="st-insp" aria-label="Track inspector"></aside></div>
    <div class="clipbar" id="clipbar" hidden role="toolbar" aria-label="Clip tools">
      <div class="cb-pill">
        <button data-clip="split" title="Split at the playhead" aria-label="Split">${icon('split')}</button>
        <button data-clip="del" title="Delete clip" aria-label="Delete">${icon('trash')}</button>
        <button data-clip="dup" title="Duplicate clip" aria-label="Duplicate">${icon('copy')}</button>
        <button data-clip="loop" title="Loop / repeat the clip (drag its right handle to repeat more)" aria-label="Loop clip">${icon('loop')}</button>
        <button data-clip="ai" title="Clip AI: Voice Cleaner, Voice Changer, Harmonizer, Splitter, Audio-to-MIDI, Beat Match" aria-label="Clip AI">${icon('ai')}</button>
        <button data-clip="edit" title="Edit pattern" aria-label="Edit pattern">${icon('edit')}</button>
      </div>
      <button class="cb-more" data-clip="more" title="More clip tools" aria-label="More clip tools">${icon('dots')}</button>
    </div>
    <div class="recpanel glass" id="recpanel" hidden></div>
    <section class="st-dock" id="st-dock" aria-label="Beat Maker, instruments and mixer"></section>
    <div class="st-tools" role="toolbar" aria-label="Track tools">
      <div class="tl-grp">
        <button class="tool" data-act="input" title="Input, gain & monitoring" aria-label="Input">${icon('mic')}</button>
        <button class="tool fx-thumb" data-act="selfx" data-fxthumb title="Presets & effects on the selected track" aria-label="Effects on the selected track"><span class="fxt-art" aria-hidden="true">${icon('fx')}</span><i class="fxt-badge" aria-hidden="true">Fx</i></button>
        <span class="tool pill ap-pill" data-ap-pill><button class="ap-dot" data-act="aptoggle" role="switch" aria-checked="false" aria-label="AutoPitch on / off" title="AutoPitch on / off"><i class="tune-badge">On</i></button><button class="ap-open" data-act="autopitch" title="AutoPitch Vocal Styles on the selected track (separate from its effects)">${icon('tune')}<span>AutoPitch</span></button></span>
      </div>
      <span class="spacer"></span>
      <button class="tool fxai-tool" data-act="fxai" title="FX AI: analyze the track and make an effect that fits it" aria-label="FX AI">${icon('wand')}</button>
      <button class="tool" data-act="tracktools" title="Track tools: Voice Cleaner, Voice Changer, Harmonizer, Splitter, FX AI, Edit pitch" aria-label="Track tools">${icon('sparkle')}</button>
      <button class="tool imp" data-act="import" title="Import audio or the audio of a video (MP4, MOV, WebM) onto a new track at the playhead" aria-label="Import audio or video">${icon('importAudio')}</button>
    </div>
    <footer class="transport">
      <button class="icon-btn" data-act="mixer" aria-label="Mixer" title="Mixer">${icon('mixer')}</button>
      <button class="icon-btn" data-act="undo" aria-label="Undo">${icon('undo')}</button>
      <button class="icon-btn" data-act="start" aria-label="Back to start">${icon('toStart')}</button>
      <button class="rec-btn" data-act="rec" aria-label="Record">${icon('rec')}</button>
      <button class="icon-btn play" data-act="play" aria-label="Play">${icon('play')}</button>
      <button class="icon-btn" data-act="redo" aria-label="Redo">${icon('redo')}</button>
      <button class="icon-btn" data-mode="lyrics" aria-label="Lyrics & notes" title="Lyrics & notes">${icon('pencilSpark')}</button>
    </footer>
  </div>`;
  if (dock) renderDock();
  root.onclick = onClick;
  // 1.7.7: long-press a track header (≈0.5 s, finger held still) = the track menu, like the reference
  root.onpointerdown = e => {
    const head = e.target.closest('.tl-row[data-track] .tl-head'); if (!head || e.button > 0 || e.target.closest('input')) return; // 1.8.3: not on the lane volume slider
    const row = head.closest('[data-track]'), x0 = e.clientX, y0 = e.clientY;
    const cancel = () => { clearTimeout(timer); head.removeEventListener('pointerup', cancel); head.removeEventListener('pointercancel', cancel); head.removeEventListener('pointermove', move); };
    const move = ev => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) cancel(); };
    const timer = setTimeout(() => { cancel(); const t = track(row.dataset.track); if (!t) return; selectTrack(t.id, false); longPressAt = Date.now(); trackMenu(head, t); }, 500);
    head.addEventListener('pointerup', cancel); head.addEventListener('pointercancel', cancel); head.addEventListener('pointermove', move);
  };
  root.oninput = e => { // 1.7.2 mini strip volume
    const r = e.target; if (r.dataset.tvol === undefined) return;
    const t = track(r.closest('[data-track]')?.dataset.track); if (!t) return;
    if (!app.canEditTrack(t) || app.readOnly) return;
    if (r._g !== t.id) { snapshotForUndo('Volume'); r._g = t.id; }
    t.volume = +r.value; r.style.setProperty('--v', (t.volume / 1.5) * 100 + '%'); r.title = `Volume ${Math.round(t.volume * 100)}%`; changed({ render: false });
  };
  root.onchange = e => { if (e.target.dataset?.tvol !== undefined) e.target._g = null; }; // 1.8.3: each drag of a lane / strip volume is its own undo step
  bindInspector();
  bindDrop();
  toggleSession(sessionPref ?? wideStudio(), { remember: false });
  renderHeader();
  renderMain();
  renderInspector();
  updateTransport();
  startLoop();
  // 1.7.8: when the studio changes size (rotate, split screen, desktop window) the centre line moves to the new centre and
  // the timeline padding follows, so the song time under the line stays the same
  stRO?.disconnect();
  const stMain = $('#st-main', root); let lastW = stMain?.clientWidth || 0, roT = 0;
  if (stMain && typeof ResizeObserver !== 'undefined') {
    stRO = new ResizeObserver(() => {
      const w = stMain.clientWidth; if (!w || w === lastW) return; lastW = w; mainW = w;
      const ph = $('#playhead', root); if (ph) pinLine(ph);
      clearTimeout(roT); roT = setTimeout(() => { if (mode === 'tracks' && root?.isConnected && $('#tl', root)) { renderMain(); placePlayhead(); } }, 60);
    });
    stRO.observe(stMain);
  }
}

export function unmountStudio() { cancelAnimationFrame(raf); raf = 0; }

/** 1.8.3 AutoPitch pill state: 'off' | 'on' (Classic — the only style that corrects pitch) | 'style' (any other style) */
export function apPillState(tune) { if (!tune?.enabled) return 'off'; return tuneCorrects(tune) ? 'on' : 'style'; }
export const AP_PILL_LABEL = { off: 'Off', on: 'On', style: 'Style' };
const apStyleName = tune => findTuneStyle(tuneStyleId(tune))?.name || 'Style';
/** 1.7.7 AutoPitch pill: On / Off follows the selected track's Tune (also refreshed on every audio change) */
function apPill(st = track(app.selectedTrack)) {
  const pill = root && $('[data-ap-pill]', root); if (!pill) return;
  const on = !!st?.tune?.enabled, off = !!st && st.type !== 'audio';
  pill.classList.toggle('on', on); $('[data-act=autopitch]', pill).classList.toggle('on', on);
  const dot = $('[data-act=aptoggle]', pill); dot.setAttribute('aria-checked', on); dot.classList.toggle('on', on);
  // 1.8.3: a non-Classic style reads "Style" (it plays, but never pitch-corrects — only Classic does); Classic reads "On"
  const state = apPillState(st?.tune), badge = $('.tune-badge', dot);
  pill.dataset.apState = state; if (badge) badge.textContent = AP_PILL_LABEL[state];
  dot.setAttribute('aria-label', state === 'style' ? `AutoPitch: vocal style on (${apStyleName(st.tune)}, no pitch correction) — tap to switch off` : state === 'on' ? 'AutoPitch on (Classic pitch correction) — tap to switch off' : 'AutoPitch off — tap to switch on');
  $$('button', pill).forEach(b => (b.disabled = off));
  fxThumb(st);
}
/**
 * 1.8.5 the bottom bar FX button like the reference: a round thumbnail of the selected track's active Vocal Style art
 * (the 1.8.3 preset card art) with a small "Fx" badge on its top-right; the FX icon when no style is on (tinted when the
 * track has effects, dimmed when it has none).
 */
export function fxThumbState(t) {
  if (!t) return { kind: 'icon', on: false };
  if (t.tune?.enabled) { const sid = tuneStyleId(t.tune), st = findTuneStyle(sid); if (st) return { kind: 'art', on: true, id: st.id, name: st.name, cat: st.cat }; }
  return { kind: 'icon', on: trackHasFx(t) };
}
function fxThumb(t = track(app.selectedTrack)) {
  const b = root && $('[data-fxthumb]', root); if (!b) return;
  const s = fxThumbState(t), key = JSON.stringify(s); if (b.dataset.k === key) return; b.dataset.k = key;
  const art = $('.fxt-art', b);
  b.classList.toggle('has', s.on); b.classList.toggle('art', s.kind === 'art');
  if (s.kind === 'art') {
    const a = styleArt(findTuneStyle(s.id), STYLE_CATEGORIES.find(c => c.id === s.cat));
    art.style.cssText = `--a:${a.a};--b:${a.b};--ang:${a.angle}deg`; art.innerHTML = a.svg;
    b.setAttribute('aria-label', `Effects on the selected track — ${s.name} style`);
  } else { art.style.cssText = ''; art.innerHTML = icon('fx'); b.setAttribute('aria-label', s.on ? 'Effects on the selected track' : 'Add effects to the selected track'); }
}
app.addEventListener('audiochange', () => { if (root?.isConnected) apPill(); });
function renderHeader() {
  const p = app.project; if (!root || !p) return;
  $('.st-title', root).textContent = p.name + (app.dirty ? ' •' : '');
  $('[data-act=bpm]', root).innerHTML = `<b>${p.bpm}</b> BPM`;
  $('[data-act=sig]', root).textContent = `${p.beatsPerBar}/${p.beatUnit}`;
  $('[data-act=key]', root).textContent = `${NOTE_NAMES[p.key]} ${p.scale === 'minor' ? 'min' : p.scale === 'major' ? 'maj' : SCALE_LABELS[p.scale] || ''}`;
  const ci = app.settings.countIn;
  const cib = $('[data-act=countin]', root); cib.textContent = ci ? `Count-in ${ci}` : 'No count-in'; cib.classList.toggle('on', !!ci);
  $('[data-act=snap]', root).classList.toggle('on', app.settings.snap);
  $('[data-act=loop]', root).classList.toggle('on', !!p.loop?.on);
  const tb = $('[data-act=transport]', root); tb.classList.toggle('on', engine.rate !== 1 || engine.pitch !== 0);
  $('[data-rate]', tb).textContent = `${engine.rate === 1 ? '1' : engine.rate.toFixed(2)}×${engine.pitch ? ` ${engine.pitch > 0 ? '+' : ''}${engine.pitch} st` : ''}`;
  $('[data-act=metro]', root).classList.toggle('on', engine.metronome);
  $$('[data-mode]', root).forEach(b => { const on = b.dataset.mode === mode && !(b.dataset.mode === 'tracks' && dock); b.classList.toggle('on', on); if (b.getAttribute('role') === 'tab') b.setAttribute('aria-selected', on); });
  $$('[data-dock]', root).forEach(b => { b.classList.toggle('on', b.dataset.dock === dock); b.setAttribute('aria-selected', String(b.dataset.dock === dock)); });
  const st = track(app.selectedTrack);
  apPill(st);
  $('[data-act=monitor]', root).classList.toggle('on', !!app.settings.monitoring);
  $$('[data-act=fxai]', root).forEach(b => { b.disabled = !st; });
  $('[data-act=undo]', root).disabled = !app.history.canUndo;
  $('[data-act=redo]', root).disabled = !app.history.canRedo;
}

/* ---------- 1.7.2 dock + session drawer ---------- */
function renderDock() {
  const el = $('#st-dock', root); if (!el) return;
  $('.studio', root)?.classList.toggle('dock-open', !!dock);
  renderDockInto(el, dock);
}
function setDock(id) {
  if (id === 'beat') ensureBeat({ create: false }); // 1.7.6: no track until the user adds a step or taps Start a beat
  dock = id || null;
  if (dock && mode !== 'tracks') mode = 'tracks';
  renderHeader(); renderDock(); requestAnimationFrame(() => renderMain()); updateClipbar();
}
export function openBeatMaker() { if (!root || !$('.studio', root)) return; setDock('beat'); }
// 1.7.6: the project menu (logo) opens and closes the session drawer at every screen size; on a desktop-sized window
// it starts open. The choice is kept while the app runs.
let sessionPref = null;
const wideStudio = () => !!window.matchMedia?.('(min-width: 1280px) and (min-height: 700px)').matches;
function toggleSession(force, { remember = true } = {}) {
  const st = $('.studio', root); if (!st) return;
  const on = force ?? !st.classList.contains('bar-open');
  st.classList.toggle('bar-open', on); $('[data-act=session]', root)?.setAttribute('aria-expanded', String(on));
  if (remember) sessionPref = on;
}
/** close the mini strip without rebuilding the timeline */
/** 1.8.4 Track mixer panel (phones): opened by a tap on a track header, closed by a tap on the lanes or the header again */
function toggleTrackMixer(on = !tmixOpen) {
  tmixOpen = on; if (on) { app.selectedClip = null; updateClipbar(); }
  const main = $('#st-main', root); if (!main) return;
  if (on) mountTrackMixer(main); else { tmixDispose?.(); tmixDispose = null; $('#tmix', main)?.remove(); $$('.tl-head', main).forEach(h => h.setAttribute('aria-expanded', 'false')); }
}
function mountTrackMixer(main) {
  tmixDispose?.(); $('#tmix', main)?.remove();
  main.insertAdjacentHTML('beforeend', trackMixerHtml(app.project));
  const box = $('#tmix', main); tmixDispose = bindTrackMixer(box, { onClose: () => toggleTrackMixer(false) });
  if (!main._tmixOutside) {
    main._tmixOutside = true;
    main.addEventListener('pointerdown', e => { if (tmixOpen && !e.target.closest('#tmix') && !e.target.closest('.tl-head')) toggleTrackMixer(false); }, true);
  }
}
function closeStrip() { if (!stripOpen) return; stripOpen = null; $$('.trk-strip', root).forEach(n => n.remove()); $$('.tl-row.strip-on', root).forEach(n => n.classList.remove('strip-on')); }
/** repaint one clip's canvas (Beat Maker edits a pattern without rebuilding the timeline) */
export function repaintClip(id) { const el = root && $(`.clip[data-clip-id="${id}"]`, root), c = app.project?.clips.find(x => x.id === id); if (el && c) paintClip(el, c); }
/** 1.7.2 Presets & effects screen for a track (falls back to the first track) */
function openPresets(trackId, opts = {}) {
  const t = track(trackId) || track(app.selectedTrack) || app.project.tracks.find(x => x.type === 'audio') || app.project.tracks[0];
  if (!t) return toast('Add or record a track first');
  selectTrack(t.id, false);
  import('./presets.js').then(m => m.openPresets(t.id, opts));
}

export function refreshStudio() {
  if (!root || !app.project || !$('.studio', root)) return;
  renderHeader(); renderMain(); updateClipbar(); renderInspector(); if (dock) renderDock();
  if (live?.el) $(`.tl-row[data-track="${live.trackId}"] .tl-lane`, root)?.appendChild(live.el); // keep the growing take visible
}

function renderMain() {
  const main = $('#st-main', root);
  renderGen++; mainW = main?.clientWidth || 0; pz = null; // 1.8.1: one layout read per render, cached for per-frame code
  main.classList.toggle('alt-view', mode === 'lyrics' || mode === 'project');
  $('.studio', root)?.classList.toggle('mode-lyrics', mode === 'lyrics');
  if (mode === 'mixer') return renderMixer(main);
  if (mode === 'lyrics') return renderLyrics(main);
  if (mode === 'project') return renderProjectPanel(main);
  const p = app.project, HW = headW();
  const dur = tlDur(p);
  const PW = padW(), W = Math.ceil(dur * pps() + ($('#st-main', root)?.clientWidth || innerWidth) / 2); // + half a view so the end can scroll under the centre playhead
  const prevScroll = $('#tl', main) ? [$('#tl', main).scrollLeft, $('#tl', main).scrollTop] : null;
  tlInnerW = HW + PW + W; tlPos = -1;
  main.innerHTML = `<div class="tl-scroll" id="tl"><div class="tl-inner mt ${headMode === 'compact' ? 'compact-head' : ''} ${phoneHead() ? 'phone-head' : ''}" style="width:${HW + PW + W}px;--hw:${HW}px;--pad:${PW}px">
    <div class="tl-ruler"><div class="tl-corner"><span class="muted small">${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'}</span></div><div class="tl-pad"></div><div class="tl-ticks" style="width:${W}px;--bpx:${secPerBar(p.bpm, p.beatsPerBar, p.beatUnit) * pps()}px" data-dens="${rulerDensity(p, dur, pps())}">${rulerHtml(p, dur)}${loopHtml(p, pps())}</div></div>
    ${p.tracks.map((t, i) => rowHtml(t, W, i)).join('')}
    <div class="tl-row add-row"><div class="tl-head"><button class="add-track" data-act="addtrack" aria-label="Add track" title="Add track">${icon('plus')}</button>${headMode !== 'compact' ? `<button class="icon-btn sm import-btn" data-act="import" title="Import audio or video" aria-label="Import audio or video">${icon('importAudio')}</button>` : ''}</div><div class="tl-pad"></div><div class="tl-lane empty-lane" style="width:${W}px"></div></div>
  </div></div><div class="tl-playhead tl-line" id="playhead" aria-hidden="true"></div>`;
  const tl = $('#tl', main);
  ignoreScrollUntil = performance.now() + 120;
  if (prevScroll) { tl.scrollLeft = prevScroll[0]; tl.scrollTop = prevScroll[1]; }
  drawClips();
  bindTimeline(tl);
  updateHeaderMode(tl);
  placePlayhead();
  if (tmixOpen) mountTrackMixer(main);
  if (!p.tracks.length) $('.add-row .tl-lane', main).innerHTML = `<div class="lane-hint">Tap <b>+</b> to add a vocal, beat, instrument or imported song — or hit record.</div>`;
}

/** 1.8.1: the ruler's bars are placed with one CSS variable (--bpx, the bar width in px), so zooming only sets that
 * variable — the ruler is rebuilt only when its density (labels every 1/2/4 bars, beat ticks) or length changes */
const rulerDensity = (p, dur, z) => { const px = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit) * z; return `${px < 28 ? 4 : px < 56 ? 2 : 1}|${px > 90 ? 1 : 0}|${Math.ceil(dur)}|${p.beatsPerBar}`; };
function rulerHtml(p, dur) {
  const bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit), px = bar * pps();
  const every = px < 28 ? 4 : px < 56 ? 2 : 1;
  let s = '';
  const beats = px > 90 ? Array.from({ length: p.beatsPerBar - 1 }, (_, b) => `<i style="left:${((b + 1) / p.beatsPerBar) * 100}%"></i>`).join('') : '';
  for (let i = 0; i * bar < dur; i++) s += `<div class="bar" style="left:calc(var(--bpx) * ${i});width:var(--bpx)">${i % every === 0 ? `<span>${i + 1}</span>` : ''}${beats}</div>`;
  return s;
}
const loopHtml = (p, z) => (p.loop?.end > p.loop?.start ? `<div class="loop-region ${p.loop.on ? 'on' : ''}" style="left:${p.loop.start * z}px;width:${(p.loop.end - p.loop.start) * z}px"></div>` : '');
/** write the ruler for zoom z: only the bar-width variable when the density is unchanged */
function paintRuler(ticks, p, dur, z) {
  const d = rulerDensity(p, dur, z), bpx = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit) * z;
  ticks.style.setProperty('--bpx', bpx + 'px');
  if (ticks.dataset.dens !== d) { ticks.dataset.dens = d; ticks.innerHTML = rulerHtml(p, dur) + loopHtml(p, z); return; }
  const lr = ticks.querySelector('.loop-region'); if (lr && p.loop?.end > p.loop?.start) { lr.style.left = p.loop.start * z + 'px'; lr.style.width = (p.loop.end - p.loop.start) * z + 'px'; }
}

function rowHtml(t, W, idx = 0) {
  const fxCount = t.fx.filter(f => f.enabled).length;
  // 1.7.0: count chip; opens the track effects. 1.8.5: like the reference, a track whose only processing is a Vocal Style
  // shows the style's name (the Fx pill in the corner already says it has effects)
  const fxLabel = fxCount ? `FX ${fxCount}` : t.tune?.enabled ? esc(findTuneStyle(tuneStyleId(t.tune))?.name || 'Style') : '+ FX';
  const sel = app.selectedTrack === t.id, wide = headMode !== 'compact';
  return `<div class="tl-row ${sel ? 'sel' : ''} ${t.frozen ? 'frozen' : ''} ${t.collapsed ? 'collapsed' : ''} ${t.autoLane ? 'auto-on' : ''} ${stripOpen === t.id ? 'strip-on' : ''} ${rowH(t) < 64 ? 'short' : ''}" data-track="${t.id}" data-type="${t.type}" style="--c:${t.color};height:${rowH(t)}px">
    <div class="tl-head">
      <button class="trk-icon" data-act="strip" title="${esc(t.name)}" aria-label="Track ${idx + 1}: ${esc(t.name)}${fxCount ? ` · FX ${fxCount}` : ''}" aria-expanded="${stripOpen === t.id}">${icon(typeIcon(t.type))}<small class="trk-n">${idx + 1}</small></button>
      ${fxPillHtml(t, fxCount)}
      ${wide ? `<div class="trk-meta">
        <button class="trk-name" data-act="${phoneHead() ? 'strip' : 'trackmenu'}">${esc(t.name)}</button>
        ${t.autoLane ? `<span class="auto-ctl"><button class="auto-chip" data-act="autolane" title="Switch lane">${t.autoLane === 'pan' ? 'Pan' : 'Volume'} ▾</button><button class="auto-x" data-act="autoclose" aria-label="Hide automation">✕</button></span>` : t.frozen ? `<button class="fx-chip frozen" data-act="fx" title="Frozen: effects are rendered into audio. Tap to unfreeze.">${icon('snow')} Frozen</button>` : `<button class="fx-chip ${fxCount ? 'has' : ''}" data-act="fx">${fxLabel}</button>`}
      </div>
      ${phoneHead() ? (t.mute || t.solo ? `<i class="trk-flag">${t.solo ? 'S' : 'M'}</i>` : '') : `<div class="ms"><button class="m ${t.mute ? 'on' : ''}" data-act="mute" aria-label="Mute ${esc(t.name)}" aria-pressed="${!!t.mute}">M</button><button class="s ${t.solo ? 'on' : ''}" data-act="solo" aria-label="Solo ${esc(t.name)}" aria-pressed="${!!t.solo}">S</button></div>
      <input type="range" class="ll-range mt-vol" min="0" max="1.5" step="0.01" value="${t.volume}" data-tvol aria-label="${esc(t.name)} volume" title="Volume ${Math.round(t.volume * 100)}%" style="--v:${(t.volume / 1.5) * 100}%">`}` : `${t.autoLane ? `<span class="auto-ctl mini"><button class="auto-chip" data-act="autolane" title="Switch lane">${t.autoLane === 'pan' ? 'Pan' : 'Vol'}</button><button class="auto-x" data-act="autoclose" aria-label="Hide automation">✕</button></span>` : ''}${t.frozen ? '<i class="trk-flag frz" title="Frozen">❄</i>' : t.mute || t.solo ? `<i class="trk-flag">${t.solo ? 'S' : 'M'}</i>` : ''}`}
      ${stripOpen === t.id ? stripHtml(t) : ''}
    </div>
    <div class="tl-pad"></div><div class="tl-lane" style="width:${W}px"></div>
  </div>`;
}
/**
 * 1.8.5 Fx badge like the reference: a small pill in the track's colour at the bottom-left corner of the header (never on
 * the input icon or the track number). Lit when the track has effects, Tune or a frozen FX render; dimmed when it has
 * none. A tap opens the track's effects.
 */
export const trackHasFx = (t, fxCount = (t?.fx || []).filter(f => f.enabled).length) => !!(fxCount || t?.tune?.enabled || t?.frozen);
function fxPillHtml(t, fxCount) {
  const on = trackHasFx(t, fxCount);
  return `<button class="trk-fxp ${on ? 'has' : 'none'}" data-act="fx" aria-label="${on ? `Effects on ${esc(t.name)}${fxCount ? ` (${fxCount})` : ''}` : `Add effects to ${esc(t.name)}`}" title="${on ? 'Effects' : 'No effects yet — tap to add'}">Fx</button>`;
}
/** 1.7.2 mini strip beside a tapped track header: name, M, S, FX, volume, … menu */
function stripHtml(t) {
  const fxCount = t.fx.filter(f => f.enabled).length;
  return `<div class="trk-strip" data-strip role="group" aria-label="${esc(t.name)} controls">
    <div class="ts-top"><button class="ts-name" data-act="renametrack" title="Rename track">${esc(t.name)}</button><button class="icon-btn sm ts-more" data-act="trackmenu" aria-label="Track menu">${icon('more')}</button></div>
    <div class="ts-row"><button class="ts-b m ${t.mute ? 'on' : ''}" data-act="mute" aria-label="Mute">M</button><button class="ts-b s ${t.solo ? 'on' : ''}" data-act="solo" aria-label="Solo">S</button><button class="ts-b fx ${fxCount || t.frozen ? 'has' : ''}" data-act="fx" aria-label="Effects${fxCount ? ` (${fxCount})` : ''}">${t.frozen ? icon('snow') : 'FX'}</button>
      <input type="range" class="ll-range ts-vol" min="0" max="1.5" step="0.01" value="${t.volume}" data-tvol aria-label="${esc(t.name)} volume" style="--v:${(t.volume / 1.5) * 100}%"></div>
  </div>`;
}

function drawClips() {
  const p = app.project;
  for (const t of p.tracks) {
    const lane = $(`.tl-row[data-track="${t.id}"] .tl-lane`, root); if (!lane) continue;
    lane.innerHTML = '';
    for (const c of p.clips.filter(c => c.trackId === t.id)) lane.appendChild(clipEl(c, t));
    if (t.autoLane) drawAuto(t, lane);
  }
  placeClipbar();
}

/** 1.7.0: audio clips no longer show the imported file's name ("song - 1797987 (denoised)"): only a name the user typed
 *  in the Clip sheet (c.userNamed), pattern clips keep "Beat" / "Notes". Clips without a label give the waveform the full height. */
export const clipLabel = c => (c.kind !== 'audio' || c.userNamed ? String(c.name || '') : '');
function clipEl(c, t) {
  const label = c.kind === 'drums' && !c.userNamed ? '' : `${t.frozen ? '❄ ' : ''}${c.loopLen ? '↻ ' : ''}${esc(clipLabel(c))}`.trim(); // 1.7.2: beats show only their waveform
  const el = h(`<div class="clip ${app.selectedClip === c.id ? 'sel' : ''} ${c.loopLen ? 'looped' : ''} ${label ? '' : 'nolabel'}" data-clip-id="${c.id}" style="left:${c.start * pps()}px;width:${Math.max(4, c.duration * pps())}px;--c:${t.color}">
    ${label ? `<div class="clip-name">${label}</div>` : ''}<canvas></canvas><div class="edge l" aria-label="Trim start"></div><div class="edge r" aria-label="Trim end"></div><div class="fade-h in" aria-label="Fade in" title="Drag to fade in"></div><div class="fade-h out" aria-label="Fade out" title="Drag to fade out"></div></div>`);
  placeFadeHandles(el, c);
  requestAnimationFrame(() => paintClip(el, c));
  return el;
}

async function paintClip(el, c) {
  const cv = $('canvas', el); if (!cv || !el.isConnected) return;
  if (c.kind === 'audio') {
    const buf = await engine.loadAudio(c.audioId);
    if (buf && el.isConnected) drawPeaks(cv, peaksFor(c.audioId, buf), c.offset, c.duration, clipInk(el), c.gain ?? 1, c.loopLen, c.loopPhase);
  } else if (c.kind === 'drums') {
    // 1.7.2: a beat shows its rendered waveform in the track colour (teal), like an audio clip
    try {
      const { renderPatternClip } = await import('../audio/instruments.js');
      const buf = await renderPatternClip(c, app.project.bpm, 22050);
      const key = 'pat:' + hashStr(JSON.stringify([c.pattern, app.project.bpm]));
      if (el.isConnected) drawPeaks(cv, peaksFor(key, buf), c.offset, c.duration, clipInk(el), 1.25, c.loopLen ? Math.min(c.loopLen, buf.duration) : 0, c.loopPhase);
    } catch { drawPattern(cv, c, app.project.bpm, clipInk(el)); }
  } else drawPattern(cv, c, app.project.bpm, clipInk(el));
  drawClipOverlay(cv, c); placeFadeHandles(el, c);
}
/** 1.8.5: the fade handles sit on the clip's top corners, moved in by the fade length */
function placeFadeHandles(el, c) {
  const fi = $('.fade-h.in', el), fo = $('.fade-h.out', el); if (!fi || !fo) return;
  fi.style.left = `${(c.fadeIn || 0) * pps()}px`; fo.style.right = `${(c.fadeOut || 0) * pps()}px`;
  el.classList.toggle('has-fade', !!(c.fadeIn || c.fadeOut));
}
const hashStr = str => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
/** waveform colour: the track colour (lavender / teal) on the dark clip in the 1.8 look */
const clipInk = el => getComputedStyle(el).getPropertyValue('--c').trim() || '#2dd4bf';
/** 1.6.6: fade ramps and loop seams drawn over the waveform */
function drawClipOverlay(cv, c) {
  if (!cv.width || (!c.fadeIn && !c.fadeOut && !c.loopLen)) return;
  const g = cv.getContext('2d'), w = cv.width, hh = cv.height, k = w / c.duration;
  g.save(); g.fillStyle = 'rgba(0,0,0,.35)'; g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = Math.max(1, w / 600);
  // 1.7.8: the ramp follows the fade shape (Linear · S-curve · Fast · Slow)
  const ramp = (x0, x1, shape, out) => { const pts = []; for (let i = 0; i <= 24; i++) { const u = i / 24; pts.push([x0 + (x1 - x0) * u, hh * (1 - fadeCurve(out ? 1 - u : u, shape))]); } return pts; };
  const drawFade = pts => { g.beginPath(); g.moveTo(pts[0][0], 0); for (const [x, y] of pts) g.lineTo(x, y); g.lineTo(pts.at(-1)[0], 0); g.closePath(); g.fill(); g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
  if (c.fadeIn) drawFade(ramp(0, c.fadeIn * k, c.fadeInShape, false));
  if (c.fadeOut) drawFade(ramp(w - c.fadeOut * k, w, c.fadeOutShape, true));
  if (c.loopLen) { g.setLineDash([4, 4]); for (let t = c.loopLen - (c.loopPhase || 0); t < c.duration - 1e-3; t += c.loopLen) { if (t <= 0) continue; g.beginPath(); g.moveTo(t * k, 0); g.lineTo(t * k, hh); g.stroke(); } }
  g.restore();
}

const setTime = (() => { let last = ''; return v => { const s = fmtTime(v); if (s === last && s) return; const tm = $('#st-time', root); if (tm) { tm.textContent = s; last = s; } }; })();
function placePlayhead() {
  if (mode === 'lyrics') { drawLyricsRuler(); lyricsAutoScroll(recorder.state === 'recording' ? live?.pos ?? engine.position : engine.position, engine.playing || recorder.state === 'recording'); const tm = $('#st-time', root); if (tm) tm.textContent = fmtTime(engine.position); }
  const ph = $('#playhead', root); if (!ph) return;
  const t = recorder.state === 'recording' ? live?.pos ?? engine.position : engine.position;
  if (pz) { pinLine(ph); previewPaint(); setTime(engine.playing || recorder.state !== 'idle' ? t : (pz.s ?? 0) / pps()); return; } // 1.8.1 pinch preview
  const tl0 = $('#tl', root);
  if (!followScroll && tl0 && (engine.playing || recorder.state !== 'idle')) {
    // 1.7.6: the fingers are scrubbing during playback — the centre line never moves; it shows the time under it,
    // and playback seeks there when the swipe settles
    const at = Math.max(0, (tlPos >= 0 ? tlPos : tl0.scrollLeft) / pps());
    pinLine(ph); setTime(at);
    if (app.selectedClip) placeClipbar();
    return;
  }
  pinLine(ph);
  // 1.8.1: the scroll is written first (while layout is still clean), then the time label and the clip bar — so a
  // frame costs at most one layout instead of a forced layout after every text change
  if (followScroll) {
    // fixed centre playhead: once the playhead reaches the middle of the lanes it stays there and the timeline
    // scrolls underneath it (before that, near the start, it moves from the left edge as usual)
    const tl = tl0;
    if (tl) {
      // centre of the whole screen, not of the lanes beside the track headers
      const target = Math.max(0, t * pps()); // padding puts time t exactly under the centre when scrollLeft = t * pps
      const maxScroll = tlInnerW ? tlInnerW - mainWidth() : tl.scrollWidth - tl.clientWidth; // 1.8.1: cached sizes, no forced layout per frame
      if (target > maxScroll - 2) { extraDur = t + 60; setTime(t); applyZoom(tl, pps(), target); return; } // past the end: grow the timeline
      if (tlPos < 0) tlPos = tl.scrollLeft;
      if (Math.abs(tlPos - target) > 0.5) { autoScrolling = true; ignoreScrollUntil = performance.now() + 60; tl.scrollLeft = target; tlPos = target; }
    }
  }
  setTime(t);
  if (app.selectedClip) placeClipbar();
}

/* ---------- timeline interaction ---------- */
function bindTimeline(tl) {
  const ticks = $('.tl-ticks', tl);
  const seekAt = e => { const r = ticks.getBoundingClientRect(); let t = (e.clientX - r.left) / pps(); if (app.settings.snap) t = snapTime(t, app.project.bpm, 1); engine.seek(Math.max(0, t)); placePlayhead(); };
  ticks.addEventListener('pointerdown', e => {
    if (recorder.state !== 'idle' || pinching) return;
    ticks.setPointerCapture(e.pointerId); seekAt(e);
    const mv = ev => { if (!pinching) seekAt(ev); }; ticks.addEventListener('pointermove', mv);
    ticks.addEventListener('pointerup', () => ticks.removeEventListener('pointermove', mv), { once: true });
  });
  tl.addEventListener('pointerdown', onClipPointer);
  tl.addEventListener('scroll', () => { tlPos = tl.scrollLeft; placeClipbar(); }, { passive: true });
  bindPinch(tl);
  // dragging the timeline moves the song under the fixed centre line (scrub); during playback it seeks when you let go
  let scrubT = 0;
  tl.addEventListener('scroll', () => {
    updateHeaderMode(tl, { fromScroll: true });
    if (pinching) return; // a pinch sets the scroll itself (and syncs the playhead) — never treat it as a scrub
    if (autoScrolling || performance.now() < ignoreScrollUntil) { autoScrolling = false; return; }
    if (recorder.state !== 'idle') return;
    const t = Math.max(0, tl.scrollLeft / pps());
    if (!engine.playing) { followScroll = true; engine.pos = t; const ph = $('#playhead', root); if (ph) pinLine(ph); const tm = $('#st-time', root); if (tm) tm.textContent = fmtTime(t); engine.dispatchEvent(new Event('transport')); return; }
    clearTimeout(scrubT); scrubT = setTimeout(() => { followScroll = true; engine.seek(Math.max(0, tl.scrollLeft / pps())); }, 160);
  }, { passive: true });
  // the user scrolling the timeline during playback takes over; pressing play again (or ⏮) re-centres
  const userScroll = () => { if (recorder.state === 'idle' && engine.playing) followScroll = false; }; // recording: the view stays locked to the take
  tl.addEventListener('wheel', userScroll, { passive: true }); tl.addEventListener('touchmove', userScroll, { passive: true });
  tl.addEventListener('dblclick', e => {
    const lane = e.target.closest('.tl-lane'), row = e.target.closest('.tl-row[data-track]');
    if (!lane || !row || e.target.closest('.clip')) return;
    const t = track(row.dataset.track); if (!t || t.type === 'audio') return;
    const r = lane.getBoundingClientRect(), bar = secPerBar(app.project.bpm, app.project.beatsPerBar, app.project.beatUnit);
    const at = Math.floor((e.clientX - r.left) / pps() / bar) * bar;
    addPattern(t, at);
  });
}

/* ---------- automation lanes (volume / pan) ---------- */
const AUTO_RANGE = { volume: [0, 1.5], pan: [-1, 1] };
function drawAuto(t, lane) {
  const L = t.autoLane, pts = t.auto?.[L] || [], [lo, hi] = AUTO_RANGE[L], H = rowH(t) - 8, W = lane.clientWidth || parseFloat(lane.style.width) || 1;
  const def = L === 'pan' ? t.pan : t.volume, y = v => 4 + (1 - (v - lo) / (hi - lo)) * H, x = tm => tm * pps();
  const line = pts.length ? [[0, pts[0][1]], ...pts, [W / pps(), pts[pts.length - 1][1]]] : [[0, def], [W / pps(), def]];
  const svg = h(`<svg class="auto-svg" data-auto="${t.id}" width="${W}" height="${H + 8}" style="width:${W}px"><polyline points="${line.map(([a, b]) => `${x(a)},${y(b)}`).join(' ')}"/>${L === 'pan' ? `<line class="mid" x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}"/>` : ''}${pts.map(([a, b], i) => `<circle cx="${x(a)}" cy="${y(b)}" r="7" data-pt="${i}"/>`).join('')}</svg>`);
  lane.appendChild(svg);
}
function onAutoPointer(e, svg) {
  const t = track(svg.dataset.auto); if (!t || app.readOnly || !app.canEditTrack(t)) return;
  e.preventDefault(); e.stopPropagation();
  const L = t.autoLane, [lo, hi] = AUTO_RANGE[L], H = rowH(t) - 8, r = svg.getBoundingClientRect();
  const toT = cx => Math.max(0, (cx - r.left) / pps()), toV = cy => Math.max(lo, Math.min(hi, lo + (1 - (cy - r.top - 4) / H) * (hi - lo)));
  t.auto = t.auto || {}; t.auto[L] = t.auto[L] || [];
  let i = e.target.dataset.pt !== undefined ? +e.target.dataset.pt : -1;
  const now = performance.now();
  if (i >= 0 && lastPtTap.id === t.id + i && now - lastPtTap.at < 350) { commit('Delete automation point', () => t.auto[L].splice(i, 1)); lastPtTap = {}; return; }
  lastPtTap = { id: t.id + i, at: now };
  snapshotForUndo(i >= 0 ? 'Move automation point' : 'Add automation point');
  if (i < 0) { let tm = toT(e.clientX); if (app.settings.snap) tm = snapTime(tm, app.project.bpm, 4); t.auto[L].push([tm, toV(e.clientY)]); t.auto[L].sort((a, b) => a[0] - b[0]); i = t.auto[L].findIndex(p => p[0] === tm); lastPtTap = { id: t.id + i, at: now }; }
  const pt = t.auto[L][i], redraw = () => { const lane = svg.parentElement; svg.remove(); drawAuto(t, lane); svg = $(`.auto-svg[data-auto="${t.id}"]`, root); };
  redraw();
  const mv = ev => { pt[0] = toT(ev.clientX); pt[1] = toV(ev.clientY); t.auto[L].sort((a, b) => a[0] - b[0]); redraw(); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); changed(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
let lastPtTap = {};

/* ---------- 1.6.9 header column: wide ↔ compact (phones), fixed while the lanes scroll ---------- */
function updateHeaderMode(tl, { fromScroll = false } = {}) {
  const main = $('#st-main', root), inner = tl?.firstElementChild; if (!main || !inner) return;
  const m = headerMode({ viewWidth: main.clientWidth, scrollLeft: tl.scrollLeft, prev: headMode, pref: headPref() });
  if (m === headMode) return;
  headMode = m;
  const HW = headW(), PW = padW(), W = parseFloat($('.tl-ticks', inner)?.style.width) || 0;
  inner.classList.toggle('compact-head', m === 'compact');
  inner.style.setProperty('--hw', HW + 'px'); inner.style.setProperty('--pad', PW + 'px'); inner.style.width = (HW + PW + W) + 'px'; tlInnerW = HW + PW + W;
  // 1.8.4: when the user's own drag folds / unfolds the column, only the line is re-pinned — placePlayhead() would
  // scroll the timeline back to the old song position and undo the scrub (the first drag on a phone snapped back to 0:00)
  if (fromScroll) { const ph = $('#playhead', root); if (ph) pinLine(ph); } else placePlayhead();
  placeClipbar();
}

/* ---------- 1.6.9 pinch-to-zoom: two fingers, time axis only, anchored between the fingers ---------- */
// Spread = zoom in, pinch = zoom out. The time under the fingers' midpoint (where it was when the second finger landed)
// stays under it; moving both fingers together does nothing (no two-finger panning). A pinch cancels a clip drag the
// first finger may have started and never selects, moves or trims anything. During the gesture only positions and
// widths change (ruler, clips, lanes, playhead; waveform bitmaps stretch with their clips) — no DOM rebuild and no
// waveform repaint per frame, so the audio thread is never starved; one full redraw follows when the fingers lift.
const laneOrigin = tl => tl.getBoundingClientRect().left + headW() + padW();
function timelineWidth(z) {
  const p = app.project, dur = tlDur(p);
  return { dur, W: Math.ceil(dur * z + mainWidth() / 2) };
}
/** fast zoom: reposition everything for `z` and set the scroll; no rebuild */
function applyZoom(tl, z, scrollLeft) {
  const p = app.project, inner = tl.firstElementChild; if (!p || !inner) return;
  app.settings.zoom = z = clampZoom(z);
  const { dur, W } = timelineWidth(z), HW = headW(), PW = padW();
  inner.style.width = (HW + PW + W) + 'px'; tlInnerW = HW + PW + W;
  const ticks = $('.tl-ticks', inner);
  if (ticks) { ticks.style.width = W + 'px'; paintRuler(ticks, p, dur, z); }
  // 1.8.1: write-only pass (no layout reads between writes); node lists cached per render
  const cache = inner._zc && inner._zc.gen === renderGen ? inner._zc : (inner._zc = { gen: renderGen, lanes: $$('.tl-lane', inner), clips: $$('.clip[data-clip-id]', inner) });
  const wpx = W + 'px'; for (const lane of cache.lanes) if (lane.style.width !== wpx) lane.style.width = wpx;
  const byId = new Map(p.clips.map(c => [c.id, c]));
  for (const n of cache.clips) { const c = byId.get(n.dataset.clipId); if (!c) continue; n.style.left = c.start * z + 'px'; n.style.width = Math.max(4, c.duration * z) + 'px'; }
  if (live?.el) { live.el.style.left = live.from * z + 'px'; live.el.style.width = Math.max(2, (live.pos - live.from) * z) + 'px'; }
  ignoreScrollUntil = performance.now() + 80; autoScrolling = true;
  tl.scrollLeft = scrollLeft; tlPos = Math.max(0, Math.min(scrollLeft, tlInnerW - mainWidth()));
  // stopped: the playhead line stays in the centre of the screen and its time is whatever is under it (the 1.6.2
  // scrub rule); playing / recording: the playhead keeps the song position and the view stays where the fingers put it
  if (!engine.playing && recorder.state === 'idle') { engine.pos = Math.max(0, tl.scrollLeft / z); engine.dispatchEvent(new Event('transport')); }
  // playing / recording: the view keeps following the audio clock (the pinch is anchored on the line)
  placePlayhead(); placeClipbar();
}
let zoomRedrawT = 0;
const settleZoom = (delay = 140) => { clearTimeout(zoomRedrawT); zoomRedrawT = setTimeout(() => { if (pinching) return; app.saveSettings({ zoom: app.settings.zoom }); if (mode === 'tracks' && $('#tl', root)) renderMain(); }, delay); };

/* 1.8.1 pinch preview: while two fingers are down nothing is laid out again — the ruler and the lanes get one GPU
 * transform (translate + scaleX around the lane origin) that shows exactly what the new zoom and scroll will be. The real
 * layout happens once, when the fingers lift (then the waveforms are redrawn as before). The centre line is not in the
 * scrolling content, so it cannot move. */
let pz = null;
function previewBegin(tl) {
  const inner = tl.firstElementChild; if (!inner) return null;
  pz = { tl, s0: tlPos >= 0 ? tlPos : tl.scrollLeft, z0: pps(), s: null, els: [$('.tl-ticks', inner), ...$$('.tl-lane', inner)].filter(Boolean) };
  for (const e of pz.els) { e.style.transformOrigin = '0 0'; e.style.willChange = 'transform'; }
  return pz;
}
function previewPaint() {
  if (!pz) return; const z = pps(), r = z / pz.z0, busy = engine.playing || recorder.state === 'recording';
  // playing / recording: the song keeps following the audio clock under the line; stopped: where the fingers put it
  const t = recorder.state === 'recording' ? live?.pos ?? engine.position : engine.position;
  const s = busy && followScroll ? Math.max(0, t * z) : (pz.s ?? pz.s0);
  pz.s = s;
  const tf = `translate3d(${(pz.s0 - s).toFixed(2)}px,0,0) scaleX(${r.toFixed(5)})`;
  for (const e of pz.els) e.style.transform = tf;
}
function previewEnd() {
  if (!pz) return; const { tl, els } = pz, z = pps(), s = pz.s ?? pz.s0; pz = null;
  for (const e of els) { e.style.transform = ''; e.style.willChange = ''; e.style.transformOrigin = ''; }
  applyZoom(tl, z, s);
}

function bindPinch(tl) {
  const touches = new Map(); let start = null, frame = 0, next = null;
  const pts = () => [...touches.values()];
  const begin = () => {
    const [a, b] = pts(); pinching = true; tl.firstElementChild?.classList.add('pinching');
    if (activeDrag) { activeDrag.cancel(); activeDrag = null; } // the first finger had started dragging a clip: put it back
    const origin = laneOrigin(tl), z = pps();
    // 1.7.6 anchorOnLine: the zoom pivots on the fixed centre playhead line (not between the fingers), so the time
    // under the line never moves — while playing / recording that is the song position, when stopped the scrub time
    const rec = recorder.state === 'recording', at = engine.playing || rec ? (rec ? live?.pos ?? engine.position : engine.position) : Math.max(0, tl.scrollLeft / z);
    const anchorOnLine = { anchorX: origin, anchorTime: Math.max(0, at) };
    start = { dist: pinchDistance(a, b), zoom: z, ...anchorOnLine, origin, live: false };
    previewBegin(tl);
  };
  tl.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) begin();
    if (touches.size >= 2) { e.stopPropagation(); e.preventDefault?.(); } // the second finger never reaches the clip / ruler handlers
  }, true);
  tl.addEventListener('pointermove', e => {
    if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size !== 2 || !start) return;
    e.preventDefault(); e.stopPropagation();
    const [a, b] = pts(), dist = pinchDistance(a, b);
    if (!start.live && !isPinching(start.dist, dist)) return; // both fingers moving together = no pan, nothing happens
    start.live = true;
    next = pinchStep({ startZoom: start.zoom, startDist: start.dist, dist, anchorX: start.anchorX, anchorTime: start.anchorTime, laneOrigin: start.origin });
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (!next) return; if (pz) { app.settings.zoom = clampZoom(next.zoom); pz.s = next.scrollLeft; previewPaint(); } else applyZoom(tl, next.zoom, next.scrollLeft); });
  }, { capture: true, passive: false });
  const end = e => {
    if (!touches.delete(e.pointerId)) return;
    if (touches.size < 2 && start) { start = null; if (frame) { cancelAnimationFrame(frame); frame = 0; } if (next && pz) { app.settings.zoom = clampZoom(next.zoom); pz.s = next.scrollLeft; } next = null; if (pz) previewPaint(); previewEnd(); tl.firstElementChild?.classList.remove('pinching'); setTimeout(() => { pinching = touches.size >= 2; settleZoom(0); }, 0); }
    if (!touches.size) pinching = false;
  };
  tl.addEventListener('pointerup', end, true); tl.addEventListener('pointercancel', end, true);
  // the browser must not scroll (two-finger pan) or page-zoom while two fingers are down
  tl.addEventListener('touchmove', e => { if (e.touches.length >= 2 && e.cancelable) e.preventDefault(); }, { passive: false });
  tl.addEventListener('touchstart', e => { if (e.touches.length >= 2 && e.cancelable) e.preventDefault(); }, { passive: false });
  // desktop: ctrl/⌘ + wheel and trackpad pinch (Chrome sends ctrl+wheel) zoom around the pointer; ctrl+shift+wheel = track height
  tl.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return; e.preventDefault();
    if (e.shiftKey) { app.settings.trackScale = Math.max(0.6, Math.min(4, (app.settings.trackScale || 1) * Math.exp(-e.deltaY / 300))); clearTimeout(tl._wz); tl._wz = setTimeout(() => { app.saveSettings({ trackScale: app.settings.trackScale }); renderMain(); }, 120); return; }
    const origin = laneOrigin(tl), z0 = pps(), at = Math.max(0, timeAtX(e.clientX, { laneOrigin: origin, scrollLeft: tl.scrollLeft, zoom: z0 })), z = wheelZoom(z0, e.deltaY);
    applyZoom(tl, z, anchoredScroll({ anchorX: e.clientX, anchorTime: at, laneOrigin: origin, zoom: z }));
    settleZoom(220);
  }, { passive: false });
}

/* ---------- maximize: the studio fills the screen (app nav hidden, real fullscreen where allowed) ---------- */
function toggleMaximize(force) {
  const on = force ?? !document.body.classList.contains('studio-max');
  document.body.classList.toggle('studio-max', on);
  const b = $('[data-maxi]', root); if (b) b.textContent = on ? '⤡' : '⤢';
  try { if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}); } catch { /* not allowed: the in-app maximize still applies */ }
  requestAnimationFrame(() => renderMain());
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('studio-max')) toggleMaximize(false); });

function onClipPointer(e) {
  const autoSvg = e.target.closest('.auto-svg'); if (autoSvg) return onAutoPointer(e, autoSvg);
  const clipNode = e.target.closest('.clip');
  const row = e.target.closest('.tl-row[data-track]');
  if (!clipNode) {
    if (stripOpen && !e.target.closest('.tl-head')) { stripOpen = null; $$('.trk-strip', root).forEach(n => n.remove()); $$('.tl-row.strip-on', root).forEach(n => n.classList.remove('strip-on')); }
    if (e.target.closest('.tl-lane') && row) { app.selectedClip = null; selectTrack(row.dataset.track, false); updateClipbar(); $$('.clip.sel', root).forEach(n => n.classList.remove('sel')); }
    return;
  }
  if (recorder.state !== 'idle') return;
  const c = app.project.clips.find(x => x.id === clipNode.dataset.clipId); if (!c) return;
  const wasSelected = app.selectedClip === c.id, prevSel = app.selectedClip, prevTrack = app.selectedTrack;
  if (!wasSelected) { app.selectedClip = c.id; selectTrack(c.trackId, false); $$('.clip.sel', root).forEach(n => n.classList.remove('sel')); clipNode.classList.add('sel'); updateClipbar(); }
  // touch: first tap selects, drag only once selected (so the timeline can still be scrolled); mouse drags right away
  if (!wasSelected && e.pointerType !== 'mouse') {
    // 1.6.9: if this finger turns out to be the first of a pinch, the tap doesn't count — the old selection comes back
    const cancel = () => { app.selectedClip = prevSel; $$('.clip.sel', root).forEach(n => n.classList.toggle('sel', n.dataset.clipId === prevSel)); if (prevTrack) selectTrack(prevTrack, false); updateClipbar(); };
    activeDrag = { cancel }; setTimeout(() => { if (activeDrag?.cancel === cancel) activeDrag = null; }, 400);
    return;
  }
  if (app.readOnly || !app.canEditTrack(track(c.trackId))) return; // shared project: Viewer / another person's track
  if (track(c.trackId)?.frozen) return; // 1.6.6 frozen track: clips are locked (the clip toolbar offers Unfreeze)
  const fh = e.target.closest('.fade-h');
  if (fh) return onFadeHandle(e, fh, clipNode, c);
  const edge = e.target.classList.contains('edge') ? (e.target.classList.contains('l') ? 'left' : 'right') : null;
  const startX = e.clientX, orig = { start: c.start, duration: c.duration, offset: c.offset, trackId: c.trackId };
  let moved = false;
  clipNode.setPointerCapture(e.pointerId);
  const bpm = app.project.bpm;
  // 1.6.9: a second finger turns this into a pinch — the clip goes back exactly where it was and no undo step remains
  const cancel = () => {
    clipNode.removeEventListener('pointermove', onMove);
    if (!moved) return;
    Object.assign(c, orig); moved = false; app.history.discardLast(edge ? 'Trim clip' : 'Move clip');
    $(`.tl-row[data-track="${c.trackId}"] .tl-lane`, root)?.appendChild(clipNode); clipNode.style.setProperty('--c', track(c.trackId)?.color);
    clipNode.style.left = c.start * pps() + 'px'; clipNode.style.width = Math.max(4, c.duration * pps()) + 'px'; if (edge) paintClip(clipNode, c); placeClipbar();
  };
  activeDrag = { cancel };
  const onMove = ev => {
    if (pinching) return;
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
    clipNode.style.left = c.start * pps() + 'px'; clipNode.style.width = Math.max(4, c.duration * pps()) + 'px'; placeClipbar();
    if (c.trackId !== orig.trackId || clipNode.parentElement !== $(`.tl-row[data-track="${c.trackId}"] .tl-lane`, root)) {
      $(`.tl-row[data-track="${c.trackId}"] .tl-lane`, root)?.appendChild(clipNode);
      clipNode.style.setProperty('--c', track(c.trackId)?.color);
    }
    if (edge) paintClip(clipNode, c);
  };
  const onUp = () => {
    clipNode.removeEventListener('pointermove', onMove);
    if (activeDrag?.cancel === cancel) activeDrag = null;
    if (moved && !pinching) { changed(); }
  };
  clipNode.addEventListener('pointermove', onMove);
  clipNode.addEventListener('pointerup', onUp, { once: true });
  clipNode.addEventListener('pointercancel', onUp, { once: true });
}

/** 1.8.5: drag a fade handle (top corner) — fade length follows the finger, 0 … half the clip; one undo step */
function onFadeHandle(e, fh, clipNode, c) {
  e.stopPropagation();
  const key = fh.classList.contains('in') ? 'fadeIn' : 'fadeOut', startX = e.clientX, orig = c[key] || 0;
  let moved = false;
  fh.setPointerCapture?.(e.pointerId);
  const cancel = () => { fh.removeEventListener('pointermove', onMove); if (!moved) return; c[key] = orig; moved = false; app.history.discardLast('Clip fade'); paintClip(clipNode, c); };
  activeDrag = { cancel };
  const onMove = ev => {
    if (pinching) return;
    const dx = ev.clientX - startX; if (!moved && Math.abs(dx) < 3) return;
    if (!moved) { moved = true; snapshotForUndo('Clip fade'); }
    setClipFades(app.project, c.id, { [key]: orig + (key === 'fadeIn' ? dx : -dx) / pps() });
    placeFadeHandles(clipNode, c); paintClip(clipNode, c);
  };
  const onUp = () => { fh.removeEventListener('pointermove', onMove); if (activeDrag?.cancel === cancel) activeDrag = null; if (moved && !pinching) changed({ render: false }); };
  fh.addEventListener('pointermove', onMove);
  fh.addEventListener('pointerup', onUp, { once: true });
  fh.addEventListener('pointercancel', onUp, { once: true });
}

function selectTrack(id, rerender = true) {
  app.selectedTrack = id;
  $$('.tl-row[data-track]', root).forEach(r => r.classList.toggle('sel', r.dataset.track === id));
  if (!rerender) { renderHeader(); renderInspector(); }
  if (rerender) refreshStudio();
}

function updateClipbar() {
  const bar = $('#clipbar', root); if (!bar) return;
  const c = app.project?.clips.find(x => x.id === app.selectedClip);
  bar.hidden = !c || recorder.state !== 'idle' || mode !== 'tracks';
  if (c) {
    $('[data-clip=edit]', bar).hidden = c.kind === 'audio'; $('[data-clip=ai]', bar).hidden = c.kind !== 'audio';
    $('[data-clip=loop]', bar).classList.toggle('on', !!c.loopLen);
    bar.classList.toggle('frozen', !!track(c.trackId)?.frozen);
  }
  placeClipbar();
}
/** 1.6.6 floating clip pill: sits just above the selected clip (below it near the top), follows scroll/zoom */
function placeClipbar() {
  const bar = $('#clipbar', root); if (!bar || bar.hidden) { document.querySelector('.clipmenu')?.remove(); return; }
  const node = $(`.clip[data-clip-id="${app.selectedClip}"]`, root), tl = $('#tl', root); if (!node || !tl) return;
  const r = node.getBoundingClientRect(), box = tl.getBoundingClientRect();
  const bw = bar.offsetWidth || 280, bh = bar.offsetHeight || 48;
  const visL = Math.max(r.left, box.left), visR = Math.min(r.right, box.right);
  let x = (visL < visR ? (visL + visR) / 2 : r.left + r.width / 2) - bw / 2;
  // 1.8.4: the pill never covers the track headers (it used to slide over them whenever it was wider than the lanes —
  // every phone — hiding the top track's name, M / S and volume). Where it does not fit beside the headers it docks
  // at the bottom of the timeline, full width, under the last track.
  const lanesL = box.left + headW(), fits = box.right - lanesL >= bw + 8;
  bar.classList.toggle('docked', !fits);
  let y;
  if (fits) { x = Math.max(lanesL + 4, Math.min(box.right - bw - 4, x)); y = r.top - bh - 8; if (y < box.top + 2) y = Math.min(r.bottom + 8, box.bottom - bh - 4); }
  else { const w = bar.offsetWidth || bw; x = box.left + Math.max(4, (box.width - w) / 2); y = box.bottom - bh - 8; }
  bar.style.left = x + 'px'; bar.style.top = y + 'px'; // position: fixed (viewport coordinates)
}

/* ---------- actions ---------- */
let longPressAt = 0;
async function onClick(e) {
  const b = e.target.closest('button'); if (!b || !root.contains(b)) return;
  if (Date.now() - longPressAt < 700 && b.closest('.tl-head')) return; // the click that ends a long-press
  const act = b.dataset.act, row = b.closest('[data-track]'), t = row ? track(row.dataset.track) : null;
  // 1.8.4: a Track mixer button that opens something else (effects, track menu, mastering) closes the panel behind it
  if (tmixOpen && b.closest('#tmix') && ['fx', 'trackmenu', 'mastering'].includes(act)) setTimeout(() => toggleTrackMixer(false), 0);
  if (b.dataset.dock) return setDock(dock === b.dataset.dock ? null : b.dataset.dock);
  if (b.dataset.mode) { mode = b.dataset.mode; if (mode === 'tracks' || mode === 'lyrics') dock = null; if (b.closest('.st-bar') && !wideStudio()) toggleSession(false, { remember: false }); renderHeader(); renderMain(); renderDock(); updateClipbar(); return; }
  if (b.dataset.clip) return clipAction(b.dataset.clip);
  if (b.dataset.mtrk) return; // mixer handled separately
  // shared projects (1.5): viewers are read-only; contributors may only change tracks they created
  if (app.readOnly && EDIT_ACTS.has(act)) return toast('You are a Viewer on this project — duplicate it from the Library to edit a copy');
  if (t && !app.canEditTrack(t) && TRACK_EDIT_ACTS.has(act)) return toast('As a Contributor you can only edit tracks you added');
  if (!app.canEditProject && PROJECT_EDIT_ACTS.has(act)) return toast('Only the owner or an Editor can change project settings');
  switch (act) {
    case 'session': return toggleSession();
    case 'back': if (recorder.state !== 'idle') return toast('Stop recording first'); return leaveStudio(); // 1.7.5: Save / Discard / Cancel
    case 'strip': if (phoneHead()) { selectTrack(t.id, false); return toggleTrackMixer(); } { stripOpen = stripOpen === t.id ? null : t.id; if (stripOpen) app.selectedClip = null; selectTrack(t.id, false); renderMain(); updateClipbar(); return; } // the clip toolbar would cover the strip
    case 'renametrack': { const n = await prompt('Rename track', t.name); if (n) commit('Rename track', () => (t.name = n)); return; }
    case 'play': return togglePlay();
    case 'rec': return toggleRecord();
    case 'start': followScroll = true; engine.seek(0); placePlayhead(); $('#tl', root) && ($('#tl', root).scrollLeft = 0); return;
    case 'undo': { const l = undo(); if (l) toast(`Undo: ${l}`); return; }
    case 'redo': { const l = redo(); if (l) toast(`Redo: ${l}`); return; }
    case 'metro': engine.setMetronome(!engine.metronome); renderHeader(); if (mode === 'project') renderMain(); toast(engine.metronome ? 'Metronome on' : 'Metronome off', 1200); return;
    case 'mixer': mode = mode === 'mixer' ? 'tracks' : 'mixer'; renderHeader(); renderMain(); updateClipbar(); return;
    case 'save': return import('./projectflow.js').then(m => m.saveFlow()); // 1.7.4: first save asks for the project details
    case 'projactions': return import('./projectflow.js').then(m => m.openProjectActions());
    case 'mastering': return import('./projectflow.js').then(m => m.masteringSheet());
    case 'rename': { const n = await prompt('Rename project', app.project.name); if (n) commit('Rename project', p => (p.name = n)); return; }
    case 'export': return openExportSheet();
    case 'ai': return import('./account.js').then(m => m.openAssistant());
    case 'fxai': return import('./fxai.js').then(m => m.openFxAI(app.selectedTrack));
    case 'bpm': return editTempo();
    case 'sig': return editSignature();
    case 'key': return editKey();
    case 'countin': app.saveSettings({ countIn: (app.settings.countIn + 1) % 3 }); renderHeader(); if (mode === 'project') renderMain(); return;
    case 'snap': app.saveSettings({ snap: !app.settings.snap }); renderHeader(); if (mode === 'project') renderMain(); return;
    case 'loop': return toggleLoop();
    case 'input': return openInputSheet();
    case 'selfx': return openPresets(app.selectedTrack);
    case 'styles': return openPresets(app.selectedTrack, { tab: 'library' });
    case 'autopitch': return toggleAutoPitch();
    case 'aptoggle': return toggleAutoPitch({ toggle: true });
    case 'tracktools': return trackTools(b);
    case 'bug': return import('./bugreport.js').then(m => m.openBugReport()); // 1.7.3
    case 'monitor': { await setMonitoring(!app.settings.monitoring); renderHeader(); return; }
    case 'transport': return transportSheet();
    case 'keyboard': return openKeyboard();
    case 'headmode': { const order = ['wide', 'auto', 'compact'], cur = app.settings.trackHeader || 'auto'; app.saveSettings({ trackHeader: order[(order.indexOf(cur) + 1) % 3] }); headMode = app.settings.trackHeader === 'compact' ? 'compact' : 'wide'; renderMain(); return; }
    case 'publish': { if (app.dirty) await saveProject({ quiet: true }); return import('./publish.js').then(m => m.openPublish({ projectId: app.project.id })); }
    case 'vzoom': { const steps = [0.6, 1, 1.6, 2.6, 4], cur = app.settings.trackScale || 1, i = steps.findIndex(x => x > cur + 0.01); app.saveSettings({ trackScale: steps[i < 0 ? 0 : i] }); renderMain(); toast(`Track height ${Math.round((app.settings.trackScale) * 100)}%`); return; }
    case 'maximize': return toggleMaximize();
    case 'autolane': { if (!t) return; commit('Automation lane', () => { t.autoLane = t.autoLane === 'volume' ? 'pan' : 'volume'; }); return; }
    case 'autoclose': { if (!t) return; commit('Hide automation', () => { t.autoLane = null; }); return; }
    case 'addtrack': return openNewTrackSheet();
    case 'import': return pickMedia();
    case 'mute': return commit(t.mute ? 'Unmute' : 'Mute', () => (t.mute = !t.mute));
    case 'solo': return commit(t.solo ? 'Unsolo' : 'Solo', () => (t.solo = !t.solo));
    case 'fx': closeStrip(); selectTrack(t.id, false); if (t.frozen) { if (await frozenGuard(t, 'edit its effects')) openPresets(t.id); return; } return openPresets(t.id);
    case 'arm': selectTrack(t.id, false); return t.type === 'audio' ? openInputSheet() : editTrackPattern(t);
    case 'trackmenu': selectTrack(t.id, false); trackMenu(b, t); return closeStrip();
    case 'masterfx': return openFxPanel('master');
    case 'lyricstab': mode = 'lyrics'; renderHeader(); renderMain(); updateClipbar(); return;
  }
}

function clipAction(a, btn) {
  const p = app.project, c = p.clips.find(x => x.id === app.selectedClip); if (!c) return;
  if (app.readOnly) return toast('You are a Viewer on this project');
  if (!app.canEditTrack(track(c.trackId))) return toast('As a Contributor you can only edit clips on tracks you added');
  if (track(c.trackId)?.frozen && a !== 'unfreeze') return frozenGuard(track(c.trackId), 'edit its clips');
  if (a === 'split') {
    const at = engine.position;
    if (at <= c.start || at >= c.start + c.duration) return toast('Move the playhead inside the clip to split it');
    commit('Split clip', pp => splitClip(pp, c.id, at)); toast('Clip split');
  } else if (a === 'dup') { const d = commit('Duplicate clip', pp => duplicateClip(pp, c.id)); app.selectedClip = d?.id || null; refreshStudio(); }
  else if (a === 'del') { commit('Delete clip', pp => deleteClip(pp, c.id)); app.selectedClip = null; updateClipbar(); }
  else if (a === 'edit') editClip(c);
  else if (a === 'gain') clipGainSheet(c);
  else if (a === 'loop') { commit(c.loopLen ? 'Clip loop off' : 'Loop clip', pp => toggleClipLoop(pp, c.id)); toast(c.loopLen ? 'Looped — drag the right handle to repeat more' : 'Loop off', 1800); }
  else if (a === 'ai') import('./clipai.js').then(m => m.openClipAIMenu(btn || $('#clipbar [data-clip=ai]', root), c, { refresh: () => { refreshStudio(); } })); // 1.7.9: the Clip AI tool menu
  else if (a === 'more') openClipMore(btn || $('#clipbar [data-clip=more]', root), c, { refresh: () => { drawClips(); placeClipbar(); } });
}

function clipGainSheet(c) {
  const db = v => (20 * Math.log10(v)).toFixed(1);
  const s = sheet(`<div class="dlg"><label class="ctl"><span>Clip gain <b id="cg-v">${db(c.gain ?? 1)} dB</b></span><input type="range" min="-24" max="12" step="0.5" value="${db(c.gain ?? 1)}" id="cg"></label>
    <label class="ctl"><span>Name</span><input class="field" id="cg-name" value="${esc(c.name || '')}" maxlength="40"></label></div>`, { title: 'Clip' });
  let pushed = false;
  $('#cg', s.body).oninput = e => { if (!pushed) { snapshotForUndo('Clip gain'); pushed = true; } c.gain = Math.pow(10, e.target.value / 20); $('#cg-v', s.body).textContent = `${(+e.target.value).toFixed(1)} dB`; changed(); };
  $('#cg-name', s.body).onchange = e => commit('Rename clip', () => { c.name = e.target.value.trim(); c.userNamed = !!c.name; });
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

function editTempo() {
  const p = app.project; let taps = [];
  const s = sheet(`<div class="dlg tempo">
    <div class="tempo-row"><button class="icon-btn" data-d="-1" aria-label="Slower">−</button><input class="field mono" type="number" min="30" max="300" step="1" value="${p.bpm}" data-bpm aria-label="Tempo in BPM"><button class="icon-btn" data-d="1" aria-label="Faster">+</button></div>
    <button class="btn tap" data-tap>Tap tempo</button><p class="small muted" data-tapinfo>Tap at least 4 times in time with the beat.</p>
    <div class="row-end"><button class="btn primary" data-set>Set tempo</button></div></div>`, { title: 'Tempo (BPM)' });
  const inp = $('[data-bpm]', s.body);
  s.body.onclick = e => {
    const d = e.target.closest('[data-d]'); if (d) { inp.value = Math.max(30, Math.min(300, (+inp.value || p.bpm) + +d.dataset.d)); return; }
    if (e.target.closest('[data-tap]')) {
      const now = performance.now(); if (taps.length && now - taps[taps.length - 1] > 2000) taps = []; taps.push(now); taps = taps.slice(-8);
      if (taps.length >= 2) { const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1); inp.value = Math.max(30, Math.min(300, Math.round(60000 / iv))); }
      $('[data-tapinfo]', s.body).textContent = taps.length < 4 ? `${taps.length} tap${taps.length > 1 ? 's' : ''}… keep going` : `${inp.value} BPM from ${taps.length} taps`;
      if (engine.ctx) engine.click(engine.ctx.currentTime + 0.01, taps.length % p.beatsPerBar === 1);
      return;
    }
    if (e.target.closest('[data-set]')) {
      const n = Math.round(+inp.value); if (!(n >= 30 && n <= 300)) return toast('Tempo must be 30–300 BPM');
      if (n !== p.bpm) commit('Change tempo', pp => { const old = pp.bpm; pp.bpm = n; refreshPatternClips(pp, old); });
      s.close();
    }
  };
}

/* ---------- loop, speed, key shift ---------- */
function defaultLoop() {
  const p = app.project, bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit), c = p.clips.find(x => x.id === app.selectedClip);
  if (c) { const a = Math.floor(c.start / bar) * bar, b = Math.max(a + bar, Math.ceil((c.start + c.duration) / bar - 1e-6) * bar); return { start: a, end: b }; }
  const a = Math.floor(engine.position / bar) * bar; return { start: a, end: a + 4 * bar };
}
function toggleLoop() {
  const p = app.project, on = !p.loop?.on;
  commit(on ? 'Loop on' : 'Loop off', pp => { pp.loop = { ...(pp.loop?.end > pp.loop?.start ? pp.loop : defaultLoop()), on }; });
  if (engine.playing) engine.play(engine.position);
  toast(on ? `Looping bars ${barLabel(p.loop)}` : 'Loop off', 1400);
}
const barLabel = L => { const p = app.project, bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit); return `${Math.round(L.start / bar) + 1}–${Math.round(L.end / bar)}`; };

function transportSheet() {
  const p = app.project, bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit);
  const L = p.loop?.end > p.loop?.start ? p.loop : { ...defaultLoop(), on: false };
  const s = sheet(`<div class="dlg transport-sheet">
    <label class="ctl"><span>Playback speed <b data-sv>${Math.round(engine.rate * 100)}%</b></span><input type="range" min="50" max="150" step="5" value="${Math.round(engine.rate * 100)}" data-speed></label>
    <label class="check"><input type="checkbox" data-keep ${engine.pitch === Math.round(-12 * Math.log2(engine.rate)) && engine.rate !== 1 ? 'checked' : ''}> Keep the original key (compensates pitch in semitone steps)</label>
    <label class="ctl"><span>Key shift <b data-pv>${engine.pitch > 0 ? '+' : ''}${engine.pitch} st</b></span><input type="range" min="-12" max="12" step="1" value="${engine.pitch}" data-pitch></label>
    <p class="small muted">Speed is tape-style varispeed (pitch follows speed); key shift transposes the whole mix in real time. Both affect playback only — recording runs at 1× and exports always use the original speed and key.</p>
    <h3>Loop region</h3>
    <div class="loop-row"><label class="ctl"><span>From bar</span><input class="field" type="number" min="1" step="1" value="${Math.round(L.start / bar) + 1}" data-lfrom></label><label class="ctl"><span>To bar (end)</span><input class="field" type="number" min="1" step="1" value="${Math.round(L.end / bar)}" data-lto></label></div>
    <div class="row-end"><button class="btn ghost" data-lclip ${app.selectedClip ? '' : 'disabled'}>Fit selected clip</button><button class="btn ghost" data-reset>Reset 1× / 0 st</button><button class="btn primary" data-lset>${L.on ? 'Update loop' : 'Loop these bars'}</button></div></div>`, { title: 'Transport' });
  const sp = $('[data-speed]', s.body), pi = $('[data-pitch]', s.body), keep = $('[data-keep]', s.body);
  const apply = () => {
    engine.setRate(+sp.value / 100); if (keep.checked) pi.value = Math.round(-12 * Math.log2(engine.rate));
    engine.setPitch(+pi.value); $('[data-sv]', s.body).textContent = `${sp.value}%`; $('[data-pv]', s.body).textContent = `${engine.pitch > 0 ? '+' : ''}${engine.pitch} st`; renderHeader();
  };
  sp.onchange = apply; sp.oninput = () => { $('[data-sv]', s.body).textContent = `${sp.value}%`; }; pi.oninput = () => { keep.checked = false; apply(); }; keep.onchange = apply;
  s.body.addEventListener('click', e => {
    if (e.target.closest('[data-reset]')) { sp.value = 100; pi.value = 0; keep.checked = false; apply(); return; }
    if (e.target.closest('[data-lclip]')) { const d = defaultLoop(); $('[data-lfrom]', s.body).value = Math.round(d.start / bar) + 1; $('[data-lto]', s.body).value = Math.round(d.end / bar); return; }
    if (e.target.closest('[data-lset]')) {
      const a = Math.max(1, Math.round(+$('[data-lfrom]', s.body).value)), b = Math.round(+$('[data-lto]', s.body).value);
      if (!(b >= a)) return toast('The loop must end on or after its first bar');
      commit('Loop region', pp => { pp.loop = { on: true, start: (a - 1) * bar, end: b * bar }; });
      if (engine.playing) engine.play(engine.position); toast(`Looping bars ${a}–${b}`); s.close();
    }
  });
}

/* ---------- virtual keyboard + Web MIDI ---------- */
let midiAccess = null;
function keyboardTrack() {
  const t = track(app.selectedTrack); if (t && (t.type === 'synth' || t.type === 'bass')) return t;
  return app.project.tracks.find(x => x.type === 'synth' || x.type === 'bass') || null;
}
function openKeyboard() {
  let t = keyboardTrack();
  if (!t) { t = commit('Add track', p => createTrack(p, 'synth')); app.selectedTrack = t.id; refreshStudio(); }
  let octave = 4, recording = false; const held = new Map(), recNotes = [];
  const keys = [];
  for (let i = 0; i < 24; i++) { const n = i % 12, black = [1, 3, 6, 8, 10].includes(n); keys.push({ i, black }); }
  const s = sheet(`<div class="kbd">
    <div class="kbd-bar"><select class="field" data-ktrack>${app.project.tracks.filter(x => x.type === 'synth' || x.type === 'bass').map(x => `<option value="${x.id}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <button class="icon-btn sm" data-oct="-1" aria-label="Octave down">−</button><span class="mono" data-octv>C${octave}</span><button class="icon-btn sm" data-oct="1" aria-label="Octave up">+</button>
      <button class="chip toggle" data-krec>${icon('rec')} Record notes</button><span class="small muted" data-midi>MIDI: checking…</span></div>
    <div class="keys" data-keys>${keys.map(k => `<button class="key ${k.black ? 'black' : 'white'}" data-i="${k.i}" aria-label="Key ${k.i}"></button>`).join('')}</div>
    <p class="small muted">Play with touch, your computer keyboard (A W S E D F T G Y H U J K) or a USB/Bluetooth MIDI keyboard. Notes go through the track's instrument and effects. Turn on <b>Record notes</b>, press play, and what you play is written into the track's piano roll at the playhead (quantized to 1/16).</p></div>`, { title: 'Keyboard', onClose: () => { for (const n of held.values()) n.v.release(); held.clear(); window.removeEventListener('keydown', kd, true); window.removeEventListener('keyup', ku, true); if (midiAccess) for (const i of midiAccess.inputs.values()) i.onmidimessage = null; flushRec(); } });
  const midiOf = i => 12 * (octave + 1) + i;
  const noteOn = async (midi, vel = 0.8, src = midi) => {
    if (held.has(src)) return;
    await engine.init(); await engine.resume();
    const strip = engine.graph.strip(t.id); if (!strip) return;
    const inst = t.instrument || (t.type === 'bass' ? 'sub' : 'lead');
    held.set(src, { v: playNoteLive(engine.ctx, strip.input, inst, midi, vel), midi, at: engine.position, vel });
    $(`.key[data-i="${midi - midiOf(0)}"]`, s.body)?.classList.add('on');
  };
  const noteOff = src => {
    const n = held.get(src); if (!n) return; n.v.release(); held.delete(src);
    $(`.key[data-i="${n.midi - midiOf(0)}"]`, s.body)?.classList.remove('on');
    if (recording && engine.playing) recNotes.push({ midi: n.midi, start: n.at, end: engine.position, vel: n.vel });
  };
  const flushRec = () => {
    if (!recNotes.length) return;
    const p = app.project, st = 60 / p.bpm / 4, notes = recNotes.splice(0);
    commit('Record notes', pp => {
      for (const n of notes) {
        let c = pp.clips.find(x => x.trackId === t.id && x.kind === 'notes' && n.start >= x.start && n.start < x.start + x.duration);
        if (!c) { const bar = secPerBar(pp.bpm, pp.beatsPerBar, pp.beatUnit); c = addPatternClip(pp, t.id, 'notes', Math.floor(n.start / bar) * bar); c.pattern.instrument = t.instrument || c.pattern.instrument; }
        const step = Math.round((n.start - c.start + (c.offset || 0)) / st); if (step >= c.pattern.steps) continue;
        if (c.pattern.notes.some(x => x.step === step && x.midi === n.midi)) continue;
        c.pattern.notes.push({ step, midi: n.midi, len: Math.max(1, Math.round((n.end - n.start) / st)), vel: n.vel });
      }
    });
    toast(`Recorded ${notes.length} note${notes.length > 1 ? 's' : ''} into ${t.name}`);
  };
  const kb = $('[data-keys]', s.body);
  kb.addEventListener('pointerdown', e => { const k = e.target.closest('[data-i]'); if (!k) return; e.preventDefault(); k.setPointerCapture?.(e.pointerId); noteOn(midiOf(+k.dataset.i), 0.8, 'p' + e.pointerId); });
  const up = e => noteOff('p' + e.pointerId); kb.addEventListener('pointerup', up); kb.addEventListener('pointercancel', up);
  const MAP = 'awsedftgyhujkolp;';
  const kd = e => { if (e.repeat || e.target.closest('input,textarea,select')) return; const i = MAP.indexOf(e.key.toLowerCase()); if (i < 0) return; e.preventDefault(); e.stopPropagation(); noteOn(midiOf(i), 0.8, 'k' + e.key.toLowerCase()); };
  const ku = e => { const i = MAP.indexOf(e.key.toLowerCase()); if (i >= 0) noteOff('k' + e.key.toLowerCase()); };
  window.addEventListener('keydown', kd, true); window.addEventListener('keyup', ku, true);
  s.body.addEventListener('click', e => {
    const o = e.target.closest('[data-oct]'); if (o) { octave = Math.max(1, Math.min(7, octave + +o.dataset.oct)); $('[data-octv]', s.body).textContent = `C${octave}`; return; }
    const r = e.target.closest('[data-krec]'); if (r) { recording = !recording; r.classList.toggle('on', recording); if (!recording) flushRec(); else if (!engine.playing) toast('Press play — notes are recorded while the song plays'); }
  });
  $('[data-ktrack]', s.body).onchange = e => { t = track(e.target.value); app.selectedTrack = t.id; };
  const midiEl = $('[data-midi]', s.body);
  if (!navigator.requestMIDIAccess) midiEl.textContent = 'MIDI: not supported by this browser/WebView';
  else navigator.requestMIDIAccess().then(acc => {
    midiAccess = acc;
    const bind = () => { const ins = [...acc.inputs.values()]; midiEl.textContent = ins.length ? `MIDI: ${ins.map(i => i.name).join(', ')}` : 'MIDI: no device connected';
      for (const i of ins) i.onmidimessage = m => { const [st, d1, d2] = m.data, cmd = st & 0xf0; if (cmd === 0x90 && d2 > 0) noteOn(d1, d2 / 127, 'm' + d1); else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) noteOff('m' + d1); }; };
    bind(); acc.onstatechange = bind;
  }).catch(() => { midiEl.textContent = 'MIDI: permission denied'; });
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

/** 1.7.2 Add track: screen recording (a video's audio), import, record vocals, MIDI, Beat Maker, virtual instruments */
export function openNewTrackSheet() {
  const row = (attrs, ic, title, sub) => `<button class="nt" ${attrs}><span class="nt-ic">${icon(ic)}</span><span class="nt-txt"><b>${title}</b><small>${sub}</small></span>${icon('chevron')}</button>`;
  const s = sheet(`<div class="newtrack ll-list">
    ${row('data-src="video"', 'screenRec', 'Screen recording', 'Pick a video from Photos')}
    ${row('data-src="audio"', 'fileUp', 'Import audio', 'Choose a beat or song from Files')}
    ${row('data-type="audio"', 'micPlus', 'Record vocals', 'Start a separate vocal track')}
    ${row('data-type="midi"', 'midi', 'MIDI', 'Play and record a MIDI sequence')}
    ${row('data-loops', 'drums', 'Loop Library', 'Drums, bass, chords and melodies in your key and tempo')}
    ${row('data-type="drums"', 'grid', 'Beat Maker', 'Program drums with the step sequencer')}
    ${row('data-type="synth"', 'pianoKeys', 'Virtual instruments', 'Write notes in the piano roll')}
    <button class="btn ll-outline wide" data-newproj>${icon('plus')} New project</button>
  </div>`, { title: 'Add track', cls: 'll-modal' });
  s.body.onclick = async e => {
    if (e.target.closest('[data-newproj]')) { s.close(); if (app.dirty) await saveProject({ quiet: true }); await newProject(); toast('New project'); return; }
    const src = e.target.closest('[data-src]'); if (src) { s.close(); return pickMedia(src.dataset.src === 'video' ? 'video' : 'all'); }
    if (e.target.closest('[data-loops]')) { s.close(); return import('./loops.js').then(m => m.openLoopLibrary()); } // 1.8.1
    const b = e.target.closest('[data-type]'); if (!b) return;
    const type = b.dataset.type; s.close();
    if (type === 'drums') { app.selectedTrack = null; return setDock('beat'); }
    if (type === 'synth') { openInstrument('keys'); return; }
    if (type === 'midi') { const t = commit('Add track', p => { const x = createTrack(p, 'synth', 'MIDI ' + (p.tracks.length + 1)); x.instrument = 'keys'; return x; }); app.selectedTrack = t.id; refreshStudio(); return openKeyboard(); }
    const t = commit('Add track', p => createTrack(p, 'audio', `Vocal ${p.tracks.filter(x => x.type === 'audio').length + 1}`));
    app.selectedTrack = t.id; refreshStudio(); toast('Vocal track ready — tap record', 1800);
  };
}
/** 1.7.2 "Import beat": a screen recording (the audio of a video) or any audio / video file */
export function openImportSheet() {
  const s = sheet(`<div class="newtrack ll-list">
    <button class="nt" data-src="video"><span class="nt-ic">${icon('screenRec')}</span><span class="nt-txt"><b>Screen recording</b><small>Pick a video from Photos</small></span>${icon('chevron')}</button>
    <button class="nt" data-src="all"><span class="nt-ic">${icon('fileUp')}</span><span class="nt-txt"><b>Browse Files</b><small>Audio or video from your device</small></span>${icon('chevron')}</button>
  </div>`, { title: 'Import beat', cls: 'll-modal' });
  s.body.onclick = e => { const b = e.target.closest('[data-src]'); if (!b) return; s.close(); pickMedia(b.dataset.src); };
}

/* ---------- media import (audio files and the audio of MP4/MOV/M4V/WebM videos) ---------- */
let importQueue = Promise.resolve();
/** import one file; queued so several files never decode at the same time on a low-memory phone */
export function importAudioFile(file, opts = {}) { return (importQueue = importQueue.then(() => importOne(file, opts), () => importOne(file, opts))); }
export async function importMediaFiles(files, opts = {}) { for (const f of files) await importAudioFile(f, opts); }

function importCard(file) {
  document.querySelector('.import-card')?.remove();
  const el = h(`<div class="import-card" role="status" aria-live="polite"><div class="ic-row"><span class="ic-ic">${icon('importAudio')}</span><div class="ic-txt"><b>${esc(file.name)}</b><small data-stage>Importing…</small></div><button class="btn ghost sm" data-cancel>Cancel</button></div><div class="ic-bar"><i></i></div></div>`);
  document.body.appendChild(el);
  return {
    el,
    progress(f, stage) { $('i', el).style.width = Math.round(Math.max(0.03, f) * 100) + '%'; $('[data-stage]', el).textContent = `${stage}… ${Math.round(f * 100)}%`; },
    finish(text, ok = true) { el.classList.add(ok ? 'done' : 'failed'); $('[data-stage]', el).textContent = text; $('[data-cancel]', el).textContent = 'OK'; $('i', el).style.width = ok ? '100%' : '0'; const t = setTimeout(() => el.remove(), ok ? 5000 : 9000); $('[data-cancel]', el).onclick = () => { clearTimeout(t); el.remove(); }; },
  };
}

async function importOne(file, { newTrack = false } = {}) {
  const v = validateMedia(file);
  if (!v.ok) { toast(v.error, 4000); return null; }
  const card = importCard(file), ac = new AbortController();
  $('[data-cancel]', card.el).onclick = () => ac.abort();
  try {
    await engine.init(); await engine.resume();
    const { decodeMediaFile } = await import('../audio/media-import.js');
    const r = await decodeMediaFile(file, engine.ctx, { signal: ac.signal, onProgress: (f, stage) => card.progress(f, stage) });
    if (ac.signal.aborted) throw Object.assign(new Error('Import cancelled'), { code: 'aborted' });
    card.progress(0.95, 'Saving');
    const buf = r.buffer, id = uid('aud'), name = baseName(file.name);
    const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i).slice());
    await store.putAudio(audioRecord(id, file.name, buf.sampleRate, chans));
    engine.cacheBuffer(id, buf);
    // a video always gets its own new track; audio goes to the selected voice track unless asked otherwise
    let t = !newTrack && v.kind !== 'video' && track(app.selectedTrack);
    const at = engine.position;
    commit(v.kind === 'video' ? 'Import video audio' : 'Import audio', p => {
      // 1.7.0: the imported file's name is not shown on the clip (no label; it stays in the audio record / clip source)
      if (!t || t.type !== 'audio') t = createTrack(p, 'audio', name.slice(0, 28));
      const c = addAudioClip(p, t.id, id, at, buf.duration, '');
      if (c) c.source = { kind: v.kind, name: file.name, size: file.size };
    });
    app.selectedTrack = t.id; refreshStudio();
    const msg = `${v.kind === 'video' ? 'Audio imported from video' : 'Imported'} · ${formatDuration(buf.duration)} · ${formatBytes(file.size)}`;
    card.finish(msg);
    return { trackId: t.id, audioId: id, duration: buf.duration, size: file.size, kind: v.kind, method: r.method };
  } catch (err) {
    console.error(err);
    card.finish(importErrorText(file.name, err, v.kind), false);
    return null;
  }
}

/** the studio's "+♪" button: pick audio or video files and drop their audio on new tracks at the playhead */
function pickMedia(kind = 'all') {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = kind === 'video' ? 'video/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm,.3gp' : MEDIA_ACCEPT; inp.multiple = true; inp.hidden = true;
  document.body.appendChild(inp);
  inp.onchange = () => { const fs = [...inp.files]; inp.remove(); if (fs.length) importMediaFiles(fs, { newTrack: true }); };
  inp.click();
  setTimeout(() => inp.isConnected && !inp.files?.length && inp.remove(), 120000);
}

function trackMenu(anchor, t) {
  // 1.7.7: the reference order — Effects · Duplicate · Move Up · Move Down · Collapse · Freeze · Rename · Change Color ·
  // Export (MP3 / WAV) · Remove — then the LumaLab extras (automation, flatten …). (M4A is not offered: LumaLab
  // has no AAC encoder yet, so it exports MP3 instead — no button that doesn't work.)
  const items = [
    { label: 'Effects', icon: 'fx', action: () => openFxSheet(t.id) },
    { label: 'Duplicate', icon: 'copy', action: () => { commit('Duplicate track', p => duplicateTrack(p, t.id)); } },
    { label: 'Move Up', icon: 'arrowUp', action: () => commit('Move track', p => moveTrack(p, t.id, -1)) },
    { label: 'Move Down', icon: 'arrowDown', action: () => commit('Move track', p => moveTrack(p, t.id, 1)) },
    { label: t.collapsed ? 'Expand' : 'Collapse', icon: 'chevron', action: () => commit(t.collapsed ? 'Expand track' : 'Collapse track', () => { t.collapsed = !t.collapsed; }) },
    ...(t.frozen ? [{ label: 'Unfreeze', icon: 'snow', action: () => unfreeze(t) }]
      : canFreeze(app.project, t.id) ? [{ label: 'Freeze', icon: 'snow', action: () => freeze(t) }] : []),
    { label: 'Rename', icon: 'edit', action: async () => { const n = await prompt('Rename track', t.name); if (n) commit('Rename track', () => (t.name = n)); } },
    { label: 'Change Color', icon: 'star', action: () => colorSheet(t) },
    { label: 'Export as MP3', icon: 'download', action: () => exportTrack(t.id, { format: 'mp3' }) },
    { label: 'Export as WAV', icon: 'download', action: () => exportTrack(t.id) },
    { label: 'All effect settings', icon: 'sliders', action: () => openFxPanel(t.id) },
    ...(t.type === 'audio' && app.project.clips.some(c => c.trackId === t.id) ? [{ label: 'Audio Stretch', icon: 'stretch', action: () => import('./stretch.js').then(m => m.openStretch({ trackId: t.id })) }] : []), // 1.8.5
    ...(t.type !== 'audio' ? [{ label: 'New pattern at playhead', icon: 'plus', action: () => addPattern(t, snapTime(engine.position, app.project.bpm, 1)) }] : []),
    ...(t.type === 'audio' && !t.frozen && canFreeze(app.project, t.id) ? [{ label: 'Freeze & flatten (commit FX to audio)', icon: 'snow', action: () => freeze(t, { flatten: true }) }] : []),
    { label: t.autoLane ? 'Hide automation' : 'Volume automation', icon: 'mixer', action: () => commit('Automation lane', () => { t.autoLane = t.autoLane ? null : 'volume'; }) },
    ...(t.autoLane ? [] : [{ label: 'Pan automation', icon: 'mixer', action: () => commit('Automation lane', () => { t.autoLane = 'pan'; }) }]),
    ...(t.auto?.volume?.length || t.auto?.pan?.length ? [{ label: 'Clear automation', icon: 'trash', action: () => commit('Clear automation', () => { t.auto = {}; }) }] : []),
    { label: 'Remove', icon: 'trash', danger: true, action: async () => { if (await confirmDlg('Remove track?', `“${t.name}” and its clips will be removed. You can undo this.`, { ok: 'Remove', danger: true })) commit('Delete track', p => deleteTrack(p, t.id)); } },
  ];
  menu(anchor, items);
}

/* ---------- 1.6.6 freeze ---------- */
let freezing = null;
/**
 * Freeze: render the track through its FX chain offline (OfflineAudioContext, same graph as live) into a clean audio
 * buffer, store it with the project and play it instead of the live FX (no FX CPU, no crackle on slow phones).
 * Volume, pan, mute/solo and automation stay live. flatten: replace the clips with the rendered audio and clear the FX.
 */
export async function freeze(t, { flatten = false } = {}) {
  if (freezing) return toast('Already freezing a track…');
  if (app.readOnly || !app.canEditTrack(t)) return toast('You cannot edit this track');
  freezing = t.id; toast(flatten ? `Flattening “${t.name}”…` : `Freezing “${t.name}”…`, 60000);
  try {
    await engine.init();
    const was = engine.playing, at = engine.position; if (was) engine.stop();
    const sr = engine.ctx.sampleRate, buf = await renderFreeze(app.project, t.id, { sampleRate: sr });
    const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice());
    const id = uid('frz');
    await store.putAudio(audioRecord(id, `${t.name} (${flatten ? 'flattened' : 'frozen'})`, sr, chans));
    engine.cacheBuffer(id, buf);
    if (flatten) {
      let first = buf.length; for (const c of chans) { for (let i = 0; i < Math.min(first, c.length); i++) if (Math.abs(c[i]) > 1e-5) { first = i; break; } }
      commit('Freeze & flatten', p => flattenTrack(p, t.id, id, buf.duration, Math.max(0, first / sr - 0.01)));
      toast(`“${t.name}” flattened — the FX are now part of the audio (Undo brings them back)`);
    } else {
      commit('Freeze track', p => freezeModel(p, t.id, id, { sampleRate: sr, fxCount: t.fx.filter(f => f.enabled).length }));
      toast(`“${t.name}” frozen — FX rendered, CPU freed. Unfreeze to edit.`);
    }
    if (was) engine.play(at);
  } catch (e) { console.error(e); toast(e.message || 'Freeze failed'); }
  finally { freezing = null; }
}
export function unfreeze(t) { commit('Unfreeze track', p => unfreezeTrack(p, t.id)); toast(`“${t.name}” unfrozen — effects are live again`); }
/** frozen tracks ask before an edit that the frozen audio would not contain */
async function frozenGuard(t, what = 'edit it') {
  if (!t?.frozen) return true;
  if (await confirmDlg('Track is frozen', `“${t.name}” plays its frozen (rendered) audio. Unfreeze it to ${what}?`, { ok: 'Unfreeze' })) { unfreeze(t); return true; }
  return false;
}

function colorSheet(t) {
  const s = sheet(`<div class="swatches">${TRACK_COLORS.map(c => `<button class="swatch ${c === t.color ? 'on' : ''}" style="--c:${c}" data-c="${c}" aria-label="${c}"></button>`).join('')}</div>`, { title: 'Track color' });
  s.body.onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; commit('Track color', () => (t.color = b.dataset.c)); s.close(); };
}

/* ---------- transport ---------- */
// 1.7.6: a second tap while the first one is still starting playback means Stop (never two plays)
let playTap = 0, playTapSeq = 0;
async function togglePlay() {
  if (recorder.state !== 'idle') return toggleRecord();
  if (engine.busy || playTap) { playTap = 0; engine.stop(); updateTransport(); return; }
  const tap = (playTap = ++playTapSeq);
  try { await engine.init(); await engine.resume(); } catch (e) { playTap = 0; throw e; }
  if (playTap !== tap) return;
  playTap = 0; followScroll = true; await engine.play(engine.pos);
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
  let last = 0, wasBusy = false, lastPos = -1;
  const frame = ts => {
    raf = requestAnimationFrame(frame);
    const low = document.documentElement.classList.contains('lowfx');
    if (low && ts - last < 33) return; last = ts;
    if (!root?.isConnected) return;
    frameNo++;
    const busy = engine.playing || recorder.state !== 'idle';
    const pos = engine.position;
    if (busy || wasBusy || pos !== lastPos) placePlayhead(); // also after stopping or an outside seek, so the stop point sits under the centre line
    wasBusy = busy; lastPos = pos;
    // 1.8.1: meters at ~30 fps (every other frame) and no layout read to find them — the audio thread gets the CPU
    if ((mode === 'mixer' || inspMeters()) && (engine.playing || recorder.isOpen) && (meterTick++ & 1) === 0) updateMeters();
    if (recorder.state !== 'idle' || $('#recpanel', root)?.dataset.open) updateRecPanel();
    if (dock === 'beat') beatTick();
  };
  raf = requestAnimationFrame(frame);
}

/* ---------- recording ---------- */
/** open options from the saved input settings (1.6.5: processing toggles + optional peak protection) */
export const recOpts = (o = {}) => { const st = app.settings; return { deviceId: st.inputDeviceId, channels: st.recordChannels, gain: st.inputGain, bluetoothMic: !!st.btMic,
  processing: { echoCancellation: !!st.aec, noiseSuppression: !!st.ns, autoGainControl: !!st.agc }, peakProtect: !!st.peakProtect, ...o }; };
const monOpts = () => ({ mode: app.settings.monitorMode || 'fx', volume: app.settings.monitorVolume ?? 0.8 });
/** 1.7.3: route the open microphone to the monitor through the (selected) track's own effects = its voice preset */
function applyMonitor(trackId = app.selectedTrack) {
  if (!recorder.isOpen) return;
  const t = track(trackId);
  recorder.setMonitoring(!!app.settings.monitoring, t ? engine.graph.strip(t.id) : null, { ...monOpts(), fx: t && !t.frozen ? trackChain(t) : [] });
}
// the monitored chain follows preset / effect edits (including knob drags, which don't re-render)
app.addEventListener('audiochange', () => { if (recorder.monitoring) { const t = track(live?.trackId || app.selectedTrack); recorder.updateMonitorFx(t && !t.frozen ? trackChain(t) : []); } });
let headphonesShown = false;
/**
 * 1.7.3 live monitoring on/off from anywhere (tool row, Voice presets, Presets & effects, Input sheet). Turning it on
 * resumes the audio engine inside the tap (autoplay rules), switches to the low-latency buffer when the buffer setting
 * is Auto, asks for the microphone (Android permission), opens it and routes it through the track's voice preset.
 * Turning it off closes the microphone again unless a take is running.
 */
export async function setMonitoring(on, { trackId, keepOpen = false, quiet = false } = {}) {
  await engine.init(engineOpts()); await engine.resume();
  app.saveSettings({ monitoring: !!on });
  const want = engineOpts().latencyHint;
  if (engine.latencyHint && want !== engine.latencyHint && !engine.playing && recorder.state === 'idle') {
    const was = recorder.isOpen; recorder.close();
    try { await engine.restart(engineOpts()); } catch (e) { console.warn('restart', e); }
    if (was && !on) await openInput();
  }
  if (on) {
    if (!(await openInput())) { app.saveSettings({ monitoring: false }); return false; }
    await engine.resume();
    applyMonitor(trackId || live?.trackId || app.selectedTrack);
    if (!quiet) toast(`${headphonesShown ? 'Monitoring on' : 'Monitoring on — wear headphones so the speaker doesn’t feed back into the mic'}`, headphonesShown ? 1400 : 3200);
    headphonesShown = true;
  } else {
    if (recorder.isOpen) recorder.setMonitoring(false);
    if (!keepOpen && recorder.isOpen && recorder.state === 'idle' && !$('#in-dev')) recorder.close();
    if (!quiet) toast('Monitoring off', 1200);
  }
  if (root?.isConnected) renderHeader();
  return true;
}
const RECORD_PURPOSES = { music: ['Music / instrument (clean, nothing added)', { aec: false, ns: false, agc: false }], voice: ['Voice / podcast (noise suppression + auto gain)', { aec: false, ns: true, agc: true }], noisy: ['Noisy room / call quality (everything on)', { aec: true, ns: true, agc: true }] };
const purposeOf = st => Object.entries(RECORD_PURPOSES).find(([, [, v]]) => !!st.aec === v.aec && !!st.ns === v.ns && !!st.agc === v.agc)?.[0] || 'custom';
let accentCache = ''; window.addEventListener('lumalab-theme', () => { accentCache = ''; }); const accent = () => (accentCache ||= getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#f31b2c');
app.addEventListener('settings', () => { accentCache = ''; });
const howl = new HowlDetector(); let howlBuf = null, howlAt = 0;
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
    await recorder.open(recOpts());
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
    if (back && recorder.state === 'idle') { toast(`${back.label} reconnected`); app.saveSettings({ inputDeviceId: back.deviceId }); await recorder.open(recOpts({ deviceId: back.deviceId })); renderRecPanel(); }
  });
  recorder.addEventListener('data', e => { if (live) { live.peaks.push(e.detail); } });
  recorder.addEventListener('changed', () => toast('The audio device configuration changed — check Input & recording'));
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
  if (engine.rate !== 1 || engine.pitch) { engine.setRate(1); engine.setPitch(0); toast('Speed and key shift reset for recording'); }
  if (app.project.loop?.on) { app.project.loop.on = false; toast('Loop turned off for recording'); }
  const t = recordTarget();
  if (t?.frozen && !(await frozenGuard(t, 'record on it'))) return;
  refreshStudio();
  applyMonitor(t.id);
  const from = engine.pos;
  live = { trackId: t.id, from, pos: from, peaks: new LivePeaks(engine.ctx.sampleRate), el: null };
  const lane = $(`.tl-row[data-track="${t.id}"] .tl-lane`, root);
  if (lane) { live.el = h(`<div class="clip live" style="left:${from * pps()}px;width:2px;--c:${t.color}"><div class="clip-name">Recording…</div><canvas></canvas></div>`); lane.appendChild(live.el); }
  try { navigator.wakeLock?.request('screen').then(l => (live.wake = l)).catch(() => { }); } catch { /* */ }
  engine.holdPre = true; // 1.7.4: no smooth-FX swap while a take runs
  try { await recorder.start(from, { countInBars: app.settings.countIn, meta: { projectId: app.project.id, projectName: app.project.name, trackId: t.id } }); } catch (e) { engine.holdPre = false; throw e; }
  renderRecPanel(true);
  updateTransport();
}

async function finishRecording() {
  const L = live; live = null;
  let res; try { res = await recorder.stop(); } finally { engine.holdPre = false; }
  // release the microphone as soon as the take ends: while it is open Android stays in "call" mode, which mutes or
  // reroutes Bluetooth earbuds, so playback after recording would be silent. It reopens on the next record.
  if (!$('#in-dev') && !app.settings.monitoring) recorder.close(); // 1.7.3: keep listening while monitoring is on
  try { L?.wake?.release(); } catch { /* */ }
  L?.el?.remove();
  updateTransport();
  renderRecPanel(false);
  if (!res || !L) return;
  // 1.8.5: the delay for the output that played this take (calibrated per output, else the system's estimate; the
  // manual value in Settings overrides) — applied by skipping it inside the clip, never by cutting the recording
  const lat = takeLatency();
  const id = uid('aud');
  // 1.8.2 "save quickly": the take is already safe on the device — its chunks were written to IndexedDB while it
  // recorded (crash backup). So the clip appears at once (playable from memory) and the full copy is written right
  // after the screen updates; the backup is dropped only once that write has finished. Then the project autosaves
  // and, when signed in, syncs to the cloud in the background (sync queue with retry / offline support).
  const buf = new AudioBuffer({ numberOfChannels: res.channels.length, length: res.channels[0].length, sampleRate: res.sampleRate });
  res.channels.forEach((c, i) => buf.copyToChannel(c, i));
  const dur = buf.duration;
  if (dur < 0.1) { recorder.discardBackup(res.takeId); return toast('Take too short — discarded'); }
  engine.cacheBuffer(id, buf);
  const persisted = (async () => {
    await new Promise(r => setTimeout(r, 0)); // let the new clip paint first
    await store.putAudio(audioRecord(id, `Take ${new Date().toLocaleTimeString()}`, res.sampleRate, res.channels));
    recorder.discardBackup(res.takeId); // the take is safely stored: drop its crash backup
  })();
  persisted.catch(e => { console.warn('take save failed — kept in the recording backup', e); toast("Couldn't save the take to storage — it is kept as a recovered take", 5000); });
  const takeNo = app.project.clips.filter(c => c.trackId === L.trackId).length + 1;
  const clip = commit('Record take', p => applyTakeLatency(addAudioClip(p, L.trackId, id, res.timelineStart, dur, `Take ${takeNo}`), lat, dur));
  app.selectedClip = clip.id;
  engine.pos = res.timelineStart + clip.duration;
  refreshStudio();
  const st2 = res.stats || {};
  toast(`Recorded ${clip.duration.toFixed(1)} s${st2.clipped || recorder.clipped ? ' — input clipped, lower the gain' : ''}${st2.dropouts ? ` — ${st2.dropouts} dropout(s) detected, see Diagnostics` : ''}`, st2.dropouts ? 5000 : 2600);
  await persisted.catch(() => { });
  await saveProject({ quiet: true });
  import('../sync.js').then(m => m.queueSync(app.project?.id, { soon: true })).catch(() => { }); // 1.8.2: background cloud sync when signed in
}

/** 1.8.5: the system's estimate for the current output (base + output + input latency, Android's figure, Bluetooth) */
export const autoLatencyMs = () => estimateNow();
/** 1.6.7 / 1.8.5: latency compensation for a take — manual override, else calibrated for this output, else the estimate (+ fine-tune) */
export const recordLatencyMs = () => takeLatency().ms;
const btNote = () => (bt.output ? `<p class="small bt-warn" data-btwarn>${icon('headphones')} Bluetooth headphones${bt.outputName ? ` (${esc(bt.outputName)})` : ''}${bt.source === 'web' ? ' (probably)' : ''}: they add delay. Takes are shifted ≈ ${recordLatencyMs()} ms to line up${bt.source === 'native' ? '' : ' (set the exact value in Input)'}; wired headphones are tighter.</p>` : '');

function renderRecPanel(force) {
  const panel = $('#recpanel', root); if (!panel) return;
  const show = force ?? (recorder.state !== 'idle');
  panel.hidden = !show; if (!show) { delete panel.dataset.open; return; }
  panel.dataset.open = '1';
  const st = app.settings;
  panel.innerHTML = `<div class="rp-top"><span class="rp-dot"></span><span class="rp-state" id="rp-state">Ready</span><span class="mono rp-timer" id="rp-timer">00:00.0</span>
      <span class="spacer"></span><button class="icon-btn sm" data-rp="diag" title="Audio diagnostics" aria-label="Audio diagnostics">${icon('gauge')}</button><button class="btn ghost sm" data-rp="pause">${icon('pause')}<span>Pause</span></button><button class="btn danger sm" data-rp="stop">${icon('stop')}<span>Stop</span></button></div>
    <canvas class="rp-wave" id="rp-wave"></canvas>
    <div class="rp-row"><span class="small muted rp-dev" title="Input device">${icon(/usb/i.test(recorder.deviceLabel || '') ? 'usb' : 'mic')} ${esc(recorder.deviceLabel || 'Microphone')}</span>
      <label class="rp-gain small">Gain <input type="range" min="0" max="4" step="0.01" value="${st.inputGain}" id="rp-gain"></label>
      <div class="meter h" id="rp-meter"><i></i><b class="clipled"></b></div></div>
    <div class="small muted rp-status" id="rp-status"></div>${btNote()}`;
  $('#rp-gain', panel).oninput = e => { recorder.setGain(+e.target.value); app.saveSettings({ inputGain: +e.target.value }); };
  panel.onclick = e => {
    const b = e.target.closest('[data-rp]'); if (!b) return;
    if (b.dataset.rp === 'diag') return openDiagnostics();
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
      // 1.6.9: the growing take's waveform is redrawn ~8×/s, not every frame (each redraw resized the canvas and walked the
      // whole take on the main thread while the capture worklet was posting audio to it)
      const cv = $('canvas', live.el), pk = live.peaks, now = performance.now();
      if (pk.min.length && now - (live.drawnAt || 0) > 90) { live.drawnAt = now; drawPeaks(cv, { rate: pk.rate, min: pk.min, max: pk.max }, 0, live.pos - live.from, clipInk(live.el), 1, 0, 0, { live: true }); } // 1.7.9: the growing take in the track colour
    }
  }
  // live waveform (oscilloscope) + meter
  const cv = $('#rp-wave', panel); if (!cv) return;
  recorder.waveform(waveBuf);
  const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth * dpr, hh = cv.clientHeight * dpr;
  if (cv.width !== w) cv.width = w; if (cv.height !== hh) cv.height = hh;
  const g = cv.getContext('2d'); g.clearRect(0, 0, w, hh);
  g.strokeStyle = accent(); g.lineWidth = 2 * dpr; g.beginPath(); // (1.6.5: cached — getComputedStyle every frame forced style recalculation while recording)
  for (let x = 0; x < w; x++) { const v = waveBuf[Math.floor(x / w * waveBuf.length)] || 0; const y = hh / 2 - v * hh * 0.45; x ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  const m = $('#rp-meter', panel), db = 20 * Math.log10(Math.max(1e-5, recorder.peak));
  m.firstElementChild.style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
  m.classList.toggle('clip', !!recorder.clipped);
  const stl = $('#rp-status', panel);
  if (stl) { const i = recorder.info || {}, sx = recorder.stats || {}; stl.textContent = `${i.inputRate ? (i.inputRate / 1000) + ' kHz' : (engine.ctx.sampleRate / 1000) + ' kHz'} · ${recorder.channels === 2 ? 'stereo' : 'mono'}${i.resampling ? ' · resampled' : ''}${sx.clipped ? ` · clipped ×${sx.clipped}` : ''}${sx.dropouts ? ` · dropouts ×${sx.dropouts}` : ''}`; }
  checkHowl();
}

/** feedback protection: while monitoring, a sustained narrow howl mutes the monitor (not the recording) */
function checkHowl() {
  if (!recorder.monitoring || !recorder.analyser) return;
  const now = performance.now(); if (now - howlAt < 100) return; howlAt = now;
  howlBuf ||= new Float32Array(recorder.analyser.frequencyBinCount);
  if (howl.push(recorder.spectrum(howlBuf))) {
    recorder.setMonitoring(false); app.saveSettings({ monitoring: false }); howl.count = 0;
    toast('Feedback detected — monitoring was turned off. Use headphones to monitor.', 5000); renderHeader();
  }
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
      <label class="switch"><input type="checkbox" role="switch" id="in-mon" ${st.monitoring ? 'checked' : ''}><span></span>Monitor through headphones</label>
      <label class="switch"><input type="checkbox" role="switch" id="in-st" ${st.recordChannels === 2 ? 'checked' : ''}><span></span>Record in stereo (if the device supports it)</label>
      <label class="switch"><input type="checkbox" role="switch" id="in-bt" ${st.btMic ? 'checked' : ''}><span></span>Use the Bluetooth headset's mic${bt.inputs.length ? ` (${esc(bt.inputs.map(i => i.name).join(', '))})` : ''} — call quality (8–16 kHz). Off = hear the song on your earbuds and record with the phone or USB mic</label>
    </div>
    <div class="bt-box" id="in-btbox">${bt.output ? `${btNote()}<label class="ctl"><span>Bluetooth latency <b id="in-btv">${st.btLatencyMs ?? BT_DEFAULT_LATENCY_MS} ms</b></span><input type="range" id="in-btlat" min="40" max="450" step="5" value="${st.btLatencyMs ?? BT_DEFAULT_LATENCY_MS}" aria-label="Bluetooth latency"></label>
      <label class="switch"><input type="checkbox" role="switch" id="in-btbuf" ${st.btBuffer !== false ? 'checked' : ''}><span></span>Larger audio buffer while on Bluetooth (fewer dropouts)</label>` : ''}</div>
    <p class="small" id="in-advice"></p>
    <div class="grid2">
      <label class="ctl"><span>Monitoring</span><select class="field" id="in-monmode"><option value="fx" ${(st.monitorMode || 'fx') === 'fx' ? 'selected' : ''}>With the track's effects</option><option value="direct" ${st.monitorMode === 'direct' ? 'selected' : ''}>Direct — lowest latency (no effects)</option></select></label>
      <label class="ctl"><span>Monitor volume <b id="in-mvv">${Math.round((st.monitorVolume ?? 0.8) * 100)}%</b></span><input type="range" id="in-monvol" min="0" max="1" step="0.01" value="${st.monitorVolume ?? 0.8}"></label>
      <label class="ctl"><span>Recording purpose</span><select class="field" id="in-purpose">${Object.entries(RECORD_PURPOSES).map(([k, [l]]) => `<option value="${k}" ${purposeOf(st) === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}<option value="custom" ${purposeOf(st) === 'custom' ? 'selected' : ''} disabled>Custom</option></select></label>
      <label class="ctl"><span>Recording quality</span><select class="field" id="in-rate"><option value="auto" ${st.sampleRate === 'auto' ? 'selected' : ''}>Auto (device default)</option><option value="mic" ${st.sampleRate === 'mic' ? 'selected' : ''}>Match the microphone${recorder.info?.inputRate ? ` (${recorder.info.inputRate / 1000} kHz)` : ''}</option><option value="44100" ${String(st.sampleRate) === '44100' ? 'selected' : ''}>44.1 kHz</option><option value="48000" ${String(st.sampleRate) === '48000' ? 'selected' : ''}>48 kHz</option></select></label>
    </div>
    <div class="toggles">
      <label class="switch"><input type="checkbox" role="switch" id="in-ns" ${st.ns ? 'checked' : ''}><span></span>Noise suppression (browser)</label>
      <label class="switch"><input type="checkbox" role="switch" id="in-aec" ${st.aec ? 'checked' : ''}><span></span>Echo cancellation (browser)</label>
      <label class="switch"><input type="checkbox" role="switch" id="in-agc" ${st.agc ? 'checked' : ''}><span></span>Automatic gain control (browser)</label>
      <label class="switch"><input type="checkbox" role="switch" id="in-protect" ${st.peakProtect ? 'checked' : ''}><span></span>Peak protection — a limiter just below 0 dBFS before recording (changes the take only on peaks that would clip)</label>
    </div>
    <p class="small muted" id="in-info"></p>
    <p class="small muted">Use headphones while monitoring to avoid feedback (LumaLab turns monitoring off if it hears a feedback howl).</p>
    ${latencyBoxHtml()}
    <div class="row-end"><button class="btn ghost sm" id="in-diag">${icon('gauge')} Diagnostics</button></div>
  </div>`, { title: 'Input & recording', onClose: () => { cancelAnimationFrame(loop); if (recorder.state === 'idle' && !app.settings.monitoring) recorder.close(); } }); // 1.7.3: monitoring stays on after closing
  const fill = async () => {
    const list = await Recorder.listInputs(), sel = $('#in-dev', s.body);
    sel.innerHTML = list.map(d => `<option value="${esc(d.deviceId)}" ${d.deviceId === recorder.deviceId ? 'selected' : ''}>${d.usb ? 'USB · ' : ''}${esc(d.label)}</option>`).join('') || '<option value="">Default microphone</option>';
    const nat = await nativeInputs();
    const usb = nat.filter(d => d.isUsb);
    $('#in-native', s.body).innerHTML = nat.length ? `${icon('usb')} Android sees ${nat.length} input${nat.length > 1 ? 's' : ''}: ${nat.map(d => `${esc(d.name)} <span class="tag">${esc(d.typeName)}</span>`).join(', ')}${usb.length ? '' : ' — plug in a USB mic (USB-C / OTG) and it appears here.'}` : '';
  };
  await fill();
  bindLatencyBox(s.body);
  const onDev = () => fill(); recorder.addEventListener('devices', onDev);
  $('#in-dev', s.body).onchange = async e => {
    const id = e.target.value, label = e.target.selectedOptions[0]?.textContent.replace(/^USB · /, '') || '';
    app.saveSettings({ inputDeviceId: id, inputLabel: label });
    await recorder.open(recOpts({ deviceId: id }));
    applyMonitor();
    toast(`Input: ${recorder.deviceLabel}`); showInfo();
  };
  $('#in-gain', s.body).oninput = e => { const v = +e.target.value; recorder.setGain(v); app.saveSettings({ inputGain: v }); $('#in-gv', s.body).textContent = `${(20 * Math.log10(Math.max(1e-4, v))).toFixed(1)} dB`; };
  const reopen = async () => { await recorder.open(recOpts()); applyMonitor(); showInfo(); };
  const showInfo = () => { const i = recorder.info || {}, el = $('#in-info', s.body); if (!el) return;
    const ml = recorder.monitorLatencyMs();
    el.textContent = `Microphone: ${i.inputRate ? i.inputRate / 1000 + ' kHz' : 'rate not reported'} · engine ${engine.ctx.sampleRate / 1000} kHz${i.resampling ? ' (resampled)' : ''} · ${i.channelCount || '?'} ch · input latency ${i.latency != null ? Math.round(i.latency * 1000) + ' ms' : 'not reported'}${app.settings.monitoring && ml != null ? ` · monitoring ≈ ${ml} ms${ml > 40 ? ' — high, use Direct mode / wired headphones' : ''}` : ''}`; };
  $('#in-mon', s.body).onchange = async e => { await setMonitoring(e.target.checked, { keepOpen: true, quiet: true }); e.target.checked = !!app.settings.monitoring; showInfo(); };
  $('#in-monmode', s.body).onchange = e => { app.saveSettings({ monitorMode: e.target.value }); applyMonitor(); showInfo(); };
  $('#in-monvol', s.body).oninput = e => { const v = +e.target.value; app.saveSettings({ monitorVolume: v }); recorder.setMonitorVolume(v); $('#in-mvv', s.body).textContent = Math.round(v * 100) + '%'; };
  $('#in-purpose', s.body).onchange = async e => { const v = RECORD_PURPOSES[e.target.value]?.[1]; if (!v) return; app.saveSettings(v); for (const k of ['ns', 'aec', 'agc']) $('#in-' + k, s.body).checked = v[k]; await reopen(); };
  for (const k of ['ns', 'aec', 'agc']) $('#in-' + k, s.body).onchange = async e => { app.saveSettings({ [k]: e.target.checked }); $('#in-purpose', s.body).value = purposeOf(app.settings); await reopen(); };
  $('#in-protect', s.body).onchange = async e => { app.saveSettings({ peakProtect: e.target.checked }); await reopen(); toast(e.target.checked ? 'Peak protection on' : 'Peak protection off — the recording is untouched'); };
  $('#in-rate', s.body).onchange = async e => { await changeSampleRate(e.target.value); showInfo(); };
  $('#in-diag', s.body).onclick = () => openDiagnostics();
  $('#in-st', s.body).onchange = async e => { app.saveSettings({ recordChannels: e.target.checked ? 2 : 1 }); await reopen(); };
  refreshBluetooth();
  $('#in-btlat', s.body)?.addEventListener('input', e => { app.saveSettings({ btLatencyMs: +e.target.value }); $('#in-btv', s.body).textContent = `${e.target.value} ms`; });
  $('#in-btbuf', s.body)?.addEventListener('change', async e => { app.saveSettings({ btBuffer: e.target.checked }); if (!engine.playing && recorder.state === 'idle') { await engine.restart(engineOpts()); await openInput(); } toast(e.target.checked ? 'Larger buffer on Bluetooth' : 'Buffer follows the Audio buffer setting'); });
  $('#in-bt', s.body).onchange = async e => { app.saveSettings({ btMic: e.target.checked }); await reopen(); toast(e.target.checked ? 'Recording from the Bluetooth headset mic' : 'Song plays on your earbuds, recording from the phone mic'); };
  applyMonitor(); showInfo();
  $('#in-meter', s.body).onclick = () => (recorder.clipped = false);
  let loop = 0, adviceTick = 0;
  const buf = new Float32Array(2048);
  const draw = () => {
    loop = requestAnimationFrame(draw);
    if (!s.el.isConnected) { cancelAnimationFrame(loop); recorder.removeEventListener('devices', onDev); return; }
    if (++adviceTick % 15 === 0) { const a = headroomAdvice(recorder.stats.peakHold || recorder.peak), el = $('#in-advice', s.body); if (el) { el.textContent = a.text; el.className = 'small ' + (a.level === 'clip' || a.level === 'hot' ? 'warn' : 'muted'); } recorder.stats.peakHold *= 0.9; }
    const m = $('#in-meter', s.body), db = 20 * Math.log10(Math.max(1e-5, recorder.peak));
    m.firstElementChild.style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%'; m.classList.toggle('clip', !!recorder.clipped);
    const cv = $('#in-wave', s.body); recorder.waveform(buf);
    const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth * dpr, hh = cv.clientHeight * dpr; if (cv.width !== w) cv.width = w; if (cv.height !== hh) cv.height = hh;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, hh); g.strokeStyle = accent(); g.lineWidth = 2 * dpr; g.beginPath();
    for (let x = 0; x < w; x++) { const v = buf[Math.floor(x / w * buf.length)] || 0, y = hh / 2 - v * hh * 0.45; x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke();
  };
  draw();
}

/**
 * Recording quality: rebuild the audio engine at a chosen rate, or at the microphone's own rate ("mic") so the browser
 * does not resample the input (a cause of crackling on some Android devices). Not while recording.
 */
export async function changeSampleRate(value) {
  if (recorder.state !== 'idle') return toast('Stop recording first');
  const micRate = recorder.info?.inputRate;
  app.saveSettings({ sampleRate: value, ...(value === 'mic' && micRate ? { micRate } : {}) });
  const rate = value === 'mic' ? micRate : value === 'auto' ? undefined : Number(value);
  if (value === 'mic' && !micRate) { toast("The microphone doesn't report its sample rate here — keeping the current rate"); return; }
  if (rate && engine.ctx?.sampleRate === rate) return toast(`Already running at ${rate / 1000} kHz`);
  const wasOpen = recorder.isOpen; recorder.close();
  await engine.restart({ ...engineOpts(), sampleRate: rate });
  if (wasOpen) { await recorder.open(recOpts()); applyMonitor(); }
  toast(`Audio engine now runs at ${engine.ctx.sampleRate / 1000} kHz`);
}

/* ---------- mixer ---------- */
function renderMixer(main) {
  // 1.8.1 mixer like the reference: each track a card in its own colour (number, name, Fx chip, M | S, menu, volume and a
  // pan knob), then AutoMix, Mastering with an on / off switch, and the master volume
  const p = app.project, db = v => (20 * Math.log10(Math.max(1e-4, v))).toFixed(1), pctV = v => Math.round(Math.min(1, v / 1.5) * 100);
  const panKnob = v => { const a = (-135 + 135 * Math.max(-1, Math.min(1, v))) * Math.PI / 180, x = 22 + 11 * Math.sin(a), y = 22 - 11 * Math.cos(a);
    let ticks = ''; for (let i = 0; i <= 8; i++) { const t = (-135 + i * 33.75) * Math.PI / 180; ticks += `<circle class="pk-dot" cx="${(22 + 20 * Math.sin(t)).toFixed(1)}" cy="${(22 - 20 * Math.cos(t)).toFixed(1)}" r="1.4"/>`; }
    return `<svg viewBox="0 0 44 44" aria-hidden="true">${ticks}<circle class="pk-face" cx="22" cy="22" r="15"/><line class="pk-ind" x1="22" y1="22" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/></svg>`; };
  const fxLabel = t => (t.fxPreset ? 'Fx ' + esc(t.fxPreset) : t.fx.some(f => f.enabled) ? 'Fx ' + t.fx.filter(f => f.enabled).length : '+Fx');
  const row = (t, i) => `<div class="mx-row" data-track="${t.id}" style="--c:${t.color}">
    <div class="mx-top"><span class="mx-n">${i + 1}</span><span class="mx-name">${esc(t.name)}</span>
      <button class="fx-chip ${t.fx.some(f => f.enabled) ? 'has' : ''}" data-act="fx">${fxLabel(t)}</button>
      <div class="ms ms8"><button class="m ${t.mute ? 'on' : ''}" data-act="mute" aria-pressed="${!!t.mute}">M</button><button class="s ${t.solo ? 'on' : ''}" data-act="solo" aria-pressed="${!!t.solo}">S</button></div>
      <button class="icon-btn sm" data-act="trackmenu" aria-label="Track menu">${icon('more')}</button></div>
    <div class="mx-ctl8"><input type="range" class="vol vol8" min="0" max="1.5" step="0.01" value="${t.volume}" data-vol aria-label="${esc(t.name)} volume" style="--p:${pctV(t.volume)}%">
      <span class="mx-db mono">${db(t.volume)}</span>
      <label class="pan pan8" title="Pan — double-tap for centre">${panKnob(t.pan)}<input type="range" min="-1" max="1" step="0.01" value="${t.pan}" data-pan aria-label="${esc(t.name)} pan"><small class="l">L</small><small class="r">R</small></label></div>
    <div class="meter st" data-meter="${t.id}"><i></i><i></i><b class="clipled"></b></div></div>`;
  const m = p.master, ms = p.mastering;
  main.scrollLeft = 0; // 1.8.2: the timeline's sideways scroll must not carry over into the mixer (it was cut on the left)
  main.innerHTML = `<div class="mixer mx8">${p.tracks.map(row).join('') || '<p class="muted pad">No tracks yet.</p>'}
    <button class="mx-row8" data-mxautomix><span class="ic8">${icon('mixer')}</span><span class="grow"><b>AutoMix<span class="ai8">AI</span></b><small>Balance levels, pan and space for every track</small></span>${icon('chevron')}</button>
    <div class="mx-row8 mastering8 mastering-row"><span class="ic8">${icon('master')}</span><button class="grow" data-go="mastering" style="text-align:left"><b>Mastering</b><small>${ms.enabled ? `${esc(ms.preset)} · ${ms.intensity}` : 'Off — tap to choose a master'}</small></button>
      <button class="sw8 ${ms.enabled ? 'on' : ''}" data-mstoggle role="switch" aria-checked="${!!ms.enabled}" aria-label="Mastering on / off"><i></i></button></div>
    <div class="mx-row master master8"><span>${icon('volume')}</span><input type="range" class="vol" min="0" max="1.5" step="0.01" value="${m.volume}" data-mvol aria-label="Master volume"><span class="mx-db mono">${db(m.volume)} dB</span>
      <button class="fx-chip ${m.fx.some(f => f.enabled) ? 'has' : ''}" data-act="masterfx" aria-label="Master effects">${m.fx.some(f => f.enabled) ? 'Fx ' + m.fx.filter(f => f.enabled).length : '+Fx'}</button></div>
    <div class="meter st" data-meter="master"><i></i><i></i><b class="clipled"></b></div>
    <div class="small mono mx-lufs muted" title="Momentary loudness (≈400 ms, K-weighted, ITU-R BS.1770) and the master's true sample peak">Loudness <b data-lufs>—</b> LUFS · Peak <b data-mpeak>—</b> dBFS</div>
    <button class="btn ghost add-track" data-act="addtrack">${icon('plus')} Add track</button></div>`;
  let pushed = null;
  main.oninput = e => {
    const r = e.target, row = r.closest('[data-track]'); const t = row && track(row.dataset.track);
    const key = (row?.dataset.track || 'm') + (r.dataset.pan !== undefined ? 'p' : 'v');
    if (pushed !== key) { snapshotForUndo(r.dataset.pan !== undefined ? 'Pan' : 'Volume'); pushed = key; }
    if (r.dataset.vol !== undefined && t) { t.volume = +r.value; r.nextElementSibling.textContent = (20 * Math.log10(Math.max(1e-4, t.volume))).toFixed(1); r.style.setProperty('--p', Math.round(Math.min(1, t.volume / 1.5) * 100) + '%'); }
    else if (r.dataset.pan !== undefined && t) { t.pan = +r.value; const lab = r.closest('.pan8'); if (lab) $('svg', lab).outerHTML = panKnob(t.pan); }
    else if (r.dataset.mvol !== undefined) { p.master.volume = +r.value; r.nextElementSibling.textContent = (20 * Math.log10(Math.max(1e-4, p.master.volume))).toFixed(1) + ' dB'; }
    changed({ render: false });
  };
  main.onchange = () => { pushed = null; };
  let panTap = 0; main.ondblclick = e => { const r = e.target.closest('[data-pan]'); if (!r) return; const t = track(r.closest('[data-track]')?.dataset.track); if (!t) return; commit('Pan centre', () => { t.pan = 0; }); void panTap; };
  main.onclick = e => {
    if (e.target.closest('[data-mxautomix]')) { import('./automix.js').then(x => x.openAutoMix()); return; }
    if (e.target.closest('[data-mstoggle]')) { if (app.readOnly || !app.canEditProject) return toast('Only the owner can change mastering'); commit(p.mastering.enabled ? 'Mastering off' : 'Mastering on', () => { p.mastering.enabled = !p.mastering.enabled; }); return; }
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
    const k = el.classList.contains('vert') ? 'height' : 'width';
    bars[0].style[k] = pc(l); bars[1].style[k] = pc(r); el.classList.toggle('clip', obj.clip);
  };
  const vals = new Map(); // read each analyser once per frame, paint every meter showing it (mixer + inspector)
  for (const el of $$('[data-meter]', root)) {
    const id = el.dataset.meter, obj = id === 'master' ? g.master : g.strip(id); if (!obj) continue;
    if (!vals.has(id)) vals.set(id, g.readMeter(obj));
    const [l, r] = vals.get(id), bars = el.children, pc = v => Math.max(0, Math.min(100, (20 * Math.log10(Math.max(1e-5, v)) + 60) / 60 * 100)) + '%';
    const k = el.classList.contains('vert') ? 'height' : 'width'; bars[0].style[k] = pc(l); bars[1].style[k] = pc(r); el.classList.toggle('clip', obj.clip);
  }
  const lu = $('[data-lufs]', root);
  if (lu && (++lufsTick % 3 === 0)) { const v = g.readLoudness(); lu.textContent = v == null || !Number.isFinite(v) ? '—' : v.toFixed(1); const [l, r] = vals.get('master') || [0, 0], pk = Math.max(l, r); masterPeakHold = Math.max(masterPeakHold * 0.97, pk); $('[data-mpeak]', root).textContent = masterPeakHold > 1e-5 ? (20 * Math.log10(masterPeakHold)).toFixed(1) : '—'; }
  return; set;
}
let lufsTick = 0, masterPeakHold = 0, meterTick = 0, inspVis = false, inspAt = -1;
/** is the docked inspector's meter on screen? (a layout read, so asked only twice a second) */
let frameNo = 0;
const inspMeters = () => { if (inspAt < 0 || frameNo - inspAt >= 30) { inspAt = frameNo; inspVis = !!$('#st-insp [data-meter]', root)?.offsetParent; } return inspVis; };

export function stopAllAudio() { if (recorder.state !== 'idle') finishRecording(); engine.stop(); updateTransport(); }
export function studioKey(e) {
  if (!root?.isConnected || e.target.closest('input,textarea,select')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'r' || e.key === 'R') toggleRecord();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && app.selectedClip) clipAction('del');
  else if (e.key === 's' && !e.ctrlKey && !e.metaKey && app.selectedClip) clipAction('split');
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); import('./projectflow.js').then(m => m.saveFlow()); }
}

/* ---------- AutoPitch (tool-row chip): adds AutoPitch when missing, then opens the AutoPitch sheet ---------- */
async function toggleAutoPitch({ toggle = false } = {}) {
  const t = track(app.selectedTrack); if (!t || t.type !== 'audio') return toast('Select a voice/audio track');
  if (t.frozen && !(await frozenGuard(t, 'change Tune'))) return;
  if (toggle) { // 1.7.7: the On dot of the AutoPitch pill switches Tune on / off without opening anything
    if (app.readOnly || !app.canEditTrack(t)) return toast('This track is read-only');
    const { normTune } = await import('../model/tune.js'), on = !t.tune?.enabled;
    commit(on ? 'AutoPitch on' : 'AutoPitch off', () => { t.tune = normTune({ ...t.tune, enabled: on }, app.project); });
    return toast(!on ? 'AutoPitch off' : apPillState(t.tune) === 'style' ? `Style on: ${apStyleName(t.tune)} (no pitch correction)` : 'AutoPitch on', 900); // 1.8.3
  }
  const m = await import('./vocalstyles.js');
  m.openVocalStyles(t.id); // 1.7.7: Vocal Styles (track.tune only — never the track's effects); its settings button opens LumaTune
}

/* ---------- 1.7.7 track tools (tool row): only tools LumaLab really has ---------- */
function trackTools(anchor) {
  const t = track(app.selectedTrack); if (!t) return toast('Select a track');
  const audio = t.type === 'audio', has = app.project.clips.some(c => c.trackId === t.id && c.kind === 'audio');
  const need = fn => () => (audio ? fn() : toast('Select a voice/audio track'));
  menu(anchor, [
    { label: 'Voice Cleaner', icon: 'sparkle', action: need(() => import('./enhancer.js').then(m => m.openEnhancer(t.id))) },
    { label: 'Voice Changer', icon: 'tune', action: need(() => import('./autopitch.js').then(m => m.openAutoPitch(t.id))) },
    { label: 'Harmonizer', icon: 'stems', action: need(() => import('./fxeditor.js').then(m => m.openEffectEditor({ fx: newFx('harmony', { thirdUp: 0.5, fifthUp: 0.3, key: t.tune?.key ?? app.project.key }), targetId: t.id, mode: 'add' }))) },
    { label: 'Splitter', icon: 'split', action: need(() => (has ? splitTrack(t) : toast('Record or import audio on this track first'))) },
    { label: 'FX AI', icon: 'wand', action: () => import('./fxai.js').then(m => m.openFxAI(t.id)) },
    { label: 'LumaLab AI', icon: 'sparkle', action: () => import('./aichat.js').then(m => m.openAIChat()) }, // 1.7.9
    { label: 'Loop Library', icon: 'drums', action: () => import('./loops.js').then(m => m.openLoopLibrary()) }, // 1.8.1
    { label: 'Edit pitch', icon: 'piano', action: need(() => { // 1.7.8: the selected clip, else the clip under the playhead, else the track's first audio clip
      const cs = app.project.clips.filter(c => c.trackId === t.id && c.kind === 'audio'), at = engine.position;
      const c = cs.find(x => x.id === app.selectedClip) || cs.find(x => at >= x.start && at < x.start + x.duration) || cs.sort((a, b) => a.start - b.start)[0];
      if (!c) return toast('Record or import audio on this track first');
      return import('./pitcheditor.js').then(m => m.openPitchEditor(c));
    }) },
  ]);
}
/** Splitter on a track: the track is rendered (dry, no FX) and opened in the Splitter */
async function splitTrack(t) {
  try {
    toast(`Preparing ${t.name} for the Splitter…`, 4000);
    const { renderForExport, encode } = await import('../audio/render.js');
    const p = structuredClone(app.project); for (const x of p.tracks) { x.fx = []; x.tune = { ...x.tune, enabled: false }; }
    const buf = await renderForExport(p, { sampleRate: 44100, trackIds: [t.id] });
    const file = new File([await encode(buf, { format: 'wav', bitDepth: 16 })], `${t.name}.wav`, { type: 'audio/wav' });
    app.emit('navigate', 'splitter');
    const m = await import('./splitter.js'); setTimeout(() => m.__splitter.startSplit(file), 400);
  } catch (err) { toast(err.message || 'Could not open the Splitter'); }
}

/* ---------- drag & drop audio files onto the timeline ---------- */
function bindDrop() {
  const main = $('#st-main', root);
  main.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); main.classList.add('drop'); } });
  main.addEventListener('dragleave', () => main.classList.remove('drop'));
  main.addEventListener('drop', async e => {
    e.preventDefault(); main.classList.remove('drop');
    const files = [...(e.dataTransfer?.files || [])].filter(f => classifyMedia(f).kind); if (!files.length) return toast('Drop audio or video files (WAV, MP3, M4A, FLAC, OGG, MP4, MOV, WebM)');
    const ticks = $('.tl-ticks', root), row = e.target.closest?.('.tl-row[data-track]');
    if (ticks) { let t = (e.clientX - ticks.getBoundingClientRect().left) / pps(); if (app.settings.snap) t = snapTime(Math.max(0, t), app.project.bpm, 1); engine.seek(Math.max(0, t)); }
    if (row) app.selectedTrack = row.dataset.track;
    for (const f of files) await importAudioFile(f, { newTrack: !row || track(row.dataset.track)?.type !== 'audio' || classifyMedia(f).kind === 'video' });
  });
}

/* ---------- docked inspector (tablet landscape / desktop): track, mixer, master ---------- */
let inspTab = 'track';
function renderInspector() {
  const box = $('#st-insp', root); if (!box || !app.project) return;
  if (getComputedStyle(box).display === 'none') return; // phone / portrait: hidden by CSS, nothing to render
  const p = app.project, t = track(app.selectedTrack);
  const db = v => (20 * Math.log10(Math.max(1e-4, v))).toFixed(1);
  const tabs = `<div class="seg-tabs insp-tabs">${[['track', 'Track'], ['mixer', 'Mixer'], ['master', 'Master']].map(([k, l]) => `<button class="chip ${k === inspTab ? 'on' : ''}" data-itab="${k}">${l}</button>`).join('')}</div>`;
  let body = '';
  if (inspTab === 'track') {
    body = !t ? '<p class="muted small">Select a track to edit it here.</p>' : `<div class="insp-track" style="--c:${t.color}">
      <div class="insp-name"><span class="dot"></span><input class="field" value="${esc(t.name)}" maxlength="40" data-iname aria-label="Track name"></div>
      <div class="swatches sm">${TRACK_COLORS.map(c => `<button class="swatch ${c === t.color ? 'on' : ''}" style="--c:${c}" data-icolor="${c}" aria-label="Colour ${c}"></button>`).join('')}</div>
      <label class="ctl"><span>Volume <b data-ivolv>${db(t.volume)} dB</b></span><input type="range" min="0" max="1.5" step="0.01" value="${t.volume}" data-ivol></label>
      <label class="ctl"><span>Pan <b data-ipanv>${t.pan === 0 ? 'C' : (t.pan < 0 ? 'L' : 'R') + Math.round(Math.abs(t.pan) * 100)}</b></span><input type="range" min="-1" max="1" step="0.01" value="${t.pan}" data-ipan></label>
      <div class="row-gap"><button class="chip ${t.mute ? 'on' : ''}" data-imute>Mute</button><button class="chip ${t.solo ? 'on' : ''}" data-isolo>Solo</button><button class="chip" data-iup>Move up</button><button class="chip" data-idown>Move down</button></div>
      <div class="meter st" data-meter="${t.id}"><i></i><i></i><b class="clipled"></b></div>
      <h3>Effects rack ${t.fxPreset ? `<small class="muted">${esc(t.fxPreset.replace(/^u:/, '★ '))}</small>` : ''}</h3>
      <div class="insp-fx">${t.fx.map(f => `<label class="insp-fxrow"><input type="checkbox" data-ifx="${f.id}" ${f.enabled ? 'checked' : ''}><span>${esc((f.type === 'custom' ? f.custom?.name : EFFECTS[f.type]?.name) || f.type)}</span><small class="muted">${esc(f.type === 'custom' ? 'Custom FX' : EFFECTS[f.type]?.tag || '')}</small></label>`).join('') || '<p class="muted small">No effects.</p>'}</div>
      ${t.fx.length ? `<label class="ctl"><span>Blend <b data-iblv>${Math.round((t.fxBlend ?? 1) * 100)}%</b></span><input type="range" min="0" max="100" step="1" value="${Math.round((t.fxBlend ?? 1) * 100)}" data-iblend></label>` : ''}
      <div class="row-gap"><select class="field" data-ipreset><option value="">Apply preset…</option>${Object.keys(CHAIN_PRESETS).map(n => `<option>${esc(n)}</option>`).join('')}</select><button class="btn sm primary" data-iopenfx>Edit effects</button></div></div>`;
  } else if (inspTab === 'mixer') {
    const strip = (x, i) => `<div class="vstrip" style="--c:${x.color}" data-track="${x.id}"><small class="vs-n">${i + 1}</small>
      <div class="vfader"><input type="range" min="0" max="1.5" step="0.01" value="${x.volume}" data-svol="${x.id}" aria-label="${esc(x.name)} volume" orient="vertical"><div class="meter vert" data-meter="${x.id}"><i></i><i></i><b class="clipled"></b></div></div>
      <input type="range" class="vpan" min="-1" max="1" step="0.01" value="${x.pan}" data-span="${x.id}" aria-label="${esc(x.name)} pan">
      <div class="ms"><button class="m ${x.mute ? 'on' : ''}" data-smute="${x.id}">M</button><button class="s ${x.solo ? 'on' : ''}" data-ssolo="${x.id}">S</button></div><small class="vs-name">${esc(x.name)}</small></div>`;
    body = `<div class="vmixer">${p.tracks.map(strip).join('')}<div class="vstrip master" style="--c:#fff"><small class="vs-n">M</small><div class="vfader"><input type="range" min="0" max="1.5" step="0.01" value="${p.master.volume}" data-mvol2 aria-label="Master volume" orient="vertical"><div class="meter vert" data-meter="master"><i></i><i></i><b class="clipled"></b></div></div><button class="chip" data-imfx>FX</button><small class="vs-name">Master</small></div></div>`;
  } else {
    const ms = p.mastering;
    body = `<div class="insp-master"><label class="switch"><input type="checkbox" role="switch" data-mon2 ${ms.enabled ? 'checked' : ''}><span></span>Mastering on (studio + export, FX stay on)</label>
      <div class="mtiles">${Object.keys(MASTERING_PRESETS).map(n => `<button class="mtile ${n === ms.preset ? 'on' : ''}" data-mpreset="${esc(n)}"><span>${MASTER_GLYPH[n] || '◆'}</span><small>${esc(n)}</small></button>`).join('')}</div>
      <div class="seg-tabs">${[['Light', 25], ['Normal', 50], ['Heavy', 85]].map(([l, v]) => `<button class="chip ${Math.abs(ms.intensity - v) < 13 ? 'on' : ''}" data-mint="${v}">${l}</button>`).join('')}</div>
      <p class="small muted">${esc(MASTERING_PRESETS[ms.preset]?.desc || '')} Target ${ms.targetLufs} LUFS.</p>
      <div class="meter st" data-meter="master"><i></i><i></i><b class="clipled"></b></div>
      <button class="btn primary sm" data-gomaster>Open mastering (A/B preview, loudness)</button></div>`;
  }
  box.innerHTML = tabs + body;
}
const MASTER_GLYPH = { Universal: '◎', Warm: '☀', Balanced: '⚖', Vocal: '🎤', 'Hip-Hop': '⚡', Pop: '✦', 'R&B': '♥', Electronic: '◈', Acoustic: '♪' };

function bindInspector() {
  const box = $('#st-insp', root); if (!box) return;
  let gesture = null;
  box.addEventListener('input', e => {
    const el = e.target, d = el.dataset, t = track(app.selectedTrack), p = app.project;
    const g = Object.keys(d)[0] + (d.svol || d.span || ''); if (gesture !== g) { snapshotForUndo('Mixer'); gesture = g; }
    if (d.ivol !== undefined && t) { t.volume = +el.value; $('[data-ivolv]', box).textContent = `${(20 * Math.log10(Math.max(1e-4, t.volume))).toFixed(1)} dB`; }
    else if (d.ipan !== undefined && t) { t.pan = +el.value; $('[data-ipanv]', box).textContent = t.pan === 0 ? 'C' : (t.pan < 0 ? 'L' : 'R') + Math.round(Math.abs(t.pan) * 100); }
    else if (d.iblend !== undefined && t) { t.fxBlend = +el.value / 100; $('[data-iblv]', box).textContent = el.value + '%'; }
    else if (d.svol) track(d.svol).volume = +el.value;
    else if (d.span) track(d.span).pan = +el.value;
    else if (d.mvol2 !== undefined) p.master.volume = +el.value;
    else return;
    changed({ render: false });
  });
  box.addEventListener('change', e => {
    gesture = null; const el = e.target, d = el.dataset, t = track(app.selectedTrack), p = app.project;
    if (d.iname !== undefined && t && el.value.trim()) commit('Rename track', () => (t.name = el.value.trim()));
    if (d.ifx && t) { const f = t.fx.find(x => x.id === d.ifx); commit('Toggle effect', () => { f.enabled = el.checked; t.fxPreset = ''; t.style = null; }); }
    if (d.ipreset !== undefined && t && el.value) { const n = el.value; commit(`Preset ${n}`, () => { t.fx = chainFromPreset(n); t.fxPreset = n; t.style = null; t.fx.forEach(f => { if (f.type === 'autotune' || f.type === 'pitchcorrect') { f.params.key = p.key; f.params.scale = tunerScale(p.scale); } }); }); toast(`Preset: ${n}`); }
    if (d.mon2 !== undefined) { commit(el.checked ? 'Mastering on' : 'Mastering off', () => (p.mastering.enabled = el.checked)); autoMeasureMastering(p, () => changed({ render: false })); }
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset, t = track(app.selectedTrack), p = app.project;
    if (d.itab) { inspTab = d.itab; return renderInspector(); }
    if (d.icolor && t) return commit('Track color', () => (t.color = d.icolor));
    if (d.imute !== undefined && t) return commit('Mute', () => (t.mute = !t.mute));
    if (d.isolo !== undefined && t) return commit('Solo', () => (t.solo = !t.solo));
    if ((d.iup !== undefined || d.idown !== undefined) && t) return commit('Move track', pp => moveTrack(pp, t.id, d.iup !== undefined ? -1 : 1));
    if (d.iopenfx !== undefined && t) return openFxPanel(t.id);
    if (d.smute) { const x = track(d.smute); return commit('Mute', () => (x.mute = !x.mute)); }
    if (d.ssolo) { const x = track(d.ssolo); return commit('Solo', () => (x.solo = !x.solo)); }
    if (d.imfx !== undefined) return openFxPanel('master');
    if (d.mpreset) { commit('Mastering preset', () => { p.mastering.preset = d.mpreset; p.mastering.targetLufs = MASTERING_PRESETS[d.mpreset].target; p.mastering.enabled = true; }); return autoMeasureMastering(p, () => changed({ render: false })); }
    if (d.mint) { commit('Mastering intensity', () => { p.mastering.intensity = +d.mint; p.mastering.enabled = true; }); return autoMeasureMastering(p, () => changed({ render: false })); }
    if (d.gomaster !== undefined) return app.emit('navigate', 'mastering');
    const led = e.target.closest('.meter'); if (led) { const id = led.dataset.meter, s = id === 'master' ? engine.graph?.master : engine.graph?.strip(id); if (s) s.clip = false; led.classList.remove('clip'); }
  });
  new ResizeObserver(() => { if (box.childElementCount === 0) renderInspector(); }).observe(box);
}


/** 1.7.5: leaving the studio with edits since the last Save asks Save / Discard / Cancel (like the reference) */
export async function leaveStudio() {
  const S = await import('../state.js');
  // only for projects saved with Save at least once (new projects autosave on the device and have nothing to go back to)
  if (app.readOnly || !app.project?.details || !S.hasUnsavedEdits()) return app.emit('navigate', 'home');
  const s = sheet(`<div class="dlg leave-dlg"><p>Do you want to save all changes before leaving Studio?</p>
    <div class="row-end"><button class="btn ghost" data-lc>Cancel</button><button class="btn ghost danger" data-ld>Discard</button><button class="btn primary" data-ls>Save</button></div></div>`, { title: 'Leave Studio', cls: 'compact' });
  s.body.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.lc !== undefined) return s.close();
    if (b.dataset.ld !== undefined) {
      s.close();
      const { confirmDlg } = await import('./dom.js');
      if (!(await confirmDlg('Discard all changes?', 'All your changes since the last save will be lost.', { ok: 'Discard Changes', danger: true }))) return;
      await S.discardToSavedPoint(); toast('Changes discarded'); return app.emit('navigate', 'home');
    }
    if (b.dataset.ls !== undefined) {
      s.close();
      const F = await import('./projectflow.js'), D = await import('../model/project-details.js');
      if (D.needsDetails(app.project)) return F.newProjectSheet({ onSaved: () => { toast('Project saved'); app.emit('navigate', 'home'); } });
      await S.saveProject(); toast('Project saved'); return app.emit('navigate', 'home');
    }
  };
}
