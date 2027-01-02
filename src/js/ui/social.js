// Social + collaboration screens: People search, profiles (#/u/username), notification inbox, the "Invite
// collaborators" sheet, project chat, invite-link join (#/join/token), library tabs (Shared / Invitations) and the
// studio's collaboration strip (role badge, who's here, chat). Loaded lazily — never on the first paint.
import { $, $$, esc, icon, toast, sheet, menu, confirmDlg, fmtDate } from './dom.js';
import { app, openProject, saveProject } from '../state.js';
import { store } from '../store/db.js';
import { cloudConfigured, auth, projects as cloudProjects, shares } from '../cloud.js';
import { people, collab, notifications, chat, chatRead, watch, presence, profilesById, inviteUrl, friendly, admin, badgeHub } from '../social.js';
import { splitBody } from '../model/badge-apply.js';
import { badgeName } from '../model/profile-rules.js';
import { ROLE_LABEL, ROLE_HELP, INVITE_ROLES, INVITE_MESSAGE_MAX, usernameError, normalizeUsername, pushRecent, relTime, profilePath, can, canEditTrack } from '../model/social-rules.js';
import { setTrackAuthor } from '../model/project.js';
import { moderationNote, MODERATION_TYPES } from '../model/moderation-rules.js';

window.__lumalabSocial = true;
const go = (v, route) => app.emit('navigate', route ? { view: v, route } : v);
const goProfile = u => go('profile', { view: 'profile', username: normalizeUsername(u) });
export const avatar = (p, cls = '') => `<span class="av ${cls}">${p?.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" loading="lazy">` : `<b>${esc((p?.display_name || p?.username || '?').trim()[0]?.toUpperCase() || '?')}</b>`}</span>`;
// 1.6.5: blue check next to verified people, wherever a name or @username is shown
export const vbadge = p => (p?.verified ? `<span class="vwrap" title="Verified">${icon('verified')}</span>` : '');
const handle = p => (p?.username ? '@' + esc(p.username) : '<i class="muted">no username</i>');
const handleV = p => handle(p) + vbadge(p); // where the @username is shown on its own (chat, pending invitations)
const display = p => esc(p?.display_name || p?.username || 'LumaLab user') + vbadge(p);
const errBox = e => `<p class="warn small">${esc(friendly(e?.message || String(e)))}</p>`;

/** gate for every social screen: Local mode / signed out explain themselves instead of pretending */
async function gate(body, what) {
  if (!cloudConfigured) { body.innerHTML = `<section class="card"><h2>${icon('cloud')} Local mode</h2><p class="muted">${esc(what)} needs a LumaLab account, and this build isn't connected to an account service. Recording, editing, mixing and export all work without one.</p></section>`; return null; }
  let u = null; try { u = await auth.user(); } catch (e) { body.innerHTML = `<section class="card">${errBox(e)}</section>`; return null; }
  if (!u) { body.innerHTML = `<section class="card"><h2>Sign in</h2><p class="muted">${esc(what)} needs a LumaLab account. Accounts are optional — everything else works without one.</p><div class="row-end"><button class="btn primary" data-signin>Sign in</button></div></section>`; $('[data-signin]', body).onclick = () => go('account'); return null; }
  setTrackAuthor(u.id);
  return u;
}

/* =============================== People search =============================== */
const RECENT = 'lumalab.recentSearches.v1';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]'); } catch { return []; } };
const saveRecent = q => localStorage.setItem(RECENT, JSON.stringify(pushRecent(recent(), q)));

export async function mountPeople(el) {
  el.innerHTML = `<div class="people"><div class="sec-head"><h1>Discover Artists</h1><button class="btn ghost sm" data-ppl-search>${icon('search')} People search</button></div><div data-body><p class="muted">Loading…</p></div></div>`;
  const body = $('[data-body]', el), u = await gate(body, 'Discover Artists'); if (!u) return;
  $('[data-ppl-search]', el).onclick = () => mountPeopleSearch(el);
  const m = await import('./artist.js'); // 1.6.8
  return m.mountDiscover(el, body, u);
}

/** the 1.5 people search (by @username or name), still one tap away from Discover */
async function mountPeopleSearch(el) {
  el.innerHTML = `<div class="people"><div class="sec-head"><h1>People</h1><button class="btn ghost sm" data-disc>Discover artists</button></div><div data-body></div></div>`;
  $('[data-disc]', el).onclick = () => mountPeople(el);
  const body = $('[data-body]', el);
  body.innerHTML = `<label class="searchbar">${icon('search')}<input class="field" type="search" data-q placeholder="Search by @username or name" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></label>
    <div data-recent></div><div class="plist" data-results></div><div class="row-center"><button class="btn ghost sm" data-more hidden>Load more</button></div>`;
  const inp = $('[data-q]', body), res = $('[data-results]', body), more = $('[data-more]', body), rec = $('[data-recent]', body);
  let q = '', offset = 0, token = 0, timer = 0;
  const showRecent = () => {
    const r = recent();
    rec.innerHTML = !q && r.length ? `<div class="sec-head small"><span class="muted">Recent searches</span><button class="link small" data-clear>Clear</button></div><div class="chips">${r.map(x => `<button class="chip" data-recent-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : '';
  };
  const run = async (append = false) => {
    const my = ++token; if (!append) { offset = 0; res.innerHTML = q ? '<p class="muted small">Searching…</p>' : ''; } more.hidden = true;
    showRecent(); if (!q) return;
    try {
      const rows = await people.search(q, offset, 20); if (my !== token) return;
      if (!append) res.innerHTML = '';
      res.insertAdjacentHTML('beforeend', rows.map(personRow).join(''));
      if (!append && !rows.length) res.innerHTML = `<p class="muted pad">No one matches “${esc(q)}”.</p>`;
      offset += rows.length; more.hidden = rows.length < 20;
    } catch (e) { if (my === token) res.innerHTML = errBox(e); }
  };
  inp.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { q = inp.value.trim(); run(); }, 280); };
  inp.onkeydown = e => { if (e.key === 'Enter' && inp.value.trim()) saveRecent(inp.value.trim()); };
  more.onclick = () => run(true);
  body.onclick = async e => {
    if (e.target.closest('[data-clear]')) { localStorage.removeItem(RECENT); return showRecent(); }
    const r = e.target.closest('[data-recent-q]'); if (r) { inp.value = q = r.dataset.recentQ; return run(); }
    if (await personAction(e, () => run())) return;
    const row = e.target.closest('[data-user]'); if (row) { if (q) saveRecent(q); goProfile(row.dataset.user); }
  };
  showRecent(); setTimeout(() => inp.focus(), 50);
}

