// Project model + pure edit operations (clips, tracks) + undo/redo history. No DOM, no Web Audio: unit-tested in Node.
import { secPerBar, drumPatternLength, notePatternLength, defaultBeat, emptyNotePattern } from '../dsp/music.js';

// 1.7.0: purple, pink, cyan first so neighbouring tracks are clearly different
export const TRACK_COLORS = ['#a35bff', '#ff3d8b', '#22d3ee', '#ffc23d', '#2bd98f', '#ff7a3d', '#3d8bff', '#ff4d5e', '#9be15d', '#e0e0e0'];
let counter = 0;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const TRACK_TYPES = {
  audio: { label: 'Voice / Audio', icon: 'mic' },
  drums: { label: 'Drum Machine', icon: 'drums' },
  synth: { label: 'Synth', icon: 'keys' },
  bass: { label: 'Bass', icon: 'bass' },
};

export function createProject(name = 'Untitled project') {
  const now = Date.now();
  return {
    id: uid('prj'), version: 1, name, folder: '', created: now, updated: now,
    bpm: 100, beatsPerBar: 4, beatUnit: 4, key: 0, scale: 'major',
    tracks: [], clips: [],
    master: { volume: 1, fx: [] },
    mastering: { enabled: false, preset: 'Universal', intensity: 50, targetLufs: -14, ceilingDb: -1 },
  };
}

// 1.5.0: tracks remember who created them (Supabase user id) when someone is signed in, so a "Contributor" on a shared
// project can be limited to their own tracks. Local-only projects never set it.
let trackAuthor = null;
export const setTrackAuthor = id => { trackAuthor = id || null; };

/** 1.7.2 studio look: vocals/audio lavender, beats teal, keys lilac, bass amber — a shade no other track uses yet */
// 1.7.8 studio palette: main vocal teal, layers violet, ad-libs lime; beats amber
export const TYPE_COLORS = { audio: ['#2dd4bf', '#7c6cff', '#a3e635', '#5eead4', '#a59bff', '#bef264'], drums: ['#f5a524', '#fbbf24', '#f59e0b', '#fcd34d'], synth: ['#d39bff', '#ff9bd6', '#c88bff', '#e7a6ff'], bass: ['#ffb86b', '#ffd36b', '#ff9b7a'] };
export function typeColor(project, type) {
  const used = new Set((project?.tracks || []).map(t => t.color));
  return [...(TYPE_COLORS[type] || TYPE_COLORS.audio), ...TRACK_COLORS].find(c => !used.has(c)) || null;
}
export function createTrack(project, type = 'audio', name) {
  const n = project.tracks.length;
  const t = {
    id: uid('trk'), type, name: name || `${TRACK_TYPES[type]?.label.split(' ')[0] || 'Track'} ${n + 1}`,
    color: typeColor(project, type) || TRACK_COLORS[n % TRACK_COLORS.length], volume: 0.8, pan: 0, mute: false, solo: false, fx: [], fxPreset: '',
    instrument: type === 'bass' ? 'sub' : type === 'synth' ? 'lead' : undefined,
  };
  // 1.7.8: every new track starts with Tune in Classic (switched off until the AutoPitch dot / Tune panel turns it on)
  t.tune = { enabled: false, mode: 'classic', style: null, strength: 0.85, amount: 0.7, key: Number(project.key) || 0, scale: project.scale && project.scale !== 'chromatic' ? project.scale : 'major', mask: null, detune: 0, range: 'auto' };
  if (trackAuthor) t.createdBy = trackAuthor;
  project.tracks.push(t);
  return t;
}

/** clip length in seconds (pattern clips follow the project tempo) */
export function sourceLength(project, clip, audioDurations = {}) {
  if (clip.kind === 'drums') return drumPatternLength(clip.pattern, project.bpm);
  if (clip.kind === 'notes') return notePatternLength(clip.pattern, project.bpm);
  return audioDurations[clip.audioId] ?? clip.sourceDuration ?? clip.duration;
}

export function addAudioClip(project, trackId, audioId, start, sourceDuration, name = 'Audio') {
  const c = { id: uid('clp'), trackId, kind: 'audio', audioId, name, start, offset: 0, duration: sourceDuration, sourceDuration, gain: 1 };
  project.clips.push(c); return c;
}

