// Social + collaboration data layer (Supabase): usernames, profiles, follows, blocks, reports, invitations,
// collaborators, invite links, notifications, project chat and presence. Loaded lazily (only when a social screen opens).
// Everything here is enforced server-side by RLS and security-definer functions in
// supabase/migrations/20261223120000_v150_social.sql — the UI only mirrors those rules.
import { client, auth, cloudConfigured, respondToInvite } from './cloud.js';
import { normalizeUsername } from './model/social-rules.js';

const ok = ({ data, error }) => { if (error) { const e = new Error(friendly(error.message || String(error))); e.status = error.status; e.code = error.code; e.raw = error.message; throw e; } return data; };
/** turn database errors into something a person can act on */
export function friendly(m) {
  if (/account is banned/i.test(m)) return 'Your LumaLab account is banned — open the app to see why and send an appeal'; // 1.8.2
  if (/function .* does not exist|could not find the function|relation .* does not exist|schema cache/i.test(m) && /give_badge|respond_badge|badge_offers|badge_application|can_issue_badges|bug_reports/i.test(m)) return 'This feature needs the LumaLab 1.7.3 database update (supabase/migrations/…_v173_badges_bugs.sql).';
  if (/function .* does not exist|could not find the function|relation .* does not exist|schema cache/i.test(m)) return /badge|verification|follow_request|profile_projects|profile_settings|discover|privileges|activity/i.test(m) ? 'This feature needs the LumaLab 1.6.8 database update (supabase/migrations/…_v168_profiles.sql).' : 'This feature needs the LumaLab 1.5 database update (run supabase/migrations/…_v150_social.sql in Supabase).';
  if (/duplicate key|already exists|taken/i.test(m)) return /username/i.test(m) ? 'That username is taken' : m.replace(/^duplicate key.*$/i, 'Already done');
  if (/JWT|not authenticated|Sign in first/i.test(m)) return 'Sign in first';
  if (/row-level security|permission denied|42501/i.test(m)) return "You don't have permission to do that";
  return m;
}
const me = async () => { const u = await auth.user(); if (!u) { const e = new Error('Sign in first'); e.code = 'signin'; throw e; } return u; };
export { cloudConfigured };

/* ---------------- 1.6.5 verified badge ---------------- */
// verified is public information looked up with the verified_users() RPC (supabase/migrations/…_v165_verified.sql), so
// every list (search, profiles, follows, members, chat, notifications) can show the blue check. Without the 1.6.5
// database update the lookup fails quietly and no badges are shown.
const vcache = new Map(); let vMissing = false;
export async function withVerified(rows, idKey = 'id') {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean); if (!list.length || vMissing) return rows;
  const need = [...new Set(list.map(r => r[idKey]).filter(id => id && !vcache.has(id)))];
  if (need.length) {
    try {
      const r = await (await client()).rpc('verified_users', { p_ids: need });
      if (r.error) { if (/verified_users|does not exist|schema cache|could not find/i.test(r.error.message || '')) vMissing = true; return rows; }
      const yes = new Set((r.data || []).map(x => x.id)); for (const id of need) vcache.set(id, yes.has(id));
    } catch { return rows; }
  }
  for (const r of list) if (vcache.get(r[idKey])) r.verified = true;
  return rows;
}
export const forgetVerified = id => vcache.delete(id);
export const admin = {
  async isAdmin() { try { const r = await (await client()).rpc('am_i_app_admin'); return !r.error && r.data === true; } catch { return false; } },
  async setVerified(userId, on) { const r = ok(await (await client()).rpc('set_profile_verified', { p_user: userId, p_verified: !!on })); vcache.delete(userId); return r; },
};

