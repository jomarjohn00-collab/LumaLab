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
  // 1.7.6: supabase-js is bundled with the app (src/vendor/supabase.js — no CDN at runtime), and the web build uses the
  // PKCE flow too (no tokens in the URL fragment)
  sbp ??= import('../vendor/supabase.js').then(({ createClient }) =>
    (sb = createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !isNative(), flowType: 'pkce' } })));
  sbp.catch(() => { sbp = null; });
  return sbp;
}
const ok = ({ data, error }) => { if (error) { const e = new Error(error.message || String(error)); e.status = error.status; e.code = error.code; throw e; } return data; };

/* ---------------- auth ---------------- */
/** open a URL in the system browser / Custom Tab on Android (never inside the app's WebView) */
export async function openSystemBrowser(url) {
  const P = window.Capacitor?.Plugins;
  if (P?.Browser?.open) return P.Browser.open({ url, windowName: '_system' });
  if (P?.LumaAudio?.openUrl) return P.LumaAudio.openUrl({ url }); // native fallback: ACTION_VIEW intent
  window.open(url, '_system');
}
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
    // 1.7.6: @capacitor/browser (Custom Tabs) is bundled now; without it the URL went into the WebView, which Google refuses
    await openSystemBrowser(d.url); return d;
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
/** every audio record a project needs: clip audio + frozen-track renders (1.7.6: frozen audio is synced too) */
const audioIds = p => [...new Set([...(p.clips || []).filter(c => c.kind === 'audio').map(c => c.audioId), ...(p.tracks || []).filter(t => t.frozen?.audioId).map(t => t.frozen.audioId)].filter(Boolean))];
/** 1.7.6: list a storage folder past the 1000-entry page limit */
async function listAll(c, bucket, prefix) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const page = ok(await c.storage.from(bucket).list(prefix, { limit: 1000, offset })) || [];
    out.push(...page); if (page.length < 1000) return out;
  }
}
/**
 * 1.7.6 cloud audio as FLAC (24-bit, lossless for anything recorded or imported; ~2-3× smaller than raw float32).
 * Audio that FLAC can't carry exactly (more than 2 channels, or float samples beyond full scale) still goes up as the
 * raw .bin container, and downloads read both formats.
 */
