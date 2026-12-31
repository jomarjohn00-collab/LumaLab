// 1.8.2 background cloud sync — the pure part (unit-tested): a persistent queue of project ids waiting to upload, with
// exponential back-off for failures, and the single status the studio shows on its cloud button.
// Nothing here touches the network or the DOM; src/js/sync.js drives it.

export const SYNC_KEY = 'lumalab.sync.queue';
export const MAX_BACKOFF_MS = 10 * 60 * 1000;

/** retry delay after `tries` failures: 2 s, 4 s, 8 s … capped at 10 min; `rand` (0..1) adds up to 20 % jitter */
export const backoffMs = (tries, rand = 0) => Math.round(Math.min(MAX_BACKOFF_MS, 2000 * Math.pow(2, Math.max(0, tries - 1))) * (1 + 0.2 * rand));

export function loadQueue(storage = globalThis.localStorage) {
  try { const q = JSON.parse(storage?.getItem(SYNC_KEY) || '[]'); return Array.isArray(q) ? q.filter(x => x && typeof x.id === 'string') : []; } catch { return []; }
}
export function saveQueue(q, storage = globalThis.localStorage) { try { storage?.setItem(SYNC_KEY, JSON.stringify(q)); } catch { /* storage full / private mode */ } }

/** add (or bring forward) a project; a conflict waits for the user, so a new edit does not retry it automatically */
export function enqueue(q, id, now = Date.now(), delayMs = 0) {
  if (!id) return q;
  const at = now + delayMs, cur = q.find(x => x.id === id);
  if (!cur) return [...q, { id, tries: 0, next: at, err: null, conflict: false, added: now }];
  return q.map(x => (x.id !== id ? x : x.conflict ? x : { ...x, next: Math.min(x.next, at), tries: x.err ? x.tries : 0 }));
}
export const due = (q, now = Date.now()) => q.filter(x => !x.conflict && x.next <= now).sort((a, b) => a.next - b.next);
export const markDone = (q, id) => q.filter(x => x.id !== id);
export function markFailed(q, id, err, now = Date.now(), rand = 0) {
  return q.map(x => (x.id !== id ? x : { ...x, tries: x.tries + 1, err: String(err || 'error').slice(0, 200), next: now + backoffMs(x.tries + 1, rand) }));
}
export const markConflict = (q, id, err = 'The cloud copy changed on another device') => q.map(x => (x.id !== id ? x : { ...x, conflict: true, err }));
/** the user chose what to do (Save to cloud / Download): the project leaves the conflict state */
export const clearConflict = (q, id) => q.map(x => (x.id !== id ? x : { ...x, conflict: false, err: null, tries: 0 }));
export const nextWake = (q, now = Date.now()) => { const n = q.filter(x => !x.conflict).map(x => x.next); return n.length ? Math.max(0, Math.min(...n) - now) : null; };

/**
 * One status for a project: 'local' (not signed in / no cloud), 'offline', 'syncing', 'conflict', 'error' (retrying),
 * 'pending' (waiting to upload) or 'synced'.
 */
export function syncState({ queue = [], id = null, online = true, signedIn = false, syncing = null, configured = true } = {}) {
  if (!configured || !signedIn) return 'local';
  const mine = id ? queue.filter(x => x.id === id) : queue;
  if (syncing && (!id || syncing === id)) return 'syncing';
  if (mine.some(x => x.conflict)) return 'conflict';
  if (!mine.length) return 'synced';
  if (!online) return 'offline';
  return mine.some(x => x.err) ? 'error' : 'pending';
}

export const SYNC_LABEL = {
  local: 'Saved on this device', synced: 'Saved on this device · synced to the cloud', pending: 'Saved on this device · cloud sync waiting',
  syncing: 'Saved on this device · syncing to the cloud…', offline: 'Saved on this device · offline — syncs when you are back online',
  error: 'Saved on this device · cloud sync failed — retrying', conflict: 'Saved on this device · the cloud copy changed elsewhere — open Save to choose',
};

/** which local projects need an upload after sign-in: cloud projects I may edit, changed since their last sync */
export function needsUpload(p) {
  if (!p?.cloud) return false;
  if (p.cloud.role === 'viewer') return false;
  return (p.updated || 0) > (p.cloud.syncedAt || 0) + 1000;
}

/**
 * 1.8.3: should a save of this project be uploaded? Cloud projects: yes unless you are a viewer. A NEW project (no cloud
 * copy yet) joins the cloud right away — when it is created or first saved — while you are signed in and "Back up new
 * projects" (settings.cloudAutoSync) is not switched off. Before 1.8.3 it waited for the first take.
 * Returns false | 'soon' (a new project: upload within ~1.5 s) | 'later' (an edit: after edits settle).
 */
export function autoSyncMode(p, { signedIn = false, autoSync = true } = {}) {
  if (!p?.id || !signedIn) return false;
  if (p.cloud) return p.cloud.role === 'viewer' ? false : 'later';
  return autoSync === false ? false : 'soon';
}
