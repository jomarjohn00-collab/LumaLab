// 1.7.0 bug reports: the parts that don't need the browser UI (shared by ui/bugreport.js and the unit tests).
// Delivery: FormSubmit (https://formsubmit.co) — free, no API key; the first report triggers a one-time activation
// e-mail to the inbox, after which reports arrive directly (multipart, screenshot as an attachment).
// 1.8.0: reports go to the bug-report team inbox, with the founder in CC (FormSubmit needs ONE activation click in the
// team inbox before mail arrives)
export const BUG_INBOX = 'lumalabb1@gmail.com';
export const BUG_CC = 'jomarjohn00@gmail.com';
export const BUG_ENDPOINT = `https://formsubmit.co/ajax/${BUG_INBOX}`;
export const infoText = info => Object.entries(info).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('\n');

/** the multipart body FormSubmit receives (exported for tests) */
export function buildReport({ message, email, info, shot, steps = '', log = '' }) {
  const fd = new FormData();
  fd.append('_subject', `LumaLab bug report — ${info.app_version} · ${info.platform}`);
  fd.append('_template', 'table');
  fd.append('_captcha', 'false');
  fd.append('_cc', BUG_CC);
  fd.append('message', message);
  if (steps) fd.append('steps_to_reproduce', String(steps).slice(0, 2000));
  if (log) fd.append('error_log', String(log).slice(0, 6000));
  if (email) { fd.append('email', email); fd.append('_replyto', email); }
  for (const [k, v] of Object.entries(info)) fd.append(k, String(v));
  if (shot) fd.append('attachment', new File([shot], `lumalab-screenshot.${shot.type === 'image/png' ? 'png' : 'jpg'}`, { type: shot.type || 'image/jpeg' }));
  return fd;
}

/** POST to FormSubmit. Resolves { ok, activation, message } */
export async function sendReport(fd, { fetchImpl = fetch, timeoutMs = 25000 } = {}) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(BUG_ENDPOINT, { method: 'POST', body: fd, headers: { Accept: 'application/json' }, signal: ac.signal });
    let j = {}; try { j = await r.json(); } catch { /* not json */ }
    const ok = r.ok && String(j.success) === 'true';
    return { ok, activation: /activat/i.test(j.message || ''), message: j.message || (r.ok ? '' : `HTTP ${r.status}`) };
  } catch (e) { return { ok: false, activation: false, message: e?.name === 'AbortError' ? 'timed out' : (e?.message || 'network error') }; }
  finally { clearTimeout(t); }
}


/** 1.7.3: the row stored in Supabase public.bug_reports (nothing secret: no tokens, no audio) */
export function reportRow({ message, email, info, steps = '', log = '', hasShot = false, delivered = false }) {
  const t = (v, n) => (v == null ? null : String(v).slice(0, n));
  return { message: t(message, 4000), steps: t(steps, 2000) || null, error_log: t(log, 6000) || null, contact_email: t(email, 120) || null,
    app_version: t(info.app_version, 60), platform: t(info.platform, 120), device: t(info.device, 200), info, has_screenshot: !!hasShot, emailed: !!delivered };
}

/** mailto: fallback URL (opened when FormSubmit and the native e-mail intent are unavailable) */
export const mailtoUrl = (subject, text) => `mailto:${BUG_INBOX}?cc=${encodeURIComponent(BUG_CC)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(String(text).slice(0, 1800))}`;
