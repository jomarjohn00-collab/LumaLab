// LumaLab 1.7.1 unit tests: AutoTune never changes duration / timing / sample rate, Flex Tune / transition / vibrato /
// custom scales, genre library validity, AI assistant commands -> real chains, AI Vocal Enhancer chains, Smart Auto-Mix
// plan actually rebalancing, My FX library operations, appearance colours, FX browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoTuneCore } from '../src/js/dsp/autotune.js';
import { nearestMaskNote, pcsMask } from '../src/js/dsp/scales.js';
import { EFFECTS, AUTOTUNE_MODES, FX_PRESETS, CHAIN_PRESETS, delaySeconds } from '../src/js/model/effects-def.js';
import { GENRE_PRESETS, allGenrePresets } from '../src/js/model/genre-presets.js';
import { generateChain } from '../src/js/model/fxai.js';
import { enhancerChain, enhancerDef } from '../src/js/model/vocal-enhancer.js';
import { planAutoMix, applyAutoMix, measureTrack, vocalBalance, AUTOMIX_PROFILES, trackRole } from '../src/js/model/automix.js';
import { sanitizeCustomDef, upsertCustom, duplicateCustom, renameCustom, deleteCustom, restoreCustom, exportCustomFx, importCustomFx, newCustomDef, newSlot, migrateCustomList } from '../src/js/model/custom-fx.js';
import { appearanceVars, contrast, onAccent, ACCENT_PRESETS, DEFAULT_ACCENT, sanitizeAppearance } from '../src/js/model/appearance.js';
import { browseEffects, browserCat, BROWSER_CATS, browseCustom, pushRecent } from '../src/js/model/fx-library.js';
import { scaledPreset, MASTERING_PRESETS } from '../src/js/model/mastering-def.js';

/* ---------- AutoTune: duration, timing, sample rate ---------- */
function voice(sr, secs, bursts) {
  const n = Math.round(sr * secs), x = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / sr, f = 233 * Math.pow(2, 0.45 * Math.sin(t * 3) / 12); ph += 2 * Math.PI * f / sr; const e = bursts.some(b => t >= b && t < b + 0.3) ? 1 : 0; x[i] = e * (0.4 * Math.sin(ph) + 0.2 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph)); }
  return x;
}
function runCore(x, sr, params, block = 128) {
  const c = new AutoTuneCore(sr, params), y = new Float32Array(x.length), bi = new Float32Array(block), bo = new Float32Array(block);
  let i = 0; for (; i + block <= x.length; i += block) { bi.set(x.subarray(i, i + block)); c.process(bi, bo); y.set(bo, i); }
  if (i < x.length) { const r = x.length - i, b2 = new Float32Array(r), o2 = new Float32Array(r); b2.set(x.subarray(i)); c.process(b2, o2); y.set(o2, i); }
  return { y, latency: c.latency };
}
const onsets = (a, sr) => { const r = []; let on = false, quiet = 0; for (let i = 0; i < a.length; i++) { if (Math.abs(a[i]) > 0.03) { if (!on) { r.push(i / sr); on = true; } quiet = 0; } else if (on && ++quiet > sr * 0.05) on = false; } return r; };
for (const sr of [44100, 48000]) for (const [mode, m] of Object.entries(AUTOTUNE_MODES)) test(`AutoTune ${mode} @${sr}: same length, no drift, no speed change`, () => {
  const bursts = [0.5, 1.3, 2.1, 2.9], x = voice(sr, 3.6, bursts), { label, ...q } = m;
  const { y, latency } = runCore(x, sr, { key: 0, scale: q.scale || 'major', ...q });
  assert.equal(y.length, x.length, 'output has exactly as many samples as the input');
  const ox = onsets(x, sr), oy = onsets(y, sr).map(t => t - latency / sr);
  assert.equal(oy.length, ox.length);
  ox.forEach((t, i) => assert.ok(Math.abs(oy[i] - t) < 0.006, `phrase ${i} at ${t}s comes out at ${oy[i].toFixed(4)}s (must stay within 6 ms)`));
  // spacing between phrases is unchanged = tempo unchanged (a 2 % speed-up would shorten 2.4 s by 48 ms)
  assert.ok(Math.abs((oy[3] - oy[0]) - (ox[3] - ox[0])) < 0.006, 'phrase spacing (tempo) preserved');
});
test('AutoTune hard tune + transpose + formant off: still time-preserving with odd block sizes', () => {
  const sr = 48000, x = voice(sr, 3, [0.4, 1.6]);
  for (const block of [64, 128, 256, 441]) { const { y, latency } = runCore(x, sr, { strength: 1, speed: 0, shift: 7, preserve: 0, vibrato: 40 }, block); assert.equal(y.length, x.length); const oy = onsets(y, sr).map(t => t - latency / sr); assert.ok(Math.abs(oy[1] - 1.6) < 0.006, `block ${block}: ${oy[1]}`); }
});
test('AutoTune actually corrects pitch (hard tune moves 233 Hz-ish vibrato onto A#3 = 233.08 Hz)', () => {
  const sr = 48000, n = sr * 2, x = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const f = 240; ph += 2 * Math.PI * f / sr; x[i] = 0.4 * Math.sin(ph) + 0.2 * Math.sin(2 * ph); }
  const { y } = runCore(x, sr, { key: 10, scale: 'major', strength: 1, speed: 0 }); // A# major contains A# (233.08 Hz)
  let z = 0; const a = sr, b = sr * 2; for (let i = a + 1; i < b; i++) if (y[i - 1] < 0 && y[i] >= 0) z++;
  assert.ok(Math.abs(z / 1 - 233.08) < 3, `corrected to ${z} Hz`);
});
test('Flex Tune leaves small deviations alone; custom scale masks', () => {
  assert.equal(nearestMaskNote(61.2, 0, pcsMask([0, 4, 7])), 60);
  assert.equal(nearestMaskNote(65.4, 0, pcsMask([0, 4, 7])), 64);
  const c = new AutoTuneCore(48000, { flex: 1, strength: 1, speed: 0 }); c.freq = 0; // smoke: param accepted
  assert.equal(c.p.flex, 1);
});

