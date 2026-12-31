// 1.7.0 Settings → Report a bug: a description, an optional screenshot (pick an image and/or capture the app screen)
// and automatic app/device details, delivered straight to the LumaLab inbox through FormSubmit (free, no API key, no
// mail app needed). If that fails (offline, or the inbox hasn't confirmed FormSubmit's one-time activation e-mail yet)
// the report opens in the phone's e-mail app (Android: e-mail intent with the screenshot attached; web: share sheet /
// mailto) so nothing is lost. Nothing secret is sent: no tokens, no project audio, no e-mail unless the user types one.
import { $, esc, icon, sheet, toast } from './dom.js';
import { app } from '../state.js';
import { VERSION } from '../theme.js';
import { engine } from '../audio/engine.js';
import { isNative, LumaAudio, shareOrDownload } from '../audio/native.js';
import { BUG_INBOX, BUG_CC, BUG_ENDPOINT, infoText, buildReport, sendReport, reportRow, mailtoUrl } from '../model/bugreport-core.js';
import { logText, errorLog } from '../errors.js';
export { BUG_INBOX, BUG_ENDPOINT, infoText, buildReport, sendReport, reportRow };

/** 1.7.3: keep a copy in Supabase (public.bug_reports, insert-only for app users) when the cloud is configured */
export async function storeReport(row) {
  try {
    const c = await import('../cloud.js'); if (!c.cloudConfigured) return { ok: false, reason: 'local' };
    const sb = await c.client(); let uid = null; try { uid = (await c.auth.user())?.id || null; } catch { /* signed out */ }
    const r = await sb.from('bug_reports').insert({ ...row, user_id: uid });
    if (r.error) return { ok: false, reason: /relation .*bug_reports|does not exist|schema cache/i.test(r.error.message || '') ? 'missing-table' : r.error.message };
    return { ok: true };
  } catch (e) { return { ok: false, reason: e?.message || 'error' }; }
}
const MAX_SHOT = 4 * 1024 * 1024;

/** app + device details attached to every report (no personal data) */
export function deviceInfo() {
  const n = navigator, c = engine?.ctx, ua = n.userAgent || '';
  const android = /Android\s([\d.]+)/.exec(ua)?.[1], model = /Android[^;]*;\s*([^;)]+?)(?:\sBuild|\))/.exec(ua)?.[1];
  return {
    app_version: `LumaLab ${VERSION}`,
    platform: isNative() ? `Android app${android ? ' · Android ' + android : ''}` : `Web${android ? ' · Android ' + android : ''}`,
    device: model ? model.trim() : (n.userAgentData?.platform || n.platform || 'unknown'),
    browser: ua.slice(0, 300),
    screen: `${screen.width}×${screen.height} @${(devicePixelRatio || 1).toFixed(2)} · viewport ${innerWidth}×${innerHeight}`,
    language: n.language || '',
    memory_cores: `${n.deviceMemory ? n.deviceMemory + ' GB' : '? GB'} · ${n.hardwareConcurrency || '?'} cores`,
    audio: c ? `${c.sampleRate} Hz · state ${c.state} · base ${Math.round((c.baseLatency || 0) * 1000)} ms · output ${Math.round((c.outputLatency || 0) * 1000)} ms` : 'engine not started',
    screen_in_app: app.view || '',
    project: app.project ? `${app.project.tracks.length} tracks · ${app.project.clips.length} clips · ${app.project.bpm} BPM` : 'no project open',
    time: new Date().toISOString(),
  };
}
const blobToB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(b); });
const b64ToBlob = (b64, type) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Blob([u], { type }); };

/** shrink a picked screenshot to ≤1600 px JPEG so it uploads quickly on mobile data */
export async function shrinkImage(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close?.();
    return await new Promise(r => cv.toBlob(b => r(b || file), 'image/jpeg', 0.85));
  } catch { return file; }
}

/**
 * Capture what the app shows right now. Android: the native WebView is drawn into a bitmap (LumaAudio.captureScreen).
 * Web: the page is re-drawn from its DOM (canvases such as waveforms are copied as pictures) through an SVG
 * foreignObject — no permission prompt, nothing leaves the device until you press Send.
 */
