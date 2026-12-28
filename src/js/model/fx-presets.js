// 1.7.5 My Presets with a name and a photo. The list lives in app.settings.userPresets (works offline, no account) —
// each entry: { id, name, desc, chain: [[type, params, enabled, custom?]…], blend, image (small data URL),
// imageUrl (cloud copy), author, created, updated, fav }. When signed in, presets sync to Supabase
// (public.fx_presets, owner-only RLS) and photos to the "preset-art" bucket (supabase/migrations/…_v175_collab_presets.sql).
export const PRESET_NAME_MAX = 40;
export const MAX_PRESETS = 200;
const rid = () => 'pre_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** give old presets (1.6–1.7.4: name-keyed, no id) an id so they can sync and carry a photo */
export function listPresets(list = []) {
  return (Array.isArray(list) ? list : []).filter(u => u && u.name && Array.isArray(u.chain)).map(u => (u.id ? u : { ...u, id: 'pre_' + slug(u.name) + '_' + (u.created || 0).toString(36) }));
}
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'preset';

export function presetNameError(name, list = [], id = null) {
  const n = String(name || '').trim();
  if (!n) return 'Give the preset a name';
  if (n.length > PRESET_NAME_MAX) return `Up to ${PRESET_NAME_MAX} characters`;
  if (listPresets(list).some(u => u.name.toLowerCase() === n.toLowerCase() && u.id !== id)) return `You already have a preset called “${n}”`;
  return '';
}

/** add or update one preset (pure): returns the new list, newest first */
export function savePreset(list, p) {
  const all = listPresets(list), now = Date.now();
  p = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)); // never wipe a field with undefined (e.g. id)
  const old = p.id ? all.find(u => u.id === p.id) : null;
  const next = { ...(old || { id: rid(), created: now }), ...p, name: String(p.name ?? old?.name ?? '').trim().slice(0, PRESET_NAME_MAX), updated: now };
  if (p.image === null) { next.image = ''; next.imageUrl = ''; }
  return [next, ...all.filter(u => u.id !== next.id)].slice(0, MAX_PRESETS);
}

/** remove one preset (pure): { list, removed } */
export function deletePreset(list, id) {
  const all = listPresets(list), removed = all.find(u => u.id === id) || null;
  return { list: all.filter(u => u.id !== id), removed };
}
export const toggleFavorite = (list, id) => listPresets(list).map(u => (u.id === id ? { ...u, fav: !u.fav } : u));
/** the photo to show: local copy first (instant, offline), then the cloud URL */
export const presetImage = u => u?.image || u?.imageUrl || '';

export function dataUrlToBlob(d) {
  const [h, b] = String(d).split(','), mime = (h.match(/data:([^;]+)/) || [])[1] || 'image/jpeg', bin = atob(b || ''), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: mime });
}
export const blobToDataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

/**
 * Two-way sync with Supabase (last change wins per preset; deletes travel as tombstones).
 * @param {{list: object[], trash: {id, at}[], client: object, userId: string}} o
 * @returns {Promise<{list: object[], trash: object[]}>}
 */
export async function syncPresets({ list, trash = [], client: c, userId }) {
  const local = listPresets(list);
  const { data: rows, error } = await c.from('fx_presets').select('id,name,category,image_url,chain,blend,deleted,updated_at').eq('user_id', userId);
  if (error) throw new Error(error.message);
  const out = new Map(local.map(u => [u.id, u])), tomb = new Map(trash.map(t => [t.id, t.at || 0]));
  for (const r of rows || []) {
    const l = out.get(r.id), ru = Date.parse(r.updated_at) || 0;
    if (r.deleted) { if (l && (l.updated || 0) <= ru) out.delete(r.id); continue; }
    if (tomb.has(r.id) && tomb.get(r.id) >= ru) continue;
    if (!l || (l.updated || 0) < ru) out.set(r.id, { ...(l || {}), id: r.id, name: r.name, chain: r.chain || [], blend: r.blend ?? 1, imageUrl: r.image_url || '', image: l && l.imageUrl === r.image_url ? l.image : '', updated: ru, created: l?.created || ru });
  }
  const remote = new Map((rows || []).map(r => [r.id, r]));
  for (const u of out.values()) {
    const r = remote.get(u.id); if (r && (u.updated || 0) <= (Date.parse(r.updated_at) || 0)) continue;
    let url = u.imageUrl || '';
    if (u.image && !url) {
      const path = `${userId}/${u.id}-${Date.now()}.${u.image.startsWith('data:image/webp') ? 'webp' : 'jpg'}`, blob = dataUrlToBlob(u.image);
      const up = await c.storage.from('preset-art').upload(path, blob, { upsert: true, contentType: blob.type });
      if (!up.error) { url = c.storage.from('preset-art').getPublicUrl(path).data.publicUrl; u.imageUrl = url; }
    }
    const res = await c.from('fx_presets').upsert({ id: u.id, user_id: userId, name: u.name, chain: u.chain || [], blend: Math.max(0, Math.min(1, u.blend ?? 1)), image_url: url || null, deleted: false, updated_at: new Date(u.updated || Date.now()).toISOString() });
    if (res.error) throw new Error(res.error.message);
  }
  for (const [id] of tomb) if (remote.has(id) && !remote.get(id).deleted) await c.from('fx_presets').update({ deleted: true, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
  return { list: [...out.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0)), trash: [...tomb].map(([id, at]) => ({ id, at })).slice(-200) };
}
