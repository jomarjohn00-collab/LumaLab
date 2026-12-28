#!/usr/bin/env node
// LumaLab 1.7.5 — live Supabase permission audit.
// Creates three throw-away confirmed accounts (owner, invitee, stranger) plus a link joiner, then performs every write
// the app makes through the real supabase-js client (same calls, same upsert options as src/js/*), as each user, and
// checks that what a person is allowed to do succeeds and what they aren't allowed to do is refused. Cleans up after
// itself (files and accounts). Needs: SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY (service key only
// creates/deletes the test accounts and files — every check runs with a normal user session).
//   node scripts/live-rls-audit.mjs            → prints one line per check, exits 1 if any check fails
import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL, ANON = process.env.SUPABASE_ANON_KEY, SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !ANON || !SERVICE) { console.error('Set SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY'); process.exit(2); }
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const tag = Date.now().toString(36), results = [];
const users = {};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function mkUser(role) {
  const email = `lumalab-audit-${role}-${tag}@example.com`, password = 'Aud1t-' + Math.random().toString(36).slice(2) + 'X!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { username: `aud_${role.slice(0, 4)}_${tag}`.slice(0, 24) } });
  if (error) throw new Error(`createUser ${role}: ${error.message}`);
  const c = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const s = await c.auth.signInWithPassword({ email, password }); if (s.error) throw new Error(`signIn ${role}: ${s.error.message}`);
  return { id: data.user.id, email, c, username: `aud_${role.slice(0, 4)}_${tag}`.slice(0, 24) };
}
const errOf = r => (r && r.error ? r.error.message || JSON.stringify(r.error) : null);
async function check(name, who, expect, fn) {
  let err = null, detail = '';
  try { const r = await fn(); err = errOf(r); if (!err && r && r.__deny) err = r.__deny; if (!err && r && r.__info) detail = r.__info; }
  catch (e) { err = e.message || String(e); }
  const allowed = !err, pass = expect === 'allow' ? allowed : !allowed;
  results.push({ name, who, expect, pass, err });
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${who}] ${expect === 'allow' ? 'can ' : 'can NOT '}${name}${!pass || (err && expect === 'allow') ? '  → ' + (err || 'was allowed') : ''}${detail ? '  (' + detail + ')' : ''}`);
}
/** a select that must return rows to count as "allowed" */
const mustRows = async (q, min = 1) => { const r = await q; if (r.error) return r; const n = Array.isArray(r.data) ? r.data.length : r.data ? 1 : 0; return n >= min ? { __info: `${n} row(s)` } : { __deny: `no rows (${n})` }; };
const mustTrue = async (q) => { const r = await q; if (r.error) return r; return r.data === true || (r.data && r.data !== false) ? { __info: JSON.stringify(r.data).slice(0, 60) } : { __deny: 'returned ' + JSON.stringify(r.data) }; };

async function main() {
  console.log(`LumaLab live RLS audit on ${URL_}  (run ${tag})`);
  for (const r of ['owner', 'invitee', 'stranger', 'joiner']) users[r] = await mkUser(r);
  const { owner: O, invitee: I, stranger: S, joiner: J } = users;
  const P = `prj_audit_${tag}`, P2 = `prj_audit2_${tag}`;

  // ---------- profiles ----------
  for (const [k, u] of Object.entries(users)) await check('save own profile (upsert like Account → Save)', k, 'allow', () => u.c.from('profiles').upsert({ id: u.id, username: u.username, display_name: k[0].toUpperCase() + k.slice(1) + ' Audit', updated_at: new Date().toISOString() }));
  await check("edit someone else's profile", 'stranger', 'deny', async () => { const r = await S.c.from('profiles').update({ display_name: 'hacked' }).eq('id', O.id).select(); return r.error ? r : (r.data?.length ? r : { __deny: '0 rows changed' }); });
  await check('profile settings upsert', 'owner', 'allow', () => O.c.from('profile_settings').upsert({ user_id: O.id, updated_at: new Date().toISOString() }));
  await check('appearance on profile (update)', 'owner', 'allow', () => O.c.from('profiles').update({ appearance: { theme: 'dark' } }).eq('id', O.id));
  await check('upload avatar (avatars/<me>/…)', 'owner', 'allow', () => O.c.storage.from('avatars').upload(`${O.id}/avatar-${tag}.png`, png, { upsert: false, contentType: 'image/png' }));
  await check('re-upload avatar with upsert (older apps)', 'owner', 'allow', () => O.c.storage.from('avatars').upload(`${O.id}/avatar-${tag}.png`, png, { upsert: true, contentType: 'image/png' }));
  await check("upload into someone else's avatar folder", 'stranger', 'deny', () => S.c.storage.from('avatars').upload(`${O.id}/evil-${tag}.png`, png, { upsert: false, contentType: 'image/png' }));

  // ---------- cloud projects (Save to cloud → cloud.js upload) ----------
  const audioPath = `${O.id}/${P}/aud_${tag}.bin`;
  await check('list own project audio folder', 'owner', 'allow', () => O.c.storage.from('audio').list(`${O.id}/${P}`, { limit: 1000 }));
  await check('upload project audio (upsert: true, as Save does)', 'owner', 'allow', () => O.c.storage.from('audio').upload(audioPath, Buffer.from('LUMA'), { upsert: true, contentType: 'application/octet-stream' }));
  await check('save a NEW project to the cloud (projects upsert)', 'owner', 'allow', () => O.c.from('projects').upsert({ id: P, owner: O.id, name: 'audit test', data: { id: P, name: 'audit test', tracks: [], clips: [] }, app_version: '1.7.5', updated_at: new Date().toISOString() }));
  await check('save the project again (upsert of existing row)', 'owner', 'allow', () => O.c.from('projects').upsert({ id: P, owner: O.id, name: 'audit test', data: { id: P, name: 'audit test', tracks: [], clips: [] }, app_version: '1.7.5', updated_at: new Date(Date.now() + 1000).toISOString() }));
  await check('second project (for decline test)', 'owner', 'allow', () => O.c.from('projects').upsert({ id: P2, owner: O.id, name: 'audit two', data: { id: P2, tracks: [], clips: [] }, app_version: '1.7.5', updated_at: new Date().toISOString() }));
  await check('read own project list', 'owner', 'allow', () => mustRows(O.c.from('projects').select('id,owner,name,updated_at,app_version,visibility').eq('owner', O.id)));
  await check("read someone's private project", 'stranger', 'deny', () => mustRows(S.c.from('projects').select('id').eq('id', P)));
  await check("overwrite someone's project with upsert", 'stranger', 'deny', () => S.c.from('projects').upsert({ id: P, owner: S.id, name: 'stolen', data: {}, updated_at: new Date().toISOString() }));
  await check("download someone's project audio", 'stranger', 'deny', async () => { const r = await S.c.storage.from('audio').download(audioPath); return r.error ? r : { __info: 'downloaded' }; });
  await check("upload into someone's project audio folder", 'stranger', 'deny', () => S.c.storage.from('audio').upload(`${O.id}/${P}/evil_${tag}.bin`, Buffer.from('x'), { upsert: true, contentType: 'application/octet-stream' }));

  // ---------- invitations (Invite collaborators sheet) ----------
  await check('project_role = owner', 'owner', 'allow', async () => { const r = await O.c.rpc('project_role', { p: P }); return r.error ? r : r.data === 'owner' ? { __info: r.data } : { __deny: 'role ' + r.data }; });
  let shareId = null, share2 = null;
  await check('invite @invitee as Editor (invite_user_to_project)', 'owner', 'allow', async () => { const r = await O.c.rpc('invite_user_to_project', { p_project: P, p_user: I.id, p_role: 'editor', p_message: 'audit' }); shareId = r.data; return r; });
  await check('invite @invitee to project 2 as Viewer', 'owner', 'allow', async () => { const r = await O.c.rpc('invite_user_to_project', { p_project: P2, p_user: I.id, p_role: 'viewer', p_message: null }); share2 = r.data; return r; });
  await check('invite yourself (blocked with a clear message)', 'owner', 'deny', () => O.c.rpc('invite_user_to_project', { p_project: P, p_user: O.id, p_role: 'editor', p_message: null }));
  await check("invite people to someone else's project", 'stranger', 'deny', () => S.c.rpc('invite_user_to_project', { p_project: P, p_user: J.id, p_role: 'editor', p_message: null }));
  await check('see sent invitations (project_invitations)', 'owner', 'allow', () => mustRows(O.c.rpc('project_invitations', { p: P })));
  await check("see someone else's sent invitations", 'stranger', 'deny', () => mustRows(S.c.rpc('project_invitations', { p: P })));
  await check('invite by e-mail (project_shares insert)', 'owner', 'allow', () => O.c.from('project_shares').insert({ project_id: P, invitee_email: `nobody-${tag}@example.com`, role: 'viewer', owner: O.id }));
  await check('list project shares', 'owner', 'allow', () => mustRows(O.c.from('project_shares').select('*').eq('project_id', P)));
  // invite link
  const token = ('aud' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 40).padEnd(32, 'x');
  await check('create invite link (project_invite_links upsert)', 'owner', 'allow', () => O.c.from('project_invite_links').upsert({ project_id: P, updated_at: new Date().toISOString(), token, role: 'viewer', enabled: true }));
  await check('change invite link role', 'owner', 'allow', () => O.c.from('project_invite_links').upsert({ project_id: P, updated_at: new Date().toISOString(), token, role: 'contributor', enabled: true }));
  await check('read invite link', 'owner', 'allow', () => mustRows(O.c.from('project_invite_links').select('*').eq('project_id', P).maybeSingle()));
  await check("create/replace an invite link on someone's project", 'stranger', 'deny', () => S.c.from('project_invite_links').upsert({ project_id: P, updated_at: new Date().toISOString(), token: token + 'x', role: 'editor', enabled: true }));
  await check("read someone's invite link token", 'stranger', 'deny', () => mustRows(S.c.from('project_invite_links').select('*').eq('project_id', P)));
  // visibility
  await check('make project public (visibility)', 'owner', 'allow', () => O.c.from('projects').update({ visibility: 'public' }).eq('id', P));
  await check('make project private again', 'owner', 'allow', () => O.c.from('projects').update({ visibility: 'private' }).eq('id', P));
  await check("change visibility of someone's project", 'stranger', 'deny', async () => { const r = await S.c.from('projects').update({ visibility: 'public' }).eq('id', P).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  await check('project members (owner listed)', 'owner', 'allow', () => mustRows(O.c.rpc('project_members', { p: P })));

  // ---------- invitee: accept / decline ----------
  await check('see my invitations (my_invitations)', 'invitee', 'allow', () => mustRows(I.c.rpc('my_invitations'), 2));
  await check('has an invite notification', 'invitee', 'allow', () => mustRows(I.c.from('notifications').select('*').eq('user_id', I.id).eq('type', 'invite')));
  await check("accept someone else's invitation", 'stranger', 'deny', () => S.c.rpc('respond_to_invite', { p_share: shareId, p_accept: true }));
  await check('no access before accepting', 'invitee', 'deny', () => mustRows(I.c.from('projects').select('id').eq('id', P)));
  await check('ACCEPT invitation', 'invitee', 'allow', () => I.c.rpc('respond_to_invite', { p_share: shareId, p_accept: true }));
  await check('after accept: project_role = editor', 'invitee', 'allow', async () => { const r = await I.c.rpc('project_role', { p: P }); return r.error ? r : r.data === 'editor' ? { __info: r.data } : { __deny: 'role ' + r.data }; });
  await check('after accept: invite notification cleared', 'invitee', 'allow', async () => { const r = await I.c.from('notifications').select('read_at').eq('user_id', I.id).eq('share_id', shareId); return r.error ? r : r.data.every(n => n.read_at) ? { __info: r.data.length ? 'read' : 'removed' } : { __deny: JSON.stringify(r.data) }; });
  await check('answer the same invitation twice', 'invitee', 'deny', () => I.c.rpc('respond_to_invite', { p_share: shareId, p_accept: false }));
  await check('after accept: open the cloud project', 'invitee', 'allow', () => mustRows(I.c.from('projects').select('*').eq('id', P).single()));
  await check('after accept: download project audio', 'invitee', 'allow', async () => { const r = await I.c.storage.from('audio').download(audioPath); return r.error ? r : { __info: 'ok' }; });
  await check("editor saves the owner's project (upsert keeps owner)", 'invitee', 'allow', () => I.c.from('projects').upsert({ id: P, owner: O.id, name: 'audit test', data: { id: P, name: 'audit test', tracks: [], clips: [] }, app_version: '1.7.5', updated_at: new Date(Date.now() + 5000).toISOString() }));
  await check("editor uploads audio into the owner's project folder", 'invitee', 'allow', () => I.c.storage.from('audio').upload(`${O.id}/${P}/ed_${tag}.bin`, Buffer.from('ED'), { upsert: true, contentType: 'application/octet-stream' }));
  await check('editor changes project visibility', 'invitee', 'deny', async () => { const r = await I.c.from('projects').update({ visibility: 'public' }).eq('id', P).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  await check('editor invites people (owner only)', 'invitee', 'deny', () => I.c.rpc('invite_user_to_project', { p_project: P, p_user: S.id, p_role: 'editor', p_message: null }));
  await check('owner told about the accept', 'owner', 'allow', () => mustRows(O.c.from('notifications').select('*').eq('user_id', O.id).eq('type', 'invite_accepted')));
  await check('shared projects list (my_shared_projects)', 'invitee', 'allow', () => mustRows(I.c.rpc('my_shared_projects')));
  await check('members include the editor', 'owner', 'allow', async () => { const r = await O.c.rpc('project_members', { p: P }); return r.error ? r : r.data.some(m => m.user_id === I.id) ? { __info: r.data.length + ' members' } : { __deny: 'missing' }; });
  await check('project chat: member sends', 'invitee', 'allow', () => I.c.from('project_messages').insert({ project_id: P, user_id: I.id, body: 'hi from audit' }));
  await check('project chat: owner reads', 'owner', 'allow', () => mustRows(O.c.from('project_messages').select('*').eq('project_id', P)));
  await check('project chat: stranger sends', 'stranger', 'deny', () => S.c.from('project_messages').insert({ project_id: P, user_id: S.id, body: 'spam' }));
  await check('owner changes editor → contributor', 'owner', 'allow', async () => { const r = await O.c.from('project_collaborators').update({ role: 'contributor' }).eq('project_id', P).eq('user_id', I.id).select(); return r.error ? r : r.data?.length ? { __info: 'changed' } : { __deny: '0 rows' }; });
  await check('DECLINE invitation to project 2', 'invitee', 'allow', () => I.c.rpc('respond_to_invite', { p_share: share2, p_accept: false }));
  await check('after decline: no access to project 2', 'invitee', 'deny', () => mustRows(I.c.from('projects').select('id').eq('id', P2)));
  await check('after decline: owner sees it declined', 'owner', 'allow', async () => { const r = await O.c.rpc('project_invitations', { p: P2 }); return r.error ? r : r.data.some(x => x.status === 'declined') ? { __info: 'declined' } : { __deny: JSON.stringify(r.data) }; });
  await check('owner told about the decline', 'owner', 'allow', () => mustRows(O.c.from('notifications').select('*').eq('user_id', O.id).eq('type', 'invite_declined')));
  await check('owner resends to a declined invitee', 'owner', 'allow', () => O.c.rpc('invite_user_to_project', { p_project: P2, p_user: I.id, p_role: 'viewer', p_message: null }));
  await check('owner cancels the pending invitation', 'owner', 'allow', async () => { const l = await O.c.rpc('project_invitations', { p: P2 }); const id = l.data?.find(x => x.status === 'pending')?.id; if (!id) return { __deny: 'none pending' }; const r = await O.c.from('project_shares').delete().eq('id', id).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });

  // ---------- invite link join ----------
  await check('invite link info (anyone signed in)', 'joiner', 'allow', () => mustRows(J.c.rpc('invite_link_info', { p_token: token })));
  await check('join via invite link', 'joiner', 'allow', () => J.c.rpc('join_project_via_link', { p_token: token }));
  await check('after link join: role contributor', 'joiner', 'allow', async () => { const r = await J.c.rpc('project_role', { p: P }); return r.error ? r : r.data === 'contributor' ? { __info: r.data } : { __deny: 'role ' + r.data }; });
  await check('owner disables the link', 'owner', 'allow', () => O.c.from('project_invite_links').upsert({ project_id: P, updated_at: new Date().toISOString(), token, role: 'contributor', enabled: false }));
  await check('join with a disabled link', 'stranger', 'deny', () => S.c.rpc('join_project_via_link', { p_token: token }));
  await check('owner removes a collaborator', 'owner', 'allow', async () => { const r = await O.c.from('project_collaborators').delete().eq('project_id', P).eq('user_id', J.id).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  await check('collaborator leaves', 'invitee', 'allow', async () => { const r = await I.c.from('project_collaborators').delete().eq('project_id', P).eq('user_id', I.id).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  await check('after leaving: no access', 'invitee', 'deny', () => mustRows(I.c.from('projects').select('id').eq('id', P)));

  // ---------- social ----------
  await check('follow someone (request_follow)', 'stranger', 'allow', () => S.c.rpc('request_follow', { p_target: O.id }));
  await check('list follows', 'owner', 'allow', () => O.c.rpc('list_follows', { p_user: O.id, p_kind: 'followers', lim: 50, off: 0 }));
  await check('unfollow', 'stranger', 'allow', () => S.c.from('follows').delete().eq('follower', S.id).eq('followee', O.id));
  await check('block + unblock', 'owner', 'allow', async () => { const a = await O.c.from('blocks').insert({ blocker: O.id, blocked: S.id }); if (a.error) return a; return O.c.from('blocks').delete().eq('blocker', O.id).eq('blocked', S.id); });
  await check('report a user', 'owner', 'allow', () => O.c.from('reports').insert({ reporter: O.id, target_user: S.id, reason: 'spam', details: 'audit' }));
  await check('search profiles', 'owner', 'allow', () => O.c.rpc('search_profiles', { q: 'aud_', lim: 8, off: 0 }));
  await check('notifications: mark all read', 'owner', 'allow', () => O.c.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', O.id).is('read_at', null));
  await check('notifications: delete own', 'owner', 'allow', () => O.c.from('notifications').delete().eq('user_id', O.id));
  await check("read someone's notifications", 'stranger', 'deny', () => mustRows(S.c.from('notifications').select('*').eq('user_id', I.id)));
  await check('profile portfolio item (profile_projects upsert)', 'owner', 'allow', () => O.c.from('profile_projects').upsert({ user_id: O.id, kind: 'link', title: 'audit link', url: 'https://example.com' }).select('*').maybeSingle());
  await check('verification request + withdraw', 'owner', 'allow', async () => { const a = await O.c.from('verification_requests').insert({ user_id: O.id, category: 'artist', artist_name: 'Audit', reason: 'audit test reason', portfolio_links: ['https://example.com/me'], music_links: ['https://example.com/song'] }); if (a.error) return a; return O.c.from('verification_requests').delete().eq('user_id', O.id).eq('status', 'pending'); });
  await check('badge application + withdraw', 'owner', 'allow', async () => { const a = await O.c.from('badge_applications').insert({ user_id: O.id, badge: 'beta_tester', reason: 'audit test' }); if (a.error) return a; return O.c.from('badge_applications').delete().eq('user_id', O.id).eq('status', 'pending'); });
  await check('my badge offers', 'owner', 'allow', () => O.c.rpc('my_badge_offers'));
  await check('give a badge (admins only)', 'stranger', 'deny', async () => { const r = await S.c.rpc('give_badge', { p_username: O.username, p_badge: 'verified', p_note: null }); return r.error ? r : (r.data && r.data.ok === false ? { __deny: JSON.stringify(r.data) } : r); });
  await check('send a bug report (bug_reports insert)', 'owner', 'allow', () => O.c.from('bug_reports').insert({ user_id: O.id, message: 'audit bug report', app_version: '1.7.5', platform: 'audit', device: 'node' }));
  await check('read bug reports (admins only)', 'stranger', 'deny', () => mustRows(S.c.from('bug_reports').select('*')));
  // custom fx / presets with photos
  await check('custom FX artwork upload (fx-artwork)', 'owner', 'allow', () => O.c.storage.from('fx-artwork').upload(`${O.id}/fx-${tag}.jpg`, png, { upsert: false, contentType: 'image/jpeg' }));
  await check('custom FX sync (custom_fx upsert)', 'owner', 'allow', () => O.c.from('custom_fx').upsert({ id: `cfx_${tag}`, user_id: O.id, name: 'Audit FX', category: 'vocal', def: { slots: [] }, artwork_url: null, deleted: false, updated_at: new Date().toISOString() }));
  await check("custom FX artwork into someone else's folder", 'stranger', 'deny', () => S.c.storage.from('fx-artwork').upload(`${O.id}/evil-${tag}.jpg`, png, { upsert: false, contentType: 'image/jpeg' }));
  await check('preset photo upload (preset-art)', 'owner', 'allow', () => O.c.storage.from('preset-art').upload(`${O.id}/pre-${tag}.jpg`, png, { upsert: true, contentType: 'image/jpeg' }));
  await check('save a preset with name + photo (fx_presets upsert)', 'owner', 'allow', () => O.c.from('fx_presets').upsert({ id: `pre_${tag}`, user_id: O.id, name: 'Audit preset', chain: [{ type: 'reverb', params: {} }], image_url: null, updated_at: new Date().toISOString() }));
  await check('read own presets', 'owner', 'allow', () => mustRows(O.c.from('fx_presets').select('*').eq('user_id', O.id)));
  await check("read someone's private presets", 'stranger', 'deny', () => mustRows(S.c.from('fx_presets').select('*').eq('user_id', O.id)));
  await check("overwrite someone's preset", 'stranger', 'deny', () => S.c.from('fx_presets').upsert({ id: `pre_${tag}`, user_id: S.id, name: 'stolen', chain: [], updated_at: new Date().toISOString() }));
  await check("preset photo into someone else's folder", 'stranger', 'deny', () => S.c.storage.from('preset-art').upload(`${O.id}/evil-${tag}.jpg`, png, { upsert: true, contentType: 'image/jpeg' }));
  await check('delete own preset', 'owner', 'allow', async () => { const r = await O.c.from('fx_presets').delete().eq('id', `pre_${tag}`).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  // ---------- Studio-only publishing (publish.js / releases.js) ----------
  const P3 = `prj_audit3_${tag}`; let job = null, relId = null;
  await check('save a project with a 5 s recording', 'owner', 'allow', () => O.c.from('projects').upsert({ id: P3, owner: O.id, name: 'audit song', data: { id: P3, tracks: [{ id: 't1' }], clips: [{ id: 'c1', trackId: 't1', start: 0, duration: 5 }] }, app_version: '1.7.5', updated_at: new Date().toISOString() }));
  await check("reserve a render of someone's project", 'stranger', 'deny', () => S.c.rpc('begin_render', { p_project: P3, p_format: 'mp3' }));
  await check('reserve a render (begin_render)', 'owner', 'allow', async () => { const r = await O.c.rpc('begin_render', { p_project: P3, p_format: 'mp3' }); job = r.data; return r; });
  const mp3 = Buffer.alloc(4096, 1);
  await check('upload the render (studio-renders, upsert: true)', 'owner', 'allow', () => O.c.storage.from('studio-renders').upload(job.path, mp3, { upsert: true, contentType: 'audio/mpeg', cacheControl: '31536000' }));
  await check("upload into someone else's render slot", 'stranger', 'deny', () => S.c.storage.from('studio-renders').upload(job.path, mp3, { upsert: true, contentType: 'audio/mpeg' }));
  await check('complete the render', 'owner', 'allow', async () => { const r = await O.c.rpc('complete_render', { p_render: job.id, p_duration: 5, p_sample_rate: 44100, p_peak_dbfs: -3, p_lufs: null, p_bytes: mp3.length, p_sha256: 'a'.repeat(64) }); return r.error ? r : r.data?.status === 'ready' ? { __info: 'ready' } : { __deny: JSON.stringify(r.data) }; });
  await check('publish a release', 'owner', 'allow', async () => { const r = await O.c.rpc('publish_release', { p: { id: null, kind: 'single', title: 'Audit Song', artist_name: 'Owner Audit', featured_artists: [], caption: null, description: null, genre: null, mood: null, language: null, content_type: 'song', credits: [], artwork_url: null, visibility: 'public', status: 'published', release_date: null, tracks: [{ render_id: job.id, title: 'Audit Song', position: 1, credits: [] }] } }); relId = r.data; return r; });
  await check('like a release', 'stranger', 'allow', () => S.c.rpc('toggle_release_like', { p_release: relId }));
  await check('comment on a release', 'stranger', 'allow', () => S.c.rpc('add_release_comment', { p_release: relId, p_body: 'nice', p_parent: null }));
  await check('record a play', 'stranger', 'allow', () => S.c.rpc('record_release_play', { p_release: relId }));
  await check("change someone's release visibility", 'stranger', 'deny', () => S.c.rpc('set_release_visibility', { p_release: relId, p_visibility: 'private' }));
  await check('change own release visibility', 'owner', 'allow', () => O.c.rpc('set_release_visibility', { p_release: relId, p_visibility: 'unlisted' }));
  await check('unpublish own release', 'owner', 'allow', () => O.c.rpc('unpublish_release', { p_release: relId }));
  // owner deletes project
  await check("delete someone's project", 'stranger', 'deny', async () => { const r = await S.c.from('projects').delete().eq('id', P).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
  await check('delete own cloud project', 'owner', 'allow', async () => { const r = await O.c.from('projects').delete().eq('id', P2).select(); return r.error ? r : r.data?.length ? r : { __deny: '0 rows' }; });
}

async function cleanup() {
  for (const u of Object.values(users)) {
    for (const b of ['avatars', 'fx-artwork', 'preset-art', 'bug-screenshots', 'studio-renders']) { try { const l = await admin.storage.from(b).list(u.id, { limit: 1000 }); if (l.data?.length) await admin.storage.from(b).remove(l.data.map(f => `${u.id}/${f.name}`)); } catch { /* */ } }
    try { const l = await admin.storage.from('audio').list(u.id, { limit: 100 }); for (const d of l.data || []) { const f = await admin.storage.from('audio').list(`${u.id}/${d.name}`, { limit: 1000 }); if (f.data?.length) await admin.storage.from('audio').remove(f.data.map(x => `${u.id}/${d.name}/${x.name}`)); } } catch { /* */ }
  }
  for (const u of Object.values(users)) {
    try { await admin.from('releases').delete().eq('user_id', u.id); await admin.from('studio_renders').delete().eq('user_id', u.id); await admin.from('projects').delete().eq('owner', u.id); await admin.from('bug_reports').delete().eq('user_id', u.id); await admin.from('reports').delete().eq('reporter', u.id); } catch { /* */ }
    const r = await admin.auth.admin.deleteUser(u.id); if (r.error) console.log('cleanup: could not delete', u.email, r.error.message);
  }
}

let code = 0;
try { await main(); } catch (e) { console.log('ABORTED:', e.message); code = 2; }
finally { await cleanup(); }
const fail = results.filter(r => !r.pass);
console.log(`\n${results.length - fail.length}/${results.length} checks passed${fail.length ? `, ${fail.length} FAILED` : ''}.`);
process.exit(code || (fail.length ? 1 : 0));