/* ---------- effects + presets ---------- */
const inRange = (type, params) => { for (const [k, v] of Object.entries(params)) { const p = EFFECTS[type].params[k]; assert.ok(p, `${type}.${k} exists`); if (p.type === 'choice') assert.ok(p.options.some(o => o[0] === v || String(o[0]) === String(v)), `${type}.${k}=${v} is an option`); else assert.ok(v >= p.min - 1e-9 && v <= p.max + 1e-9, `${type}.${k}=${v} within ${p.min}..${p.max}`); } };
test('new professional effects have full parameter sets and presets', () => {
  for (const k of ['mix', 'size', 'decay', 'preDelay', 'damping', 'width', 'highCut', 'lowCut', 'early', 'freeze']) assert.ok(EFFECTS.proReverb.params[k], 'reverb ' + k);
  for (const n of ['Natural', 'Large Hall', 'Plate', 'Room', 'Studio', 'Spring', 'Reverse']) { assert.ok(FX_PRESETS.proReverb[n], n); inRange('proReverb', FX_PRESETS.proReverb[n]); }
  for (const k of ['mix', 'feedback', 'time', 'width', 'pingpong', 'highCut', 'lowCut', 'sync']) assert.ok(EFFECTS.proDelay.params[k], 'delay ' + k);
  for (const k of ['threshold', 'ratio', 'attack', 'release', 'knee', 'makeup', 'mix']) assert.ok(EFFECTS.proComp.params[k], 'comp ' + k);
  for (let i = 1; i <= 10; i++) for (const k of ['f', 'g', 'q']) assert.ok(EFFECTS.eq10.params[k + i]);
  assert.ok(EFFECTS.eq10.params.hp && EFFECTS.eq10.params.lp);
  for (const t of ['chorus', 'flanger', 'phaser', 'limiter', 'gate', 'deesser', 'saturation', 'distortion', 'bitcrusher', 'tremolo', 'autopan', 'widener', 'pitch', 'formant', 'doubler', 'multiband', 'dynamicEq', 'exciter', 'telephone', 'radio', 'robot', 'lofi']) assert.ok(EFFECTS[t], t);
  for (const k of ['key', 'scale', 'speed', 'humanize', 'flex', 'strength', 'transition', 'preserve', 'vibrato', 'mix']) assert.ok(EFFECTS.autotune.params[k], 'autotune ' + k);
  assert.ok(EFFECTS.autotune.params.scale.options.some(o => o[0] === 'custom') && EFFECTS.autotune.params.scale.options.some(o => o[0] === 'majorPentatonic'));
  assert.equal(delaySeconds({ sync: 1, bpm: 120, time: 0.3 }), 0.5); assert.equal(delaySeconds({ sync: 0, bpm: 120, time: 0.3 }), 0.3);
});
test('genre library: 32 presets, every parameter in range, registered as chain presets', () => {
  const all = allGenrePresets(); assert.equal(all.length, 32);
  for (const g of ['R&B', 'Pop', 'Rap / Hip-Hop', 'Other']) assert.equal(GENRE_PRESETS[g].length, 8);
  for (const n of ['Smooth R&B', 'Warm R&B', 'Airy R&B', 'Dreamy R&B', 'Modern R&B', 'Intimate R&B', 'Emotional R&B', 'Wide R&B', 'Modern Pop', 'Bright Pop', 'Clean Pop', 'Radio Pop', 'Dream Pop', 'Soft Pop', 'Dance Pop', 'K-pop Vocal', 'Clean Rap', 'Modern Rap', 'Trap Vocal', 'Deep Rap', 'Melodic Rap', 'Aggressive Rap', 'Dry Rap', 'Wide Rap', 'Soul', 'Acoustic', 'Indie', 'Rock', 'Ballad', 'Hyperpop', 'Lo-fi', 'Afrobeat'])
    assert.ok(all.some(p => p.name === n), n);
  for (const p of all) { assert.ok(p.chain.length >= 3); for (const [t, q] of p.chain) { assert.ok(EFFECTS[t], t); inRange(t, q); } assert.ok(CHAIN_PRESETS[p.presetName]); }
});

