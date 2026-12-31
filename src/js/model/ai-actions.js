// 1.8.3 LumaLab AI project actions — the chat applies these itself, each as ONE undo step (the UI wraps applyAction in a
// single commit). Pure (no browser APIs): parseAction turns a sentence into an action, applyAction performs it on a
// project and returns the sentence the assistant answers with. Nothing here touches the network.
//
// Order in the chat (ui/aichat.js): 1) a project action from this file, 2) the 1.7.9 song-starter intents (beat,
// chords, lyrics, master), 3) a question for the AI — your key → the server function → the free AI (opt-in) → offline
// help. Vocal styles follow the hard rule of 1.7.9: only Classic corrects pitch; every other style never does.
import { NOTE_NAMES } from '../dsp/scales.js';
import { createTrack, deleteTrack, refreshPatternClips } from './project.js';
import { VOCAL_STYLES, findTuneStyle, setTuneStyle, normTune } from './tune.js';
import { MASTERING_PRESETS } from './mastering-def.js';

const FLATS = { db: 1, eb: 3, gb: 6, ab: 8, bb: 10, cb: 11, fb: 4 };
/** "C#", "Db", "f♯", "B♭" → 0..11 (null when it isn't a note) */
export function noteIndex(s) {
  const t = String(s || '').trim().toLowerCase().replace('♯', '#').replace('♭', 'b');
  if (FLATS[t] != null) return FLATS[t];
  const i = NOTE_NAMES.findIndex(n => n.toLowerCase() === t); return i >= 0 ? i : null;
}
const TYPE_WORDS = [[/\b(vocals?|voice|audio|mic|rap)\b/, 'audio'], [/\b(drums?|beat|percussion)\b/, 'drums'], [/\b(synth|keys|piano|chords?)\b/, 'synth'], [/\bbass\b/, 'bass']];
const typeOf = s => TYPE_WORDS.find(([re]) => re.test(s))?.[1] || null;
const pct = v => Math.max(0, Math.min(150, Math.round(+v)));
const clean = s => String(s || '').trim().replace(/^["'“‘]|["'”’.!?]+$/g, '').trim();
const MASTER_NAMES = Object.keys(MASTERING_PRESETS);
const QUESTION = /^(what|how|why|which|does|do|is|are|should|when|where|who)\b/;
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 'track 2' → '2', 'the drums track' → 'drums', '"Hook"' → 'hook' */
const refWords = w => { const x = clean(String(w).trim()).replace(/^the\s+/, ''); const n = /^track\s*#?\s*(\d{1,2})$/.exec(x); return n ? n[1] : x.replace(/^track\s+/, '').replace(/\s+track$/, '').trim(); };
/** a track reference inside a sentence → the words to look up ('2', 'vocals', 'selected', '') */
function trackRef(s) {
  const n = /\btrack\s*(?:#|no\.?|number)?\s*(\d{1,2})\b/.exec(s); if (n) return n[1];
  if (/\b(this|selected|current)\s+track\b/.test(s)) return 'selected';
  const q = /["“‘']([^"”’']{1,40})["”’']/.exec(s); if (q) return q[1];
  const on = /\b(?:on|of|to|for)\s+(?:the\s+)?([\w#&' -]{1,40}?)(?:\s+track)?\s*(?:to\b|at\b|$)/.exec(s); if (on) return on[1].trim();
  return '';
}

/**
 * Parse one sentence into a project action, or null. Understands (case-insensitive, a few phrasings each):
 *   set the tempo/BPM to 92 · 92 bpm · key to F# minor · add a vocal/drums/synth/bass track [called X] · remove/delete track 2 ·
 *   rename track 1 to Lead · rename "Vocals" to Hook · mute/unmute/solo/unsolo the drums · set volume of vocals to 80% ·
 *   apply Ocean to vocals · use the Classic style · master it with Warm / apply Loud mastering · mastering off
 */
export function parseAction(text) {
  const raw = String(text || '').trim().replace(/^(?:hey\s+)?(?:please\s+|can you\s+|could you\s+|would you\s+|lumalab(?: ai)?,?\s+)+/i, ''), s = raw.toLowerCase(); if (!s) return null;
  if (QUESTION.test(s)) return null; // "what does the Classic style do?" is a question, not a command
  let m;
  // tempo
  if ((m = /\b(?:bpm|tempo)\b\D{0,12}?(\d{2,3})\b/.exec(s)) || (m = /\b(\d{2,3})\s*bpm\b/.exec(s))) { const bpm = +m[1]; if (bpm >= 30 && bpm <= 300) return { act: 'bpm', bpm }; }
  // key
  if ((m = /\bkey\b(?:\s+(?:to|of|in|=))?\s+([a-g](?:#|b|♯|♭)?)(?:\s*(major|minor|maj|min|m)\b)?/.exec(s))) {
    const key = noteIndex(m[1]); if (key != null) return { act: 'key', key, scale: m[2] ? (/^(minor|min|m)$/.test(m[2]) ? 'minor' : 'major') : null };
  }
  // mastering
  if (/\bmaster(?:ing)?\b/.test(s) && /\b(off|remove|disable|no)\b/.test(s) && !/\bnot\b/.test(s)) return { act: 'masteroff' };
  if (/\bmaster(?:ing|ed)?\b/.test(s)) { const name = MASTER_NAMES.find(n => new RegExp(`(^|[^a-z])${esc(n.toLowerCase())}([^a-z]|$)`).test(s)); if (name) return { act: 'master', preset: name }; }
  // vocal style (a Vocal Styles preset)
  const style = [...VOCAL_STYLES].sort((a, b) => b.name.length - a.name.length).find(v => new RegExp(`(^|[^a-z])${esc(v.name.toLowerCase())}([^a-z]|$)`).test(s));
  if (style && /\b(apply|use|put|add|set|give|try|switch)\b|\bstyle\b|\bpreset\b/.test(s)) return { act: 'style', style: style.id, track: trackRef(s.replace(style.name.toLowerCase(), '')) };
  // add track
  if ((m = /\b(?:add|new|create|make)\b(?:\s+(?:a|an|another|one more))?\s+(?:new\s+)?([\w ]{0,20}?)\s*track\b(?:\s+(?:called|named)\s+(.+))?/.exec(s))) {
    return { act: 'add', type: typeOf(m[1]) || 'audio', name: m[2] ? clean(raw.slice(raw.toLowerCase().indexOf(m[2]), raw.toLowerCase().indexOf(m[2]) + m[2].length)) : null };
  }
  // rename
  if ((m = /\brename\b\s+(?:the\s+)?(.+?)\s+(?:to|as|into)\s+(.+)$/.exec(s))) {
    const start = raw.length - m[2].length;
    return { act: 'rename', track: refWords(m[1]), name: clean(raw.slice(start)) };
  }
  // remove
  if ((m = /\b(?:remove|delete)\b\s+(?:the\s+)?(.+?)$/.exec(s)) && /\btrack\b/.test(s)) return { act: 'remove', track: refWords(m[1]) };
  // mute / solo
  if ((m = /\b(unmute|mute|unsolo|solo)\b\s+(?:the\s+)?(.+?)(?:\s+track)?$/.exec(s))) {
    return { act: m[1].replace('un', ''), on: !m[1].startsWith('un'), track: refWords(m[2]) };
  }
  // volume
  if (/\b(volume|level|louder|quieter|gain)\b/.test(s) && (m = /(\d{1,3})\s*(?:%|percent)/.exec(s) || /\bto\s+(\d{1,3})\b/.exec(s) || /(\d{1,3})(?!.*\d)/.exec(s))) {
    const rest = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/\s+to\s*$/, ' '), lead = /^(?:set\s+)?(?:the\s+)?([\w#&' -]{1,30}?)\s+(?:volume|level|gain)\b/.exec(rest);
    return { act: 'volume', volume: pct(m[1]) / 100, track: trackRef(rest) || (lead && !/^(set|the|turn|make)$/.test(lead[1]) ? refWords(lead[1]) : '') };
  }
  return null;
}

/** find a track: '2' (number), 'selected', a name (exact, then contained), a type word ('drums'), else the fallback */
export function findTrack(p, ref, { selected = null, preferAudio = false } = {}) {
  const tracks = p?.tracks || []; const r = String(ref ?? '').trim().toLowerCase();
  const sel = tracks.find(t => t.id === selected);
  if (!r || r === 'selected' || r === 'it' || r === 'this') return (preferAudio ? (sel?.type === 'audio' ? sel : tracks.find(t => t.type === 'audio')) : sel) || (preferAudio ? null : tracks[0]) || null;
  if (/^\d+$/.test(r)) return tracks[+r - 1] || null;
  return tracks.find(t => t.name.toLowerCase() === r) || tracks.find(t => t.name.toLowerCase().includes(r) || r.includes(t.name.toLowerCase()))
    || (typeOf(r) ? tracks.find(t => t.type === typeOf(r)) : null) || null;
}

/** a short label for the undo history */
export function actionLabel(a) {
  return { bpm: 'AI: tempo', key: 'AI: key', master: 'AI: mastering', masteroff: 'AI: mastering off', style: 'AI: vocal style', add: 'AI: add track', remove: 'AI: remove track', rename: 'AI: rename track', mute: 'AI: mute', solo: 'AI: solo', volume: 'AI: volume' }[a?.act] || 'AI action';
}

/**
 * Check an action against the project before committing: { ok: true, track } or { ok: false, reply } (nothing changes).
 */
export function checkAction(p, a, o = {}) {
  if (!p) return { ok: false, reply: 'Open or create a project first — then I can change it for you.' };
  if (['style', 'remove', 'rename', 'mute', 'solo', 'volume'].includes(a.act)) {
    const t = findTrack(p, a.track, { selected: o.selected, preferAudio: a.act === 'style' });
    if (!t) return { ok: false, reply: a.act === 'style' ? 'Add or record a vocal (audio) track first, then ask again.' : `I couldn't find a track called “${a.track || '?'}”.` };
    if (a.act === 'style' && t.type !== 'audio') return { ok: false, reply: `Vocal styles go on audio tracks — “${t.name}” is a ${t.type} track.` };
    if (a.act === 'rename' && !String(a.name || '').trim()) return { ok: false, reply: 'What should the new name be?' };
    return { ok: true, track: t };
  }
  return { ok: true, track: null };
}

/** perform the action on project p (call inside ONE commit) and return the reply text */
export function applyAction(p, a, o = {}) {
  const chk = checkAction(p, a, o); if (!chk.ok) return chk.reply;
  const t = chk.track;
  switch (a.act) {
    case 'bpm': { const old = p.bpm; p.bpm = a.bpm; refreshPatternClips(p, old); return `Tempo set to ${a.bpm} BPM (was ${old}).`; }
    case 'key': { p.key = a.key; if (a.scale) p.scale = a.scale; return `Key set to ${NOTE_NAMES[a.key]} ${p.scale === 'minor' ? 'minor' : p.scale === 'major' ? 'major' : p.scale}.`; }
    case 'master': { p.mastering = { ...(p.mastering || {}), enabled: true, preset: a.preset, intensity: p.mastering?.intensity ?? 50 }; return `Mastering on: ${a.preset} — ${MASTERING_PRESETS[a.preset].desc}`; }
    case 'masteroff': { p.mastering = { ...(p.mastering || {}), enabled: false }; return 'Mastering is off.'; }
    case 'style': {
      const st = findTuneStyle(a.style); setTuneStyle(t, st.id, p); if (st.tune?.scale === 'chromatic') t.tune.scale = 'chromatic';
      t.tune = normTune(t.tune, p);
      return `${st.name} is on “${t.name}”${st.id === 'classic' ? ' — Classic is the one style that pitch-corrects.' : ' — no pitch correction (only Classic auto-tunes).'}`;
    }
    case 'add': { const nt = createTrack(p, a.type, a.name || undefined); o.select?.(nt.id); return `Added a ${a.type === 'audio' ? 'vocal' : a.type} track “${nt.name}”.`; }
    case 'remove': { deleteTrack(p, t.id); return `Removed “${t.name}” and its clips.`; }
    case 'rename': { const old = t.name; t.name = String(a.name).trim().slice(0, 40); return `Renamed “${old}” to “${t.name}”.`; }
    case 'mute': { t.mute = !!a.on; return `${a.on ? 'Muted' : 'Unmuted'} “${t.name}”.`; }
    case 'solo': { t.solo = !!a.on; return `${a.on ? 'Soloed' : 'Unsoloed'} “${t.name}”.`; }
    case 'volume': { t.volume = Math.max(0, Math.min(1.5, a.volume)); return `“${t.name}” volume set to ${Math.round(t.volume * 100)}%.`; }
    default: return 'I can’t do that one yet.';
  }
}
