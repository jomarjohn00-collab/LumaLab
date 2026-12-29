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

  async apply(body, { badge, reload }) {
    const pick = applyBadge(badge);
    if (!pick) {
      body.innerHTML = `<p class="small muted">Pick a badge to apply for. The LumaLab team reviews every request and you get a notification with the answer.</p>
        <div class="bh-grid">${APPLY_BADGES.map(b => `<button class="card glass bh-pick" data-pick="${b.key}">${badgeSvg(b.key, 'lg')}<b>${esc(b.name)}</b><small class="muted">${b.simple ? 'Quick — one sentence' : b.needsLinks ? 'Specialty + portfolio' : 'Short form'}</small></button>`).join('')}</div>`;
      body.onclick = e => { const b = e.target.closest('[data-pick]'); if (b) VIEWS.apply(body, { badge: b.dataset.pick, reload }); };
      return;
    }
    body.innerHTML = `<form class="dlg bh-form" novalidate>
      <div class="bo-head">${badgeSvg(pick.key, 'lg')}<div><b>Apply for ${esc(pick.name)}</b><p class="small muted">${esc(pick.hint)}</p></div></div>
      <label class="ctl"><span>${esc(pick.ask)}</span><textarea class="field" name="reason" rows="${pick.simple ? 2 : 4}" maxlength="${pick.simple ? 300 : 1000}" required></textarea></label>
      ${pick.simple ? '' : `<div class="ctl"><span>Your specialty${pick.needsLinks ? '' : ' <small class="muted">(optional)</small>'}</span><div class="chips bh-spec" role="radiogroup">${SPECIALTIES.map(([k, l]) => `<button type="button" class="chip" data-spec="${k}" role="radio" aria-checked="false">${esc(l)}</button>`).join('')}</div>
        <input class="field" name="spectext" maxlength="120" placeholder="e.g. Trap producer, R&B singer, mixing engineer"></div>
      <label class="ctl"><span>Portfolio link(s)${pick.needsLinks ? '' : ' <small class="muted">(optional)</small>'}</span><textarea class="field" name="links" rows="2" placeholder="https://soundcloud.com/you&#10;https://youtube.com/@you"></textarea></label>`}
      <div class="row-end"><button type="button" class="btn ghost" data-back>Back</button><button class="btn primary" data-send>${icon('send')} Send application</button></div></form>`;
    const f = $('form', body); let spec = '';
    body.onclick = e => {
      if (e.target.closest('[data-back]')) return VIEWS.apply(body, { badge: '', reload });
      const sp = e.target.closest('[data-spec]'); if (sp) { spec = sp.dataset.spec; $$('[data-spec]', f).forEach(x => { x.classList.toggle('on', x === sp); x.setAttribute('aria-checked', String(x === sp)); }); }
    };
    f.onsubmit = async e => {
      e.preventDefault();
      const a = { badge: pick.key, reason: f.reason.value.trim(), specialty: spec || null, specialty_text: f.spectext?.value.trim() || null, portfolio_links: parseLinks(f.links?.value) };
      const bad = applicationError(a); if (bad) return toast(bad);
      const btn = $('[data-send]', f); btn.disabled = true;
      try { await badgeHub.apply(a); toast('Application sent — you’ll get a notification with the answer', 3000); VIEWS.mine(body, { reload }); }
      catch (err) { btn.disabled = false; if (missingSchema(err)) body.innerHTML = errHtml(err); else toast(/duplicate|already done|unique/i.test(`${err.message} ${err.raw || ''}`) ? `You already have a ${pick.name} request waiting for review` : friendly(err.message)); }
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
