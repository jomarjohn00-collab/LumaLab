// 1.8.2 moderation — data layer. After every sign-in (and at start with a stored session) the app registers this
// install with register_device(); the database links the account to the install, bans a new account made on an install
// a banned account used, and answers with the ban status. A banned account sees the ban screen with the appeal form.
// Admin tools (appeal queue, ban list, ban / unban) are security-definer RPCs that refuse anyone who is not an admin.
// Everything degrades quietly when the 1.8.2 migration has not been run yet (nobody is treated as banned).
import { client, auth, cloudConfigured } from './cloud.js';
import { newInstallId, fingerprintSource, hash64 } from './model/moderation-rules.js';

const INSTALL_KEY = 'lumalab.install';
const missing = e => /function .* does not exist|could not find the function|schema cache|relation .* does not exist/i.test(e?.message || '');
const ok = ({ data, error }) => { if (error) { const e = new Error(error.message || String(error)); e.code = error.code; throw e; } return data; };

/** the install id: made once, kept in localStorage (and a cookie as a second copy) */
export function installId() {
  let id = null;
  try { id = localStorage.getItem(INSTALL_KEY); } catch { /* */ }
  if (!id) { try { id = /(?:^|; )ll_inst=([0-9a-f]{32})/.exec(document.cookie)?.[1] || null; } catch { /* */ } }
  if (!id || !/^[0-9a-f]{32}$/.test(id)) id = newInstallId();
  try { localStorage.setItem(INSTALL_KEY, id); } catch { /* */ }
  try { document.cookie = `ll_inst=${id}; max-age=${5 * 365 * 86400}; path=/; samesite=lax`; } catch { /* */ }
  return id;
}
export function deviceFingerprint() {
  const n = globalThis.navigator || {}, s = globalThis.screen || {};
  let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* */ }
  return hash64(fingerprintSource({ ua: n.userAgent, platform: n.platform, lang: n.language, tz, sw: s.width, sh: s.height, dpr: globalThis.devicePixelRatio, cores: n.hardwareConcurrency, mem: n.deviceMemory, touch: (n.maxTouchPoints || 0) > 0 }));
}

let last = null;
export const lastStatus = () => last;

/** register this install for the signed-in account; returns {banned, kind, reason, since, appeal} (banned: false on errors) */
export async function checkIn() {
  if (!cloudConfigured) return (last = { banned: false });
  const u = await auth.user().catch(() => null); if (!u) return (last = { banned: false });
  const c = await client();
  try { last = ok(await c.rpc('register_device', { p_device: installId(), p_fingerprint: deviceFingerprint() })) || { banned: false }; }
  catch (e) { if (!missing(e)) console.warn('register_device', e.message); try { last = ok(await c.rpc('my_ban_status')) || { banned: false }; } catch { last = { banned: false }; } }
  return last;
}
export async function status() { const c = await client(); try { return (last = ok(await c.rpc('my_ban_status')) || { banned: false }); } catch (e) { if (missing(e)) return { banned: false }; throw e; } }
export async function appeal(message, contact) { return ok(await (await client()).rpc('submit_ban_appeal', { p_message: message, p_contact: contact || null })); }

/* ---- admin ---- */
export async function isAdmin() { try { const r = ok(await (await client()).rpc('my_privileges')); return !!(r?.admin || r?.owner); } catch { return false; } }
export async function reviewAppeal(id, accept, note) { return ok(await (await client()).rpc('review_ban_appeal', { p_id: id, p_accept: !!accept, p_note: note || null })); }
export async function banUser(userId, reason) { return ok(await (await client()).rpc('ban_user', { p_user: userId, p_reason: reason || null })); }
export async function unbanUser(userId, note) { return ok(await (await client()).rpc('unban_user', { p_user: userId, p_note: note || null })); }
export async function banList(active = true) { return ok(await (await client()).rpc('ban_list', { p_active: !!active })) || []; }
export async function appealQueue(st = 'pending') { return ok(await (await client()).rpc('ban_appeal_queue', { p_status: st })) || []; }

/** sign-in / start-up hook: check in and show the ban screen when this account is banned */
export async function enforce() {
  const s = await checkIn().catch(() => ({ banned: false }));
  if (s?.banned) { const m = await import('./ui/banscreen.js'); m.showBanScreen(s); }
  else { try { (await import('./ui/banscreen.js')).hideBanScreen(); } catch { /* */ } }
  return s;
}
