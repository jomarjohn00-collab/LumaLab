// LumaLab 1.8.3 unit tests: multitrack lanes, Vocal Styles preset cards + Blend, AutoPitch "Style" pill + preset icons,
// device bans that survive clearing app data (Android hashed ANDROID_ID, migration, client wiring), instant cloud sync
// of new projects, LumaLab AI project actions (one undo step each), Clip AI panels that fit a phone, version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createProject, createTrack } from '../src/js/model/project.js';
import { parseAction, applyAction, checkAction, findTrack, actionLabel, noteIndex } from '../src/js/model/ai-actions.js';
import { normTune, tuneBlend, tuneChain, setTuneStyle, tuneCorrects, VOCAL_STYLES, STYLE_CATEGORIES } from '../src/js/model/tune.js';
import { styleArt, seedOf } from '../src/js/model/style-art.js';
import { DEVICE_SALT, isDeviceHash, registerArgs, banKindText, banTitle, missingFn } from '../src/js/model/moderation-rules.js';
import { autoSyncMode } from '../src/js/model/sync-queue.js';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const song = () => { const p = createProject('T'); createTrack(p, 'audio', 'Vocals'); createTrack(p, 'drums', 'Drums'); return p; };

test('version 1.8.3 / 10803 everywhere', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.8.3');
  assert.equal(JSON.parse(read('package-lock.json')).version, '1.8.3');
  assert.match(read('src/js/theme.js'), /VERSION = '1\.8\.3'/);
  assert.match(read('android/app/build.gradle'), /versionCode 10803/); assert.match(read('android/app/build.gradle'), /versionName "1\.8\.3"/);
  assert.match(read('CHANGELOG.md'), /^## 1\.8\.3 — 2026-12-31/m);
  assert.match(read('README.md'), /Version \*\*1\.8\.3\*\*/);
  assert.match(read('INSTALLATION.md'), /20261231200000_v183_device_ban\.sql/);
});