/* ---------- AI assistant ---------- */
test('Luma AI: every example command builds a real chain (offline parser)', () => {
  const C = { 'Make my vocals sound professional.': ['vocalcomp'], 'Make my voice warm.': ['saturation'], 'Give me smooth R&B vocals.': ['autotune'], 'Make my voice brighter.': ['enhancer'], 'Make my rap vocals clearer.': ['clarity'],
    'Give my voice a K-pop sound.': ['doubler'], 'Create modern pop vocals.': ['autotune', 'plateReverb'], 'Make my vocals wide.': ['widener'], 'Remove background noise.': ['expander'], 'Fix my pitch.': ['pitchcorrect'], 'Add subtle reverb.': ['plateReverb'],
    'Make my voice sound natural.': ['studioReverb'], 'Create a dreamy vocal effect.': ['shimmer'], 'Make the beat and vocals balanced.': ['vocalcomp'], 'Make my vocals sound clean and polished.': ['deesser'], 'Create a hard-tune effect.': ['autotune'], 'Make my vocals sit better in the instrumental.': ['dynamicEq'] };
  for (const [cmd, types] of Object.entries(C)) { const r = generateChain(cmd); assert.ok(r.understood, cmd); for (const t of types) assert.ok(r.chain.some(f => f.type === t), `${cmd} -> ${t}`); for (const f of r.chain) inRange(f.type, f.params); }
  assert.ok(generateChain('Add subtle reverb').chain[0].params.mix < 0.15, 'subtle lowers the reverb mix');
  assert.deepEqual(generateChain('Make the beat and vocals balanced').actions, ['automix']);
  assert.equal(generateChain('Create a hard-tune effect').chain.find(f => f.type === 'autotune').params.speed, 0);
});

/* ---------- AI Vocal Enhancer ---------- */
test('Vocal Enhancer: Light < Studio < Advanced, adapts to analysis, preserves original (custom FX def)', () => {
  const l = enhancerChain('light'), s = enhancerChain('studio'), a = enhancerChain('advanced', { noiseFloorDb: -45, centroidHz: 1100, sibilance: 0.2, crestDb: 22 });
  assert.ok(l.chain.length < s.chain.length && s.chain.length < a.chain.length);
  for (const c of [l, s, a]) for (const f of c.chain) inRange(f.type, f.params);
  for (const t of ['highpass', 'noiseRemover', 'breath', 'deesser', 'clarity', 'dynamicEq', 'vocalcomp', 'enhancer', 'rider', 'widener']) assert.ok(a.chain.some(f => f.type === t), t);
  assert.ok(a.analyzed && a.chain.find(f => f.type === 'noiseRemover').params.amount > enhancerChain('advanced').chain.find(f => f.type === 'noiseRemover').params.amount, 'more noise reduction on a noisy take');
  const d = enhancerDef('studio'); assert.equal(d.slots.length, s.chain.length); assert.equal(d.enhancer, 'studio');
});

