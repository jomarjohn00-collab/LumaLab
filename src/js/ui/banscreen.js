// 1.8.2 ban screen + appeal form ("fill up"), and the admin's Moderation sheet (appeals, active bans, unban).
import { $, esc, icon, toast, sheet, confirmDlg, prompt } from './dom.js';
import { banKindText, appealError, APPEAL_MAX, CONTACT_MAX, banTitle } from '../model/moderation-rules.js';
import * as M from '../moderation.js';

let el = null;
export function hideBanScreen() { el?.remove(); el = null; document.documentElement.classList.remove('is-banned'); }

export function showBanScreen(s) {
  hideBanScreen();
  document.documentElement.classList.add('is-banned');
  el = document.createElement('div'); el.className = 'ban-screen'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'ban-h');
  document.body.appendChild(el);
  render(s);
}

function render(s) {
  if (!el) return;
  if (s?.kind === 'device') return renderDevice(s);
  const a = s?.appeal, pending = a?.status === 'pending', declined = a?.status === 'declined';
  el.innerHTML = `<div class="ban-card">
    <div class="ban-ic">${icon('lock') || icon('x')}</div>
    <h1 id="ban-h">${esc(banTitle(s))}</h1>
    <p class="muted">${esc(banKindText(s?.kind))}</p>
    ${s?.reason ? `<div class="why"><b>Reason:</b> ${esc(s.reason)}${s.since ? `<br><small>Since ${esc(new Date(s.since).toLocaleString())}</small>` : ''}</div>` : ''}
    ${pending ? `<div class="st pending">Your appeal was sent ${esc(new Date(a.created_at).toLocaleDateString())}. The LumaLab team will accept or decline it — this screen updates when they do.</div>`
      : `${declined ? `<div class="st declined">Your last appeal was declined${a.note ? `: ${esc(a.note)}` : '.'} You can send a new one.</div>` : ''}
    <form class="ban-form" data-appeal novalidate>
      <label class="small" for="ban-msg"><b>Appeal</b> — tell us why the ban should be lifted</label>
      <textarea id="ban-msg" class="field" maxlength="${APPEAL_MAX}" required placeholder="What happened, and why you think it was a mistake…"></textarea>
      <label class="small" for="ban-contact">How can we reach you? (optional)</label>
      <input id="ban-contact" class="field" maxlength="${CONTACT_MAX}" placeholder="E-mail or @username" autocomplete="email">
      <p class="small err" data-err role="alert" hidden></p>
      <div class="row-end"><button type="submit" class="btn primary">${icon('upload')} Send appeal</button></div>
    </form>`}
    <div class="row-end"><button class="btn ghost" data-refresh>${icon('refresh')} Check again</button><button class="btn ghost" data-signout>Sign out</button></div>
    <p class="small muted">Recording and mixing on this device keep working after you sign out; accounts, sharing and publishing need an active account.</p>
  </div>`;
  const f = $('[data-appeal]', el);
  if (f) f.onsubmit = async e => {
    e.preventDefault();
    const msg = $('#ban-msg', el).value, contact = $('#ban-contact', el).value, err = appealError(msg, contact), out = $('[data-err]', el);
    if (err) { out.textContent = err; out.hidden = false; return; }
    const b = f.querySelector('button[type=submit]'); b.disabled = true;
    try { await M.appeal(msg.trim(), contact.trim()); toast('Appeal sent'); render(await M.status()); }
    catch (x) { out.textContent = /already waiting/i.test(x.message) ? 'Your appeal is already waiting for a decision' : x.message; out.hidden = false; b.disabled = false; }
  };
  $('[data-refresh]', el).onclick = async () => { const st = await M.status().catch(() => s); if (!st?.banned) { hideBanScreen(); toast('Your account is active again'); } else render(st); };
  $('[data-signout]', el).onclick = async () => { try { const { auth } = await import('../cloud.js'); await auth.signOut(); } catch { /* */ } hideBanScreen(); location.hash = '#home'; };
}

/* 1.8.3 device ban (signed out): LumaLab stays locked on this phone / install. The only way forward is to sign in to
   appeal — the database bans any account that signs in here (ban evasion) except administrators, so the appeal form
   follows; an unbanned account or an admin gets straight back in. */
