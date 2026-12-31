// LumaLab 1.7.9 unit tests: Hip Hop vocal styles (clean full chains), auto-tune ONLY in Classic, the waveform envelope,
// song ideas (beat / chords / bass / Audio-to-MIDI / lyric starter / chat intents), the Library layout, the easy badge
// form rules and version metadata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOCAL_STYLES, HIPHOP_STYLE_IDS, tuneChain, tuneCorrects, setTuneStyle, setTuneMode, defaultTune } from '../src/js/model/tune.js';
import { VOICE_PRESETS, voicePresetChain } from '../src/js/model/voice-presets.js';
import { EFFECTS } from '../src/js/model/effects-def.js';
import { waveColumns } from '../src/js/ui/waveform.js';
import { beatIdea, chordIdea, bassIdea, notesToPattern, lyricIdea, intentOf, IDEA_GENRES } from '../src/js/model/songstarter.js';
import { LIB_TOP, LIB_GRID, libAgo } from '../src/js/model/library.js';
import { applicationError } from '../src/js/model/badge-apply.js';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const vocal = () => ({ id: 'v', type: 'audio', fx: [], tune: { ...defaultTune({ key: 9, scale: 'minor' }), enabled: true } });

test('Hip Hop: seven distinct styles, each a full clean rap chain ending in a −1 dBFS limiter', () => {
  const hh = VOCAL_STYLES.filter(s => s.cat === 'hiphop');
  assert.deepEqual(hh.map(s => s.id), HIPHOP_STYLE_IDS);
  assert.deepEqual(hh.map(s => s.name), ['Modern Rap', 'Stone', 'Yummy', 'Play Card', 'Ocean', 'Stacked', 'Ad-Libs']);
  const sigs = new Set();
  for (const s of hh) {
    const types = s.color.map(c => c[0]); sigs.add(JSON.stringify(s.color));
    for (const [type, q] of s.color) { assert.ok(EFFECTS[type], `${s.id}: ${type}`); for (const k of Object.keys(q)) assert.ok(k in EFFECTS[type].params, `${s.id}: ${type}.${k}`); for (const [k, v] of Object.entries(q)) { const d = EFFECTS[type].params[k]; if (typeof v === 'number' && d?.min != null) assert.ok(v >= d.min && v <= d.max, `${s.id} ${type}.${k}=${v}`); } }
    const eq = s.color.find(c => c[0] === 'parametric')[1];
    assert.ok(eq.lowCut >= 90 && eq.lowCut <= 180, `${s.id} low-cut ${eq.lowCut}`);
    const mud = [[eq.f1, eq.g1], [eq.f2, eq.g2]].find(([f, g]) => f >= 250 && f <= 400 && g < 0); assert.ok(mud, `${s.id} mud cut near 300 Hz`);
    assert.ok(eq.f3 >= 2500 && eq.f3 <= 5000 && eq.g3 > 0, `${s.id} presence boost`);
    assert.ok(types.includes('compressor') && s.color.find(c => c[0] === 'compressor')[1].ratio >= 3, `${s.id} firm compression`);
    assert.ok(types.some(t => ['saturation', 'tape', 'telephone', 'exciter'].includes(t)), `${s.id} colour / saturation`);
    if (s.id !== 'playCard') assert.ok(types.includes('deesser'), `${s.id} de-esser`);
    assert.ok(types.some(t => /Reverb|slapback|delay|pingpong/i.test(t)), `${s.id} slap / space`);
    assert.equal(types.at(-1), 'limiter'); assert.ok(s.color.at(-1)[1].ceiling <= -1 && s.color.at(-1)[1].gain === 0, `${s.id} limiter`);
    assert.ok(!types.includes('bitcrusher'), `${s.id}: no crackly bit-crushing`);
  }
  assert.equal(sigs.size, hh.length, 'every Hip Hop style is its own chain');
  assert.ok(hh.some(s => s.color.some(c => c[0] === 'doubler')), 'a doubler option'); assert.ok(HIPHOP_STYLE_IDS.includes('adlib'), 'an ad-lib option');
});

