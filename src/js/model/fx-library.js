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