export function addPatternClip(project, trackId, kind, start, pattern) {
  const pat = pattern || (kind === 'drums' ? defaultBeat() : emptyNotePattern(2, project.tracks.find(t => t.id === trackId)?.instrument || 'lead'));
  const c = { id: uid('clp'), trackId, kind, name: kind === 'drums' ? 'Beat' : 'Notes', start, offset: 0, pattern: pat, gain: 1 };
  c.duration = sourceLength(project, c);
  project.clips.push(c); return c;
}

/** recompute pattern-clip durations after a tempo change, keeping trims proportional */
export function refreshPatternClips(project, oldBpm) {
  for (const c of project.clips) {
    if (c.kind === 'audio') continue;
    const k = oldBpm / project.bpm;
    c.start *= k; c.offset *= k; c.duration *= k;
  }
}

export const getClip = (p, id) => p.clips.find(c => c.id === id);

export function moveClip(project, clipId, newStart, newTrackId) {
  const c = getClip(project, clipId); if (!c) return null;
  c.start = Math.max(0, newStart);
  if (newTrackId) {
    const tt = project.tracks.find(t => t.id === newTrackId);
    const compatible = tt && ((c.kind === 'audio' && tt.type === 'audio') || (c.kind === 'drums' && tt.type === 'drums') || (c.kind === 'notes' && (tt.type === 'synth' || tt.type === 'bass')));
    if (compatible) c.trackId = newTrackId;
  }
  return c;
}

/** trim the left or right edge to an absolute timeline time */
/** trim one edge to `time`; 1.8.5: the clip's fades are clamped to half its new length */
export function trimClip(project, clipId, edge, time, minLen = 0.05) { return clampClipFades(trimClipEdge(project, clipId, edge, time, minLen)); }
function trimClipEdge(project, clipId, edge, time, minLen = 0.05) {
  const c = getClip(project, clipId); if (!c) return null;
  const srcLen = sourceLength(project, c);
  if (edge === 'left' && c.loopLen) {
    // looped clip: the left edge trims the loop's start (keeps the loop length in step with the new content)
    const end = c.start + c.duration, first = c.start + c.loopLen;
    let newStart = Math.max(Math.min(time, first - minLen), c.start - c.offset, 0);
    const delta = newStart - c.start; c.offset += delta; c.loopLen -= delta; c.start = newStart; c.duration = end - newStart;
    return c;
  }
  if (edge === 'left') {
    const end = c.start + c.duration;
    let newStart = Math.min(time, end - minLen);
    newStart = Math.max(newStart, c.start - c.offset, 0);
    const delta = newStart - c.start;
    c.offset += delta; c.start = newStart; c.duration = end - newStart;
  } else {
    let newEnd = Math.max(time, c.start + minLen);
    // 1.6.6 looped clip: the right edge can be dragged out to repeat the loop (up to 64 repeats)
    newEnd = Math.min(newEnd, c.start + (c.loopLen ? c.loopLen * 64 : srcLen - c.offset));
    c.duration = newEnd - c.start;
  }
  return c;
}

/** split at an absolute timeline time; returns the new right-hand clip (or null if outside) */
export function splitClip(project, clipId, time) {
  const c = getClip(project, clipId); if (!c) return null;
  if (time <= c.start + 0.01 || time >= c.start + c.duration - 0.01) return null;
  const leftLen = time - c.start;
  const right = { ...structuredClone(c), id: uid('clp'), start: time, offset: c.offset + leftLen, duration: c.duration - leftLen };
  if (c.loopLen) { right.offset = c.offset; right.loopPhase = ((c.loopPhase || 0) + leftLen) % c.loopLen; } // looped clip: same loop, later phase
  if (c.fadeOut) { right.fadeOut = Math.min(c.fadeOut, right.duration); c.fadeOut = 0; } if (c.fadeIn) { right.fadeIn = 0; c.fadeIn = Math.min(c.fadeIn, leftLen); }
  c.duration = leftLen; clampClipFades(c); clampClipFades(right);
  project.clips.push(right);
  return right;
}

