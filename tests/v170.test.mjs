// 1.7.0: Studio rack effects (knob -> DSP mappings), pitch-correction styles, track ducking settings, bug-report
// delivery (FormSubmit multipart + fallbacks), the profile-picture upload fix and the layout fixes (source checks).
// The live UI (effects sheet, meters, ducking in the graph, bug report, layouts at 412 px) runs in tests/e2e/v170.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EFFECTS, FX_PRESETS, RACK_TYPES, TUNE_STYLES, tuneStyle, defaultParams } from '../src/js/model/effects-def.js';
import { EFFECT_TYPES, sweepFilterSettings, balancerSettings } from '../src/js/audio/effects.js';
import { duckParams } from '../src/js/audio/graph.js';
import { BUG_INBOX, BUG_ENDPOINT, buildReport, sendReport, infoText } from '../src/js/model/bugreport-core.js';
import { TRACK_COLORS } from '../src/js/model/project.js';
import { imageFileError } from '../src/js/model/profile-rules.js';
const src = f => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');

test('Studio rack: ten effects, each with a builder, 2-3 knobs that are real params, a meter type and presets', () => {
  assert.deepEqual(RACK_TYPES, ['noiseRemover', 'deEsser', 'chorusPro', 'eqTone', 'sweepFilter', 'balancer', 'roomVerb', 'mDelay', 'punch', 'tunePro']);
  for (const t of RACK_TYPES) {
    const d = EFFECTS[t]; assert.ok(d?.rack, t); assert.ok(EFFECT_TYPES.includes(t), `builder for ${t}`);
    assert.ok(d.knobs.length >= 1 && d.knobs.length <= 3, t);
    for (const k of d.knobs) assert.ok(d.params[k] && !d.params[k].type, `${t}.${k} is a continuous param`);
    assert.ok(['spectrum', 'gr', 'pitch'].includes(d.visual), t);
    const pre = FX_PRESETS[t]; assert.ok(Object.keys(pre).length >= 3 || t === 'tunePro', t);
    for (const p of Object.values(pre)) for (const k of Object.keys(p)) assert.ok(k in d.params, `${t} preset key ${k}`);
  }
  assert.deepEqual(EFFECTS.deEsser.knobs, ['amount', 'tone']); assert.deepEqual(EFFECTS.chorusPro.knobs, ['depth', 'speed']);
  assert.deepEqual(EFFECTS.roomVerb.knobs, ['amount', 'length', 'darkness']); assert.deepEqual(EFFECTS.punch.knobs, ['punch', 'grit', 'volume']);
  assert.deepEqual(EFFECTS.noiseRemover.knobs, ['amount', 'fade']); assert.deepEqual(EFFECTS.balancer.knobs, ['amount', 'volume']);
  assert.equal(EFFECTS.deEsser.name, 'De-esser'); assert.equal(EFFECTS.mDelay.name, 'M-Delay');
  const names = JSON.stringify(EFFECTS) + src('js/ui/fxsheet.js');
  assert.ok(!/melova|bandlab/i.test(names), 'original branding only');
});

test('pitch correction styles map to real engine settings', () => {
  assert.deepEqual(TUNE_STYLES.map(s => s[1]), ['Classic', 'Duet', 'Choir', 'Natural', 'Thin']);
  const c = tuneStyle('classic', 1), n = tuneStyle('natural', 0.6), d = tuneStyle('duet', 0.8), ch = tuneStyle('choir', 0.8), th = tuneStyle('thin', 0.8);
  assert.ok(c.speed < 10 && c.harmony === null, 'classic = fast retune, no harmony');
  assert.ok(n.speed > 60 && n.humanize > 0.3, 'natural = slow + humanize');
  assert.ok(d.harmony.thirdUp > 0 && !d.harmony.fifthUp, 'duet = a third above');
  assert.ok(ch.harmony.thirdUp > 0 && ch.harmony.fifthUp > 0 && ch.harmony.octaveDown > 0, 'choir = stacked');
  assert.ok(th.formant > 0 && th.highpass > 0, 'thin = formant up + low cut');
  assert.equal(tuneStyle('classic', 0.4).strength, 0.4);
  assert.deepEqual(defaultParams('tunePro').scale, 'major');
});

test('filter / balancer knob maths', () => {
  assert.deepEqual(sweepFilterSettings(0.5, 1), { lp: 20000, hp: 10, lpQ: 0.707, hpQ: 0.707 });
  const lo = sweepFilterSettings(0, 0.5), hi = sweepFilterSettings(1, 0);
  assert.ok(Math.abs(lo.lp - 200) < 1 && lo.lpQ > 0.707, 'left = resonant low-pass at 200 Hz');
  assert.ok(Math.abs(hi.hp - 4000) < 1 && hi.lp === 20000, 'right = high-pass at 4 kHz');
  assert.ok(sweepFilterSettings(0.3, 0).lp < sweepFilterSettings(0.45, 0).lp, 'low-pass opens towards the centre');
  const g = balancerSettings(0, 0.5), s = balancerSettings(1, 0.5);
  assert.ok(s.threshold < g.threshold && s.ratio > g.ratio && s.makeupDb > g.makeupDb, 'more amount = more compression + make-up');
  assert.ok(Math.abs(balancerSettings(0.5, 1).makeupDb - balancerSettings(0.5, 0.5).makeupDb - 12) < 1e-9, 'Volume 100 = +12 dB');
});

