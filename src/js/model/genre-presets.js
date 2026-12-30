// 1.7.1 genre vocal library: 32 professional vocal chains (R&B, Pop, Rap / Hip-Hop, Other). Every preset is a real,
// fully editable effect chain on the engine's effects (values inside each parameter's range; checked by unit tests).
import { CHAIN_PRESETS, CHAIN_CATEGORIES } from './effects-def.js';

const HP = f => ['highpass', { frequency: f }];
const AT = (strength, speed, x = {}) => ['autotune', { strength, speed, ...x }];
const DE = (threshold = -28, amount = 8) => ['deesser', { threshold, amount }];
const COMP = (threshold, ratio, attack, release, makeup, x = {}) => ['proComp', { threshold, ratio, attack, release, knee: 6, makeup, mix: 1, ...x }];
const EQ = g => ['eq10', g];
const VERB = (preset, mix, x = {}) => ['proReverb', { ...REVERBS[preset], mix, ...x }];
const DLY = (sync, feedback, mix, x = {}) => ['proDelay', { sync, feedback, mix, width: 0.7, highCut: 5000, lowCut: 200, ...x }];
const REVERBS = {
  plate: { size: 0.6, decay: 2.2, preDelay: 0.01, damping: 0.2, width: 1.1, highCut: 11000, lowCut: 180, early: 0, character: 'plate' },
  hall: { size: 0.9, decay: 3.4, preDelay: 0.04, damping: 0.45, width: 1.2, highCut: 8000, lowCut: 160, early: 0.25, character: 'hall' },
  room: { size: 0.35, decay: 0.9, preDelay: 0.008, damping: 0.55, width: 0.9, highCut: 8000, lowCut: 120, early: 0.5, character: 'room' },
  studio: { size: 0.3, decay: 0.8, preDelay: 0.012, damping: 0.6, width: 1, highCut: 10000, lowCut: 140, early: 0.5, character: 'studio' },
};
const G = (name, desc, chain) => ({ name, desc, chain });