export function duplicateClip(project, clipId) {
  const c = getClip(project, clipId); if (!c) return null;
  const d = { ...structuredClone(c), id: uid('clp'), start: c.start + c.duration };
  project.clips.push(d); return d;
}

/* ---------- 1.6.6 clip tools (clip menu) — pure, undoable through commit() ---------- */
export const MAX_FADE = 30;
/** 1.8.5: the longest fade a clip of `duration` s takes — half the clip (so fade in and fade out never overlap) */
export const maxFade = duration => Math.max(0, (+duration || 0) / 2);
/** 1.8.5: keep a clip's fades inside 0 … half its length (after trim, split, processing, or an old project) */
export function clampClipFades(c) {
  if (!c) return c; const m = maxFade(c.duration);
  if (c.fadeIn) c.fadeIn = Math.max(0, Math.min(+c.fadeIn || 0, m));
  if (c.fadeOut) c.fadeOut = Math.max(0, Math.min(+c.fadeOut || 0, m));
  return c;
}
/** fade in / out in seconds (non-destructive clip fields); 1.8.5: each one 0 … half the clip length */
export function setClipFades(project, clipId, { fadeIn, fadeOut, fadeInShape, fadeOutShape } = {}) {
  const c = getClip(project, clipId); if (!c) return null;
  const m = maxFade(c.duration);
  if (fadeIn != null) c.fadeIn = Math.max(0, Math.min(m, +fadeIn || 0));
  if (fadeOut != null) c.fadeOut = Math.max(0, Math.min(m, +fadeOut || 0));
  if (fadeInShape) c.fadeInShape = fadeInShape; if (fadeOutShape) c.fadeOutShape = fadeOutShape;
  return c;
}
/** Shift: move the clip on the timeline by `dt` seconds (never before 0) */
export function nudgeClip(project, clipId, dt) { const c = getClip(project, clipId); if (!c) return null; c.start = Math.max(0, c.start + dt); return c; }
/** Shift (slip): move the audio inside the clip by `dt` seconds; the clip keeps its place and length */
export function slipClip(project, clipId, dt, audioDurations = {}) {
  const c = getClip(project, clipId); if (!c) return null;
  const src = c.loopLen ? c.offset + c.loopLen : sourceLength(project, c, audioDurations), room = src - (c.loopLen || c.duration);
  c.offset = Math.max(0, Math.min(Math.max(0, room), c.offset - dt));
  return c;
}
/** Loop / repeat: turn the clip into a loop of its current content (shown twice), or back into a single pass */
export function toggleClipLoop(project, clipId) {
  const c = getClip(project, clipId); if (!c) return null;
  if (c.loopLen) { c.duration = Math.min(c.duration, c.loopLen); delete c.loopLen; }
  else { c.loopLen = c.duration; c.duration = c.loopLen * 2; }
  return c;
}
/** point a clip at processed audio (reverse / transpose / time-stretch / denoise output of exactly its region) */
export function replaceClipAudio(project, clipId, audioId, seconds, suffix = '') {
  const c = getClip(project, clipId); if (!c) return null;
  c.audioId = audioId; c.offset = 0; c.duration = seconds; c.sourceDuration = seconds; delete c.loopLen;
  if (suffix && !(c.name || '').endsWith(suffix)) c.name = `${c.name || 'Audio'} ${suffix}`.trim();
  setClipFades(project, clipId, { fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0 });
  return c;
}

export function deleteClip(project, clipId) {
  const i = project.clips.findIndex(c => c.id === clipId);
  if (i >= 0) project.clips.splice(i, 1);
  return i >= 0;
}

export function duplicateTrack(project, trackId) {
  const i = project.tracks.findIndex(t => t.id === trackId); if (i < 0) return null;
  const t = { ...structuredClone(project.tracks[i]), id: uid('trk'), name: project.tracks[i].name + ' copy', solo: false };
  t.fx = t.fx.map(f => ({ ...f, id: uid('fx') }));
  if (trackAuthor) t.createdBy = trackAuthor; else delete t.createdBy;
  project.tracks.splice(i + 1, 0, t);
  for (const c of project.clips.filter(c => c.trackId === trackId)) project.clips.push({ ...structuredClone(c), id: uid('clp'), trackId: t.id });
  return t;
}