export async function captureScreen() {
  const p = LumaAudio();
  if (p?.captureScreen) { try { const r = await p.captureScreen(); if (r?.data) return b64ToBlob(r.data, r.mime || 'image/jpeg'); } catch { /* fall back to DOM capture */ } }
  return captureDom();
}
export async function captureDom(root = document.documentElement) {
  const W = innerWidth, H = innerHeight;
  let css = '';
  for (const ss of document.styleSheets) { try { for (const r of ss.cssRules) css += r.cssText + '\n'; } catch { /* cross-origin sheet */ } }
  css = css.replace(/:root/g, 'html');
  const src = [root, ...root.querySelectorAll('*')], clone = root.cloneNode(true), dst = [clone, ...clone.querySelectorAll('*')];
  const swaps = [];
  src.forEach((el, i) => {
    const d = dst[i]; if (!d) return;
    if (el.scrollTop || el.scrollLeft) [...d.children].forEach(ch => { ch.style.translate = `${-el.scrollLeft}px ${-el.scrollTop}px`; });
    if (el.tagName === 'CANVAS') { try { const img = document.createElement('img'); img.src = el.toDataURL('image/png'); img.className = el.className; img.setAttribute('style', (el.getAttribute('style') || '') + `;width:${el.clientWidth}px;height:${el.clientHeight}px`); swaps.push([d, img]); } catch { swaps.push([d, null]); } }
    else if (el.tagName === 'IMG' && !/^data:/.test(el.currentSrc || el.src || '')) swaps.push([d, null]);
    else if (el.tagName === 'INPUT' && el.type !== 'file') d.setAttribute('value', el.value);
    else if (el.tagName === 'TEXTAREA') d.textContent = el.value;
    else if (el.tagName === 'SELECT') [...d.options].forEach((o, j) => o.toggleAttribute('selected', j === el.selectedIndex));
    if (el.matches?.('.bug-hide, #toast, script, link, noscript, iframe, video, audio')) swaps.push([d, null]);
  });
  for (const [d, n] of swaps) { if (n) d.replaceWith(n); else d.remove(); }
  const head = clone.querySelector('head') || clone.insertBefore(document.createElement('head'), clone.firstChild);
  const st = document.createElement('style'); st.textContent = css; head.appendChild(st);
  clone.setAttribute('style', `${root.getAttribute('style') || ''};width:${W}px;height:${H}px;overflow:hidden;background:#000`);
  const xml = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="100%" height="100%">${xml}</foreignObject></svg>`;
  const img = new Image(); img.decoding = 'sync';
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('This browser could not draw the screen')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
  const k = Math.min(2, devicePixelRatio || 1), cv = document.createElement('canvas'); cv.width = Math.round(W * k); cv.height = Math.round(H * k);
  const g = cv.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); g.scale(k, k); g.drawImage(img, 0, 0);
  const blob = await new Promise(r => { try { cv.toBlob(b => r(b), 'image/jpeg', 0.85); } catch { r(null); } });
  if (!blob) throw new Error('Screen capture is not available here — add a screenshot image instead');
  return blob;
}

/** e-mail fallback: Android e-mail intent with the screenshot attached; web: share sheet with the file, else mailto */
export async function emailFallback({ subject, text, shot }) {
  const p = LumaAudio();
  if (p?.emailReport) { try { await p.emailReport({ to: BUG_INBOX, cc: BUG_CC, subject, text, image: shot ? await blobToB64(shot) : '' }); return 'email'; } catch { /* try share */ } }
  if (shot && isNative()) { try { await shareOrDownload(shot, 'lumalab-screenshot.jpg', { preferShare: true }); } catch { /* */ } }
  if (!isNative() && shot) {
    const file = new File([shot], 'lumalab-screenshot.jpg', { type: shot.type || 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: subject, text: `To: ${BUG_INBOX}\nCc: ${BUG_CC}\n\n${text}` }); return 'share'; } catch (e) { if (e?.name === 'AbortError') return 'cancelled'; } }
  }
  location.href = /* mailto: */ mailtoUrl(subject, text + (shot ? '\n\n(Attach the screenshot you saved.)' : ''));
  return 'mailto';
}

export function openBugReport({ message = '', includeLog = false } = {}) {
  let shot = null, shotUrl = '';
  const log = logText();
  const info = deviceInfo();
  const s = sheet(`<form class="dlg bugform" novalidate>
      <p class="small muted">Tell us what went wrong. Your report goes straight to the LumaLab team with the app version and device details below — your projects and audio are not sent.</p>
      <label class="ctl"><span>What happened? <small class="muted" data-cnt>0/4000</small></span><textarea class="field" name="message" rows="4" maxlength="4000" placeholder="What went wrong? What did you expect instead?" required>${esc(message)}</textarea></label>
      <label class="ctl"><span>Steps to reproduce <small class="muted">(optional)</small></span><textarea class="field" name="steps" rows="3" maxlength="2000" placeholder="1. Open the studio&#10;2. Tap Record&#10;3. …"></textarea></label>
      <label class="ctl"><span>Your e-mail <small class="muted">(optional — only if you want a reply)</small></span><input class="field" type="email" name="email" maxlength="120" autocomplete="email" placeholder="you@example.com"></label>
      <div class="ctl"><span>Screenshot <small class="muted">(optional)</small></span>
        <div class="row-gap"><button type="button" class="btn sm" data-pick>${icon('upload')} Add image</button><button type="button" class="btn sm" data-capture>${icon('eye')} Capture app screen</button></div>
        <div class="bug-shot" data-shot hidden><img alt="Screenshot preview"><button type="button" class="icon-btn sm" data-noshot aria-label="Remove screenshot">${icon('x')}</button></div></div>
      <label class="switch"><input type="checkbox" role="switch" name="withlog" ${includeLog || errorLog.length ? 'checked' : ''} ${log ? '' : 'disabled'}><span></span>Include the error log${log ? ` (${errorLog.length} recent error${errorLog.length === 1 ? '' : 's'})` : ' (no errors recorded)'}</label>
      ${log ? `<details class="bug-info"><summary class="small">Error log</summary><pre class="small mono">${esc(log.slice(-3000))}</pre></details>` : ''}
      <details class="bug-info"><summary class="small">Included automatically</summary><pre class="small mono">${esc(infoText(info))}</pre></details>
      <div class="row-end"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-send>${icon('share')} Send report</button></div>
      <div class="bug-fallback" data-fb hidden></div>
    </form>`, { title: 'Report a bug', cls: 'bug-sheet' });
  s.el.classList.add('bug-hide');
  const f = $('form', s.body), ta = f.message;
  ta.oninput = () => { $('[data-cnt]', f).textContent = `${ta.value.length}/4000`; };
  const setShot = b => {
    if (shotUrl) URL.revokeObjectURL(shotUrl);
    shot = b; shotUrl = b ? URL.createObjectURL(b) : '';
    const box = $('[data-shot]', f); box.hidden = !b; if (b) $('img', box).src = shotUrl;
  };
  const subjectOf = () => `LumaLab bug report — ${info.app_version} · ${info.platform}`;
  const withLog = () => (f.withlog?.checked ? log : '');
  const bodyOf = () => `${ta.value.trim()}${f.steps.value.trim() ? `\n\nSteps:\n${f.steps.value.trim()}` : ''}\n\n— ${infoText(deviceInfo())}${withLog() ? `\n\nError log:\n${withLog().slice(-1500)}` : ''}`;
  f.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cancel !== undefined) return s.close();
    if (b.dataset.noshot !== undefined) return setShot(null);
    if (b.dataset.pick !== undefined) {
      const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', hidden: true }); document.body.appendChild(inp);
      inp.onchange = async () => { const file = inp.files[0]; inp.remove(); if (!file) return; if (!/^image\//.test(file.type || 'image/')) return toast('Pick an image'); const small = await shrinkImage(file); if (small.size > MAX_SHOT) return toast('That image is too large (max 4 MB)'); setShot(small); };
      inp.click(); return;
    }
    if (b.dataset.capture !== undefined) return captureFlow();
    if (b.dataset.email !== undefined) { await emailFallback({ subject: subjectOf(), text: bodyOf(), shot }); return; }
    if (b.dataset.copy !== undefined) { try { await navigator.clipboard.writeText(`To: ${BUG_INBOX}\nSubject: ${subjectOf()}\n\n${bodyOf()}`); toast('Report copied'); } catch { toast('Could not copy'); } }
  };
  // capture: hide the form, let the user go to the screen with the problem, then capture
  const captureFlow = () => {
    s.el.style.visibility = 'hidden';
    const pill = document.createElement('div'); pill.className = 'bug-pill glass bug-hide';
    let n = 5, timer = 0;
    const done = async go => {
      clearInterval(timer); pill.remove();
      if (go) {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        try { setShot(await captureScreen()); } catch (er) { toast(er.message || 'Capture failed'); }
      }
      s.el.style.visibility = '';
    };
    const draw = () => { pill.innerHTML = `<span>Go to the screen with the problem — capturing in <b>${n}</b> s</span><button class="btn sm primary" data-now>Capture now</button><button class="btn sm ghost" data-stop>Cancel</button>`; };
    draw(); document.body.appendChild(pill);
    pill.onclick = e => { if (e.target.closest('[data-now]')) done(true); else if (e.target.closest('[data-stop]')) done(false); };
    timer = setInterval(() => { n--; if (n <= 0) done(true); else draw(); }, 1000);
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const message = ta.value.trim(), email = f.email.value.trim();
    if (message.length < 5) { toast('Describe the problem first'); ta.focus(); return; }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('That e-mail address looks wrong'); return; }
    const btn = $('[data-send]', f); btn.disabled = true; btn.textContent = 'Sending…';
    const info2 = deviceInfo(), steps = f.steps.value.trim(), lg = withLog();
    const r = await sendReport(buildReport({ message, email, info: info2, shot, steps, log: lg }));
    const saved = await storeReport(reportRow({ message, email, info: info2, steps, log: lg, hasShot: !!shot, delivered: r.ok }));
    btn.disabled = false; btn.innerHTML = `${icon('share')} Send report`;
    if (r.ok) { toast('Bug report sent — thank you!', 3500); s.close(); return; }
    if (saved.ok) toast('Saved to the LumaLab team’s report list', 2500);
    const fb = $('[data-fb]', f); fb.hidden = false;
    fb.innerHTML = `<p class="small"><b>Couldn't send it directly</b> (${esc(r.activation ? 'the LumaLab inbox still has to confirm the report service' : r.message || 'network error')}). Send it with your e-mail app instead${shot ? ' — the screenshot is attached' : ''}:</p>
      <div class="row-gap"><button type="button" class="btn primary sm" data-email>${icon('share')} Send with e-mail app</button><button type="button" class="btn ghost sm" data-copy>${icon('copy')} Copy report</button></div>`;
  };
  return s;
}