export function canFlac(rec) {
  if (!rec?.channels?.length || rec.channels.length > 2 || !(rec.sampleRate > 0) || rec.sampleRate > 655350 || !(rec.length > 0)) return false;
  for (const ab of rec.channels) { const c = new Float32Array(ab); for (let i = 0; i < c.length; i++) { const v = c[i]; if (!(v <= 1 && v >= -1)) return false; } }
  return true;
}
export async function encodeAudioForCloud(rec) {
  if (canFlac(rec)) { const { encodeFlac } = await import('./dsp/flac.js'); return { ext: 'flac', type: 'audio/flac', bytes: encodeFlac(rec.channels.map(ab => new Float32Array(ab)), rec.sampleRate, 24) }; }
  return { ext: 'bin', type: 'application/octet-stream', bytes: packAudio(rec) };
}
/** STREAMINFO of a .flac file: { sampleRate, channels, bitsPerSample, samples } (null when it isn't FLAC) */
export function flacInfo(buf) {
  const u = new Uint8Array(buf);
  if (u.length < 42 || u[0] !== 0x66 || u[1] !== 0x4c || u[2] !== 0x61 || u[3] !== 0x43) return null;
  const b = u.subarray(8); // after "fLaC" + the 4-byte metadata block header: 34-byte STREAMINFO
  const sampleRate = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4), channels = ((b[12] >> 1) & 7) + 1, bitsPerSample = (((b[12] & 1) << 4) | (b[13] >> 4)) + 1;
  const samples = (b[13] & 15) * 2 ** 32 + ((b[14] << 24) >>> 0) + (b[15] << 16) + (b[16] << 8) + b[17];
  return { sampleRate, channels, bitsPerSample, samples };
}
async function decodeFlac(buf, id, name) {
  const info = flacInfo(buf); if (!info) throw new Error('Cloud audio is damaged (not FLAC)');
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(info.channels, Math.max(1, info.samples || 1), info.sampleRate);
  const ab = await ctx.decodeAudioData(buf.slice(0));
  const chans = []; for (let i = 0; i < ab.numberOfChannels; i++) chans.push(ab.getChannelData(i).slice(0, info.samples || ab.length));
  return audioRecord(id, name, info.sampleRate, chans);
}
/** 1.7.6: say "cloud storage full" / "file too big" instead of a bare permission error */
async function explainUploadError(c, err, mine) {
  const m = `${err.message || ''} ${err.statusCode || err.status || ''}`;
  if (/maximum allowed size|too large|413|Payload too large/i.test(m)) throw new Error('One recording is too big to upload (100 MB per file) — split it into shorter clips and try again');
  if (mine && /row-level security|violates|403|Unauthorized/i.test(m)) {
    try {
      const [used, quota] = await Promise.all([c.rpc('audio_usage'), c.rpc('audio_quota_bytes')]);
      if (!used.error && !quota.error && +used.data >= +quota.data) throw Object.assign(new Error(`Your cloud storage is full (${Math.round(quota.data / 2 ** 30)} GB). Delete old cloud projects or use Account → Free up cloud space.`), { quota: true });
    } catch (e) { if (e.quota) throw e; }
  }
}
const isConflictErr = e => e?.code === '23505' || /duplicate key|already exists/i.test(e?.message || '');
const conflictError = remote => { const e = new Error('The cloud copy changed since you last opened it'); e.code = 'conflict'; e.remote = remote; return e; };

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
   * 1.7.6: works on a SNAPSHOT taken first (a clip recorded/imported during the upload can't be saved without its
   * audio), and the write is conditional on the cloud copy still being the one checked (no check-then-write race).
   */
  async upload(p, onProgress, { force = false } = {}) {
    const snap = structuredClone({ ...p, cloud: undefined });
    const c = await client(), u = await auth.user(); if (!u) throw new Error('Sign in to use cloud projects');
    if (p.cloud?.role === 'viewer') throw new Error('You are a viewer on this project — make a copy to edit it');
    const cur = ok(await c.from('projects').select('owner,updated_at').eq('id', snap.id).maybeSingle());
    if (cur && !force && cloudConflict(p.cloud?.rev ?? p.cloud?.syncedAt ?? null, cur.updated_at)) throw conflictError(cur.updated_at);
    const owner = cur?.owner || u.id, ids = audioIds(snap);
    const have = new Set((await listAll(c, 'audio', `${owner}/${snap.id}`)).map(f => f.name));
    for (let i = 0; i < ids.length; i++) {
      onProgress?.(i / (ids.length + 1), `Uploading audio ${i + 1}/${ids.length}`);
      if (have.has(ids[i] + '.flac') || have.has(ids[i] + '.bin')) continue;
      const rec = await store.getAudio(ids[i]); if (!rec) continue;
      const enc = await encodeAudioForCloud(rec);
      const up = await c.storage.from('audio').upload(`${owner}/${snap.id}/${ids[i]}.${enc.ext}`, new Blob([enc.bytes], { type: enc.type }), { upsert: true, contentType: enc.type });
      if (up.error) await explainUploadError(c, up.error, owner === u.id);
      ok(up);
    }
    onProgress?.(ids.length / (ids.length + 1), 'Saving project');
    // the database sets updated_at = now() (1.7.6 migration); the client time is only the fallback before it is applied
    const clientRev = new Date(Math.max(Date.now(), cur ? Date.parse(cur.updated_at) + 1 || 0 : 0)).toISOString();
    const row = { name: snap.name, data: snap, app_version: window.__lumalabVersion || '', updated_at: clientRev };
    let saved;
    if (cur) {
      let q = c.from('projects').update(row).eq('id', snap.id);
      if (!force) q = q.eq('updated_at', cur.updated_at); // only if nobody saved in between
      saved = ok(await q.select('updated_at'));
      if (Array.isArray(saved) && !saved.length) {
        const now = ok(await c.from('projects').select('owner,updated_at').eq('id', snap.id).maybeSingle());
        if (now && now.updated_at !== cur.updated_at && !force) throw conflictError(now.updated_at);
        throw new Error("You don't have permission to save this project");
      }
    } else {
      try { saved = ok(await c.from('projects').insert({ id: snap.id, owner, ...row }).select('updated_at')); }
      catch (e) { if (isConflictErr(e)) { const now = await this.head(snap.id).catch(() => null); throw conflictError(now?.updated_at); } throw e; }
    }
    const rev = (Array.isArray(saved) ? saved[0]?.updated_at : saved?.updated_at) || clientRev;
    const role = owner === u.id ? 'owner' : p.cloud?.role || 'editor';
    p.cloud = { owner, syncedAt: Date.now(), rev, role };
    try { globalThis.dispatchEvent?.(new CustomEvent('lumalab:cloudsaved', { detail: snap.id })); } catch { /* */ } // 1.8.2: ends a sync conflict
    onProgress?.(1, 'Uploaded');
    return owner;
  },
  async download(id, onProgress) {
    const c = await client(), row = ok(await c.from('projects').select('*').eq('id', id).single());
    const p = row.data, ids = audioIds(p);
    let names = null;
    for (let i = 0; i < ids.length; i++) {
      onProgress?.(i / (ids.length + 1), `Downloading audio ${i + 1}/${ids.length}`);
      if (await store.getAudio(ids[i])) continue;
      names ??= new Set((await listAll(c, 'audio', `${row.owner}/${id}`).catch(() => [])).map(f => f.name));
      const frozenOnly = !p.clips.some(cl => cl.audioId === ids[i]);
      if (names.has(ids[i] + '.flac')) {
        const blob = ok(await c.storage.from('audio').download(`${row.owner}/${id}/${ids[i]}.flac`));
        const name = p.clips.find(cl => cl.audioId === ids[i])?.name || 'Audio';
        await store.putAudio(await decodeFlac(await blob.arrayBuffer(), ids[i], name));
      } else if (names.has(ids[i] + '.bin') || !names.size) {
        const r = await c.storage.from('audio').download(`${row.owner}/${id}/${ids[i]}.bin`);
        if (r.error && frozenOnly) continue; // a frozen render that was never uploaded: the track plays live instead
        const rec = unpackAudio(await ok(r).arrayBuffer()); await store.putAudio(audioRecord(rec.id, rec.name, rec.sampleRate, rec.channels.map(b => new Float32Array(b))));
      } else if (!frozenOnly) throw new Error(`Audio for “${p.clips.find(cl => cl.audioId === ids[i])?.name || 'a clip'}” is missing in the cloud — ask the person who recorded it to save to the cloud again`);
    }
    // a frozen track whose render isn't here plays live instead of silently
    for (const t of p.tracks || []) if (t.frozen?.audioId && !(await store.getAudio(t.frozen.audioId))) t.frozen = null;
    const me = (await auth.user())?.id;
    let role = row.owner === me ? 'owner' : null;
    if (!role) { try { role = ok(await c.rpc('project_role', { p: id })); } catch { role = 'editor'; } } // 1.3 schema: shares were editors/viewers
    p.cloud = { owner: row.owner, syncedAt: Date.now(), rev: row.updated_at, role: role || 'viewer' }; await store.saveProject(p);
    onProgress?.(1, 'Downloaded');
    return p;
  },
  /** 1.7.6: deleting a cloud project also deletes its audio folder (owner only) */
  async remove(id) {
    const c = await client(), u = await auth.user(); if (!u) throw new Error('Sign in to use cloud projects');
    const row = ok(await c.from('projects').select('owner').eq('id', id).maybeSingle());
    ok(await c.from('projects').delete().eq('id', id));
    const owner = row?.owner || u.id; let removed = 0;
    if (owner === u.id) { try { removed = await removeFolder(c, `${owner}/${id}`); } catch (e) { console.warn('cloud audio cleanup', e); } }
    return { removed };
  },
  /** 1.7.6: remove audio files in my cloud folders that no project uses any more (deleted clips, re-records, deleted projects) */
  async cleanupOrphans() {
    const c = await client(), u = await auth.user(); if (!u) throw new Error('Sign in to use cloud projects');
    const rows = ok(await c.from('projects').select('id,data').eq('owner', u.id)) || [];
    const used = new Map(rows.map(r => [r.id, new Set(audioIds(r.data || { clips: [], tracks: [] }))]));
    const folders = await listAll(c, 'audio', u.id), paths = [];
    for (const f of folders) {
      const pid = f.name, keep = used.get(pid);
      for (const file of await listAll(c, 'audio', `${u.id}/${pid}`)) {
        const aid = file.name.replace(/\.(bin|flac)$/, '');
        if (!keep || !keep.has(aid)) paths.push(`${u.id}/${pid}/${file.name}`);
      }
    }
    for (let i = 0; i < paths.length; i += 100) ok(await c.storage.from('audio').remove(paths.slice(i, i + 100)));
    return paths.length;
  },
};
async function removeFolder(c, prefix) {
  const files = (await listAll(c, 'audio', prefix)).map(f => `${prefix}/${f.name}`);
  for (let i = 0; i < files.length; i += 100) ok(await c.storage.from('audio').remove(files.slice(i, i + 100)));
  return files.length;
}

