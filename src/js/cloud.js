// Optional cloud layer (Supabase): accounts, profiles, cloud project storage, sharing/collaboration invites, AI assistant.
// Without a configured project (config.js empty) LumaLab runs fully on-device ("Local mode") and every cloud control
// says so instead of pretending. SECURITY: only the public anon key is ever used here; all access is enforced by Row
// Level Security and storage policies in supabase/schema.sql.
import { store, audioRecord } from './store/db.js';
import { cloudConflict } from './model/social-rules.js';

const C = window.LUMALAB_CONFIG || {};
const TEST = window.LUMALAB_TEST_CLOUD || null; // e2e seam: a fake client injected before load; production never sets it
export const cloudConfigured = !!TEST || !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY && /^https:\/\//.test(C.SUPABASE_URL));
export const aiFunction = C.AI_FUNCTION || 'ai-assistant';
export const isNative = () => !!window.Capacitor?.isNativePlatform?.();
const NATIVE_CALLBACK = 'com.lumalab.studio://auth-callback';
const redirect = () => (isNative() ? C.PUBLIC_URL || 'https://jomarjohn00-collab.github.io/LumaLab/' : location.origin + location.pathname);

let sb = null, sbp = null;
export async function client() {
  if (TEST) return TEST;
  if (!cloudConfigured) throw new Error('Cloud is not configured for this build (Local mode)');
  if (sb) return sb;
  sbp ??= import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm').then(({ createClient }) =>
    (sb = createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !isNative(), flowType: isNative() ? 'pkce' : 'implicit' } })));
  return sbp;
}
const ok = ({ data, error }) => { if (error) { const e = new Error(error.message || String(error)); e.status = error.status; e.code = error.code; throw e; } return data; };

/* ---------------- auth ---------------- */
export const auth = {
  async session() { return (await (await client()).auth.getSession()).data.session; },
  async user() { return (await this.session())?.user || null; },
  async onChange(cb) { return (await client()).auth.onAuthStateChange((ev, s) => cb(ev, s)); },
  async signUp(email, password, username, musician_roles = []) { return ok(await (await client()).auth.signUp({ email, password, options: { emailRedirectTo: redirect(), data: { username, musician_roles } } })); }, // roles: 1.6.8 sign-up question (the database keeps known roles only)
  async signIn(email, password) { return ok(await (await client()).auth.signInWithPassword({ email, password })); },
  async resend(email) { return ok(await (await client()).auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirect() } })); },
  async forgot(email) { return ok(await (await client()).auth.resetPasswordForEmail(email, { redirectTo: redirect() })); },
  async setPassword(password) { return ok(await (await client()).auth.updateUser({ password })); },
  async changeEmail(email) { return ok(await (await client()).auth.updateUser({ email }, { emailRedirectTo: redirect() })); },
  async providers() { const r = await fetch(C.SUPABASE_URL + '/auth/v1/settings', { headers: { apikey: C.SUPABASE_ANON_KEY } }); if (!r.ok) throw new Error('Could not reach the sign-in server'); return (await r.json()).external || {}; },
  async google() {
    const c = await client();
    if (!isNative()) return ok(await c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect() } }));
    // Google blocks OAuth inside WebViews, so the APK opens the system browser and returns through the app link.
    const d = ok(await c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: NATIVE_CALLBACK, skipBrowserRedirect: true } }));
    const P = window.Capacitor?.Plugins; if (P?.Browser?.open) await P.Browser.open({ url: d.url }); else window.open(d.url, '_system'); return d;
  },
  async exchangeCode(code) { return ok(await (await client()).auth.exchangeCodeForSession(code)); },
  async signOut(everywhere = false) { return ok(await (await client()).auth.signOut({ scope: everywhere ? 'global' : 'local' })); },
};

