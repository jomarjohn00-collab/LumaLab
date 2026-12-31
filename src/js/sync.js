// 1.8.2 background cloud sync. Every take and every edit is saved on the device first (IndexedDB) — nothing waits for
// the network. When you are signed in, the project is then uploaded in the background: a queue kept in localStorage
// (it survives closing the app), retried with back-off when it fails, paused while offline and resumed when the
// connection comes back, and drained right after you sign in. A cloud copy changed on another device is never
// overwritten automatically: the project waits as 'conflict' until you choose in Project actions → Save.
// The status shows as a dot on the studio's cloud button (html[data-sync]) and as text in Project actions.
import { app } from './state.js';
import { store } from './store/db.js';
import { loadQueue, saveQueue, enqueue, due, markDone, markFailed, markConflict, clearConflict, nextWake, syncState, SYNC_LABEL, needsUpload, autoSyncMode } from './model/sync-queue.js';

let queue = loadQueue(), syncing = null, signedIn = false, timer = 0, started = false, configured = null, conflictTold = new Set();
const listeners = new Set();
const online = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
const cloud = () => import('./cloud.js');

export const onSyncChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export function syncStatus(id = app.project?.id) { return syncState({ queue, id, online: online(), signedIn, syncing, configured: configured !== false }); }
export const syncLabel = (id = app.project?.id) => SYNC_LABEL[syncStatus(id)];
export const pendingCount = () => queue.length;

function emit() {
  const st = syncStatus();
  try { document.documentElement.dataset.sync = st; } catch { /* */ }
  for (const b of document.querySelectorAll?.('.st-cloud') || []) { b.dataset.sync = st; b.title = `Project actions — ${SYNC_LABEL[st]}`; }
  for (const fn of listeners) { try { fn(st); } catch (e) { console.warn(e); } }
}
const persist = () => { saveQueue(queue); emit(); };

function schedule(ms) {
  clearTimeout(timer);
  if (ms == null) return;
  timer = setTimeout(() => { run().catch(e => console.warn('sync', e)); }, Math.max(250, ms));
}

/** queue a project for upload (after a take, a save, sign-in). soon = within ~1.5 s, otherwise after edits settle (8 s) */
export async function queueSync(id, { soon = false } = {}) {
  if (!id) return;
  const { cloudConfigured } = await cloud(); configured = cloudConfigured; if (!cloudConfigured) return;
  if (app.settings?.cloudAutoSync === false) { const p = await store.getProject(id).catch(() => null); if (!p?.cloud) return; }
  queue = enqueue(queue, id, Date.now(), soon ? 1500 : 8000); persist();
  schedule(nextWake(queue));
}

/** 1.8.3: a project was just created — upload it right away when signed in (called by state.newProject) */
export async function syncNewProject(id) {
  if (!id) return false;
  const { cloudConfigured, auth } = await cloud(); configured = cloudConfigured; if (!cloudConfigured) return false;
  signedIn = !!(await auth.user().catch(() => null));
  const p = await store.getProject(id).catch(() => null);
  if (autoSyncMode(p, { signedIn, autoSync: app.settings?.cloudAutoSync }) !== 'soon') return false;
  await queueSync(id, { soon: true }); return true;
}

/** the user resolved a conflict (saved over the cloud copy or downloaded it): back to normal syncing */
export function resolvedConflict(id) { queue = markDone(clearConflict(queue, id), id); conflictTold.delete(id); persist(); }

/** upload whatever is due; one project at a time */
export async function run() {
  if (syncing) return;
  const { cloudConfigured, auth, projects } = await cloud(); configured = cloudConfigured;
  if (!cloudConfigured) return emit();
  const u = await auth.user().catch(() => null); signedIn = !!u;
  if (!u || !online()) { emit(); return; }
  for (const item of due(queue)) {
    const p = await store.getProject(item.id).catch(() => null);
    if (!p || p.cloud?.role === 'viewer') { queue = markDone(queue, item.id); continue; }
    syncing = item.id; emit();
    try {
      await projects.upload(p);                     // sets p.cloud = {owner, syncedAt, rev, role}
      await store.setCloudMeta(p.id, p.cloud);      // no 'updated' change, no recovery clean-up
      if (app.project?.id === p.id) app.project.cloud = p.cloud;
      queue = markDone(queue, item.id);
    } catch (e) {
      if (e?.code === 'conflict') {
        queue = markConflict(queue, item.id);
        if (!conflictTold.has(item.id)) { conflictTold.add(item.id); import('./ui/dom.js').then(m => m.toast(`“${p.name}” changed in the cloud on another device — open Project actions → Save to choose which copy to keep`, 6000)).catch(() => { }); }
      } else if (/sign in/i.test(e?.message || '')) { signedIn = false; break; }
      else queue = markFailed(queue, item.id, e?.message || e, Date.now(), Math.random());
    } finally { syncing = null; persist(); }
    if (!online()) break;
  }
  persist();
  schedule(nextWake(queue));
}

/** after sign-in (and at start when a session is stored): queue cloud projects edited since their last sync, run now */
export async function startSync() {
  const { cloudConfigured, auth } = await cloud(); configured = cloudConfigured; if (!cloudConfigured) return;
  signedIn = !!(await auth.user().catch(() => null));
  if (!started) {
    started = true;
    addEventListener?.('online', () => { emit(); run().catch(() => { }); });
    addEventListener?.('offline', emit);
    app.addEventListener?.('project', emit);
    addEventListener?.('lumalab:cloudsaved', e => { if (queue.some(x => x.id === e.detail && x.conflict)) resolvedConflict(e.detail); });
    document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'visible') run().catch(() => { }); });
    app.addEventListener?.('signedout', () => { signedIn = false; emit(); });
    // every autosave is queued: a cloud project after edits settle; 1.8.3: a NEW project joins the cloud at once (its
    // first save), not only after the first take
    app.addEventListener?.('saved', () => { const p = app.project, m = autoSyncMode(p, { signedIn, autoSync: app.settings?.cloudAutoSync }); if (m) queueSync(p.id, { soon: m === 'soon' }).catch(() => { }); });
  }
  if (signedIn) {
    try { for (const p of await store.listProjects()) if (needsUpload(p)) queue = enqueue(queue, p.id, Date.now(), 0); } catch (e) { console.warn('sync scan', e); }
    persist();
  } else emit();
  await run();
}