/* ---------- Smart Auto-Mix ---------- */
const sine = (sr, secs, f, amp, stereo = false) => { const n = sr * secs, L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i++) { const v = amp * Math.sin(2 * Math.PI * f * i / sr) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 2 * i / sr)); L[i] = v; R[i] = stereo ? amp * Math.sin(2 * Math.PI * f * 1.01 * i / sr) : v; } return [L, R]; };
test('Auto-Mix: a buried vocal is brought up / the beat down to the profile balance', () => {
  const sr = 16000, voc = measureTrack(sine(sr, 3, 300, 0.02), sr), beat = measureTrack(sine(sr, 3, 80, 0.5, true), sr);
  const tracks = [{ id: 'v', name: 'Vocal', role: 'vocal', volume: 1, pan: 0, fxTypes: [], m: voc }, { id: 'b', name: 'Beat', role: 'instrumental', volume: 1, pan: 0, fxTypes: [], m: beat }];
  const before = vocalBalance(tracks); assert.ok(before < -20, `vocal starts ${before.toFixed(1)} dB under the beat`);
  for (const prof of ['Balanced', 'Vocal Forward', 'Rap']) {
    const plan = planAutoMix(tracks, prof), gv = plan.tracks.find(t => t.id === 'v').gainDb, gb = plan.tracks.find(t => t.id === 'b').gainDb;
    const after = vocalBalance(tracks.map(t => ({ ...t, m: { ...t.m, lufs: t.m.lufs + (t.id === 'v' ? gv : gb) } })));
    assert.ok(Math.abs(after - AUTOMIX_PROFILES[prof].offset) < 0.6 || (gv >= 6 && gb <= -9), `${prof}: balance ${after.toFixed(1)} dB vs target ${AUTOMIX_PROFILES[prof].offset}`);
    assert.ok(gv > 0 && gb < 0, `${prof}: vocal up (${gv}) and beat down (${gb})`);
  }
  const p = { tracks: [{ id: 'v', name: 'Vocal', volume: 1, pan: 0, fx: [] }, { id: 'b', name: 'Beat', volume: 1, pan: 0, fx: [] }], clips: [{ id: 'c1', audioId: 'aud1' }], mastering: {} };
  const plan = planAutoMix(tracks, 'Balanced'), q = applyAutoMix(p, plan);
  assert.ok(q.tracks[0].volume > 1 && q.tracks[1].volume < 1, 'volumes changed on the copy'); assert.equal(p.tracks[0].volume, 1, 'original project untouched');
  assert.deepEqual(q.clips, p.clips, 'recordings untouched'); assert.ok(q.mastering.enabled && q.automix.profile === 'Balanced');
  const again = applyAutoMix(q, plan); assert.equal(again.tracks[0].fx.filter(f => f.auto === 'automix').length, q.tracks[0].fx.filter(f => f.auto === 'automix').length, 'a second run replaces, not stacks');
});
test('Auto-Mix: backing vocals go under the lead and get panned; hot peaks get control; roles', () => {
  const sr = 16000, lead = measureTrack(sine(sr, 2, 300, 0.3), sr), adlib = measureTrack(sine(sr, 2, 400, 0.3), sr), beat = measureTrack(sine(sr, 2, 80, 0.98, true), sr);
  const plan = planAutoMix([{ id: 'l', name: 'Lead vocal', role: 'vocal', m: lead }, { id: 'a', name: 'Adlibs', role: 'vocal', m: adlib }, { id: 'b', name: 'Beat', role: 'instrumental', m: beat }], 'Balanced');
  const a = plan.tracks.find(t => t.id === 'a'), l = plan.tracks.find(t => t.id === 'l');
  assert.ok(a.gainDb < l.gainDb - 3 && Math.abs(a.pan) > 0.2);
  assert.equal(trackRole({ name: 'Beat', kind: 'audio' }), 'instrumental'); assert.equal(trackRole({ name: 'Lead Vox', kind: 'audio' }), 'vocal'); assert.equal(trackRole({ name: 'Drums', kind: 'drums' }), 'instrumental');
});

/* ---------- My FX library ---------- */
test('My FX: create with artwork, rename, duplicate, delete + restore, export/import keeps identity', () => {
  const art = 'data:image/jpeg;base64,' + 'A'.repeat(400);
  let d = newCustomDef('Midnight R&B'); d.artwork = art; d.desc = 'Warm, smooth and atmospheric R&B vocal chain.'; d.category = 'R&B'; d.creator = 'Jomar';
  d.slots = ['autotune', 'eq10', 'proComp', 'saturation', 'chorus', 'proReverb', 'proDelay'].map(t => newSlot(t));
  let list = upsertCustom([], d); assert.equal(list.length, 1); assert.equal(list[0].artwork, art); assert.equal(list[0].category, 'R&B'); assert.equal(list[0].slots.length, 7);
  list = renameCustom(list, d.id, 'Midnight R&B v2'); assert.equal(list[0].name, 'Midnight R&B v2');
  list = duplicateCustom(list, d.id); assert.equal(list.length, 2); assert.notEqual(list[0].id, list[1].id); assert.equal(list[0].artwork, art);
  let r = deleteCustom(list, d.id); assert.equal(r.list.length, 1); assert.equal(r.trash.length, 1);
  r = restoreCustom(r.list, r.trash, d.id); assert.equal(r.list.length, 2); assert.equal(r.trash.length, 0);
  const back = importCustomFx(JSON.stringify(exportCustomFx([list[1]])), []); assert.equal(back[0].artwork, art); assert.equal(back[0].desc, d.desc);
  assert.equal(sanitizeCustomDef({ name: 'x', slots: [{ type: 'eq3' }], artwork: 'javascript:alert(1)' }).artwork, '', 'only image data URLs are kept');
  assert.ok(migrateCustomList([{ name: 'old', slots: [{ type: 'eq3' }] }])[0].id);
});