/* ---------------- 1. multitrack view + Vocal Styles cards / Blend + AutoPitch pill ---------------- */
test('multitrack lanes: header beside each lane with colour, name, M / S and a volume slider; phones keep it', () => {
  const st = read('src/js/ui/studio.js'), css = read('src/css/v183.css');
  assert.match(st, /class="tl-inner mt /);
  assert.match(st, /class="ll-range mt-vol" min="0" max="1\.5" step="0\.01" value="\$\{t\.volume\}" data-tvol/);
  assert.match(st, /data-act="mute" aria-label="Mute \$\{esc\(t\.name\)\}" aria-pressed/);
  assert.match(st, /const headPref = \(\) => app\.settings\.trackHeader \|\| 'wide';/, 'phones show the full lane header by default');
  assert.match(st, /e\.target\.closest\('input'\)\) return; \/\/ 1\.8\.3/, 'no long-press menu from the volume slider');
  assert.match(st, /drawPeaks\(cv, peaksFor\(c\.audioId, buf\)/, 'clips use the existing waveform renderer');
  for (const s of ['grid-template-areas: "ic nm nm fx" "ms ms vol vol"', 'box-shadow: inset 4px 0 0 var(--c)', '.mt-vol { display: block; grid-area: vol']) assert.ok(css.includes(s), s);
  assert.match(read('src/index.html'), /href="css\/v183\.css"/);
});

test('Vocal Styles: generated art per preset (stable, category colour family, motif), cards + Blend in the panel, no toast', () => {
  const cat = id => STYLE_CATEGORIES.find(c => c.id === id);
  const a1 = styleArt({ id: 'ocean' }, cat('hiphop')), a2 = styleArt({ id: 'ocean' }, cat('hiphop')), b = styleArt({ id: 'stone' }, cat('hiphop'));
  assert.deepEqual(a1, a2, 'same art on every render / device'); assert.notEqual(a1.a + a1.svg, b.a + b.svg, 'different styles look different');
  for (const s of VOCAL_STYLES) { const x = styleArt(s, cat(s.cat)); assert.match(x.a, /^#[0-9a-f]{6}$/); assert.match(x.b, /^#[0-9a-f]{6}$/); assert.match(x.svg, /^<svg [^>]*aria-hidden="true"/); assert.ok(x.svg.length > 200, s.id); }
  assert.match(styleArt({ id: 'x' }, cat('hiphop')).svg, /<path d="M[^"]+Z"/, 'Hip Hop: flames'); assert.match(styleArt({ id: 'x' }, cat('essentials')).svg, /<circle/, 'Essentials: dots');
  assert.match(styleArt({ id: 'x' }, cat('hyperpop')).svg, /<line/, 'Hyperpop: rays'); assert.match(styleArt({ id: 'x' }, cat('scifi')).svg, /fill="none"/, 'Sci-Fi: waves');
  assert.equal(seedOf('a'), seedOf('a'));
  const v = read('src/js/ui/vocalstyles.js');
  assert.match(v, /class="vs7-st vs9-card/); assert.match(v, /<span class="vs9-art" aria-hidden="true">\$\{art\.svg\}<\/span><span class="vs7-ic">/);
  assert.match(v, /data-vsblend aria-label=/); assert.match(v, /min="0" max="100" step="1" value="\$\{Math\.round\(x\.blend \* 100\)\}" data-vsblend/);
  assert.match(v, /on && sel && !tuneCorrects\(x\) \?/, 'Blend only for non-Classic presets');
  assert.ok(!/toast\(`\$\{st\.name\}`/.test(v), 'picking a style shows no toast over the description');
  assert.match(v, /vs7-desc" data-vsdesc role="status" aria-live="polite"/);
  assert.match(v, /data-vsamt/, 'the Style Intensity control is kept');
});

test('Blend: track.tune.blend 0–1 (default 1), Classic always 100 %, never adds pitch correction, graph dry/wet around Tune', () => {
  const p = song(), t = p.tracks[0];
  assert.equal(normTune({}).blend, 1); assert.equal(normTune({ blend: 0.333 }).blend, 0.33); assert.equal(normTune({ blend: 7 }).blend, 1); assert.equal(normTune({ blend: -1 }).blend, 0);
  setTuneStyle(t, 'ocean', p); t.tune = normTune({ ...t.tune, blend: 0.4 }, p);
  assert.equal(tuneBlend(t.tune), 0.4); const ids = tuneChain(t).map(f => f.id).join();
  assert.ok(!tuneChain(t).some(f => f.type === 'autotune' || f.type === 'pitchcorrect'), 'Ocean never corrects pitch');
  t.tune = normTune({ ...t.tune, blend: 0.9 }, p); assert.equal(tuneChain(t).map(f => f.id).join(), ids, 'Blend does not rebuild the chain');
  setTuneStyle(t, 'classic', p); t.tune.blend = 0.2; assert.ok(tuneCorrects(t.tune)); assert.equal(tuneBlend(t.tune), 1, 'Classic plays at 100 %');
  assert.equal(tuneBlend({ enabled: false, blend: 0.1 }), 1, 'off = no blend');
  const g = read('src/js/audio/graph.js');
  assert.match(g, /a = buildChain\(this\.ctx, tunePart, gate, tw\); tw\.connect\(mid\);/);
  assert.match(g, /if \(bl < 1\) \{ tdd = this\.ctx\.createDelay\(1\); tdd\.delayTime\.value = a\.latency; gate\.connect\(tdd\)\.connect\(td\)\.connect\(mid\); \}/, 'dry side latency-matched, only below 100 %');
  assert.match(g, /\(tb < 1\) !== !!s\.chain\?\.tdd\) this\._rebuild\(s, fx\)/, 'crossing 100 % rebuilds (crossfaded)');
  assert.match(g, /if \(s\.chain\?\.tw\) \{ set\(s\.chain\.tw\.gain, s\.chain\.tdd \? tb : 1\); set\(s\.chain\.td\.gain, s\.chain\.tdd \? 1 - tb : 0\); \}/, 'smoothed gain change below 100 %');
  assert.ok(g.includes('mid.connect(dd).connect(obj.dryDelay)'), '1.8.2 FX dry path untouched');
});

test('AutoPitch pill: Off / On (Classic) / Style (other styles) without enabling pitch correction; preset icons', () => {
  const st = read('src/js/ui/studio.js'), css = read('src/css/v183.css');
  assert.match(st, /export function apPillState\(tune\) \{ if \(!tune\?\.enabled\) return 'off'; return tuneCorrects\(tune\) \? 'on' : 'style'; \}/);
  assert.match(st, /AP_PILL_LABEL = \{ off: 'Off', on: 'On', style: 'Style' \}/);
  assert.ok(css.includes(`.tool.ap-pill[data-ap-state="style"] .ap-dot .tune-badge::before { content: 'Style'; }`));
  const p = song(), t = p.tracks[0]; setTuneStyle(t, 'modernRap', p);
  assert.ok(t.tune.enabled && !tuneCorrects(t.tune), 'a non-Classic style is on but does not correct');
  const ap = read('src/js/ui/autopitch.js');
  assert.ok(!ap.includes("esc(x.name.slice(0, 1))"), 'no first-letter placeholders'); assert.match(ap, /genrePresetIcon\(x\.name, x\.desc\)/);
});

/* ---------------- 2. device ban ---------------- */
test('device id: Android hashes ANDROID_ID with SHA-256 + the app salt (same salt in JS); register args; texts', () => {
  const k = read('android/app/src/main/java/com/lumalab/studio/LumaAudioPlugin.kt');
  assert.match(k, /Settings\.Secure\.getString\(context\.contentResolver, Settings\.Secure\.ANDROID_ID\)/);
  assert.match(k, /MessageDigest\.getInstance\("SHA-256"\)/); assert.match(k, /fun getDeviceId\(call: PluginCall\)/);
  assert.ok(k.includes(`const val DEVICE_SALT = "${DEVICE_SALT}"`), 'Kotlin and JS salt match');
  assert.match(k, /sha256Hex\("\$DEVICE_SALT:\$raw"\)/);
  const h = createHash('sha256').update(`${DEVICE_SALT}:abc123`).digest('hex'); assert.ok(isDeviceHash(h)); assert.ok(!isDeviceHash('abc')); assert.ok(!isDeviceHash(h.toUpperCase()));
  assert.deepEqual(registerArgs('inst', 'fp', h), { p_device: 'inst', p_fingerprint: 'fp', p_hw: h });
  assert.deepEqual(registerArgs('inst', 'fp', null), { p_device: 'inst', p_fingerprint: 'fp' }, 'web: the 1.8.2 call');
  assert.ok(banKindText('device').includes('clearing the app data')); assert.equal(banTitle({ kind: 'device' }), 'This device is banned'); assert.equal(banTitle({ kind: 'spam' }), 'Your account is banned');
  assert.ok(missingFn({ message: 'Could not find the function public.register_device(p_device, p_fingerprint, p_hw)' }));
});

test('device ban client: hardware id sent, signed-out check, sign-in guard, ban screen, web fallback kept', () => {
  const m = read('src/js/moderation.js');
  assert.match(m, /c\.rpc\('register_device', registerArgs\(installId\(\), deviceFingerprint\(\), hw\)\)/);
  assert.match(m, /rpc\('device_ban_status', \{ p_device: installId\(\), p_hw: await hardwareId\(\) \}\)/);
  assert.match(m, /export async function guardSignIn\(\)/); assert.match(m, /localStorage\.setItem\(INSTALL_KEY, id\)/); assert.match(m, /document\.cookie = `ll_inst=/);
  assert.match(read('src/js/audio/native.js'), /await p\.getDeviceId\(\)/);
  const a = read('src/js/ui/account.js'); assert.match(a, /if \(mode === 'in' \|\| mode === 'up'\) await guardDevice\(\);/); assert.match(a, /await guardDevice\(\); await auth\.google\(\);/);
  assert.match(read('src/js/main.js'), /m\.enforce\(\)\)\.catch\(\(\) => \{ \}\); \}\); \/\/ 1\.8\.3: signed out on a banned device/);
  const b = read('src/js/ui/banscreen.js'); assert.match(b, /function renderDevice\(s\)/); assert.match(b, /Sign in to appeal/);
});

test('device ban migration: new file, re-runnable, private helpers, both register_device forms, in schema.sql + SQL tests', () => {
  const m = read('supabase/migrations/20261231200000_v183_device_ban.sql');
  assert.match(m, /alter table public\.device_links add column if not exists hw_hash text;/);
  assert.match(m, /drop constraint if exists device_links_hw_hash_check/); assert.match(m, /create index if not exists device_links_hw/);
  assert.ok(!/create table public\./.test(m) && !/create function /.test(m), 'only create or replace / if not exists');
  assert.match(m, /create or replace function public\.register_device\(p_device text, p_fingerprint text, p_hw text\)/);
  assert.match(m, /create or replace function public\.register_device\(p_device text, p_fingerprint text default null\)/);
  assert.match(m, /grant execute on function public\.device_ban_status\(text, text\) to anon, authenticated;/);
  assert.match(m, /revoke all on function public\.device_banned_by\(text, text, uuid\) from public, anon, authenticated;/);
  assert.match(m, /kind = 'ban_evasion' and lifted_at is not null/, 'an admin decision sticks');
  assert.ok(read('supabase/schema.sql').includes(m.trim()), 'schema.sql includes the 1.8.3 migration');
  assert.match(read('tests/sql/run.sh'), /v183_device_ban\.test\.sql/);
});

/* ---------------- 3. new projects sync right away ---------------- */
test('cloud sync: a new project is queued at once (create / first save) when signed in; edits after they settle', () => {
  assert.equal(autoSyncMode({ id: 'p' }, { signedIn: true }), 'soon');
  assert.equal(autoSyncMode({ id: 'p' }, { signedIn: false }), false);
  assert.equal(autoSyncMode({ id: 'p' }, { signedIn: true, autoSync: false }), false, '"Back up new projects" off');
  assert.equal(autoSyncMode({ id: 'p', cloud: { role: 'owner' } }, { signedIn: true }), 'later');
  assert.equal(autoSyncMode({ id: 'p', cloud: { role: 'viewer' } }, { signedIn: true }), false);
  assert.equal(autoSyncMode(null, { signedIn: true }), false);
  assert.match(read('src/js/state.js'), /import\('\.\/sync\.js'\)\.then\(m => m\.syncNewProject\(p\.id\)\)/);
  const s = read('src/js/sync.js'); assert.match(s, /export async function syncNewProject\(id\)/); assert.match(s, /m = autoSyncMode\(p, \{ signedIn, autoSync: app\.settings\?\.cloudAutoSync \}\); if \(m\) queueSync\(p\.id, \{ soon: m === 'soon' \}\)/);
});

/* ---------------- 4. LumaLab AI project actions ---------------- */
test('AI actions: parse commands, leave questions alone', () => {
  assert.deepEqual(parseAction('Set the BPM to 92'), { act: 'bpm', bpm: 92 }); assert.deepEqual(parseAction('make it 140 bpm'), { act: 'bpm', bpm: 140 });
  assert.deepEqual(parseAction('key to F# minor'), { act: 'key', key: 6, scale: 'minor' }); assert.equal(noteIndex('Bb'), 10); assert.equal(noteIndex('H'), null);
  assert.deepEqual(parseAction('add a bass track called Low End'), { act: 'add', type: 'bass', name: 'Low End' });
  assert.deepEqual(parseAction('remove track 2'), { act: 'remove', track: '2' });
  assert.deepEqual(parseAction('rename track 1 to Hook'), { act: 'rename', track: '1', name: 'Hook' });
  assert.deepEqual(parseAction('can you mute the drums'), { act: 'mute', on: true, track: 'drums' });
  assert.deepEqual(parseAction('unsolo vocals'), { act: 'solo', on: false, track: 'vocals' });
  assert.deepEqual(parseAction('turn the volume of track 2 to 60%'), { act: 'volume', volume: 0.6, track: '2' });
  assert.deepEqual(parseAction('apply Ocean to vocals'), { act: 'style', style: 'ocean', track: 'vocals' });
  assert.deepEqual(parseAction('master it with Warm'), { act: 'master', preset: 'Warm' }); assert.deepEqual(parseAction('mastering off'), { act: 'masteroff' });
  for (const q of ['What does the Classic style do?', 'How do I hear myself while recording?', 'My voice sounds muddy', 'make a trap beat', 'master my song']) assert.equal(parseAction(q), null, q);
});

test('AI actions: apply on the project (one commit each in the chat), styles never auto-tune except Classic', () => {
  const p = song(), o = { selected: p.tracks[0].id };
  assert.match(applyAction(p, parseAction('set bpm to 92'), o), /92 BPM/); assert.equal(p.bpm, 92);
  applyAction(p, parseAction('key to A minor'), o); assert.equal(p.key, 9); assert.equal(p.scale, 'minor');
  applyAction(p, parseAction('add a bass track'), o); assert.equal(p.tracks.length, 3); assert.equal(p.tracks[2].type, 'bass');
  applyAction(p, parseAction('mute the drums'), o); assert.equal(findTrack(p, 'drums').mute, true);
  applyAction(p, parseAction('solo track 1'), o); assert.equal(p.tracks[0].solo, true);
  applyAction(p, parseAction('vocals volume 70%'), o); assert.equal(p.tracks[0].volume, 0.7);
  applyAction(p, parseAction('apply Stone to vocals'), o); assert.equal(p.tracks[0].tune.style, 'stone'); assert.ok(!tuneChain(p.tracks[0]).some(f => f.type === 'autotune'));
  applyAction(p, parseAction('use the Classic style'), o); assert.ok(tuneCorrects(p.tracks[0].tune), 'Classic corrects');
  applyAction(p, parseAction('master it with Loud'), o); assert.deepEqual([p.mastering.enabled, p.mastering.preset], [true, 'Loud']);
  applyAction(p, parseAction('rename track 1 to Hook'), o); assert.equal(p.tracks[0].name, 'Hook');
  applyAction(p, parseAction('delete the bass track'), o); assert.equal(p.tracks.length, 2);
  const bad = checkAction(p, parseAction('mute the trumpet'), o); assert.equal(bad.ok, false); assert.match(bad.reply, /couldn't find/);
  assert.equal(checkAction(p, { act: 'style', style: 'ocean', track: 'drums' }, o).ok, false, 'styles only on audio tracks');
  assert.equal(actionLabel({ act: 'bpm' }), 'AI: tempo');
  const c = read('src/js/ui/aichat.js');
  assert.match(c, /commit\(actionLabel\(a\), p => \{ reply = applyAction\(p, a, o\); \}\);/, 'one undo step');
  assert.ok(c.indexOf('parseAction(text)') < c.indexOf('intentOf(text)') && c.indexOf('intentOf(text)') < c.indexOf("askAI(task, text"), 'order: project action → song starter → AI fallback chain');
});

/* ---------------- 5. small fixes: Clip AI panels on phones ---------------- */
test('Clip AI panels: full phone width, clear of the clip toolbar, padded, text and buttons wrap', () => {
  const c = read('src/js/ui/clipai.js'), css = read('src/css/v183.css');
  assert.match(c, /const w = isPanel && innerWidth < 600 \? innerWidth - 16 :/);
  assert.match(c, /document\.querySelector\('\.clipbar:not\(\[hidden\]\)'\)/);
  for (const s of ['.clipmenu.ai-pop { overflow-x: hidden;', '.clipmenu.ai-pop .aip-panel { grid-template-columns: minmax(0, 1fr); padding: 4px 16px 14px;', '.clipmenu.ai-pop .aip-panel .btn, .clipmenu.ai-pop .aip-panel .chip { white-space: normal;', 'overflow-wrap: anywhere']) assert.ok(css.includes(s), s);
  const wf = read('.github/workflows/web.yml'); assert.match(wf, /python tests\/e2e\/v183\.py/);
  for (const f of ['src/css/v183.css', 'src/js/model/ai-actions.js', 'src/js/model/style-art.js', 'src/js/ui/vocalstyles.js']) assert.ok(!/bandlab/i.test(read(f)), `${f}: LumaLab only`);
});
