// LumaLab 1.8.5 unit tests: version sync, recording-delay auto-detect (simulated loop-back), the delay resolver rules,
// the true-peak limiter latencies, and the release notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeProbe, simulateLoop, measureProbe } from '../src/js/dsp/latencycal.js';
import * as L from '../src/js/model/latency.js';
import { limiterLatency } from '../src/js/audio/effects.js';
import { masterLimiterLatency } from '../src/js/audio/mastering.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('version 1.8.5 / 10805 everywhere', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.8.5');
  const lock = JSON.parse(read('package-lock.json')); assert.equal(lock.version, '1.8.5'); assert.equal(lock.packages[''].version, '1.8.5');
  assert.match(read('src/js/theme.js'), /VERSION = '1\.8\.5'/);
  const g = read('android/app/build.gradle'); assert.match(g, /versionCode 10805\b/); assert.match(g, /versionName "1\.8\.5"/);
  assert.match(read('README.md'), /Version \*\*1\.8\.5\*\*/);
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.5 — 2027-01-02/m);
  assert.match(read('INSTALLATION.md'), /LumaLab-1\.8\.5\.apk/);
});

test('delay auto-detect: simulated loop-back 20–400 ms with room echo, 44.1 / 48 kHz, within ~1 ms', () => {
  for (const sr of [44100, 48000]) {
    const probe = makeProbe(sr);
    for (const delayMs of [20, 85, 160, 250, 400]) {
      const r = measureProbe(simulateLoop(probe.signal, sr, { delayMs, echo: 0.4, noise: 0.01, seed: delayMs }), probe);
      assert.ok(r.ok, `${sr} ${delayMs}: ${r.reason}`);
      assert.ok(Math.abs(r.latencyMs - delayMs) <= 1.1, `${sr} ${delayMs} ms → ${r.latencyMs}`);
    }
  }
});

test('delay auto-detect refuses noise and silence', () => {
  const sr = 48000, probe = makeProbe(sr), n = probe.signal.length + sr;
  let s = 7; const noise = new Float32Array(n).map(() => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 0.3);
  assert.equal(measureProbe(noise, probe).ok, false);
  const quiet = measureProbe(new Float32Array(n), probe); assert.equal(quiet.ok, false); assert.ok(quiet.reason.length > 0);
});

test('delay resolver: manual > calibrated (per output) > estimate; ±100 ms fine-tune; Bluetooth never borrows the speaker', () => {
  assert.deepEqual(L.FINE_TUNE_RANGE, [-100, 100]);
  const cal = { speaker: { ms: 120 }, 'bluetooth:buds x': { ms: 230 } };
  assert.equal(L.resolveLatency({ latencyMs: 90, latencyCal: cal }).source, 'manual');
  const sp = L.resolveLatency({ latencyCal: cal, latencyTrimMs: 15 }, { route: { kind: 'speaker' }, estimateMs: 60 });
  assert.equal(sp.source, 'calibrated'); assert.equal(sp.ms, 135);
  assert.equal(L.resolveLatency({ latencyCal: cal, latencyTrimMs: 500 }, { route: { kind: 'speaker' } }).ms, 220, 'trim clamps to +100');
  assert.equal(L.resolveLatency({ latencyCal: cal }, { route: { kind: 'wired' } }).ms, 120, 'wired borrows the speaker');
  const bt = L.resolveLatency({ latencyCal: cal }, { route: { kind: 'bluetooth', name: 'Other' }, estimateMs: 210 });
  assert.equal(bt.source, 'estimate'); assert.equal(bt.ms, 210);
  assert.equal(L.resolveLatency({ latencyCal: cal }, { route: { kind: 'bluetooth', name: 'Buds X' } }).ms, 230);
  assert.equal(L.routeKind('Galaxy Buds2'), 'bluetooth'); assert.equal(L.routeKind('USB-C headset'), 'usb'); assert.equal(L.routeKind('Wired headphones'), 'wired');
  assert.ok(L.estimateLatencyMs({ outputLatency: 0.02, bluetooth: true }) >= L.BT_DEFAULT_MS);
  // the offset used is kept in the clip
  const c = L.applyTakeLatency({ offset: 0 }, { ms: 120, source: 'calibrated', route: 'speaker' }, 5);
  assert.equal(c.offset, 0.12); assert.deepEqual(c.latency, { ms: 120, source: 'calibrated', route: 'speaker' });
  L.retimeTake(c, 150, 5); assert.ok(Math.abs(c.offset - 0.15) < 1e-9); assert.equal(c.latency.ms, 150);
});

test('true-peak limiters add 4 samples of latency', () => {
  for (const sr of [44100, 48000]) {
    assert.equal(Math.round(limiterLatency(sr) * sr), Math.max(4, Math.round(sr * 1.5 / 1000)) + 4);
    assert.equal(Math.round(masterLimiterLatency(sr) * sr), Math.round(sr * 0.003) + 4);
  }
});