/* ---------------- sharing & collaboration ---------------- */
/**
 * Accept / decline an invitation. Returns 'accepted' | 'declined' | 'already_answered'.
 * 1.7.6: with the 1.7.5 database an already-answered invitation raised an error that also rolled back the clean-up of
 * its notification, so the stale invite card never went away; the app now clears that notification itself (and the
 * 1.7.6 migration makes the function return a status instead of raising).
 */
let respondV176 = true;
const fnMissing = e => /could not find the function|does not exist|schema cache|PGRST202/i.test(`${e?.message || ''} ${e?.code || ''}`);
export async function respondToInvite(id, accept) {
  const c = await client();
  if (respondV176) { // 1.7.6 database: returns 'accepted' | 'declined' | 'already_answered'
    const r = await c.rpc('respond_invite', { p_share: id, p_accept: !!accept });
    if (!r.error) return ['accepted', 'declined', 'already_answered'].includes(r.data) ? r.data : accept ? 'accepted' : 'declined';
    if (!fnMissing(r.error)) ok(r);
    respondV176 = false;
  }
  const r = await c.rpc('respond_to_invite', { p_share: id, p_accept: !!accept });
  if (r.error && /already answered/i.test(r.error.message || '')) {
    try { const u = await auth.user(); if (u) await c.from('notifications').delete().eq('user_id', u.id).eq('share_id', id); } catch { /* best effort */ }
    return 'already_answered';
  }
  ok(r);
  if (r.data === 'already_answered') return 'already_answered';
  return accept ? 'accepted' : 'declined';
}
export const shares = {
  async invite(projectId, email, role = 'editor') { return ok(await (await client()).from('project_shares').insert({ project_id: projectId, invitee_email: email.trim().toLowerCase(), role })); },
  async forProject(projectId) { return ok(await (await client()).from('project_shares').select('*').eq('project_id', projectId).order('created_at')); },
  async mine() {
    const c = await client(), u = await auth.user(); if (!u) return [];
    // 1.7.6: only invitations TO me (the owner can also read their own outgoing invites)
    const rows = ok(await c.from('project_shares').select('id,project_id,role,status,created_at').eq('status', 'pending').or(`invitee.eq.${u.id},invitee_email.eq."${(u.email || '').toLowerCase().replace(/"/g, '')}"`));
    for (const r of rows || []) r.name = ok(await c.rpc('invite_project_name', { s: r.id })) || r.project_id;
    return rows || [];
  },
  async respond(id, accept) { return respondToInvite(id, accept); },
  async revoke(id) { return ok(await (await client()).from('project_shares').delete().eq('id', id)); },
};

