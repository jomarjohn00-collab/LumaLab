// LumaLab 1.8.0 unit tests: style Intensity (1–100 %, a real dry ↔ full scale, never pitch correction), Natural's light
// polish, latency reporting (compressor look-ahead, oversampled shapers), the smooth-FX swap rules, bug-report routing
// and version metadata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOCAL_STYLES, tuneChain, setTuneStyle, setTuneMode, defaultTune, normTune, scaleStyleParams, styleIntensity, STYLE_AMOUNT_DEFAULT } from '../src/js/model/tune.js';
import { createProject, createTrack } from '../src/js/model/project.js';
import { ADD_DEFAULTS } from '../src/js/model/effects-def.js';
import { BUG_INBOX, BUG_CC, BUG_ENDPOINT, mailtoUrl } from '../src/js/model/bugreport-core.js';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const vocal = () => ({ id: 'v', type: 'audio', fx: [], tune: { ...defaultTune({ key: 0, scale: 'major' }), enabled: true } });
const chainAt = (id, amount) => { const t = vocal(); setTuneStyle(t, id, {}); t.tune.amount = amount; return tuneChain(t); };
const P = (ch, type) => ch.find(f => f.type === type)?.params;

test('style Intensity: 1–100 %, default 70 %, saved per track, clamped', () => {
  assert.equal(STYLE_AMOUNT_DEFAULT, 0.7); assert.equal(defaultTune({}).amount, 0.7);
  const p = createProject(), t = createTrack(p, 'audio'); assert.equal(t.tune.amount, 0.7);
  assert.equal(normTune({ amount: 0 }).amount, 0.01); assert.equal(normTune({ amount: 5 }).amount, 1); assert.equal(normTune({ amount: 'x' }).amount, 0.7);
  assert.equal(normTune({ amount: 0.333 }).amount, 0.33); assert.equal(normTune({}).amount, 0.7);
  const tr = vocal(); setTuneStyle(tr, 'modernRap', {}); tr.tune.amount = 0.4; assert.equal(styleIntensity(tr.tune), 0.4);
  setTuneMode(tr, 'classic', {}); tr.tune.strength = 0.9; assert.equal(styleIntensity(tr.tune), 0.9, 'Classic keeps its correction strength');
});

test('no style except Classic ever pitch-corrects, at any Intensity', () => {
  for (const st of VOCAL_STYLES) for (const a of [0.01, 0.7, 1]) {
    const types = chainAt(st.id, a).map(f => f.type);
    if (st.id === 'classic') assert.deepEqual(types, ['autotune']);
    else assert.ok(!types.includes('autotune') && !types.includes('pitchcorrect') && !types.includes('tunePro'), `${st.id} ${a}: ${types}`);
  }
});

test('Intensity scales the whole Modern Rap chain toward dry: EQ, compression, saturation, de-ess, slap and plate wet', () => {
  const hi = chainAt('modernRap', 1), mid = chainAt('modernRap', 0.7), lo = chainAt('modernRap', 0.01);
  assert.deepEqual(hi.map(f => f.id), lo.map(f => f.id), 'same chain + ids at every Intensity (knob moves update in place)');
  assert.ok(P(hi, 'parametric').g3 > P(mid, 'parametric').g3 && P(mid, 'parametric').g3 > P(lo, 'parametric').g3 && Math.abs(P(lo, 'parametric').g3) < 0.1, 'presence boost');
  assert.ok(P(lo, 'parametric').lowCut < 25 && P(hi, 'parametric').lowCut === 100, 'low-cut opens up');
  assert.equal(P(hi, 'compressor').ratio, 5); assert.ok(P(lo, 'compressor').ratio < 1.1 && P(lo, 'compressor').threshold > -1 && P(lo, 'compressor').makeup < 0.1, 'compression fades out');
  assert.ok(P(hi, 'saturation').drive > P(lo, 'saturation').drive && P(lo, 'saturation').mix < 0.01, 'saturation');
  assert.ok(P(hi, 'deesser').amount > P(lo, 'deesser').amount, 'de-ess');
  assert.ok(P(hi, 'slapback').mix > P(mid, 'slapback').mix && P(lo, 'slapback').mix < 0.01, 'slap wet');
  assert.ok(P(hi, 'plateReverb').mix > P(lo, 'plateReverb').mix, 'plate wet');
  assert.deepEqual(P(lo, 'limiter'), P(hi, 'limiter'), 'the −1 dBFS safety limiter is never scaled');
});