const personRow = p => `<div class="person card" data-user="${esc(p.username)}">${avatar(p)}<div class="person-meta"><b>${display(p)}</b><small class="muted">${handle(p)}</small>${p.bio ? `<small class="bio">${esc(p.bio)}</small>` : ''}</div>
  <div class="person-act"><button class="btn sm ${p.i_follow ? 'ghost' : 'primary'}" data-follow="${p.id}" data-on="${p.i_follow ? 1 : 0}">${p.i_follow ? 'Following' : 'Follow'}</button>${p.can_invite ? `<button class="icon-btn sm" data-invite-user="${p.id}" data-uname="${esc(p.username)}" title="Invite to collaborate" aria-label="Invite to collaborate">${icon('userPlus')}</button>` : ''}</div></div>`;

/** shared Follow / Invite button handling; returns true when it handled the click */
async function personAction(e, refresh) {
  const f = e.target.closest('[data-follow]');
  if (f) {
    e.stopPropagation(); f.disabled = true;
    try { if (f.dataset.on === '1') await people.unfollow(f.dataset.follow); else if ((await people.follow(f.dataset.follow)) === 'requested') { f.textContent = 'Requested'; f.className = 'btn sm ghost'; toast('Follow request sent'); return true; } const on = f.dataset.on !== '1'; f.dataset.on = on ? 1 : 0; f.textContent = on ? 'Following' : 'Follow'; f.className = `btn sm ${on ? 'ghost' : 'primary'}`; }
    catch (err) { toast(friendly(err.message)); } finally { f.disabled = false; }
    return true;
  }
  const i = e.target.closest('[data-invite-user]');
  if (i) { e.stopPropagation(); pickProjectAndInvite({ id: i.dataset.inviteUser, username: i.dataset.uname }); return true; }
  return false;
}

/** "Invite to collaborate" from a profile or search result: choose one of my cloud projects, then the invite sheet */
export async function pickProjectAndInvite(person) {
  let own = [];
  try { own = (await cloudProjects.list()).filter(r => r.role === 'owner'); } catch (e) { return toast(friendly(e.message)); }
  const cur = app.project && !own.some(r => r.id === app.project.id) ? [{ id: app.project.id, name: app.project.name, local: true }] : [];
  const all = [...cur, ...own];
  if (!all.length) return toast('Open or create a project first, then invite people to it');
  const s = sheet(`<div class="dlg"><p class="small muted">Invite ${esc('@' + person.username)} to which project? Projects on this device are uploaded to your cloud first.</p>
    <div class="plist">${all.map(r => `<button class="vrow card" data-pick="${esc(r.id)}"><div><b>${esc(r.name)}</b><small class="muted">${r.local ? 'Open now · not in the cloud yet' : 'In your cloud · ' + fmtDate(Date.parse(r.updated_at))}</small></div>${icon('chevron')}</button>`).join('')}</div></div>`, { title: 'Invite to collaborate' });
  s.body.onclick = async e => {
    const b = e.target.closest('[data-pick]'); if (!b) return; s.close();
    let p = app.project?.id === b.dataset.pick ? app.project : await store.getProject(b.dataset.pick);
    if (!p) { try { p = await cloudProjects.download(b.dataset.pick); } catch (err) { return toast(friendly(err.message)); } }
    inviteSheet(p, { preselect: person });
  };
}

/* =============================== Profiles =============================== */
export async function mountProfile(el, username) {
  el.innerHTML = `<div class="profile-page" data-body><p class="muted pad">Loading…</p></div>`;
  const body = $('[data-body]', el), u = await gate(body, 'Profiles'); if (!u) return;
  const m = await import('./artist.js'); // 1.6.8 artist profiles
  return m.mountArtistProfile(el, username, u);
}

async function followList(p, kind) {
  const s = sheet(`<div class="plist" data-l><p class="muted small">Loading…</p></div>`, { title: kind === 'followers' ? 'Followers' : 'Following' });
  try {
    const rows = await people.follows(p.id, kind);
    $('[data-l]', s.body).innerHTML = rows.length ? rows.map(r => `<div class="person card" data-user="${esc(r.username || '')}">${avatar(r)}<div class="person-meta"><b>${display(r)}</b><small class="muted">${handle(r)}</small></div>
      ${p.is_self && kind === 'followers' ? `<button class="btn ghost sm" data-rmf="${r.id}">Remove</button>` : ''}</div>`).join('') : `<p class="muted pad">${kind === 'followers' ? 'No followers yet.' : 'Not following anyone yet.'}</p>`;
  } catch (e) { $('[data-l]', s.body).innerHTML = errBox(e); }
  s.body.onclick = async e => {
    const r = e.target.closest('[data-rmf]'); if (r) { e.stopPropagation(); try { await people.removeFollower(r.dataset.rmf); r.closest('.person').remove(); toast('Follower removed'); } catch (err) { toast(friendly(err.message)); } return; }
    const row = e.target.closest('[data-user]'); if (row?.dataset.user) { s.close(); goProfile(row.dataset.user); }
  };
}

export function reportSheet(target, label) {
  const s = sheet(`<form class="dlg" data-f><p class="small muted">Reports go to the people who run this LumaLab service. ${esc(label)} isn't told who reported them.</p>
    <label class="ctl"><span>Reason</span><select class="field" name="reason"><option value="spam">Spam</option><option value="harassment">Harassment or bullying</option><option value="inappropriate">Inappropriate content</option><option value="impersonation">Impersonation</option><option value="other">Something else</option></select></label>
    <label class="ctl"><span>Details (optional)</span><textarea class="field" name="details" maxlength="500" rows="3"></textarea></label>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary">Send report</button></div></form>`, { title: `Report ${label}` });
  $('[data-c]', s.body).onclick = () => s.close();
  $('[data-f]', s.body).onsubmit = async e => { e.preventDefault(); const f = e.target; try { await people.report({ ...target, reason: f.reason.value, details: f.details.value.trim() || null }); toast('Report sent — thank you'); s.close(); } catch (err) { toast(friendly(err.message)); } };
}

const copy = async t => { try { await navigator.clipboard.writeText(t); toast('Link copied'); } catch { window.prompt?.('Copy this link', t); } };

/** open a cloud project (own, shared or public) on this device */
export async function openCloudProject(id) {
  try {
    const local = await store.getProject(id);
    if (local && !(await confirmDlg('Replace the copy on this device?', `“${local.name}” is on this device. Opening the cloud version replaces it (the current one is kept in Version history).`, { ok: 'Use cloud version' }))) return;
    if (local) await store.addVersion(local, 'before cloud download');
    toast('Downloading…');
    const p = await cloudProjects.download(id);
    await openProject(p); go('studio');
  } catch (e) { toast(friendly(e.message)); }
}

