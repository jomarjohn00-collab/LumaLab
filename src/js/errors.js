// 1.7.3 crash catcher: keeps the last uncaught errors / unhandled promise rejections (and console.error lines) in a small
// ring buffer, and offers — once per distinct error, never more than once a minute — to send them as a bug report.
// Nothing is sent unless the user taps "Report"; the log holds messages + stack lines only (no project data).
const MAX = 30;
export const errorLog = [];
let lastOffer = 0; const offered = new Set();
const clip = (s, n = 600) => String(s ?? '').slice(0, n);

export function recordError(kind, err, extra = '') {
  const msg = err?.message || (typeof err === 'string' ? err : (() => { try { return JSON.stringify(err); } catch { return String(err); } })());
  const e = { t: new Date().toISOString(), kind, msg: clip(msg, 400), stack: clip(err?.stack || extra, 900) };
  errorLog.push(e); if (errorLog.length > MAX) errorLog.shift();
  return e;
}
export const logText = () => errorLog.map(e => `[${e.t}] ${e.kind}: ${e.msg}${e.stack ? '\n  ' + e.stack.split('\n').slice(0, 6).join('\n  ') : ''}`).join('\n');

/** ignore noise that isn't a LumaLab bug (extensions, aborted fetches, resize observer loop) */
export const isNoise = m => /ResizeObserver loop|AbortError|Script error\.?$|extension:\/\/|Load failed|NetworkError when attempting|Failed to fetch dynamically imported module/i.test(String(m || ''));

function offer(e, { toast }) {
  if (typeof navigator !== 'undefined' && navigator.webdriver) return; // automated test browsers: log only
  const key = e.msg.slice(0, 120); if (offered.has(key) || Date.now() - lastOffer < 60000 || isNoise(e.msg)) return;
  offered.add(key); lastOffer = Date.now();
  showOffer(e, { toast });
}

/** the small "Something went wrong — Report" pill (bottom of the screen, disappears after 10 s) */
export function showOffer(e, { auto = true } = {}) {
  document.querySelector('.crash-pill')?.remove();
  const pill = document.createElement('div'); pill.className = 'crash-pill glass bug-hide'; pill.setAttribute('role', 'alert');
  pill.innerHTML = `<span>Something went wrong${e?.msg ? `: <i>${e.msg.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]).slice(0, 80)}</i>` : ''}</span><button class="btn sm primary" data-rep>Report</button><button class="icon-btn sm" data-x aria-label="Dismiss">✕</button>`;
  pill.onclick = async ev => {
    if (ev.target.closest('[data-x]')) return pill.remove();
    if (ev.target.closest('[data-rep]')) { pill.remove(); const m = await import('./ui/bugreport.js'); m.openBugReport({ message: `The app showed an error: ${e?.msg || ''}`, includeLog: true }); }
  };
  document.body.appendChild(pill);
  if (auto) setTimeout(() => pill.remove(), 10000);
  return pill;
}

export function installErrorCapture(opts = {}) {
  if (typeof window === 'undefined' || window.__lumalabErrors) return; window.__lumalabErrors = errorLog;
  window.addEventListener('error', ev => { if (!ev.error && !ev.message) return; const e = recordError('error', ev.error || ev.message, ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : ''); offer(e, opts); });
  window.addEventListener('unhandledrejection', ev => { const e = recordError('unhandledrejection', ev.reason); offer(e, opts); });
  const ce = console.error.bind(console);
  console.error = (...a) => { try { recordError('console.error', a.map(x => (x instanceof Error ? x.message : typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' '), a.find(x => x instanceof Error)?.stack || ''); } catch { /* */ } ce(...a); };
}

/** 1.8.4: a network failure ("TypeError: Failed to fetch") in plain words instead of the raw browser error */
export const isNetworkError = e => /Failed to fetch|NetworkError|Load failed|fetch failed|Network request failed|ERR_INTERNET|ERR_NAME_NOT_RESOLVED/i.test(String(e?.message || e || ''));
export const friendlyError = (e, what = 'LumaLab Cloud') => (isNetworkError(e) ? `Can't reach ${what} right now — check your internet connection, then tap Refresh.` : String(e?.message || e || 'Something went wrong'));
