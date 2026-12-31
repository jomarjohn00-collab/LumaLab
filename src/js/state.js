// App state: current project, undo history, settings, autosave + crash-recovery snapshots.
import { History, createProject, uid } from './model/project.js';
import { store } from './store/db.js';
import { engine } from './audio/engine.js';
import { bt, resolveLatencyHint, isGlitchy } from './audio/bluetooth.js';
import { separateTune } from './model/tune.js';

const SETTINGS_KEY = 'lumalab.settings.v1';
export const DEFAULT_SETTINGS = {
  accent: '#7c6cff', background: 'black', lowPower: 'auto', autosave: true,
  inputDeviceId: '', inputLabel: '', inputGain: 1, recordChannels: 1, countIn: 1, monitoring: false,
  latencyMs: null, sampleRate: 'auto', latencyHint: 'auto', monitorLowLatency: true,
  exportFormat: 'wav', bitDepth: 24, exportRate: 48000, mp3kbps: 192,
  favorites: [], snap: true, zoom: 60, onboarded: false,
  userPresets: [], customFx: [], recentFx: [], styleIntensity: 0.7,
  smoothFx: true, monitorMode: 'fx', monitorVolume: 0.8, ns: false, aec: false, agc: false, peakProtect: false, splitMethod: 'ai',
  theme: 'amoled', fontSize: 'm', reducedMotion: 'auto', layout: 'standard', inspector: true, language: 'en', outputDeviceId: '', exportChannels: 'stereo',
};

export const app = new (class extends EventTarget {
  constructor() {
    super();
    this.project = null; this.history = new History(120); this.dirty = false;
    this.selectedTrack = null; this.selectedClip = null; this.view = 'home';
    this.readOnly = false; this.canEditTrack = () => true; this.canEditProject = true; this.route = { view: 'home' };
    this.settings = { ...DEFAULT_SETTINGS, ...safeParse(localStorage.getItem(SETTINGS_KEY)) };
    // 1.3.0: the brand accent moved from purple to the logo's red; keep any colour the user picked themselves
    // 1.6.6: the old default 'interactive' buffer crackled on low-end Android; move everyone to 'balanced' once (it can be changed back)
    if (!this.settings.v166) { if (this.settings.latencyHint === 'interactive') this.settings.latencyHint = 'balanced'; this.settings.v166 = true; }
    if (!this.settings.v130) { if (this.settings.accent === '#8b5cff') this.settings.accent = DEFAULT_SETTINGS.accent; this.settings.v130 = true; }
    // 1.7.2: the studio look is lavender — the old default red becomes the new default (any other colour the user picked stays)
    if (!this.settings.v172) { if (this.settings.accent === '#f31b2c') this.settings.accent = DEFAULT_SETTINGS.accent; this.settings.v172 = true; }
    // 1.7.8: studio palette — the 1.7.2 lavender default becomes the new violet accent (a colour the user picked stays)
    if (!this.settings.v178) { if (this.settings.accent === '#a59bff') this.settings.accent = DEFAULT_SETTINGS.accent; this.settings.v178 = true; }
    // 1.7.3: 'auto' buffer — stable playback buffer on the Android app, low latency only while live monitoring
    if (!this.settings.v173) { if (this.settings.latencyHint === 'balanced') this.settings.latencyHint = 'auto'; this.settings.v173 = true; }
    this._snapTimer = null; this._saveTimer = null;
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  saveSettings(patch = {}) { Object.assign(this.settings, patch); localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); this.emit('settings'); }
})();

function safeParse(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }

export const track = id => app.project?.tracks.find(t => t.id === id);

/** mutate the project with undo support */
export function commit(label, fn, { render = true } = {}) {
  if (!app.project) return;
  if (app.readOnly) { app.emit('readonly', label); return; } // Viewer on a shared project (1.5)
  app.history.push(app.project, label);
  const r = fn(app.project);
  changed({ render });
  return r;
}

/** call after any change (already in history or not undoable, e.g. slider drags) */
export function changed({ render = true } = {}) {
  if (app.project) separateTune(app.project); // 1.7.6: an effect list can never carry the tuner (Tune lives in track.tune)
  app.dirty = true; app._edits = (app._edits || 0) + 1; // 1.7.6: edit counter — a save only marks clean what it saved
  engine.project = app.project;
  engine.sync();
  app.emit('audiochange'); // 1.7.3: the live monitor follows effect edits
  if (render) app.emit('change');
  scheduleSnapshot();
}

export function snapshotForUndo(label) { if (app.project) app.history.push(app.project, label); }

export function undo() {
  const r = app.history.undo(app.project); if (!r) return null;
  replaceProject(r.state); return r.label;
}
export function redo() {
  const r = app.history.redo(app.project); if (!r) return null;
  replaceProject(r.state); return r.label;
}
function replaceProject(state) {
  app.project = state;
  if (app.selectedClip && !state.clips.some(c => c.id === app.selectedClip)) app.selectedClip = null;
  if (app.selectedTrack && !state.tracks.some(t => t.id === app.selectedTrack)) app.selectedTrack = state.tracks[0]?.id || null;
  changed();
}

function scheduleSnapshot() {
  clearTimeout(app._snapTimer);
  app._snapTimer = setTimeout(async () => {
    if (!app.project) return;
    try { await store.saveRecovery(app.project); } catch (e) { console.warn('recovery snapshot failed', e); }
  }, 700);
  if (app.settings.autosave) {
    clearTimeout(app._saveTimer);
    app._saveTimer = setTimeout(() => saveProject({ quiet: true }).catch(saveFailed), 4000); // 1.7.6: a failed autosave says so
  }
}

