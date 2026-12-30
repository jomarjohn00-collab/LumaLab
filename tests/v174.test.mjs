// LumaLab 1.7.4 unit tests: project details (New Project sheet), quick-master presets, smooth-FX eligibility.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROJECT_GENRES, MAX_GENRES, cleanGenres, detailsError, applyDetails, needsDetails, isDefaultName } from '../src/js/model/project-details.js';
import { MASTERING_PRESETS, QUICK_MASTERS, INTENSITY_STEPS, intensityLabel, scaledPreset } from '../src/js/model/mastering-def.js';
import { createProject } from '../src/js/model/project.js';

test('genres from the reference plus OPM, capped at 3, unknown dropped', () => {
  for (const g of ['Rock', 'Pop', 'Hip Hop', 'R&B & Soul', 'Electronic', 'Jazz', 'K-Pop', 'Dance & EDM', 'Trap', 'Lo-fi', 'Baile Funk', 'Desi-Trap', 'Other', 'OPM']) assert.ok(PROJECT_GENRES.includes(g), g);
  assert.equal(new Set(PROJECT_GENRES).size, PROJECT_GENRES.length);
  assert.deepEqual(cleanGenres(['Pop', 'Pop', 'Nope', 'Rock', 'Jazz', 'Funk']), ['Pop', 'Rock', 'Jazz']);
  assert.equal(MAX_GENRES, 3);
});

test('details validation and saving', () => {
  assert.match(detailsError({ name: '  ' }), /name/);
  assert.match(detailsError({ name: 'x'.repeat(81) }), /80/);
  assert.match(detailsError({ name: 'Liwanag', description: 'x'.repeat(251) }), /250/);
  assert.match(detailsError({ name: 'Liwanag', cover: 'javascript:1' }), /JPG/);
  assert.equal(detailsError({ name: 'Liwanag', description: 'ok', genres: ['Pop'], cover: 'data:image/jpeg;base64,AAAA' }), '');
  const p = createProject('Session Dec 28');
  assert.ok(needsDetails(p) && isDefaultName(p.name) && isDefaultName('Untitled') && !isDefaultName('Liwanag'));
  applyDetails(p, { name: ' Liwanag ', description: 'Light', genres: ['OPM', 'Pop', 'Rock', 'Jazz'], cover: 'data:image/jpeg;base64,AAAA' });
  assert.equal(p.name, 'Liwanag'); assert.deepEqual(p.genres, ['OPM', 'Pop', 'Rock']); assert.ok(!needsDetails(p));
});

test('eight quick-master tiles, each a full preset; intensity steps', () => {
  assert.deepEqual(QUICK_MASTERS, ['Universal', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch']);
  for (const k of QUICK_MASTERS) { const p = MASTERING_PRESETS[k]; assert.ok(p.desc && p.eq && p.comp && p.width && p.target, k); }
  assert.deepEqual(INTENSITY_STEPS.map(x => intensityLabel(x[1])), ['Light', 'Normal', 'Heavy']);
  const light = scaledPreset('Fire', 20), heavy = scaledPreset('Fire', 85);
  assert.ok(heavy.comp.ratio > light.comp.ratio && heavy.eq.low > light.eq.low && heavy.saturation > light.saturation);
  assert.equal(scaledPreset('Universal', 50).saturation, 0); // older presets unchanged
});

test('smooth FX playback is wired: pre-rendered audio, recording hold, settings switch', () => {
  const eng = readFileSync(new URL('../src/js/audio/engine.js', import.meta.url), 'utf8');
  const graph = readFileSync(new URL('../src/js/audio/graph.js', import.meta.url), 'utf8');
  assert.match(eng, /preEligible\(t, p = this\.project\)/); assert.match(eng, /renderFreeze\(p, todo\.id/);
  assert.match(eng, /f\.type === 'sidechain'/, 'sidechain-keyed tracks stay live');
  assert.match(graph, /frozenAudio\(t\)/);
  const studio = readFileSync(new URL('../src/js/ui/studio.js', import.meta.url), 'utf8');
  assert.match(studio, /engine\.holdPre = true/); assert.match(studio, /finally \{ engine\.holdPre = false; \}/);
  assert.match(studio, /data-act="fxai"[^>]*class|class="tool (pill )?fxai-tool" data-act="fxai"/);
  const st = readFileSync(new URL('../src/js/state.js', import.meta.url), 'utf8'); assert.match(st, /smoothFx: true/);
});