export const GENRE_PRESETS = {
  'R&B': [
    G('Smooth R&B', 'Silky tuning, warm body and a glossy plate.', [HP(85), AT(0.72, 45, { humanize: 0.5, flex: 0.3, transition: 60 }), DE(), COMP(-22, 3, 12, 160, 4), EQ({ g3: 1.5, g5: -1.5, g8: 1.5, g9: 2 }), ['chorus', { mix: 0.12, depth: 0.3 }], VERB('plate', 0.22), DLY(0.75, 0.25, 0.1)]),
    G('Warm R&B', 'Thick low-mids, soft top and tape warmth.', [HP(80), AT(0.65, 55, { humanize: 0.6 }), COMP(-20, 2.8, 15, 200, 3), EQ({ g2: 1.5, g3: 2, g8: -1, g10: -2 }), ['saturation', { drive: 0.3, mix: 0.45 }], VERB('hall', 0.2, { decay: 2.6 })]),
    G('Airy R&B', 'Breathy, open top end for falsetto and runs.', [HP(100), AT(0.7, 40, { humanize: 0.45 }), DE(-32, 10), COMP(-22, 3, 10, 150, 3), ['exciter', { amount: 0.4, freq: 8000, drive: 0.5 }], EQ({ g9: 2.5, g10: 3.5 }), VERB('plate', 0.25, { decay: 2.6 })]),
    G('Dreamy R&B', 'Soft tune in a wide, washed-out space.', [HP(90), AT(0.75, 40, { humanize: 0.4 }), COMP(-22, 2.5, 20, 220, 3), ['chorus', { mix: 0.25, depth: 0.45 }], DLY(0.75, 0.45, 0.2, { pingpong: 1, width: 1 }), VERB('hall', 0.35, { decay: 4.5, size: 1 })]),
    G('Modern R&B', 'Tight modern tuning, upfront and polished.', [HP(95), AT(0.88, 22, { humanize: 0.25, transition: 30 }), DE(), COMP(-24, 4, 6, 120, 5), EQ({ g4: -2, g7: 1.5, g9: 2.5 }), ['doubler', { amount: 0.25, detune: 0.2 }], VERB('plate', 0.18), DLY(0.5, 0.25, 0.1)]),
    G('Intimate R&B', 'Close, dry and personal with a small room.', [HP(80), AT(0.6, 70, { humanize: 0.6, flex: 0.4 }), DE(-30, 6), COMP(-20, 2.5, 18, 180, 3), EQ({ g3: 1, g5: -1, g8: 1 }), VERB('room', 0.12)]),
    G('Emotional R&B', 'Expressive ballad tuning with a long dark hall.', [HP(85), AT(0.6, 75, { humanize: 0.7, flex: 0.45, vibrato: 10 }), COMP(-21, 3, 15, 220, 4), EQ({ g3: 1, g9: 1.5 }), DLY(1, 0.3, 0.1), VERB('hall', 0.3, { decay: 3.8 })]),
    G('Wide R&B', 'Doubled, chorused and spread across the stereo field.', [HP(95), AT(0.75, 35), COMP(-22, 3.5, 10, 150, 4), ['doubler', { amount: 0.45, spread: 1 }], ['chorus', { mix: 0.2, depth: 0.35 }], ['widener', { width: 1.6, haas: 10 }], VERB('plate', 0.22)]),
  ],
  Pop: [
    G('Modern Pop', 'Fast tune, bright presence, plate and eighth delay.', [HP(100), AT(0.88, 18, { transition: 20 }), DE(), COMP(-22, 4, 6, 120, 5), EQ({ g4: -2, g8: 2, g9: 3 }), ['exciter', { amount: 0.3, freq: 6000, drive: 0.45 }], DLY(0.5, 0.2, 0.1), VERB('plate', 0.2)]),
    G('Bright Pop', 'Crisp, sparkling top end.', [HP(110), AT(0.85, 22), DE(-32, 10), COMP(-21, 3.5, 8, 130, 4), EQ({ hp: 110, g8: 2.5, g9: 3.5, g10: 4 }), VERB('plate', 0.18)]),
    G('Clean Pop', 'Transparent and natural, nothing overdone.', [HP(90), AT(0.7, 35, { humanize: 0.3 }), DE(), COMP(-20, 3, 10, 150, 3), EQ({ g4: -1, g8: 1.5 }), VERB('studio', 0.14)]),
    G('Radio Pop', 'Loud, dense and broadcast-ready.', [HP(100), AT(0.9, 15), DE(), COMP(-26, 5, 4, 100, 6), ['saturation', { drive: 0.2, mix: 0.35 }], EQ({ g7: 2, g9: 2.5 }), ['limiter', { gain: 3, ceiling: -1 }], VERB('plate', 0.15)]),
    G('Dream Pop', 'Hazy, chorused and drenched in reverb.', [HP(120), AT(0.7, 40), COMP(-20, 2.5, 20, 220, 3), ['chorus', { mix: 0.35, depth: 0.6 }], DLY(0.75, 0.5, 0.25, { pingpong: 1 }), VERB('hall', 0.42, { decay: 5, size: 1 })]),
    G('Soft Pop', 'Gentle, rounded tone for quiet songs.', [HP(85), AT(0.65, 50, { humanize: 0.5 }), DE(-30, 6), COMP(-24, 2, 25, 200, 4), EQ({ g8: -1, g10: -1.5 }), ['lowpass', { frequency: 12000 }], VERB('hall', 0.2, { decay: 2.4 })]),
    G('Dance Pop', 'Tight tuning with a rhythmic ping-pong throw.', [HP(110), AT(0.95, 10), DE(), COMP(-24, 4.5, 5, 100, 5), EQ({ g8: 2, g9: 3 }), DLY(0.25, 0.35, 0.15, { pingpong: 1, width: 1 }), VERB('plate', 0.18, { decay: 1.6 })]),
    G('K-pop Vocal', 'Idol-bright, doubled and polished.', [HP(110), AT(0.92, 14, { transition: 15 }), DE(-32, 10), ['vocalcomp', { amount: 0.6 }], ['clarity', { amount: 0.5 }], ['exciter', { amount: 0.4, freq: 7000, drive: 0.5 }], ['doubler', { amount: 0.3, detune: 0.25 }], DLY(0.25, 0.3, 0.12, { pingpong: 1 }), VERB('plate', 0.2)]),
  ],
  'Rap / Hip-Hop': [
    G('Clean Rap', 'Clear, upfront and controlled.', [HP(100), ['gate', { threshold: -48 }], DE(), COMP(-24, 4.5, 5, 110, 5), EQ({ g4: -2, g7: 2, g8: 1.5 }), VERB('studio', 0.08)]),
    G('Modern Rap', 'Dense, bright and in your face.', [HP(100), DE(), COMP(-26, 6, 3, 90, 7), ['saturation', { drive: 0.25, mix: 0.35 }], EQ({ g4: -2.5, g7: 2.5, g9: 2 }), DLY(0.5, 0.15, 0.08), VERB('room', 0.08)]),
    G('Trap Vocal', 'Instant tune, slap and a wide stereo throw.', [HP(110), AT(1, 3), DE(), COMP(-24, 5, 4, 100, 6), ['doubler', { amount: 0.35 }], DLY(0.25, 0.35, 0.15, { pingpong: 1, width: 1 }), VERB('plate', 0.14)]),
    G('Deep Rap', 'Heavy low end and a dark tone.', [HP(70), DE(-30, 6), COMP(-24, 5, 6, 120, 6), EQ({ g2: 2.5, g3: 1.5, g9: -1, g10: -2 }), ['saturation', { drive: 0.3, mix: 0.4 }], VERB('room', 0.07)]),
    G('Melodic Rap', 'Musical tuning with a dreamy tail.', [HP(100), AT(0.95, 8, { transition: 15 }), DE(), COMP(-23, 4, 6, 120, 5), ['chorus', { mix: 0.18 }], DLY(0.75, 0.35, 0.15), VERB('hall', 0.22, { decay: 2.8 })]),
    G('Aggressive Rap', 'Saturated, compressed and loud.', [HP(110), ['gate', {}], COMP(-30, 8, 2, 80, 9), ['distortion', { drive: 0.2, type: 'tube', output: -4 }], EQ({ g6: 1.5, g7: 3, g8: 2 }), ['limiter', { gain: 3, ceiling: -1 }]]),
    G('Dry Rap', 'No space at all — pure, close vocal.', [HP(120), ['gate', { threshold: -50 }], DE(), COMP(-28, 7, 2, 80, 8), EQ({ g2: 2, g4: -3.5, g6: 2.5, g7: 3 }), ['saturation', { drive: 0.3, mix: 0.35 }]]), // 1.7.7: harder and grittier than Clean Rap
    G('Wide Rap', 'Doubles and stereo spread for hooks.', [HP(100), DE(), COMP(-25, 5, 4, 100, 6), ['doubler', { amount: 0.5, spread: 1 }], ['widener', { width: 1.5, haas: 8 }], DLY(0.5, 0.2, 0.1, { pingpong: 1 }), VERB('room', 0.1)]),
  ],
  Other: [
    G('Soul', 'Warm, tape-coloured and expressive.', [HP(80), AT(0.55, 80, { humanize: 0.7, flex: 0.5 }), COMP(-20, 3, 15, 200, 4), ['tape', { drive: 0.3, mix: 0.6 }], EQ({ g3: 1.5, g8: 1 }), VERB('plate', 0.22, { decay: 2.4 })]),
    G('Acoustic', 'Natural, transparent and open.', [HP(70), AT(0.4, 140, { humanize: 0.7, flex: 0.5 }), COMP(-20, 2, 20, 200, 2), EQ({ g4: -1, g8: 1.5, g9: 1 }), VERB('studio', 0.15, { decay: 1 })]),
    G('Indie', 'Slightly lo-fi, roomy and characterful.', [HP(120), COMP(-22, 3, 12, 160, 3), ['tape', { drive: 0.35, mix: 0.6 }], EQ({ g3: 1, g9: -1 }), DLY(0.75, 0.3, 0.12, { highCut: 3000 }), VERB('room', 0.2)]),
    G('Rock', 'Gritty, compressed and slapped back.', [HP(110), COMP(-22, 5, 5, 110, 5), ['overdrive', { drive: 0.2, mix: 0.3, output: -3 }], EQ({ g6: 2, g7: 2 }), DLY(0, 0, 0.18, { time: 0.12, feedback: 0.08 }), VERB('plate', 0.15)]),
    G('Ballad', 'Gentle tuning in a long, lush hall.', [HP(85), AT(0.5, 110, { humanize: 0.8, vibrato: 0 }), COMP(-20, 2, 25, 260, 3), EQ({ g2: 2, g3: 1.5, g8: -1, g10: 2.5 }), VERB('plate', 0.38, { decay: 4.6, size: 1 })]), // 1.7.7: softer, warmer and plate-lush (was a near copy of Emotional R&B)
    G('Hyperpop', 'Pitched-up hard tune, crunchy and wide.', [HP(150), AT(1, 0, { shift: 4, formant: 2 }), ['saturation', { drive: 0.45, mix: 0.45 }], ['bitcrusher', { bits: 10, mix: 0.2 }], ['widener', { width: 1.7, haas: 9 }], VERB('plate', 0.22)]),
    G('Lo-fi', 'Dusty, band-limited and wobbly.', [HP(200), COMP(-22, 3, 10, 160, 3), ['lofi', { amount: 0.45 }], ['vinyl', { crackle: 0.3, hiss: 0.15, wow: 0.2 }], ['lowpass', { frequency: 6000 }], VERB('room', 0.15)]),
    G('Afrobeat', 'Bright, bouncy and tuned with a groove delay.', [HP(100), AT(0.85, 20, { transition: 25 }), DE(), COMP(-22, 3.5, 8, 130, 4), EQ({ g7: 1.5, g8: 2, g9: 2 }), DLY(0.75, 0.3, 0.14, { pingpong: 1 }), VERB('plate', 0.18)]),
  ],
};
export const GENRES = Object.keys(GENRE_PRESETS);
export const allGenrePresets = () => GENRES.flatMap(g => GENRE_PRESETS[g].map(p => ({ ...p, genre: g })));
export const findGenrePreset = name => allGenrePresets().find(p => p.name === name) || null;

// register them as chain presets (preset library, previews, AI and the track preset menu all use CHAIN_PRESETS);
// names that already exist keep their earlier chain and the genre version gets a " (Genre)" suffix
for (const g of GENRES) {
  const names = [];
  for (const p of GENRE_PRESETS[g]) { const n = CHAIN_PRESETS[p.name] ? `${p.name} (${g})` : p.name; p.presetName = n; CHAIN_PRESETS[n] = p.chain; names.push(n); }
  CHAIN_CATEGORIES[`Genre · ${g}`] = names;
}
