import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, createTrack, addAudioClip, addPatternClip, splitClip, trimClip, moveClip, duplicateClip, deleteClip, duplicateTrack, moveTrack, deleteTrack, projectDuration, audibleTrackIds, refreshPatternClips, History } from '../src/js/model/project.js';
import { drumEvents, defaultBeat, metronomeTicks, snapTime, noteEvents, secPerBar } from '../src/js/dsp/music.js';
import { EFFECTS, defaultParams, CHAIN_PRESETS, AUTOTUNE_PRESETS, chainFromPreset, STYLE_GROUPS, styleChain, findStyle, HARMONY_VOICES } from '../src/js/model/effects-def.js';

const setup = () => { const p = createProject('T'); const t = createTrack(p, 'audio'); const c = addAudioClip(p, t.id, 'a1', 1, 4); return { p, t, c }; };

test('split creates two contiguous clips with correct offsets', () => {
  const { p, c } = setup();
  const r = splitClip(p, c.id, 2.5);
  assert.equal(c.duration, 1.5); assert.equal(r.start, 2.5); assert.equal(r.offset, 1.5); assert.equal(r.duration, 2.5);
  assert.equal(splitClip(p, c.id, 0.5), null);
  assert.equal(p.clips.length, 2);
});

test('trim respects the source boundaries', () => {
  const { p, c } = setup();
  trimClip(p, c.id, 'left', 2); assert.equal(c.start, 2); assert.equal(c.offset, 1); assert.equal(c.duration, 3);
  trimClip(p, c.id, 'left', -5); assert.equal(c.start, 1); assert.equal(c.offset, 0);
  trimClip(p, c.id, 'right', 100); assert.equal(c.duration, 4);
  trimClip(p, c.id, 'right', 3); assert.equal(c.duration, 2);
});

test('move, duplicate, delete, duration', () => {
  const { p, c } = setup();
  moveClip(p, c.id, -3); assert.equal(c.start, 0);
  const d = duplicateClip(p, c.id); assert.equal(d.start, 4); assert.equal(projectDuration(p), 8);
  assert.ok(deleteClip(p, d.id)); assert.equal(p.clips.length, 1);
});

test('clips only move to compatible tracks', () => {
  const { p, c } = setup(); const drums = createTrack(p, 'drums'); const a2 = createTrack(p, 'audio');
  moveClip(p, c.id, 1, drums.id); assert.notEqual(c.trackId, drums.id);
  moveClip(p, c.id, 1, a2.id); assert.equal(c.trackId, a2.id);
});

test('track duplicate/move/delete and mute/solo', () => {
  const { p, t } = setup(); const t2 = createTrack(p, 'drums'); addPatternClip(p, t2.id, 'drums', 0);
  const dup = duplicateTrack(p, t.id); assert.equal(p.tracks[1].id, dup.id); assert.equal(p.clips.length, 3);
  assert.ok(moveTrack(p, t2.id, -1)); assert.equal(p.tracks[1].id, t2.id);
  t2.solo = true; assert.deepEqual([...audibleTrackIds(p)], [t2.id]);
  t2.solo = false; t.mute = true; assert.equal(audibleTrackIds(p).has(t.id), false);
  deleteTrack(p, t2.id); assert.equal(p.clips.some(c => c.trackId === t2.id), false);
});

test('pattern clips follow tempo changes', () => {
  const p = createProject(); const d = createTrack(p, 'drums'); const c = addPatternClip(p, d.id, 'drums', 2.4);
  assert.ok(Math.abs(c.duration - secPerBar(100)) < 1e-9);
  p.bpm = 120; refreshPatternClips(p, 100);
  assert.ok(Math.abs(c.duration - 2) < 1e-9); assert.ok(Math.abs(c.start - 2) < 1e-9);
});

test('history undo/redo', () => {
  const h = new History(); let s = { v: 1 };
  h.push(s); s = { v: 2 }; h.push(s); s = { v: 3 };
  s = h.undo(s).state; assert.equal(s.v, 2);
  s = h.undo(s).state; assert.equal(s.v, 1); assert.equal(h.undo(s), null);
  s = h.redo(s).state; assert.equal(s.v, 2);
  h.push(s); assert.equal(h.canRedo, false);
});