/** 1.7.6: after accepting an invitation, offer to open the project right away */
function acceptedToast(projectId) {
  if (!projectId) return toast('Invitation accepted — find the project under Library → Collaborations');
  const s = sheet(`<div class="dlg"><p>You're in! The project is in <b>Library → Collaborations</b>.</p><div class="row-end"><button class="btn ghost" data-later>Later</button><button class="btn primary" data-openp>Open project</button></div></div>`, { title: 'Invitation accepted' });
  $('[data-later]', s.body).onclick = () => s.close();
  $('[data-openp]', s.body).onclick = () => { s.close(); openCloudProject(projectId); };
}

/* =============================== Notifications =============================== */
const NOTE = {
  fx_share: (a, n) => `<b>${a}</b> sent you the FX preset <b>${esc(n.body || 'a preset')}</b>`, // 1.8.5
  invite: (a, n) => `<b>${a}</b> invited you to <b>${esc(n.body || 'a project')}</b>`,
  invite_accepted: (a, n) => `<b>${a}</b> accepted your invitation to <b>${esc(n.body || 'a project')}</b>`,
  invite_declined: (a, n) => `<b>${a}</b> declined your invitation to <b>${esc(n.body || 'a project')}</b>`,
  follow: a => `<b>${a}</b> started following you`,
  project_update: (a, n) => `<b>${a}</b> saved changes to <b>${esc(n.body || 'a shared project')}</b>`,
  role_changed: (a, n) => `<b>${a}</b> changed your role to <b>${esc(ROLE_LABEL[n.body] || n.body || '')}</b>`,
  removed: a => `<b>${a}</b> removed you from a project`,
  left: a => `<b>${a}</b> left your project`,
  joined: (a, n) => `<b>${a}</b> joined <b>${esc(n.body || 'your project')}</b> with your invite link`,
  follow_request: a => `<b>${a}</b> asked to follow you`,
  follow_accepted: a => `<b>${a}</b> accepted your follow request`,
  badge: (a, n) => `You received the <b>${esc(n.body || 'a')}</b> badge`,
  badge_offer: (a, n) => { const [k, name] = splitBody(n.body); return `<b>${a}</b> offered you the <b>${esc(name || badgeName(k))}</b> badge`; },
  badge_reply: (a, n) => { const [st, k] = splitBody(n.body); return `<b>${a}</b> ${st === 'accepted' ? 'accepted' : 'declined'} the <b>${esc(badgeName(k))}</b> badge`; },
  badge_application: (a, n) => { const [st, k] = splitBody(n.body); return `Your <b>${esc(badgeName(k))}</b> badge request was <b>${st === 'approved' ? 'approved' : 'declined'}</b>`; },
  ...Object.fromEntries(MODERATION_TYPES.map(t => [t, (a, n) => moderationNote(t, a, n.body, esc)])), // 1.8.2 bans / appeals
  verification: (a, n) => { const [st, cat] = String(n.body || '').split(':'); return `Your ${esc((cat || '').replace('_', ' '))} verification was <b>${st === 'approved' ? 'approved' : 'not approved'}</b>`; },
};

export async function mountInbox(el) {
  el.innerHTML = `<div class="inbox"><div class="sec-head"><h1>Notifications</h1><div class="row-gap"><span class="small muted" data-mode></span><button class="btn ghost sm" data-modsheet hidden>Moderation</button><button class="btn ghost sm" data-allread>Mark all read</button></div></div><div class="plist" data-body><p class="muted">Loading…</p></div></div>`;
  const body = $('[data-body]', el), u = await gate(body, 'Notifications'); if (!u) { $('[data-allread]', el).hidden = true; return; }
  import('../moderation.js').then(async M => { if (await M.isAdmin()) { const mb = $('[data-modsheet]', el); if (mb) { mb.hidden = false; mb.onclick = () => import('./banscreen.js').then(m => m.openModeration()); } } }).catch(() => { }); // 1.8.2 admins: appeals + bans
  let invites = {};
  const load = async () => {
    try {
      const [list, inv, offers] = await Promise.all([notifications.list(), collab.received().catch(() => []), badgeHub.offers().catch(() => [])]);
      invites = Object.fromEntries(inv.map(i => [i.id, i]));
      const offerKeys = new Set(offers.map(o => o.badge)); // 1.7.3 badge offers still waiting for an answer
      const actors = await profilesById(list.map(n => n.actor)).catch(() => ({}));
      body.innerHTML = list.length ? list.map(n => {
        const a = actors[n.actor], who = a?.username ? handleV(a) : 'Someone';
        const pending = n.type === 'invite' && n.share_id && invites[n.share_id];
        return `<div class="note card ${n.read_at ? '' : 'unread'}" data-note="${n.id}" data-type="${n.type}" data-project="${esc(n.project_id || '')}" data-actor="${esc(a?.username || '')}">
          ${avatar(a)}<div class="note-txt"><p>${(NOTE[n.type] || (() => esc(n.type)))(who, n)}</p>
          ${n.type === 'badge_offer' ? (offerKeys.has(splitBody(n.body)[0]) ? `<p class="small muted">It shows on your profile only if you accept.</p><div class="row-gap"><button class="btn primary sm" data-bacc="${esc(splitBody(n.body)[0])}">Accept</button><button class="btn ghost sm" data-bdec="${esc(splitBody(n.body)[0])}">Decline</button></div>` : '<p class="small muted">Answered</p>') : ''}
          ${n.type === 'fx_share' && n.shared_fx_id ? `<div class="row-gap"><button class="btn primary sm" data-fximp="${esc(n.shared_fx_id)}">Import</button></div>` : ''}
          ${n.type === 'ban_appeal' && n.appeal_id ? `<div class="row-gap"><button class="btn primary sm" data-apacc="${n.appeal_id}">Accept (unban)</button><button class="btn ghost sm" data-apdec="${n.appeal_id}">Decline</button></div>` : ''}
          ${pending ? `<p class="small muted">As ${esc(ROLE_LABEL[pending.role] || pending.role)} — ${esc(ROLE_HELP[pending.role] || '')}${pending.message ? `<br>“${esc(pending.message)}”` : ''}</p><div class="row-gap"><button class="btn primary sm" data-acc="${n.share_id}">Accept</button><button class="btn ghost sm" data-dec="${n.share_id}">Decline</button></div>` : n.type === 'invite' ? '<p class="small muted">Answered or cancelled</p>' : ''}
          <small class="muted">${relTime(n.created_at)}</small></div>
          <button class="icon-btn sm" data-del="${n.id}" aria-label="Delete notification">${icon('x')}</button></div>`;
      }).join('') : '<p class="muted pad">You’re all caught up. Invitations, new followers, presets sent to you and changes to shared projects show up here.</p>';
      updateBadge();
    } catch (e) { body.innerHTML = errBox(e); }
  };
  const w = await watch({ table: 'notifications', filter: `user_id=eq.${u.id}`, onEvent: () => load(), onMode: m => { const x = $('[data-mode]', el); if (x) x.textContent = m === 'live' ? '● Live' : 'Checks every 30 s'; } }).catch(() => null);
  const stopOnLeave = () => { if (app.view !== 'inbox') { w?.stop(); app.removeEventListener('navigated', stopOnLeave); } };
  app.addEventListener('navigated', stopOnLeave);
  $('[data-allread]', el).onclick = async () => { try { await notifications.markAllRead(); load(); } catch (e) { toast(friendly(e.message)); } };
  body.onclick = async e => {
    const b = e.target.closest('button');
    try {
      if (b?.dataset.bacc || b?.dataset.bdec) { b.disabled = true; const k = b.dataset.bacc || b.dataset.bdec; await badgeHub.respond(k, !!b.dataset.bacc); toast(b.dataset.bacc ? `${badgeName(k)} badge added to your profile` : 'Badge declined'); return load(); }
      if (b?.dataset.acc || b?.dataset.dec) { b.disabled = true; const res = await collab.respond(b.dataset.acc || b.dataset.dec, !!b.dataset.acc); if (res === 'already_answered') toast('You already answered this invitation'); else if (b.dataset.acc) acceptedToast(invites[b.dataset.acc]?.project_id); else toast('Invitation declined'); return load(); }
      if (b?.dataset.apacc || b?.dataset.apdec) { b.disabled = true; const M = await import('../moderation.js'); const r = await M.reviewAppeal(b.dataset.apacc || b.dataset.apdec, !!b.dataset.apacc); toast(r === 'accepted' ? 'Appeal accepted — the account is unbanned' : r === 'declined' ? 'Appeal declined — the ban stays' : 'This appeal was already answered'); return load(); }
      if (b?.dataset.fximp) return import('./sharefx.js').then(m => m.openImport({ id: b.dataset.fximp })); // 1.8.5 preview → Save
      if (b?.dataset.modsheet !== undefined) return import('./banscreen.js').then(m => m.openModeration());
      if (b?.dataset.del) { await notifications.remove(b.dataset.del); b.closest('.note').remove(); return updateBadge(); }
    } catch (err) { if (b) b.disabled = false; return toast(friendly(err.message)); }
    const n = e.target.closest('[data-note]'); if (!n) return;
    if (n.classList.contains('unread')) { n.classList.remove('unread'); notifications.markRead(n.dataset.note).then(updateBadge).catch(() => { }); }
    if (n.dataset.type === 'follow_request') return import('./artist.js').then(m => m.followRequestsSheet(() => load()));
    if (['follow', 'follow_accepted'].includes(n.dataset.type) && n.dataset.actor) return goProfile(n.dataset.actor);
    if (['badge_offer', 'badge_application'].includes(n.dataset.type)) return import('./badges.js').then(m => m.openBadges({ tab: 'mine' }));
    if (n.dataset.type === 'badge_reply') return import('./badges.js').then(m => m.openBadges({ tab: 'give' }));
    if (['badge', 'verification'].includes(n.dataset.type)) { try { const me = (await people.mine()).profile; if (me?.username) return goProfile(me.username); } catch { } return; }
    if (n.dataset.project && ['project_update', 'invite_accepted', 'joined', 'role_changed'].includes(n.dataset.type)) return openCloudProject(n.dataset.project);
  };
  load();
}

