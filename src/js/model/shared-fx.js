// 1.8.5 Share FX presets. ONLY an FX / Vocal Style preset can be shared: its name, its effect chain
// ([type, params, enabled, custom?] — catalogue effects with clamped parameters), Blend, an optional colour / small
// cover art and the creator's display name. Never audio, tracks, projects or any other user data: everything else is
// dropped by the strict validator below, which every shared payload goes through (on share, on import, on receive).
//
// Share code: "LL1." + base64url(deflate-raw(JSON)) — self-contained, imports without the server (offline, pasted in
// a chat). "LL0." + base64url(JSON) is the uncompressed fallback for engines without CompressionStream.
// Links: lumalab://fx/<id> · lumalab://fx/c/<code> (Android) and <pages url>#/fx/<id> · #/fx/c/<code> (web).
// Nothing is ever eval'd: JSON.parse + a whitelist of effect types and parameters.
import { EFFECTS } from './effects-def.js';
import { clampParam, sanitizeCustomDef } from './custom-fx.js';

export const SHARE_VERSION = 1;
export const SHARE_MAX_JSON = 32000;    // bytes of JSON (without art) — a preset is a few KB at most
export const SHARE_MAX_CODE = 24000;    // characters of a share code
export const SHARE_MAX_ART = 160000;    // a ~256 px JPEG/WebP data URL (server copy only; codes never carry art)
export const SHARE_MAX_CHAIN = 24;
export const SHARE_NAME_MAX = 40;
const TOP_KEYS = ['v', 'name', 'chain', 'blend', 'color', 'art', 'creator'];
const BLOCKED_TYPES = new Set(['sidechain']); // reads another track of the project → not shareable
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class ShareError extends Error { constructor(msg) { super(msg); this.name = 'ShareError'; } }
const fail = m => { throw new ShareError(m); };
const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
export const validColor = c => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '');
export const validArt = a => (typeof a === 'string' && a.length <= SHARE_MAX_ART && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a) ? a : '');

/** one catalogue effect's params: only known keys, clamped; track-pointing params are dropped */
function cleanParams(type, params) {
  if (params != null && !isObj(params)) fail('Effect settings are not valid');
  const out = {}, def = EFFECTS[type].params;
  for (const k of Object.keys(params || {})) if (!def[k]) fail(`Unknown setting “${cleanText(k, 20)}” for ${EFFECTS[type].name}`);
  for (const [k, p] of Object.entries(def)) { if (p.type === 'track') continue; out[k] = clampParam(type, k, (params || {})[k] ?? p.def); }
  return out;
}
/** a custom (built) effect carried inside the chain: sanitised, with identity/art/user fields stripped */
function cleanCustom(c) {
  if (!isObj(c)) fail('Custom effect is not valid');
  for (const s of Array.isArray(c.slots) ? c.slots : []) if (!s || !EFFECTS[s.type] || BLOCKED_TYPES.has(s.type)) fail('Custom effect uses an effect that can’t be shared');
  const d = sanitizeCustomDef(c);
  return { name: d.name, category: d.category, desc: cleanText(d.desc, 120), color: validColor(d.color), routing: d.routing, slots: d.slots, macros: d.macros, mix: d.mix, output: d.output };
}

/**
 * Strictly validate a shared preset payload (from anyone). Throws ShareError on anything that isn't a preset.
 * @returns {{v:number,name:string,chain:Array,blend:number,color:string,art:string,creator:string}}
 */
export function validateSharedPreset(p, { allowArt = true } = {}) {
  if (!isObj(p)) fail('This isn’t an FX preset');
  for (const k of Object.keys(p)) if (!TOP_KEYS.includes(k)) fail(`Unexpected field “${cleanText(k, 20)}” — only FX presets can be shared`);
  if (p.v != null && p.v !== SHARE_VERSION) fail('This preset was shared from a newer LumaLab — update the app');
  const name = cleanText(p.name, SHARE_NAME_MAX); if (!name) fail('The preset has no name');
  if (!Array.isArray(p.chain) || !p.chain.length) fail('The preset has no effects');
  if (p.chain.length > SHARE_MAX_CHAIN) fail(`Up to ${SHARE_MAX_CHAIN} effects`);
  const chain = p.chain.map(item => {
    if (!Array.isArray(item) || item.length < 1 || item.length > 4) fail('An effect in the chain is not valid');
    const [type, params, enabled, custom] = item;
    if (typeof type !== 'string') fail('An effect in the chain is not valid');
    if (type === 'custom') return ['custom', isObj(params) ? Object.fromEntries(Object.entries(params).filter(([k, v]) => /^(mix|output|m[0-7])$/.test(k) && Number.isFinite(+v)).map(([k, v]) => [k, clamp(+v, k === 'output' ? -24 : 0, k === 'output' ? 12 : 1)])) : {}, enabled !== false, cleanCustom(custom)];
    if (!EFFECTS[type] || BLOCKED_TYPES.has(type)) fail(`Unknown effect “${cleanText(type, 24)}”`);
    if (custom != null) fail('An effect in the chain is not valid');
    return [type, cleanParams(type, params), enabled !== false];
  });
  const blend = p.blend == null ? 1 : Number(p.blend); if (!Number.isFinite(blend)) fail('Blend is not valid');
  const out = { v: SHARE_VERSION, name, chain, blend: clamp(blend, 0, 1), color: validColor(p.color), art: allowArt ? validArt(p.art) : '', creator: cleanText(p.creator, 40) };
  if (JSON.stringify({ ...out, art: '' }).length > SHARE_MAX_JSON) fail('This preset is too large to share');
  return out;
}