test('drum events, swing, metronome ticks, snapping, notes', () => {
  const ev = drumEvents(defaultBeat(), 120);
  assert.equal(ev[0].time, 0); assert.ok(ev.some(e => e.row === 'snare' && Math.abs(e.time - 0.5) < 1e-9));
  const sw = { ...defaultBeat(), swing: 1 }; sw.rows.chh[1] = 1;
  assert.ok(drumEvents(sw, 120).some(e => e.row === 'chh' && Math.abs(e.time - (0.125 + 0.0625)) < 1e-9));
  const t = metronomeTicks(0, 2, 120, 4); assert.equal(t.length, 4); assert.equal(t[0].accent, true); assert.equal(t[1].accent, false);
  const t34 = metronomeTicks(0, 3, 60, 3); assert.deepEqual(t34.map(x => x.accent), [true, false, false]);
  assert.equal(snapTime(0.26, 120, 4), 0.25);
  const ne = noteEvents({ steps: 16, notes: [{ step: 4, len: 2, midi: 60 }] }, 120); assert.equal(ne[0].time, 0.5); assert.equal(ne[0].dur, 0.25);
});

test('effect catalogue: defaults within ranges, presets reference real effects', () => {
  const required = ['reverb', 'delay', 'chorus', 'flanger', 'phaser', 'distortion', 'saturation', 'compressor', 'eq3', 'deesser', 'gate', 'highpass', 'lowpass', 'widener', 'pitch', 'autotune'];
  for (const r of required) assert.ok(EFFECTS[r], r);
  for (const [type, def] of Object.entries(EFFECTS)) for (const [k, p] of Object.entries(def.params)) {
    if (p.type === 'choice') assert.ok(p.options.some(o => o[0] === p.def), `${type}.${k}`);
    else if (p.type === 'track') assert.equal(p.def, '', `${type}.${k}`); // 1.6.5: sidechain key track (chosen per project)
    else assert.ok(p.def >= p.min && p.def <= p.max, `${type}.${k}`);
  }
  for (const [name, chain] of Object.entries(CHAIN_PRESETS)) for (const [t, params] of chain) {
    assert.ok(EFFECTS[t], `${name}: ${t}`);
    for (const k of Object.keys(params)) assert.ok(k in EFFECTS[t].params, `${name}: ${t}.${k}`);
  }
  for (const p of Object.values(AUTOTUNE_PRESETS)) for (const k of Object.keys(p)) assert.ok(k in EFFECTS.autotune.params, k);
  assert.equal(chainFromPreset('Modern Pop')[1].type, 'autotune');
  assert.equal(defaultParams('reverb').mix, 0.25);
});

test('v1.2 vocal styles: real effects, params in range, intensity scales the amount', () => {
  for (const g of STYLE_GROUPS) for (const st of g.styles) for (const [t, p] of st.chain) {
    assert.ok(EFFECTS[t], `${st.name}: ${t}`);
    for (const [k, v] of Object.entries(p)) { const d = EFFECTS[t].params[k]; assert.ok(d, `${st.name} ${t}.${k}`); if (!d.options) assert.ok(v >= d.min && v <= d.max, `${st.name} ${t}.${k}=${v}`); }
  }
  const big = findStyle('Big Harmony');
  const full = styleChain(big, 1, { key: 2, scale: 'minor' }), half = styleChain(big, 0.5, { key: 2, scale: 'minor' }), off = styleChain(big, 0, {});
  const at = c => c.find(f => f.type === 'autotune'), hm = c => c.find(f => f.type === 'harmony');
  assert.equal(at(full).params.strength, 0.9); assert.equal(at(half).params.strength, 0.45);
  assert.equal(hm(half).params.blend, 0.5); assert.equal(hm(full).params.key, 2); assert.equal(hm(full).params.scale, 'minor');
  assert.ok(off.every(f => !f.enabled || !['autotune', 'harmony', 'reverb'].includes(f.type)));
  assert.equal(HARMONY_VOICES.length, 8); assert.ok(HARMONY_VOICES.every(([k]) => EFFECTS.harmony.params[k]));
});

import { automationValue } from '../src/js/audio/graph.js';
test('v1.6 automation lanes: linear between points, held at the ends, default when empty', () => {
  const pts = [[1, 0.2], [3, 1.0]];
  assert.equal(automationValue([], 2, 0.8), 0.8);
  assert.equal(automationValue(pts, 0, 0.8), 0.2);
  assert.ok(Math.abs(automationValue(pts, 2, 0.8) - 0.6) < 1e-9);
  assert.equal(automationValue(pts, 9, 0.8), 1.0);
});
