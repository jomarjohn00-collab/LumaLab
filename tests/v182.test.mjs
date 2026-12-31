// LumaLab 1.8.2 unit tests: crackle root causes (scheduling lead follows the output buffer, per-chain dry delay, ramped
// recorder gains, adaptive buffer + underrun watch, Android renderer priority / wake lock), fast take saving + the
// background sync queue, moderation (rules, migration shape, client wiring), phone layout fixes (menu placement,
// v182.css), version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// a stand-in AudioContext so isLive() sees a "live" context in Node
globalThis.AudioContext = class { constructor(o = {}) { this.currentTime = 1; this.baseLatency = o.baseLatency; } };
const { lead, when, LOOKAHEAD } = await import('../src/js/audio/effects.js');
const { resolveLatencyHint, tooManyGlitches, glitchCount } = await import('../src/js/audio/bluetooth.js');
const Q = await import('../src/js/model/sync-queue.js');
const R = await import('../src/js/model/moderation-rules.js');
const { menuPlace } = await import('../src/js/ui/dom.js');

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('crackle: live events are scheduled at least one output buffer ahead (lead follows baseLatency, capped)', () => {
  assert.equal(lead({ currentTime: 0 }), 0, 'offline renders: exact times');
  assert.equal(lead(new AudioContext({})), LOOKAHEAD, 'unknown buffer: the old 6 ms minimum');
  assert.ok(Math.abs(lead(new AudioContext({ baseLatency: 0.08 })) - 0.084) < 1e-9, '80 ms Android playback buffer → 84 ms lead');
  assert.equal(lead(new AudioContext({ baseLatency: 0.5 })), 0.12, 'capped at 120 ms');
  assert.ok(Math.abs(when(new AudioContext({ baseLatency: 0.02 })) - 1.024) < 1e-9);
  const e = read('src/js/audio/engine.js');
  for (const bad of ['currentTime + 0.003;', 'currentTime + 0.003, end', 'earliest: at ?? this.ctx.currentTime + 0.02 }', 'earliest: now + 0.005 }', 'const t = ctx.currentTime + 0.005;']) assert.ok(!e.includes(bad), `engine no longer schedules "${bad}" (in the past with a big buffer)`);
  assert.match(e, /lead\(\) \{ return this\.ctx \? leadOf\(this\.ctx\) : 0; \}/);
  assert.match(e, /this\.ctx\.currentTime \+ ld \+ Math\.max\(0\.06, this\.graph\.maxLatency\(this\.project\) \+ 0\.01\)/, 'pre-roll includes the buffer');
  assert.match(e, /currentTime \+ this\.lead\(\) \+ 0\.003 : 0; \/\/ 1\.8\.2/, 'click-free stop fades start in the future');
  const r = read('src/js/audio/recorder.js');
  assert.ok(!/setTargetAtTime\([^)]*engine\.ctx\.currentTime/.test(r) && !/setTargetAtTime\([^)]*, ctx\.currentTime/.test(r), 'recorder gain / monitor ramps start ahead of the buffer');
});

test('crackle: each FX chain has its own dry delay — no delay-time jump on a live rebuild', () => {
  const g = read('src/js/audio/graph.js');
  assert.ok(!/dryDelay\.delayTime\.value\s*=/.test(g), 'the shared dry delay is never re-timed');
  assert.match(g, /const dd = this\.ctx\.createDelay\(1\); dd\.delayTime\.value = b\.latency;/);
  assert.match(g, /old\.dd\?\.disconnect\(\)/, 'the retired chain takes its delay with it');
  assert.match(g, /obj\.dryDelay = ctx\.createGain\(\)/);
});