/** unread badge on the Inbox nav item and the Home bell; Realtime when available, otherwise every 60 s */
let badgeWatch = null;
export async function updateBadge() {
  let n = 0; try { n = await notifications.unread(); } catch { n = 0; }
  $$('[data-badge=inbox]').forEach(b => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = !n; });
  return n;
}
export async function startBadge() {
  if (badgeWatch || !cloudConfigured) return;
  const u = await auth.user().catch(() => null); if (!u) return;
  setTrackAuthor(u.id);
  updateBadge();
  const offersCheck = () => import('./badges.js').then(m => m.checkBadgeOffers()).catch(() => { }); // 1.7.3 badge offers → prompt + Android notification
  offersCheck();
  badgeWatch = await watch({ table: 'notifications', filter: `user_id=eq.${u.id}`, onEvent: () => { updateBadge(); offersCheck(); }, pollMs: 60000 }).catch(() => null);
}
export function stopBadge() { badgeWatch?.stop(); badgeWatch = null; setTrackAuthor(null); $$('[data-badge=inbox]').forEach(b => (b.hidden = true)); }

/* =============================== Invite collaborators sheet =============================== */
export async function inviteSheet(p, { preselect = null } = {}) {
  if (!cloudConfigured) return sheet(`<p class="muted">This build isn't connected to an account service (Local mode), so sharing is off. Use <b>Share / export .lumalab</b> to send a project file instead.</p>`, { title: 'Invite collaborators' });
  const user = await auth.user().catch(() => null);
  if (!user) { const s = sheet(`<div class="dlg"><p>Sign in to invite collaborators.</p><div class="row-end"><button class="btn primary" data-go>Sign in</button></div></div>`, { title: 'Invite collaborators' }); $('[data-go]', s.body).onclick = () => { s.close(); go('account'); }; return; }
  setTrackAuthor(user.id);
  const isOwner = !p.cloud?.owner || p.cloud.owner === user.id;
  const s = sheet(`<div class="dlg share invite" data-root>
    ${isOwner ? `
    <section class="inv-to"><label class="ctl"><span>To</span>
      <div class="to-box field" data-tobox><span data-chips></span><input data-to placeholder="@username or name" autocomplete="off" autocapitalize="off" spellcheck="false"></div></label>
      <div class="suggest" data-suggest hidden></div>
      <label class="ctl"><span>Message (optional) <small data-count>0/${INVITE_MESSAGE_MAX}</small></span><textarea class="field" rows="2" maxlength="${INVITE_MESSAGE_MAX}" data-msg placeholder="Say what you'd like them to add"></textarea></label>
      <div class="row-end"><button class="btn primary" data-send disabled>${icon('userPlus')} Send invitations</button></div>
      <p class="small muted">They get a notification and choose Accept or Decline. Nobody gets access until they accept. ${Object.entries(ROLE_HELP).map(([k, v]) => `<b>${ROLE_LABEL[k]}</b>: ${esc(v)}.`).join(' ')}</p>
    </section>
    <section><h3>People you follow</h3><div class="plist" data-following><p class="muted small">Loading…</p></div></section>
    <section><h3>${icon('link')} Invite link</h3><div data-link><p class="muted small">Loading…</p></div></section>
    <section><h3>Visibility</h3><label class="switch"><input type="checkbox" role="switch" data-public><span></span>Show on my profile (anyone who can see your profile can listen and open a read-only copy)</label></section>` : ''}
    <section><h3>Members</h3><div class="plist" data-members><p class="muted small">Loading…</p></div></section>
    ${isOwner ? `<section><h3>Pending invitations</h3><div class="plist" data-pending><p class="muted small">Loading…</p></div></section>
    <section><h3>Invite by email</h3><p class="small muted">For people who don't have a username yet: they see the invitation after signing in with this (verified) address.</p>
      <form class="two" data-f><input class="field" type="email" name="email" placeholder="friend@example.com" required><select class="field" name="role">${INVITE_ROLES.map(r => `<option value="${r}">${ROLE_LABEL[r]}</option>`).join('')}</select><button class="btn primary">Invite</button></form>
      <div data-list></div></section>` : ''}
    <div class="progress" hidden><i></i><span></span></div></div>`, { title: `Invite collaborators · ${p.name}`, full: true });
  const root = s.body, prog = $('.progress', root);
  const step = (x, t) => { prog.hidden = false; $('i', prog).style.width = Math.round(x * 100) + '%'; $('span', prog).textContent = t; };
  const ensureCloud = async () => {
    if (!isOwner) return true;
    try { if (app.project?.id === p.id && app.dirty) await saveProject({ quiet: true }); await cloudProjects.upload(p, step); await store.saveProject(p); prog.hidden = true; return true; }
    catch (e) { prog.hidden = true; if (e.code === 'conflict') { conflictSheet(p); return false; } toast(friendly(e.message)); return false; }
  };
  // ---- To: field with live @username search, chips with a role each
  const chosen = new Map();
  const renderChips = () => {
    $('[data-chips]', root).innerHTML = [...chosen.values()].map(c => `<span class="to-chip">${avatar(c, 'sm')}<span class="to-who">${c.display_name ? `<b>${esc(c.display_name)}</b> ` : ''}@${esc(c.username)}</span><select data-chiprole="${c.id}" aria-label="Role for @${esc(c.username)}">${INVITE_ROLES.map(r => `<option value="${r}" ${c.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select><button type="button" data-unchip="${c.id}" aria-label="Remove">${icon('x')}</button></span>`).join('');
    $('[data-send]', root).disabled = !chosen.size;
  };
  const add = c => { if (c.id === user.id) return toast("That's you"); if (c.can_invite === false) return toast(`@${c.username} isn't accepting invitations from you`); chosen.set(c.id, { ...c, role: c.role || 'editor' }); renderChips(); $('[data-suggest]', root).hidden = true; $('[data-to]', root).value = ''; };
  if (isOwner) {
    if (preselect) add({ ...preselect, role: 'editor' });
    let timer = 0, tk = 0;
    const inp = $('[data-to]', root), sug = $('[data-suggest]', root);
    inp.oninput = () => {
      clearTimeout(timer); const q = inp.value.trim(); if (!q) { sug.hidden = true; return; }
      timer = setTimeout(async () => {
        const my = ++tk; sug.hidden = false; sug.innerHTML = '<p class="muted small">Searching…</p>';
        try { const rows = (await people.search(q, 0, 8)).filter(r => r.id !== user.id); if (my !== tk) return; sug._rows = rows;
          sug.innerHTML = rows.length ? rows.map((r, i) => `<button type="button" class="person sug ${chosen.has(r.id) ? 'on' : ''}" data-sug="${i}" ${r.can_invite ? '' : 'disabled'}>${avatar(r, 'sm')}<span class="person-meta"><b>${display(r)}</b><small class="muted">${handle(r)}${r.can_invite ? '' : ' · not accepting invitations'}</small></span></button>`).join('') : `<p class="muted small">No one called “${esc(q)}”.</p>`;
        } catch (e) { sug.innerHTML = errBox(e); }
      }, 250);
    };
    inp.onkeydown = e => { if (e.key === 'Backspace' && !inp.value && chosen.size) { chosen.delete([...chosen.keys()].pop()); renderChips(); } };
    $('[data-tobox]', root).onclick = e => { if (e.target === e.currentTarget) inp.focus(); };
    sug.onclick = e => { const b = e.target.closest('[data-sug]'); if (b) add(sug._rows[+b.dataset.sug]); };
    const msg = $('[data-msg]', root); msg.oninput = () => { $('[data-count]', root).textContent = `${msg.value.length}/${INVITE_MESSAGE_MAX}`; };
    root.addEventListener('change', e => { const r = e.target.closest('[data-chiprole]'); if (r) chosen.get(r.dataset.chiprole).role = r.value; });
    $('[data-send]', root).onclick = async () => {
      const btn = $('[data-send]', root); btn.disabled = true;
      if (!(await ensureCloud())) { btn.disabled = false; return; }
      const results = [];
      for (const c of chosen.values()) { try { await collab.invite(p.id, c.id, c.role, msg.value.trim()); results.push(`@${c.username} ✓`); chosen.delete(c.id); } catch (e) { results.push(`@${c.username}: ${friendly(e.message)}`); } }
      renderChips(); toast(results.join(' · '), 4000); loadPending(); msg.value = ''; msg.oninput();
    };
    // ---- people you follow (quick pick)
    people.follows(user.id, 'following').then(rows => {
      $('[data-following]', root).innerHTML = rows.length ? rows.slice(0, 30).map((r, i) => `<div class="person mini">${avatar(r, 'sm')}<span class="person-meta"><b>${display(r)}</b><small class="muted">${handle(r)}</small></span><button type="button" class="btn ghost sm" data-quick="${i}">Add</button></div>`).join('')
        : '<p class="muted small">You’re not following anyone yet. Find people in <b>Search</b>, or type an @username above.</p>';
      $('[data-following]', root)._rows = rows;
    }).catch(e => { $('[data-following]', root).innerHTML = errBox(e); });
    $('[data-following]', root).onclick = e => { const b = e.target.closest('[data-quick]'); if (b) add({ ...$('[data-following]', root)._rows[+b.dataset.quick], can_invite: undefined }); };
    // ---- invite link
    const renderLink = async () => {
      const box = $('[data-link]', root);
      let l = null; try { l = await collab.link(p.id); } catch (e) { if (!/not found|0 rows/i.test(e.message)) { box.innerHTML = errBox(e); return; } }
      const role = l?.role || 'viewer';
      box.innerHTML = l?.enabled ? `<p class="small">Anyone with this link who signs in to LumaLab can join as <b>${ROLE_LABEL[role]}</b> (${esc(ROLE_HELP[role])}). You can change the role, disable it or make a new link at any time.</p>
          <div class="linkrow"><input class="field" readonly value="${esc(inviteUrl(l.token))}" data-linkurl><button class="btn sm" data-copylink>Copy</button></div>
          <div class="row-gap"><select class="field sm" data-linkrole>${INVITE_ROLES.map(r => `<option value="${r}" ${r === role ? 'selected' : ''}>Joins as ${ROLE_LABEL[r]}</option>`).join('')}</select><button class="btn ghost sm" data-regen>New link</button><button class="btn ghost sm danger" data-disable>Disable</button></div>`
        : `<p class="small muted">${l ? 'The invite link is disabled — nobody can join with it.' : 'No invite link yet.'} A link lets people join without an invitation, with the role you choose.</p>
          <div class="row-gap"><select class="field sm" data-linkrole>${INVITE_ROLES.map(r => `<option value="${r}" ${r === role ? 'selected' : ''}>Joins as ${ROLE_LABEL[r]}</option>`).join('')}</select><button class="btn sm" data-enable>${l ? 'Enable link' : 'Create link'}</button></div>`;
      box.onclick = async e => {
        const b = e.target.closest('button'); if (!b) return;
        try {
          if (b.dataset.copylink !== undefined) return copy($('[data-linkurl]', box).value);
          if (!(await ensureCloud())) return;
          const r = $('[data-linkrole]', box).value;
          if (b.dataset.enable !== undefined) await collab.saveLink(p.id, { token: l?.token || collab.newToken(), role: r, enabled: true });
          if (b.dataset.regen !== undefined) { if (!(await confirmDlg('Make a new link?', 'The current link stops working.', { ok: 'New link' }))) return; await collab.saveLink(p.id, { token: collab.newToken(), role: r, enabled: true }); }
          if (b.dataset.disable !== undefined) await collab.saveLink(p.id, { token: l.token, role: r, enabled: false });
          renderLink();
        } catch (err) { toast(friendly(err.message)); }
      };
      box.onchange = async e => { if (e.target.matches('[data-linkrole]') && l?.enabled) { try { await collab.saveLink(p.id, { token: l.token, role: e.target.value, enabled: true }); renderLink(); } catch (err) { toast(friendly(err.message)); } } };
    };
    renderLink();
    // ---- visibility
    const pub = $('[data-public]', root);
    collab.visibility(p.id).then(v => { pub.checked = v === 'public'; }).catch(() => { pub.disabled = true; });
    pub.onchange = async () => { try { if (!(await ensureCloud())) { pub.checked = !pub.checked; return; } await collab.setVisibility(p.id, pub.checked ? 'public' : 'private'); toast(pub.checked ? 'Shown on your profile' : 'Hidden from your profile'); } catch (e) { pub.checked = !pub.checked; toast(friendly(e.message)); } };
    // ---- email (1.3) invitations
    $('[data-f]', root).onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      try {
        if (f.email.value.trim().toLowerCase() === (user.email || '').toLowerCase()) return toast("That's your own email");
        if (!(await ensureCloud())) return;
        await shares.invite(p.id, f.email.value, f.role.value); f.reset(); toast('Invitation created'); loadEmail(); loadPending();
      } catch (err) { prog.hidden = true; toast(/duplicate|unique/i.test(err.message) ? 'Already invited' : friendly(err.message)); }
    };
  }
  const loadEmail = async () => {
    const box = $('[data-list]', root); if (!box) return;
    try { const l = (await shares.forProject(p.id)).filter(r => r.invitee_email); box.innerHTML = l.map(r => `<div class="vrow card"><div><b>${esc(r.invitee_email)}</b><small class="muted">${esc(ROLE_LABEL[r.role] || r.role)} · ${esc(r.status)}</small></div><button class="icon-btn sm danger" data-rv="${r.id}" aria-label="Remove">${icon('trash')}</button></div>`).join(''); }
    catch (e) { box.innerHTML = errBox(e); }
  };
  const loadPending = async () => {
    const box = $('[data-pending]', root); if (!box) return;
    try {
      const l = (await collab.sent(p.id)).filter(r => r.invitee);
      box.innerHTML = l.length ? l.map(r => `<div class="person mini">${avatar(r, 'sm')}<span class="person-meta"><b>${handleV(r)}</b><small class="muted">${esc(ROLE_LABEL[r.role])} · ${r.status === 'declined' ? 'declined' : 'waiting'} · ${relTime(r.created_at)}</small></span>
        <button class="btn ghost sm" data-resend="${r.invitee}" data-role="${r.role}">Resend</button><button class="btn ghost sm" data-cancel="${r.id}">Cancel</button></div>`).join('') : '<p class="muted small">None.</p>';
    } catch (e) { box.innerHTML = /1\.5 database/.test(friendly(e.message)) ? `<p class="small muted">${esc(friendly(e.message))}</p>` : errBox(e); }
  };
  const loadMembers = async () => {
    const box = $('[data-members]', root);
    if (!p.cloud?.owner && isOwner) { box.innerHTML = '<p class="muted small">Only you, until someone accepts an invitation.</p>'; return; }
    try {
      const l = await collab.members(p.id);
      box.innerHTML = l.map(m => `<div class="person mini" data-member="${m.user_id}">${avatar(m, 'sm')}<span class="person-meta"><b>${display(m)}${m.user_id === user.id ? ' (you)' : ''}</b><small class="muted">${handle(m)}</small></span>
        ${m.role === 'owner' ? '<span class="chip">Owner</span>' : isOwner ? `<select class="field sm" data-setrole="${m.user_id}">${INVITE_ROLES.map(r => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select><button class="icon-btn sm danger" data-remove="${m.user_id}" aria-label="Remove">${icon('trash')}</button>`
          : `<span class="chip">${ROLE_LABEL[m.role]}</span>${m.user_id === user.id ? '<button class="btn ghost sm danger" data-leave>Leave</button>' : ''}`}</div>`).join('') || '<p class="muted small">Only you.</p>';
    } catch (e) { box.innerHTML = errBox(e); }
  };
  loadMembers(); loadPending(); loadEmail();
  root.addEventListener('change', async e => {
    const r = e.target.closest('[data-setrole]'); if (!r) return;
    try { await collab.setRole(p.id, r.dataset.setrole, r.value); toast(`Role changed to ${ROLE_LABEL[r.value]}`); } catch (err) { toast(friendly(err.message)); loadMembers(); }
  });
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    try {
      if (d.unchip) { chosen.delete(d.unchip); renderChips(); }
      if (d.rv) { await shares.revoke(d.rv); loadEmail(); }
      if (d.cancel) { await collab.cancel(d.cancel); toast('Invitation cancelled'); loadPending(); }
      if (d.resend) { await collab.invite(p.id, d.resend, d.role, ''); toast('Invitation sent again'); loadPending(); }
      if (d.remove) { if (!(await confirmDlg('Remove collaborator?', 'They lose access to the cloud project. Copies already on their device stay there.', { ok: 'Remove', danger: true }))) return; await collab.remove(p.id, d.remove); toast('Removed'); loadMembers(); }
      if (d.leave !== undefined) { if (!(await confirmDlg('Leave this project?', 'You lose access to the cloud project. The copy on this device stays.', { ok: 'Leave', danger: true }))) return; await collab.leave(p.id); if (p.cloud) { p.cloud = null; await store.saveProject(p); } toast('You left the project'); s.close(); }
    } catch (err) { toast(friendly(err.message)); }
  });
  return s;
}

/** the cloud copy changed since this device loaded it: never silently overwrite */
export function conflictSheet(p) {
  const s = sheet(`<div class="dlg"><p>Someone (or another of your devices) saved “${esc(p.name)}” to the cloud after you opened it here. LumaLab doesn't merge edits live, so choose which copy wins:</p>
    <div class="plist"><button class="vrow card" data-use="cloud"><div><b>Get the cloud version</b><small class="muted">Your copy on this device is kept in Version history</small></div></button>
    <button class="vrow card" data-use="mine"><div><b>Overwrite the cloud with mine</b><small class="muted">Their changes are replaced (they can restore from their own device)</small></div></button>
    <button class="vrow card" data-use="copy"><div><b>Keep both</b><small class="muted">Save mine as a separate copy, then get the cloud version</small></div></button></div></div>`, { title: 'Cloud copy changed' });
  s.body.onclick = async e => {
    const b = e.target.closest('[data-use]'); if (!b) return; s.close();
    try {
      if (b.dataset.use === 'mine') { await cloudProjects.upload(p, null, { force: true }); await store.saveProject(p); toast('Cloud copy overwritten'); return; }
      if (b.dataset.use === 'copy') { const { uid } = await import('../model/project.js'); const c = { ...structuredClone(p), id: uid('prj'), name: p.name + ' (my copy)', cloud: null, created: Date.now() }; await store.saveProject(c); toast(`Saved “${c.name}”`); }
      await store.addVersion(p, 'before cloud download');
      const fresh = await cloudProjects.download(p.id); await openProject(fresh); go('studio'); toast('Cloud version opened');
    } catch (err) { toast(friendly(err.message)); }
  };
}

/** Save to cloud from the studio (with conflict detection) */
export async function syncProject(p) {
  try { if (app.dirty) await saveProject({ quiet: true }); await cloudProjects.upload(p); await store.saveProject(p); toast('Saved to the cloud'); }
  catch (e) { if (e.code === 'conflict') return conflictSheet(p); toast(friendly(e.message)); }
}

/* =============================== Project chat =============================== */
export async function chatSheet(p) {
  const user = await auth.user().catch(() => null); if (!user) return toast('Sign in to chat');
  const s = sheet(`<div class="chat"><p class="small muted" data-mode>Connecting…</p><div class="msgs" data-msgs><p class="muted small">Loading…</p></div>
    <form class="chat-in" data-f><input class="field" name="m" maxlength="2000" placeholder="Message the project members" autocomplete="off"><button class="btn primary">Send</button></form></div>`, { title: `Chat · ${p.name}`, full: true });
  let members = {};
  try { members = Object.fromEntries((await collab.members(p.id)).map(m => [m.user_id, m])); } catch { }
  let blocked = new Set();
  const load = async () => {
    const box = $('[data-msgs]', s.body); if (!box) return;
    try {
      const list = (await chat.list(p.id)).filter(m => !blocked.has(m.user_id));
      box.innerHTML = list.length ? list.map(m => { const a = members[m.user_id] || {}; const mine = m.user_id === user.id; return `<div class="msg ${mine ? 'mine' : ''}">${mine ? '' : avatar(a, 'sm')}<div class="bubble"><small class="muted">${mine ? 'You' : handleV(a)} · ${relTime(m.created_at)}</small><p>${esc(m.body)}</p></div>${mine || p.cloud?.role === 'owner' ? `<button class="icon-btn sm" data-delm="${m.id}" aria-label="Delete message">${icon('x')}</button>` : ''}</div>`; }).join('') : '<p class="muted small pad">No messages yet. Only members of this project can read them.</p>';
      box.scrollTop = box.scrollHeight; chatRead.set(p.id); app.emit('chatread');
    } catch (e) { box.innerHTML = errBox(e); }
  };
  const w = await watch({ table: 'project_messages', filter: `project_id=eq.${p.id}`, onEvent: load, pollMs: 15000, onMode: m => { const x = $('[data-mode]', s.body); if (x) x.textContent = m === 'live' ? '● Live' : 'New messages are checked every 15 s'; } }).catch(() => null);
  const prevClose = s.close; s.close = () => { w?.stop(); prevClose(); };
  $('.sheet-close', s.el).onclick = s.close; $('.sheet-backdrop', s.el).onclick = s.close;
  $('[data-f]', s.body).onsubmit = async e => { e.preventDefault(); const f = e.target, v = f.m.value.trim(); if (!v) return; f.m.value = ''; try { await chat.send(p.id, v); load(); } catch (err) { f.m.value = v; toast(friendly(err.message)); } };
  s.body.addEventListener('click', async e => { const b = e.target.closest('[data-delm]'); if (!b) return; try { await chat.remove(b.dataset.delm); load(); } catch (err) { toast(friendly(err.message)); } });
  load();
}

/* =============================== Invite link: #/join/<token> =============================== */
export async function mountJoin(el, token) {
  el.innerHTML = `<div class="join" data-body><p class="muted pad">Loading…</p></div>`;
  const body = $('[data-body]', el);
  sessionStorage.setItem('lumalab.pendingJoin', token);
  const u = await gate(body, 'Joining a project'); if (!u) return;
  try {
    const info = await collab.linkInfo(token);
    if (!info) { sessionStorage.removeItem('lumalab.pendingJoin'); body.innerHTML = `<section class="card"><h2>Link not available</h2><p class="muted">This invite link was disabled or replaced by the owner.</p></section>`; return; }
    body.innerHTML = `<section class="card"><h2>Join “${esc(info.project_name)}”</h2><p>${info.owner_username ? `@${esc(info.owner_username)} shared this project. ` : ''}You'll join as <b>${ROLE_LABEL[info.role]}</b> — ${esc(ROLE_HELP[info.role])}.</p>
      <div class="row-end"><button class="btn ghost" data-no>Not now</button><button class="btn primary" data-yes>${info.already_member ? 'Open project' : 'Join project'}</button></div></section>`;
    $('[data-no]', body).onclick = () => { sessionStorage.removeItem('lumalab.pendingJoin'); go('home'); };
    $('[data-yes]', body).onclick = async () => { try { await collab.join(token); sessionStorage.removeItem('lumalab.pendingJoin'); const p = await cloudProjects.download(info.project_id); await openProject(p); go('studio'); toast(`Joined as ${ROLE_LABEL[p.cloud?.role] || 'collaborator'}`); } catch (e) { toast(friendly(e.message)); } };
  } catch (e) { body.innerHTML = `<section class="card">${errBox(e)}</section>`; }
}

/* =============================== Library tabs =============================== */
export async function renderSharedTab(box) {
  const u = await gate(box, 'Shared projects'); if (!u) return;
  try {
    const rows = await collab.shared();
    box.innerHTML = rows.length ? rows.map(r => `<button class="vrow card" data-open-cloud="${esc(r.id)}">${avatar({ username: r.owner_username }, 'sm')}<div><b>${esc(r.name)}</b><small class="muted">by @${esc(r.owner_username || '?')}${vbadge(r)} · ${ROLE_LABEL[r.role]} · ${fmtDate(Date.parse(r.updated_at))}</small></div>${icon('chevron')}</button>`).join('')
      : '<p class="muted pad">Nothing shared with you yet. When you accept an invitation, the project appears here.</p>';
    box.onclick = e => { const b = e.target.closest('[data-open-cloud]'); if (b) openCloudProject(b.dataset.openCloud); };
  } catch (e) { box.innerHTML = errBox(e); }
}
export async function renderInvitationsTab(box, onChange) {
  const u = await gate(box, 'Invitations'); if (!u) return;
  const load = async () => {
    try {
      let rows; try { rows = await collab.received(); } catch { rows = (await shares.mine()).map(r => ({ ...r, project_name: r.name })); }
      box.innerHTML = rows.length ? rows.map(r => `<div class="vrow card">${avatar({ username: r.inviter_username, display_name: r.inviter_display_name, avatar_url: r.inviter_avatar }, 'sm')}<div><b>${esc(r.project_name || r.name)}</b><small class="muted">${r.inviter_username ? `@${esc(r.inviter_username)}${vbadge(r)} · ` : ''}${ROLE_LABEL[r.role] || r.role} · ${relTime(r.created_at)}${r.message ? ` · “${esc(r.message)}”` : ''}</small></div>
        <button class="btn ghost sm" data-dec="${r.id}">Decline</button><button class="btn primary sm" data-acc="${r.id}" data-pid="${esc(r.project_id || '')}">Accept</button></div>`).join('') : '<p class="muted pad">No pending invitations.</p>';
    } catch (e) { box.innerHTML = errBox(e); }
  };
  box.onclick = async e => { const b = e.target.closest('[data-acc],[data-dec]'); if (!b) return; b.disabled = true; try { const res = await collab.respond(b.dataset.acc || b.dataset.dec, !!b.dataset.acc); if (res === 'already_answered') toast('You already answered this invitation'); else if (b.dataset.acc) acceptedToast(b.dataset.pid); else toast('Declined'); load(); updateBadge(); onChange?.(); } catch (err) { b.disabled = false; toast(friendly(err.message)); } };
  load();
}

/* =============================== Studio collaboration strip =============================== */
let presenceSub = null, chatWatch = null;
/** role badge, who's here (presence), chat + invite buttons, read-only mode for viewers. Only for cloud projects. */
export async function mountStudioCollab(root) {
  presenceSub?.stop(); presenceSub = null; chatWatch?.stop(); chatWatch = null;
  const p = app.project, bar = $('[data-collab]', root); if (!bar || !p?.cloud?.owner) return;
  const user = await auth.user().catch(() => null); if (!user || app.project !== p) return;
  setTrackAuthor(user.id);
  const role = p.cloud.owner === user.id ? 'owner' : p.cloud.role || 'viewer';
  applyRole(role, user.id);
  bar.innerHTML = `${role !== 'owner' ? `<span class="role-badge ${role}">${ROLE_LABEL[role]}</span>` : ''}<span class="here" data-here></span>
    <button class="icon-btn sm chat-btn" data-collab-act="chat" aria-label="Project chat">${icon('chat')}<i class="badge" data-chatcount hidden></i></button>
    <button class="icon-btn sm" data-collab-act="people" aria-label="Collaborators">${icon('users')}</button>
    ${can(role, 'save') ? `<button class="icon-btn sm" data-collab-act="sync" aria-label="Save to cloud" title="Save to cloud (warns if the cloud copy changed)">${icon('cloud')}</button>` : ''}`;
  bar.hidden = false;
  bar.onclick = e => { const b = e.target.closest('[data-collab-act]'); if (!b) return; const a = b.dataset.collabAct; if (a === 'chat') chatSheet(app.project); if (a === 'people') inviteSheet(app.project); if (a === 'sync') syncProject(app.project); };
  const myProf = (await profilesById([user.id]).catch(() => ({})))[user.id] || { id: user.id };
  presenceSub = await presence(p.id, { ...myProf, id: user.id }, list => {
    const box = $('[data-here]', root); if (!box) return;
    const others = list.filter(x => x.user_id !== user.id);
    box.innerHTML = others.slice(0, 4).map(x => avatar({ username: x.username, avatar_url: x.avatar_url }, 'sm')).join('') + (others.length > 4 ? `<small>+${others.length - 4}</small>` : '');
    box.title = others.length ? `Also here: ${others.map(x => '@' + (x.username || '?')).join(', ')} — changes sync when someone saves to the cloud (not live)` : '';
  }).catch(() => null);
  const countUnread = async () => {
    try { const read = chatRead.get(p.id); const list = await chat.list(p.id, 50); const n = list.filter(m => m.user_id !== user.id && Date.parse(m.created_at) > read).length; const b = $('[data-chatcount]', root); if (b) { b.hidden = !n; b.textContent = n; } } catch { }
  };
  countUnread(); app.addEventListener('chatread', countUnread);
  chatWatch = await watch({ table: 'project_messages', filter: `project_id=eq.${p.id}`, onEvent: countUnread, pollMs: 60000 }).catch(() => null);
}
export function unmountStudioCollab() { presenceSub?.stop(); presenceSub = null; chatWatch?.stop(); chatWatch = null; }

/** viewers can't edit; contributors only their own tracks (the server enforces the same on save) */
export function applyRole(role, userId) {
  app.readOnly = role === 'viewer';
  app.canEditTrack = t => canEditTrack(role, userId, t) || role === 'owner';
  app.canEditProject = can(role, 'editAll') || role === 'owner';
  document.querySelector('.studio')?.classList.toggle('read-only', app.readOnly);
}
export function usernameHint(raw) { return usernameError(raw); }
