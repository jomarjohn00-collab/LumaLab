// 1.7.9 Song ideas for Clip AI and the AI chat — pure functions (no browser APIs), unit-tested.
//   beatIdea(genre)                 → a drum pattern (Beat Maker format) in that genre's groove and kit
//   chordIdea(key, scale, genre)    → a 4-bar chord progression as a piano-roll pattern (+ its chord names)
//   bassIdea(chords, genre)         → a bass line that follows the chords
//   notesToPattern(notes, bpm, …)   → Audio-to-MIDI: sung note blobs (dsp/pitchedit.js) as piano-roll notes
//   lyricIdea(topic, seed)          → offline lyric starter (4 lines, two rhyme pairs) when no online AI answers
import { emptyDrumPattern } from '../dsp/music.js';
import { NOTE_NAMES } from '../dsp/scales.js';

export const IDEA_GENRES = [
  { id: 'trap', name: 'Trap', kit: 'trap', swing: 0 },
  { id: 'boombap', name: 'Boom Bap', kit: 'boombap', swing: 0.22 },
  { id: 'lofi', name: 'Lo-fi', kit: 'lofi', swing: 0.3 },
  { id: 'drill', name: 'Drill', kit: 'trap', swing: 0 },
  { id: 'rnb', name: 'R&B', kit: 'lumalab808', swing: 0.12 },
  { id: 'afro', name: 'Afrobeats', kit: 'afrobeats', swing: 0.08 },
];
export const ideaGenre = id => IDEA_GENRES.find(g => g.id === id) || IDEA_GENRES[0];

// 16-step grooves per row: '.' off, 'x' on, 'X' accent
const GROOVES = {
  trap: { kick: 'X......x..X.....', snare: '........X.......', clap: '........X.......', chh: 'x.x.xxx.x.x.x.xx', ohh: '..............x.' },
  boombap: { kick: 'X.....x...X..x..', snare: '....X.......X...', chh: 'x.x.x.x.x.x.x.x.', ohh: '......x.........' },
  lofi: { kick: 'X......x..x.....', snare: '....X.......X...', rim: '..........x.....', chh: 'x.x.x.x.x.x.x.x.' },
  drill: { kick: 'X.........X..x..', snare: '......X.......X.', chh: 'x..x..x.x..x.x..', perc: '...x.......x....' },
  rnb: { kick: 'X.....x.X.......', snare: '....X.......X...', chh: 'x.xxx.x.x.xxx.x.', rim: '...........x....' },
  afro: { kick: 'X..x..x.X..x..x.', snare: '......x.......x.', rim: '..x..x....x..x..', chh: 'x.x.x.x.x.x.x.x.', perc: '.x.....x.x......' },
};
/** a drum pattern in the genre (2 bars; bar 2 adds a small fill so it does not sound like a loop pedal) */
export function beatIdea(genre = 'trap') {
  const g = ideaGenre(genre), groove = GROOVES[g.id] || GROOVES.trap, p = emptyDrumPattern(2);
  p.kit = g.kit; p.swing = g.swing;
  for (const [row, str] of Object.entries(groove)) for (let bar = 0; bar < 2; bar++) for (let i = 0; i < 16; i++) { const ch = str[i]; if (ch !== '.') p.rows[row][bar * 16 + i] = ch === 'X' ? 2 : 1; }
  if (g.id === 'trap' || g.id === 'drill') { for (const i of [28, 29, 30, 31]) p.rows.chh[i] = 1; } // hat roll into the next bar
  else p.rows.snare[31] = 1;
  return p;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10];
