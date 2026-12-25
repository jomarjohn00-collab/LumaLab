// 1.6.9 Home music feed + release pages + Library release sections. Everything shown here comes from the database's
// visibility rules (public / followers only / private / unlisted / drafts — supabase/migrations/…_v169_releases.sql);
// counts are counted there, never stored. Published public releases appear automatically: there is no second "post".
// Performance (low-end Android): sections load only when scrolled near (IntersectionObserver), artwork is lazy-loaded
// and decoded off the main thread, the main feed pages with a keyset cursor (chronological) or offsets (ranked), and
// nothing animates or polls while hidden.
import { $, $$, esc, icon, toast, sheet, menu, confirmDlg } from './dom.js';
import { app } from '../state.js';
import {
  FEED_SECTIONS, ARTIST_SECTIONS, FEED_FILTERS, RELEASE_KINDS, VISIBILITY, CONTENT_TYPES, CREDIT_ROLES, fmtCount, fmtDur, cursorOf, mergePage, hasMore, releaseUrl, isArtistFilter,
} from '../model/publishing.js';
import { playRelease, onPlayerChange, state as playerState } from './player.js';
import { relTime } from '../model/social-rules.js';
import { t } from '../i18n.js';

const data = () => import('../releases.js');
const cloudOn = () => !!(window.LUMALAB_CONFIG?.SUPABASE_URL || window.LUMALAB_TEST_CLOUD);
const go = v => app.emit('navigate', v);
const vb = r => (r.verified ? `<span class="vwrap" title="Verified">${icon('verified')}</span>` : '');
const av = (p, cls = '') => `<span class="av ${cls}">${p?.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" loading="lazy" decoding="async">` : `<b>${esc(((p?.display_name || p?.username || '?').trim()[0] || '?').toUpperCase())}</b>`}</span>`;
const art = (r, cls = '') => `<span class="rel-art ${cls}" style="--c:${artColor(r.id)}">${r.artwork_url ? `<img src="${esc(r.artwork_url)}" alt="" loading="lazy" decoding="async">` : icon(r.content_type === 'beat' ? 'drums' : 'master')}</span>`;
const artColor = id => ['#f31b2c', '#ff7a1a', '#8b5cff', '#14c8d8', '#2bd98f', '#ff5cc8', '#3d8bff'][[...String(id || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % 7];
const byId = new Map(); // release id -> row (cards on screen)
const remember = list => { for (const r of list) byId.set(r.id, r); return list; };
async function signedIn() { const m = await data(); return m.signedInUser(); }
async function needSignIn(what = 'do that') { const u = await signedIn(); if (u) return u; toast(`Sign in to ${what}`); go('account'); return null; }

/* ---------------- cards ---------------- */
function actions(r, { compact = false } = {}) {
  const playing = playerState().releaseId === r.id && playerState().playing;
  return `<div class="rel-actions" data-rid="${esc(r.id)}">
    <button class="ra ${r.i_like ? 'on' : ''}" data-ra="like" aria-label="${r.i_like ? 'Unlike' : 'Like'}" aria-pressed="${!!r.i_like}">${icon('heart')}<span>${fmtCount(r.likes)}</span></button>
    <button class="ra" data-ra="comment" aria-label="Comments">${icon('chat')}<span>${fmtCount(r.comments)}</span></button>
    <button class="ra" data-ra="share" aria-label="Share">${icon('share')}${compact ? '' : `<span>${fmtCount(r.shares)}</span>`}</button>
    <span class="spacer"></span>
    <button class="ra ra-play ${playing ? 'on' : ''}" data-ra="play" aria-label="${playing ? 'Pause' : 'Play'}">${icon(playing ? 'pause' : 'play')}</button>
    <button class="ra" data-ra="more" aria-label="More options">${icon('more')}</button></div>`;
}
export function songCard(r) {
  return `<article class="rel-card song" data-rel="${esc(r.id)}">
    <button class="rel-open" data-open-rel="${esc(r.id)}" aria-label="Open ${esc(r.title)}">${art(r)}<i class="rel-dur">${fmtDur(r.duration_s)}</i></button>
    <div class="rel-body"><button class="rel-title" data-open-rel="${esc(r.id)}">${esc(r.title)}</button>
      <button class="rel-artist" data-artist="${esc(r.username || '')}">${esc(r.artist_name || r.display_name || r.username || '')}${vb(r)}</button>
      <div class="rel-tags">${r.kind !== 'single' ? `<span class="tag">${RELEASE_KINDS[r.kind]?.label}</span>` : ''}${r.genre ? `<span class="tag">${esc(r.genre)}</span>` : ''}${r.content_type && r.content_type !== 'song' ? `<span class="tag">${esc(CONTENT_TYPES[r.content_type])}</span>` : ''}</div>
      ${r.caption ? `<p class="rel-cap">${esc(r.caption)}</p>` : ''}
      ${actions(r, { compact: true })}</div></article>`;
}
export function albumCard(r) {
  return `<article class="rel-card album" data-rel="${esc(r.id)}">
    <button class="rel-open" data-open-rel="${esc(r.id)}" aria-label="Open ${esc(r.title)}">${art(r)}</button>
    <div class="rel-body"><button class="rel-title" data-open-rel="${esc(r.id)}">${esc(r.title)}</button>
      <button class="rel-artist" data-artist="${esc(r.username || '')}">${esc(r.artist_name || r.username || '')}${vb(r)}</button>
      <small class="muted">${RELEASE_KINDS[r.kind]?.label} · ${r.track_count} track${r.track_count === 1 ? '' : 's'} · ${esc(dateOf(r))}</small>
      ${r.description ? `<p class="rel-cap">${esc(r.description)}</p>` : ''}
      ${actions(r, { compact: true })}</div></article>`;
}
/** artist feed post: profile picture, username, badges, caption and the release artwork */
export function postCard(r) {
  return `<article class="rel-post card" data-rel="${esc(r.id)}">
    <header><button class="post-who" data-artist="${esc(r.username || '')}">${av(r)}<span><b>${esc(r.display_name || r.artist_name || r.username || '')}${vb(r)}<span class="bdg-slot" data-bdg-uid="${esc(r.user_id)}"></span></b><small class="muted">@${esc(r.username || '')} · ${esc(relTime(r.published_at || r.created_at))}</small></span></button>
      ${r.i_follow || r.is_owner ? '' : `<button class="btn sm" data-follow="${esc(r.user_id)}">Follow</button>`}</header>
    ${r.caption ? `<p class="post-cap">${esc(r.caption)}</p>` : ''}
    <button class="post-art" data-open-rel="${esc(r.id)}">${art(r, 'big')}<span class="post-meta"><b>${esc(r.title)}</b><small>${esc(r.artist_name || '')} · ${RELEASE_KINDS[r.kind]?.label}${r.track_count > 1 ? ` · ${r.track_count} tracks` : ''} · ${fmtDur(r.duration_s)}</small></span></button>
    ${actions(r)}</article>`;
}
export function artistCard(a) {
  return `<article class="artist-card card" data-aid="${esc(a.id)}"><button class="ac-open" data-artist="${esc(a.username)}">${av(a, 'xl')}<b>${esc(a.artist_name || a.display_name || a.username)}${a.verified ? vb(a) : ''}</b><small class="muted">@${esc(a.username)} · ${fmtCount(a.followers)} follower${a.followers == 1 ? '' : 's'}</small>
    ${a.latest_title ? `<small class="ac-latest">${icon('master')} ${esc(a.latest_title)}</small>` : ''}</button>
    ${a.i_follow ? '<button class="btn sm" disabled>Following</button>' : `<button class="btn sm primary" data-follow="${esc(a.id)}">Follow</button>`}</article>`;
}
const dateOf = r => { const d = r.release_date || r.published_at; return d ? new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''; };
const cardFor = (r, section) => (section === 'community' ? postCard(r) : r.kind === 'single' ? songCard(r) : albumCard(r));

/* ---------------- Home ---------------- */
let feedState = null, io = null, unPlayer = null;
/**
 * Mount the music feed into `box` (Home). filter: All Music / Singles / Albums / EPs / Beats / Vocals / Instrumentals /
 * Artists / Producers; mode: 'for_you' (personalised) or 'latest' (chronological).
 */
export function mountHomeFeed(box) {
  io?.disconnect(); unPlayer?.();
  if (!cloudOn()) { box.innerHTML = `<section class="feed-local card"><h2>${icon('master')} Music on LumaLab</h2><p class="muted small">Publishing and the music feed need LumaLab cloud. This build runs in Local mode — everything you make stays on this device.</p></section>`; return; }
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem('lumalab.feed') || '{}'); } catch { return {}; } })();
  feedState = { filter: saved.filter || 'all', mode: saved.mode || 'for_you', list: [], cursor: null, offset: 0, more: true, loading: false };
  box.innerHTML = `<section class="feed" data-feed>
    <div class="sec-head"><h2>${t('Music')}</h2><button class="btn sm primary" data-publish>${icon('plus')} ${t('Publish music')}</button></div>
    <div class="chips feed-filters" role="tablist">${FEED_FILTERS.map(([k, l]) => `<button class="chip ${k === feedState.filter ? 'on' : ''}" data-ffilter="${k}" role="tab">${t(l)}</button>`).join('')}</div>
    <div data-sections></div>
    <div class="sec-head feed-main-head"><h2 data-main-title></h2><div class="seg-tabs feed-mode">${[['for_you', 'For You'], ['latest', 'Latest']].map(([k, l]) => `<button class="chip ${k === feedState.mode ? 'on' : ''}" data-fmode="${k}">${t(l)}</button>`).join('')}</div></div>
    <div class="feed-list" data-main></div><div class="feed-sentinel" data-sentinel><span class="muted small">Loading…</span></div>
  </section>`;
  io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => { for (const e of entries) if (e.isIntersecting) { const t = e.target; if (t.dataset.sentinel !== undefined) loadMain(box); else if (t.dataset.section && !t.dataset.loaded) { t.dataset.loaded = '1'; loadSection(t); } } }, { rootMargin: '400px 0px' }) : null;
  paintSections(box);
  bindFeed(box);
  unPlayer = onPlayerChange(() => syncPlayButtons(box));
}
function paintSections(box) {
  const f = feedState.filter, artistsOnly = isArtistFilter(f);
  const secs = FEED_SECTIONS.filter(([k]) => (artistsOnly ? ARTIST_SECTIONS.has(k) && (f !== 'producers' || k === 'recommended_producers') : true));
  $('[data-sections]', box).innerHTML = secs.map(([k, l]) => `<section class="feed-sec" data-section="${k}"><div class="sec-head"><h3>${t(l)}</h3></div><div class="feed-row ${k === 'community' ? 'posts' : ''}" data-row><div class="feed-skel"></div><div class="feed-skel"></div><div class="feed-skel"></div></div></section>`).join('');
  $('[data-main-title]', box).textContent = artistsOnly ? (f === 'producers' ? 'Producers' : 'Artists') : feedState.mode === 'latest' ? 'Latest' : 'Your feed';
  $('.feed-mode', box).hidden = artistsOnly;
  feedState.list = []; feedState.cursor = null; feedState.offset = 0; feedState.more = true; $('[data-main]', box).innerHTML = '';
  for (const s of $$('[data-section]', box)) { if (io) io.observe(s); else { s.dataset.loaded = '1'; loadSection(s); } }
  const sen = $('[data-sentinel]', box); sen.hidden = false; sen.innerHTML = '<span class="muted small">Loading…</span>';
  if (io) { io.unobserve(sen); io.observe(sen); } else loadMain(box);
}
async function loadSection(sec) {
  const k = sec.dataset.section, row = $('[data-row]', sec), m = await data();
  try {
    if (ARTIST_SECTIONS.has(k)) {
      const list = await m.artists(k, { limit: 10 });
      row.innerHTML = list.length ? list.map(artistCard).join('') : '<p class="muted small feed-empty">No artists here yet.</p>';
    } else {
      const list = remember(await m.feed(k, { filter: feedState.filter, limit: 10 }));
      row.innerHTML = list.length ? list.map(r => cardFor(r, k)).join('') : `<p class="muted small feed-empty">${k === 'for_you' ? 'Follow artists and like songs to shape this.' : 'Nothing here yet.'}</p>`;
      row._list = list;
    }
  } catch (e) { row.innerHTML = `<p class="warn small feed-empty">${esc(e.message)}</p>`; }
}
async function loadMain(box) {
  const st = feedState; if (!st || st.loading || !st.more) return;
  st.loading = true;
  const sen = $('[data-sentinel]', box), main = $('[data-main]', box), m = await data(), LIMIT = 12;
  try {
    if (isArtistFilter(st.filter)) {
      const page = await m.artists(st.filter, { limit: LIMIT, offset: st.offset });
      st.offset += page.length; st.more = hasMore(page, LIMIT);
      main.insertAdjacentHTML('beforeend', page.map(artistCard).join(''));
    } else {
      const ranked = st.mode === 'for_you';
      const page = remember(await m.feed(ranked ? 'for_you' : 'latest', { filter: st.filter, limit: LIMIT, cursor: ranked ? null : st.cursor, offset: ranked ? st.offset : 0 }));
      const before = st.list.length; st.list = mergePage(st.list, page); st.offset += page.length; st.cursor = cursorOf(page) || st.cursor; st.more = hasMore(page, LIMIT);
      main.insertAdjacentHTML('beforeend', st.list.slice(before).map(r => postCard(r)).join(''));
      main._list = st.list;
    }
    if (!st.more) sen.innerHTML = `<span class="muted small">${main.children.length ? 'You’re all caught up.' : 'No music yet — be the first to publish!'}</span>`;
  } catch (e) { sen.innerHTML = `<span class="warn small">${esc(e.message)}</span> <button class="btn sm" data-retry-main>Retry</button>`; st.more = false; }
  st.loading = false;
  // the sentinel may still be on screen after a short page: keep going
  if (st.more && io) { io.unobserve(sen); io.observe(sen); } else if (st.more) loadMain(box);
}
function syncPlayButtons(root) {
  const ps = playerState();
  for (const b of $$('[data-ra=play]', root)) { const id = b.closest('[data-rid]')?.dataset.rid, on = ps.playing && ps.releaseId === id; b.classList.toggle('on', on); b.innerHTML = icon(on ? 'pause' : 'play'); b.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
}
function bindFeed(box) {
  box.addEventListener('click', async e => {
    const f = e.target.closest('[data-ffilter]'); if (f) { feedState.filter = f.dataset.ffilter; sessionStorage.setItem('lumalab.feed', JSON.stringify({ filter: feedState.filter, mode: feedState.mode })); $$('[data-ffilter]', box).forEach(b => b.classList.toggle('on', b === f)); return paintSections(box); }
    const md = e.target.closest('[data-fmode]'); if (md) { feedState.mode = md.dataset.fmode; sessionStorage.setItem('lumalab.feed', JSON.stringify({ filter: feedState.filter, mode: feedState.mode })); $$('[data-fmode]', box).forEach(b => b.classList.toggle('on', b === md)); return paintSections(box); }
    if (e.target.closest('[data-retry-main]')) { feedState.more = true; return loadMain(box); }
    if (e.target.closest('[data-publish]')) return import('./publish.js').then(m => m.openPublish());
  });
  bindReleaseActions(box);
}

/** shared handlers for cards anywhere (Home, Library, profile, release page) */
export function bindReleaseActions(root) {
  if (root._relBound) return; root._relBound = true;
  root.addEventListener('click', async e => {
    const o = e.target.closest('[data-open-rel]'); if (o) { e.preventDefault(); return openRelease({ id: o.dataset.openRel }); }
    const ar = e.target.closest('[data-artist]'); if (ar && ar.dataset.artist) return app.emit('navigate', { view: 'profile', route: { view: 'profile', username: ar.dataset.artist } });
    const fl = e.target.closest('[data-follow]'); if (fl) { if (!(await needSignIn('follow artists'))) return; fl.disabled = true; try { const { people } = await import('../social.js'); const r = await people.follow(fl.dataset.follow); fl.textContent = r === 'requested' ? 'Requested' : 'Following'; fl.classList.remove('primary'); } catch (err) { fl.disabled = false; toast(err.message); } return; }
    const a = e.target.closest('[data-ra]'); if (!a) return;
    const rid = a.closest('[data-rid]')?.dataset.rid, r = byId.get(rid); if (!r) return;
    const list = a.closest('[data-row],[data-main],[data-list],.rel-list')?._list || [r];
    return releaseAction(a.dataset.ra, r, a, list);
  });
}
async function releaseAction(act, r, btn, list = [r]) {
  const m = await data();
  if (act === 'play') return playRelease(r, list.length ? list : [r]);
  if (act === 'like') {
    if (!(await needSignIn('like music'))) return;
    try { const res = await m.toggleLike(r.id); r.i_like = res.liked; r.likes = res.likes; repaintActions(r); } catch (e) { toast(e.message); } return;
  }
  if (act === 'comment') return commentsSheet(r);
  if (act === 'share') return shareRelease(r);
  if (act === 'save') { if (!(await needSignIn('save music'))) return; try { const res = await m.toggleSave(r.id); r.i_saved = res.saved; toast(res.saved ? 'Saved to your Library' : 'Removed from saved'); } catch (e) { toast(e.message); } return; }
  if (act === 'more') return menu(btn, [
    { label: r.i_saved ? 'Remove from saved' : 'Save music', icon: 'star', action: () => releaseAction('save', r, btn) },
    { label: 'Open release', icon: 'master', action: () => openRelease({ id: r.id }) },
    ...(r.username ? [{ label: `View @${r.username}`, icon: 'user', action: () => app.emit('navigate', { view: 'profile', route: { view: 'profile', username: r.username } }) }] : []),
    ...(r.is_owner || r.i_follow ? [] : [{ label: 'Follow artist', icon: 'userPlus', action: async () => { if (!(await needSignIn('follow artists'))) return; try { const { people } = await import('../social.js'); const x = await people.follow(r.user_id); r.i_follow = x !== 'requested'; toast(x === 'requested' ? 'Follow request sent' : 'Following'); } catch (e) { toast(e.message); } } }]),
    { label: 'Copy link', icon: 'link', action: () => copyLink(r) },
    ...(r.is_owner ? [] : [{ label: 'Report', icon: 'flag', danger: true, action: () => reportReleaseSheet({ release_id: r.id }, r.title) }]),
  ]);
}
function repaintActions(r) {
  for (const el of $$(`[data-rid="${CSS.escape(r.id)}"]`)) {
    const like = $('[data-ra=like]', el); if (like) { like.classList.toggle('on', !!r.i_like); like.setAttribute('aria-pressed', !!r.i_like); $('span', like).textContent = fmtCount(r.likes); }
    const cm = $('[data-ra=comment] span', el); if (cm) cm.textContent = fmtCount(r.comments);
    const sh = $('[data-ra=share] span', el); if (sh) sh.textContent = fmtCount(r.shares);
  }
}
const linkOf = r => releaseUrl(location.origin + location.pathname, r);
async function copyLink(r) { try { await navigator.clipboard.writeText(linkOf(r)); toast('Link copied'); } catch { toast(linkOf(r)); } }
export async function shareRelease(r) {
  const m = await data(), url = linkOf(r);
  let channel = 'link';
  try { if (navigator.share) { await navigator.share({ title: `${r.title} — ${r.artist_name || ''} on LumaLab`, text: r.caption || 'Listen on LumaLab', url }); channel = 'system'; } else { await navigator.clipboard.writeText(url); toast('Link copied'); } }
  catch (e) { if (e?.name === 'AbortError') return; toast(url); }
  const n = await m.recordShare(r.id, channel); if (n != null && byId.has(r.id)) { byId.get(r.id).shares = n; repaintActions(byId.get(r.id)); }
}
export function reportReleaseSheet(target, label) {
  const s = sheet(`<form class="dlg"><p class="muted small">Reports go to LumaLab moderators. ${esc(label ? `“${label}”` : '')}</p>
    <label class="ctl"><span>Reason</span><select class="field" name="reason"><option value="inappropriate">Inappropriate content</option><option value="spam">Spam</option><option value="harassment">Harassment or hate</option><option value="impersonation">Impersonation / not their music</option><option value="other">Something else</option></select></label>
    <label class="ctl"><span>Details (optional)</span><textarea class="field" name="details" rows="3" maxlength="500"></textarea></label>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn danger">Report</button></div></form>`, { title: 'Report' });
  const f = $('form', s.body); $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => { e.preventDefault(); if (!(await needSignIn('report content'))) return; try { await (await data()).report({ ...target, reason: f.reason.value, details: f.details.value.trim() || null }); toast('Thanks — reported'); s.close(); } catch (err) { toast(err.message); } };
}

