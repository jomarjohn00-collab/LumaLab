// 1.7.1 professional FX browser model (pure, unit-tested): browser categories, card text, search, sort, favorites and
// "recently used". Every built-in effect maps to exactly one browser category; custom FX live under My FX.
import { EFFECTS } from './effects-def.js';

export const BROWSER_CATS = [
  ['all', 'All'], ['vocal', 'Vocal'], ['reverb', 'Reverb'], ['delay', 'Delay'], ['modulation', 'Modulation'], ['dynamics', 'Dynamics'],
  ['filter', 'Filter'], ['special', 'Special'], ['genre', 'Genre presets'], ['myfx', 'My FX'], ['favorites', 'Favorites'], ['recent', 'Recent'],
];
export const SORTS = [['featured', 'Featured'], ['az', 'A–Z'], ['category', 'Category'], ['recent', 'Recently used']];

const VOCAL = new Set(['autotune', 'pitchcorrect', 'tunePro', 'pitch', 'formant', 'harmony', 'doubler', 'vocalcomp', 'clarity', 'breath', 'deesser', 'deEsser', 'enhancer', 'exciter', 'noiseRemover', 'gate', 'brightVoice', 'deepVoice']);
const DYN = new Set(['compressor', 'proComp', 'limiter', 'multiband', 'expander', 'transient', 'sidechain', 'rider', 'maximizer', 'balancer', 'punch', 'dynamicEq']);
const FILTER = new Set(['highpass', 'lowpass', 'bandpass', 'notch', 'eq3', 'geq', 'parametric', 'eq5', 'eq8', 'eq10', 'eqTone', 'sweepFilter']);
const MOD = new Set(['chorus', 'chorusPro', 'flanger', 'phaser', 'tremolo', 'vibrato', 'rotary', 'autopan', 'widener']);
/** the browser category of a built-in effect */
export function browserCat(type) {
  const d = EFFECTS[type]; if (!d) return 'special';
  if (VOCAL.has(type)) return 'vocal';
  if (DYN.has(type)) return 'dynamics';
  if (FILTER.has(type)) return 'filter';
  if (MOD.has(type)) return 'modulation';
  if (/reverb|verb|earlyRef|shimmer|convolution/i.test(type) || d.tag === 'Reverb') return 'reverb';
  if (/delay|echo|slapback|pingpong|multitap/i.test(type) || d.tag === 'Delay') return 'delay';
  return 'special';
}
/** short one-line description for a card (first clause of the effect's description, max ~44 chars) */
export function shortDesc(type) {
  const CUSTOM = { proReverb: 'Add space and depth', proDelay: 'Create echoes', chorus: 'Wide and rich', chorusPro: 'Wide and rich', flanger: 'Jet-plane sweep', phaser: 'Smooth phase shift', eq10: 'Balance your sound',
    distortion: 'Add grit and power', proComp: 'Control dynamics', compressor: 'Control dynamics', limiter: 'Prevent clipping', gate: 'Remove noise', pitch: 'Change pitch', autopan: 'Pan automatically',
    sweepFilter: 'Shape your sound', tremolo: 'Modulate volume', bitcrusher: 'Add lo-fi texture', widener: 'Widen your mix', autotune: 'Real-time pitch correction', exciter: 'Sparkle and presence' };
  if (CUSTOM[type]) return CUSTOM[type];
  const d = EFFECTS[type]?.desc || ''; const first = d.split(/[.:;(—]/)[0].trim();
  return first.length > 44 ? first.slice(0, 42).replace(/\s+\S*$/, '') + '…' : first;
}
/** names of the effects shown first in "Featured" order (the professional editors) */
const FEATURED = ['autotune', 'proReverb', 'proDelay', 'eq10', 'proComp', 'chorus', 'flanger', 'phaser', 'distortion', 'limiter', 'gate', 'pitch', 'autopan', 'sweepFilter', 'tremolo', 'bitcrusher', 'widener', 'deesser', 'saturation', 'doubler', 'exciter', 'multiband', 'dynamicEq', 'formant', 'telephone', 'radio', 'robot', 'lofi'];

/** list of built-in FX cards for a category / search / sort */
export function browseEffects({ cat = 'all', q = '', sort = 'featured', favorites = [], recent = [] } = {}) {
  const ql = q.trim().toLowerCase(), fav = new Set(favorites);
  let list = Object.entries(EFFECTS).filter(([, d]) => !d.hidden).map(([type, d]) => ({ type, name: d.name, desc: shortDesc(type), cat: browserCat(type), tag: d.tag, fav: fav.has(type), pro: !!d.pro }));
  if (cat === 'favorites') list = list.filter(x => x.fav);
  else if (cat === 'recent') list = recent.map(id => list.find(x => x.type === id)).filter(Boolean);
  else if (cat !== 'all' && cat !== 'myfx' && cat !== 'genre') list = list.filter(x => x.cat === cat);
  if (ql) list = list.filter(x => `${x.name} ${x.desc} ${x.tag} ${x.cat} ${EFFECTS[x.type].desc}`.toLowerCase().includes(ql));
  // one card per name: the professional editor wins over an older effect with the same display name
  const seen = new Map(); for (const x of list) { const k = x.name.toLowerCase(); if (!seen.has(k) || (x.pro && !seen.get(k).pro)) seen.set(k, x); }
  list = [...seen.values()];
  const rank = t => { const i = FEATURED.indexOf(t); return i < 0 ? 999 : i; };
  if (sort === 'az') list.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === 'category') list.sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));
  else if (sort === 'recent' && cat !== 'recent') { const r = t => { const i = recent.indexOf(t); return i < 0 ? 999 : i; }; list.sort((a, b) => r(a.type) - r(b.type) || rank(a.type) - rank(b.type)); }
  else if (cat !== 'recent') list.sort((a, b) => rank(a.type) - rank(b.type) || a.name.localeCompare(b.name));
  return list;
}