function renderDevice(s) {
  el.innerHTML = `<div class="ban-card ban-device">
    <div class="ban-ic">${icon('lock') || icon('x')}</div>
    <h1 id="ban-h">${esc(banTitle(s))}</h1>
    <p class="muted">${esc(banKindText('device'))}</p>
    ${s?.since ? `<div class="why"><small>Since ${esc(new Date(s.since).toLocaleString())}</small></div>` : ''}
    <form class="ban-form" data-bansignin novalidate>
      <label class="small"><b>Sign in to appeal</b> — with the account that was banned</label>
      <input class="field" name="email" type="email" autocomplete="email" placeholder="E-mail" aria-label="E-mail" required>
      <input class="field" name="password" type="password" autocomplete="current-password" placeholder="Password" aria-label="Password" required>
      <p class="small err" data-err role="alert" hidden></p>
      <div class="row-end"><button type="button" class="btn ghost" data-bangoogle>Continue with Google</button><button type="submit" class="btn primary">Sign in</button></div>
    </form>
    <div class="row-end"><button class="btn ghost" data-refresh>${icon('refresh')} Check again</button></div>
    ${s?.offline ? '<p class="small muted">You are offline — this is the last answer LumaLab got for this device.</p>' : ''}
  </div>`;
  const f = $('[data-bansignin]', el), out = $('[data-err]', el);
  f.onsubmit = async e => {
    e.preventDefault(); const b = f.querySelector('button[type=submit]'); b.disabled = true; out.hidden = true;
    try { const { auth } = await import('../cloud.js'); await auth.signIn(f.email.value.trim(), f.password.value); const { app } = await import('../state.js'); app.emit('signedin'); }
    catch (x) { out.textContent = x.message || 'Sign-in failed'; out.hidden = false; b.disabled = false; }
  };
  $('[data-bangoogle]', el).onclick = async () => { try { const { auth } = await import('../cloud.js'); await auth.google(); } catch (x) { out.textContent = x.message || 'Google sign-in failed'; out.hidden = false; } };
  $('[data-refresh]', el).onclick = async () => { const st = await M.deviceStatus().catch(() => s); if (!st?.banned) { hideBanScreen(); toast('This device is not banned'); } else render(st); };
}

/* ---------------- admin: Moderation sheet ---------------- */
export async function openModeration() {
  if (!(await M.isAdmin())) return toast('Moderation is for LumaLab administrators');
  const s = sheet('<div class="adm" data-adm><p class="muted">Loading…</p></div>', { title: 'Moderation', key: 'moderation' });
  const box = $('[data-adm]', s.body);
  const load = async () => {
    try {
      const [appeals, bans] = await Promise.all([M.appealQueue('pending'), M.banList(true)]);
      box.innerHTML = `<h3>Appeals waiting (${appeals.length})</h3><div class="adm-list">${appeals.map(a => `<div class="adm-row"><b>@${esc(a.username || 'user')}</b><small class="muted">${esc(banKindText(a.ban_kind))}${a.ban_reason ? ` — ${esc(a.ban_reason)}` : ''}</small><p>“${esc(a.message)}”</p>${a.contact ? `<small class="muted">Contact: ${esc(a.contact)}</small>` : ''}
          <div class="row-gap"><button class="btn primary sm" data-acc="${a.appeal_id}">Accept (unban)</button><button class="btn ghost sm" data-dec="${a.appeal_id}">Decline</button></div></div>`).join('') || '<p class="muted small">No appeals waiting.</p>'}</div>
        <h3>Banned accounts (${bans.length})</h3><div class="adm-list">${bans.map(b => `<div class="adm-row"><b>@${esc(b.username || 'user')}</b><small class="muted">${esc(b.kind)} · ${esc(new Date(b.created_at).toLocaleString())}${b.related_username ? ` · device of @${esc(b.related_username)}` : ''}</small><p class="small">${esc(b.reason)}</p>
          <div class="row-gap"><button class="btn sm" data-unban="${b.user_id}">Unban</button></div></div>`).join('') || '<p class="muted small">Nobody is banned.</p>'}</div>`;
    } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  box.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      if (b.dataset.acc || b.dataset.dec) { b.disabled = true; const r = await M.reviewAppeal(b.dataset.acc || b.dataset.dec, !!b.dataset.acc); toast(r === 'accepted' ? 'Appeal accepted — account unbanned' : r === 'declined' ? 'Appeal declined' : 'Already answered'); }
      if (b.dataset.unban) { if (!(await confirmDlg('Unban this account?', 'They can use their account again right away.', { ok: 'Unban' }))) return; b.disabled = true; await M.unbanUser(b.dataset.unban, await prompt('Note to the user (optional)', '', { ok: 'Unban' }) || null); toast('Account unbanned'); }
    } catch (x) { b.disabled = false; return toast(x.message); }
    load();
  };
  load();
}
