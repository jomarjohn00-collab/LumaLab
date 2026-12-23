// Project model + pure edit operations (clips, tracks) + undo/redo history. No DOM, no Web Audio: unit-tested in Node.
import { secPerBar, drumPatternLength, notePatternLength, defaultBeat, emptyNotePattern } from '../dsp/music.js';

export const TRACK_COLORS = ['#ff4d5e', '#2bd98f', '#22c3e6', '#ffc23d', '#b45cff', '#ff7a3d', '#3d8bff', '#ff5cc8', '#9be15d', '#e0e0e0'];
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

export function createTrack(project, type = 'audio', name) {
  const n = project.tracks.length;
  const t = {
    id: uid('trk'), type, name: name || `${TRACK_TYPES[type]?.label.split(' ')[0] || 'Track'} ${n + 1}`,
    color: TRACK_COLORS[n % TRACK_COLORS.length], volume: 0.8, pan: 0, mute: false, solo: false, fx: [], fxPreset: '',
    instrument: type === 'bass' ? 'sub' : type === 'synth' ? 'lead' : undefined,
  };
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
export function trimClip(project, clipId, edge, time, minLen = 0.05) {
  const c = getClip(project, clipId); if (!c) return null;
  const srcLen = sourceLength(project, c);
  if (edge === 'left') {
    const end = c.start + c.duration;
    let newStart = Math.min(time, end - minLen);
    newStart = Math.max(newStart, c.start - c.offset, 0);
    const delta = newStart - c.start;
    c.offset += delta; c.start = newStart; c.duration = end - newStart;
  } else {
    let newEnd = Math.max(time, c.start + minLen);
    newEnd = Math.min(newEnd, c.start + (srcLen - c.offset));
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
  c.duration = leftLen;
  project.clips.push(right);
  return right;
}

export function duplicateClip(project, clipId) {
  const c = getClip(project, clipId); if (!c) return null;
  const d = { ...structuredClone(c), id: uid('clp'), start: c.start + c.duration };
  project.clips.push(d); return d;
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
export const audioIdsOf = project => [...new Set(project.clips.filter(c => c.kind === 'audio').map(c => c.audioId))];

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
