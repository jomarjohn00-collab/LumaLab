// LumaLab 1.8.4 unit tests: the live FX / Tune hand-over (speed-up + crack fix), the AutoPitch (PSOLA) crack fixes, the
// phone track headers + Track mixer panel, the clip tool pill, the Account page and the version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { Psola, W_FILL, UNV_FADE } from '../src/js/dsp/psola.js';
import { detectClicks } from '../src/js/dsp/clickdetect.js';
import { tuneParams, normTune } from '../src/js/model/tune.js';
import { panLabel, panAngle, panFromDrag } from '../src/js/model/pan.js';
import { friendlyError, isNetworkError } from '../src/js/errors.js';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('version 1.8.4 / 10804 everywhere', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.8.4');
  const lock = JSON.parse(read('package-lock.json')); assert.equal(lock.version, '1.8.4'); assert.equal(lock.packages[''].version, '1.8.4');
  assert.match(read('src/js/theme.js'), /VERSION = '1\.8\.4'/);
  assert.match(read('android/app/build.gradle'), /versionCode 10804/); assert.match(read('android/app/build.gradle'), /versionName "1\.8\.4"/);
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.4 — 2027-01-01/m);
  assert.match(read('README.md'), /Version \*\*1\.8\.4\*\*/);
  assert.match(read('src/index.html'), /href="css\/v184\.css"/);
  assert.match(read('.github/workflows/web.yml'), /python tests\/e2e\/v184\.py/);
});

