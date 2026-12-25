// 1.7.0 bug reports: the parts that don't need the browser UI (shared by ui/bugreport.js and the unit tests).
// Delivery: FormSubmit (https://formsubmit.co) — free, no API key; the first report triggers a one-time activation
// e-mail to the inbox, after which reports arrive directly (multipart, screenshot as an attachment).
export const BUG_INBOX = 'jomarjohn00@gmail.com';
export const BUG_ENDPOINT = `https://formsubmit.co/ajax/${BUG_INBOX}`;
export const infoText = info => Object.entries(info).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('\n');

/** the multipart body FormSubmit receives (exported for tests) */
export function buildReport({ message, email, info, shot }) {
  const fd = new FormData();
  fd.append('_subject', `LumaLab bug report — ${info.app_version} · ${info.platform}`);
  fd.append('_template', 'table');
  fd.append('_captcha', 'false');
  fd.append('message', message);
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

