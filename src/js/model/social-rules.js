// Social / collaboration rules shared by the UI and mirrored in supabase/migrations/*_v150_social.sql (pure, unit-tested).
// The database is the authority (RLS + security-definer functions); these functions only make the UI honest and fast.

export const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
export const RESERVED = ['admin', 'administrator', 'lumalab', 'luma', 'support', 'help', 'root', 'system', 'moderator', 'staff', 'official', 'null', 'undefined', 'me', 'settings', 'u', 'join'];

/** normalise what the user typed: trims, strips a leading @, lower-cases */
export const normalizeUsername = s => String(s ?? '').trim().replace(/^@+/, '').toLowerCase();

/** returns '' when valid, otherwise a short message */
export function usernameError(raw) {
  const u = normalizeUsername(raw);
  if (!u) return 'Choose a username';
  if (u.length < 3) return 'At least 3 characters';
  if (u.length > 20) return 'At most 20 characters';
  if (!USERNAME_RE.test(u)) return 'Only a–z, 0–9, _ and .';
  if (/^[._]|[._]$/.test(u)) return "Can't start or end with . or _";
  if (/\.\./.test(u)) return "Can't contain ..";
  if (RESERVED.includes(u)) return 'That username is reserved';
  return '';
}
export const isValidUsername = raw => !usernameError(raw);

export const ROLES = ['owner', 'editor', 'contributor', 'viewer'];
export const INVITE_ROLES = ['editor', 'contributor', 'viewer'];
export const ROLE_LABEL = { owner: 'Owner', editor: 'Editor', contributor: 'Contributor', viewer: 'Viewer' };
export const ROLE_HELP = {
  owner: 'Full control: invite, change roles, delete',
  editor: 'Edit everything and save to the cloud',
  contributor: 'Add tracks and edit only their own tracks',
  viewer: 'Listen and open a copy — read-only',
};

/** what a role may do (UI); the server enforces the same in RLS / triggers */
export function can(role, action) {
  const r = ROLES.includes(role) ? role : null;
  if (!r) return false;
  switch (action) {
    case 'read': case 'chat': return true;
    case 'edit': case 'save': return r === 'owner' || r === 'editor' || r === 'contributor';
    case 'editAll': case 'editProjectSettings': case 'editMaster': return r === 'owner' || r === 'editor';
    case 'addTrack': return r !== 'viewer';
    case 'invite': case 'changeRole': case 'removeMember': case 'manageLink': case 'delete': case 'setVisibility': return r === 'owner';
    case 'leave': return r !== 'owner';
    default: return false;
  }
}

/** may `role` held by `uid` edit this track? (contributors: only tracks they created) */
export function canEditTrack(role, uid, trackObj) {
  if (can(role, 'editAll')) return true;
  if (role !== 'contributor') return false;
  return !!uid && trackObj?.createdBy === uid;
}

/** who-can-invite-me check mirrored from the database function can_invite_user() */
export function inviteAllowed({ policy = 'everyone', targetFollowsInviter = false, blocked = false } = {}) {
  if (blocked) return false;
  if (policy === 'nobody') return false;
  if (policy === 'following') return !!targetFollowsInviter;
  return true;
}

/** may the viewer see a profile's full details/projects? (mirrors profile_visible_to()) */
export function profileVisible({ visibility = 'public', isSelf = false, viewerFollows = false, blocked = false } = {}) {
  if (isSelf) return true;
  if (blocked) return false;
  if (visibility === 'private') return false;
  if (visibility === 'followers') return !!viewerFollows;
  return true;
}

export const INVITE_MESSAGE_MAX = 250;
export const messageCounter = s => `${String(s ?? '').length}/${INVITE_MESSAGE_MAX}`;
export const clampMessage = s => String(s ?? '').slice(0, INVITE_MESSAGE_MAX);

/** recent searches (most recent first, unique case-insensitively, capped) */
export function pushRecent(list, q, max = 8) {
  const v = String(q ?? '').trim(); if (!v) return [...(list || [])].slice(0, max);
  return [v, ...(list || []).filter(x => x.toLowerCase() !== v.toLowerCase())].slice(0, max);
}

/**
 * cloud conflict: did someone else save the cloud copy since this device last loaded/saved it?
 * localRev = the exact updated_at this device last saw (ISO string), or a legacy 1.3 "syncedAt" ms number, or null.
 */
export function cloudConflict(localRev, remoteUpdatedAt) {
  if (!remoteUpdatedAt) return false;                 // nothing in the cloud yet
  const remote = Date.parse(remoteUpdatedAt); if (!Number.isFinite(remote)) return false;
  if (localRev == null) return true;                  // never synced here but a cloud copy exists
  if (typeof localRev === 'number') return remote - localRev > 1000; // 1.3 metadata: only a newer cloud copy counts
  const local = Date.parse(localRev);
  return Number.isFinite(local) ? Math.abs(remote - local) > 1 : true;
}

/** a Supabase auth token stored by supabase-js in localStorage still usable (access valid or refreshable)? */
export function storedSessionUsable(raw, nowSec = Date.now() / 1000) {
  let s; try { s = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return false; }
  s = s?.currentSession || s; // older supabase-js shape
  if (!s || !s.access_token) return false;
  if (s.refresh_token) return true;                   // supabase-js refreshes it on load
  return Number(s.expires_at || 0) > nowSec + 30;
}

/** parse in-app hash routes: #/u/<username>, #/join/<token>, #/p/<projectId>; else a plain view name */
export function parseRoute(hash) {
  const h = String(hash || '').replace(/^#/, '');
  let m = /^\/?u\/([A-Za-z0-9_.]{1,40})\/?$/.exec(h); if (m) return { view: 'profile', username: m[1].toLowerCase() };
  m = /^\/?join\/([A-Za-z0-9_-]{8,80})\/?$/.exec(h); if (m) return { view: 'join', token: m[1] };
  m = /^\/?fx\/c\/(LL[01]\.[A-Za-z0-9_-]{8,24000})\/?$/.exec(h); if (m) return { view: 'home', fxCode: m[1] }; // 1.8.5 shared FX preset code
  m = /^\/?fx\/([A-Za-z0-9_-]{8,40})\/?$/.exec(h); if (m) return { view: 'home', fxId: m[1] }; // 1.8.5 shared FX preset link
  m = /^\/?p\/([A-Za-z0-9_-]{1,80})\/?$/.exec(h); if (m) return { view: 'studio', projectId: m[1] };
  return { view: h.replace(/^\//, '') || 'home' };
}
export const profilePath = username => `#/u/${normalizeUsername(username)}`;

/** time label for notifications/chat */
export function relTime(ts, now = Date.now()) {
  const d = Math.max(0, (now - (typeof ts === 'number' ? ts : Date.parse(ts))) / 1000);
  if (d < 45) return 'now';
  if (d < 3600) return `${Math.round(d / 60)}m`;
  if (d < 86400) return `${Math.round(d / 3600)}h`;
  if (d < 7 * 86400) return `${Math.round(d / 86400)}d`;
  return new Date(now - d * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