/* ---------------- comments ---------------- */
export async function commentsSheet(r) {
  const m = await data();
  const s = sheet(`<div class="comments"><div class="cm-list" data-cms><p class="muted small">Loading…</p></div>
    <form class="cm-form" data-cf><span class="cm-reply" data-replying hidden></span><input class="field" name="body" maxlength="1000" placeholder="Add a comment…" autocomplete="off"><button class="btn primary sm">Send</button></form></div>`, { title: `Comments · ${r.title}` });
  let parent = null;
  const load = async () => {
    const box = $('[data-cms]', s.body);
    try {
      const list = await m.comments(r.id), top = list.filter(c => !c.parent_id);
      const one = c => `<div class="cm ${c.parent_id ? 'reply' : ''}" data-cid="${esc(c.id)}">${av(c, 'sm')}<div><b>${esc(c.display_name || c.username || '')}${vb(c)}</b> <small class="muted">@${esc(c.username || '')} · ${esc(relTime(c.created_at))}</small><p>${esc(c.body)}</p>
        <div class="cm-acts">${c.parent_id ? '' : `<button class="link" data-reply="${esc(c.id)}" data-who="${esc(c.username || '')}">Reply</button>`}${c.can_delete ? `<button class="link" data-del="${esc(c.id)}">Delete</button>` : `<button class="link" data-rep="${esc(c.id)}">Report</button>`}</div></div></div>`;
      box.innerHTML = top.length ? top.map(c => one(c) + list.filter(x => x.parent_id === c.id).map(one).join('')).join('') : '<p class="muted small">No comments yet — say something nice.</p>';
    } catch (e) { box.innerHTML = `<p class="warn small">${esc(e.message)}</p>`; }
  };
  s.body.addEventListener('click', async e => {
    const rp = e.target.closest('[data-reply]'); if (rp) { parent = rp.dataset.reply; const t = $('[data-replying]', s.body); t.hidden = false; t.innerHTML = `Replying to @${esc(rp.dataset.who)} <button type="button" class="link" data-noreply>✕</button>`; $('[name=body]', s.body).focus(); return; }
    if (e.target.closest('[data-noreply]')) { parent = null; $('[data-replying]', s.body).hidden = true; return; }
    const d = e.target.closest('[data-del]'); if (d) { if (!(await confirmDlg('Delete comment?', 'It is removed for everyone.', { ok: 'Delete', danger: true }))) return; try { await m.deleteComment(d.dataset.del); r.comments = Math.max(0, (r.comments || 1) - 1); repaintActions(r); load(); } catch (err) { toast(err.message); } return; }
    const rep = e.target.closest('[data-rep]'); if (rep) return reportReleaseSheet({ comment_id: rep.dataset.rep, release_id: r.id }, 'comment');
  });
  $('[data-cf]', s.body).onsubmit = async e => {
    e.preventDefault(); const inp = $('[name=body]', s.body), body = inp.value.trim(); if (!body) return;
    if (!(await needSignIn('comment'))) return;
    try { const res = await m.addComment(r.id, body, parent); r.comments = res.comments; repaintActions(r); inp.value = ''; parent = null; $('[data-replying]', s.body).hidden = true; load(); } catch (err) { toast(err.message); }
  };
  load();
}

