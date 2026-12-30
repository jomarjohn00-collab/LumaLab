// 1.6.8 artist profiles: profile page (#/u/username) with cover, badges, roles and the Overview / Music / Projects /
// Portfolio / About tabs; Edit profile (with image cropping), privacy settings, follow requests, Discover Artists,
// verification applications, the admin review queue and badge management. Loaded lazily with the social screens.
// Every rule here is enforced again by the database (supabase/migrations/20261225120000_v168_profiles.sql): owner and
// admin powers come from my_privileges(), which the server works out from the signed-in account — never from the UI.
import { $, $$, esc, icon, toast, sheet, menu, confirmDlg, fmtDate, findSheet } from './dom.js';
import { app } from '../state.js';
import { people, artists, friendly, withVerified, withBadges } from '../social.js';
import { avatar, reportSheet, openCloudProject, pickProjectAndInvite } from './social.js';
import { normalizeUsername, usernameError, profilePath, relTime } from '../model/social-rules.js';
import {
  ROLE_GROUPS, roleLabel, cleanRoles, MAX_ROLES, BADGES, BADGE_CATEGORIES, badgeName, badgeCategory, badgeColor, sortBadges, canGrant,
  VERIFY_CATEGORIES, VERIFY_STATUS, verificationError, normalizeLink, SOCIAL_PLATFORMS, cleanSocial, ACCENTS, isHexColor, splitList, fmtCount,
  imageFileError, CROPS, cropRect, PROFILE_TABS, ITEM_KINDS, TAB_KINDS, FOLLOW_POLICIES, followState, FOLLOW_LABEL,
  DISCOVER_FILTERS, ACTIVITY_LABEL,
} from '../model/profile-rules.js';

const go = (v, route) => app.emit('navigate', route ? { view: v, route } : v);
const goProfile = u => go('profile', { view: 'profile', username: normalizeUsername(u) });
const errBox = e => `<p class="warn small">${esc(friendly(e?.message || String(e)))}</p>`;
const fmtDay = d => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const fmtMonth = d => (d ? new Date(d).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '');
const profileUrl = u => {
  const C = window.LUMALAB_CONFIG || {};
  const base = window.Capacitor?.isNativePlatform?.() ? (C.PUBLIC_URL || 'https://jomarjohn00-collab.github.io/LumaLab/') : location.origin + location.pathname;
  return base.replace(/#.*$/, '') + profilePath(u);
};
const copy = async (t, msg = 'Link copied') => { try { await navigator.clipboard.writeText(t); toast(msg); } catch { window.prompt?.('Copy this link', t); } };

/* =============================== badges =============================== */
const GLYPH = {
  check: '<path d="M7.6 12.4l2.9 2.9 5.9-6" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>',
  crown: '<path d="M6.5 15.5l-1-6.5 3.6 2.6L12 7l2.9 4.6 3.6-2.6-1 6.5z" fill="#fff"/><rect x="6.6" y="16.3" width="10.8" height="1.6" rx=".8" fill="#fff"/>',
  shield: '<path d="M12 6.2l4.6 1.8v3.6c0 2.8-1.9 4.9-4.6 6.1-2.7-1.2-4.6-3.3-4.6-6.1V8z" fill="none" stroke="#fff" stroke-width="1.8"/><path d="M10 12.1l1.5 1.5 2.7-2.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  star: '<path d="M12 6.5l1.7 3.5 3.8.5-2.8 2.7.7 3.8L12 15.2 8.6 17l.7-3.8-2.8-2.7 3.8-.5z" fill="#fff"/>',
  diamond: '<path d="M8.2 9.5L10 7h4l1.8 2.5L12 17z" fill="#fff"/>',
  trophy: '<path d="M8.5 7h7v3.2a3.5 3.5 0 0 1-7 0zM12 13.7V16M9.5 17h5M8.5 8H6.8a1.8 1.8 0 0 0 1.9 2.4M15.5 8h1.7a1.8 1.8 0 0 1-1.9 2.4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  rocket: '<path d="M12.6 6.4c2.4.4 3.8 1.8 4.2 4.2l-4.6 4.6-3.6-3.6zM9.4 13.2l-2 .6 1.2-2.4M10.8 14.6l-.6 2 2.4-1.2" fill="#fff"/>',
  laurel: '<path d="M9 7.5c-2.3 1.8-2.6 5.7-.2 8.5M15 7.5c2.3 1.8 2.6 5.7.2 8.5" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="11.6" r="2.2" fill="#fff"/>',
  flask: '<path d="M10.3 6.5h3.4M10.8 6.5v3.6l-3.2 5.6a1 1 0 0 0 .9 1.5h7a1 1 0 0 0 .9-1.5l-3.2-5.6V6.5" fill="none" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>',
  spot: '<circle cx="12" cy="12" r="4.3" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="12" cy="12" r="1.7" fill="#fff"/>',
  heart: '<path d="M12 16.8s-4.8-2.8-4.8-6A2.6 2.6 0 0 1 12 9.3a2.6 2.6 0 0 1 4.8 1.5c0 3.2-4.8 6-4.8 6z" fill="#fff"/>',
  mic: '<rect x="10.3" y="6.3" width="3.4" height="6.6" rx="1.7" fill="#fff"/><path d="M8.5 11.3a3.5 3.5 0 0 0 7 0M12 14.8v2.2" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>',
  drum: '<ellipse cx="12" cy="10" rx="4.6" ry="1.8" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M7.4 10v4.2c0 1 2 1.8 4.6 1.8s4.6-.8 4.6-1.8V10" fill="none" stroke="#fff" stroke-width="1.5"/>',
  guitar: '<path d="M15.8 6.6l1.6 1.6-3.3 3.3M13.6 10.4a2.4 2.4 0 0 0-3.3.1l-2.3 2.3a2.4 2.4 0 0 0 3.4 3.4l2.3-2.3a2.4 2.4 0 0 0-.1-3.5z" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>',
  keys: '<rect x="6.5" y="7.5" width="11" height="9" rx="1.2" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M9.5 7.5v5.2M12 7.5v5.2M14.5 7.5v5.2" stroke="#fff" stroke-width="1.4"/>',
  pads: '<rect x="7" y="7" width="4.3" height="4.3" rx="1" fill="#fff"/><rect x="12.7" y="7" width="4.3" height="4.3" rx="1" fill="#fff"/><rect x="7" y="12.7" width="4.3" height="4.3" rx="1" fill="#fff"/><rect x="12.7" y="12.7" width="4.3" height="4.3" rx="1" fill="#fff" opacity=".55"/>',
  disc: '<circle cx="12" cy="12" r="4.8" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="12" r="1.3" fill="#fff"/>',
  note: '<path d="M10.6 15.2V8l5-1v6.6" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="9.4" cy="15.4" r="1.7" fill="#fff"/><circle cx="14.4" cy="13.8" r="1.7" fill="#fff"/>',
  logo: '<path d="M8 7v10h7.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="15.5" cy="9" r="1.6" fill="#fff"/>',
};
// outer shapes by category: authority = shield, verified = scalloped seal, community = circle, specialty = rounded square
const SHAPE = {
  authority: '<path d="M12 1.6l8.6 3.3v6.6c0 5.2-3.6 9.2-8.6 11-5-1.8-8.6-5.8-8.6-11V4.9z"/>',
  verified: '<path d="M12 1.5l2.6 1.9 3.2-.2 1 3 2.6 1.9-1 3.1 1 3.1-2.6 1.9-1 3-3.2-.2L12 22.5l-2.6-1.9-3.2.2-1-3L2.6 16l1-3.1-1-3.1 2.6-1.9 1-3 3.2.2z"/>',
  community: '<circle cx="12" cy="12" r="10.3"/>',
  specialty: '<rect x="2" y="2" width="20" height="20" rx="6.5"/>',
};
export function badgeSvg(key, cls = '') {
  const b = BADGES[key]; if (!b) return '';
  const [name, cat, color, glyph] = b;
  const fill = key === 'founder' ? 'url(#lumaGold)' : color;
  return `<svg class="bdg ${cls}" viewBox="0 0 24 24" role="img" aria-label="${esc(name)}">${key === 'founder' ? '<defs><linearGradient id="lumaGold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe27a"/><stop offset=".5" stop-color="#f5b301"/><stop offset="1" stop-color="#b87800"/></linearGradient></defs>' : ''}<g fill="${fill}">${SHAPE[cat]}</g>${key === 'verified_engineer' ? GLYPH.check.replace('#fff', '#1b1d22') : GLYPH[glyph] || GLYPH.check}</svg>`;
}
/** the badges beside a name; each opens its information panel. `max` keeps lists tidy (+N) */
export function badgeRow(p, { max = 6, cls = '' } = {}) {
  let list = sortBadges(p?.badges);
  if (!list.length && p?.verified) list = [{ badge: 'verified_artist', legacy: true }]; // 1.6.5 blue check without the 1.6.8 data
  if (!list.length) return '';
  const shown = list.slice(0, max), more = list.length - shown.length;
  return `<span class="bdgs ${cls}">${shown.map(b => `<button type="button" class="bdg-btn" data-badge-info="${esc(b.badge)}" data-uid="${esc(p.id || '')}" title="${esc(badgeName(b.badge))}" aria-label="${esc(badgeName(b.badge))}">${badgeSvg(b.badge)}</button>`).join('')}${more > 0 ? `<button type="button" class="bdg-more" data-badges-all="${esc(p.id || '')}">+${more}</button>` : ''}</span>`;
}
export async function badgeInfoSheet(userId, key, fallback) {
  const s = sheet(`<div class="bdg-info" style="--bc:${badgeColor(key)}"><div class="bdg-hero">${badgeSvg(key, 'xl')}</div><h3>${esc(badgeName(key))}</h3><p class="muted small" data-desc></p><dl data-dl><dt>Category</dt><dd>${esc(BADGE_CATEGORIES[badgeCategory(key)])}</dd><dt>Status</dt><dd class="muted">Checking…</dd></dl></div>`, { title: 'Badge' });
  try {
    const i = await artists.badgeInfo(userId, key);
    if (!i) { $('[data-dl]', s.body).innerHTML = `<dt>Category</dt><dd>${esc(BADGE_CATEGORIES[badgeCategory(key)])}</dd><dt>Status</dt><dd>${fallback ? 'Verified (LumaLab 1.6.5 badge)' : 'Not active'}</dd>`; return; }
    $('[data-desc]', s.body).textContent = i.description || '';
    $('[data-dl]', s.body).innerHTML = `<dt>Badge</dt><dd>${esc(i.name)}</dd><dt>Category</dt><dd>${esc(BADGE_CATEGORIES[i.category] || i.category)}</dd>
      <dt>Issued by</dt><dd>${esc(i.issuer)}</dd><dt>Date issued</dt><dd>${esc(fmtDay(i.issued_at))}</dd>
      <dt>Status</dt><dd class="${i.status === 'active' ? 'ok' : 'warn'}">${i.status === 'active' ? '● Active' : 'Revoked'}</dd>`;
  } catch (e) { $('[data-dl]', s.body).insertAdjacentHTML('afterend', errBox(e)); }
}
/** one listener for every badge button inside `root` */
export function bindBadges(root, lookup = () => null) {
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-badge-info]'); if (b) { e.stopPropagation(); e.preventDefault(); return badgeInfoSheet(b.dataset.uid, b.dataset.badgeInfo, !BADGES[b.dataset.badgeInfo] || b.dataset.legacy); }
    const a = e.target.closest('[data-badges-all]'); if (a) {
      e.stopPropagation(); e.preventDefault(); const p = lookup(a.dataset.badgesAll); if (!p) return;
      const s = sheet(`<div class="bdg-list">${sortBadges(p.badges).map(x => `<button class="vrow card" data-badge-info="${esc(x.badge)}" data-uid="${esc(p.id)}">${badgeSvg(x.badge)}<div><b>${esc(badgeName(x.badge))}</b><small class="muted">${esc(BADGE_CATEGORIES[badgeCategory(x.badge)])}</small></div>${icon('chevron')}</button>`).join('')}</div>`, { title: 'Badges' });
      bindBadges(s.body);
    }
  }, true);
}
const roleTags = (roles, max = 99) => { const r = cleanRoles(roles); return r.length ? `<span class="role-tags">${r.slice(0, max).map(k => `<span class="role-tag">${esc(roleLabel(k))}</span>`).join('')}${r.length > max ? `<span class="role-tag more">+${r.length - max}</span>` : ''}</span>` : ''; };

