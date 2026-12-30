// LumaLab 1.7.7 unit tests: Mastering Reference Matching (match EQ fit), the AutoPitch pill → Vocal Styles, the
// BandLab-style track menu, open-once sheets, the play pre-roll, the FX sweep helpers and the version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bandSpectrum, fitMatchEq, matchResponse, peakingDb, normMatch, MATCH_CENTERS, MATCH_BANDS, MATCH_MAX_GAIN } from '../src/js/dsp/matcheq.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const noise = (n, seed = 7) => { let s = seed; const x = new Float32Array(n); for (let i = 0; i < n; i++) { s = (s * 16807) % 2147483647; x[i] = (s / 2147483647 * 2 - 1) * 0.3; } return x; };
const onePole = (x, a) => { const y = new Float32Array(x.length); let v = 0; for (let i = 0; i < x.length; i++) { v += a * (x[i] - v); y[i] = v; } return y; };

test('reference matching: peaking band math equals the RBJ / Web Audio peaking filter', () => {
  assert.ok(Math.abs(peakingDb(1000, { freq: 1000, gain: 6, q: 1 }) - 6) < 1e-6, 'full gain at the centre');
  assert.ok(Math.abs(peakingDb(1000, { freq: 1000, gain: -4.5, q: 2 }) + 4.5) < 1e-6);
  assert.ok(Math.abs(peakingDb(50, { freq: 4000, gain: 6, q: 1 })) < 0.05, 'transparent far from the band');
  assert.equal(peakingDb(500, { freq: 1000, gain: 0, q: 1 }), 0);
});

test('reference matching: a darker reference gives cuts up top, the fit tracks the target within 1 dB', () => {
  const sr = 48000, mix = noise(sr * 4), ref = onePole(mix, 0.3);
  const a = bandSpectrum([mix], sr), r = bandSpectrum([ref], sr);
  assert.ok(a.frames > 10 && r.frames > 10);
  const fit = fitMatchEq(a.db, r.db, { sr });
  assert.ok(fit.bands.length >= 1 && fit.bands.length <= MATCH_BANDS, `${fit.bands.length} bands`);
  assert.ok(fit.bands.every(b => Math.abs(b.gain) <= MATCH_MAX_GAIN && b.q > 0 && b.freq >= 20 && b.freq <= sr / 2));
  assert.ok(fit.bands.some(b => b.freq > 5000 && b.gain < -2), 'treble cut toward the darker reference');
  assert.ok(fit.residual < 1, `residual ${fit.residual.toFixed(2)} dB`);
  const resp = matchResponse(fit.bands, sr);
  MATCH_CENTERS.forEach((f, i) => { if (Math.abs(fit.target[i]) < MATCH_MAX_GAIN - 0.5) assert.ok(Math.abs(resp[i] - fit.target[i]) < 1.2, `${Math.round(f)} Hz ${resp[i].toFixed(1)} vs ${fit.target[i].toFixed(1)}`); });
});

test('reference matching: level-independent, no bands for the same song, silence is skipped', () => {
  const sr = 44100, x = noise(sr * 3, 11), loud = x.map(v => v * 4);
  const a = bandSpectrum([x], sr), b = bandSpectrum([loud, loud], sr);
  assert.equal(fitMatchEq(a.db, a.db).bands.length, 0, 'same song: nothing to fix');
  assert.equal(fitMatchEq(a.db, b.db).bands.length, 0, '+12 dB louder only: loudness is not EQ');
  assert.equal(bandSpectrum([new Float32Array(sr * 2)], sr).frames, 0);
});

test('reference matching: stored settings are sanitised (8 bands max, ±6 dB, amount 0-1)', () => {
  const m = normMatch({ name: 'Ref', amount: 3, bands: Array.from({ length: 12 }, (_, i) => ({ freq: 100 * (i + 1), gain: 20, q: 1 })) });
  assert.equal(m.bands.length, 8); assert.ok(m.bands.every(b => b.gain === MATCH_MAX_GAIN)); assert.equal(m.amount, 1); assert.equal(m.on, true);
  assert.equal(normMatch(null), null); assert.equal(normMatch({}), null);
  assert.equal(normMatch({ bands: [{ freq: 'x', gain: 1, q: 1 }] }).bands.length, 0);
});

