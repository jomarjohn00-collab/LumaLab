// 1.6.5 Custom FX builder: the data model (pure, unit-tested, shared by the builder UI and the audio engine).
//
// A custom effect is a small rack of catalogue effects saved under its own name and category:
//   { name, category, desc, color, routing: 'serial' | 'parallel',
//     slots:  [{ type, params, mix, level (dB), enabled }],         // up to MAX_SLOTS effects from the full catalogue
//     macros: [{ name, value, targets: [{ slot, param, min, max }] }], // up to MAX_MACROS knobs, each driving several params
//     mix, output (dB), created }
// In a track's chain it is one effect item of type 'custom' that carries a copy of the definition, so a project keeps
// sounding the same after the saved custom effect is edited or deleted, or when it is opened on another device:
//   { id, type: 'custom', enabled, custom: <definition>, params: { mix, output, m0 … m7 } }
// Everything here is free: no locked effects, no slot or save limits beyond what keeps the audio graph sane.
import { EFFECTS, defaultParams } from './effects-def.js';

export const MAX_SLOTS = 16;
export const MAX_MACROS = 8;
export const CUSTOM_CATEGORIES = ['Vocal', 'R&B', 'Pop', 'Rap / Hip-Hop', 'Reverb', 'Delay', 'EQ', 'Dynamics', 'Modulation', 'Filter', 'Special', 'Creative', 'Drive', 'Lo-Fi', 'Cinematic', 'Mastering', 'Other'];
export const ROUTINGS = [['serial', 'Serial'], ['parallel', 'Parallel']];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const MK = i => 'm' + i;

/** clamp one parameter value to its catalogue range (choices must be one of the options) */
export function clampParam(type, key, v) {
  const p = EFFECTS[type]?.params?.[key]; if (!p) return undefined;
  if (p.type === 'choice') { const opt = p.options.find(([o]) => String(o) === String(v)); return opt ? opt[0] : p.def; }
  if (p.type === 'track') return typeof v === 'string' ? v : '';
  return clamp(num(v, p.def), p.min, p.max);
}

/** a fresh slot for an effect type with its default settings */
export const newSlot = (type, params = {}) => ({ type, params: { ...defaultParams(type), ...params }, mix: 1, level: 0, enabled: true });

