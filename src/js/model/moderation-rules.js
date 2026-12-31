// 1.8.2 moderation — the pure part (unit-tested): ban kinds in plain words, appeal form rules, the install id and the
// coarse device fingerprint the app sends with register_device(). The rules themselves (who is banned, auto-bans,
// who may unban) live in the database: supabase/migrations/20261231180000_v182_moderation.sql.

export const BAN_KIND = {
  manual: 'An administrator banned this account.',
  spam: 'This account was banned automatically for spam — too many comments, messages, follows or reports in a short time.',
  reports: 'This account was banned automatically after several people reported it.',
  ban_evasion: 'This account was banned automatically because it was made on a device used by a banned account.',
  device: 'This device was used by a banned LumaLab account, so LumaLab is locked on it — clearing the app data or reinstalling does not change that.',
};
export const banKindText = k => BAN_KIND[k] || BAN_KIND.manual;

export const APPEAL_MIN = 10, APPEAL_MAX = 1000, CONTACT_MAX = 120;
/** null when the appeal can be sent, otherwise what to fix */
export function appealError(message, contact = '') {
  const m = String(message || '').trim();
  if (m.length < APPEAL_MIN) return `Tell us a little more (at least ${APPEAL_MIN} characters)`;
  if (m.length > APPEAL_MAX) return `Keep it under ${APPEAL_MAX} characters`;
  if (String(contact || '').trim().length > CONTACT_MAX) return `Contact is too long (max ${CONTACT_MAX})`;
  return null;
}

/** a random install id: 32 hex characters (crypto when available) */
export function newInstallId(rand = globalThis.crypto) {
  const b = new Uint8Array(16);
  if (rand?.getRandomValues) rand.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** the text the coarse fingerprint is made from — device type, never anything personal; many phones of one model share it */
export function fingerprintSource(env = {}) {
  return [env.ua || '', env.platform || '', env.lang || '', env.tz || '', `${env.sw || 0}x${env.sh || 0}@${env.dpr || 1}`, env.cores || 0, env.mem || 0, env.touch ? 't' : 'm'].join('|');
}
/** FNV-1a 64-bit as 16 hex chars (stable, no crypto needed) */
export function hash64(s) {
  let h = 0xcbf29ce484222325n; const P = 0x100000001b3n, M = (1n << 64n) - 1n;
  for (const ch of String(s)) { h ^= BigInt(ch.codePointAt(0)); h = (h * P) & M; }
  return h.toString(16).padStart(16, '0');
}

/** bell text for the 1.8.2 notification kinds (a = actor handle, already escaped) */
export function moderationNote(type, a, body, esc = s => s) {
  const [kind, reason] = String(body || '').split('|');
  switch (type) {
    case 'ban_appeal': return `<b>${a}</b> appealed their ban: “${esc(body || '')}”`;
    case 'auto_ban': return `<b>${a}</b> was banned automatically — ${esc(reason || kind || '')}`;
    case 'ban_flag': return `<b>${a}</b> may be a second account of a banned user (same device type) — not banned`;
    case 'ban_lifted': return `Your account is active again${body ? ` — ${esc(body)}` : ''}`;
    case 'ban_appeal_declined': return `Your ban appeal was declined${body ? ` — ${esc(body)}` : ''}`;
    default: return null;
  }
}
export const MODERATION_TYPES = ['ban_appeal', 'auto_ban', 'ban_flag', 'ban_lifted', 'ban_appeal_declined'];

/* ---- 1.8.3 device bans that survive clearing app data ---- */
/** salt of the hashed hardware id (Android: LumaAudioPlugin.DEVICE_SALT — keep both the same) */
export const DEVICE_SALT = 'lumalab.device.v1';
/** a hashed hardware id as the Android plugin returns it: SHA-256 → 64 lowercase hex characters */
export const isDeviceHash = h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
/** the arguments register_device() gets: the 1.8.2 pair, plus p_hw only when the phone gave a hardware id */
export function registerArgs(install, fingerprint, hw) {
  const a = { p_device: install, p_fingerprint: fingerprint ?? null };
  if (isDeviceHash(hw)) a.p_hw = hw;
  return a;
}
/** the database answered "no such function / argument" — the 1.8.3 migration has not been run yet */
export const missingFn = e => /function .* does not exist|could not find the function|schema cache|relation .* does not exist/i.test(e?.message || '');
/** what the ban screen shows for a device (signed out) vs an account */
export const banTitle = s => (s?.kind === 'device' ? 'This device is banned' : 'Your account is banned');