/* ---------- speed-up + crack: live chain changes ---------- */
test('clip sources play into the chain they were timed for (chain.head), never the shared strip input', () => {
  const g = read('src/js/audio/graph.js');
  assert.match(g, /const gate = this\.ctx\.createGain\(\), head = this\.ctx\.createGain\(\); obj\.input\.connect\(gate\)\.connect\(head\);/);
  assert.match(g, /src\.connect\(g\)\.connect\(s\.chain\?\.head \|\| s\.input\);/);
  assert.match(g, /this\.rebuilt\?\.add\(obj === this\.master \? 'master' : obj\.id\)/, 'every rebuild is reported to the engine');
  assert.match(g, /\+ \(this\.retireAfter \?\? 0\.6\)/, 'an old chain lives until its sources have handed over');
});
test('engine: only the changed track is handed over, old and new sources crossfade where their outputs line up', () => {
  const e = read('src/js/audio/engine.js');
  assert.match(e, /export const HANDOVER_X = 0\.006;/);
  assert.match(e, /_handover\(ids\) \{/);
  assert.match(e, /const e = Math\.max\(ctx\.currentTime \+ this\.lead\(\) \+ 0\.003, when - \(s\.lat \|\| 0\)\)/, 'old source fades where ITS chain output reaches `when`');
  assert.match(e, /earliest: when - lat, trackFilter: new Set\(\[t\.id\]\)/, 'new source starts exactly its new latency before `when` (no early overlap = no doubled audio)');
  assert.match(e, /const pos = this\.from \+ \(when - this\.t0\) \* this\.rate;/);
  assert.ok(!/this\.t0 = when; this\.from = pos;/.test(e.slice(e.indexOf('_handover(ids) {'), e.indexOf('lead() {'))), 'the song clock is never moved by a hand-over');
  assert.match(e, /_resync\(\) \{ if \(this\.playing\) this\._handover\(null\); \}/);
});

/* ---------- AutoPitch (PSOLA) crack ---------- */
const MELODY = [69, 72, 67, 74, 65, 71, 76, 64, 69, 62, 73, 66, 70, 75, 68, 63, 72, 77, 67, 71, 74, 65, 69, 76, 62, 70, 73, 66, 75, 64, 68, 72, 69, 71, 67, 74];
const hz = m => 440 * 2 ** ((m - 69) / 12);
function melody(sr) { const NS = 0.25, n = Math.round(MELODY.length * NS * sr), a = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { const k = Math.min(MELODY.length - 1, Math.floor(i / (NS * sr))); ph += 2 * Math.PI * hz(MELODY[k]) / sr; a[i] = 0.3 * Math.sin(ph); } return a; }
function tuneClicks(sr, scale, starts) {
  const a = melody(sr), params = tuneParams(normTune({ enabled: true, mode: 'classic', strength: 1, key: 0, scale }, { key: 0, scale }));
  let clicks = 0; const at = [];
  for (const [k, start] of starts.entries()) {
    AutoTuneCore.instances = k; // the detection stagger depends on the instance count
    const core = new AutoTuneCore(sr, params), s0 = Math.round(start * sr), out = new Float32Array(a.length - s0), blk = new Float32Array(128), ob = new Float32Array(128);
    for (let i = 0; i + 128 <= out.length; i += 128) { blk.set(a.subarray(s0 + i, s0 + i + 128)); core.process(blk, ob); out.set(ob, i); }
    const D = core.latency, d = detectClicks([out], { from: D + 2000, to: out.length - 4000, floor: 0.02, ratio: 24 });
    clicks += d.clicks; if (d.clicks) at.push(+(start + (d.positions[0] - D) / sr).toFixed(3));
  }
  return { clicks, at };
}
const STARTS = Array.from({ length: 12 }, (_, i) => +(i * 0.5462 % 6).toFixed(3)); // Tune switched on at 12 places in the song
for (const sr of [44100, 48000]) {
  test(`AutoPitch on a melody with big note jumps, switched on at 12 places: 0 clicks at ${sr / 1000} kHz (1.8.3: up to 15)`, () => {
    const r = tuneClicks(sr, 'chromatic', STARTS); assert.equal(r.clicks, 0, `clicks at ${r.at}`);
    const m = tuneClicks(sr, 'major', STARTS); assert.equal(m.clicks, 0, `major-scale correction: clicks at ${m.at}`);
  });
}
test('PSOLA: grains never start inside output already sent, the input fills thin spots continuously, unvoiced glides', () => {
  const s = read('src/js/dsp/psola.js');
  assert.equal(W_FILL, 0.35); assert.equal(UNV_FADE, 256);
  assert.match(s, /if \(outStart - \(this\.nextOut - Tg\) > 0\.15 \* Tg\) \{ this\.nextOut = outStart \+ Math\.ceil\(Tg\); this\.anaMark = -1; \}/);
  assert.match(s, /output\[i\] = \(this\.outBuf\[idx\] \+ this\.inBuf\[idx\] \* fill\) \/ \(w \+ fill\);/);
  assert.ok(!/w > 1e-4 \? this\.outBuf\[idx\] \/ w : this\.inBuf\[idx\]/.test(s), 'no hard switch between grains and input');
  // ratio 1 stays sample-exact (transparent) through the new rules
  const sr = 48000, p = new Psola(sr, { minFreq: 60 }), n = sr, x = new Float32Array(n), y = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { ph += 2 * Math.PI * (200 + 60 * Math.sin(i / sr * 3)) / sr; x[i] = 0.4 * Math.sin(ph) * (i % 12000 < 9000 ? 1 : 0.02); }
  for (let i = 0; i < n; i += 128) { const per = (x[i] ** 2 > 1e-3 ? sr / (200 + 60 * Math.sin(i / sr * 3)) : 0); p.process(x.subarray(i, i + 128), y.subarray(i, i + 128), per, 1, 1); }
  let e = 0, a2 = 0; for (let i = 4800; i < n - p.latency - 100; i++) { const d = y[i + p.latency] - x[i]; e += d * d; a2 += x[i] * x[i]; }
  assert.ok(10 * Math.log10(e / a2 + 1e-30) < -60, `ratio 1 transparent (${(10 * Math.log10(e / a2 + 1e-30)).toFixed(1)} dB)`);
});

/* ---------- phone headers, Track mixer, clip pill ---------- */
test('pan knob: labels, angles, drag mapping', () => {
  assert.equal(panLabel(0), 'C'); assert.equal(panLabel(1), '100% R'); assert.equal(panLabel(-0.06), '6% L'); assert.equal(panLabel(0.004), 'C');
  assert.equal(panAngle(-1), -135); assert.equal(panAngle(0), 0); assert.equal(panAngle(2), 135);
  assert.equal(panFromDrag(0, 75, 0), 0.5); assert.equal(panFromDrag(0, 0, 75), -0.5); assert.equal(panFromDrag(0.5, 0, -300), 1); assert.equal(panFromDrag(0.02, 1, 0), 0, 'snaps to centre');
});
test('phones: reference headers (name + FX, fold to icon + Fx badge on scroll), a header tap opens the Track mixer', () => {
  const st = read('src/js/ui/studio.js'), tm = read('src/js/ui/trackmixer.js'), css = read('src/css/v184.css');
  assert.match(st, /const headPref = \(\) => app\.settings\.trackHeader \|\| 'auto';/);
  assert.match(st, /const phoneHead = \(\) => innerWidth < 640 && headPref\(\) !== 'wide';/);
  assert.match(st, /case 'strip': if \(phoneHead\(\)\) \{ selectTrack\(t\.id, false\); return toggleTrackMixer\(\); \}/);
  assert.match(st, /<i class="trk-fxb" aria-hidden="true">Fx<\/i>/);
  for (const k of ['data-act="mute"', 'data-act="solo"', 'data-act="fx"', 'data-act="trackmenu"', 'data-tvol', 'data-pan', 'data-tmx="automix"', 'data-tmx="mastering"', 'data-mvol']) assert.ok(tm.includes(k), k);
  assert.ok(!/BandLab/i.test(tm + css + st), 'no other app named in the UI');
  assert.ok(css.includes('grid-template-areas: "ic nm" "ic fx"'));
});
test('clip tool pill: never over the track headers — docks under the lanes when it does not fit beside them', () => {
  const st = read('src/js/ui/studio.js');
  assert.match(st, /const lanesL = box\.left \+ headW\(\), fits = box\.right - lanesL >= bw \+ 8;/);
  assert.match(st, /bar\.classList\.toggle\('docked', !fits\);/);
});
test('Account: no sideways page, long project names ellipsized, network errors in plain words', () => {
  const a = read('src/js/ui/account.js'), css = read('src/css/v184.css');
  assert.match(a, /<span class="up-lbl">Upload “\$\{esc\(app\.project\.name\)\}”<\/span>/);
  assert.ok(css.includes('.account { max-width: 100%; overflow-x: clip; }'));
  assert.ok(isNetworkError(new TypeError('Failed to fetch'))); assert.ok(!isNetworkError(new Error('Invalid login credentials')));
  assert.match(friendlyError(new TypeError('Failed to fetch')), /check your internet connection/);
  assert.equal(friendlyError(new Error('Invalid login credentials')), 'Invalid login credentials');
  assert.ok(!/esc\(e\.message\)\}<\/p>`; \}\s*\n\s*\};\n\s*loadCloud/.test(a));
});
