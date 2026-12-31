// 1.7.3 Badges: offers you can Accept / Decline (only accepted badges show on your profile), easy applications
// (Verified · Beta Tester · Community · Platform Authority), and for the founder / admins: give a badge to anyone by
// username and a one-tap Approve / Decline requests list. Data: social.js → badgeHub (v173 migration). When the
// database update is missing every screen says so (with the file to run) instead of failing.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { badgeHub, missingSchema, friendly, people } from '../social.js';
import { auth, cloudConfigured } from '../cloud.js';
import { BADGES, badgeName, badgeCategory } from '../model/profile-rules.js';
import { APPLY_BADGES, SPECIALTIES, applyBadge, parseLinks, applicationError } from '../model/badge-apply.js';
import { badgeSvg } from './artist.js';
import { notifyLocal } from '../audio/native.js';

const SQL_FILE = 'supabase/migrations/20261229120000_v173_badges_bugs.sql';
const errHtml = e => missingSchema(e)
  ? `<div class="card glass bdg-missing"><p><b>Badges need the LumaLab 1.7.3 database update.</b></p><p class="small muted">Run <code>${SQL_FILE}</code> in the Supabase SQL editor (project dtezwxabmcxgxwewtvqj), then reopen this screen.</p></div>`
  : `<p class="warn small">${esc(friendly(e?.message || String(e)))}</p>`;
const STATUS = { pending: 'Waiting for review', approved: 'Approved', declined: 'Declined' };
const relDate = d => { try { return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return ''; } };
const giveable = () => Object.keys(BADGES).filter(k => k !== 'founder' && badgeCategory(k) !== 'authority');

/** the Badges sheet. tab: 'mine' | 'apply' | 'give' | 'requests' */
export async function openBadges({ tab = 'mine', badge = '' } = {}) {
  const s = sheet(`<div class="badges-hub"><div class="chips bh-tabs" role="tablist"></div><div class="bh-body" data-body><p class="muted small">Loading…</p></div></div>`, { title: 'Badges', cls: 'badges-sheet' });
  const tabsEl = $('.bh-tabs', s.body), body = $('[data-body]', s.body);
  if (!cloudConfigured) { body.innerHTML = '<p class="muted">Badges need a LumaLab account (this build runs in Local mode).</p>'; return s; }
  const u = await auth.user().catch(() => null);
  if (!u) { body.innerHTML = '<p class="muted">Sign in to see, accept and apply for badges.</p>'; return s; }
  const issuer = await badgeHub.canIssue().catch(() => false);
  const tabs = [['mine', 'Mine'], ['apply', 'Apply'], ...(issuer ? [['give', 'Give'], ['requests', 'Requests']] : [])];
  if (!tabs.some(([k]) => k === tab)) tab = 'mine';
  const drawTabs = () => { tabsEl.innerHTML = tabs.map(([k, l]) => `<button class="chip ${k === tab ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${k === tab}">${l}</button>`).join(''); };
  const show = async t => { tab = t; drawTabs(); body.innerHTML = '<p class="muted small">Loading…</p>'; try { await VIEWS[t](body, { badge, issuer, reload: () => show(tab) }); } catch (e) { body.innerHTML = errHtml(e); } };
  tabsEl.onclick = e => { const b = e.target.closest('[data-tab]'); if (b) { badge = ''; show(b.dataset.tab); } };
  show(tab);
  return s;
}

const offerCard = o => `<div class="card glass bdg-offer" data-offer="${esc(o.badge)}">
  <div class="bo-head">${badgeSvg(o.badge, 'lg')}<div><b>${esc(o.name || badgeName(o.badge))}</b><p class="small muted">From ${o.issuer && o.issuer !== 'LumaLab' ? '@' + esc(o.issuer) : 'LumaLab'} · ${relDate(o.issued_at)}</p></div></div>
  ${o.note ? `<p class="small">“${esc(o.note)}”</p>` : ''}${o.description ? `<p class="small muted">${esc(o.description)}</p>` : ''}
  <p class="small muted">It shows on your profile only if you accept.</p>
  <div class="row-gap"><button class="btn primary sm" data-accept="${esc(o.badge)}">${icon('check')} Accept</button><button class="btn ghost sm" data-decline="${esc(o.badge)}">Decline</button></div></div>`;