test('reference matching runs inside the mastering chain (live + export) and in the Mastering screen', () => {
  const m = read('src/js/audio/mastering.js');
  assert.match(m, /MATCH_BANDS/); assert.match(m, /bq\('peaking'/); assert.match(m, /for \(const b of mb\) tail = tail\.connect\(b\)/);
  assert.match(m, /m\?\.outputDb, m\?\.match\]/, 'a match change updates the live mastering');
  const v = read('src/js/ui/views.js');
  for (const k of ['data-mref', 'data-mrefclear', 'data-mrefon', 'data-mrefamount', 'Reference matching', 'fitMatchEq', 'bandSpectrum']) assert.ok(v.includes(k), k);
  assert.match(v, /mastering: 'pre'/, 'the mix is measured after the preset EQ, before loudness / limiter');
});

test('AutoPitch pill: the dot switches Tune on/off, the label opens Vocal Styles (whose settings open LumaTune)', () => {
  const s = read('src/js/ui/studio.js');
  assert.match(s, /data-ap-pill/); assert.match(s, /data-act="aptoggle" role="switch"/); assert.match(s, /data-act="autopitch"/);
  assert.match(s, /case 'aptoggle': return toggleAutoPitch\(\{ toggle: true \}\)/);
  assert.match(s, /import\('\.\/vocalstyles\.js'\)/); assert.match(s, /openVocalStyles\(t\.id\)/);
  const vs = read('src/js/ui/vocalstyles.js');
  assert.match(vs, /data-vsset/); assert.match(vs, /openTune\(t\.id\)/); assert.match(vs, /key: 'vocal-styles'/);
  assert.ok(!/\.fx\s*=|fx\.push|track\.fx/.test(vs), 'Vocal Styles never touches the FX rack');
});

test('track menu follows the reference order and only offers what works', () => {
  const s = read('src/js/ui/studio.js'), menu = s.slice(s.indexOf('function trackMenu('), s.indexOf('menu(anchor, items);'));
  const order = ['Effects', 'Duplicate', 'Move Up', 'Move Down', 'Collapse', 'Freeze', 'Rename', 'Change Color', 'Export as MP3', 'Export as WAV', 'Remove'];
  let at = -1; for (const l of order) { const i = menu.indexOf(`'${l}`); assert.ok(i > at, l); at = i; }
  assert.ok(!/M4A/.test(menu.replace(/\/\/.*$/gm, '')), 'no M4A button (no AAC encoder)');
  assert.match(s, /setTimeout\(\(\) => \{ cancel\(\);[^\n]*trackMenu\(head, t\)/, 'long-press opens the track menu');
});

test('open-once sheets and the play pre-roll', () => {
  assert.match(read('src/js/ui/dom.js'), /if \(key\) \{ const open = findSheet\(key\); if \(open\) return open; \}/);
  const e = read('src/js/audio/engine.js'); assert.match(e, /Math\.max\(0\.06, this\.graph\.maxLatency\(this\.project\) \+ 0\.01\)/);
  assert.match(read('src/js/audio/graph.js'), /maxLatency\(project\) \{/);
});

test('FX sweep helpers: every option of a choice, five points across a knob (log knobs on a log scale)', async () => {
  const src = read('src/js/audio/fxsweep.js');
  assert.match(src, /export async function sweepEffect/); assert.match(src, /export async function styleFamilies/);
  // knobValues is pure: evaluate it without the Web Audio imports
  const body = src.slice(src.indexOf('export function knobValues'), src.indexOf('export const sweepKnobs'));
  const knobValues = new Function(body.replace('export ', '') + '; return knobValues;')();
  assert.deepEqual(knobValues({ options: [['a'], ['b'], ['c']] }), ['a', 'b', 'c']);
  assert.deepEqual(knobValues({ min: 0, max: 100 }), [0, 25, 50, 75, 100]);
  const lg = knobValues({ min: 20, max: 20000, log: true }); assert.ok(Math.abs(lg[2] - Math.sqrt(20 * 20000)) < 1e-6 && lg[0] === 20 && Math.abs(lg[4] - 20000) < 1e-6);
});

test('version metadata 1.7.7 / 10707 and the changelog entry', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.7.7');
  assert.match(read('src/js/theme.js'), /VERSION = '1\.7\.7'/);
  const g = read('android/app/build.gradle'); assert.match(g, /versionName "1\.7\.7"/); assert.match(g, /versionCode 10707/);
  assert.match(read('CHANGELOG.md'), /^## 1\.7\.7 — /m);
  assert.match(read('src/index.html'), /css\/v177\.css/);
});