// progressions as scale degrees (0 = I / i)
const PROGS = { major: { trap: [5, 3, 0, 4], boombap: [1, 4, 0, 5], lofi: [1, 4, 0, 5], drill: [5, 3, 0, 4], rnb: [3, 2, 1, 4], afro: [0, 4, 5, 3] },
  minor: { trap: [0, 5, 2, 6], boombap: [0, 3, 6, 4], lofi: [0, 3, 6, 2], drill: [0, 5, 6, 4], rnb: [0, 3, 6, 5], afro: [0, 6, 5, 6] } };
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
/** a chord progression: 4 bars, one triad per bar (+ the 7th for R&B / Lo-fi), voiced around middle C */
export function chordIdea(key = 0, scale = 'major', genre = 'trap') {
  const minor = scale === 'minor', sc = minor ? MINOR : MAJOR, g = ideaGenre(genre);
  const degs = (minor ? PROGS.minor : PROGS.major)[g.id] || [0, 5, 3, 4], seventh = g.id === 'rnb' || g.id === 'lofi';
  const notes = [], names = [], chords = [];
  degs.forEach((d, bar) => {
    const tone = k => { const i = d + k, oct = Math.floor(i / 7); return 60 + ((key % 12) + 12) % 12 + sc[i % 7] + 12 * oct; };
    let triad = [tone(0), tone(2), tone(4)]; if (seventh) triad.push(tone(6));
    while (triad[0] > 64) triad = triad.map(n => n - 12); // keep the voicing around middle C
    const root = triad[0] % 12, third = (triad[1] - triad[0] + 12) % 12, isMin = third === 3, dim = isMin && (triad[2] - triad[0] + 12) % 12 === 6;
    const sev = seventh ? ((triad[3] - triad[0] + 12) % 12 === 11 ? 'maj7' : '7') : '';
    names.push(`${NOTE_NAMES[root]}${dim ? (sev ? 'm7b5' : 'dim') : isMin ? 'm' : ''}${dim ? '' : sev}`);
    chords.push({ root: triad[0], bar, roman: (isMin ? ROMAN[d].toLowerCase() : ROMAN[d]) + (dim ? '°' : '') });
    const hits = g.id === 'afro' ? [[0, 6], [8, 6]] : g.id === 'trap' || g.id === 'drill' ? [[0, 16]] : [[0, 12], [12, 4]];
    for (const [st, len] of hits) for (const m of triad) notes.push({ step: bar * 16 + st, len, midi: m, vel: st ? 0.62 : 0.78 });
  });
  return { pattern: { bars: 4, steps: 64, instrument: g.id === 'trap' || g.id === 'drill' ? 'pad' : 'keys', notes }, names, chords };
}
/** a bass line under the chords (808 for Trap / Drill, sub otherwise) */
export function bassIdea(chords, genre = 'trap') {
  const g = ideaGenre(genre), notes = [], b808 = g.id === 'trap' || g.id === 'drill';
  const rhythm = { trap: [[0, 6], [10, 4]], drill: [[0, 3], [6, 4], [13, 3]], boombap: [[0, 4], [6, 2], [10, 4]], lofi: [[0, 8], [10, 4]], rnb: [[0, 6], [8, 6]], afro: [[0, 3], [3, 3], [8, 4], [12, 2]] }[g.id] || [[0, 8]];
  for (const c of chords) { let r = c.root % 12 + 36; if (r > 43) r -= 12; for (const [st, len] of rhythm) notes.push({ step: c.bar * 16 + st, len, midi: r, vel: 0.85 }); }
  return { bars: 4, steps: 64, instrument: b808 ? 'b808' : 'sub', notes };
}

/**
 * Audio-to-MIDI: note blobs ({t0, t1, midi, level}) → a piano-roll pattern on the project grid. Notes are snapped to
 * 16ths (at least one step long), rounded to the nearest semitone, velocity from the blob's level; the pattern is long
 * enough (whole bars) to hold every note.
 */
export function notesToPattern(notes, bpm, { instrument = 'keys', minLevel = 0 } = {}) {
  const st = 60 / bpm / 4, out = [];
  const lv = Math.max(1e-6, ...notes.map(n => n.level || 0));
  for (const n of notes) {
    if ((n.level || 0) < minLevel || !Number.isFinite(n.midi)) continue;
    const step = Math.max(0, Math.round(n.t0 / st)), len = Math.max(1, Math.round((n.t1 - n.t0) / st));
    const prev = out[out.length - 1];
    if (prev && prev.step === step && prev.midi === Math.round(n.midi)) { prev.len = Math.max(prev.len, len); continue; }
    if (prev && prev.step + prev.len > step) prev.len = Math.max(1, step - prev.step); // monophonic: no overlaps
    out.push({ step, len, midi: Math.max(24, Math.min(108, Math.round(n.midi))), vel: +(0.45 + 0.5 * Math.min(1, (n.level || 0) / lv)).toFixed(2) });
  }
  const last = out.reduce((m, n) => Math.max(m, n.step + n.len), 16), bars = Math.max(1, Math.ceil(last / 16));
  return { bars, steps: bars * 16, instrument, notes: out.filter(n => n.step < bars * 16) };
}

