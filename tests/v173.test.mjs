// LumaLab 1.7.3: voice presets that really sound different, live monitoring path + buffer choice, bug reports to the
// founder (FormSubmit + Supabase + crash log), the AI assistant without a deploy, and badge offers / applications.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { yin } from '../src/js/dsp/yin.js';
import { VOICE_GROUPS, VOICE_PRESETS, findVoicePreset, presetTune, voicePresetChain, presetFingerprint, intensityLabel } from '../src/js/model/voice-presets.js';
import { EFFECTS } from '../src/js/model/effects-def.js';
import { resolveLatencyHint } from '../src/js/audio/bluetooth.js';
import { BUG_INBOX, BUG_ENDPOINT, buildReport, reportRow, mailtoUrl } from '../src/js/model/bugreport-core.js';
import { recordError, logText, errorLog, isNoise } from '../src/js/errors.js';
import { offlineAnswer, buildMessages, providerOrder, replyText, requestBody, FREE_AI_URL, AI_TASKS } from '../src/js/model/ai-help.js';
import { APPLY_BADGES, applicationError, parseLinks, splitBody } from '../src/js/model/badge-apply.js';
import { BADGES } from '../src/js/model/profile-rules.js';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

/* ------------------------------------------------ 3. voice presets ------------------------------------------------ */
test('voice presets: Essentials / Hip Hop / Hyperpop / Sci-Fi, every preset a different, valid chain', () => {
  assert.deepEqual(VOICE_GROUPS.map(g => g.name), ['Essentials', 'Hip Hop', 'Hyperpop', 'Sci-Fi']);
  for (const n of ['Classic', 'Natural', 'Duet', 'Big Harmony', 'Third', 'Modern Rap', 'Hard Tune', 'Robot']) assert.ok(findVoicePreset(n), n);
  const fps = VOICE_PRESETS.map(presetFingerprint);
  assert.equal(new Set(fps).size, fps.length, 'no two presets are the same chain');
  for (const p of VOICE_PRESETS) {
    for (const [type, params] of p.chain) { assert.ok(EFFECTS[type], `${p.name}: ${type}`); for (const k of Object.keys(params)) assert.ok(k in EFFECTS[type].params, `${p.name}: ${type}.${k}`); }
    const c = voicePresetChain(p, 0.8, { key: 9, scale: 'minor' });
    // 1.7.9: pitch correction (auto-tune) is ONLY in Classic; other presets start with a plain Pitch Shift when they move pitch / formant, else with their chain
    if (p.name === 'Classic') { assert.equal(c[0].type, 'autotune', 'Classic starts with pitch correction'); assert.equal(c[0].params.key, 9); assert.equal(c.length, p.chain.length + 1); }
    else { assert.ok(!c.some(f => f.type === 'autotune' || f.type === 'pitchcorrect'), `${p.name}: no pitch correction`); assert.ok(c.length === p.chain.length || (c.length === p.chain.length + 1 && c[0].type === 'pitch'), p.name); }
    for (const f of c) for (const [k, v] of Object.entries(f.params)) { const d = EFFECTS[f.type].params[k]; if (d && typeof v === 'number' && d.min != null) assert.ok(v >= d.min && v <= d.max, `${p.name} ${f.type}.${k}=${v}`); }
  }
  assert.ok(!voicePresetChain(findVoicePreset('Robot'), 1, { key: 2, scale: 'major' }).some(f => f.type === 'autotune'), '1.7.9: Robot has no auto-tune (Classic only)');
});

test('voice presets: the intensity knob moves correction from light to heavy (Light … Heaviest)', () => {
  const p = findVoicePreset('Classic'), lo = presetTune(p, 0.05), hi = presetTune(p, 1);
  assert.ok(lo.speed > hi.speed + 30 && lo.strength < hi.strength && lo.flex > hi.flex, JSON.stringify({ lo, hi }));
  assert.deepEqual([0.1, 0.4, 0.7, 0.95].map(intensityLabel), ['Light', 'Medium', 'Heavy', 'Heaviest']);
  assert.equal(presetTune(findVoicePreset('Hard Tune'), 1).speed, 0, 'Hard Tune is instant at full intensity');
  assert.ok(presetTune(findVoicePreset('Natural'), 1).speed >= 60, 'Natural stays slow');
});