/* ---------------- usernames & profiles ---------------- */
export const people = {
  async mine() { const u = await me(); return { user: u, profile: ok(await (await client()).from('profiles').select('*').eq('id', u.id).maybeSingle()) }; },
  async available(username) { return ok(await (await client()).rpc('username_available', { p_username: normalizeUsername(username) })); },
  async byUsername(username) { const p = ok(await (await client()).rpc('get_profile', { p_username: normalizeUsername(username) })); if (p) await withVerified(p); return p; },
  async search(q, offset = 0, limit = 20) { await me(); return withVerified(ok(await (await client()).rpc('search_profiles', { q, lim: limit, off: offset })) || []); },
  async follows(userId, kind, offset = 0) { return withVerified(ok(await (await client()).rpc('list_follows', { p_user: userId, p_kind: kind, lim: 50, off: offset })) || []); },
  async projects(userId) { return ok(await (await client()).rpc('profile_projects', { p_user: userId })) || []; },
  /** follow, or send a follow request to an account that approves followers (1.6.8). Returns 'following' | 'requested' */
  async follow(userId) {
    const c = await client(), r = await c.rpc('request_follow', { p_target: userId });
    if (!r.error) return r.data;
    if (!/request_follow|does not exist|schema cache|could not find/i.test(r.error.message || '')) ok(r);
    const u = await me(); ok(await c.from('follows').insert({ follower: u.id, followee: userId })); return 'following'; // database without 1.6.8
  },
  async unfollow(userId) { const u = await me(); return ok(await (await client()).from('follows').delete().eq('follower', u.id).eq('followee', userId)); },
  async removeFollower(userId) { const u = await me(); return ok(await (await client()).from('follows').delete().eq('follower', userId).eq('followee', u.id)); },
  async block(userId) { const u = await me(); return ok(await (await client()).from('blocks').insert({ blocker: u.id, blocked: userId })); },
  async unblock(userId) { const u = await me(); return ok(await (await client()).from('blocks').delete().eq('blocker', u.id).eq('blocked', userId)); },
  async report(r) { const u = await me(); return ok(await (await client()).from('reports').insert({ reporter: u.id, ...r })); },
};

