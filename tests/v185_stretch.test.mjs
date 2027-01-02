// LumaLab 1.8.5 Audio Stretch engine tests: duration ratio, pitch (tempo preserved), position mapping, loop wrap, no NaN/clicks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Stretcher, stretchOffline, snapSpeed, snapSemis, fmtSpeed, fmtSemis, noteOf } from '../src/js/dsp/stretch.js';
import { yin } from '../src/js/dsp/yin.js';

const SR = 44100;
const sine = (f, sec, amp = 0.5) => { const n = Math.round(sec * SR), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / SR); return x; };
const pitchAt = (x, at) => yin(x.subarray(at, at + 4096), SR, { minFreq: 60, maxFreq: 1500 }).freq;
const cents = (a, b) => 1200 * Math.log2(a / b);
const maxJump = (x, from, to) => { let m = 0; for (let i = from + 1; i < to; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; };
const finite = x => x.every(Number.isFinite);

test('snap/format helpers follow the UI grid', () => {
  assert.equal(snapSpeed(0.93), 0.95); assert.equal(snapSpeed(9), 2); assert.equal(snapSpeed(0.1), 0.25); assert.equal(snapSpeed('x'), 1);
  assert.equal(snapSemis(1.3), 1.5); assert.equal(snapSemis(-20), -12);
  assert.equal(fmtSpeed(0.5), '0.50x'); assert.equal(fmtSemis(-2), '−2.00 st');
  assert.equal(noteOf(440).name, 'A4'); assert.equal(noteOf(261.63).name, 'C4'); assert.equal(noteOf(0), null);
});

for (const speed of [0.5, 2]) test(`duration ×1/${speed} at ${speed}x, pitch unchanged`, () => {
  const x = sine(440, 2), [y] = stretchOffline([x], SR, { speed });
  assert.equal(y.length, Math.round(x.length / speed));
  assert.ok(finite(y));
  const f = pitchAt(y, y.length >> 1);
  assert.ok(Math.abs(cents(f, 440)) < 5, `pitch ${f}`);
  assert.ok(maxJump(y, 2000, y.length - 2000) < 0.1, 'no clicks');
});

for (const semis of [12, -12, 5, -5]) test(`pitch ${semis} st, tempo preserved`, () => {
  const x = sine(330, 1.5), [y] = stretchOffline([x], SR, { semis });
  assert.equal(y.length, x.length);
  assert.ok(finite(y));
  const want = 330 * Math.pow(2, semis / 12), f = pitchAt(y, y.length >> 1);
  assert.ok(Math.abs(cents(f, want)) < 8, `got ${f} want ${want}`);
  assert.ok(maxJump(y, 2000, y.length - 2000) < 0.15, 'no clicks');
});

test('position readout maps the output back to the source (seek + steady state)', () => {
  for (const [speed, semis] of [[1, 0], [0.5, 0], [2, 0], [1, 7], [0.75, -5]]) {
    const st = new Stretcher(SR, { channels: 1 }); st.setSource([sine(220, 6)]); st.setParams({ speed, semis });
    st.seek(SR);
    assert.ok(Math.abs(st.position - SR) < 2, `seek ${speed}/${semis}: ${st.position}`);
    const out = [new Float32Array(SR)]; st.render(out, SR);
    const want = SR + SR * speed;
    assert.ok(Math.abs(st.position - want) < 64, `after 1 s ${speed}/${semis}: ${st.position} vs ${want}`);
  }
});

test('A/B loop wraps inside the loop without NaN or clicks', () => {
  const st = new Stretcher(SR, { channels: 2 }); const x = sine(440, 4);
  st.setSource([x, x]); st.setParams({ speed: 1.5, semis: 2 });
  st.setLoop(SR * 1, SR * 1.5); st.seek(SR * 1);
  const out = [new Float32Array(SR * 2), new Float32Array(SR * 2)];
  let minP = Infinity, maxP = -Infinity;
  for (let o = 0; o < out[0].length; o += 512) { st.render(out, 512, o); minP = Math.min(minP, st.position); maxP = Math.max(maxP, st.position); }
  assert.ok(finite(out[0]) && finite(out[1]));
  assert.ok(minP > SR * 1 - 4096 && maxP < SR * 1.5 + 4096, `stays in loop ${minP}..${maxP}`);
  assert.ok(maxJump(out[0], 1000, out[0].length) < 0.2, 'wrap is crossfaded');
  assert.equal(st.ended, false);
});

test('plays to the end and stops (ended flag), silence source stays silent', () => {
  const st = new Stretcher(SR, { channels: 1 }); st.setSource([new Float32Array(SR)]);
  const out = [new Float32Array(SR * 2)]; st.render(out, SR * 2);
  assert.ok(st.ended); assert.ok(out[0].every(v => v === 0));
});