/** a voice-like tone 30 cents sharp of A3 with ±45 cent vibrato, through a preset's pitch correction */
function tuneSpread(name, k = 0.85) {
  const sr = 44100, N = sr * 2, inp = new Float32Array(N); let ph = 0;
  for (let i = 0; i < N; i++) { const c = 30 + 45 * Math.sin(2 * Math.PI * 5.5 * i / sr), f = 220 * 2 ** (c / 1200); ph += 2 * Math.PI * f / sr; inp[i] = 0.3 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)); }
  const core = new AutoTuneCore(sr, presetTune(findVoicePreset(name), k, { key: 9, scale: 'major' })), out = new Float32Array(N);
  for (let o = 0; o < N; o += 128) core.process(inp.subarray(o, o + 128), out.subarray(o, o + 128));
  const cents = []; for (let o = sr * 0.6; o + 2048 < N; o += 512) { const r = yin(out.subarray(o, o + 2048), sr, { minFreq: 80, maxFreq: 600 }); if (r.freq > 0) cents.push(1200 * Math.log2(r.freq / 220)); }
  const m = cents.reduce((a, b) => a + b, 0) / cents.length;
  return { n: cents.length, mean: m, sd: Math.sqrt(cents.reduce((a, b) => a + (b - m) ** 2, 0) / cents.length), len: out.length };
}
test('voice presets SOUND different: Hard Tune flattens vibrato, Classic tightens it, Natural keeps it', () => {
  const hard = tuneSpread('Hard Tune'), rap = tuneSpread('Modern Rap'), classic = tuneSpread('Classic'), natural = tuneSpread('Natural');
  for (const r of [hard, rap, classic, natural]) assert.ok(r.n > 80, 'pitch tracked');
  assert.ok(hard.sd < 16 && rap.sd < 16, `hard/rap robotic (sd ${hard.sd.toFixed(1)} / ${rap.sd.toFixed(1)} cents)`);
  assert.ok(classic.sd > hard.sd + 4 && classic.sd < natural.sd - 5, `classic in between (${classic.sd.toFixed(1)})`);
  assert.ok(natural.sd > 24, `natural keeps the vibrato (${natural.sd.toFixed(1)})`);
  assert.ok(Math.abs(hard.mean) < 8 && natural.mean > 8, `hard snaps to A, natural only partly (${hard.mean.toFixed(1)} / ${natural.mean.toFixed(1)})`);
});

test('voice presets UI: picker sheet, presets not shown as a generic effect, monitor button, no other app named', () => {
  const ui = read('src/js/ui/autopitch.js');
  for (const s of ["title: 'Voice presets'", 'data-apvoice', 'Pitch Correction Intensity', 'data-apmon', 'applyVoicePreset', 'setVoiceIntensity']) assert.ok(ui.includes(s), s);
  for (const f of ['src/js/ui/autopitch.js', 'src/js/model/voice-presets.js', 'src/js/model/ai-help.js', 'src/js/ui/badges.js']) assert.ok(!/bandlab/i.test(read(f)), `no other app's brand in ${f}`);
});

