// 1.6.9 releases data layer (Supabase), loaded lazily: Studio renders → secure storage, publishing, the Home feed,
// release pages, likes / saves / comments / shares / plays, the Library and reports. Every rule (who may publish, what
// counts as a finished render, who may see what) is enforced by supabase/migrations/20261226120000_v169_releases.sql;
// this file only calls it.
import { client, auth, projects as cloudProjects, cloudConfigured } from './cloud.js';
import { store } from './store/db.js';
import { friendly, withBadges } from './social.js';
import { RETRY_MS, measureRender, renderError, contentDuration, projectSignature } from './model/publishing.js';

const BUCKET = 'studio-renders';
const ok = ({ data, error }) => {
  if (error) { const m = error.message || String(error); const e = new Error(/function .* does not exist|could not find the function|schema cache|relation .* does not exist/i.test(m) ? 'Publishing needs the LumaLab 1.6.9 database update (supabase/migrations/…_v169_releases.sql).' : friendly(m)); e.code = error.code; e.raw = m; throw e; }
  return data;
};
const rpc = async (fn, args) => ok(await (await client()).rpc(fn, args));
const rows = d => (Array.isArray(d) ? d : d ? [d] : []).map(r => (typeof r === 'string' ? JSON.parse(r) : r));
const sleep = ms => new Promise(r => setTimeout(r, ms));
export { cloudConfigured };

export async function signedInUser() { if (!cloudConfigured) return null; try { return await auth.user(); } catch { return null; } }

/* ---------------- this device's render records (so an unchanged project isn't rendered twice) ---------------- */
const RKEY = 'lumalab.renders';
export const localRenders = () => { try { return JSON.parse(localStorage.getItem(RKEY) || '{}'); } catch { return {}; } };
export const localRender = pid => localRenders()[pid] || null;
const rememberRender = (pid, r) => { const all = localRenders(); all[pid] = r; localStorage.setItem(RKEY, JSON.stringify(all)); };