/* =============================== image cropping =============================== */
const loadImage = file => new Promise((res, rej) => { const u = URL.createObjectURL(file), i = new Image(); i.onload = () => res({ img: i, url: u }); i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('That image could not be opened')); }; i.src = u; });
const canvasBlob = (c, type, q) => new Promise(res => c.toBlob(b => res(b), type, q));
/** pick + crop an image; resolves to a Blob (WebP, or JPEG where WebP encoding isn't available) or null */
export function pickAndCrop(kind) {
  return new Promise(resolve => {
    // 1.7.0: the input lives in the document while the picker is open (some Android WebViews drop a detached input's
    // change event); `image/*` lets the Android photo picker / gallery / files app all offer pictures
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    inp.hidden = true; document.body.appendChild(inp);
    const done = () => setTimeout(() => inp.remove(), 0);
    inp.onchange = async () => { const f = inp.files[0]; done(); if (!f) return resolve(null); const bad = imageFileError(f); if (bad) { toast(bad); return resolve(null); } resolve(await cropSheet(f, kind)); };
    inp.addEventListener('cancel', () => { done(); resolve(null); });
    inp.click();
  });
}
export async function cropSheet(file, kind) {
  const spec = CROPS[kind] || CROPS.avatar, aspect = spec.w / spec.h;
  let im; try { im = await loadImage(file); } catch (e) { toast(e.message); return null; }
  const { img, url } = im;
  return new Promise(resolve => {
    let done = false, z = 1, x = 0, y = 0;
    const s = sheet(`<div class="crop"><div class="crop-frame ${spec.round ? 'round' : ''}" style="aspect-ratio:${spec.w}/${spec.h}"><canvas data-c></canvas></div>
      <p class="small muted">Drag to position · ${spec.w}×${spec.h} px</p>
      <label class="ctl"><span>Zoom</span><input type="range" min="1" max="4" step="0.01" value="1" data-z></label>
      <div class="row-end"><button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Use photo</button></div></div>`,
      { title: kind === 'cover' ? 'Crop cover image' : kind === 'artwork' ? 'Crop artwork' : 'Crop profile picture', onClose: () => { URL.revokeObjectURL(url); if (!done) resolve(null); } });
    const cv = $('[data-c]', s.body), ctx = cv.getContext('2d');
    const draw = () => {
      const fr = cv.parentElement.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      cv.width = Math.max(1, Math.round(fr.width * dpr)); cv.height = Math.max(1, Math.round(fr.width / aspect * dpr));
      const r = cropRect(img.naturalWidth, img.naturalHeight, aspect, z, x, y);
      ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, cv.width, cv.height);
    };
    requestAnimationFrame(draw);
    $('[data-z]', s.body).oninput = e => { z = +e.target.value; draw(); };
    let drag = null;
    cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, ox: x, oy: y }; };
    cv.onpointermove = e => {
      if (!drag) return; const fr = cv.getBoundingClientRect(), r = cropRect(img.naturalWidth, img.naturalHeight, aspect, z, 0, 0);
      const maxX = (img.naturalWidth - r.sw) / 2 || 1, maxY = (img.naturalHeight - r.sh) / 2 || 1, k = r.sw / fr.width;
      x = Math.max(-1, Math.min(1, drag.ox - (e.clientX - drag.x) * k / maxX)); y = Math.max(-1, Math.min(1, drag.oy - (e.clientY - drag.y) * k / maxY)); draw();
    };
    cv.onpointerup = cv.onpointercancel = () => { drag = null; };
    $('[data-cancel]', s.body).onclick = () => s.close();
    $('[data-ok]', s.body).onclick = async () => {
      const out = document.createElement('canvas'); out.width = spec.w; out.height = spec.h;
      const r = cropRect(img.naturalWidth, img.naturalHeight, aspect, z, x, y);
      out.getContext('2d').drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, spec.w, spec.h);
      let b = await canvasBlob(out, 'image/webp', 0.86); if (!b || b.type !== 'image/webp') b = await canvasBlob(out, 'image/jpeg', 0.86);
      if (!b) return toast('Could not process the image');
      if (b.size > 2 * 1024 * 1024) b = await canvasBlob(out, 'image/jpeg', 0.7);
      done = true; resolve(b); s.close();
    };
  });
}

/* =============================== role picker =============================== */
export function rolePickerHtml(selected = []) {
  const on = new Set(selected);
  return `<div class="role-picker">${ROLE_GROUPS.map(([g, label, rs]) => `<div class="rp-group"><h4>${esc(label)}</h4><div class="chips">${rs.map(([k, l]) => `<button type="button" class="chip ${on.has(k) ? 'on' : ''}" data-role="${k}" aria-pressed="${on.has(k)}">${esc(l)}</button>`).join('')}</div></div>`).join('')}
    <p class="small muted">Pick everything that fits (up to ${MAX_ROLES}). These describe you — they're not verification badges. You can change them any time.</p></div>`;
}
export function bindRolePicker(root, onChange) {
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-role]'); if (!b) return; e.preventDefault();
    const sel = $$('[data-role].on', root).map(x => x.dataset.role);
    if (!b.classList.contains('on') && sel.length >= MAX_ROLES) return toast(`Up to ${MAX_ROLES} roles`);
    b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on'));
    onChange?.($$('[data-role].on', root).map(x => x.dataset.role));
  });
}
export const pickedRoles = root => cleanRoles($$('[data-role].on', root).map(x => x.dataset.role));
/** "What do you do in music?" — shown once after sign-in when a profile has no roles yet */
export function roleOnboarding(current = []) {
  return new Promise(res => {
    let saved = false;
    const s = sheet(`<div class="dlg"><p class="muted">Tell other musicians what you do. Your roles show on your profile and help people find you in Discover Artists.</p>${rolePickerHtml(current)}
      <div class="row-end"><button class="btn ghost" data-skip>Later</button><button class="btn primary" data-save>Save</button></div></div>`, { title: 'What do you do in music?', onClose: () => res(saved) });
    bindRolePicker(s.body);
    $('[data-skip]', s.body).onclick = () => s.close();
    $('[data-save]', s.body).onclick = async () => {
      const roles = pickedRoles(s.body); if (!roles.length) return toast('Pick at least one, or tap Later');
      try { await artists.update({ musician_roles: roles }); saved = true; toast('Roles saved'); s.close(); } catch (e) { toast(friendly(e.message)); }
    };
  });
}
/** after sign-in: let the database apply owner privileges (it checks the verified e-mail itself), then ask for roles once */
export async function afterSignIn() {
  try {
    await artists.syncOwner();
    const { user, profile } = await people.mine(), key = 'lumalab.rolesAsked.' + user.id;
    if (localStorage.getItem(key)) return; // asked once per account on this device; roles can be edited any time
    if (profile && 'musician_roles' in profile && !(profile.musician_roles || []).length) { localStorage.setItem(key, '1'); await roleOnboarding([]); }
  } catch { /* older database or signed out: nothing to do */ }
}

