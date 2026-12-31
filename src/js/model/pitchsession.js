// 1.7.8 Edit pitch session: the per-note edits of one clip with their own undo / redo (pure, unit-tested).
// edits = { [noteId]: { shift (semitones), flatten (0..1) } }. Nothing here touches audio or the project: the editor
// renders a new take from the clip's ORIGINAL audio with these edits when the user taps Apply.
import { normEdit, isNeutral, centreShift } from '../dsp/pitchedit.js';
import { SCALES, tunerScale } from '../dsp/scales.js';

export const SNAP_MODES = [['scale', 'Scale'], ['semi', 'Semitone'], ['free', 'Free']];

export function createSession(notes, edits = {}) {
  const e = {}; for (const n of notes) if (edits[n.id] && !isNeutral(edits[n.id])) e[n.id] = normEdit(edits[n.id]);
  return { notes, edits: e, undo: [], redo: [] };
}
const snap = s => JSON.stringify(s.edits);
/** run fn(edits) as one undo step; returns true when something changed */
export function change(s, fn) {
  const before = snap(s); fn(s.edits);
  for (const k of Object.keys(s.edits)) { s.edits[k] = normEdit(s.edits[k]); if (isNeutral(s.edits[k])) delete s.edits[k]; }
  if (snap(s) === before) return false;
  s.undo.push(before); if (s.undo.length > 200) s.undo.shift(); s.redo = [];
  return true;
}
export function undo(s) { if (!s.undo.length) return false; s.redo.push(snap(s)); s.edits = JSON.parse(s.undo.pop()); return true; }
export function redo(s) { if (!s.redo.length) return false; s.undo.push(snap(s)); s.edits = JSON.parse(s.redo.pop()); return true; }
export const editOf = (s, id) => normEdit(s.edits[id]);
export const noteById = (s, id) => s.notes.find(n => n.id === id) || null;
/** where the note's centre sits now (detected median + shift) */
export const placedMidi = (s, n) => n.midi + editOf(s, n.id).shift;

/** the shift that puts a dragged note's centre at `midi` under the snap mode */
export function snappedShift(n, midi, mode = 'semi', key = 0, scale = 'major') {
  if (mode === 'free') return Math.round((midi - n.midi) * 100) / 100; // cents
  if (mode === 'scale') { const iv = SCALES[tunerScale(scale)] || SCALES.chromatic, pcs = new Set(iv.map(i => (i + key) % 12)); let best = Math.round(midi), bd = Infinity; for (let m = Math.floor(midi) - 6; m <= Math.ceil(midi) + 6; m++) { if (!pcs.has(((m % 12) + 12) % 12)) continue; const d = Math.abs(m - midi); if (d < bd) { bd = d; best = m; } } return best - n.midi; }
  return Math.round(midi) - n.midi;
}
export function setShift(s, id, shift) { return change(s, e => { e[id] = { ...normEdit(e[id]), shift }; }); }
export function nudge(s, id, semis) { const n = noteById(s, id); if (!n) return false; const target = Math.round(placedMidi(s, n)) + semis; return setShift(s, id, target - n.midi); }
/** Centre: the note's middle lands exactly on the nearest note (of the key's scale when one is set) */
export function centre(s, id, key = 0, scale = 'chromatic') { const n = noteById(s, id); if (!n) return false; return setShift(s, id, editOf(s, id).shift + centreShift(placedMidi(s, n), key, scale)); }
export function setFlatten(s, id, v) { return change(s, e => { e[id] = { ...normEdit(e[id]), flatten: v }; }); }
export function resetNote(s, id) { return change(s, e => { delete e[id]; }); }
export function resetAll(s) { return change(s, e => { for (const k of Object.keys(e)) delete e[k]; }); }
/** Centre every note at once (the "Centre all" button) */
export function centreAll(s, key = 0, scale = 'chromatic') { return change(s, e => { for (const n of s.notes) { const cur = normEdit(e[n.id]); e[n.id] = { ...cur, shift: cur.shift + centreShift(n.midi + cur.shift, key, scale) }; } }); }
export const editedCount = s => Object.keys(s.edits).length;