async function sha256(blob) {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Render a Studio project for publishing and store it in secure app storage. Steps (each reported through onStep):
 * save to the cloud → reserve a render (server checks permission) → render with the Studio's own export pipeline →
 * validate → encode MP3 320 kbps → upload with retries → the server validates the stored file.
 * Reuses the last accepted render when the project hasn't changed since. Returns {id, duration, url (local preview)}.
 * The project itself is never modified (apart from its cloud copy being saved).
 */
export async function renderForPublishing(project, onStep = () => { }, { signal } = {}) {
  const user = await signedInUser(); if (!user) throw Object.assign(new Error('Sign in to publish music'), { code: 'signin' });
  const sig = projectSignature(project), prev = localRender(project.id);
  if (prev?.sig === sig && prev.id) {
    try { const mine = await rpc('my_renders', { p_project: project.id }); const r = (mine || []).find(x => x.id === prev.id && x.status === 'ready'); if (r) { onStep('ready', 1, 'Using your last render'); return { id: r.id, duration: r.duration_s, reused: true }; } } catch { /* render again */ }
  }
  onStep('cloud', 0.03, 'Saving the project to your LumaLab cloud…');
  if (project.cloud?.role === 'viewer') throw new Error('You are a Viewer on this project — only its owner or collaborators allowed to publish can publish it');
  await store.saveProject(project);
  await cloudProjects.upload(project, (x, t) => onStep('cloud', 0.03 + x * 0.12, t));
  await store.saveProject(project);
  if (signal?.aborted) throw new Error('Cancelled');
  onStep('reserve', 0.16, 'Checking publishing permission…');
  const job = await rpc('begin_render', { p_project: project.id, p_format: 'mp3' });
  try {
    onStep('render', 0.2, 'Rendering with the LumaLab Studio engine…');
    const { renderForExport, encode, chansOf } = await import('./audio/render.js');
    const sr = 44100;
    const buf = await renderForExport(project, { sampleRate: sr, withMastering: !!project.mastering?.enabled });
    if (signal?.aborted) throw new Error('Cancelled');
    const stats = measureRender(chansOf(buf), sr), bad = renderError(stats, contentDuration(project));
    if (bad) throw new Error(bad);
    onStep('encode', 0.5, 'Encoding MP3 (320 kbps)…');
    const blob = await encode(buf, { format: 'mp3', kbps: 320 }, x => onStep('encode', 0.5 + x * 0.2, 'Encoding MP3 (320 kbps)…'));
    const hash = await sha256(blob);
    const c = await client();
    let lastErr = null;
    for (let a = 0; a < RETRY_MS.length; a++) {
      if (RETRY_MS[a]) { onStep('upload', 0.72, `Upload failed — retrying (${a}/${RETRY_MS.length - 1})…`); await sleep(RETRY_MS[a]); }
      if (signal?.aborted) throw new Error('Cancelled');
      onStep('upload', 0.75, `Uploading ${(blob.size / 1048576).toFixed(1)} MB to secure storage…`);
      const r = await c.storage.from(BUCKET).upload(job.path, blob, { upsert: true, contentType: 'audio/mpeg', cacheControl: '31536000' });
      if (!r.error) { lastErr = null; break; }
      lastErr = r.error;
      if (/row-level security|not authori[sz]ed|403|unauthori/i.test(r.error.message || '')) break; // not retryable
    }
    if (lastErr) throw Object.assign(new Error('Upload failed: ' + friendly(lastErr.message || String(lastErr))), { retry: true });
    onStep('verify', 0.92, 'Verifying the render…');
    const res = await rpc('complete_render', { p_render: job.id, p_duration: stats.duration, p_sample_rate: sr, p_peak_dbfs: 20 * Math.log10(Math.max(1e-9, stats.peak)), p_lufs: null, p_bytes: blob.size, p_sha256: hash });
    if (res?.status !== 'ready') throw new Error(res?.error || 'The render was not accepted');
    rememberRender(project.id, { id: job.id, sig, duration: stats.duration, at: Date.now() });
    onStep('ready', 1, 'Rendered and stored securely');
    return { id: job.id, duration: stats.duration, url: URL.createObjectURL(blob) };
  } catch (e) {
    try { await rpc('fail_render', { p_render: job.id, p_error: String(e.message || e).slice(0, 300) }); } catch { /* */ }
    throw e;
  }
}

/* ---------------- publishing ---------------- */
export const publishRelease = payload => rpc('publish_release', { p: payload });
export const setVisibility = (id, v) => rpc('set_release_visibility', { p_release: id, p_visibility: v });
export const unpublish = id => rpc('unpublish_release', { p_release: id });
export async function deleteRelease(id) { return ok(await (await client()).from('releases').delete().eq('id', id)); }
export async function uploadArtwork(blob) {
  const u = await auth.user(); if (!u) throw new Error('Sign in to publish music');
  const c = await client(), path = `${u.id}/release-art-${Date.now()}.jpg`;
  ok(await c.storage.from('avatars').upload(path, blob, { upsert: false, contentType: blob.type || 'image/jpeg' })); // 1.7.0: plain insert (see social.js uploadPublicImage)
  return c.storage.from('avatars').getPublicUrl(path).data.publicUrl;
}
export const setCollaboratorPublish = (projectId, userId, allow) => rpc('set_collaborator_publish', { p_project: projectId, p_user: userId, p_allow: !!allow });

/* ---------------- reading ---------------- */
export async function feed(section, { filter = 'all', limit = 12, cursor = null, offset = 0 } = {}) {
  return withBadges(rows(await rpc('feed_page', { p_section: section, p_filter: filter, p_limit: limit, p_before: cursor?.before || null, p_before_id: cursor?.before_id || null, p_offset: offset })), 'user_id');
}
export async function artists(section, { limit = 12, offset = 0 } = {}) { return withBadges(rows(await rpc('feed_artists', { p_section: section, p_limit: limit, p_offset: offset }))); }
export async function getRelease({ id = null, token = null } = {}) { const r = await rpc('get_release', { p_id: id, p_token: token }); if (r?.release) await withBadges(r.release, 'user_id'); return r; }
export async function library(section, { limit = 30, offset = 0 } = {}) { return withBadges(rows(await rpc('library_page', { p_section: section, p_limit: limit, p_offset: offset })), 'user_id'); }
export async function artistReleases(userId) { return rows(await rpc('artist_releases', { p_user: userId, p_limit: 50, p_offset: 0 })); }
export async function myRenders(projectId = null) { return rows(await rpc('my_renders', { p_project: projectId })); }

const urlCache = new Map();
/** a short-lived signed URL for a track's audio (storage RLS decides whether this listener may have it) */
export async function audioUrl(path) {
  const hit = urlCache.get(path); if (hit && hit.exp > Date.now() + 60000) return hit.url;
  const r = await (await client()).storage.from(BUCKET).createSignedUrl(path, 3600);
  const url = ok(r)?.signedUrl; if (!url) throw new Error('This track is not available to you');
  urlCache.set(path, { url, exp: Date.now() + 3600 * 1000 }); return url;
}

/* ---------------- interactions ---------------- */
export const toggleLike = id => rpc('toggle_release_like', { p_release: id });
export const toggleSave = id => rpc('toggle_release_save', { p_release: id });
export const addComment = (id, body, parent = null) => rpc('add_release_comment', { p_release: id, p_body: body, p_parent: parent });
export async function comments(id, { limit = 100, offset = 0 } = {}) { return withBadges(rows(await rpc('list_release_comments', { p_release: id, p_limit: limit, p_offset: offset })), 'user_id'); }
export const deleteComment = id => rpc('delete_release_comment', { p_comment: id });
export async function recordPlay(id) { try { await rpc('record_release_play', { p_release: id }); } catch { /* listening history is best effort */ } }
export async function recordShare(id, channel) { try { return await rpc('record_release_share', { p_release: id, p_channel: channel || null }); } catch { return null; } }
export async function report({ release_id = null, comment_id = null, target_user = null, reason, details = null }) {
  const u = await auth.user(); if (!u) throw new Error('Sign in to report');
  return ok(await (await client()).from('reports').insert({ reporter: u.id, release_id, comment_id, target_user, reason, details: details ? String(details).slice(0, 500) : null }));
}