/* =============================== shared audio player =============================== */
let player = null, playing = null;
function togglePlay(btn, src) {
  if (!player) { player = new Audio(); player.preload = 'none'; player.onended = player.onpause = () => { playing?.classList.remove('on'); if (playing) playing.innerHTML = icon('play'); }; player.onplay = () => { playing?.classList.add('on'); if (playing) playing.innerHTML = icon('pause'); }; }
  if (playing === btn && !player.paused) return player.pause();
  if (playing && playing !== btn) { playing.classList.remove('on'); playing.innerHTML = icon('play'); }
  playing = btn; if (player.src !== src) player.src = src;
  player.play().catch(() => toast('This track could not be played'));
}
export function stopProfileAudio() { try { player?.pause(); } catch { } }
const trackRow = (t, mine) => `<div class="track card" data-item="${esc(t.id)}">
  <button class="track-art" data-play="${esc(t.audio_url || '')}" aria-label="Play ${esc(t.title)}">${t.artwork_url ? `<img src="${esc(t.artwork_url)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span class="pbtn">${icon('play')}</span></button>
  <div class="track-meta"><b>${esc(t.title)}</b><small class="muted">${[t.genre, t.released_on ? fmtDay(t.released_on) : '', t.is_public ? '' : 'Only you'].filter(Boolean).map(esc).join(' · ')}</small>${t.description ? `<p class="small">${esc(t.description)}</p>` : ''}</div>
  ${mine ? `<button class="icon-btn sm" data-item-menu="${esc(t.id)}" aria-label="Edit">${icon('more')}</button>` : ''}</div>`;
const itemRow = (t, mine) => `<div class="pitem card" data-item="${esc(t.id)}">${t.artwork_url ? `<img class="pitem-art" src="${esc(t.artwork_url)}" alt="" loading="lazy">` : `<span class="pitem-art ic">${icon(t.kind === 'link' ? 'link' : t.kind === 'beat_collection' ? 'drums' : t.kind === 'credit' ? 'star' : 'mixer')}</span>`}
  <div class="track-meta"><small class="kind">${esc(ITEM_KINDS[t.kind] || t.kind)}${t.credit_role ? ' · ' + esc(t.credit_role) : ''}</small><b>${esc(t.title)}</b>${t.description ? `<p class="small muted">${esc(t.description)}</p>` : ''}
    <div class="row-gap">${t.url ? `<a class="link small" href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">${icon('link')} Open</a>` : ''}${t.audio_url ? `<button class="link small" data-play="${esc(t.audio_url)}">${icon('play')} Play</button>` : ''}${t.project_id ? `<button class="link small" data-open-public="${esc(t.project_id)}">Open project</button>` : ''}${t.released_on ? `<small class="muted">${esc(fmtDay(t.released_on))}</small>` : ''}${t.is_public ? '' : '<small class="muted">Only you</small>'}</div></div>
  ${mine ? `<button class="icon-btn sm" data-item-menu="${esc(t.id)}" aria-label="Edit">${icon('more')}</button>` : ''}</div>`;

/* =============================== profile page =============================== */
export async function mountArtistProfile(el, username, user) {
  const body = $('[data-body]', el) || el;
  let p, priv = {};
  try { [p, priv] = await Promise.all([people.byUsername(username), artists.privileges()]); } catch (e) { body.innerHTML = `<section class="card">${errBox(e)}</section>`; return; }
  if (!p) { body.innerHTML = `<section class="card empty-state"><h2>Profile not found</h2><p class="muted">There's no one called @${esc(username)} — or you can't see them.</p><button class="btn" data-search>Discover artists</button></section>`; $('[data-search]', body).onclick = () => go('people'); return; }
  if (!Array.isArray(p.badges)) await withBadges(p);
  let tab = sessionStorage.getItem('lumalab.profileTab') || 'overview', items = null, pubProjects = null;
  const isSelf = !!p.is_self, accent = isHexColor(p.accent_color) ? p.accent_color : '';
  const fstate = () => followState(p);
  const followBtn = () => { const st = fstate(); if (st === 'self' || st === 'blocked') return ''; return `<button class="btn ${['following', 'requested', 'closed'].includes(st) ? 'ghost' : 'primary'}" data-pfollow="${st}" ${st === 'closed' ? 'disabled' : ''}>${esc(FOLLOW_LABEL[st])}</button>`; };
  const render = () => {
    const joined = fmtMonth(p.created_at), name = p.display_name || p.username;
    body.innerHTML = `<div class="artist ${accent ? 'accented' : ''}" ${accent ? `style="--pa:${accent}"` : ''}>
      <section class="ap-head card">
        <div class="ap-cover">${p.cover_url ? `<img src="${esc(p.cover_url)}" alt="" onerror="this.remove()">` : ''}${isSelf ? `<button class="icon-btn sm ap-cover-edit" data-edit-cover aria-label="Change cover image">${icon('edit')}</button>` : ''}</div>
        <div class="ap-main">
          <div class="ap-avatar">${avatar(p, 'xxl')}${isSelf ? `<button class="icon-btn sm" data-edit-avatar aria-label="Change profile picture">${icon('edit')}</button>` : ''}</div>
          <div class="ap-id">
            <h1><span class="ap-name">${esc(name)}</span>${badgeRow(p)}</h1>
            <p class="muted">@${esc(p.username)}${p.artist_name && p.artist_name !== name ? ` · ${esc(p.artist_name)}` : ''}${p.follows_me ? ' <span class="chip sm">Follows you</span>' : ''}</p>
            ${roleTags(p.musician_roles)}
            ${p.blocked_by_me ? '<p class="warn small">You blocked this account.</p>' : ''}
            ${p.bio ? `<p class="bio">${esc(p.bio)}</p>` : ''}
            <p class="small muted ap-facts">${p.location ? `<span>📍 ${esc(p.location)}</span>` : ''}${joined ? `<span>Joined ${esc(joined)}</span>` : ''}</p>
            ${p.blocked_by_me ? '' : `<div class="ap-counts"><button data-list="followers"><b>${fmtCount(p.followers)}</b><span>Followers</span></button><button data-list="following"><b>${fmtCount(p.following)}</b><span>Following</span></button><button data-tab-go="projects"><b>${fmtCount(p.published)}</b><span>Published</span></button></div>`}
          </div>
        </div>
        <div class="ap-actions">
          ${isSelf ? `<button class="btn primary" data-edit>${icon('edit')} Edit profile</button><button class="btn" data-privacy>${icon('eye')} Privacy</button>` : p.blocked_by_me ? '<button class="btn" data-unblock>Unblock</button>' : followBtn()}
          ${!isSelf && !p.blocked_by_me && p.can_invite ? `<button class="btn" data-invite-user="${esc(p.id)}" data-uname="${esc(p.username)}">${icon('userPlus')} Invite</button>` : ''}
          <button class="btn" data-share>${icon('share')} Share</button>
          <button class="icon-btn" data-copy aria-label="Copy profile link" title="Copy profile link">${icon('link')}</button>
          ${isSelf ? '' : `<button class="icon-btn" data-report aria-label="Report user" title="Report user">${icon('flag')}</button>`}
          <button class="icon-btn" data-more aria-label="More">${icon('more')}</button>
        </div>
      </section>
      ${p.visible ? `<div class="ap-tabs" role="tablist">${PROFILE_TABS.map(([k, l]) => `<button role="tab" class="${k === tab ? 'on' : ''}" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</div><div class="ap-panel" data-panel></div>`
        : p.blocked_by_me ? '' : `<section class="card ap-locked">${icon('eye')}<div><b>${p.visibility === 'private' ? 'This profile is private' : 'This account is private'}</b><p class="small muted">${p.visibility === 'private' ? 'Only its owner can see it.' : 'Follow this account to see their music, projects and activity.'}</p></div></section>`}
    </div>`;
    if (p.visible) renderTab();
  };
  const loadItems = async () => { if (!items) items = await artists.items(p.id).catch(() => []); return items; };
  const loadPub = async () => { if (!pubProjects) pubProjects = await people.projects(p.id).catch(() => []); return pubProjects; };
  const empty = (txt, add) => `<div class="ap-empty"><p class="muted">${esc(txt)}</p>${isSelf && add ? `<button class="btn sm" data-add="${add}">${icon('plus')} Add</button>` : ''}</div>`;
  const renderTab = async () => {
    const panel = $('[data-panel]', body); if (!panel) return;
    panel.innerHTML = '<p class="muted small pad">Loading…</p>';
    try {
      if (tab === 'overview') {
        const [its, pubs, act] = await Promise.all([loadItems(), p.show_projects ? loadPub() : [], p.show_activity ? artists.activity(p.id).catch(() => []) : []]);
        const ft = its.find(t => t.id === p.featured_track) || its.find(t => t.kind === 'track');
        const fp = pubs.find(r => r.id === p.featured_project) || null;
        const spec = sortBadges(p.badges).filter(b => badgeCategory(b.badge) === 'specialty');
        panel.innerHTML = `<div class="ap-grid">
          <section class="card"><h3>About ${esc(p.artist_name || p.display_name || '@' + p.username)}</h3>${p.bio ? `<p class="bio">${esc(p.bio)}</p>` : `<p class="muted small">${isSelf ? 'Add a short introduction in Edit profile.' : 'No introduction yet.'}</p>`}</section>
          <section class="card"><h3>Featured music</h3><div class="rel-list" data-feat-rel></div>${ft ? trackRow(ft, false) : ''}<div data-feat-empty>${ft ? '' : empty(isSelf ? 'Publish music from your Studio to feature it here.' : 'No music published yet.', 'track')}</div></section>
          <section class="card"><h3>Featured project</h3>${fp ? `<button class="vrow card" data-open-public="${esc(fp.id)}"><div><b>${esc(fp.name)}</b><small class="muted">Updated ${fmtDate(Date.parse(fp.updated_at))}</small></div>${icon('chevron')}</button>` : `<p class="muted small">${isSelf ? 'Choose a public project to feature in Edit profile.' : 'No featured project.'}</p>`}</section>
          <section class="card"><h3>Musician specialties</h3>${roleTags(p.musician_roles) || '<p class="muted small">None listed.</p>'}${spec.length ? `<div class="spec-badges">${spec.map(b => `<button class="chip" data-badge-info="${b.badge}" data-uid="${esc(p.id)}">${badgeSvg(b.badge)} ${esc(badgeName(b.badge))}</button>`).join('')}</div>` : ''}</section>
          ${p.show_activity ? `<section class="card wide"><h3>Recent activity</h3>${act.length ? `<ul class="activity">${act.map(a => `<li><span class="dot"></span><div><b>${esc(ACTIVITY_LABEL[a.kind] || a.kind)}</b>${a.title ? ` · ${esc(a.title)}` : ''}<small class="muted">${a.at ? relTime(a.at) : ''}</small></div></li>`).join('')}</ul>` : '<p class="muted small">Nothing yet.</p>'}</section>` : ''}
        </div>`;
        import('./feed.js').then(async fm => { const box = $('[data-feat-rel]', panel); if (!box) return; const n = await fm.renderArtistReleases(box, p.id).catch(() => 0); if (n) { box.innerHTML = box.firstElementChild?.outerHTML || ''; $('[data-feat-empty]', panel)?.replaceChildren(); } });
      } else if (tab === 'music') {
        // 1.6.9: music on a profile = releases published from LumaLab Studio projects (singles, EPs, albums). Songs uploaded
        // as audio files in 1.6.8 stay listed underneath until their owner removes them; no new uploads are possible.
        const tr = (await loadItems()).filter(t => TAB_KINDS.music.includes(t.kind));
        panel.innerHTML = `${isSelf ? `<div class="row-end"><button class="btn sm primary" data-add="track">${icon('plus')} Publish music</button></div>` : ''}<div class="rel-grid rel-list" data-rels><p class="muted small">Loading…</p></div>
          ${tr.length ? `<h3>Uploaded before 1.6.9</h3><div class="plist">${tr.map(t => trackRow(t, isSelf)).join('')}</div>` : ''}`;
        const n = await (await import('./feed.js')).renderArtistReleases($('[data-rels]', panel), p.id).catch(() => 0);
        if (!n && !tr.length) $('[data-rels]', panel).innerHTML = empty(isSelf ? 'Nothing published yet. Make something in the Studio, then Create → Publish music.' : 'No music published yet.', 'track');
      } else if (tab === 'projects') {
        const [its, pubs] = await Promise.all([loadItems(), p.show_projects ? loadPub() : []]);
        const own = pubs.filter(r => r.kind === 'own'), col = pubs.filter(r => r.kind === 'collab'), extra = its.filter(t => TAB_KINDS.projects.includes(t.kind));
        const proj = r => `<button class="vrow card" data-open-public="${esc(r.id)}"><div><b>${esc(r.name)}</b><small class="muted">${r.kind === 'collab' ? `by @${esc(r.owner_username || '?')} · ` : ''}${fmtDate(Date.parse(r.updated_at))}</small></div>${icon('chevron')}</button>`;
        panel.innerHTML = !p.show_projects ? '<p class="muted pad">This artist keeps their projects private.</p>' : `
          <h3>Public projects</h3><div class="plist">${own.length ? own.map(proj).join('') : `<p class="muted small">${isSelf ? 'None yet. Make a project public from its “Invite collaborators” sheet.' : 'No public projects yet.'}</p>`}</div>
          <h3>Production projects &amp; beat collections</h3>${isSelf ? `<div class="row-end"><button class="btn sm" data-add="production">${icon('plus')} Add</button></div>` : ''}<div class="plist">${extra.length ? extra.map(t => itemRow(t, isSelf)).join('') : '<p class="muted small">None yet.</p>'}</div>
          <h3>Collaborations</h3><div class="plist">${col.length ? col.map(proj).join('') : '<p class="muted small">No public collaborations yet.</p>'}</div>`;
      } else if (tab === 'portfolio') {
        const it = (await loadItems()).filter(t => TAB_KINDS.portfolio.includes(t.kind));
        const links = Object.entries(p.social_links || {});
        panel.innerHTML = `${isSelf ? `<div class="row-end"><button class="btn sm primary" data-add="release">${icon('plus')} Add to portfolio</button></div>` : ''}
          ${['release', 'credit', 'composition', 'link'].map(k => { const l = it.filter(t => t.kind === k); return l.length ? `<h3>${{ release: 'Music releases', credit: 'Production credits', composition: 'Original compositions', link: 'Artist work & links' }[k]}</h3><div class="plist">${l.map(t => itemRow(t, isSelf)).join('')}</div>` : ''; }).join('') || empty('Nothing in the portfolio yet.', 'release')}
          ${links.length ? `<h3>External portfolio</h3><div class="chips">${links.map(([k, u]) => `<a class="chip" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc((SOCIAL_PLATFORMS.find(x => x[0] === k) || [k, k])[1])}</a>`).join('')}</div>` : ''}`;
      } else {
        const links = Object.entries(p.social_links || {});
        panel.innerHTML = `<section class="card about"><dl>
          <dt>Biography</dt><dd>${p.bio ? esc(p.bio) : '<span class="muted">—</span>'}</dd>
          <dt>Music genres</dt><dd>${(p.genres || []).length ? `<span class="role-tags">${p.genres.map(g => `<span class="role-tag">${esc(g)}</span>`).join('')}</span>` : '<span class="muted">—</span>'}</dd>
          <dt>Instruments</dt><dd>${(p.instruments || []).length ? esc(p.instruments.join(', ')) : '<span class="muted">—</span>'}</dd>
          <dt>Music specialties</dt><dd>${roleTags(p.musician_roles) || '<span class="muted">—</span>'}</dd>
          <dt>Social links</dt><dd>${links.length ? `<div class="chips">${links.map(([k, u]) => `<a class="chip" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc((SOCIAL_PLATFORMS.find(x => x[0] === k) || [k, k])[1])}</a>`).join('')}</div>` : '<span class="muted">—</span>'}</dd>
          ${p.location ? `<dt>Location</dt><dd>${esc(p.location)}</dd>` : ''}
          <dt>Joined</dt><dd>${esc(fmtDay(p.created_at)) || '—'}</dd></dl></section>`;
      }
    } catch (e) { panel.innerHTML = errBox(e); }
  };
  const reload = async () => { const q = await people.byUsername(p.username).catch(() => null); if (q) { p = q; if (!Array.isArray(p.badges)) await withBadges(p); } items = null; pubProjects = null; render(); };

  bindBadges(body, () => p);
  body.onclick = async e => {
    const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; sessionStorage.setItem('lumalab.profileTab', tab); $$('[data-tab]', body).forEach(b => { b.classList.toggle('on', b === t); b.setAttribute('aria-selected', b === t); }); return renderTab(); }
    const tg = e.target.closest('[data-tab-go]'); if (tg && p.visible) { tab = tg.dataset.tabGo; return render(); }
    const pl = e.target.closest('[data-play]'); if (pl) { const btn = pl.classList.contains('track-art') ? $('.pbtn', pl) : pl; return pl.dataset.play && togglePlay(btn, pl.dataset.play); }
    const f = e.target.closest('[data-pfollow]'); if (f) {
      f.disabled = true;
      try {
        const st = f.dataset.pfollow;
        if (st === 'following') { if (!(await confirmDlg(`Unfollow @${p.username}?`, p.follow_policy === 'approval' ? 'You will need to request again to follow this private account.' : 'You can follow again any time.', { ok: 'Unfollow' }))) { f.disabled = false; return; } await people.unfollow(p.id); p.i_follow = false; p.followers = Math.max(0, p.followers - 1); }
        else if (st === 'requested') { await artists.cancelRequest(p.id); p.requested = false; toast('Request cancelled'); }
        else { const r = await artists.follow(p.id); if (r === 'requested') { p.requested = true; toast('Follow request sent'); } else { p.i_follow = true; p.followers += 1; } }
        return reload();
      } catch (err) { f.disabled = false; return toast(friendly(err.message)); }
    }
    if (e.target.closest('[data-edit]')) return editProfileSheet(reload);
    if (e.target.closest('[data-privacy]')) return privacySheet(reload);
    if (e.target.closest('[data-edit-avatar]') || e.target.closest('[data-edit-cover]')) {
      const kind = e.target.closest('[data-edit-cover]') ? 'cover' : 'avatar', blob = await pickAndCrop(kind); if (!blob) return;
      try { const url = await artists.uploadImage(kind, blob); await artists.update(kind === 'cover' ? { cover_url: url } : { avatar_url: url }); toast(kind === 'cover' ? 'Cover image updated' : 'Profile picture updated'); return reload(); } catch (err) { return toast(friendly(err.message)); }
    }
    if (e.target.closest('[data-share]')) { const url = profileUrl(p.username); try { if (navigator.share) return await navigator.share({ title: `${p.display_name || p.username} on LumaLab`, url }); } catch { return; } return copy(url); }
    if (e.target.closest('[data-copy]')) return copy(profileUrl(p.username), 'Profile link copied');
    if (e.target.closest('[data-report]')) return reportSheet({ target_user: p.id }, '@' + p.username);
    if (e.target.closest('[data-unblock]')) { try { await people.unblock(p.id); toast('Unblocked'); return reload(); } catch (err) { return toast(friendly(err.message)); } }
    const iu = e.target.closest('[data-invite-user]'); if (iu) return pickProjectAndInvite({ id: iu.dataset.inviteUser, username: iu.dataset.uname });
    const l = e.target.closest('[data-list]'); if (l) return followList(p, l.dataset.list);
    const o = e.target.closest('[data-open-public]'); if (o) return openCloudProject(o.dataset.openPublic);
    const a = e.target.closest('[data-add]'); if (a) return a.dataset.add === 'track' ? import('./publish.js').then(x => x.openPublish()) : itemSheet({ kind: a.dataset.add }, () => { items = null; reload(); });
    const im = e.target.closest('[data-item-menu]'); if (im) {
      const it = (items || []).find(x => x.id === im.dataset.itemMenu); if (!it) return;
      return menu(im, [
        { label: 'Edit', icon: 'edit', action: () => itemSheet(it, () => { items = null; reload(); }) },
        ...(it.kind === 'track' ? [{ label: p.featured_track === it.id ? 'Remove from featured' : 'Feature on my profile', icon: 'star', action: async () => { try { await artists.update({ featured_track: p.featured_track === it.id ? null : it.id }); reload(); } catch (err) { toast(friendly(err.message)); } } }] : []),
        { label: 'Delete', icon: 'trash', danger: true, action: async () => { if (!(await confirmDlg(`Delete “${it.title}”?`, 'It is removed from your profile.', { ok: 'Delete', danger: true }))) return; try { if (p.featured_track === it.id) await artists.update({ featured_track: null }); await artists.removeItem(it.id); items = null; reload(); } catch (err) { toast(friendly(err.message)); } } },
      ]);
    }
    const m = e.target.closest('[data-more]'); if (m) return menu(m, [
      ...(isSelf ? [
        { label: 'Follow requests', icon: 'users', action: () => followRequestsSheet(reload) },
        { label: 'Badges', icon: 'star', action: () => import('./badges.js').then(m => m.openBadges({ tab: 'mine' })) }, // 1.7.3
        { label: 'Apply for a badge', icon: 'verified', action: () => import('./badges.js').then(m => m.openBadges({ tab: 'apply' })) },
        { label: 'Apply for verification', icon: 'verified', action: () => verificationSheet(p) },
        ...(priv.admin || priv.owner ? [{ label: 'Founder: give a badge', icon: 'send', action: () => import('./badges.js').then(m => m.openBadges({ tab: 'give' })) }, { label: 'Founder: badge requests', icon: 'check', action: () => import('./badges.js').then(m => m.openBadges({ tab: 'requests' })) }] : []),
        ...(priv.admin || priv.owner ? [{ label: 'Admin: verification requests', icon: 'check', action: () => reviewQueueSheet() }] : []),
      ] : [
        p.blocked_by_me ? { label: 'Unblock', icon: 'block', action: async () => { await people.unblock(p.id); reload(); } }
          : { label: 'Block', icon: 'block', danger: true, action: async () => { if (!(await confirmDlg(`Block @${p.username}?`, 'They won’t be able to follow you, see your profile, invite you or message you in your projects. Follow requests and pending invitations between you are cancelled. They aren’t told.', { ok: 'Block', danger: true }))) return; try { await people.block(p.id); toast('Blocked'); reload(); } catch (err) { toast(friendly(err.message)); } } },
      ]),
      ...(priv.admin || priv.owner ? [{ label: 'Admin: manage badges', icon: 'star', action: () => badgeAdminSheet(p, priv, reload) }] : []),
    ]);
  };
  render();
}