const VIEWS = {
  async mine(body, { reload }) {
    const [offers, apps] = await Promise.all([badgeHub.offers(), badgeHub.mine()]);
    body.innerHTML = `
      <h3 class="bh-h">Offered to you</h3>
      ${offers.length ? offers.map(offerCard).join('') : '<p class="small muted">No badge offers right now. When the LumaLab team gives you a badge, it appears here and in Notifications.</p>'}
      <h3 class="bh-h">Your applications</h3>
      ${apps.length ? apps.map(a => `<div class="card glass bdg-app"><div class="bo-head">${badgeSvg(a.badge)}<div><b>${esc(badgeName(a.badge))}</b><p class="small muted">${relDate(a.created_at)} · <span class="st-${a.status}">${STATUS[a.status] || a.status}</span></p></div></div>${a.review_note ? `<p class="small">“${esc(a.review_note)}”</p>` : ''}${a.status === 'pending' ? `<button class="btn ghost sm" data-withdraw="${a.id}">Withdraw</button>` : ''}</div>`).join('') : '<p class="small muted">You haven’t applied for a badge yet — see <b>Apply</b>.</p>'}`;
    body.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      try {
        if (b.dataset.accept || b.dataset.decline) { b.disabled = true; const k = b.dataset.accept || b.dataset.decline; await badgeHub.respond(k, !!b.dataset.accept); toast(b.dataset.accept ? `${badgeName(k)} badge added to your profile` : 'Badge declined'); return reload(); }
        if (b.dataset.withdraw) { await badgeHub.withdraw(b.dataset.withdraw); toast('Application withdrawn'); return reload(); }
      } catch (err) { b.disabled = false; toast(friendly(err.message)); }
    };
  },

  /** 1.7.9: one short screen — pick the badge, one "why" box, specialty dropdown, optional link, one big button */
  async apply(body, { badge, reload }) {
    let pick = applyBadge(badge) || APPLY_BADGES.find(b => b.simple) || APPLY_BADGES[0];
    body.innerHTML = `<form class="bh-form bh-easy" novalidate>
      <p class="small muted">Takes 30 seconds. The LumaLab team reviews every request and you get a notification with the answer.</p>
      <div class="bh-choose" role="radiogroup" aria-label="Badge">${APPLY_BADGES.map(b => `<button type="button" class="bh-opt ${b.key === pick.key ? 'on' : ''}" data-pick="${b.key}" role="radio" aria-checked="${b.key === pick.key}">${badgeSvg(b.key, 'lg')}<small>${esc(b.name)}</small></button>`).join('')}</div>
      <label class="ctl"><span data-ask>${esc(pick.ask)}</span><textarea class="field" name="reason" rows="3" maxlength="1000" required data-reason placeholder="${esc(pick.hint)}"></textarea><small class="muted bh-count" data-count></small></label>
      <label class="ctl"><span>Your specialty <small class="muted" data-specopt>${pick.needsLinks ? '' : '(optional)'}</small></span>
        <select class="field" name="specialty"><option value="">Choose…</option>${SPECIALTIES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <label class="ctl"><span>Portfolio link <small class="muted" data-linkopt>${pick.needsLinks ? '(needed for this badge)' : '(optional)'}</small></span><input class="field" name="links" type="url" inputmode="url" autocomplete="url" placeholder="soundcloud.com/you"></label>
      <button class="btn primary bh-submit" data-send>${icon('send')} Send application</button>
      <p class="warn small" data-err hidden></p></form>`;
    const f = $('form', body), err = $('[data-err]', f);
    const count = () => { const n = f.reason.value.trim().length, max = pick.simple ? 300 : 1000, min = pick.simple ? 3 : 10; $('[data-count]', f).textContent = n < min ? `at least ${min} characters` : `${n}/${max}`; };
    const setPick = k => {
      pick = applyBadge(k) || pick;
      $$('[data-pick]', f).forEach(x => { const on = x.dataset.pick === pick.key; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
      $('[data-ask]', f).textContent = pick.ask; f.reason.placeholder = pick.hint;
      $('[data-specopt]', f).textContent = pick.needsLinks ? '' : '(optional)'; $('[data-linkopt]', f).textContent = pick.needsLinks ? '(needed for this badge)' : '(optional)';
      count(); err.hidden = true;
    };
    count(); f.reason.oninput = count;
    body.onclick = e => { const b = e.target.closest('[data-pick]'); if (b) setPick(b.dataset.pick); };
    f.onsubmit = async e => {
      e.preventDefault();
      const a = { badge: pick.key, reason: f.reason.value.trim(), specialty: f.specialty.value || null, specialty_text: null, portfolio_links: parseLinks(f.links.value) };
      const bad = applicationError(a); if (bad) { err.textContent = bad; err.hidden = false; return; }
      const btn = $('[data-send]', f); btn.disabled = true; btn.textContent = 'Sending…';
      try {
        await badgeHub.apply(a);
        body.innerHTML = `<div class="bh-done" role="status"><span class="bh-check">${icon('check')}</span><h3>Application sent</h3>
          <p class="muted">Your ${esc(pick.name)} request is waiting for review. You'll get a notification with the answer.</p>
          <button class="btn primary bh-submit" data-mine>See my applications</button><button class="btn ghost" data-again>Apply for another badge</button></div>`;
        body.onclick = ev => { if (ev.target.closest('[data-mine]')) return VIEWS.mine(body, { reload }); if (ev.target.closest('[data-again]')) return VIEWS.apply(body, { badge: '', reload }); };
      } catch (er) {
        btn.disabled = false; btn.innerHTML = `${icon('send')} Send application`;
        if (missingSchema(er)) body.innerHTML = errHtml(er);
        else { err.textContent = /duplicate|already done|unique/i.test(`${er.message} ${er.raw || ''}`) ? `You already have a ${pick.name} request waiting for review` : friendly(er.message); err.hidden = false; }
      }
    };
  },

  async give(body) {
    body.innerHTML = `<form class="dlg bh-form" novalidate>
      <p class="small muted">Give a badge to any LumaLab user by their username. They get a notification and choose <b>Accept</b> or <b>Decline</b> — it appears on their profile only after they accept.</p>
      <label class="ctl"><span>Username</span><input class="field" name="user" autocomplete="off" autocapitalize="none" placeholder="@username" required></label>
      <div class="ctl"><span>Badge</span><div class="bh-badges" role="radiogroup">${giveable().map(k => `<button type="button" class="bh-b" data-b="${k}" role="radio" aria-checked="false" title="${esc(badgeName(k))}">${badgeSvg(k)}<small>${esc(badgeName(k))}</small></button>`).join('')}</div></div>
      <label class="ctl"><span>Message <small class="muted">(optional)</small></span><input class="field" name="note" maxlength="200" placeholder="Thanks for testing LumaLab!"></label>
      <div class="row-end"><button class="btn primary" data-send>${icon('send')} Send badge</button></div><p class="small" data-msg></p></form>`;
    const f = $('form', body); let pick = '';
    f.onclick = e => { const b = e.target.closest('[data-b]'); if (b) { pick = b.dataset.b; $$('[data-b]', f).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); }); } };
    f.onsubmit = async e => {
      e.preventDefault();
      const user = f.user.value.trim().replace(/^@/, ''); if (!user) return toast('Type a username');
      if (!pick) return toast('Pick a badge');
      const btn = $('[data-send]', f); btn.disabled = true;
      try {
        const r = await badgeHub.give(user, pick, f.note.value.trim());
        const msg = r?.status === 'already' ? `@${user} already has the ${badgeName(pick)} badge.` : `Sent — @${user} gets a notification to accept the ${badgeName(pick)} badge.`;
        $('[data-msg]', f).textContent = msg; toast(msg, 2600); f.user.value = ''; f.note.value = '';
      } catch (err) { if (missingSchema(err)) body.innerHTML = errHtml(err); else toast(friendly(err.message)); }
      finally { btn.disabled = false; }
    };
  },

  async requests(body, { reload }) {
    const rows = await badgeHub.queue('pending');
    body.innerHTML = rows.length ? `<p class="small muted">${rows.length} request${rows.length === 1 ? '' : 's'} waiting. One tap decides — the applicant is notified.</p>` + rows.map(r => `<div class="card glass bdg-req" data-req="${r.id}">
      <div class="bo-head">${badgeSvg(r.badge)}<div><b>@${esc(r.username || 'user')}</b> <span class="muted small">wants</span> <b>${esc(badgeName(r.badge))}</b><p class="small muted">${relDate(r.created_at)}${r.specialty ? ` · ${esc((SPECIALTIES.find(([k]) => k === r.specialty) || [, r.specialty])[1])}${r.specialty_text ? ' — ' + esc(r.specialty_text) : ''}` : ''}</p></div></div>
      <p class="small">“${esc(r.reason)}”</p>
      ${(r.portfolio_links || []).length ? `<p class="small bh-links">${r.portfolio_links.map(l => `<a href="${esc(l)}" target="_blank" rel="noopener noreferrer">${esc(l.replace(/^https?:\/\//, '').slice(0, 48))}</a>`).join('<br>')}</p>` : ''}
      <div class="row-gap"><button class="btn primary sm" data-approve="${r.id}">${icon('check')} Approve</button><button class="btn ghost sm" data-deny="${r.id}">Decline</button>${r.username ? `<button class="btn ghost sm" data-prof="${esc(r.username)}">Profile</button>` : ''}</div></div>`).join('')
      : '<p class="small muted">No pending badge requests. 🎉</p>';
    body.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.prof) { location.hash = `#/u/${b.dataset.prof}`; return; }
      const id = b.dataset.approve || b.dataset.deny; if (!id) return;
      b.disabled = true;
      try { await badgeHub.review(id, !!b.dataset.approve); toast(b.dataset.approve ? 'Approved — badge added' : 'Declined'); b.closest('.bdg-req')?.remove(); if (!$('.bdg-req', body)) reload(); }
      catch (err) { b.disabled = false; toast(friendly(err.message)); }
    };
  },
};

/* ---------- new offers while the app is open: a prompt + an Android notification (once per offer) ---------- */
const SEEN_KEY = 'lumalab.badgeOffersSeen';
let checking = false;
export async function checkBadgeOffers({ prompt = true } = {}) {
  if (checking || !cloudConfigured) return []; checking = true;
  try {
    const offers = await badgeHub.offers();
    const seen = new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'));
    const fresh = offers.filter(o => !seen.has(`${o.badge}@${o.issued_at}`));
    if (fresh.length) {
      fresh.forEach(o => seen.add(`${o.badge}@${o.issued_at}`)); localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-100)));
      notifyLocal({ title: 'You’ve been offered a badge', body: fresh.length === 1 ? `${fresh[0].name || badgeName(fresh[0].badge)} — tap to accept or decline` : `${fresh.length} badges — tap to accept or decline`, extra: { open: 'badges' } });
      if (prompt) openBadges({ tab: 'mine' });
    }
    return fresh;
  } catch { return []; } finally { checking = false; }
}
export { people };