/** 1.7.6: storage errors (e.g. the device is full) are shown instead of disappearing as an unhandled rejection */
export function saveFailed(e) {
  console.warn('save failed', e);
  const full = /quota|space|full|QuotaExceeded/i.test(`${e?.name || ''} ${e?.message || ''}`);
  app.emit('savefailed', { full, message: full ? "Couldn't save: storage full — free up space on this device (delete old projects or recordings)" : `Couldn't save: ${e?.message || 'storage error'}` });
}

export async function saveProject({ quiet = false } = {}) {
  if (!app.project) return;
  clearTimeout(app._saveTimer);
  const p = app.project, edits = app._edits || 0;
  const snap = structuredClone(p); // what is saved = the state at the moment of saving, even if edits continue meanwhile
  await store.saveProject(snap);
  p.updated = snap.updated;
  try { await store.addVersion(snap, quiet ? 'auto' : 'manual'); } catch (e) { console.warn('version snapshot failed', e); }
  // 1.7.6: only clean when nothing changed during the save; otherwise stay dirty and re-take the recovery snapshot
  // (saving cleared it) so the newer edit can't be lost
  if (app.project === p && (app._edits || 0) === edits) app.dirty = false;
  else if (app.project === p) scheduleSnapshot();
  if (!quiet) markSavedPoint();
  app.emit('saved', { quiet });
}

/* 1.7.5 "Save changes before leaving Studio?" — LumaLab still autosaves every edit on the device (nothing is ever lost),
   and the studio remembers the project as it was when it was opened or last saved with Save, so leaving can offer
   Save / Discard (back to that point) / Cancel like the reference app. */
const projSig = p => { try { return JSON.stringify({ ...p, updated: 0, cloud: 0, version: 0, saved: 0, details: p.details ? { ...p.details, savedAt: 0 } : p.details }); } catch { return ''; } };
export function markSavedPoint() { if (!app.project) return; app._savedSnap = structuredClone(app.project); app._savedSig = projSig(app.project); }
export const hasUnsavedEdits = () => !!app.project && !!app._savedSig && projSig(app.project) !== app._savedSig;
export async function discardToSavedPoint() {
  if (!app._savedSnap) return false;
  const p = structuredClone(app._savedSnap); clearTimeout(app._saveTimer);
  app.project = p; app.history.reset(); app.dirty = false; engine.setProject(p); await store.saveProject(p); markSavedPoint(); app.emit('change');
  return true;
}

export async function openProject(p) {
  if (app.project && app.dirty) await saveProject({ quiet: true });
  await engine.init(engineOpts());
  separateTune(p); // 1.7.6: AutoPitch saved as an effect (1.7.5 and older) becomes the track's Tune
  app.project = p; app.history.reset(); app.dirty = false; markSavedPoint();
  app.readOnly = false; app.canEditTrack = () => true; app.canEditProject = true; // set again by the collaboration strip for shared projects
  try { const r = JSON.parse(localStorage.getItem('lumalab.recent') || '[]').filter(x => x.id !== p.id); r.unshift({ id: p.id, at: Date.now() }); localStorage.setItem('lumalab.recent', JSON.stringify(r.slice(0, 20))); } catch { }
  app.selectedTrack = p.tracks[0]?.id || null; app.selectedClip = null;
  engine.smoothFx = app.settings.smoothFx !== false; // 1.7.4
  engine.setProject(p);
  localStorage.setItem('lumalab.last', p.id);
  app.emit('project');
}

export async function newProject(name) {
  const p = createProject(name || `Session ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
  await store.saveProject(p);
  await openProject(p);
  store.persist();
  if (globalThis.window?.LUMALAB_CONFIG?.SUPABASE_URL || globalThis.window?.LUMALAB_TEST_CLOUD) import('./sync.js').then(m => m.syncNewProject(p.id)).catch(e => console.warn('sync', e)); // 1.8.3: a new project is in the cloud at once when signed in
  return p;
}

/** 1.8.2: live monitoring runs through AutoPitch / a vocal style or several effects (heavy work in the audio thread) */
export function heavyMonitor(s = app.settings, p = app.project) {
  if ((s.monitorMode || 'fx') !== 'fx' || !p) return false;
  const t = p.tracks?.find(x => x.id === app.selectedTrack) || p.tracks?.find(x => x.type === 'audio');
  return !!t && (!!t.tune?.enabled || (t.fx || []).filter(f => f.enabled).length >= 3);
}

export function engineOpts() {
  const s = app.settings;
  return { latencyHint: resolveLatencyHint(s, { btOutput: bt.output && bt.source === 'native', native: !!globalThis.Capacitor?.isNativePlatform?.(), heavyMonitor: heavyMonitor(s), glitchy: isGlitchy() }), sampleRate: s.sampleRate === 'auto' ? undefined : s.sampleRate === 'mic' ? (s.micRate || undefined) : Number(s.sampleRate) || undefined, outputDeviceId: s.outputDeviceId };
}

export { uid };

/** restore a saved version of the open (or another) project; the current state is kept as a version first */
export async function restoreVersion(vid, { asCopy = false } = {}) {
  const v = await store.getVersion(vid); if (!v) throw new Error('Version not found');
  const p = structuredClone(v.project);
  if (asCopy) { p.id = uid('prj'); p.name = `${v.name} (${new Date(v.time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })})`; p.created = Date.now(); await store.saveProject(p); return p; }
  const cur = app.project?.id === p.id ? app.project : await store.getProject(p.id);
  if (cur) await store.addVersion(cur, 'before restore');
  await store.saveProject(p);
  if (app.project?.id === p.id) { app.dirty = false; await openProject(p); }
  return p;
}