/* =============================== followers / following / requests =============================== */
const personLine = (r, extra = '') => `<div class="person card" data-user="${esc(r.username || '')}">${avatar(r)}<div class="person-meta"><b>${esc(r.display_name || r.username || 'LumaLab user')}${badgeRow(r, { max: 3 })}</b><small class="muted">@${esc(r.username || '')}</small></div>${extra}</div>`;
async function followList(p, kind) {
  const s = sheet(`<div class="plist" data-l><p class="muted small">Loading…</p></div>`, { title: kind === 'followers' ? 'Followers' : 'Following' });
  const box = $('[data-l]', s.body); let rows = [];
  if (!p.show_followers && !p.is_self) { box.innerHTML = '<p class="muted pad">This artist keeps their follower lists private.</p>'; return; }
  try {
    rows = await withBadges(await people.follows(p.id, kind));
    box.innerHTML = rows.length ? rows.map(r => personLine(r, p.is_self && kind === 'followers' ? `<button class="btn ghost sm" data-rmf="${r.id}">Remove</button>` : '')).join('') : `<p class="muted pad">${kind === 'followers' ? 'No followers yet.' : 'Not following anyone yet.'}</p>`;
  } catch (e) { box.innerHTML = errBox(e); }
  bindBadges(s.body, id => rows.find(r => r.id === id));
  s.body.onclick = async e => {
    const r = e.target.closest('[data-rmf]'); if (r) { e.stopPropagation(); try { await people.removeFollower(r.dataset.rmf); r.closest('.person').remove(); toast('Follower removed'); } catch (err) { toast(friendly(err.message)); } return; }
    const row = e.target.closest('[data-user]'); if (row?.dataset.user) { s.close(); goProfile(row.dataset.user); }
  };
}
export async function followRequestsSheet(onChange) {
  const s = sheet(`<div class="plist" data-l><p class="muted small">Loading…</p></div>`, { title: 'Follow requests' });
  const load = async () => {
    try {
      const rows = await withBadges(await artists.requests());
      $('[data-l]', s.body).innerHTML = rows.length ? rows.map(r => personLine(r, `<div class="person-act"><button class="btn primary sm" data-acc="${r.id}">Accept</button><button class="btn ghost sm" data-dec="${r.id}">Decline</button></div>`)).join('')
        : '<p class="muted pad">No pending requests. Turn on “I approve each follower” in Privacy to review followers before they can follow you.</p>';
    } catch (e) { $('[data-l]', s.body).innerHTML = errBox(e); }
  };
  s.body.onclick = async e => {
    const b = e.target.closest('[data-acc],[data-dec]');
    if (b) { e.stopPropagation(); b.disabled = true; try { await artists.respond(b.dataset.acc || b.dataset.dec, !!b.dataset.acc); toast(b.dataset.acc ? 'Request accepted' : 'Request declined'); load(); onChange?.(); } catch (err) { b.disabled = false; toast(friendly(err.message)); } return; }
    const row = e.target.closest('[data-user]'); if (row?.dataset.user) { s.close(); goProfile(row.dataset.user); }
  };
  load();
}