test('auto-tune ONLY in Classic: every other mode, Vocal Style and voice preset has no pitch correction', () => {
  const t = vocal(); setTuneMode(t, 'classic');
  assert.ok(tuneCorrects(t.tune)); assert.deepEqual(tuneChain(t).map(f => f.type), ['autotune']);
  for (const m of ['natural', 'duet', 'choir', 'third']) { setTuneMode(t, m); assert.ok(!tuneCorrects(t.tune), m); assert.ok(!tuneChain(t).some(f => f.type === 'autotune'), m); }
  for (const st of VOCAL_STYLES) {
    setTuneStyle(t, st.id, {}); const ch = tuneChain(t).map(f => f.type);
    if (st.id === 'classic') assert.deepEqual(ch, ['autotune']); else assert.ok(!ch.includes('autotune') && !ch.includes('pitchcorrect'), `${st.id}: ${ch}`);
  }
  setTuneStyle(t, 'ultrashift', {}); const ps = tuneChain(t).find(f => f.type === 'pitch'); assert.ok(ps && ps.params.semitones === 12, 'a style that moves the octave uses a plain Pitch Shift');
  setTuneStyle(t, 'modernRap', {}); assert.equal(tuneChain(t)[0].type, 'parametric', 'Modern Rap starts with its EQ');
  for (const p of VOICE_PRESETS) { const c = voicePresetChain(p, 0.8, { key: 0, scale: 'major' }); assert.equal(c.some(f => f.type === 'autotune'), p.name === 'Classic', p.name); }
  const vs = read('src/js/ui/vocalstyles.js'), ap = read('src/js/ui/autopitch.js'), tu = read('src/js/ui/tune.js');
  assert.ok(vs.includes("corrKnob = !on || sid === 'classic'") && vs.includes('data-vsnocorr'), 'Vocal Styles hides the Intensity knob unless Classic');
  assert.ok(ap.includes("!cur || cur === 'Classic' ? knob(") && ap.includes('ap-nocorr'), 'Voice presets: Pitch Correction Intensity only on Classic');
  assert.ok(tu.includes("x.mode === 'classic' ? knob(pct, on)"), 'LumaTune strength knob only in Classic');
});

test('waveform envelope: mirrored peak + body per column from real peaks, gain, loops', () => {
  const n = 400, min = new Float32Array(n), max = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = i < 200 ? 0 : 0.5; max[i] = a; min[i] = -a * 0.8; }
  const pk = { rate: 200, min, max };
  const e = waveColumns(pk, 0, 2, 100);
  assert.equal(e.peak.length, 100); assert.ok(e.peak[10] === 0 && e.body[10] === 0, 'silence is flat');
  assert.ok(Math.abs(e.peak[90] - 0.5) < 1e-6, 'peak = max(|min|, |max|)'); assert.ok(e.body[90] > 0 && e.body[90] < e.peak[90], 'body inside the peak');
  assert.ok(Math.abs(waveColumns(pk, 0, 2, 100, 2).peak[90] - 1) < 1e-6, 'gain scales and clamps at 1');
  const lp = waveColumns(pk, 1, 2, 100, 1, 1, 0); assert.ok(lp.peak[20] > 0 && lp.peak[70] > 0, 'a looped clip repeats its audio');
  const w = read('src/js/ui/waveform.js');
  assert.ok(w.includes('waveCache') && w.includes('quadraticCurveTo') && /Math\.min\(3,/.test(w), 'cached, smooth, up to 3x DPR');
  assert.ok(read('src/js/ui/studio.js').includes('{ live: true }'), 'the growing take is drawn while recording');
});