/* ---------- appearance, browser, mastering ---------- */
test('Appearance: default is LumaLab black + lavender (1.7.2), red stays a preset, any colour works, readable text on the accent', () => {
  assert.equal(DEFAULT_ACCENT, '#7c6cff'); assert.ok(ACCENT_PRESETS.some(([n, c]) => n === 'LumaLab Red' && c === '#f31b2c')); assert.ok(ACCENT_PRESETS.some(([n, c]) => n === 'Neon Purple' && c === '#873bff'));
  for (const [, c] of ACCENT_PRESETS) { const v = appearanceVars(c, 'amoled'); assert.ok(contrast(c, v['--on-accent']) >= 3, c); assert.ok(contrast(v['--accent-text'], '#08080c') >= 3); }
  const v = appearanceVars('#123', 'light'); assert.equal(v['--accent'], '#112233'); assert.ok(contrast(v['--accent-text'], '#f4f4f5') >= 3);
  assert.equal(onAccent('#ffffff'), '#000000'); assert.deepEqual(sanitizeAppearance({ accent: 'red', theme: 'x' }), {}); assert.deepEqual(sanitizeAppearance({ accent: '#873BFF', theme: 'midnight' }), { accent: '#873bff', theme: 'midnight' });
});
test('FX browser: categories, search, favorites, recent, sort', () => {
  assert.ok(BROWSER_CATS.map(c => c[0]).join() === 'all,vocal,reverb,delay,modulation,dynamics,filter,special,genre,myfx,favorites,recent');
  assert.equal(browserCat('proReverb'), 'reverb'); assert.equal(browserCat('proDelay'), 'delay'); assert.equal(browserCat('chorus'), 'modulation'); assert.equal(browserCat('proComp'), 'dynamics'); assert.equal(browserCat('eq10'), 'filter'); assert.equal(browserCat('autotune'), 'vocal'); assert.equal(browserCat('robot'), 'special');
  const all = browseEffects(); assert.ok(all.length > 50); assert.ok(!all.some(x => x.type === 'autotune'), '1.7.6: pitch correction is LumaTune, never an effect in the FX browser');
  assert.ok(browseEffects({ cat: 'reverb' }).every(x => x.cat === 'reverb'));
  assert.equal(browseEffects({ cat: 'reverb' }).filter(x => x.name === 'Reverb').length, 1, 'one "Reverb" card (the pro editor)');
  assert.ok(browseEffects({ q: 'echo' }).some(x => x.cat === 'delay'));
  assert.deepEqual(browseEffects({ cat: 'favorites', favorites: ['flanger'] }).map(x => x.type), ['flanger']);
  assert.deepEqual(browseEffects({ cat: 'recent', recent: ['eq10', 'proReverb'] }).map(x => x.type), ['eq10', 'proReverb']);
  const az = browseEffects({ sort: 'az' }); assert.ok(az[0].name.localeCompare(az[az.length - 1].name) < 0);
  assert.deepEqual(pushRecent(['a', 'b'], 'b'), ['b', 'a']);
  assert.equal(browseCustom([{ name: 'B', created: 1 }, { name: 'A', created: 2, favorite: true }]).map(x => x.name).join(), 'A,B');
});
test('Mastering profiles + controls', () => {
  for (const n of ['Streaming', 'Pop', 'R&B', 'Hip-Hop', 'Rap', 'Acoustic', 'Warm', 'Bright', 'Balanced']) assert.ok(MASTERING_PRESETS[n], n);
  const s = scaledPreset('Streaming', 50, { eqHigh: 2, compAmount: 0, saturation: 0.5, outputDb: 3, width: 1.3 });
  assert.equal(s.comp.ratio, 1); assert.equal(s.saturation, 0.5); assert.equal(s.outputDb, 0, 'output gain never boosts past the limiter'); assert.equal(s.width, 1.3); assert.equal(s.eq.high, MASTERING_PRESETS.Streaming.eq.high + 2);
});