test('scaleStyleParams: neutral at 0, unchanged at 1, harmony + formant follow Intensity', () => {
  const q = { mix: 0.3, drive: 0.5, g1: -3, ratio: 4, threshold: -20, makeup: 5, width: 1.6, haas: 8, feedback: 0.4 };
  assert.deepEqual(scaleStyleParams('compressor', q, 1), { ...q });
  const z = scaleStyleParams('widener', q, 0); assert.equal(z.mix, 0); assert.equal(z.g1, 0); assert.equal(z.width, 1); assert.equal(z.haas, 0);
  const st = chainAt('stone', 1), sl = chainAt('stone', 0.1);
  assert.ok(P(st, 'harmony').octaveDown > P(sl, 'harmony').octaveDown, 'Stone shadow voice');
  assert.ok(Math.abs(P(st, 'pitch').formant) > Math.abs(P(sl, 'pitch').formant), 'Stone formant');
  assert.equal(P(chainAt('ultrashift', 0.1), 'pitch').semitones, 12, 'an octave style keeps its octave (that is the style)');
});

test('Natural is a light clean polish (it did nothing before), still no pitch correction', () => {
  const t = vocal(); setTuneMode(t, 'natural', {}); const ch = tuneChain(t);
  assert.deepEqual(ch.map(f => f.type), ['parametric', 'deesser', 'compressor', 'studioReverb', 'limiter']);
  assert.ok(VOCAL_STYLES.every(s => s.id === 'classic' || s.color.length || s.tune?.harmony || ['duet', 'choir', 'third'].includes(s.id)), 'every style but Classic has its own sound');
});

test('latency is reported: compressor look-ahead, oversampled shapers, aligned dry paths', () => {
  const fx = read('src/js/audio/effects.js');
  assert.match(fx, /export const COMP_LOOKAHEAD = 0\.006/); assert.match(fx, /'4x': 192/);
  assert.match(fx, /node: c, latency: COMP_LOOKAHEAD, reduction/);
  for (const n of ['distortion', 'saturation', 'tape', 'radio', 'telephone', 'overdrive', 'fuzz']) { const i = fx.indexOf(`  ${n}(ctx, p) {`), j = fx.indexOf('\n  },', i); assert.match(fx.slice(i, j), /latency: alignDry\(ctx, w, shp\.latency\)/, n); }
  assert.match(fx, /latency: lim\.latency \+ shp\.latency/);
  assert.deepEqual(ADD_DEFAULTS.harmony, { thirdUp: 0.5 }, 'a new Harmony starts with a voice');
});

test('smooth FX: no live → pre-rendered swap and no offline render while playing; pre → live fades just that track', () => {
  const e = read('src/js/audio/engine.js'), g = read('src/js/audio/graph.js');
  assert.match(e, /if \(playing && !was\.has\(t\.id\)\) continue;/);
  assert.match(e, /this\.holdPre \|\| this\.playing \|\| \(this\.starting && !force\)/);
  assert.match(e, /_handover\(ids\)/); assert.match(e, /await this\._awaitPre\(1200\)/); // 1.8.4: pre → live (and every live chain change) hands just that track over
  assert.match(e, /when - \(s\.lat \|\| 0\)/, 'resync fades each source at its own heard time');
  assert.match(g, /this\.rebuildAt \|\| 0/); assert.match(g, /src\.trackId = c\.trackId/);
});

test('bug reports go to the team inbox with the founder in CC', () => {
  assert.equal(BUG_INBOX, 'lumalabb1@gmail.com'); assert.equal(BUG_CC, 'jomarjohn00@gmail.com');
  assert.equal(BUG_ENDPOINT, 'https://formsubmit.co/ajax/lumalabb1@gmail.com');
  assert.match(read('src/js/model/bugreport-core.js'), /fd\.append\('_cc', BUG_CC\)/);
  assert.equal(mailtoUrl('S', 'B'), 'mailto:lumalabb1@gmail.com?cc=jomarjohn00%40gmail.com&subject=S&body=B');
  assert.match(read('src/js/ui/bugreport.js'), /emailReport\(\{ to: BUG_INBOX, cc: BUG_CC/);
  assert.match(read('android/app/src/main/java/com/lumalab/studio/LumaAudioPlugin.kt'), /Intent\.EXTRA_CC/);
});

test('version 1.8.0 everywhere', () => {
  assert.match(JSON.parse(read('package.json')).version, /^1\.8\.\d+$/); assert.match(read('src/js/theme.js'), /VERSION = '1\.8\.\d+'/); // 1.8.x
  const ver = JSON.parse(read('package.json')).version, g = read('android/app/build.gradle'); // 1.8.1: in sync, not pinned
  assert.ok(g.includes(`versionName "${ver}"`)); assert.match(g, /versionCode 108\d\d/);
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.0 — /m); assert.ok(read('README.md').includes(`Version **${ver}**`));
  assert.match(read('src/index.html'), /css\/v180\.css/);
  const w = read('.github/workflows/web.yml'); assert.ok(w.includes('tests/e2e/v180.py') && w.includes('tests/e2e/v180_audio.py'));
});