export function moveTrack(project, trackId, dir) {
  const i = project.tracks.findIndex(t => t.id === trackId), j = i + dir;
  if (i < 0 || j < 0 || j >= project.tracks.length) return false;
  const [t] = project.tracks.splice(i, 1); project.tracks.splice(j, 0, t); return true;
}

export function deleteTrack(project, trackId) {
  project.tracks = project.tracks.filter(t => t.id !== trackId);
  project.clips = project.clips.filter(c => c.trackId !== trackId);
}

export function projectDuration(project) {
  let end = 0; for (const c of project.clips) end = Math.max(end, c.start + c.duration);
  return end;
}

/** audible tracks after mute/solo */
export function audibleTrackIds(project) {
  const anySolo = project.tracks.some(t => t.solo);
  return new Set(project.tracks.filter(t => !t.mute && (!anySolo || t.solo)).map(t => t.id));
}

export const barsOf = (project, seconds) => seconds / secPerBar(project.bpm, project.beatsPerBar, project.beatUnit);

/** audio ids referenced by a project */
export const audioIdsOf = project => [...new Set([...project.clips.filter(c => c.kind === 'audio').map(c => c.audioId), ...project.tracks.filter(t => t.frozen?.audioId).map(t => t.frozen.audioId)])];

/* ---------- 1.6.6 freeze ---------- */
/** a track can be frozen when it has clips; frozen tracks keep volume/pan/mute/solo/automation live */
export const canFreeze = (project, trackId) => project.clips.some(c => c.trackId === trackId);
/** freeze a track onto a rendered audio asset (clips + FX baked in) */
export function freezeTrack(project, trackId, audioId, info = {}) {
  const t = project.tracks.find(x => x.id === trackId); if (!t) return null;
  t.frozen = { audioId, at: Date.now(), ...info }; return t;
}
export function unfreezeTrack(project, trackId) { const t = project.tracks.find(x => x.id === trackId); if (t) t.frozen = null; return t; }
/**
 * Freeze & flatten: the track's clips are replaced by ONE audio clip of the rendered audio (leading silence trimmed)
 * and its FX are cleared (they are in the audio now). Undo restores everything.
 */
export function flattenTrack(project, trackId, audioId, renderedSeconds, firstSoundSec = 0, name) {
  const t = project.tracks.find(x => x.id === trackId); if (!t || t.type !== 'audio') return null;
  project.clips = project.clips.filter(c => c.trackId !== trackId);
  const start = Math.max(0, Math.min(firstSoundSec, renderedSeconds - 0.05));
  const c = { id: uid('clp'), trackId, kind: 'audio', audioId, name: name || `${t.name} (flattened)`, start, offset: start, duration: renderedSeconds - start, sourceDuration: renderedSeconds, gain: 1 };
  project.clips.push(c);
  t.fx = []; t.fxPreset = ''; t.style = null; t.fxBlend = 1; t.frozen = null;
  return c;
}

/** Snapshot-based undo/redo (projects are small JSON; audio lives in IndexedDB and is immutable). */
export class History {
  constructor(limit = 100) { this.limit = limit; this.undoStack = []; this.redoStack = []; }
  reset() { this.undoStack = []; this.redoStack = []; }
  /** call BEFORE mutating with the current state */
  push(state, label = '') {
    this.undoStack.push({ s: JSON.stringify(state), label });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  /** 1.6.9: forget the last snapshot (an edit that was cancelled before it changed anything, e.g. a pinch landing on a clip drag) */
  discardLast(label) { const e = this.undoStack[this.undoStack.length - 1]; if (e && (!label || e.label === label)) this.undoStack.pop(); }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  undo(current) {
    const e = this.undoStack.pop(); if (!e) return null;
    this.redoStack.push({ s: JSON.stringify(current), label: e.label });
    return { state: JSON.parse(e.s), label: e.label };
  }
  redo(current) {
    const e = this.redoStack.pop(); if (!e) return null;
    this.undoStack.push({ s: JSON.stringify(current), label: e.label });
    return { state: JSON.parse(e.s), label: e.label };
  }
}