/* ------------------------------------------------ 1 + 2. monitoring / buffers ------------------------------------- */
test('monitoring: own path mic -> preset chain -> master.final (never through the strip), follows edits', () => {
  const r = read('src/js/audio/recorder.js');
  assert.ok(/this\.monOut\.connect\(engine\.graph\?\.master\?\.final/.test(r), 'monitor ends at master.final (safety limiter after it)');
  assert.ok(!/monitor\.connect\(mode === 'direct' \? engine\.ctx\.destination : \(strip\?\.input/.test(r), 'no longer routed into the track strip');
  assert.ok(r.includes('buildChain(ctx, list, this.monitor, this.monOut)') && r.includes('updateMonitorFx') && r.includes('reattachMonitor'));
  const st = read('src/js/ui/studio.js');
  assert.ok(/export async function setMonitoring/.test(st) && st.includes("app.addEventListener('audiochange'"), 'studio toggles + live updates');
  assert.ok(st.includes("!app.settings.monitoring) recorder.close()"), 'the mic stays open while monitoring');
  const ma = read('android/app/src/main/java/com/lumalab/studio/MainActivity.kt'), man = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(ma.includes('onPermissionRequest') && ma.includes('RESOURCE_AUDIO_CAPTURE') && ma.includes('STREAM_MUSIC'));
  for (const p of ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS']) assert.ok(man.includes(`android.permission.${p}`), p);
  const rec = read('src/js/audio/recorder.js');
  assert.ok(/echoCancellation: !!processing\.echoCancellation/.test(rec), 'AEC/NS/AGC off unless the user turns them on');
});

test('audio buffer: Auto = low latency only while monitoring, stable playback buffer on the Android app', () => {
  assert.equal(resolveLatencyHint({ latencyHint: 'auto', monitoring: true }), 'interactive');
  assert.equal(resolveLatencyHint({ latencyHint: 'auto', monitoring: false }, { native: true }), 'playback');
  assert.equal(resolveLatencyHint({ latencyHint: 'auto' }), 'playback'); // 1.8.1: 'playback' in browsers too
  assert.equal(resolveLatencyHint({ latencyHint: 'auto', monitoring: true }, { btOutput: true }), 'playback', 'Bluetooth: bigger buffer');
  assert.equal(resolveLatencyHint({ latencyHint: 'auto', monitoring: true, monitorLowLatency: false }), 'playback');
  assert.equal(resolveLatencyHint({ latencyHint: 'playback', monitoring: true }), 'playback', 'a fixed choice is respected');
  assert.equal(resolveLatencyHint({}), 'playback');
  assert.ok(read('src/js/state.js').includes("latencyHint: 'auto'"));
});

/* ------------------------------------------------ 4. bug reports ------------------------------------------------ */
test('bug reports: founder inbox, steps + error log, Supabase row, mailto fallback', () => {
  assert.equal(BUG_INBOX, 'lumalabb1@gmail.com'); assert.equal(BUG_ENDPOINT, 'https://formsubmit.co/ajax/lumalabb1@gmail.com');
  const info = { app_version: 'LumaLab 1.7.3', platform: 'Android app', device: 'X6880' };
  const fd = buildReport({ message: 'no sound', info, steps: '1. tap monitor', log: 'TypeError: x' });
  assert.equal(fd.get('steps_to_reproduce'), '1. tap monitor'); assert.equal(fd.get('error_log'), 'TypeError: x'); assert.equal(fd.get('_captcha'), 'false');
  const row = reportRow({ message: 'm'.repeat(5000), email: 'a@b.co', info, steps: 's', log: 'l', hasShot: true, delivered: false });
  assert.equal(row.message.length, 4000); assert.equal(row.contact_email, 'a@b.co'); assert.equal(row.has_screenshot, true); assert.equal(row.platform, 'Android app');
  assert.match(mailtoUrl('Subj', 'Body'), /^mailto:lumalabb1@gmail\.com\?cc=jomarjohn00%40gmail\.com&subject=Subj&body=Body$/);
  const studio = read('src/js/ui/studio.js'); assert.ok(studio.includes('data-act="bug"'), 'Report a bug in the logo menu');
  assert.ok(read('src/js/ui/views.js').includes('openBugReport'), 'and in Settings');
});

test('crash log: errors are kept (max 30) for the report; noise is ignored', () => {
  errorLog.length = 0;
  for (let i = 0; i < 35; i++) recordError('error', new Error('boom ' + i));
  assert.equal(errorLog.length, 30); assert.match(logText(), /error: boom 34/);
  assert.ok(isNoise('ResizeObserver loop limit exceeded') && !isNoise('TypeError: cannot read x'));
  assert.ok(read('src/js/main.js').includes('installErrorCapture'));
});

/* ------------------------------------------------ 5. AI assistant ------------------------------------------------ */
test('AI: works without the Edge Function — own key, free endpoint, offline help', () => {
  assert.deepEqual(providerOrder({}), ['free', 'offline']);
  assert.deepEqual(providerOrder({ key: 'k', edge: true }), ['key', 'edge', 'free', 'offline']);
  assert.deepEqual(providerOrder({ provider: 'offline', key: 'k' }), ['offline']);
  assert.deepEqual(providerOrder({ free: false }), ['offline']);
  assert.match(offlineAnswer('free', 'I hear nothing when I turn on monitoring').reply, /headphones/i);
  assert.match(offlineAnswer('free', 'how do voice presets work?').reply, /Pitch Correction Intensity/);
  assert.match(offlineAnswer('free', 'how to export mp3').reply, /Export/);
  assert.match(offlineAnswer('free', 'xyzzy').reply, /Offline help/);
  const m = buildMessages('help', 'how?', { a: 1 }); assert.equal(m[0].role, 'system'); assert.match(m[1].content, /how to use the LumaLab app/);
  assert.equal(requestBody('fxchain', 'q', {}, 'm').max_tokens, 900);
  assert.equal(replyText({ choices: [{ message: { content: ' hi ' } }] }), 'hi'); assert.equal(replyText('plain'), 'plain');
  assert.equal(FREE_AI_URL, 'https://text.pollinations.ai/openai'); assert.ok(AI_TASKS.lyrics && AI_TASKS.fxchain);
  const fn = read('supabase/functions/ai-assistant/index.ts'); assert.ok(fn.includes('text.pollinations.ai') && fn.includes("help:"), 'Edge Function works without secrets');
  assert.ok(read('supabase/functions/ai-assistant/README.md').includes('supabase functions deploy ai-assistant'));
  const cloud = read('src/js/cloud.js'); assert.ok(cloud.includes('export const aiSettings') && cloud.includes("via: 'offline'"));
});

/* ------------------------------------------------ 6. badges ------------------------------------------------ */
test('badges: applications (Verified / Beta Tester / Community / Platform Authority) are checked like the database', () => {
  assert.deepEqual(APPLY_BADGES.map(b => b.key), ['verified', 'beta_tester', 'community_contributor', 'platform_authority']);
  for (const b of APPLY_BADGES) assert.ok(BADGES[b.key], b.key);
  assert.equal(applicationError({ badge: 'beta_tester', reason: 'I love testing' }), '');
  assert.match(applicationError({ badge: 'beta_tester', reason: 'x'.repeat(301) }), /300/);
  assert.match(applicationError({ badge: 'verified', reason: 'I release music monthly' }), /specialty/);
  assert.match(applicationError({ badge: 'verified', reason: 'I release music monthly', specialty: 'rapper' }), /portfolio/);
  assert.equal(applicationError({ badge: 'verified', reason: 'I release music monthly', specialty: 'rapper', portfolio_links: ['https://x.io'] }), '');
  assert.match(applicationError({ badge: 'community_contributor', reason: 'help', specialty: 'other' }), /more/);
  assert.deepEqual(parseLinks('soundcloud.com/me, https://youtube.com/@me https://youtube.com/@me nope'), ['https://soundcloud.com/me', 'https://youtube.com/@me']);
  assert.deepEqual(splitBody('beta_tester:Beta Tester'), ['beta_tester', 'Beta Tester']);
});

test('badges: migration has offers (pending → accept/decline), applications, founder review, bug_reports + RLS', () => {
  const sql = read('supabase/migrations/20261229120000_v173_badges_bugs.sql'), schema = read('supabase/schema.sql');
  for (const s of ["'pending', 'declined'", 'function public.give_badge(p_username text', 'function public.respond_badge', 'function public.my_badge_offers', 'create table if not exists public.badge_applications',
    'function public.review_badge_application', 'function public.badge_application_queue', 'create table if not exists public.bug_reports', "'badge_offer', 'badge_reply', 'badge_application'",
    "'release_like', 'release_comment', 'comment_reply'", 'enable row level security']) assert.ok(sql.includes(s), s);
  assert.ok(schema.includes('20261229120000_v173_badges_bugs.sql'), 'schema.sql includes 1.7.3');
  const ui = read('src/js/ui/badges.js');
  for (const s of ['data-accept', 'data-decline', 'data-approve', 'data-deny', 'Give a badge', 'Why should you be verified?'.slice(0, 10)]) assert.ok(ui.includes(s) || read('src/js/model/badge-apply.js').includes(s), s);
  assert.ok(read('src/js/ui/social.js').includes('data-bacc'), 'Accept / Decline right in Notifications');
  assert.ok(read('src/js/audio/native.js').includes('LocalNotifications') && JSON.parse(read('package.json')).dependencies['@capacitor/local-notifications'], 'Android notification');
});
