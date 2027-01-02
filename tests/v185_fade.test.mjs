// 1.8.5 clip fades: gain function, the envelope scheduleClips programs (live, freeze, mix and mastering export all use it),
// model rules (0 … half the clip, split / trim clamp, duplicate, undo/redo, saved with the project).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fadeCurve, fadeGainAt, clipEnvelope, applyClipEnvelope, clipGainPoints, FADE_CURVES, FADE_SHAPES } from '../src/js/audio/graph.js';
import * as P from '../src/js/model/project.js';

const clip = o => ({ id: 'c', trackId: 't', kind: 'audio', audioId: 'a', start: 2, offset: 0, duration: 4, gain: 1, ...o });

test('fade curves: 0 → 1, monotonic; smooth is equal-power; exponential is linear in dB', () => {
  for (const [s] of [...FADE_CURVES, ...FADE_SHAPES]) {
    assert.equal(fadeCurve(0, s), 0); assert.ok(Math.abs(fadeCurve(1, s) - 1) < 1e-9, s);
    let p = -1; for (let u = 0; u <= 1.0001; u += 0.01) { const v = fadeCurve(u, s); assert.ok(v >= p - 1e-12, s); p = v; }
  }
  assert.deepEqual(FADE_CURVES.map(c => c[0]), ['linear', 'fast', 'exp', 'smooth']);
  // equal-power: fade-in² + fade-out² = 1 across a crossfade
  for (let u = 0; u <= 1; u += 0.1) assert.ok(Math.abs(fadeCurve(u, 'fast') ** 2 + fadeCurve(1 - u, 'fast') ** 2 - 1) < 1e-9);
  const dB = u => 20 * Math.log10(fadeCurve(u, 'exp') + 1e-3 * (1 - fadeCurve(u, 'exp')) / 1);
  assert.ok(Math.abs(20 * Math.log10(fadeCurve(0.5, 'exp') * 0.999 + 1e-3) - -30) < 0.01, 'half-way is −30 dB of 60');
  assert.ok(dB(0.75) > dB(0.5));
});

test('fadeGainAt: 0 at the clip edges, 1 in the middle, follows the curve inside the fade', () => {
  const c = clip({ fadeIn: 1, fadeOut: 0.5, fadeInShape: 'fast', fadeOutShape: 'linear' });
  assert.equal(fadeGainAt(c, 2), 0); assert.equal(fadeGainAt(c, 6), 0); assert.equal(fadeGainAt(c, 4), 1);
  assert.ok(Math.abs(fadeGainAt(c, 2.5) - Math.sin(Math.PI / 4)) < 1e-12);
  assert.ok(Math.abs(fadeGainAt(c, 5.75) - 0.5) < 1e-12);
  assert.equal(fadeGainAt(clip({}), 4), 1);
});

test('render: first / last samples ≈ 0, middle unchanged, fade shape matches the curve (both rates)', () => {
  for (const sr of [44100, 48000]) for (const shape of ['linear', 'fast', 'exp', 'smooth']) {
    const c = clip({ fadeIn: 0.5, fadeOut: 1, fadeInShape: shape, fadeOutShape: shape, gain: 0.8 });
    const n = Math.round(c.duration * sr), chans = [new Float32Array(n).fill(0.5), new Float32Array(n).fill(-0.5)];
    applyClipEnvelope(chans, c, sr);
    for (const ch of chans) {
      assert.ok(Math.abs(ch[0]) < 1e-6 && Math.abs(ch[n - 1]) < 1e-3, `${shape} @${sr}: edges silent`);
      assert.ok(Math.abs(Math.abs(ch[Math.round(2 * sr)]) - 0.4) < 1e-6, `${shape} @${sr}: middle = clip gain only`);
    }
    const env = clipEnvelope(c, sr), i = Math.round(0.25 * sr); // halfway into the fade in
    assert.ok(Math.abs(env[i] / 0.8 - fadeCurve(0.5, shape)) < (shape === 'linear' ? 1e-4 : 0.02), `${shape}: mid-fade follows curve`);
    let p = -1; for (let k = 0; k < Math.round(0.5 * sr); k++) { assert.ok(env[k] >= p - 1e-6); p = env[k]; }
  }
  // no fades: only the 6 ms edge micro-fades
  const env = clipEnvelope(clip({}), 48000); assert.ok(Math.abs(env[Math.round(0.006 * 48000) + 5] - 1) < 1e-6);
  assert.ok(clipGainPoints(clip({ fadeIn: 1, fadeInShape: 'exp' }), 2, 6).length > 32, 'exponential ramp drawn with enough points');
});

test('model: 0 … half the clip, curve saved; split / trim clamp; duplicate keeps; undo / redo; JSON round trip', () => {
  const p = P.createProject('f'), t = P.createTrack(p, 'audio'), c = P.addAudioClip(p, t.id, 'a1', 0, 4);
  P.setClipFades(p, c.id, { fadeIn: 9, fadeOut: -1, fadeInShape: 'fast' });
  assert.equal(c.fadeIn, 2); assert.equal(c.fadeOut, 0); assert.equal(c.fadeInShape, 'fast');
  P.setClipFades(p, c.id, { fadeIn: 1.5, fadeOut: 1.5 });
  const d = P.duplicateClip(p, c.id); assert.equal(d.fadeIn, 1.5); assert.equal(d.fadeOut, 1.5); assert.equal(d.fadeInShape, 'fast');
  P.trimClip(p, c.id, 'right', c.start + 2); assert.equal(c.duration, 2); assert.equal(c.fadeIn, 1); assert.equal(c.fadeOut, 1);
  const r = P.splitClip(p, d.id, d.start + 1); // left 1 s keeps fade in (clamped to 0.5), right 3 s keeps fade out
  const left = p.clips.find(x => x.id === d.id);
  assert.equal(left.fadeIn, 0.5); assert.equal(left.fadeOut, 0); assert.equal(r.fadeIn, 0); assert.equal(r.fadeOut, 1.5);
  const back = JSON.parse(JSON.stringify(p)); assert.equal(back.clips.find(x => x.id === r.id).fadeOut, 1.5);
  // undo / redo: a fade change is one snapshot of the whole project
  const h = new P.History(), before = structuredClone(p);
  h.push(p, 'Clip fade'); P.setClipFades(p, r.id, { fadeOut: 0.2 });
  const u = h.undo(p); assert.equal(u.state.clips.find(x => x.id === r.id).fadeOut, 1.5);
  const re = h.redo(u.state); assert.equal(re.state.clips.find(x => x.id === r.id).fadeOut, 0.2);
  assert.deepEqual(u.state, JSON.parse(JSON.stringify(before)));
});