// offline lyric starter: themed images + rhyming phrase pairs (two couplets, AABB). Deterministic for a seed.
const THEMES = {
  hustle: { img: ['Late nights in the city glow', 'Counting every step I take', 'From the bottom of the block', 'Grinding while the others sleep'],
    rhymes: [['I\'m still on my grind', 'got the money on my mind'], ['now just watch me rise', 'I\'m reaching for the skies'], ['I\'m living out the dream', 'riding with my team'], ['it\'s a long and winding road', 'turn it all to gold']] },
  love: { img: ['Your name on every page', 'Slow dance in the kitchen light', 'The way you say my name', 'Holding on through every storm'],
    rhymes: [['you got my heart', 'we could never fall apart'], ['it\'s only me and you', 'every word I say is true'], ['stay with me tonight', 'everything feels right'], ['baby, won\'t you stay', 'I\'ll love you anyway']] },
  party: { img: ['Bass so loud the windows shake', 'Hands up when the beat drops', 'Friends all in the corner booth', 'Lights low and the speakers loud'],
    rhymes: [['meet me on the floor', 'they keep asking for more'], ['we own the night', 'dancing in the light'], ['feel it in the beat', 'move it with your feet'], ['turn it up loud', 'jumping with the crowd']] },
  pain: { img: ['Empty room and a ringing phone', 'Rain against the window pane', 'All the things I never said', 'Scars I never let you see'],
    rhymes: [['the night is getting cold', 'I\'m feeling way too old'], ['I\'m walking in the rain', 'singing through the pain'], ['I\'m better off alone', 'I won\'t pick up the phone'], ['now you\'re really gone', 'but I keep holding on']] },
};
export const LYRIC_THEMES = Object.keys(THEMES);
export function lyricIdea(topic = '', seed = 1) {
  const t = String(topic).toLowerCase();
  const theme = /love|girl|boy|heart|baby/.test(t) ? 'love' : /party|club|dance|turn up|night out/.test(t) ? 'party' : /sad|pain|lost|alone|cry|miss/.test(t) ? 'pain' : 'hustle';
  const T = THEMES[theme], s0 = Math.abs(Math.round(seed)) || 1, ia = s0 % 4, ib = (ia + 1 + (s0 % 3)) % 4, io = s0 % 4;
  const A = T.rhymes[ia], B = T.rhymes[ib === ia ? (ia + 2) % 4 : ib], img = k => T.img[(io + k) % 4];
  return { theme, lines: [`${img(0)}, ${A[0]}`, `${img(1)}, ${A[1]}`, `${img(2)}, ${B[0]}`, `${img(3)}, ${B[1]}`] };
}

/** the AI chat: which on-device action a typed message asks for (null = a question for the AI) */
export function intentOf(text) {
  const t = String(text || '').toLowerCase();
  const genre = IDEA_GENRES.find(g => t.includes(g.name.toLowerCase()) || t.includes(g.id))?.id || null;
  if (/\b(make|create|give|start|generate)\b.*\b(beat|drums?|instrumental)\b|^beat\b/.test(t)) return { act: 'beat', genre };
  if (/\bchords?\b|\bprogression\b/.test(t)) return { act: 'chords', genre };
  if (/\b(write|give|need|make)\b.*\b(lyrics?|verse|hook|bars|chorus)\b|^lyrics?\b/.test(t)) return { act: 'lyrics', topic: t };
  if (/\bmaster(ing)?\b.*\b(song|track|mix)\b|^master\b/.test(t)) return { act: 'master' };
  return null;
}