/* ---------------- release page (album tracklist / single) ---------------- */
export async function openRelease({ id = null, token = null } = {}) {
  const m = await data();
  const s = sheet('<div class="rel-page" data-relpage><p class="muted pad">Loading…</p></div>', { title: 'Release', full: true, cls: 'rel-sheet' });
  const box = $('[data-relpage]', s.body);
  let full;
  try { full = await m.getRelease({ id, token }); } catch (e) { box.innerHTML = `<p class="warn pad">${esc(e.message)}</p>`; return; }
  if (!full?.release) { box.innerHTML = '<p class="muted pad">This release isn’t available — it may be private, for followers only, or removed.</p>'; return; }
  const r = full.release; r.share_token = full.share_token; remember([r]);
  const tracks = full.tracks || [];
  const credits = c => CREDIT_ROLES.filter(([k]) => (c?.[k] || []).length).map(([k, l]) => `<div class="cred"><small class="muted">${l}</small><span>${esc(c[k].join(', '))}</span></div>`).join('');
  box.innerHTML = `<header class="rp-head">${art(r, 'xl')}<div class="rp-meta"><small class="muted">${RELEASE_KINDS[r.kind]?.label || ''}${r.genre ? ' · ' + esc(r.genre) : ''}${r.mood ? ' · ' + esc(r.mood) : ''}${r.language ? ' · ' + esc(r.language) : ''}</small>
      <h1>${esc(r.title)}</h1><button class="rel-artist big" data-artist="${esc(r.username || '')}">${av(r, 'sm')} ${esc(r.artist_name || r.username || '')}${vb(r)}</button>
      ${(r.featured_artists || []).length ? `<small class="muted">feat. ${esc(r.featured_artists.join(', '))}</small>` : ''}
      <small class="muted">${esc(dateOf(r))}${r.track_count ? ` · ${r.track_count} track${r.track_count === 1 ? '' : 's'}` : ''}${r.duration_s ? ' · ' + fmtDur(r.duration_s) : ''}${r.is_owner ? ` · ${VISIBILITY[r.visibility]?.label}${r.status === 'draft' ? ' · Draft' : ''}` : ''}</small></div></header>
    ${full.preview_only ? `<div class="banner glass"><div><b>Sign in to listen</b><small>This release was shared with you by link.</small></div><button class="btn primary sm" data-signin>Sign in</button></div>` : ''}
    ${r.caption ? `<p class="rp-cap">${esc(r.caption)}</p>` : ''}
    ${full.preview_only ? '' : `<div class="rp-bar">${tracks.length ? `<button class="btn primary" data-playall>${icon('play')} Play</button>` : ''}${'likes' in r ? actions(r) : ''}</div>`}
    <ol class="rp-tracks rel-list">${tracks.map(t => `<li class="rp-track" data-tid="${esc(t.id)}"><button class="rp-tplay" data-tplay="${esc(t.id)}" ${t.path ? '' : 'disabled'} aria-label="Play ${esc(t.title)}"><span class="tl-pos">${t.position}</span>${icon('play')}</button><div><b>${esc(t.title)}</b>${credits(t.credits)}</div><small class="muted">${fmtDur(t.duration_s)}</small></li>`).join('')}</ol>
    ${r.description ? `<section class="card"><h3>About this release</h3><p class="small">${esc(r.description)}</p></section>` : ''}
    ${credits(r.credits) ? `<section class="card"><h3>Credits</h3>${credits(r.credits)}</section>` : ''}
    <p class="small muted center">Made with LumaLab Studio</p>
    ${r.is_owner ? `<div class="row-gap wrap rp-owner"><button class="btn sm" data-own="vis">Who can see it</button>${r.status === 'draft' ? '<button class="btn sm primary" data-own="continue">Continue editing</button>' : '<button class="btn sm" data-own="unpublish">Unpublish (draft)</button>'}<button class="btn sm" data-own="copy">Copy link</button><button class="btn sm danger" data-own="delete">${icon('trash')} Delete</button></div>` : ''}`;
  bindReleaseActions(box);
  const relObj = { ...r };
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-signin]')) { s.close(); go('account'); return; }
    if (e.target.closest('[data-artist]')) { s.close(); return; }
    if (e.target.closest('[data-playall]')) return playRelease(relObj, [relObj], tracks[0]?.id);
    const tp = e.target.closest('[data-tplay]'); if (tp) return playRelease(relObj, [relObj], tp.dataset.tplay);
    const o = e.target.closest('[data-own]'); if (!o) return;
    const act = o.dataset.own;
    try {
      if (act === 'copy') return copyLink(r);
      if (act === 'continue') { s.close(); return (await import('./publish.js')).openPublish({ releaseId: r.id }); }
      if (act === 'unpublish') { if (!(await confirmDlg('Unpublish?', 'It goes back to your Draft Releases and disappears from feeds and your profile. Likes and comments are kept.', { ok: 'Unpublish' }))) return; await m.unpublish(r.id); toast('Moved to drafts'); s.close(); app.emit('releases-changed'); return; }
      if (act === 'delete') { if (!(await confirmDlg('Delete release?', 'The release, its likes and comments are deleted. Your Studio projects are not touched.', { ok: 'Delete', danger: true }))) return; await m.deleteRelease(r.id); toast('Release deleted'); s.close(); app.emit('releases-changed'); return; }
      if (act === 'vis') return menu(o, Object.entries(VISIBILITY).map(([k, v]) => ({ label: `${k === r.visibility ? '✓ ' : ''}${v.label}`, icon: 'eye', action: async () => { try { await m.setVisibility(r.id, k); r.visibility = k; toast(`Now: ${v.label}`); s.close(); openRelease({ id: r.id }); } catch (err) { toast(err.message); } } })));
    } catch (err) { toast(err.message); }
  });
}