test('ducking: deeper with the amount; graph builds a keyed sidechain and refuses loops', () => {
  const a = duckParams({ amount: 0.2 }), b = duckParams({ amount: 1 });
  assert.ok(b.ratio > a.ratio && b.threshold < a.threshold);
  assert.ok(duckParams(null).ratio > 1);
  const g = src('js/audio/graph.js');
  assert.match(g, /_syncDucking\(project\)/); assert.match(g, /kind: 'sidechain'/); assert.match(g, /src\.duck\?\.source !== t\.id/);
});

test('bug report: multipart to FormSubmit with message, device info and the screenshot attached', async () => {
  assert.equal(BUG_INBOX, 'lumalabb1@gmail.com'); assert.equal(BUG_ENDPOINT, 'https://formsubmit.co/ajax/lumalabb1@gmail.com'); // 1.7.3: founder's inbox
  const info = { app_version: 'LumaLab 1.7.0', platform: 'Android app', device: 'Pixel', screen: '412×915' };
  const fd = buildReport({ message: 'Crash when I tap X', email: 'me@x.io', info, shot: new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' }) });
  assert.equal(fd.get('message'), 'Crash when I tap X'); assert.equal(fd.get('_replyto'), 'me@x.io'); assert.equal(fd.get('_captcha'), 'false');
  assert.match(fd.get('_subject'), /1\.7\.0 · Android app/); assert.equal(fd.get('device'), 'Pixel');
  const f = fd.get('attachment'); assert.equal(f.name, 'lumalab-screenshot.jpg'); assert.equal(f.size, 3);
  assert.equal(buildReport({ message: 'x', info }).get('attachment'), null);
  assert.match(infoText(info), /app version: LumaLab 1\.7\.0/);
  let seen = null;
  const ok = await sendReport(fd, { fetchImpl: async (u, o) => { seen = [u, o]; return { ok: true, json: async () => ({ success: 'true' }) }; } });
  assert.ok(ok.ok); assert.equal(seen[0], BUG_ENDPOINT); assert.equal(seen[1].method, 'POST'); assert.ok(seen[1].body instanceof FormData);
  const act = await sendReport(fd, { fetchImpl: async () => ({ ok: true, json: async () => ({ success: 'false', message: 'This form needs Activation. We\'ve sent you an email' }) }) });
  assert.ok(!act.ok && act.activation);
  const off = await sendReport(fd, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  assert.ok(!off.ok && /fetch/.test(off.message));
  const ui = src('js/ui/bugreport.js');
  assert.match(ui, /emailReport/); assert.match(ui, /mailto:/); assert.match(ui, /captureScreen/);
  assert.ok(!/service_role|api[_-]?key\s*[:=]\s*['"][A-Za-z0-9]/i.test(ui + src('js/model/bugreport-core.js')), 'no secrets');
  assert.match(src('js/ui/views.js'), /data-bug/);
});

test('profile pictures / covers: plain inserts (no upsert) into the owner folder; extension fallback for typeless files', () => {
  for (const f of ['js/social.js', 'js/cloud.js', 'js/releases.js']) {
    const s = src(f);
    for (const m of s.matchAll(/storage\.from\((?:'avatars'|bucket)\)\.upload\([^;]*/g)) assert.ok(!/upsert: true/.test(m[0]), `${f}: ${m[0].slice(0, 80)}`);
  }
  assert.match(src('js/social.js'), /upsert: false/);
  assert.equal(imageFileError({ type: '', name: 'IMG_1234.JPG', size: 1e6 }), '');
  assert.match(imageFileError({ type: '', name: 'clip.heic', size: 1e6 }), /JPG, PNG or WebP/);
  const mig = readFileSync(new URL('../supabase/migrations/20261227120000_v170_storage.sql', import.meta.url), 'utf8');
  assert.match(mig, /create policy "avatars: read own" on storage\.objects for select/);
  assert.ok(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').includes('"avatars: read own"'));
});

test('layout + clip fixes are in place', () => {
  const css = src('css/app.css');
  assert.match(css, /\.prof-top \.prof-id \{[^}]*flex: 1 1 170px; min-width: 0/);
  assert.match(css, /\.prof-top \.one-line \{[^}]*text-overflow: ellipsis; white-space: nowrap/);
  assert.match(css, /\.project-view \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  const st = src('js/ui/studio.js');
  assert.match(st, /export const clipLabel = c => \(c\.kind !== 'audio' \|\| c\.userNamed/);
  assert.match(st, /addAudioClip\(p, t\.id, id, at, buf\.duration, ''\)/);
  assert.deepEqual(TRACK_COLORS.slice(0, 3), ['#a35bff', '#ff3d8b', '#22d3ee']);
  assert.match(st, /openFxSheet\(t\.id\)/); assert.match(st, /`FX \$\{fxCount\}`/);
});