/* ---------------- projects, members, invitations, links ---------------- */
export const collab = {
  async shared() { await me(); return withVerified(ok(await (await client()).rpc('my_shared_projects')) || [], 'owner'); },
  async members(projectId) { return withVerified(ok(await (await client()).rpc('project_members', { p: projectId })) || [], 'user_id'); },
  async role(projectId) { return ok(await (await client()).rpc('project_role', { p: projectId })); },
  async setRole(projectId, userId, role) { return ok(await (await client()).from('project_collaborators').update({ role }).eq('project_id', projectId).eq('user_id', userId)); },
  async remove(projectId, userId) { return ok(await (await client()).from('project_collaborators').delete().eq('project_id', projectId).eq('user_id', userId)); },
  async leave(projectId) { const u = await me(); return ok(await (await client()).from('project_collaborators').delete().eq('project_id', projectId).eq('user_id', u.id)); },
  async setVisibility(projectId, visibility) { return ok(await (await client()).from('projects').update({ visibility }).eq('id', projectId)); },
  async visibility(projectId) { return (ok(await (await client()).from('projects').select('visibility').eq('id', projectId).maybeSingle()) || {}).visibility || 'private'; },
  // invitations
  async invite(projectId, userId, role, message) { return ok(await (await client()).rpc('invite_user_to_project', { p_project: projectId, p_user: userId, p_role: role, p_message: message || null })); },
  async sent(projectId) { return withVerified(ok(await (await client()).rpc('project_invitations', { p: projectId })) || [], 'invitee'); },
  async cancel(shareId) { return ok(await (await client()).from('project_shares').delete().eq('id', shareId)); },
  async received() { await me(); return withVerified(ok(await (await client()).rpc('my_invitations')) || [], 'inviter'); },
  async respond(shareId, accept) { try { return await respondToInvite(shareId, accept); } catch (e) { const x = new Error(friendly(e.message)); x.code = e.code; throw x; } }, // 'accepted' | 'declined' | 'already_answered'
  // invite links
  async link(projectId) { return ok(await (await client()).from('project_invite_links').select('*').eq('project_id', projectId).maybeSingle()); },
  async saveLink(projectId, patch) { return ok(await (await client()).from('project_invite_links').upsert({ project_id: projectId, updated_at: new Date().toISOString(), ...patch })); },
  newToken() { const a = new Uint8Array(24); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  async linkInfo(token) { return ok(await (await client()).rpc('invite_link_info', { p_token: token })); },
  async join(token) { return ok(await (await client()).rpc('join_project_via_link', { p_token: token })); },
};
export const inviteUrl = token => {
  const C = window.LUMALAB_CONFIG || {};
  const base = window.Capacitor?.isNativePlatform?.() ? (C.PUBLIC_URL || 'https://jomarjohn00-collab.github.io/LumaLab/') : location.origin + location.pathname;
  return `${base.replace(/#.*$/, '')}#/join/${token}`;
};

/* ---------------- notifications ---------------- */
export const notifications = {
  async list(limit = 60) { const u = await me(); return ok(await (await client()).from('notifications').select('*').eq('user_id', u.id).order('created_at', { ascending: false }).limit(limit)) || []; },
  async unread() { const u = await me(); const r = await (await client()).from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', u.id).is('read_at', null); if (r.error) throw new Error(friendly(r.error.message)); return r.count || 0; },
  async markRead(id) { return ok(await (await client()).from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id)); },
  async markAllRead() { const u = await me(); return ok(await (await client()).from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', u.id).is('read_at', null)); },
  async remove(id) { return ok(await (await client()).from('notifications').delete().eq('id', id)); },
};

/** profiles for a set of user ids, as {id: profile} (only the ones visible to me) */
export async function profilesById(ids) {
  const list = [...new Set(ids.filter(Boolean))]; if (!list.length) return {};
  const rows = ok(await (await client()).from('profiles').select('id,username,display_name,avatar_url').in('id', list)) || [];
  await withVerified(rows);
  return Object.fromEntries(rows.map(r => [r.id, r]));
}

/* ---------------- project chat ---------------- */
export const chat = {
  async list(projectId, limit = 100) { const r = ok(await (await client()).from('project_messages').select('*').eq('project_id', projectId).order('created_at', { ascending: false }).limit(limit)) || []; return r.reverse(); },
  async send(projectId, body) { const u = await me(); return ok(await (await client()).from('project_messages').insert({ project_id: projectId, user_id: u.id, body: String(body).trim().slice(0, 2000) })); },
  async remove(id) { return ok(await (await client()).from('project_messages').delete().eq('id', id)); },
};
const LASTREAD = 'lumalab.chatRead.v1';
export const chatRead = {
  get(pid) { try { return JSON.parse(localStorage.getItem(LASTREAD) || '{}')[pid] || 0; } catch { return 0; } },
  set(pid, t = Date.now()) { let m = {}; try { m = JSON.parse(localStorage.getItem(LASTREAD) || '{}'); } catch { } m[pid] = t; localStorage.setItem(LASTREAD, JSON.stringify(m)); },
};

/**
 * Live updates: a Supabase Realtime subscription when the project has it enabled; otherwise polling.
 * onEvent() is called on every change. Returns { mode: 'live' | 'polling', stop }. `mode` is reported honestly
 * once the subscription has either connected or failed (it starts as 'connecting').
 */
export async function watch({ table, filter, onEvent, onMode, pollMs = 30000 }) {
  const c = await client(); let ch = null, timer = 0, stopped = false;
  const state = { mode: 'connecting', stop() { stopped = true; clearInterval(timer); try { ch && c.removeChannel?.(ch); } catch { } } };
  const poll = () => { if (stopped || state.mode === 'polling') return; state.mode = 'polling'; onMode?.('polling'); timer = setInterval(() => !document.hidden && onEvent({ poll: true }), pollMs); };
  if (typeof c.channel !== 'function') { poll(); return state; }
  try {
    ch = c.channel(`${table}:${filter || 'all'}:${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, p => onEvent(p))
      .subscribe(status => {
        if (stopped) return;
        if (status === 'SUBSCRIBED') { state.mode = 'live'; onMode?.('live'); }
        else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) poll();
      });
    setTimeout(() => { if (state.mode === 'connecting') poll(); }, 8000);
  } catch { poll(); }
  return state;
}

/** who has the project open right now (Supabase Realtime presence). onChange(list of {user_id, username, avatar_url}) */
export async function presence(projectId, profile, onChange) {
  const c = await client(); if (typeof c.channel !== 'function') return { stop() { } };
  const ch = c.channel(`presence:project:${projectId}`, { config: { presence: { key: profile.id } } });
  ch.on('presence', { event: 'sync' }, () => {
    const st = ch.presenceState(), seen = new Map();
    for (const k of Object.keys(st)) for (const m of st[k]) if (m.user_id && !seen.has(m.user_id)) seen.set(m.user_id, m);
    onChange([...seen.values()]);
  }).subscribe(async status => { if (status === 'SUBSCRIBED') await ch.track({ user_id: profile.id, username: profile.username || '', avatar_url: profile.avatar_url || '', at: Date.now() }); });
  return { stop() { try { ch.untrack?.(); c.removeChannel?.(ch); } catch { } } };
}

/* ---------------- 1.6.8 artist profiles ---------------- */
// supabase/migrations/20261225120000_v168_profiles.sql. Badges, the owner and admins are decided by the database
// (owner = the account whose confirmed auth e-mail is the owner's); the app only reads them.
const bcache = new Map(); let bMissing = false;
/** attach `badges` ([{badge, issued_at}]) to rows, using the public badges_of() lookup */
export async function withBadges(rows, idKey = 'id') {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean); if (!list.length || bMissing) return rows;
  const need = [...new Set(list.map(r => r[idKey]).filter(id => id && !bcache.has(id)))];
  if (need.length) {
    try {
      const r = await (await client()).rpc('badges_of', { p_ids: need });
      if (r.error) { if (/badges_of|does not exist|schema cache|could not find/i.test(r.error.message || '')) bMissing = true; return rows; }
      for (const id of need) bcache.set(id, []);
      for (const b of r.data || []) bcache.get(b.user_id)?.push({ badge: b.badge, issued_at: b.issued_at });
    } catch { return rows; }
  }
  for (const r of list) if (!r.badges && bcache.has(r[idKey])) r.badges = bcache.get(r[idKey]);
  return rows;
}
export const forgetBadges = id => bcache.delete(id);
const sb = async () => client();
/**
 * 1.7.0 fix for "You don't have permission to do that" on profile picture / cover uploads: `upsert: true` makes Supabase
 * Storage write with INSERT … ON CONFLICT DO UPDATE, which also needs SELECT + UPDATE rights on storage.objects — the
 * avatars bucket only had INSERT/UPDATE policies for the owner's folder and no SELECT policy, so every upsert upload was
 * refused by Row Level Security. Every upload already gets a fresh file name, so it is a plain INSERT now (allowed by
 * "avatars: write own"); a name clash retries once with another name. (supabase/migrations/…_v170_storage.sql also adds
 * the missing owner SELECT policy, for older app versions that still upsert.)
 */
export async function uploadPublicImage(bucket, uid, name, blob, type) {
  const c = await sb();
  for (let attempt = 0; attempt < 2; attempt++) {
    const path = `${uid}/${attempt ? name.replace(/(\.[a-z0-9]+)$/i, `-${Math.random().toString(36).slice(2, 7)}$1`) : name}`;
    const r = await c.storage.from(bucket).upload(path, blob, { upsert: false, contentType: type || blob.type || 'image/jpeg', cacheControl: '31536000' });
    if (r.error && attempt === 0 && /already exists|duplicate|409/i.test(`${r.error.message} ${r.error.statusCode || r.error.status || ''}`)) continue;
    ok(r);
    return c.storage.from(bucket).getPublicUrl(path).data.publicUrl;
  }
  throw new Error('Upload failed');
}
const upload = (bucket, uid, name, blob, type) => uploadPublicImage(bucket, uid, name, blob, type);
export const artists = {
  async privileges() { try { const r = await (await sb()).rpc('my_privileges'); return r.error ? {} : r.data || {}; } catch { return {}; } },
  /** asks the database to apply the owner's privileges; it only does anything for the owner's verified account */
  async syncOwner() { try { const r = await (await sb()).rpc('sync_owner_privileges'); return !r.error && r.data === true; } catch { return false; } },
  async update(patch) { const u = await me(); const r = ok(await (await sb()).from('profiles').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', u.id).select('*').maybeSingle()); forgetVerified(u.id); forgetBadges(u.id); return r; },
  async uploadImage(kind, blob) { const u = await me(); return upload('avatars', u.id, `${kind}-${Date.now()}.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`, blob, blob.type); },
  // 1.6.9: no audio-file uploads — music is published from LumaLab Studio renders only (releases.js)
  // settings
  async settings() { const u = await me(); return ok(await (await sb()).from('profile_settings').select('*').eq('user_id', u.id).maybeSingle()) || { user_id: u.id, follow_policy: 'everyone', show_projects: true, show_followers: true, show_activity: true }; },
  async saveSettings(s) { const u = await me(); return ok(await (await sb()).from('profile_settings').upsert({ ...s, user_id: u.id, updated_at: new Date().toISOString() })); },
  // follows
  async follow(userId) { return people.follow(userId); },
  async cancelRequest(userId) { const u = await me(); return ok(await (await sb()).from('follow_requests').delete().eq('requester', u.id).eq('target', userId)); },
  async requests() { await me(); return withVerified(ok(await (await sb()).rpc('my_follow_requests')) || []); },
  async respond(userId, accept) { return ok(await (await sb()).rpc('respond_follow_request', { p_requester: userId, p_accept: !!accept })); },
  async blocked() { const u = await me(); const rows = ok(await (await sb()).from('blocks').select('blocked, created_at').eq('blocker', u.id)) || []; const p = await profilesById(rows.map(r => r.blocked)); return rows.map(r => ({ id: r.blocked, ...(p[r.blocked] || {}) })); },
  // published items
  async items(userId) { return ok(await (await sb()).from('profile_projects').select('*').eq('user_id', userId).order('sort').order('created_at', { ascending: false })) || []; },
  async saveItem(item) { const u = await me(); const row = { ...item, user_id: u.id }; if (!row.id) delete row.id; return ok(await (await sb()).from('profile_projects').upsert(row).select('*').maybeSingle()); },
  async removeItem(id) { return ok(await (await sb()).from('profile_projects').delete().eq('id', id)); },
  async activity(userId) { return ok(await (await sb()).rpc('profile_activity', { p_user: userId, lim: 20 })) || []; },
  async discover(q, filter, offset = 0, limit = 24) { return withBadges(ok(await (await sb()).rpc('discover_profiles', { q: q || null, p_filter: filter || null, lim: limit, off: offset })) || []); },
  // badges
  async badgeInfo(userId, badge) { return ok(await (await sb()).rpc('badge_info', { p_user: userId, p_badge: badge })); },
  async grant(userId, badge, note) { const r = ok(await (await sb()).rpc('grant_badge', { p_user: userId, p_badge: badge, p_note: note || null })); forgetBadges(userId); forgetVerified(userId); return r; },
  async revoke(userId, badge) { const r = ok(await (await sb()).rpc('revoke_badge', { p_user: userId, p_badge: badge })); forgetBadges(userId); forgetVerified(userId); return r; },
  // verification
  async apply(a) { const u = await me(); return ok(await (await sb()).from('verification_requests').insert({ ...a, user_id: u.id })); },
  async myApplications() { const u = await me(); return ok(await (await sb()).from('verification_requests').select('*').eq('user_id', u.id).order('created_at', { ascending: false })) || []; },
  async withdraw(id) { return ok(await (await sb()).from('verification_requests').delete().eq('id', id)); },
  async queue(status) { return ok(await (await sb()).rpc('verification_queue', { p_status: status || null })) || []; },
  async review(id, status, note) { return ok(await (await sb()).rpc('review_verification', { p_id: id, p_status: status, p_note: note || null })); },
};

/* ---------------- 1.7.3 badges: offers (accept / decline), applications, founder review ----------------
 * supabase/migrations/20261229120000_v173_badges_bugs.sql. Without that update every call throws a friendly
 * "needs the 1.7.3 database update" error, which the badge screens show instead of breaking. */
export const missingSchema = e => /1\.7\.3 database update|does not exist|could not find the function|schema cache/i.test(e?.message || e?.raw || '');
export const badgeHub = {
  async canIssue() { try { const r = await (await client()).rpc('can_issue_badges'); if (!r.error) return r.data === true; } catch { /* */ } try { const p = await (await client()).rpc('my_privileges'); return !!(p.data?.owner || p.data?.admin); } catch { return false; } },
  async give(username, badge, note) { await me(); return ok(await (await client()).rpc('give_badge', { p_username: normalizeUsername(username), p_badge: badge, p_note: note || null })); },
  async offers() { await me(); return ok(await (await client()).rpc('my_badge_offers')) || []; },
  async respond(badge, accept) { const u = await me(); const r = ok(await (await client()).rpc('respond_badge', { p_badge: badge, p_accept: !!accept })); bcache.delete(u.id); vcache.delete(u.id); return r; },
  async apply(a) { const u = await me(); return ok(await (await client()).from('badge_applications').insert({ ...a, user_id: u.id })); },
  async mine() { const u = await me(); return ok(await (await client()).from('badge_applications').select('*').eq('user_id', u.id).order('created_at', { ascending: false })) || []; },
  async withdraw(id) { return ok(await (await client()).from('badge_applications').delete().eq('id', id)); },
  async queue(status = 'pending') { await me(); return ok(await (await client()).rpc('badge_application_queue', { p_status: status })) || []; },
  async review(id, approve, note) { return ok(await (await client()).rpc('review_badge_application', { p_id: id, p_approve: !!approve, p_note: note || null })); },
};