/* ---------------- AI assistant ----------------
 * 1.7.3: works without deploying anything. Order: the user's own key (OpenRouter / OpenAI-compatible, stored only in
 * this browser) → the "ai-assistant" Edge Function when it is deployed → a free no-key public endpoint → built-in
 * offline help. See model/ai-help.js. */
const AI_KEY = 'lumalab.ai.v1';
export const aiSettings = {
  get() { try { return { provider: 'auto', url: '', key: '', model: '', free: false, ...JSON.parse(localStorage.getItem(AI_KEY) || '{}') }; } catch { return { provider: 'auto', url: '', key: '', model: '', free: false }; } }, // 1.7.6: the free public AI is opt-in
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
  if (st.free === true && (typeof navigator === 'undefined' || navigator.onLine !== false)) return { ok: true, mode: 'free', online: true, text: 'Free AI (no key needed — shared service, can be slow). Add your own key in AI settings for faster answers. Works offline for how-to questions too.' };
  return { ok: true, mode: 'offline', online: false, text: 'Offline help — answers how-to questions about LumaLab. Connect to the internet or add an API key for full answers.' };
}
/** ask the assistant; falls back along the provider order and finally answers from the offline help */
export async function askAI(task, question, context) {
  const m = await import('./model/ai-help.js');
  const st = aiSettings.get(), e = st.key || st.provider === 'offline' ? { ok: false } : await edgeStatus();
  const order = m.providerOrder({ key: st.key, provider: st.provider, edge: e.ok, free: st.free === true });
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