/* ---------------- Library sections ---------------- */
export async function renderLibraryReleases(box, section) {
  if (!cloudOn()) { box.innerHTML = '<p class="muted pad">Releases need LumaLab cloud (this build is in Local mode).</p>'; return; }
  const m = await data();
  if (!(await m.signedInUser())) { box.innerHTML = `<div class="ap-empty"><p class="muted">Sign in to see your releases and liked music.</p><button class="btn sm primary" data-goacct>Sign in</button></div>`; $('[data-goacct]', box).onclick = () => go('account'); return; }
  try {
    const list = remember(await m.library(section));
    box.classList.add('rel-grid');
    box._list = list;
    const empty = { singles: 'No published singles yet.', albums: 'No albums yet. Combine Studio projects into an album with Publish music → Album.', eps: 'No EPs yet.', drafts: 'No draft releases.', liked: 'Songs you like show up here.', shared: 'Releases from projects you collaborated on show up here.' }[section] || 'Nothing here yet.';
    box.innerHTML = list.length ? list.map(r => (r.kind === 'single' ? songCard(r) : albumCard(r))).join('') : `<div class="ap-empty"><p class="muted">${empty}</p>${['singles', 'albums', 'eps', 'drafts'].includes(section) ? `<button class="btn sm primary" data-pubnew>${icon('plus')} Publish music</button>` : ''}</div>`;
    $('[data-pubnew]', box)?.addEventListener('click', () => import('./publish.js').then(x => x.openPublish()));
    bindReleaseActions(box);
  } catch (e) { box.innerHTML = `<p class="warn small">${esc(e.message)}</p>`; }
}

/** an artist's releases for the profile Music tab */
export async function renderArtistReleases(box, userId) {
  const m = await data();
  const list = remember(await m.artistReleases(userId));
  box._list = list;
  box.innerHTML = list.length ? list.map(r => (r.kind === 'single' ? songCard(r) : albumCard(r))).join('') : '';
  bindReleaseActions(box);
  return list.length;
}
