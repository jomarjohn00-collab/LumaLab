// Account screen (Supabase auth, profile, cloud projects, invitations), project sharing sheet and the AI assistant.
import { $, $$, esc, icon, toast, sheet, confirmDlg, fmtDate } from './dom.js';
import { app, openProject, saveProject } from '../state.js';
import { store } from '../store/db.js';
import { EFFECTS } from '../model/effects-def.js';
import { cloudConfigured, auth, profiles, projects as cloudProjects, shares, aiStatus, askAI, aiSettings } from '../cloud.js';
import { usernameError, normalizeUsername, ROLE_LABEL } from '../model/social-rules.js';

const go = v => app.emit('navigate', v);
let recovery = false, authSub = null, providersP = null;

export async function initAuthListener() {
  if (!cloudConfigured || authSub) return;
  try {
    authSub = await auth.onChange(ev => {
      if (ev === 'PASSWORD_RECOVERY') { recovery = true; go('account'); }
      if (ev === 'SIGNED_IN') { app.emit('signedin'); afterSignInRoute(); }
      if (ev === 'SIGNED_OUT') app.emit('signedout');
      if (['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(ev) && app.view === 'account') mountAccount($('#view'));
    });
  } catch (e) { console.warn('auth listener', e); }
}

/** 1.7.6: after signing in (password, Google or an e-mail link), continue where the user was going: an invite link
 * opened while signed out (#/join/<token>) */
let routedJoin = '';
function afterSignInRoute() {
  const join = sessionStorage.getItem('lumalab.pendingJoin');
  if (!join || routedJoin === join || app.view === 'join') return;
  routedJoin = join;
  setTimeout(() => app.emit('navigate', { view: 'join', route: { view: 'join', token: join } }), 0);
}

const localCard = `<section class="card glass"><h2>${icon('cloud')} Local mode</h2>
  <p>This build of LumaLab Studio isn't connected to a cloud account service, so sign-in, cloud projects, sharing and the AI assistant are switched off.</p>
  <p class="small muted">Everything else works fully on this device: your projects and recordings are stored privately in the browser/app storage and survive restarts. Use <b>Projects → Share / export .lumalab</b> to back up or move a project.</p>
  <p class="small muted">Developers: add <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> as repository variables and run <code>supabase/schema.sql</code> (see README → Cloud accounts).</p></section>`;

export async function mountAccount(el) {
  el.innerHTML = `<div class="account"><div class="sec-head"><h1>Account</h1></div><div data-body><p class="muted pad">Loading…</p></div></div>`;
  const body = $('[data-body]', el);
  if (!cloudConfigured) { body.innerHTML = localCard + aiCard(); bindAi(body); return; }
  let user = null;
  try { user = await auth.user(); } catch (e) { body.innerHTML = `<section class="card glass"><h2>Can't reach the account service</h2><p class="muted">${esc(e.message)}</p><button class="btn" data-retry>Try again</button></section>`; $('[data-retry]', body).onclick = () => mountAccount(el); return; }
  if (recovery && user) return renderRecovery(el, body);
  if (!user) return renderSignedOut(el, body);
  return renderSignedIn(el, body, user);
}

function renderRecovery(el, body) {
  body.innerHTML = `<section class="card glass"><h2>Set a new password</h2><form class="dlg" data-f>
    <label class="ctl"><span>New password</span><input class="field" type="password" name="p1" minlength="8" autocomplete="new-password" required></label>
    <label class="ctl"><span>Repeat password</span><input class="field" type="password" name="p2" minlength="8" autocomplete="new-password" required></label>
    <div class="row-end"><button class="btn primary">Save password</button></div></form></section>`;
  $('[data-f]', body).onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    if (f.p1.value !== f.p2.value) return toast('The passwords don\'t match');
    try { await auth.setPassword(f.p1.value); recovery = false; toast('Password updated'); mountAccount(el); } catch (err) { toast(err.message); }
  };
}

async function renderSignedOut(el, body) {
  let mode = el.dataset.authmode || 'in';
  const token = (el.dataset.rt = String(Math.random()));
  providersP ??= auth.providers().catch(() => ({}));
  const google = !!(await providersP).google;
  if (el.dataset.rt !== token) return; // a newer render started while we waited; never wipe what the user is typing
  const f = {
    in: `<label class="ctl"><span>Email</span><input class="field" type="email" name="email" autocomplete="email" required></label>
      <label class="ctl"><span>Password</span><input class="field" type="password" name="password" autocomplete="current-password" required></label>
      <div class="row-end"><button type="button" class="btn ghost sm" data-mode="reset">Forgot password?</button><button class="btn primary">Sign in</button></div>`,
    up: `<label class="ctl"><span>Username</span><input class="field" name="username" pattern="[A-Za-z0-9_.]{3,24}" title="3–24 letters, numbers, _ or ." autocomplete="username" required></label>
      <label class="ctl"><span>Email</span><input class="field" type="email" name="email" autocomplete="email" required></label>
      <label class="ctl"><span>Password (8+ characters)</span><input class="field" type="password" name="password" minlength="8" autocomplete="new-password" required></label>
      <h4 class="rp-title">What do you do in music?</h4><div data-roles></div>
      <div class="row-end"><button class="btn primary">Create account</button></div>`,
    reset: `<p class="small muted">We'll email you a link to set a new password.</p><label class="ctl"><span>Email</span><input class="field" type="email" name="email" autocomplete="email" required></label>
      <div class="row-end"><button class="btn primary">Send reset link</button></div>`,
  };
  body.innerHTML = `<section class="card glass auth">
    <div class="seg-tabs">${[['in', 'Sign in'], ['up', 'Create account'], ['reset', 'Reset password']].map(([k, l]) => `<button class="chip ${k === mode ? 'on' : ''}" data-mode="${k}">${l}</button>`).join('')}</div>
    ${google ? `<button class="btn google" data-google>${googleG} Continue with Google</button><div class="or"><span>or</span></div>` : ''}
    <form class="dlg" data-f>${f[mode]}</form><div data-msg></div>
    <p class="small muted">An account lets you keep projects in the cloud, open them on other devices, invite collaborators and use the AI assistant. Recording and editing never need an account.</p></section>${aiCard()}`;
  bindAi(body);
  let roleMod = null;
  if (mode === 'up') { roleMod = await import('./artist.js'); const r = $('[data-roles]', body); if (r) { r.innerHTML = roleMod.rolePickerHtml([]); roleMod.bindRolePicker(r); } }
  body.onclick = async e => {
    const m = e.target.closest('[data-mode]'); if (m) { el.dataset.authmode = m.dataset.mode; return renderSignedOut(el, body); }
    const gb = e.target.closest('[data-google]');
    if (gb) { gb.disabled = true; try { await auth.google(); if (window.Capacitor?.isNativePlatform?.()) toast('Finish signing in with Google in the browser — LumaLab opens again when you are done', 5000); } catch (err) { toast(err.message || 'Google sign-in failed'); } finally { setTimeout(() => { gb.disabled = false; }, 1500); } }
    const rs = e.target.closest('[data-resend]'); if (rs) { try { await auth.resend(rs.dataset.resend); toast('Verification email sent again'); } catch (err) { toast(err.message); } }
  };
  $('[data-f]', body).onsubmit = async e => {
    e.preventDefault(); const fm = e.target, msg = $('[data-msg]', body), btn = $('button.primary', fm); btn.disabled = true;
    try {
      if (mode === 'in') { await auth.signIn(fm.email.value.trim(), fm.password.value); toast('Signed in'); if (sessionStorage.getItem('lumalab.pendingJoin')) return afterSignInRoute(); return mountAccount(el); }
      if (mode === 'up') {
        const r = await auth.signUp(fm.email.value.trim(), fm.password.value, fm.username.value.trim(), roleMod ? roleMod.pickedRoles(body) : []);
        if (r.session) { toast('Account created'); return mountAccount(el); }
        msg.innerHTML = `<p class="ok">Check <b>${esc(fm.email.value)}</b> for a verification link, then sign in. <button class="btn ghost sm" data-resend="${esc(fm.email.value.trim())}">Resend email</button></p>`;
      }
      if (mode === 'reset') { await auth.forgot(fm.email.value.trim()); msg.innerHTML = `<p class="ok">If an account exists for <b>${esc(fm.email.value)}</b>, a reset link is on its way.</p>`; }
    } catch (err) { msg.innerHTML = `<p class="warn">${esc(/confirm/i.test(err.message) ? 'Your email isn\'t verified yet — open the link we sent you.' : err.message)}</p>`; }
    finally { btn.disabled = false; }
  };
}

async function renderSignedIn(el, body, user) {
  let prof = null; try { prof = await profiles.get(user.id); } catch { /* table missing */ }
  const verified = !!user.email_confirmed_at;
  const has15 = prof && 'visibility' in prof; // the 1.5 database migration adds bio / visibility / invite settings
  body.innerHTML = `${prof && !prof.username ? `<section class="card banner-note"><b>Choose a username</b><p class="small muted">People find and invite you by your @username. Your e-mail is never shown to anyone.</p></section>` : ''}<section class="card glass profile">
      <div class="prof-top"><label class="avatar" title="Change profile picture">${prof?.avatar_url ? `<img src="${esc(prof.avatar_url)}" alt="">` : icon('user')}<input type="file" accept="image/*" hidden data-avatar></label>
        <div class="prof-id"><b class="one-line" title="${esc(prof?.display_name || prof?.username || user.email)}">${esc(prof?.display_name || prof?.username || user.email)}</b>${prof?.username ? `<small class="muted one-line">@${esc(prof.username)}</small>` : ''}<small class="muted one-line" title="${esc(user.email)}">${esc(user.email)}</small><small class="muted one-line">Only you see your e-mail · ${verified ? 'verified' : '<span class="warn">not verified</span>'}</small></div>
        ${prof?.username || (prof && 'musician_roles' in prof) ? `<div class="prof-btns">${prof?.username ? `<button class="btn ghost sm" data-viewprofile>View profile</button>` : ''}${prof && 'musician_roles' in prof ? `<button class="btn primary sm" data-artist-edit>Edit artist profile</button>` : ''}</div>` : ''}</div>
      <form class="dlg" data-prof>
        <div class="two"><label class="ctl"><span>Username <small data-uhint class="muted">3–20 · a–z 0–9 _ .</small></span><input class="field" name="username" value="${esc(prof?.username || '')}" maxlength="21" autocapitalize="off" autocomplete="username" spellcheck="false" placeholder="yourname"></label>
        <label class="ctl"><span>Display name</span><input class="field" name="display_name" value="${esc(prof?.display_name || '')}" maxlength="60"></label></div>
        ${has15 ? `<label class="ctl"><span>Bio <small class="muted" data-biocount>${(prof.bio || '').length}/300</small></span><textarea class="field" name="bio" rows="2" maxlength="300">${esc(prof.bio || '')}</textarea></label>
        <div class="two"><label class="ctl"><span>Who can see my profile</span><select class="field" name="visibility">${[['public', 'Everyone'], ['followers', 'Followers only'], ['private', 'Only me']].map(([v, l]) => `<option value="${v}" ${prof.visibility === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="ctl"><span>Who can invite me</span><select class="field" name="invite_policy">${[['everyone', 'Everyone'], ['following', 'People I follow'], ['nobody', 'Nobody']].map(([v, l]) => `<option value="${v}" ${prof.invite_policy === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>`
        : '<p class="small muted">Bio, profile visibility and invitation settings appear once the LumaLab 1.5 database update has been run on this Supabase project.</p>'}
        <div class="row-end"><button class="btn primary sm">Save profile</button></div></form></section>
    <section class="card glass"><h2>${icon('cloud')} Cloud projects</h2><p class="small muted">Upload a project to open it on other devices or share it. Audio uploads once; later syncs only send changes.</p>
      <div class="row-gap">${app.project ? `<button class="btn primary sm" data-upload>${icon('upload')} Upload “${esc(app.project.name)}”</button>` : ''}<button class="btn ghost sm" data-refresh>Refresh</button><button class="btn ghost sm" data-cleanup title="Delete cloud audio that no project uses any more">Free up cloud space</button></div>
      <div class="cloud-list" data-cloud><p class="muted small">Loading…</p></div><div class="progress" hidden><i></i><span></span></div></section>
    <section class="card glass"><h2>Invitations</h2><div data-inv><p class="muted small">Loading…</p></div></section>
    <section class="card glass acc-badges"><h2>${icon('star')} Badges</h2><p class="small muted">Accept badges you're offered, apply for Verified, Beta Tester, Community or Platform Authority.</p>
      <div class="row-gap"><button class="btn sm" data-badges="mine">My badges &amp; offers</button><button class="btn sm" data-badges="apply">Apply for a badge</button><span data-issuer hidden><button class="btn sm" data-badges="give">Give a badge</button><button class="btn sm" data-badges="requests">Badge requests</button></span></div></section>
    ${aiCard()}
    <section class="card glass"><h2>Account settings</h2>
      <form class="dlg" data-pw><label class="ctl"><span>New password</span><input class="field" type="password" name="p" minlength="8" autocomplete="new-password" required></label><div class="row-end"><button class="btn sm">Change password</button></div></form>
      <div class="row-end"><button class="btn ghost" data-out>Sign out</button><button class="btn ghost danger" data-outall>Sign out on all devices</button></div></section>`;
  bindAi(body);
  const prog = $('.progress', body), step = (x, t) => { prog.hidden = false; $('i', prog).style.width = Math.round(x * 100) + '%'; $('span', prog).textContent = t; };
  const loadCloud = async () => {
    const box = $('[data-cloud]', body);
    try {
      const list = await cloudProjects.list();
      box.innerHTML = list.length ? list.map(r => `<div class="vrow glass"><div><b>${esc(r.name)}</b><small class="muted">${r.owner === user.id ? 'Yours' : `Shared with you · ${esc(ROLE_LABEL[r.role] || 'Collaborator')}`} · ${fmtDate(new Date(r.updated_at).getTime())}</small></div>
        <button class="btn ghost sm" data-dl="${esc(r.id)}">Open</button>${r.owner === user.id ? `<button class="icon-btn sm danger" data-rm="${esc(r.id)}" aria-label="Delete from cloud">${icon('trash')}</button>` : ''}</div>`).join('') : '<p class="muted small">No cloud projects yet.</p>';
    } catch (e) { box.innerHTML = `<p class="warn small">${esc(e.message)}${/relation|schema/i.test(e.message) ? ' — run supabase/schema.sql on the project.' : ''}</p>`; }
  };
  const loadInv = async () => {
    const box = $('[data-inv]', body);
    try {
      let l; try { const { collab } = await import('../social.js'); l = (await collab.received()).map(r => ({ ...r, name: r.project_name, from: r.inviter_username })); } catch { l = await shares.mine(); } // 1.3 database: e-mail invitations only
      box.innerHTML = l.length ? l.map(r => `<div class="vrow glass"><div><b>${esc(r.name)}</b><small class="muted">${esc(ROLE_LABEL[r.role] || r.role)} invite${r.from ? ` from @${esc(r.from)}` : ''} · ${fmtDate(new Date(r.created_at).getTime())}</small></div><button class="btn ghost sm" data-dec="${r.id}">Decline</button><button class="btn primary sm" data-acc="${r.id}">Accept</button></div>`).join('') : '<p class="muted small">No pending invitations.</p>';
    }
    catch (e) { box.innerHTML = `<p class="warn small">${esc(e.message)}</p>`; }
  };
  loadCloud(); loadInv();
  // 1.7.6: badges are one tap from Account (before they were only in the profile's ⋯ menu)
  import('../social.js').then(m => m.badgeHub.canIssue()).then(yes => { const x = $('[data-issuer]', body); if (x) x.hidden = !yes; }).catch(() => { });
  // 1.7.0: the account picture goes through the same crop + plain-insert upload as the artist profile
  $('[data-avatar]', body).onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const { cropSheet } = await import('./artist.js'), { imageFileError } = await import('../model/profile-rules.js');
      const bad = imageFileError(f); if (bad) return toast(bad);
      const blob = await cropSheet(f, 'avatar'); if (!blob) return;
      const url = await profiles.uploadAvatar(user.id, blob); await profiles.save(user.id, { ...prof, avatar_url: url }); toast('Profile picture updated'); mountAccount(el);
    } catch (err) { toast(err.message); }
  };
  // live username validation + availability (the database checks again on save)
  const uf = $('[data-prof] [name=username]', body), hint = $('[data-uhint]', body); let ut = 0, utok = 0;
  const setHint = (t, cls = 'muted') => { hint.textContent = t; hint.className = cls; };
  uf.oninput = () => {
    clearTimeout(ut); const v = normalizeUsername(uf.value), my = ++utok;
    if (!v || v === (prof?.username || '').toLowerCase()) return setHint(v ? 'This is your username' : '3–20 · a–z 0–9 _ .');
    const bad = usernameError(v); if (bad) return setHint(bad, 'warn');
    setHint('Checking…');
    ut = setTimeout(async () => { try { const { people } = await import('../social.js'); const okk = await people.available(v); if (my !== utok) return; if (okk === null || okk === undefined) setHint('Availability is checked when you save'); else setHint(okk ? `@${v} is available` : `@${v} is taken`, okk ? 'ok' : 'warn'); } catch { if (my === utok) setHint('Availability is checked when you save'); } }, 350);
  };
  const bio = $('[data-prof] [name=bio]', body); if (bio) bio.oninput = () => { $('[data-biocount]', body).textContent = `${bio.value.length}/300`; };
  $('[data-viewprofile]', body)?.addEventListener('click', () => app.emit('navigate', { view: 'profile', route: { view: 'profile', username: prof.username } }));
  $('[data-artist-edit]', body)?.addEventListener('click', async () => (await import('./artist.js')).editProfileSheet(() => mountAccount(el))); // 1.6.8
  $('[data-prof]', body).onsubmit = async e => {
    e.preventDefault(); const f = e.target, un = normalizeUsername(f.username.value);
    if (un && un !== (prof?.username || '').toLowerCase()) { const bad = usernameError(un); if (bad) return toast(bad); }
    const row = { ...prof, username: un || null, display_name: f.display_name.value.trim() };
    if (has15) Object.assign(row, { bio: f.bio.value.trim() || null, visibility: f.visibility.value, invite_policy: f.invite_policy.value });
    try { await profiles.save(user.id, row); toast('Profile saved'); mountAccount(el); } catch (err) { toast(/duplicate|unique|taken/i.test(err.message) ? 'That username is taken' : err.message); }
  };
  $('[data-pw]', body).onsubmit = async e => { e.preventDefault(); try { await auth.setPassword(e.target.p.value); e.target.reset(); toast('Password changed'); } catch (err) { toast(err.message); } };
  body.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    try {
      if (d.upload !== undefined) {
        b.disabled = true;
        try { await saveProject({ quiet: true }); await cloudProjects.upload(app.project, step); }
        catch (er) { prog.hidden = true; if (er.code === 'conflict') return (await import('./social.js')).conflictSheet(app.project); return toast(er.message || 'Upload failed'); } // 1.7.6: no unhandled rejection, progress bar hidden
        finally { b.disabled = false; }
        await store.saveProject(app.project); prog.hidden = true; toast('Uploaded to the cloud'); loadCloud();
      }
      if (d.cleanup !== undefined) { b.disabled = true; try { const n = await cloudProjects.cleanupOrphans(); toast(n ? `Removed ${n} unused audio file${n === 1 ? '' : 's'}` : 'Nothing to clean up'); } finally { b.disabled = false; } }
      if (d.refresh !== undefined) { loadCloud(); loadInv(); }
      if (d.badges) return (await import('./badges.js')).openBadges({ tab: d.badges });
      if (d.dl) { const local = await store.getProject(d.dl); if (local && !(await confirmDlg('Replace the copy on this device?', `“${local.name}” exists on this device. Opening the cloud version replaces it (the current one is kept in Version history).`, { ok: 'Use cloud version' }))) return; if (local) await store.addVersion(local, 'before cloud download'); const p = await cloudProjects.download(d.dl, step); await openProject(p); go('studio'); }
      if (d.rm) { if (!(await confirmDlg('Delete from cloud?', 'The copy on this device is not affected.', { ok: 'Delete', danger: true }))) return; const r = await cloudProjects.remove(d.rm); toast(`Deleted from cloud${r?.removed ? ` (and ${r.removed} audio file${r.removed === 1 ? '' : 's'})` : ''}`); const lp = await store.getProject(d.rm); if (lp?.cloud) { lp.cloud = null; await store.saveProject(lp); if (app.project?.id === lp.id) app.project.cloud = null; } loadCloud(); }
      if (d.acc || d.dec) { b.disabled = true; const res = await shares.respond(d.acc || d.dec, !!d.acc); toast(res === 'already_answered' ? 'You already answered this invitation' : d.acc ? 'Invitation accepted — tap Open on it in Cloud projects' : 'Invitation declined'); loadInv(); loadCloud(); }
      if (d.out !== undefined || d.outall !== undefined) { await auth.signOut(d.outall !== undefined); toast('Signed out'); mountAccount(el); }
    } catch (err) { toast(err.message); prog.hidden = true; }
  };
}

/** Projects menu → Invite collaborators (1.5: @username invites, roles, link, members; e-mail invites kept) */
export async function shareSheet(p) { return (await import('./social.js')).inviteSheet(p); }

/* ---------------- AI assistant ---------------- */
const TASKS = [['help', 'How do I…'], ['preset', 'Vocal preset'], ['mix', 'Mixing tips'], ['eq', 'EQ advice'], ['record', 'Recording help'], ['master', 'Mastering'], ['explain', 'Explain an effect'], ['organize', 'Organize project']];
const aiCard = () => `<section class="card glass ai"><h2>${icon('sparkle')} AI music assistant</h2><p class="small" data-aistatus>Checking configuration…</p><button class="btn sm" data-openai>Open assistant</button></section>`;
function bindAi(root) {
  const st = $('[data-aistatus]', root); if (!st) return;
  aiStatus().then(r => { st.textContent = r.text; st.className = 'small ' + (r.online ? 'ok' : 'muted'); $('[data-openai]', root).disabled = !r.ok; });
  $('[data-openai]', root).onclick = () => openAssistant();
}

export function projectContext(p = app.project) {
  if (!p) return null;
  return { name: p.name, bpm: p.bpm, key: p.key, scale: p.scale, signature: `${p.beatsPerBar}/${p.beatUnit}`,
    tracks: p.tracks.map(t => ({ name: t.name, type: t.type, volume: +t.volume.toFixed(2), pan: +t.pan.toFixed(2), mute: t.mute, solo: t.solo, preset: t.fxPreset || t.style?.name || '', effects: t.fx.filter(f => f.enabled).map(f => EFFECTS[f.type]?.name || f.type), clips: p.clips.filter(c => c.trackId === t.id).length })),
    master: { effects: p.master.fx.filter(f => f.enabled).map(f => EFFECTS[f.type]?.name || f.type), mastering: p.mastering.enabled ? `${p.mastering.preset} ${p.mastering.intensity}% → ${p.mastering.targetLufs} LUFS` : 'off' } };
}
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^#+\s*(.+)$/gm, '<b>$1</b>').replace(/^\s*[-*]\s+/gm, '• ').replace(/\n/g, '<br>');

export async function openAssistant(task = 'help') {
  const cfg = aiSettings.get();
  const s = sheet(`<div class="dlg assistant"><p class="small" data-st>Checking…</p>
    <div class="chips">${TASKS.map(([k, l]) => `<button class="chip ${k === task ? 'on' : ''}" data-task="${k}">${l}</button>`).join('')}</div>
    <textarea class="field" rows="3" maxlength="800" data-q placeholder="Ask anything — e.g. “how do I hear myself while recording?”, “my voice sounds muddy”, “what does a de-esser do?”"></textarea>
    <div class="row-end"><button class="btn primary" data-ask>${icon('sparkle')} Ask</button></div>
    <div class="ai-out" data-out></div>
    <details class="ai-set"><summary class="small">AI settings</summary>
      <label class="ctl"><span>Answer with</span><select class="field" data-prov>
        <option value="auto" ${cfg.provider !== 'offline' ? 'selected' : ''}>Best available (your key → server → free AI → offline help)</option>
        <option value="offline" ${cfg.provider === 'offline' ? 'selected' : ''}>Offline help only (no internet)</option></select></label>
      <label class="switch"><input type="checkbox" role="switch" data-free ${cfg.free === true ? 'checked' : ''}><span></span>Use the free public AI when there's no key (opt-in: your question is sent to the public pollinations.ai service)</label>
      <label class="ctl"><span>Your API key <small class="muted">(optional — OpenRouter or any OpenAI-compatible service; stored only on this device)</small></span><input class="field" type="password" data-key autocomplete="off" placeholder="sk-or-…" value="${esc(cfg.key || '')}"></label>
      <label class="ctl"><span>Endpoint <small class="muted">(empty = OpenRouter)</small></span><input class="field" data-url placeholder="https://openrouter.ai/api/v1/chat/completions" value="${esc(cfg.url || '')}"></label>
      <label class="ctl"><span>Model <small class="muted">(empty = automatic)</small></span><input class="field" data-model placeholder="openrouter/auto" value="${esc(cfg.model || '')}"></label>
      <div class="row-end"><button class="btn sm ghost" data-clearkey>Remove key</button><button class="btn sm primary" data-saveai>Save</button></div>
    </details>
    <p class="small muted">Your question and a summary of the open project (track names, effects, tempo, key — no audio) are sent to the AI service shown above; offline help never leaves the device.</p></div>`, { title: 'AI music assistant', full: true });
  const showStatus = async () => { const r = await aiStatus(); const el = $('[data-st]', s.body); if (!el) return; el.textContent = r.text; el.className = 'small ' + (r.online ? 'ok' : 'muted'); };
  showStatus();
  s.body.addEventListener('click', async e => {
    const t = e.target.closest('[data-task]'); if (t) { task = t.dataset.task; $$('[data-task]', s.body).forEach(b => b.classList.toggle('on', b === t)); return; }
    if (e.target.closest('[data-saveai]')) { aiSettings.set({ provider: $('[data-prov]', s.body).value, free: $('[data-free]', s.body).checked, key: $('[data-key]', s.body).value.trim(), url: $('[data-url]', s.body).value.trim(), model: $('[data-model]', s.body).value.trim() }); toast('AI settings saved'); return showStatus(); }
    if (e.target.closest('[data-clearkey]')) { aiSettings.clearKey(); $('[data-key]', s.body).value = ''; toast('Key removed from this device'); return showStatus(); }
    if (!e.target.closest('[data-ask]')) return;
    const out = $('[data-out]', s.body), btn = $('[data-ask]', s.body); btn.disabled = true; out.innerHTML = '<p class="muted">Thinking…</p>';
    try {
      const j = await askAI(task, $('[data-q]', s.body).value.trim(), projectContext());
      const via = { key: 'your key', edge: 'server', free: 'free AI', offline: 'offline help' }[j.via] || '';
      out.innerHTML = `<div class="card glass">${j.note ? `<p class="small muted">${esc(j.note)}</p>` : ''}${md(j.reply || '(no answer)')}${via ? `<p class="small muted">— ${via}${j.model ? ' · ' + esc(j.model) : ''}</p>` : ''}</div>`;
    }
    catch (err) { out.innerHTML = `<p class="warn">${esc(err.message)}</p>`; } finally { btn.disabled = false; }
  });
}

const googleG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.7 2.3 2.4 6.6 2.4 12s4.3 9.7 9.6 9.7c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"/></svg>';