test('song ideas: beats per genre, diatonic chords, bass under them, Audio-to-MIDI, lyric starter, chat intents', () => {
  for (const g of IDEA_GENRES) { const b = beatIdea(g.id); assert.equal(b.steps, 32); assert.ok(b.rows.kick.some(Boolean) && (b.rows.snare.some(Boolean) || b.rows.clap.some(Boolean)), g.id); assert.equal(b.kit, g.kit); }
  const c = chordIdea(9, 'minor', 'trap'); assert.deepEqual(c.names, ['Am', 'F', 'C', 'G']); assert.equal(c.pattern.steps, 64); assert.ok(c.pattern.notes.every(n => n.midi >= 48 && n.midi <= 84));
  assert.deepEqual(chordIdea(0, 'major', 'rnb').names, ['Fmaj7', 'Em7', 'Dm7', 'G7']);
  const b = bassIdea(c.chords, 'trap'); assert.equal(b.instrument, 'b808'); assert.ok(b.notes.every(n => n.midi < 48));
  const p = notesToPattern([{ t0: 0, t1: 0.5, midi: 60.2, level: 0.5 }, { t0: 0.5, t1: 1.1, midi: 62.7, level: 1 }], 120);
  assert.deepEqual(p.notes.map(n => [n.step, n.len, n.midi]), [[0, 4, 60], [4, 5, 63]]); assert.equal(p.bars, 1);
  const ly = lyricIdea('a love song', 3); assert.equal(ly.theme, 'love'); assert.equal(ly.lines.length, 4);
  assert.deepEqual(intentOf('make me a trap beat'), { act: 'beat', genre: 'trap' }); assert.equal(intentOf('give me chords').act, 'chords');
  assert.equal(intentOf('write lyrics about money').act, 'lyrics'); assert.equal(intentOf('how do I hear myself while recording?'), null);
  const ui = read('src/js/ui/clipai.js');
  for (const s of ['Voice Cleaner', 'Voice Changer', 'Harmonizer', 'Splitter', 'Audio-to-MIDI', 'Beat Match', 'Edit pitch', 'Auto vocal chain', 'Ask AI', 'renderFxOnChannels', 'processClipWith']) assert.ok(ui.includes(s), s);
  const chat = read('src/js/ui/aichat.js'); for (const s of ['data-tile', 'data-prompt', 'data-ask', 'askAI', 'addBeatIdea', 'addChordIdea', 'setTuneStyle', 'masteringSheet']) assert.ok(chat.includes(s), s);
  assert.ok(read('src/js/ui/account.js').includes("import('./aichat.js')"), 'the assistant is the chat');
});

test('Library layout, badge form rules, no other app brand, version 1.7.9', () => {
  assert.deepEqual(LIB_TOP.map(x => x[0]), ['mine', 'singles', 'albums', 'eps', 'shared']);
  assert.deepEqual(LIB_GRID.map(x => x[0]), ['mine', 'shared', 'liked', 'recent', 'invites', 'drafts', 'archived']);
  const now = Date.UTC(2026, 11, 31, 12); assert.equal(libAgo(now - 30e3, now), 'just now'); assert.equal(libAgo(now - 23 * 3600e3, now), '23h ago'); assert.equal(libAgo(now - 3 * 86400e3, now), '3d ago');
  const v = read('src/js/ui/views.js'); for (const s of ['lib-top lib-tabs', 'lib-grid', 'data-filtermenu', 'data-sortmenu', 'lib-new', 'data-page=', 'openProjectPage']) assert.ok(v.includes(s), s);
  assert.equal(applicationError({ badge: 'community_contributor', reason: 'I help new creators every week', specialty: 'other' }), '', 'no extra field for "Other"');
  const bd = read('src/js/ui/badges.js'); for (const s of ['bh-easy', 'name="specialty"', 'name="links"', 'bh-submit', 'bh-done', 'data-approve', 'data-deny']) assert.ok(bd.includes(s), s);
  for (const f of ['src/js/ui/clipai.js', 'src/js/ui/aichat.js', 'src/js/ui/views.js', 'src/js/ui/waveform.js', 'src/css/v179.css', 'src/js/model/tune.js']) assert.ok(!/bandlab/i.test(read(f)), f);
  const ver = JSON.parse(read('package.json')).version; assert.ok(ver >= '1.7.9'); assert.ok(read('src/js/theme.js').includes(`VERSION = '${ver}'`)); // 1.8.0: in sync, not pinned
  const g = read('android/app/build.gradle'); assert.ok(g.includes(`versionName "${ver}"`));
  assert.match(read('CHANGELOG.md'), /^## 1\.7\.9 — /m); assert.match(read('src/index.html'), /css\/v179\.css/);
  assert.ok(read('.github/workflows/web.yml').includes('tests/e2e/v179.py'));
});
