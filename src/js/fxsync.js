// 1.7.1 My FX + appearance cloud sync (only when Supabase is configured and you are signed in). Custom FX live in the
// `custom_fx` table (one row per effect, RLS: owner only) with their cover in the public `fx-artwork` bucket
// (<uid>/<fx id>-<time>.jpg); the appearance choice lives in profiles.appearance. Local copies are always kept, so
// nothing is lost offline; the newest edit wins when both sides changed. Deleted effects are tombstoned (deleted=true).
import { cloudConfigured, client, auth } from './cloud.js';
import { app } from './state.js';
import { sanitizeCustomDef, migrateCustomList } from './model/custom-fx.js';
import { sanitizeAppearance } from './model/appearance.js';

let busy = false, timer = null, warned = false;
const signedIn = async () => { if (!cloudConfigured) return null; try { return await auth.user(); } catch { return null; } };
const dataUrlBlob = u => { const [h, b] = u.split(','), bin = atob(b), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: /data:([^;]+)/.exec(h)[1] }); };

/** push the local list (debounced after edits) */
export function queueFxSync() { clearTimeout(timer); timer = setTimeout(() => syncCustomFx().catch(e => { if (!warned) { warned = true; console.warn('My FX sync', e.message); } }), 2500); }

export async function syncCustomFx() {
  const u = await signedIn(); if (!u || busy) return { synced: false };
  busy = true;
  try {
    const c = await client(), local = migrateCustomList(app.settings.customFx || []);
    const { data: rows, error } = await c.from('custom_fx').select('id,def,artwork_url,updated_at,deleted').eq('user_id', u.id);
    if (error) throw new Error(error.message);
    const remote = new Map((rows || []).map(r => [r.id, r])), out = new Map(local.map(d => [d.id, d])), tomb = new Set((app.settings.customFxTrash || []).map(x => x.id));
    // pull: newer remote rows replace local ones; remote-only rows are added (unless deleted)
    for (const r of rows || []) {
      const l = out.get(r.id), ru = Date.parse(r.updated_at) || 0;
      if (r.deleted) { if (l && (l.updated || 0) <= ru) out.delete(r.id); continue; }
      if (!l ? !tomb.has(r.id) : (l.updated || 0) < ru) out.set(r.id, sanitizeCustomDef({ ...r.def, id: r.id, artUrl: r.artwork_url || '', artwork: l?.artwork && l.artUrl === r.artwork_url ? l.artwork : '', updated: ru }));
    }
    // push: local rows that are new or newer; covers go to Storage
    for (const d of out.values()) {
      const r = remote.get(d.id), ru = r ? Date.parse(r.updated_at) || 0 : -1;
      if (r && (d.updated || 0) <= ru) continue;
      let artUrl = d.artUrl || '';
      if (d.artwork && !artUrl) { const path = `${u.id}/${d.id}-${Date.now()}.jpg`, up = await c.storage.from('fx-artwork').upload(path, dataUrlBlob(d.artwork), { upsert: false, contentType: 'image/jpeg' }); if (!up.error) { artUrl = c.storage.from('fx-artwork').getPublicUrl(path).data.publicUrl; d.artUrl = artUrl; } }
      const { artwork, artUrl: _a, ...def } = d;
      const res = await c.from('custom_fx').upsert({ id: d.id, user_id: u.id, name: d.name, category: d.category, def, artwork_url: artUrl || null, deleted: false, updated_at: new Date(d.updated || Date.now()).toISOString() });
      if (res.error) throw new Error(res.error.message);
    }
    for (const id of tomb) if (remote.has(id) && !remote.get(id).deleted && !out.has(id)) await c.from('custom_fx').update({ deleted: true, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', u.id);
    app.saveSettings({ customFx: [...out.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0)), customFxSyncedAt: Date.now() });
    return { synced: true, count: out.size };
  } finally { busy = false; }
}

/** appearance: save to the profile (signed in) and load it on sign-in when this device has no explicit choice */
export async function saveAppearanceToProfile() {
  const u = await signedIn(); if (!u) return false;
  const c = await client(), a = sanitizeAppearance({ accent: app.settings.accent, theme: app.settings.theme });
  const { error } = await c.from('profiles').update({ appearance: a }).eq('id', u.id); return !error;
}
export async function loadAppearanceFromProfile() {
  const u = await signedIn(); if (!u) return null;
  const c = await client(), { data, error } = await c.from('profiles').select('appearance').eq('id', u.id).maybeSingle();
  if (error || !data?.appearance) return null; const a = sanitizeAppearance(data.appearance);
  if (a.accent === '#f31b2c' && !data.appearance.custom) delete a.accent; // 1.7.2: the old default red follows the new lavender default
  if (!app.settings.appearanceSetAt && (a.accent || a.theme)) app.saveSettings(a);
  return a;
}