/** an empty definition */
let idc = 0;
export const newCfxId = () => `cfx_${Date.now().toString(36)}${(idc++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const newCustomDef = (name = 'My FX') => ({ id: newCfxId(), name, category: 'Vocal', desc: '', color: '', routing: 'serial', slots: [], macros: [], mix: 1, output: 0, created: Date.now(), artwork: '', creator: '', favorite: false });
/** 1.7.1 artwork: a square JPEG/PNG/WebP data URL (kept small: ~320 px) */
export const validArtwork = a => (typeof a === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a) && a.length <= 600000 ? a : '');

/**
 * Sanitise a definition (from the builder, a saved setting, a shared file or a project): unknown effect types are
 * dropped, every value is clamped to its range, macro targets that point nowhere are removed. Never throws.
 */
export function sanitizeCustomDef(d) {
  const src = d && typeof d === 'object' ? d : {};
  const slots = (Array.isArray(src.slots) ? src.slots : []).filter(s => s && EFFECTS[s.type] && s.type !== 'sidechain').slice(0, MAX_SLOTS).map(s => {
    const params = {}; for (const k of Object.keys(EFFECTS[s.type].params)) params[k] = clampParam(s.type, k, s.params?.[k] ?? EFFECTS[s.type].params[k].def);
    return { type: s.type, params, mix: clamp(num(s.mix, 1), 0, 1), level: clamp(num(s.level, 0), -24, 12), enabled: s.enabled !== false };
  });
  const macros = (Array.isArray(src.macros) ? src.macros : []).slice(0, MAX_MACROS).map((m, i) => ({
    name: String(m?.name || `Macro ${i + 1}`).slice(0, 20),
    value: clamp(num(m?.value, 0.5), 0, 1),
    targets: (Array.isArray(m?.targets) ? m.targets : []).filter(t => slots[t?.slot] && (t.param === 'mix' || t.param === 'level' || EFFECTS[slots[t.slot].type].params[t.param])).slice(0, 12).map(t => {
      const [lo, hi] = paramRange(slots[t.slot].type, t.param);
      return { slot: t.slot | 0, param: t.param, min: clamp(num(t.min, lo), lo, hi), max: clamp(num(t.max, hi), lo, hi) };
    }),
  }));
  return {
    name: String(src.name || 'My FX').trim().slice(0, 40) || 'My FX', category: CUSTOM_CATEGORIES.includes(src.category) ? src.category : 'Other',
    desc: String(src.desc || '').slice(0, 120), color: typeof src.color === 'string' ? src.color.slice(0, 16) : '',
    routing: src.routing === 'parallel' ? 'parallel' : 'serial', slots, macros,
    mix: clamp(num(src.mix, 1), 0, 1), output: clamp(num(src.output, 0), -24, 12), created: num(src.created, Date.now()),
    // 1.7.1 identity: stable id, cover artwork, creator, last edit, favorite; enhancer = which AI Vocal Enhancer mode built it
    id: typeof src.id === 'string' && /^[\w-]{3,64}$/.test(src.id) ? src.id : newCfxId(), artwork: validArtwork(src.artwork), artUrl: typeof src.artUrl === 'string' && /^https:\/\//.test(src.artUrl) ? src.artUrl.slice(0, 500) : '',
    creator: String(src.creator || '').slice(0, 40), updated: num(src.updated, num(src.created, Date.now())), favorite: !!src.favorite,
    ...(src.enhancer ? { enhancer: String(src.enhancer).slice(0, 12) } : {}),
  };
}

/** numeric range of a slot parameter (choices map to their option index range; mix/level are slot controls) */
export function paramRange(type, key) {
  if (key === 'mix') return [0, 1];
  if (key === 'level') return [-24, 12];
  const p = EFFECTS[type]?.params?.[key]; if (!p) return [0, 1];
  if (p.type === 'choice') return [0, p.options.length - 1];
  return [p.min, p.max];
}
/** params a macro can drive: every numeric and choice parameter of the effect (its Mix included) plus the slot level */
export const macroTargetsFor = type => [...Object.entries(EFFECTS[type]?.params || {}).filter(([, p]) => p.type !== 'track').map(([k, p]) => [k, p.label]), ['level', 'Slot level']].filter((x, i, a) => a.findIndex(y => y[0] === x[0]) === i);

/**
 * Resolve the settings of every slot at the given macro positions: each macro target sets its param to
 * min + (max - min) * macro (log-interpolated for log-scaled frequency params, rounded to the param's step, choices
 * picked by index). Later macros win when two drive the same param.
 * @returns {{type, params, mix, level, enabled}[]}
 */
export function resolveSlots(def, macroValues = {}) {
  const out = def.slots.map(s => ({ ...s, params: { ...defaultParams(s.type), ...s.params } }));
  def.macros.forEach((m, i) => {
    const k = clamp(num(macroValues[MK(i)], m.value), 0, 1);
    for (const t of m.targets) {
      const slot = out[t.slot]; if (!slot) continue;
      const p = EFFECTS[slot.type].params[t.param];
      let v = p?.log && t.min > 0 && t.max > 0 ? t.min * Math.pow(t.max / t.min, k) : t.min + (t.max - t.min) * k;
      if (t.param === 'level') slot.level = clamp(v, -24, 12);
      else if (p?.type === 'choice') slot.params[t.param] = p.options[clamp(Math.round(v), 0, p.options.length - 1)][0];
      else if (p) { if (p.step >= 1) v = Math.round(v / p.step) * p.step; slot.params[t.param] = clamp(v, p.min, p.max); }
    }
  });
  return out;
}

/** parallel routing: each branch is weighted by its mix; the sum is normalised so stacking branches does not get louder */
export function parallelWeights(slots) {
  const on = slots.map(s => (s.enabled ? s.mix * Math.pow(10, s.level / 20) : 0)), sum = on.reduce((a, b) => a + b, 0);
  return on.map(w => (sum > 1 ? w / sum : w));
}

/** what forces the audio graph to rebuild (everything else is a smooth parameter update) */
export const customSignature = def => JSON.stringify([def.routing, def.slots.map(s => [s.type, s.enabled, s.type === 'pitch' ? s.params.mode : 0, s.type === 'phaser' ? s.params.stages : 0, s.type === 'convolution' ? s.params.ir : 0])]);

let cfc = 0;
/** a chain item that plays a custom effect */
export function newCustomFx(def) {
  const d = sanitizeCustomDef(def), params = { mix: d.mix, output: d.output };
  d.macros.forEach((m, i) => { params[MK(i)] = m.value; });
  return { id: `fx_${Date.now().toString(36)}c${(cfc++).toString(36)}`, type: 'custom', enabled: true, custom: d, params };
}

/** the knobs a custom chain item shows in the effects panel: Mix, Output and one per macro */
export function customParamDefs(def) {
  const o = { mix: { label: 'Mix', min: 0, max: 1, def: 1, step: 0.01, unit: '%', pct: true }, output: { label: 'Output', min: -24, max: 12, def: 0, step: 0.5, unit: 'dB' } };
  def.macros.forEach((m, i) => { o[MK(i)] = { label: m.name, min: 0, max: 1, def: m.value, step: 0.01, unit: '%', pct: true }; });
  return o;
}

/** total latency of the rack from its slots' latencies: serial adds up, parallel takes the longest branch */
export const rackLatency = (routing, lats) => (routing === 'parallel' ? Math.max(0, ...lats) : lats.reduce((a, b) => a + b, 0));

/** custom effects: export/import as a portable JSON file ("lumalab-customfx") */
export function exportCustomFx(list) { return { format: 'lumalab-customfx', version: 1, effects: list.map(sanitizeCustomDef) }; }
export function importCustomFx(json, existing = []) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  const arr = Array.isArray(d) ? d : d?.format === 'lumalab-customfx' ? d.effects : d?.slots ? [d] : null;
  if (!arr) throw new Error('Not a LumaLab custom effect file');
  const names = new Set(existing.map(x => x.name)), out = [];
  for (const raw of arr) {
    const c = sanitizeCustomDef(raw); if (!c.slots.length) continue;
    let name = c.name, i = 2; while (names.has(name)) name = `${c.name.slice(0, 34)} (${i++})`;
    names.add(name); out.push({ ...c, id: existing.some(x => x.id === c.id) ? newCfxId() : c.id, name, created: Date.now(), imported: true });
  }
  return out;
}

/** a custom definition from an existing effects chain (e.g. "turn this track's chain into a custom effect") */
export function customFromChain(fxList, name = 'My FX') {
  return sanitizeCustomDef({ ...newCustomDef(name), slots: (fxList || []).filter(f => EFFECTS[f.type]).map(f => ({ type: f.type, params: f.params, mix: 1, level: 0, enabled: f.enabled })) });
}

/**
 * How long an effect keeps sounding after its input stops (seconds): reverb tails, delay repeats. The engine keeps a
 * removed or bypassed effect alive this long so tails ring out instead of being cut. Capped at 10 s.
 */
export function fxTailSeconds(fx) {
  if (!fx) return 0;
  if (fx.type === 'custom') return Math.max(0, ...(fx.custom?.slots || []).filter(s => s.enabled).map(s => fxTailSeconds(s)));
  const p = { ...(EFFECTS[fx.type] ? defaultParams(fx.type) : {}), ...(fx.params || {}) };
  let t = 0.05;
  if (p.decay !== undefined && p.decay > 0.05) t = (p.preDelay || 0) + p.decay * 1.3; // reverbs (decay in seconds)
  const fb = p.feedback ?? p.decay, time = Math.max(p.time || 0, p.timeL || 0, p.timeR || 0, p.tap4 || 0);
  if (time > 0 && fb > 0 && fb < 1) t = Math.max(t, time * Math.log(0.001) / Math.log(fb) + time);
  else if (time > 0) t = Math.max(t, time * 1.5);
  return Math.min(10, t);
}

/** 1.7.1 My FX library operations (pure: they return a new list) */
export function upsertCustom(list, def) { const d = sanitizeCustomDef({ ...def, updated: Date.now() }); const i = list.findIndex(x => x.id === d.id); return i < 0 ? [d, ...list] : list.map((x, j) => (j === i ? d : x)); }
export function uniqueCustomName(name, list, selfId = null) { const base = String(name || 'My FX').trim().slice(0, 34) || 'My FX'; let n = base, i = 2; while (list.some(x => x.name === n && x.id !== selfId)) n = `${base} (${i++})`; return n; }
export function duplicateCustom(list, id) { const c = list.find(x => x.id === id); if (!c) return list; const d = sanitizeCustomDef({ ...structuredClone(c), id: newCfxId(), name: uniqueCustomName(`${c.name} copy`, list), created: Date.now(), updated: Date.now(), favorite: false }); return [d, ...list]; }
export function renameCustom(list, id, name) { return list.map(x => (x.id === id ? { ...x, name: uniqueCustomName(name, list, id), updated: Date.now() } : x)); }
export function deleteCustom(list, id, trash = []) { const c = list.find(x => x.id === id); return { list: list.filter(x => x.id !== id), trash: c ? [{ ...c, deletedAt: Date.now() }, ...trash].slice(0, 30) : trash }; }
export function restoreCustom(list, trash, id) { const c = trash.find(x => x.id === id); if (!c) return { list, trash }; const { deletedAt, ...d } = c; return { list: [sanitizeCustomDef({ ...d, name: uniqueCustomName(d.name, list, d.id) }), ...list], trash: trash.filter(x => x.id !== id) }; }
/** ensure every saved custom FX has an id (1.7.0 lists had none) */
export const migrateCustomList = list => (Array.isArray(list) ? list.map(c => (c && c.id ? c : sanitizeCustomDef(c))) : []);