/* =============================== edit profile =============================== */
export async function editProfileSheet(onSaved) {
  let mine; try { mine = (await people.mine()).profile; } catch (e) { return toast(friendly(e.message)); }
  if (!mine || !('musician_roles' in mine)) return toast('Artist profiles need the LumaLab 1.6.8 database update');
  let ownPublic = [], tracks = [];
  try { ownPublic = (await people.projects(mine.id)).filter(r => r.kind === 'own'); tracks = (await artists.items(mine.id)).filter(t => t.kind === 'track'); } catch { }
  let avatarUrl = mine.avatar_url, coverUrl = mine.cover_url;
  const soc = mine.social_links || {};
  const s = sheet(`<form class="dlg edit-prof" data-f>
    <div class="ep-images"><div class="ep-cover" data-cover>${coverUrl ? `<img src="${esc(coverUrl)}" alt="">` : ''}<button type="button" class="btn sm" data-pick="cover">${icon('upload')} Cover</button></div>
      <div class="ep-avatar">${avatar({ ...mine, avatar_url: avatarUrl }, 'xl')}<button type="button" class="btn sm" data-pick="avatar">${icon('upload')} Photo</button></div></div>
    <p class="small muted">JPG, PNG or WebP up to 10 MB — you crop and preview before anything is uploaded.</p>
    <div class="two"><label class="ctl"><span>Display name</span><input class="field" name="display_name" maxlength="60" value="${esc(mine.display_name || '')}" required></label>
      <label class="ctl"><span>Username <small data-uhint class="muted">3–20 · a–z 0–9 _ .</small></span><input class="field" name="username" maxlength="21" value="${esc(mine.username || '')}" autocapitalize="off" spellcheck="false" required></label></div>
    <div class="two"><label class="ctl"><span>Artist name</span><input class="field" name="artist_name" maxlength="60" value="${esc(mine.artist_name || '')}" placeholder="The name you release music under"></label>
      <label class="ctl"><span>Location (optional)</span><input class="field" name="location" maxlength="60" value="${esc(mine.location || '')}"></label></div>
    <label class="ctl"><span>Biography <small class="muted" data-bc>${(mine.bio || '').length}/300</small></span><textarea class="field" name="bio" rows="3" maxlength="300">${esc(mine.bio || '')}</textarea></label>
    <h4>What do you do in music?</h4>${rolePickerHtml(mine.musician_roles || [])}
    <div class="two"><label class="ctl"><span>Music genres <small class="muted">comma separated</small></span><input class="field" name="genres" value="${esc((mine.genres || []).join(', '))}" placeholder="OPM, R&B, Hip-hop"></label>
      <label class="ctl"><span>Instruments <small class="muted">comma separated</small></span><input class="field" name="instruments" value="${esc((mine.instruments || []).join(', '))}" placeholder="Vocals, Guitar"></label></div>
    <div class="two"><label class="ctl"><span>Featured project</span><select class="field" name="featured_project"><option value="">None</option>${ownPublic.map(r => `<option value="${esc(r.id)}" ${r.id === mine.featured_project ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select><small class="muted">Only your public projects can be featured.</small></label>
      <label class="ctl"><span>Featured track</span><select class="field" name="featured_track"><option value="">Newest song</option>${tracks.map(t => `<option value="${esc(t.id)}" ${t.id === mine.featured_track ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label></div>
    <h4>Accent colour</h4><div class="accents">${ACCENTS.map(c => `<button type="button" class="acc ${c === mine.accent_color ? 'on' : ''}" data-acc="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}<button type="button" class="acc none ${!mine.accent_color ? 'on' : ''}" data-acc="" aria-label="Default">✕</button><input type="color" class="acc-pick" value="${esc(isHexColor(mine.accent_color) ? mine.accent_color : '#e5342b')}" data-acc-pick aria-label="Custom colour"></div>
    <h4>Social &amp; portfolio links</h4><div class="two socials">${SOCIAL_PLATFORMS.map(([k, l]) => `<label class="ctl"><span>${esc(l)}</span><input class="field" name="soc_${k}" value="${esc(soc[k] || '')}" placeholder="https://" inputmode="url" autocapitalize="off" spellcheck="false"></label>`).join('')}</div>
    <div class="row-end sticky-save"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary">Save profile</button></div></form>`, { title: 'Edit profile', full: true });
  const f = $('[data-f]', s.body); let accent = mine.accent_color || '';
  bindRolePicker(f);
  f.bio.oninput = () => { $('[data-bc]', f).textContent = `${f.bio.value.length}/300`; };
  let ut = 0; f.username.oninput = () => { clearTimeout(ut); const v = normalizeUsername(f.username.value), h = $('[data-uhint]', f); const bad = usernameError(v); if (bad) { h.textContent = bad; h.className = 'warn'; return; } if (v === (mine.username || '').toLowerCase()) { h.textContent = 'This is your username'; h.className = 'muted'; return; } h.textContent = 'Checking…'; h.className = 'muted'; ut = setTimeout(async () => { try { const ok = await people.available(v); h.textContent = ok ? 'Available' : 'Taken'; h.className = ok ? 'ok' : 'warn'; } catch { h.textContent = ''; } }, 350); };
  f.addEventListener('click', async e => {
    const a = e.target.closest('[data-acc]'); if (a) { accent = a.dataset.acc; $$('[data-acc]', f).forEach(b => b.classList.toggle('on', b === a)); return; }
    const pk = e.target.closest('[data-pick]'); if (pk) {
      const kind = pk.dataset.pick, blob = await pickAndCrop(kind); if (!blob) return;
      pk.disabled = true; pk.textContent = 'Uploading…';
      try { const url = await artists.uploadImage(kind, blob); if (kind === 'cover') { coverUrl = url; $('[data-cover]', f).insertAdjacentHTML('afterbegin', `<img src="${esc(url)}" alt="">`); $$('[data-cover] img', f).slice(1).forEach(i => i.remove()); } else { avatarUrl = url; $('.ep-avatar .av', f).outerHTML = avatar({ ...mine, avatar_url: url }, 'xl'); } toast('Uploaded — save to apply'); }
      catch (err) { toast(friendly(err.message)); } finally { pk.disabled = false; pk.innerHTML = `${icon('upload')} ${kind === 'cover' ? 'Cover' : 'Photo'}`; }
    }
  });
  $('[data-acc-pick]', f).oninput = e => { accent = e.target.value; $$('[data-acc]', f).forEach(b => b.classList.remove('on')); };
  $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const un = normalizeUsername(f.username.value), bad = usernameError(un); if (bad) return toast(bad);
    const raw = Object.fromEntries(SOCIAL_PLATFORMS.map(([k]) => [k, f['soc_' + k].value.trim()]).filter(([, v]) => v));
    const social = cleanSocial(raw);
    const badLink = Object.keys(raw).find(k => !social[k]); if (badLink) return toast(`${(SOCIAL_PLATFORMS.find(x => x[0] === badLink) || [, badLink])[1]}: use an https:// link`);
    const roles = pickedRoles(f);
    const patch = {
      display_name: f.display_name.value.trim() || null, username: un, artist_name: f.artist_name.value.trim() || null, location: f.location.value.trim() || null,
      bio: f.bio.value.trim() || null, musician_roles: roles, genres: splitList(f.genres.value, 10), instruments: splitList(f.instruments.value, 12),
      social_links: social, accent_color: isHexColor(accent) ? accent : null, featured_project: f.featured_project.value || null, featured_track: f.featured_track.value || null,
      avatar_url: avatarUrl || null, cover_url: coverUrl || null,
    };
    const btn = $('button.primary', f); btn.disabled = true;
    try { await artists.update(patch); toast('Profile saved'); s.close(); if (un !== mine.username) go('profile', { view: 'profile', username: un }); else onSaved?.(); }
    catch (err) { toast(/duplicate|unique|taken/i.test(err.message) ? 'That username is taken' : friendly(err.message)); btn.disabled = false; }
  };
}

/* =============================== privacy =============================== */
export async function privacySheet(onSaved) {
  let mine, st;
  try { mine = (await people.mine()).profile; st = await artists.settings(); } catch (e) { return toast(friendly(e.message)); }
  const priv = mine.visibility === 'followers' && st.follow_policy === 'approval';
  const s = sheet(`<form class="dlg" data-f>
    <label class="switch-row"><span><b>Private account</b><small class="muted">Only approved followers see your music, projects and activity. You approve each follow request.</small></span><span class="switch"><input type="checkbox" role="switch" name="private" ${priv ? 'checked' : ''}><span></span></span></label>
    <label class="ctl"><span>Who can see my profile</span><select class="field" name="visibility">${[['public', 'Everyone'], ['followers', 'Followers only'], ['private', 'Only me']].map(([v, l]) => `<option value="${v}" ${mine.visibility === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="ctl"><span>Who can follow me</span><select class="field" name="follow_policy">${FOLLOW_POLICIES.map(([v, l]) => `<option value="${v}" ${st.follow_policy === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="ctl"><span>Who can invite me to projects</span><select class="field" name="invite_policy">${[['everyone', 'Everyone'], ['following', 'People I follow'], ['nobody', 'Nobody']].map(([v, l]) => `<option value="${v}" ${mine.invite_policy === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="small muted">LumaLab has no direct messages: people you collaborate with talk in each project's chat, which only project members can use.</p>
    <h4>Visible on my profile</h4>
    ${[['show_projects', 'Projects, production work and portfolio'], ['show_followers', 'My follower and following lists'], ['show_activity', 'Recent activity']].map(([k, l]) => `<label class="switch-row"><span>${l}</span><span class="switch"><input type="checkbox" role="switch" name="${k}" ${st[k] !== false ? 'checked' : ''}><span></span></span></label>`).join('')}
    <p class="small muted">Your e-mail address is never shown on your profile. Follower counts always show the real number.</p>
    <h4>Blocked accounts</h4><div class="plist" data-blocked><p class="muted small">Loading…</p></div>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary">Save</button></div></form>`, { title: 'Privacy' });
  const f = $('[data-f]', s.body);
  f.private.onchange = () => { if (f.private.checked) { f.visibility.value = 'followers'; f.follow_policy.value = 'approval'; } else { f.visibility.value = 'public'; f.follow_policy.value = 'everyone'; } };
  const loadBlocked = async () => { try { const b = await artists.blocked(); $('[data-blocked]', f).innerHTML = b.length ? b.map(r => `<div class="person mini">${avatar(r, 'sm')}<div class="person-meta"><b>@${esc(r.username || 'hidden')}</b></div><button type="button" class="btn ghost sm" data-unb="${r.id}">Unblock</button></div>`).join('') : '<p class="muted small">Nobody.</p>'; } catch (e) { $('[data-blocked]', f).innerHTML = errBox(e); } };
  f.addEventListener('click', async e => { const u = e.target.closest('[data-unb]'); if (u) { try { await people.unblock(u.dataset.unb); toast('Unblocked'); loadBlocked(); } catch (err) { toast(friendly(err.message)); } } });
  loadBlocked();
  $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    try {
      await artists.update({ visibility: f.visibility.value, invite_policy: f.invite_policy.value });
      await artists.saveSettings({ follow_policy: f.follow_policy.value, show_projects: f.show_projects.checked, show_followers: f.show_followers.checked, show_activity: f.show_activity.checked });
      toast('Privacy saved'); s.close(); onSaved?.();
    } catch (err) { toast(friendly(err.message)); }
  };
}

/* =============================== music / portfolio items =============================== */
export function itemSheet(item, onSaved) {
  // 1.7.7: one album / EP / portfolio editor at a time — repeated taps on "Add" reuse the open sheet
  const open = findSheet('portfolio-item'); if (open) return open;
  const isNew = !item.id; let audioUrl = item.audio_url || null, artUrl = item.artwork_url || null, dur = item.duration_s || null;
  // 1.6.9: songs come from LumaLab Studio only (Create → Publish music) — the portfolio can't take audio files any more
  const kinds = Object.entries(ITEM_KINDS).filter(([k]) => k !== 'track' || item.kind === 'track' && item.id);
  const s = sheet(`<form class="dlg" data-f>
    <label class="ctl"><span>Type</span><select class="field" name="kind">${kinds.map(([k, l]) => `<option value="${k}" ${k === item.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="ctl"><span>Title</span><input class="field" name="title" maxlength="120" required value="${esc(item.title || '')}"></label>
    <p class="small muted" data-audio>Music is published from your LumaLab Studio projects (Create → Publish music). Portfolio items hold artwork, text and links.</p>
    <div class="ctl"><span>Artwork <small class="muted">square, cropped before upload</small></span><div class="row-gap"><span class="art-prev" data-artprev>${artUrl ? `<img src="${esc(artUrl)}" alt="">` : ''}</span><button type="button" class="btn sm" data-pick-art>${icon('upload')} ${artUrl ? 'Replace' : 'Add artwork'}</button>${artUrl ? '<button type="button" class="btn ghost sm" data-rm-art>Remove</button>' : ''}</div></div>
    <label class="ctl"><span>Description</span><textarea class="field" name="description" rows="3" maxlength="1000">${esc(item.description || '')}</textarea></label>
    <div class="two"><label class="ctl"><span>Genre</span><input class="field" name="genre" maxlength="30" value="${esc(item.genre || '')}"></label>
      <label class="ctl"><span>Release date</span><input class="field" type="date" name="released_on" value="${esc(item.released_on || '')}"></label></div>
    <div class="two"><label class="ctl" data-credit><span>Your role / credit</span><input class="field" name="credit_role" maxlength="60" value="${esc(item.credit_role || '')}" placeholder="Producer, mixing, vocals…"></label>
      <label class="ctl"><span>Link (optional)</span><input class="field" name="url" inputmode="url" value="${esc(item.url || '')}" placeholder="https://"></label></div>
    <label class="switch-row"><span>Show on my profile</span><span class="switch"><input type="checkbox" role="switch" name="is_public" ${item.is_public === false ? '' : 'checked'}><span></span></span></label>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary">${isNew ? 'Publish' : 'Save'}</button></div></form>`, { title: isNew ? (item.kind === 'track' ? 'Publish a song' : 'Add to profile') : 'Edit', key: 'portfolio-item' });
  const f = $('[data-f]', s.body);
  const sync = () => { $('[data-audio]', f).hidden = !['beat_collection', 'composition', 'production'].includes(f.kind.value); };
  f.kind.onchange = sync; sync();
  f.addEventListener('click', async e => {
    if (e.target.closest('[data-pick-art]')) { const b = await pickAndCrop('artwork'); if (!b) return; try { artUrl = await artists.uploadImage('artwork', b); $('[data-artprev]', f).innerHTML = `<img src="${esc(artUrl)}" alt="">`; } catch (err) { toast(friendly(err.message)); } }
    if (e.target.closest('[data-rm-art]')) { artUrl = null; $('[data-artprev]', f).innerHTML = ''; }
  });
  $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const url = f.url.value.trim() ? normalizeLink(f.url.value) : null; if (f.url.value.trim() && !url) return toast('Links must be https://');
    const row = { id: item.id, kind: f.kind.value, title: f.title.value.trim(), description: f.description.value.trim() || null, genre: f.genre.value.trim() || null,
      released_on: f.released_on.value || null, credit_role: f.credit_role.value.trim() || null, url, artwork_url: artUrl, is_public: f.is_public.checked };
    void audioUrl; void dur; // 1.6.9: audio is never set from here (the database refuses it too)
    const btn = $('button.primary', f); btn.disabled = true;
    try { await artists.saveItem(row); toast(isNew ? 'Published' : 'Saved'); s.close(); onSaved?.(); } catch (err) { btn.disabled = false; toast(friendly(err.message)); }
  };
}

/* =============================== verification =============================== */
export async function verificationSheet(p) {
  const s = sheet(`<div data-mine><p class="muted small">Loading…</p></div>`, { title: 'Official verification' });
  let apps = []; try { apps = await artists.myApplications(); } catch (e) { $('[data-mine]', s.body).innerHTML = errBox(e); return; }
  const open = new Set(apps.filter(a => ['pending', 'under_review'].includes(a.status)).map(a => a.category));
  $('[data-mine]', s.body).innerHTML = `${apps.length ? `<h4>Your applications</h4><div class="plist">${apps.map(a => `<div class="vrow card"><div><b>${esc((VERIFY_CATEGORIES.find(c => c[0] === a.category) || [, a.category])[1])}</b><small class="muted">Sent ${esc(fmtDay(a.created_at))}${a.review_note ? ' · ' + esc(a.review_note) : ''}</small></div><span class="vstatus ${a.status}">${esc(VERIFY_STATUS[a.status])}</span>${a.status === 'pending' ? `<button class="btn ghost sm" data-wd="${a.id}">Withdraw</button>` : ''}</div>`).join('')}</div>` : ''}
    <form class="dlg" data-f><p class="small muted">LumaLab administrators review every application. A verified badge confirms you are the artist you say you are — it can't be bought or self-assigned.</p>
    <label class="ctl"><span>Category</span><select class="field" name="category">${VERIFY_CATEGORIES.map(([k, l]) => `<option value="${k}" ${open.has(k) ? 'disabled' : ''}>${l}${open.has(k) ? ' — already applied' : ''}</option>`).join('')}</select></label>
    <div class="two"><label class="ctl"><span>Artist name</span><input class="field" name="artist_name" maxlength="60" required value="${esc(p.artist_name || p.display_name || '')}"></label>
      <label class="ctl"><span>Username</span><input class="field" value="@${esc(p.username)}" disabled></label></div>
    <label class="ctl"><span>Biography</span><textarea class="field" name="bio" rows="3" maxlength="1000">${esc(p.bio || '')}</textarea></label>
    <label class="ctl"><span>Original music links <small class="muted">one per line · required</small></span><textarea class="field" name="music_links" rows="2" placeholder="https://open.spotify.com/…"></textarea></label>
    <label class="ctl"><span>Portfolio links <small class="muted">one per line</small></span><textarea class="field" name="portfolio_links" rows="2" placeholder="https://"></textarea></label>
    <label class="ctl"><span>Why should you be verified?</span><textarea class="field" name="reason" rows="3" maxlength="1000" required></textarea></label>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Close</button><button class="btn primary">Send application</button></div></form>`;
  const f = $('[data-f]', s.body);
  s.body.onclick = async e => { const w = e.target.closest('[data-wd]'); if (w) { try { await artists.withdraw(w.dataset.wd); toast('Application withdrawn'); s.close(); verificationSheet(p); } catch (err) { toast(friendly(err.message)); } } };
  $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const lines = v => v.split(/\n+/).map(x => x.trim()).filter(Boolean).map(x => normalizeLink(x) || x);
    const a = { category: f.category.value, artist_name: f.artist_name.value.trim(), bio: f.bio.value.trim() || null, music_links: lines(f.music_links.value), portfolio_links: lines(f.portfolio_links.value), reason: f.reason.value.trim() };
    const bad = verificationError(a); if (bad) return toast(bad);
    try { await artists.apply(a); toast('Application sent — you’ll get a notification when it’s reviewed'); s.close(); } catch (err) { toast(friendly(err.message)); }
  };
}
export async function reviewQueueSheet() {
  const s = sheet(`<div class="seg-tabs">${[['pending', 'Pending'], ['under_review', 'Under review'], ['', 'All']].map(([k, l], i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-st="${k}">${l}</button>`).join('')}</div><div class="plist" data-l></div>`, { title: 'Verification requests', full: true });
  let st = 'pending', rows = [];
  const load = async () => {
    const box = $('[data-l]', s.body); box.innerHTML = '<p class="muted small">Loading…</p>';
    try {
      rows = await artists.queue(st);
      box.innerHTML = rows.length ? rows.map(r => `<div class="card vq"><div class="person mini">${avatar(r)}<div class="person-meta"><b>${esc(r.artist_name)}</b><small class="muted">@${esc(r.username || '')} · ${esc((VERIFY_CATEGORIES.find(c => c[0] === r.category) || [, r.category])[1])} · ${esc(fmtDay(r.created_at))}</small></div><span class="vstatus ${r.status}">${esc(VERIFY_STATUS[r.status])}</span></div>
        ${r.bio ? `<p class="small">${esc(r.bio)}</p>` : ''}<p class="small"><b>Reason:</b> ${esc(r.reason)}</p>
        <p class="small">${[...r.music_links.map(u => ['Music', u]), ...r.portfolio_links.map(u => ['Portfolio', u])].map(([k, u]) => `<a class="link" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${k}: ${esc(u.replace(/^https:\/\//, '').slice(0, 48))}</a>`).join('<br>')}</p>
        ${['pending', 'under_review'].includes(r.status) ? `<input class="field" data-note="${r.id}" maxlength="500" placeholder="Note to the applicant (optional)"><div class="row-gap"><button class="btn primary sm" data-rv="approved" data-id="${r.id}">Approve</button>${r.status === 'pending' ? `<button class="btn sm" data-rv="under_review" data-id="${r.id}">Mark under review</button>` : ''}<button class="btn ghost sm" data-rv="rejected" data-id="${r.id}">Reject</button><button class="btn ghost sm" data-viewprof="${esc(r.username || '')}">View profile</button></div>` : `<small class="muted">${esc(r.review_note || '')}</small>`}</div>`).join('') : '<p class="muted pad">No requests here.</p>';
    } catch (e) { box.innerHTML = errBox(e); }
  };
  s.body.onclick = async e => {
    const t = e.target.closest('[data-st]'); if (t) { st = t.dataset.st; $$('[data-st]', s.body).forEach(b => b.classList.toggle('on', b === t)); return load(); }
    const v = e.target.closest('[data-viewprof]'); if (v?.dataset.viewprof) { s.close(); return goProfile(v.dataset.viewprof); }
    const b = e.target.closest('[data-rv]'); if (!b) return;
    if (b.dataset.rv !== 'under_review' && !(await confirmDlg(b.dataset.rv === 'approved' ? 'Approve and issue the badge?' : 'Reject this application?', 'The applicant gets a notification.', { ok: b.dataset.rv === 'approved' ? 'Approve' : 'Reject', danger: b.dataset.rv === 'rejected' }))) return;
    try { await artists.review(b.dataset.id, b.dataset.rv, $(`[data-note="${b.dataset.id}"]`, s.body)?.value.trim()); toast({ approved: 'Approved — badge issued', rejected: 'Rejected', under_review: 'Marked under review' }[b.dataset.rv]); load(); } catch (err) { toast(friendly(err.message)); }
  };
  load();
}
async function badgeAdminSheet(p, priv, onChange) {
  const held = new Set(sortBadges(p.badges).map(b => b.badge));
  const cats = ['authority', 'verified', 'community', 'specialty'];
  const s = sheet(`<p class="small muted">Badges for @${esc(p.username)}. ${priv.owner ? 'As the owner you can also appoint administrators, moderators and staff.' : 'Only the owner can appoint administrators, moderators and staff.'} The Founder badge belongs to the owner's account only.</p>
    ${cats.map(c => `<h4>${esc(BADGE_CATEGORIES[c])}</h4><div class="bdg-admin">${Object.keys(BADGES).filter(k => BADGES[k][1] === c).map(k => {
      const ok = canGrant(k, priv); return `<label class="bdg-opt ${ok ? '' : 'locked'}">${badgeSvg(k)}<span>${esc(badgeName(k))}</span><span class="switch"><input type="checkbox" role="switch" data-b="${k}" ${held.has(k) ? 'checked' : ''} ${ok ? '' : 'disabled'}><span></span></span></label>`;
    }).join('')}</div>`).join('')}`, { title: 'Manage badges', full: true });
  s.body.onchange = async e => {
    const i = e.target.closest('[data-b]'); if (!i) return; i.disabled = true;
    try { if (i.checked) await artists.grant(p.id, i.dataset.b); else await artists.revoke(p.id, i.dataset.b); toast(`${badgeName(i.dataset.b)} ${i.checked ? 'issued' : 'removed'}`); onChange?.(); }
    catch (err) { i.checked = !i.checked; toast(friendly(err.message)); } finally { i.disabled = false; }
  };
}

/* =============================== Discover Artists =============================== */
export async function mountDiscover(el, body, u) {
  body.innerHTML = `<label class="searchbar">${icon('search')}<input class="field" type="search" data-q placeholder="Search artists, @usernames, roles or genres" aria-label="Search by username, artist name, specialty or genre" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></label>
    <div class="chips disc-filters" role="tablist">${DISCOVER_FILTERS.map(([k, l], i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-filter="${k}">${l}</button>`).join('')}</div>
    <div class="disc-grid" data-results></div><div class="row-center"><button class="btn ghost sm" data-more hidden>Load more</button></div>`;
  const inp = $('[data-q]', body), res = $('[data-results]', body), more = $('[data-more]', body);
  let q = '', filter = '', offset = 0, token = 0, timer = 0, rows = [];
  const card = r => `<article class="disc-card card" data-user="${esc(r.username)}" ${isHexColor(r.accent_color) ? `style="--pa:${r.accent_color}"` : ''}>
    <div class="dc-cover">${r.cover_url ? `<img src="${esc(r.cover_url)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</div>
    <div class="dc-body">${avatar(r, 'lg')}<h3><span>${esc(r.display_name || r.username)}</span>${badgeRow(r, { max: 3 })}</h3><small class="muted">@${esc(r.username)}${r.artist_name ? ' · ' + esc(r.artist_name) : ''}</small>
      ${roleTags(r.musician_roles, 3)}
      ${r.featured ? `<p class="small dc-feat">${icon('play')} ${esc(r.featured)}</p>` : ''}
      <div class="dc-foot"><small class="muted">${fmtCount(r.followers)} followers</small>${r.id === u.id ? '<span class="chip sm">You</span>' : `<button class="btn sm ${r.i_follow ? 'ghost' : 'primary'}" data-dfollow="${r.id}" data-on="${r.i_follow ? 1 : 0}">${r.i_follow ? 'Following' : 'Follow'}</button>`}</div></div></article>`;
  const run = async (append = false) => {
    const my = ++token; if (!append) { offset = 0; rows = []; res.innerHTML = '<p class="muted small">Searching…</p>'; } more.hidden = true;
    try {
      const got = await artists.discover(q, filter, offset, 24); if (my !== token) return;
      rows.push(...got); if (!append) res.innerHTML = '';
      res.insertAdjacentHTML('beforeend', got.map(card).join(''));
      if (!append && !got.length) res.innerHTML = `<p class="muted pad">No artists found${q ? ` for “${esc(q)}”` : ''}.</p>`;
      offset += got.length; more.hidden = got.length < 24;
    } catch (e) {
      if (my !== token) return;
      // database without 1.6.8: fall back to the 1.5 username search
      if (/1\.6\.8/.test(friendly(e.message)) && q) { try { const r = await people.search(q, 0, 20); res.innerHTML = r.map(x => card({ ...x, followers: 0 })).join('') || '<p class="muted pad">No one matches.</p>'; return; } catch { } }
      res.innerHTML = errBox(e);
    }
  };
  bindBadges(body, id => rows.find(r => r.id === id));
  inp.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { q = inp.value.trim(); run(); }, 280); };
  more.onclick = () => run(true);
  body.onclick = async e => {
    const fl = e.target.closest('[data-filter]'); if (fl) { filter = fl.dataset.filter; $$('[data-filter]', body).forEach(b => b.classList.toggle('on', b === fl)); return run(); }
    const fb = e.target.closest('[data-dfollow]'); if (fb) {
      e.stopPropagation(); fb.disabled = true;
      try {
        if (fb.dataset.on === '1') { await people.unfollow(fb.dataset.dfollow); fb.dataset.on = 0; fb.textContent = 'Follow'; fb.className = 'btn sm primary'; }
        else { const r = await artists.follow(fb.dataset.dfollow); if (r === 'requested') { fb.textContent = 'Requested'; fb.className = 'btn sm ghost'; fb.dataset.on = 'r'; toast('Follow request sent'); } else { fb.dataset.on = 1; fb.textContent = 'Following'; fb.className = 'btn sm ghost'; } }
      } catch (err) { toast(friendly(err.message)); } finally { fb.disabled = fb.dataset.on === 'r'; }
      return;
    }
    const c = e.target.closest('[data-user]'); if (c) goProfile(c.dataset.user);
  };
  run(); setTimeout(() => inp.focus(), 50);
}
export { withVerified };