test('crackle: adaptive buffer — heavy monitoring or a glitchy phone uses "balanced"; underrun watch thresholds', () => {
  assert.equal(resolveLatencyHint({ monitoring: true }), 'interactive', 'light monitoring keeps the smallest buffer');
  assert.equal(resolveLatencyHint({ monitoring: true }, { heavyMonitor: true }), 'balanced', 'AutoPitch / style monitoring');
  assert.equal(resolveLatencyHint({ monitoring: true }, { glitchy: true }), 'balanced');
  assert.equal(resolveLatencyHint({}), 'playback'); assert.equal(resolveLatencyHint({ latencyHint: 'interactive' }, { heavyMonitor: true }), 'interactive', 'a fixed choice is respected');
  assert.ok(tooManyGlitches(3, 30)); assert.ok(!tooManyGlitches(2, 5)); assert.ok(!tooManyGlitches(3, 600), 'rare glitches over 10 min do not switch');
  assert.equal(glitchCount({ playbackStats: { underrunEvents: 4 } }), 4); assert.equal(glitchCount({ playoutStats: { fallbackFramesEvents: 2 } }), 2); assert.equal(glitchCount({}), null);
  const s = read('src/js/state.js'); assert.match(s, /heavyMonitor: heavyMonitor\(s\), glitchy: isGlitchy\(\)/);
  assert.match(read('src/js/main.js'), /watchGlitches\(engine/);
});

test('crackle: Android keeps the WebView renderer important and the CPU awake while audio runs', () => {
  const k = read('android/app/src/main/java/com/lumalab/studio/LumaAudioPlugin.kt');
  assert.match(k, /setRendererPriorityPolicy\(WebView\.RENDERER_PRIORITY_IMPORTANT, !on\)/);
  const sv = read('android/app/src/main/java/com/lumalab/studio/LumaAudioService.kt');
  assert.match(sv, /PARTIAL_WAKE_LOCK/); assert.match(sv, /wake\?\.release\(\)/); assert.match(sv, /holdWake\(\)\n\s*return START_NOT_STICKY/);
});

test('takes save quickly: clip first, full copy right after, backup dropped only after the write, then background sync', () => {
  const st = read('src/js/ui/studio.js'), i = st.indexOf('async function finishRecording'), f = st.slice(i, st.indexOf('\n}\n', i));
  assert.ok(f.indexOf('engine.cacheBuffer(id, buf)') < f.indexOf('store.putAudio('), 'playable from memory before the write');
  assert.ok(f.indexOf('store.putAudio(') < f.indexOf('recorder.discardBackup(res.takeId); // the take is safely stored'), 'backup kept until stored');
  assert.match(f, /queueSync\(app\.project\?\.id, \{ soon: true \}\)/);
  assert.match(read('src/js/store/db.js'), /async setCloudMeta\(id, cloud\)/);
});

test('sync queue: enqueue / back-off / conflict / status', () => {
  let q = Q.enqueue([], 'p1', 1000, 1500); assert.deepEqual(q.map(x => [x.id, x.next]), [['p1', 2500]]);
  q = Q.enqueue(q, 'p1', 1000, 0); assert.equal(q.length, 1); assert.equal(q[0].next, 1000, 'brought forward, not duplicated');
  assert.equal(Q.due(q, 999).length, 0); assert.equal(Q.due(q, 1000).length, 1);
  q = Q.markFailed(q, 'p1', 'network', 1000); assert.equal(q[0].tries, 1); assert.equal(q[0].next, 3000, '2 s after the first failure');
  q = Q.markFailed(q, 'p1', 'network', 3000); assert.equal(q[0].next, 7000, '4 s after the second');
  assert.equal(Q.backoffMs(30), Q.MAX_BACKOFF_MS); assert.ok(Q.backoffMs(1, 1) <= 2400);
  assert.equal(Q.syncState({ queue: q, id: 'p1', signedIn: true }), 'error');
  assert.equal(Q.syncState({ queue: q, id: 'p1', signedIn: true, online: false }), 'offline');
  assert.equal(Q.syncState({ queue: q, id: 'p1', signedIn: true, syncing: 'p1' }), 'syncing');
  assert.equal(Q.syncState({ queue: q, id: 'p1', signedIn: false }), 'local');
  let c = Q.markConflict(q, 'p1'); assert.equal(Q.due(c, 1e12).length, 0, 'a conflict never auto-retries'); assert.equal(Q.syncState({ queue: c, id: 'p1', signedIn: true }), 'conflict');
  assert.equal(Q.enqueue(c, 'p1', 0)[0].conflict, true, 'new edits do not clear a conflict'); c = Q.clearConflict(c, 'p1'); assert.equal(c[0].conflict, false);
  assert.equal(Q.syncState({ queue: Q.markDone(q, 'p1'), id: 'p1', signedIn: true }), 'synced');
  assert.ok(Q.needsUpload({ updated: 10000, cloud: { syncedAt: 1000, role: 'owner' } })); assert.ok(!Q.needsUpload({ updated: 10000, cloud: { syncedAt: 1000, role: 'viewer' } })); assert.ok(!Q.needsUpload({ updated: 10000 }));
  const mem = new Map(), st = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  Q.saveQueue(q, st); assert.deepEqual(Q.loadQueue(st), q); st.setItem(Q.SYNC_KEY, '{bad'); assert.deepEqual(Q.loadQueue(st), []);
  for (const k of ['local', 'synced', 'pending', 'syncing', 'offline', 'error', 'conflict']) assert.ok(Q.SYNC_LABEL[k]);
  const s = read('src/js/sync.js'); assert.match(s, /addEventListener\?\.\('online'/); assert.match(s, /needsUpload\(p\)/); assert.match(s, /e\?\.code === 'conflict'/);
  assert.match(read('src/js/main.js'), /import\('\.\/sync\.js'\)\.then\(m => m\.startSync\(\)\)/);
});

test('moderation rules: appeal form, install id, fingerprint, bell texts', () => {
  assert.ok(R.appealError('short')); assert.equal(R.appealError('I am sorry, it will not happen again.'), null); assert.ok(R.appealError('x'.repeat(1001)));
  assert.match(R.newInstallId(), /^[0-9a-f]{32}$/); assert.notEqual(R.newInstallId(), R.newInstallId());
  assert.equal(R.hash64('abc'), 'e71fa2190541574b'); assert.equal(R.hash64(R.fingerprintSource({ ua: 'x', sw: 412 })).length, 16);
  for (const k of ['manual', 'spam', 'reports', 'ban_evasion']) assert.ok(R.banKindText(k).length > 10);
  assert.match(R.moderationNote('ban_appeal', '@bad', 'please'), /appealed their ban/); assert.match(R.moderationNote('auto_ban', '@x', 'spam|Automatic ban: too many follows'), /too many follows/);
  assert.equal(R.moderationNote('follow', 'a', ''), null);
  assert.match(R.moderationNote('ban_lifted', 'a', '<b>', s => s.replace(/</g, '&lt;')), /&lt;b>/, 'body is escaped');
});

test('moderation: migration is re-runnable, RLS on, security-definer functions, auto-bans, schema.sql + SQL tests include it', () => {
  const m = read('supabase/migrations/20261231180000_v182_moderation.sql');
  for (const t of ['bans', 'device_links', 'ban_appeals', 'abuse_events', 'moderation_settings']) {
    assert.match(m, new RegExp(`create table if not exists public\\.${t} \\(`)); assert.match(m, new RegExp(`alter table public\\.${t} enable row level security`));
  }
  for (const f of ['is_banned', 'my_ban_status', 'register_device', 'submit_ban_appeal', 'ban_user', 'unban_user', 'review_ban_appeal', 'ban_list', 'ban_appeal_queue', 'moderation_guard', 'moderation_reports_check']) assert.match(m, new RegExp(`create or replace function public\\.${f}\\(`));
  assert.ok(!/create table public\./.test(m) && !/create policy (?![\s\S]*drop policy)/.test(''), 'idempotent DDL');
  assert.equal((m.match(/create policy/g) || []).length, (m.match(/drop policy if exists/g) || []).length, 'every policy is dropped first');
  assert.match(m, /is_app_admin\(me\)/, 'admins = the 1.6.8 owner / admin mechanism'); assert.match(m, /'ban_evasion'/); assert.match(m, /'ban_appeal', 'auto_ban', 'ban_flag', 'ban_lifted', 'ban_appeal_declined'/);
  assert.ok(read('supabase/schema.sql').includes(m.trim()), 'schema.sql includes the 1.8.2 migration');
  assert.match(read('tests/sql/run.sh'), /v182_moderation\.test\.sql/);
  const ui = read('src/js/ui/social.js'); assert.match(ui, /data-apacc=/); assert.match(ui, /data-apdec=/); assert.match(ui, /openModeration/);
  const b = read('src/js/ui/banscreen.js'); assert.match(b, /Send appeal/); assert.match(b, /Sign out/); assert.match(b, /Unban/);
  assert.match(read('src/js/moderation.js'), /rpc\('register_device', \{ p_device: installId\(\), p_fingerprint: deviceFingerprint\(\) \}\)/);
  assert.match(read('src/js/main.js'), /import\('\.\/moderation\.js'\)\.then\(m => m\.enforce\(\)\)/);
});

test('phone layout: menus open inside the screen below the status bar; v182.css fixes are in place', () => {
  const box = { top: 24, bottom: 800 - 16, left: 0, right: 360 };
  // a 17-item menu (850 px) from a button near the top: pinned below the status bar, capped and scrolling
  let [top, left, maxH] = menuPlace({ top: 120, bottom: 160, left: 300, right: 340 }, 220, 850, box);
  assert.equal(top, 32); assert.equal(maxH, 800 - 16 - 8 - 32); assert.ok(left >= 8 && left + 220 <= 352);
  // a short menu near the bottom opens above its button
  [top] = menuPlace({ top: 700, bottom: 740, left: 10, right: 50 }, 220, 200, box); assert.equal(top, 700 - 6 - 200);
  // and below when there is room
  [top, left] = menuPlace({ top: 100, bottom: 140, left: 10, right: 50 }, 220, 200, box); assert.equal(top, 146); assert.equal(left, 8);
  const css = read('src/css/v182.css');
  for (const s of ['.sheet-body { overflow-x: hidden;', '.vs7 .vs7-knobwrap, .vs7 .vs8-amt { flex: 1 0 auto; min-height: 0;', '.mixer.mx8 { grid-template-columns: minmax(0, 1fr);', '.st-main:has(> .mx8) { overflow-x: hidden; }', '.clipmenu .cm-two.big { grid-template-columns: 1fr 1fr; }', '.fxai-quick .btn { white-space: normal;', '.popmenu button { min-height: 44px; }']) assert.ok(css.includes(s), s);
  assert.match(read('src/index.html'), /href="css\/v182\.css"/);
  assert.match(read('src/js/ui/studio.js'), /main\.scrollLeft = 0; \/\/ 1\.8\.2/);
  for (const f of ['src/css/v182.css', 'src/js/ui/banscreen.js', 'src/js/sync.js', 'src/js/moderation.js']) assert.ok(!/bandlab/i.test(read(f)), `${f}: LumaLab only`);
});

test('version 1.8.x everywhere, in sync (1.8.3: not pinned)', () => {
  const ver = JSON.parse(read('package.json')).version; assert.match(ver, /^1\.8\.\d+$/);
  assert.equal(JSON.parse(read('package-lock.json')).version, ver);
  assert.ok(read('src/js/theme.js').includes(`VERSION = '${ver}'`));
  assert.match(read('android/app/build.gradle'), /versionCode 108\d\d/); assert.ok(read('android/app/build.gradle').includes(`versionName "${ver}"`));
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.2 — 2026-12-31/m);
  assert.match(read('README.md'), new RegExp(`Version \\*\\*${ver.replace(/\./g, '\\.')}\\*\\*`));
});
