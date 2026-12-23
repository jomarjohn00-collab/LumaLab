// v1.3.0: new effects, spec presets, reverb characters, version metadata
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EFFECTS, CHAIN_PRESETS, defaultParams, chainFromPreset, STYLE_GROUPS } from '../src/js/model/effects-def.js';
import { EFFECT_TYPES } from '../src/js/audio/effects.js';
import { generateImpulse } from '../src/js/dsp/generators.js';

test('every catalogued effect has a Web Audio builder and every builder is catalogued', () => {
  for (const k of Object.keys(EFFECTS)) assert.ok(EFFECT_TYPES.includes(k), `no builder for ${k}`);
  for (const k of EFFECT_TYPES) assert.ok(EFFECTS[k], `builder ${k} not in catalogue`);
});

test('spec effects exist', () => {
  for (const k of ['autotune', 'pitchcorrect', 'studioReverb', 'hallReverb', 'plateReverb', 'delay', 'echo', 'chorus', 'flanger', 'phaser', 'eq3', 'geq', 'compressor', 'deesser', 'gate', 'distortion', 'saturation', 'widener', 'limiter', 'enhancer'])
    assert.ok(EFFECTS[k], k);
  assert.equal(EFFECTS.autotune.name, 'AutoPitch');
});

test('spec vocal presets exist and only use known params within range', () => {
  for (const n of ['Natural', 'Clean', 'Studio', 'Pop', 'R&B', 'Rap', 'Deep Voice', 'Bright Voice', 'Soft Voice', 'Wide Vocal', 'Vintage']) assert.ok(CHAIN_PRESETS[n], n);
  for (const [n, chain] of Object.entries(CHAIN_PRESETS)) for (const [t, p] of chain) {
    assert.ok(EFFECTS[t], `${n}: ${t}`);
    for (const [k, v] of Object.entries(p)) {
      const d = EFFECTS[t].params[k]; assert.ok(d, `${n}: ${t}.${k}`);
      if (d.type !== 'choice') assert.ok(v >= d.min && v <= d.max, `${n}: ${t}.${k}=${v}`);
    }
  }
  assert.equal(chainFromPreset('Vintage').length, CHAIN_PRESETS.Vintage.length);
  for (const g of STYLE_GROUPS) for (const s of g.styles) for (const [t] of s.chain) assert.ok(EFFECTS[t], t);
});

test('graphic EQ has 8 octave bands at 0 dB by default', () => {
  const d = defaultParams('geq'); const bands = Object.keys(d).filter(k => /^g\d+$/.test(k));
  assert.deepEqual(bands.map(b => +b.slice(1)), [100, 200, 400, 800, 1600, 3200, 6400, 12800]);
  assert.ok(bands.every(b => d[b] === 0));
});

test('reverb characters differ: hall builds up slowly, plate is brighter than room', () => {
  const sr = 16000, e = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return s; };
  const base = { decay: 2, preDelay: 0, damping: 0.5, size: 0.7 };
  const room = generateImpulse(sr, { ...base, character: 'room' })[0], hall = generateImpulse(sr, { ...base, character: 'hall' })[0], plate = generateImpulse(sr, { ...base, character: 'plate' })[0];
  const early = x => e(x, 0, sr * 0.02) / e(x, 0, x.length);
  assert.ok(early(hall) < early(room) * 0.5, 'hall should have much less energy in the first 20 ms');
  const hf = x => { let d = 0; for (let i = 1; i < x.length; i++) d += (x[i] - x[i - 1]) ** 2; return d / e(x, 0, x.length); };
  assert.ok(hf(plate) > hf(room), 'plate should be brighter');
  assert.equal(room.length, generateImpulse(sr, base)[0].length);
});

test('version metadata is 1.3.0 everywhere', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.version, '1.3.0');
  assert.match(readFileSync(new URL('../src/js/theme.js', import.meta.url), 'utf8'), /VERSION = '1\.3\.0'/);
  const g = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(g, /versionName "1\.3\.0"/); assert.match(g, /versionCode 10300/);
});