/** a "My Presets" entry (or a Vocal Style chain) → share payload. Only the FX settings are read. */
export function presetToShare(u, creator = '') {
  return validateSharedPreset({ v: SHARE_VERSION, name: u?.name, chain: u?.chain, blend: u?.blend ?? 1, color: validColor(u?.color), art: validArt(u?.image), creator: creator || u?.author || '' });
}
/** share payload → fields for savePreset() (a new local preset; the caller picks a unique name) */
export const shareToPreset = s => ({ name: s.name, chain: s.chain.map(x => (x[3] ? [x[0], { ...x[1] }, x[2], structuredClone(x[3])] : [x[0], { ...x[1] }, x[2]])), blend: s.blend, color: s.color || '', image: s.art || undefined, author: s.creator || '', desc: s.creator ? `Shared by ${s.creator}` : 'Shared preset' });
export const shareSummary = s => s.chain.map(([t, , , c]) => (t === 'custom' ? c?.name : EFFECTS[t]?.name) || t).join(' → ');

/* ---------- self-contained share code ---------- */
const b64u = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = str => { if (!/^[A-Za-z0-9_-]*$/.test(str)) fail('The share code is damaged'); const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
async function pipe(bytes, Stream, limit = Infinity) {
  const r = new Blob([bytes]).stream().pipeThrough(new Stream('deflate-raw')).getReader(); const parts = []; let n = 0;
  for (;;) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > limit) { r.cancel().catch(() => { }); fail('This preset is too large to share'); } parts.push(value); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}

/** share payload → "LL1.…" code (art is never put in a code; it travels only with server shares) */
export async function encodeShareCode(p) {
  const s = validateSharedPreset(p, { allowArt: false }); delete s.art;
  const bytes = new TextEncoder().encode(JSON.stringify(s));
  if (typeof CompressionStream === 'function') return 'LL1.' + b64u(await pipe(bytes, CompressionStream));
  return 'LL0.' + b64u(bytes);
}
/** "LL1.…" (or a link that contains one) → validated payload */
export async function decodeShareCode(code) {
  const c = extractShareCode(code) || fail('That isn’t a LumaLab preset code');
  if (c.length > SHARE_MAX_CODE) fail('This preset is too large to share');
  const [tag, body] = [c.slice(0, 4), c.slice(4)];
  let bytes = unb64u(body);
  if (tag === 'LL1.') { if (typeof DecompressionStream !== 'function') fail('This device can’t open preset codes — use a link instead'); try { bytes = await pipe(bytes, DecompressionStream, SHARE_MAX_JSON + 1); } catch (e) { if (e instanceof ShareError) throw e; fail('The share code is damaged'); } }
  if (bytes.length > SHARE_MAX_JSON) fail('This preset is too large to share');
  let json; try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { fail('The share code is damaged'); }
  return validateSharedPreset(json, { allowArt: false });
}

/* ---------- links ---------- */
export const SHARE_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
/** find a share code in pasted text / a link */
export function extractShareCode(text) { const m = /(LL[01]\.[A-Za-z0-9_-]{8,})/.exec(String(text || '')); return m ? m[1] : ''; }
/** a pasted link / code → { id } | { code } | null */
export function parseShareInput(text) {
  const t = String(text || '').trim(); const code = extractShareCode(t); if (code) return { code };
  const m = /(?:^|[#/])fx\/([A-Za-z0-9_-]{8,40})(?:[/?#]|$)/.exec(t) || (SHARE_ID_RE.test(t) ? [0, t] : null);
  return m ? { id: m[1] } : null;
}
export const shareWebUrl = (base, { id, code }) => `${String(base).replace(/#.*$/, '')}#/fx/${id ? id : 'c/' + code}`;
export const shareAppUrl = ({ id, code }) => `lumalab://fx/${id ? id : 'c/' + code}`;