/** custom FX cards (My FX): search, category filter, favorites first, then newest */
export function browseCustom(list = [], { q = '', category = '', sort = 'featured' } = {}) {
  const ql = q.trim().toLowerCase();
  let out = list.filter(c => (!category || c.category === category) && (!ql || `${c.name} ${c.desc || ''} ${c.category || ''} ${c.creator || ''}`.toLowerCase().includes(ql)));
  if (sort === 'az') out = out.sort((a, b) => a.name.localeCompare(b.name));
  else out = out.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || (b.updated || b.created || 0) - (a.updated || a.created || 0));
  return out;
}

/** most-recent-first list of used ids, deduplicated, capped */
export const pushRecent = (list = [], id, max = 16) => [id, ...list.filter(x => x !== id)].slice(0, max);
export const toggleIn = (list = [], id) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]);

/* ---------------- 1.7.7 preset browser tabs (like the reference): what kind of sound a chain makes ---------------- */
export const PRESET_TABS = [['c-vocals', 'Vocals'], ['c-enhanced', 'Enhanced'], ['c-modulated', 'Modulated'], ['c-pushed', 'Pushed'], ['c-amped', 'Amped'], ['c-vintage', 'Vintage'], ['c-tones', 'Tones'], ['c-ambient', 'Ambient']];
const T_ = {
  vocals: ['autotune', 'pitchcorrect', 'harmony', 'deesser', 'deEsser', 'vocalcomp', 'tunePro', 'doubler', 'breath'],
  enhanced: ['enhancer', 'exciter', 'clarity', 'brightVoice', 'noiseRemover', 'deesser', 'deEsser', 'dynamicEq'],
  modulated: ['chorus', 'chorusPro', 'flanger', 'phaser', 'tremolo', 'vibrato', 'rotary', 'autopan', 'doubler', 'widener'],
  pushed: ['saturation', 'maximizer', 'multiband', 'punch', 'transient', 'proComp', 'limiter'],
  amped: ['distortion', 'overdrive', 'fuzz', 'radio'],
  vintage: ['tape', 'vinyl', 'lofi', 'radio', 'telephone', 'bitcrusher', 'analogDelay', 'echo', 'springReverb'],
  tones: ['eq3', 'eq5', 'eq8', 'eq10', 'geq', 'parametric', 'eqTone', 'lowpass', 'highpass', 'bandpass', 'sweepFilter', 'notch'],
  ambient: ['shimmer', 'hallReverb', 'reverseReverb', 'convolution', 'proReverb', 'reverb', 'plateReverb', 'pingpong', 'dualDelay', 'proDelay'],
};
/** the browser tabs a chain ([[type, params], …]) belongs to: Vocals · Enhanced · Modulated · Pushed · Amped · Vintage · Tones · Ambient */
export function presetTabs(chain = []) {
  const types = chain.map(c => (Array.isArray(c) ? c[0] : c?.type)).filter(Boolean), par = t => (chain.find(c => (Array.isArray(c) ? c[0] : c?.type) === t) || [])[1] || {};
  const has = k => types.some(t => T_[k].includes(t)), out = [];
  if (has('vocals')) out.push('c-vocals');
  if (has('enhanced')) out.push('c-enhanced');
  if (has('modulated')) out.push('c-modulated');
  const comp = ['compressor', 'vocalcomp'].some(t => types.includes(t) && ((par(t).ratio ?? 0) >= 5 || (par(t).amount ?? 0) >= 0.6 || (par(t).makeup ?? 0) >= 6));
  if (has('pushed') || comp) out.push('c-pushed');
  if (has('amped')) out.push('c-amped');
  if (has('vintage')) out.push('c-vintage');
  const eqs = types.filter(t => T_.tones.includes(t) && !(t === 'highpass' && (par(t).frequency ?? 90) < 160)).length;
  if (eqs >= 2 || (eqs >= 1 && types.length <= 3) || types.some(t => ['sweepFilter', 'bandpass', 'lowpass'].includes(t))) out.push('c-tones');
  const wet = types.some(t => ['shimmer', 'hallReverb', 'reverseReverb', 'convolution'].includes(t)) || types.some(t => /reverb|Reverb|Delay|delay|pingpong/.test(t) && ((par(t).mix ?? 0) >= 0.25 || (par(t).decay ?? 0) >= 3));
  if (wet) out.push('c-ambient');
  return out;
}
/** 1.7.7 effects browser categories (the reference's Recommended · One Knobs · Polish · Amps · Limiter · Rhythmic · Reverb …) */
export const EFFECT_SECTIONS = [
  ['recommended', 'Recommended', 'Picked for this kind of track.'],
  ['oneknob', 'One Knobs', 'Big-knob effects: one or two controls, instant results.'],
  ['polish', 'Polish', 'Clean up noise, harsh "s" sounds, rumble and mud.'],
  ['amps', 'Amps', 'Warmth, grit, drive and distortion.'],
  ['limiter', 'Limiter', 'Tame sharp and sudden volume changes.'],
  ['dynamics', 'Dynamics', 'Compressors, levelers and transient shapers.'],
  ['rhythmic', 'Rhythmic', 'Add movement to your track with tempo-synced effects.'],
  ['reverb', 'Reverb', 'Recreate the ambiance of rooms, halls or plates for added depth.'],
  ['delay', 'Delay', 'Echoes: stereo, ping-pong, tape, slapback and more.'],
  ['modulation', 'Modulation', 'Chorus, flanger, phaser and width.'],
  ['eq', 'EQ & Filters', 'Shape the frequency balance.'],
  ['pitch', 'Pitch & Voice', 'Pitch, harmony and voice character.'],
  ['creative', 'Creative', 'Lo-fi, radio, robots and glitches.'],
];
/** the section of the effects browser an effect is listed under (besides Recommended) */
export function effectSection(type, def) {
  if (!def) return 'creative';
  if (def.rack) return 'oneknob';
  if (['limiter', 'maximizer'].includes(type)) return 'limiter';
  if (def.tempoSync || ['tremolo', 'autopan', 'tapestop', 'stutter', 'glitch', 'sidechain'].includes(type)) return 'rhythmic';
  const c = def.category, tag = (def.tag || '').toLowerCase();
  if (def.worklet && /pitch|tune|harmon|formant/i.test(type + ' ' + tag) || ['autotune', 'pitchcorrect', 'pitch', 'harmony', 'formant', 'deepVoice', 'alien'].includes(type)) return 'pitch';
  if (c === 'drive' || ['distortion', 'overdrive', 'fuzz', 'saturation', 'tape'].includes(type)) return 'amps';
  if (c === 'polish' || c === 'vocal') return 'polish';
  if (c === 'dynamics') return 'dynamics';
  if (tag.includes('reverb') || /reverb|shimmer|convolution|earlyRef/i.test(type)) return 'reverb';
  if (tag.includes('delay') || c === 'delay' || /delay|echo|pingpong|slapback|multitap/i.test(type)) return 'delay';
  if (c === 'modulation') return 'modulation';
  if (c === 'tone' || c === 'eq') return 'eq';
  if (c === 'pitch') return 'pitch';
  return 'creative';
}
