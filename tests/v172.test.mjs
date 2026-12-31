// LumaLab 1.7.2 unit tests: the new studio look — preset gallery chains are real engine effects with valid parameters,
// Beat Maker pads map onto the drum kit, virtual instruments exist, Auto Tune Natural ↔ Hard mapping, track colours by
// type stay distinct, lavender default accent, and the studio markup keeps every hook the app relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GALLERY, MAX_CHAIN, RECOMMENDED, shortDesc, hardOf, tuneFromHard, BEAT_ROWS, KITS, VIRTUAL_INSTRUMENTS, GM_PADS } from '../src/js/model/studio172.js';
import { EFFECTS } from '../src/js/model/effects-def.js';
import { DRUM_ROWS, emptyDrumPattern } from '../src/js/dsp/music.js';
import { createTrack, typeColor, TYPE_COLORS, TRACK_COLORS } from '../src/js/model/project.js';
import { DEFAULT_ACCENT, appearanceVars, contrast } from '../src/js/model/appearance.js';
import { headerWidth } from '../src/js/model/timeline-zoom.js';

const src = p => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

test('preset gallery: every chain uses real effects with known parameters, within the chain limit', () => {
  assert.ok(GALLERY.length >= 7);
  for (const name of ['Dream Pop', 'Late Night', 'Tape Diary', 'Top Shelf', 'Deep Stack', 'Stereo Sky', 'Prismatic']) assert.ok(GALLERY.some(g => g.name === name), name);
  for (const g of GALLERY) {
    assert.ok(g.desc.length > 10 && g.desc.length < 70, g.name);
    assert.equal(g.art.length, 3); for (const c of g.art) assert.match(c, /^#[0-9a-f]{6}$/i);
    assert.ok(g.chain.length >= 1 && g.chain.length <= MAX_CHAIN);
    for (const [type, params] of g.chain) {
      assert.ok(EFFECTS[type], `${g.name}: ${type}`);
      for (const [k, v] of Object.entries(params)) {
        const p = EFFECTS[type].params[k]; assert.ok(p, `${g.name}: ${type}.${k}`);
        if (p.type !== 'choice') assert.ok(v >= p.min && v <= p.max, `${g.name}: ${type}.${k}=${v} in ${p.min}..${p.max}`);
      }
    }
  }
  for (const list of Object.values(RECOMMENDED)) for (const t of list) assert.ok(EFFECTS[t], t);
});

test('Add effect one-line descriptions', () => {
  assert.equal(shortDesc('Warm optical compression. Follows the performance.'), 'Warm optical compression.');
  for (const k of Object.keys(EFFECTS)) { const d = shortDesc(EFFECTS[k].desc); assert.ok(d.length > 0 && d.length <= 90, k); }
});

test('Auto Tune Natural ↔ Hard: 0 = slow natural retune, 1 = instant hard tune, round-trips', () => {
  assert.deepEqual(tuneFromHard(1), { speed: 0, strength: 1 });
  assert.deepEqual(tuneFromHard(0), { speed: 200, strength: 0.6 });
  for (const x of [0, 0.25, 0.5, 0.8, 1]) assert.ok(Math.abs(hardOf({ params: tuneFromHard(x) }) - x) < 0.03, String(x));
  assert.ok(hardOf({ params: { speed: 25 } }) > 0.6);
});

test('Beat Maker pads are LumaLab kit voices; MIDI notes map onto them', () => {
  const ids = DRUM_ROWS.map(r => r.id);
  assert.deepEqual(BEAT_ROWS.map(r => r[1]), ['Kick', 'Snare', 'Hi-Hat', 'Clap']);
  for (const [id] of BEAT_ROWS) assert.ok(ids.includes(id), id);
  for (const id of Object.values(GM_PADS)) assert.ok(BEAT_ROWS.some(r => r[0] === id));
  assert.equal(KITS[0][1], 'Studio 808'); assert.equal(emptyDrumPattern().kit, KITS[0][0]);
});

test('virtual instruments exist in the synth engine', async () => {
  const src2 = src('js/audio/instruments.js');
  for (const [id, , type] of VIRTUAL_INSTRUMENTS) { assert.match(src2, new RegExp(`\\b${id}: \\{ name:`)); assert.ok(['synth', 'bass'].includes(type)); }
  assert.equal(VIRTUAL_INSTRUMENTS[0][1], 'Electric Piano');
});

test('track colours by type: vocals lavender, beats teal — always distinct', () => {
  const p = { tracks: [], clips: [] };
  const a = createTrack(p, 'audio'), b = createTrack(p, 'audio'), d = createTrack(p, 'drums');
  assert.equal(a.color, TYPE_COLORS.audio[0]); assert.equal(d.color, TYPE_COLORS.drums[0]); assert.notEqual(a.color, b.color);
  for (let i = 0; i < 20; i++) createTrack(p, ['audio', 'drums', 'synth', 'bass'][i % 4]);
  const cols = p.tracks.map(t => t.color); assert.equal(new Set(cols.slice(0, TRACK_COLORS.length + 10)).size, Math.min(cols.length, TRACK_COLORS.length + 10));
  assert.equal(typeColor({ tracks: [] }, 'synth'), TYPE_COLORS.synth[0]);
});

test('lavender accent: readable text on it, compact header fits a phone', () => {
  assert.equal(DEFAULT_ACCENT, '#7c6cff'); // 1.7.8 studio palette
  const v = appearanceVars(DEFAULT_ACCENT, 'amoled'); assert.ok(contrast(DEFAULT_ACCENT, v['--on-accent']) >= 4.5);
  assert.ok(headerWidth('compact', 360) <= 56);
  assert.match(src('js/state.js'), /accent: '#7c6cff'/);
  assert.match(src('js/state.js'), /if \(this\.settings\.accent === '#f31b2c'\) this\.settings\.accent = DEFAULT_SETTINGS\.accent/);
});

test('studio markup: reference layout + every hook the app and tests rely on', () => {
  const s = src('js/ui/studio.js');
  for (const hook of ['data-act="session"', 'data-act="bpm"', 'data-act="back"', 'data-mode="tracks"', 'data-dock="beat"', 'data-dock="inst"', 'data-dock="mix"', 'data-act="loop"',
    'data-act="input"', 'data-act="selfx"', 'data-act="autopitch"', 'data-act="aptoggle"', 'data-act="tracktools"', 'data-act="import"', 'data-act="mixer"', 'data-act="undo"', 'data-act="start"', 'data-act="rec"', 'data-act="play"', 'data-act="redo"', 'data-mode="lyrics"',
    'data-act="save"', 'data-act="export"', 'data-mode="project"', 'data-act="transport"', 'data-act="keyboard"', 'data-act="maximize"', 'data-act="metro"', 'data-collab',
    'data-src="video"', 'data-src="audio"', 'data-type="audio"', 'data-type="midi"', 'data-type="drums"', 'data-type="synth"', 'data-newproj', 'data-act="strip"', 'data-act="trackmenu"', 'data-act="fx"', 'data-tvol'])
    assert.ok(s.includes(hook), hook);
  for (const t of ['Screen recording', 'Pick a video from Photos', 'Import audio', 'Choose a beat or song from Files', 'Record vocals', 'Start a separate vocal track', 'Play and record a MIDI sequence', 'Beat Maker', 'Program drums with the step sequencer', 'Virtual instruments', 'Write notes in the piano roll', 'New project', 'Import beat', 'Browse Files', 'Audio or video from your device'])
    assert.ok(s.includes(t), t);
  const pf = src('js/ui/presets.js');
  for (const t of ['Presets & effects', 'Add effect', 'Bypass', 'My presets', 'Plug-ins', 'Effect chain', 'Add effect', 'Blend', 'Save preset', 'Post preset', 'Apply to track', 'Natural', 'Hard', 'Preset library', 'Recommended', 'Search effects', 'Track effects updated'])
    assert.ok(pf.includes(t), t);
  assert.ok(!/hush/i.test(s + pf + src('js/ui/dock.js') + src('js/ui/brand.js') + src('css/v172.css')), 'no third-party app name');
  // video import still only takes the audio (no video editor)
  assert.match(s, /Audio imported from video/);
  assert.ok(!/<video/i.test(s));
});