/* ---------------- profile ---------------- */
export const profiles = {
  async get(uid) { return ok(await (await client()).from('profiles').select('*').eq('id', uid).maybeSingle()); },
  async save(uid, p) {
    const row = { id: uid, username: p.username, display_name: p.display_name, avatar_url: p.avatar_url, updated_at: new Date().toISOString() };
    for (const k of ['bio', 'visibility', 'invite_policy']) if (p[k] !== undefined) row[k] = p[k]; // 1.5 columns (need the 1.5 migration)
    return ok(await (await client()).from('profiles').upsert(row));
  },
  async uploadAvatar(uid, file) {
    if (file.size > 2 * 1024 * 1024) throw new Error('Pick an image under 2 MB');
    const c = await client(), path = `${uid}/avatar-${Date.now()}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    ok(await c.storage.from('avatars').upload(path, file, { upsert: false, contentType: file.type })); // 1.7.0: upsert needs a SELECT policy the bucket doesn't have
    return c.storage.from('avatars').getPublicUrl(path).data.publicUrl;
  },
};

/* ---------------- cloud projects ---------------- */
// audio record <-> bytes: [u32 header length][JSON header][channel 0 float32]...[channel n]
export function packAudio(rec) {
  const head = new TextEncoder().encode(JSON.stringify({ id: rec.id, name: rec.name, sampleRate: rec.sampleRate, length: rec.length, channels: rec.channels.length }));
  const out = new Uint8Array(4 + head.length + rec.channels.reduce((a, c) => a + c.byteLength, 0));
  new DataView(out.buffer).setUint32(0, head.length, true); out.set(head, 4);
  let o = 4 + head.length; for (const c of rec.channels) { out.set(new Uint8Array(c), o); o += c.byteLength; }
  return out;
}
export function unpackAudio(buf) {
  const u = new Uint8Array(buf), n = new DataView(u.buffer, u.byteOffset).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(u.subarray(4, 4 + n))), chans = [];
  for (let c = 0, o = 4 + n; c < h.channels; c++, o += h.length * 4) chans.push(u.slice(o, o + h.length * 4).buffer);
  return { id: h.id, name: h.name, sampleRate: h.sampleRate, length: h.length, channels: chans };
}
const audioIds = p => [...new Set(p.clips.filter(c => c.kind === 'audio').map(c => c.audioId))];

export const projects = {
  /** my cloud projects + ones shared with me (RLS returns only what I may read) */
  async list() {
    const c = await client(), u = await auth.user(); if (!u) return [];
    const own = ok(await c.from('projects').select('id,owner,name,updated_at,app_version,visibility').eq('owner', u.id).order('updated_at', { ascending: false })) || [];
    let shared = [];
    try { shared = ok(await c.rpc('my_shared_projects')) || []; } catch { /* 1.5 migration not run yet: own projects only */ }
    return [...own.map(r => ({ ...r, role: 'owner' })), ...shared].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  },
  /** the cloud copy's last-saved time + owner (null when it isn't in the cloud) */
  async head(id) { return ok(await (await client()).from('projects').select('owner,updated_at').eq('id', id).maybeSingle()); },
  /**
   * Save to the cloud. Refuses (error.code = 'conflict') when the cloud copy was changed by someone/somewhere else since
   * this device last loaded or saved it — pass { force: true } only after the user chose to overwrite.
   */
  async upload(p, onProgress, { force = false } = {}) {
    const c = await client(), u = await auth.user(); if (!u) throw new Error('Sign in to use cloud projects');
    const cur = ok(await c.from('projects').select('owner,updated_at').eq('id', p.id).maybeSingle());
    if (cur && !force && cloudConflict(p.cloud?.rev ?? p.cloud?.syncedAt ?? null, cur.updated_at)) {
      const e = new Error('The cloud copy changed since you last opened it'); e.code = 'conflict'; e.remote = cur.updated_at; throw e;
    }
    if (p.cloud?.role === 'viewer') throw new Error('You are a viewer on this project — make a copy to edit it');
    const owner = cur?.owner || u.id, ids = audioIds(p);
    const have = new Set((ok(await c.storage.from('audio').list(`${owner}/${p.id}`, { limit: 1000 })) || []).map(f => f.name));
    for (let i = 0; i < ids.length; i++) {
      onProgress?.(i / (ids.length + 1), `Uploading audio ${i + 1}/${ids.length}`);
      if (have.has(ids[i] + '.bin')) continue;
      const rec = await store.getAudio(ids[i]); if (!rec) continue;
      ok(await c.storage.from('audio').upload(`${owner}/${p.id}/${ids[i]}.bin`, new Blob([packAudio(rec)]), { upsert: true, contentType: 'application/octet-stream' }));
    }
    onProgress?.(ids.length / (ids.length + 1), 'Saving project');
    const rev = new Date(Math.max(Date.now(), cur ? Date.parse(cur.updated_at) + 1 || 0 : 0)).toISOString();
    const role = owner === u.id ? 'owner' : p.cloud?.role || 'editor';
    const data = { ...p, cloud: undefined };
    ok(await c.from('projects').upsert({ id: p.id, owner, name: p.name, data, app_version: window.__lumalabVersion || '', updated_at: rev }));
    p.cloud = { owner, syncedAt: Date.now(), rev, role };
    onProgress?.(1, 'Uploaded');
    return owner;
  },
  async download(id, onProgress) {
    const c = await client(), row = ok(await c.from('projects').select('*').eq('id', id).single());
    const p = row.data, ids = audioIds(p);
    for (let i = 0; i < ids.length; i++) {
      onProgress?.(i / (ids.length + 1), `Downloading audio ${i + 1}/${ids.length}`);
      if (await store.getAudio(ids[i])) continue;
      const blob = ok(await c.storage.from('audio').download(`${row.owner}/${id}/${ids[i]}.bin`));
      const rec = unpackAudio(await blob.arrayBuffer()); await store.putAudio(audioRecord(rec.id, rec.name, rec.sampleRate, rec.channels.map(b => new Float32Array(b))));
    }
    const me = (await auth.user())?.id;
    let role = row.owner === me ? 'owner' : null;
    if (!role) { try { role = ok(await c.rpc('project_role', { p: id })); } catch { role = 'editor'; } } // 1.3 schema: shares were editors/viewers
    p.cloud = { owner: row.owner, syncedAt: Date.now(), rev: row.updated_at, role: role || 'viewer' }; await store.saveProject(p);
    onProgress?.(1, 'Downloaded');
    return p;
  },
  async remove(id) { return ok(await (await client()).from('projects').delete().eq('id', id)); },
};

/* ---------------- sharing & collaboration ---------------- */
export const shares = {
  async invite(projectId, email, role = 'editor') { return ok(await (await client()).from('project_shares').insert({ project_id: projectId, invitee_email: email.trim().toLowerCase(), role })); },
  async forProject(projectId) { return ok(await (await client()).from('project_shares').select('*').eq('project_id', projectId).order('created_at')); },
  async mine() {
    const c = await client(), rows = ok(await c.from('project_shares').select('id,project_id,role,status,created_at').eq('status', 'pending'));
    for (const r of rows || []) r.name = ok(await c.rpc('invite_project_name', { s: r.id })) || r.project_id;
    return rows || [];
  },
  async respond(id, accept) { return ok(await (await client()).rpc('respond_to_invite', { p_share: id, p_accept: !!accept })); },
  async revoke(id) { return ok(await (await client()).from('project_shares').delete().eq('id', id)); },
};

/* ---------------- AI assistant ----------------
 * 1.7.3: works without deploying anything. Order: the user's own key (OpenRouter / OpenAI-compatible, stored only in
 * this browser) → the "ai-assistant" Edge Function when it is deployed → a free no-key public endpoint → built-in
 * offline help. See model/ai-help.js. */
const AI_KEY = 'lumalab.ai.v1';
export const aiSettings = {
  get() { try { return { provider: 'auto', url: '', key: '', model: '', free: true, ...JSON.parse(localStorage.getItem(AI_KEY) || '{}') }; } catch { return { provider: 'auto', url: '', key: '', model: '', free: true }; } },
  set(patch) { const v = { ...this.get(), ...patch }; localStorage.setItem(AI_KEY, JSON.stringify(v)); edgeCache = null; return v; },
  clearKey() { return this.set({ key: '' }); },
};
let edgeCache = null; // { at, ok, model, text }
async function edgeStatus() {
  if (!cloudConfigured || TEST) return { ok: false, text: 'Cloud is not configured for this build.' };
  if (edgeCache && Date.now() - edgeCache.at < 5 * 60000) return edgeCache;
  let s; try { s = await auth.session(); } catch (e) { return { ok: false, text: e.message }; }
  if (!s) return { ok: false, text: 'Sign in to use the server assistant.' };
  try {
    const r = await fetch(`${C.SUPABASE_URL}/functions/v1/${aiFunction}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: C.SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}` }, body: JSON.stringify({ ping: true }), signal: AbortSignal.timeout?.(8000) });
    const j = await r.json().catch(() => ({}));
    edgeCache = r.status === 404 ? { at: Date.now(), ok: false, text: `The "${aiFunction}" Edge Function is not deployed.` } : !r.ok ? { at: Date.now(), ok: false, text: j.error || `AI service error (${r.status})` } : { at: Date.now(), ok: true, model: j.model || '', text: `Server assistant${j.model ? ' · ' + j.model : ''}` };
  } catch { edgeCache = { at: Date.now(), ok: false, text: 'Could not reach the server assistant.' }; }
  return edgeCache;
}
async function askEdge(task, question, context) {
  const s = await auth.session(); if (!s) throw new Error('Sign in to use the server assistant');
  const r = await fetch(`${C.SUPABASE_URL}/functions/v1/${aiFunction}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: C.SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}` }, body: JSON.stringify({ task, question, context }) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `AI service error (${r.status})`);
  return j;
}
async function askOpenAI(url, key, model, task, question, context, { timeoutMs = 45000 } = {}) {
  const { requestBody, replyText } = await import('./model/ai-help.js');
  const headers = { 'Content-Type': 'application/json' };
  if (key) { headers.Authorization = `Bearer ${key}`; if (/openrouter\.ai/.test(url)) { headers['HTTP-Referer'] = C.PUBLIC_URL || 'https://jomarjohn00-collab.github.io/LumaLab/'; headers['X-Title'] = 'LumaLab Studio'; } }
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(requestBody(task, question, context, model)), signal: ac.signal });
    const raw = await r.text(); let j; try { j = JSON.parse(raw); } catch { j = raw; }
    if (!r.ok) throw new Error((j && (j.error?.message || j.error)) || `AI service error (${r.status})`);
    const reply = replyText(j); if (!reply) throw new Error('The AI service returned an empty answer');
    return { reply, model: j?.model || model };
  } catch (e) { throw new Error(e?.name === 'AbortError' ? 'The AI service took too long' : (e?.message || 'AI request failed')); }
  finally { clearTimeout(t); }
}
/** which way the assistant answers right now: { ok, mode: 'key'|'edge'|'free'|'offline', online, text } */
export async function aiStatus() {
  const st = aiSettings.get();
  if (st.provider === 'offline') return { ok: true, mode: 'offline', online: false, text: 'Offline help — answers how-to questions about LumaLab (no internet needed).' };
  if (st.key) { const host = (() => { try { return new URL(st.url || 'https://openrouter.ai').host; } catch { return 'your provider'; } })(); return { ok: true, mode: 'key', online: true, model: st.model, text: `Using your own key (${host}${st.model ? ' · ' + st.model : ''}).` }; }
  const e = await edgeStatus();
  if (e.ok) return { ok: true, mode: 'edge', online: true, model: e.model, text: `Connected · ${e.text}` };
  if (st.free !== false && (typeof navigator === 'undefined' || navigator.onLine !== false)) return { ok: true, mode: 'free', online: true, text: 'Free AI (no key needed — shared service, can be slow). Add your own key in AI settings for faster answers. Works offline for how-to questions too.' };
  return { ok: true, mode: 'offline', online: false, text: 'Offline help — answers how-to questions about LumaLab. Connect to the internet or add an API key for full answers.' };
}
/** ask the assistant; falls back along the provider order and finally answers from the offline help */
export async function askAI(task, question, context) {
  const m = await import('./model/ai-help.js');
  const st = aiSettings.get(), e = st.key || st.provider === 'offline' ? { ok: false } : await edgeStatus();
  const order = m.providerOrder({ key: st.key, provider: st.provider, edge: e.ok, free: st.free !== false });
  let lastErr = null;
  for (const p of order) {
    try {
      if (p === 'key') return { ...(await askOpenAI(st.url || m.OPENROUTER_URL, st.key, st.model || (st.url ? m.DEFAULT_MODELS.custom : m.DEFAULT_MODELS.openrouter), task, question, context)), via: 'key' };
      if (p === 'edge') return { ...(await askEdge(task, question, context)), via: 'edge' };
      if (p === 'free') return { ...(await askOpenAI(m.FREE_AI_URL, '', m.DEFAULT_MODELS.free, task, question, context, { timeoutMs: 40000 })), via: 'free' };
      if (p === 'offline') {
        if (task === 'fxchain' || task === 'lyrics') throw lastErr || new Error('This needs an online AI (no connection right now).');
        return { ...m.offlineAnswer(task, question), via: 'offline', note: lastErr ? `Online AI unavailable (${lastErr.message}) — offline help:` : '' };
      }
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('AI request failed');
}
