// LumaLab bootstrap: navigation, global events, Android back button, crash safety.
import { $, $$, icon, toast, closeTopSheet, closeMenus } from './ui/dom.js';
import { app, openProject, saveProject, engineOpts, saveFailed } from './state.js';
import { store } from './store/db.js';
import { engine } from './audio/engine.js';
import { applyTheme, VERSION } from './theme.js';
// 1.8.1 speed: the studio (timeline, editors, effect sheets) is its own module graph, loaded when the studio first
// opens — and prefetched while Home sits idle — so Home starts without parsing it
let studioMod = null, studioLoad = null;
const studioP = () => (studioLoad ??= import('./ui/studio.js').then(m => (studioMod = m)));
const mountStudio = el => studioP().then(m => { if (app.view === 'studio' && el.isConnected && el.classList.contains('view-studio')) m.mountStudio(el); });
const unmountStudio = () => studioMod?.unmountStudio();
const refreshStudio = () => studioMod?.refreshStudio();
const updateTransport = () => studioMod?.updateTransport();
const studioKey = e => studioMod?.studioKey(e);
const importAudioFile = (...a) => studioP().then(m => m.importAudioFile(...a));
const stopAllAudio = () => (studioMod ? studioMod.stopAllAudio() : engine.stop());
import { mountHome, mountProjects, mountEffects, mountMastering, mountSettings, stopMasteringPreview } from './ui/views.js';
import { isNative, onNativeInputsChanged, setAudioActive } from './audio/native.js';
import { watchBluetooth, onBluetoothChange, bt, watchGlitches } from './audio/bluetooth.js';
import { recorder } from './audio/recorder.js';
import { openCreateSheet } from './ui/views.js';
import { t } from './i18n.js';
import { parseRoute, storedSessionUsable } from './model/social-rules.js';
import { parseReleaseRoute } from './model/publishing.js';
import './model/genre-presets.js'; // 1.7.1: registers the 32 genre vocal presets in the preset library
import { migrateCustomList } from './model/custom-fx.js';

// phone (and landscape phone, 1.7.6): bottom bar Home · Library · (+) Create · Studio · Account — 1.6.9: the red (+) in the middle opens Record, Make a
// beat, Import audio, Splitter and Publish music; tablet/desktop sidebar shows every screen
const NAV = [
  ['home', 'Home', 'home'], ['projects', 'Library', 'folder'], ['create', 'Create', 'plus'], ['studio', 'Studio', 'studio'],
  ['effects', 'Effects', 'fx'], ['splitter', 'Splitter', 'stems'], ['mastering', 'Mastering', 'master'], ['people', 'Discover', 'search'], ['inbox', 'Inbox', 'bell'], ['account', 'Account', 'user'], ['settings', 'Settings', 'settings'],
];
const social = () => import('./ui/social.js'); // social/cloud screens load only when opened
const splitterUi = () => import('./ui/splitter.js'); // Splitter (and its worker/model) loads only when opened
const mounts = { home: mountHome, splitter: el => splitterUi().then(m => m.mountSplitter(el)), studio: mountStudio, projects: mountProjects, effects: mountEffects, mastering: mountMastering, settings: mountSettings, account: el => import('./ui/account.js').then(m => m.mountAccount(el)), // account/cloud code loads only when used
  people: el => social().then(m => m.mountPeople(el)), inbox: el => social().then(m => m.mountInbox(el)),
  profile: el => social().then(m => m.mountProfile(el, app.route?.username || '')), join: el => social().then(m => m.mountJoin(el, app.route?.token || '')),
};
const hashFor = (view, r) => (view === 'profile' ? `#/u/${r?.username || ''}` : view === 'join' ? `#/join/${r?.token || ''}` : `#${view}`);

function buildNav() {
  $('#nav').innerHTML = `<div class="nav-brand"><span class="logo-mark"></span><b>LumaLab <i>Studio</i></b></div>` +
    NAV.map(([id, label, ic]) => `<button data-nav="${id}" class="nav-${id}" aria-label="${label}">${id === 'create' ? `<i class="plus-btn">${icon(ic)}</i>` : icon(ic)}<span>${t(label)}</span>${id === 'inbox' ? '<i class="badge" data-badge="inbox" hidden></i>' : ''}</button>`).join('');
  $('#nav').onclick = e => { const b = e.target.closest('[data-nav]'); if (!b) return; if (b.dataset.nav === 'create') return openCreateSheet(); navigate(b.dataset.nav); };
}

export function navigate(view, { push = true, route = null } = {}) {
  if (view && typeof view === 'object') { route = view.route || view; view = view.view; }
  if (!mounts[view]) view = 'home';
  app.route = route || { view };
  if (app.view === 'studio' && view !== 'studio') { unmountStudio(); if (window.__lumalabSocial) social().then(m => m.unmountStudioCollab()); }
  if (app.view === 'mastering' && view !== 'mastering') stopMasteringPreview();
  if (app.view === 'splitter' && view !== 'splitter') splitterUi().then(m => m.unmountSplitter());
  app.view = view;
  $$('#nav [data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === view));
  const el = $('#view');
  el.className = `view view-${view}`;
  el.onclick = el.oninput = el.onchange = null;
  const mounted = mounts[view](el);
  document.body.dataset.view = view;
  if (push) history.pushState({ view, route: app.route }, '', hashFor(view, app.route));
  if (view === 'studio' && app.project?.cloud?.owner && cloudOn) Promise.resolve(mounted).then(() => social()).then(m => { if (app.view !== 'studio') return; window.__lumalabSocial = true; m.mountStudioCollab(el); });
  app.emit('navigated', view);
}
const cloudOn = !!(window.LUMALAB_CONFIG?.SUPABASE_URL || window.LUMALAB_TEST_CLOUD);

/** Supabase keeps the session in localStorage (sb-<project>-auth-token); a usable one means "signed in" without a network trip */
function hasStoredSession() {
  try {
    const ref = /^https:\/\/([^.]+)\./.exec(window.LUMALAB_CONFIG?.SUPABASE_URL || '')?.[1];
    const key = ref ? `sb-${ref}-auth-token` : Object.keys(localStorage).find(k => /^sb-.*-auth-token$/.test(k));
    return !!key && storedSessionUsable(localStorage.getItem(key));
  } catch { return false; }
}

async function boot() {
  applyTheme();
  try { const cf = app.settings.customFx || []; if (cf.some(c => !c.id)) app.saveSettings({ customFx: migrateCustomList(cf) }); } catch (e) { console.warn('custom FX migration', e); } // 1.7.1 ids
  buildNav();
  $('#version').textContent = VERSION; window.__lumalabVersion = VERSION;
  // Sign-in returning in the URL (Google/e-mail link, implicit flow: #access_token=…; PKCE: ?code=…) must be read by
  // supabase-js BEFORE the app rewrites the hash, otherwise the session is lost and the user is asked to sign in again.
  const authInUrl = /access_token=|refresh_token=|error_description=/.test(location.hash) || /[?&]code=/.test(location.search);
  let restored = false;
  if (cloudOn) {
    if (authInUrl) { try { const { auth } = await import('./cloud.js'); restored = !!(await auth.session()); } catch (e) { console.warn('sign-in from URL failed', e); } }
    else restored = hasStoredSession();
    import('./ui/account.js').then(m => m.initAuthListener());
    if (restored) { import('./fxsync.js').then(m => { m.loadAppearanceFromProfile().catch(() => { }); m.syncCustomFx().catch(e => console.warn('My FX sync', e.message)); }); social().then(m => m.startBadge()).catch(() => { }); import('./ui/artist.js').then(m => m.afterSignIn()).catch(() => { }); } // 1.6.8: owner privileges are applied by the database; roles asked once
  }
  app.addEventListener('navigate', e => navigate(e.detail));
  app.addEventListener('readonly', () => toast('You are a Viewer on this project — duplicate it from the Library to edit a copy'));
  // 1.8.2: after every sign-in — register this install (ban evasion check) + ban screen, and sync pending recordings
  const afterAuth = () => { import('./moderation.js').then(m => m.enforce()).catch(e => console.warn('moderation', e)); import('./sync.js').then(m => m.startSync()).catch(e => console.warn('sync', e)); };
  if (restored) afterAuth();
  else if (cloudOn) (window.requestIdleCallback || (f => setTimeout(f, 1500)))(() => import('./moderation.js').then(m => m.enforce()).catch(e => console.warn('moderation', e)), { timeout: 4000 }); // 1.8.3: a banned device stays locked signed out (checked once Home is idle)
  app.addEventListener('signedin', () => { social().then(m => m.startBadge()); import('./ui/artist.js').then(m => m.afterSignIn()).catch(() => { }); afterAuth(); });
  app.addEventListener('signedout', () => { social().then(m => m.stopBadge()); import('./ui/banscreen.js').then(m => m.hideBanScreen()).catch(() => { }); import('./moderation.js').then(m => m.enforce()).catch(() => { }); }); // 1.8.3: signed out on a banned device → device ban screen
  app.addEventListener('settings', () => { const l = document.documentElement.lang; applyTheme(); if (document.documentElement.lang !== l) { buildNav(); navigate(app.view, { push: false }); } });
  app.addEventListener('change', () => { if (app.view === 'studio') refreshStudio(); });
  app.addEventListener('savefailed', e => toast(e.detail?.message || "Couldn't save", 6000));
  app.addEventListener('saved', e => { if (!e.detail?.quiet) toast('Saved'); if (app.view === 'studio') refreshStudio(); });
  app.addEventListener('project', () => { if (app.view === 'studio') navigate('studio', { push: false }); });
  engine.addEventListener('transport', () => updateTransport());
  // 1.6.7 Bluetooth: fade around route changes; switch to a larger buffer while Bluetooth is the output (fewer dropouts)
  watchBluetooth();
  // 1.8.5: follow the output that plays (speaker / wired / USB / a Bluetooth headset): its own calibrated recording delay is used again automatically
  import('./audio/latency.js').then(L => { L.watchRoute(); L.onRouteChange(r => { const c = L.calibrationFor(r); if (c && app.view === 'studio') import('./model/latency.js').then(M => toast(`${M.routeLabel(r)} — recording delay ${Math.round(c.ms)} ms (auto-detected)`, 2600)); }); }).catch(e => console.warn('latency route', e));
  let lastHint = engineOpts().latencyHint;
  onBluetoothChange(() => {
    engine.duck(400);
    const hint = engineOpts().latencyHint;
    if (hint !== lastHint && engine.ctx && !engine.playing && recorder.state === 'idle') { lastHint = hint; engine.restart(engineOpts()).catch(() => { }); }
    if (bt.output && bt.source === 'native') toast(`Bluetooth output${bt.outputName ? ` (${bt.outputName})` : ''} — recordings are shifted ≈ ${app.settings.btLatencyMs ?? 200} ms to line up`, 3500);
    if (app.view === 'studio') refreshStudio();
  });
  // 1.8.2: repeated output dropouts while playing → Auto moves to a bigger buffer as soon as playback stops
  // (only this switch — monitoring and Bluetooth change the buffer through their own paths)
  let glitchSwitch = false;
  watchGlitches(engine, () => { glitchSwitch = true; toast('Audio dropouts detected — switching to a steadier audio buffer when playback stops', 4000); });
  engine.addEventListener('transport', () => {
    if (!glitchSwitch || engine.playing || engine.starting || !engine.ctx || recorder.state !== 'idle' || recorder.isOpen || app.settings.monitoring) return;
    glitchSwitch = false;
    const hint = engineOpts().latencyHint;
    if (engine.latencyHint && hint !== engine.latencyHint) { lastHint = hint; setTimeout(() => { if (!engine.busy && !recorder.isOpen) engine.restart(engineOpts()).catch(() => { }); }, 0); }
  });

  // global hidden importer (used by "Master a song")
  const imp = $('#hidden-import');
  imp.onchange = async () => { for (const f of imp.files) await importAudioFile(f, { newTrack: true }); imp.value = ''; };

  // open the last project in the background so Studio is instant
  try {
    const last = localStorage.getItem('lumalab.last');
    const p = last && (await store.getProject(last));
    if (p) await openProject(p);
  } catch (e) { console.warn('could not open last project', e); }

  // a valid saved session (or one that just arrived from Google) opens straight into the studio — no sign-in prompt
  const relLink = parseReleaseRoute(location.hash); // 1.6.9 shared release link (#/r/<id> or #/r/t/<token> for unlisted)
  const route = relLink ? { view: 'home' } : authInUrl ? { view: restored ? 'studio' : 'account' } : parseRoute(location.hash || (restored ? '#studio' : '#home'));
  const pendingJoin = restored && sessionStorage.getItem('lumalab.pendingJoin');
  navigate(pendingJoin ? { view: 'join', route: { view: 'join', token: pendingJoin } } : { view: route.view, route }, { push: false });
  history.replaceState({ view: app.view, route: app.route }, '', hashFor(app.view, app.route));
  if (authInUrl && restored) toast('Signed in');
  const openRel = r => import('./ui/feed.js').then(m => m.openRelease(r)).catch(e => console.warn(e));
  if (relLink) openRel(relLink);
  // 1.8.5 shared FX preset link (#/fx/<id> or #/fx/c/<code>): preview → Save to My Presets
  const openFx = r => import('./ui/sharefx.js').then(m => m.openImport(r.fxCode ? { code: r.fxCode } : { id: r.fxId })).catch(e => console.warn(e));
  if (route.fxId || route.fxCode) openFx(route);
  window.addEventListener('hashchange', () => { const r = parseRoute(location.hash); if (r.fxId || r.fxCode) { openFx(r); history.replaceState({ view: app.view, route: app.route }, '', hashFor(app.view, app.route)); } });
  window.addEventListener('hashchange', () => { const r = parseReleaseRoute(location.hash); if (r) { openRel(r); history.replaceState({ view: app.view, route: app.route }, '', hashFor(app.view, app.route)); } });
  window.addEventListener('popstate', e => { if (closeTopSheet()) { history.pushState({ view: app.view, route: app.route }, '', hashFor(app.view, app.route)); return; } const r = e.state?.route || parseRoute(location.hash); navigate({ view: e.state?.view || r.view || 'home', route: r }, { push: false }); });

  document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!closeMenus()) closeTopSheet(); return; } if (app.view === 'studio') studioKey(e); });
  // 1.7.6: a sheet opened over playback shows "Playing" with a Stop button (playback is never left running invisibly)
  const playState = () => document.body.classList.toggle('is-playing', !!engine.busy);
  engine.addEventListener('transport', playState);
  document.addEventListener('lumalab:stop', () => { stopAllAudio(); playState(); });
  initScrollFades();
  // unlock audio on first gesture (autoplay policies)
  const unlock = () => { engine.init(engineOpts()).then(() => engine.resume()); window.removeEventListener('pointerdown', unlock, true); };
  window.addEventListener('pointerdown', unlock, true);

  // 1.6.9: Android keeps the screen on and the CPU at sustained performance while the studio plays or records
  const audioBusy = () => setAudioActive(engine.playing || recorder.state !== 'idle', { recording: recorder.state !== 'idle' });
  engine.addEventListener('transport', audioBusy); recorder.addEventListener?.('state', audioBusy); setInterval(audioBusy, 2000);
  // save when the app goes to the background (Android may kill it afterwards)
  document.addEventListener('visibilitychange', () => { if (document.hidden && app.project && app.dirty) saveProject({ quiet: true }).catch(saveFailed); });
  window.addEventListener('pagehide', () => { if (app.project && app.dirty) saveProject({ quiet: true }).catch(saveFailed); });
  // 1.6.5: warn before closing the tab in the middle of a take (the audio so far is also backed up every few seconds)
  window.addEventListener('beforeunload', e => { if (window.__lumalabRecording?.()) { e.preventDefault(); e.returnValue = ''; } });

  if (isNative()) {
    document.documentElement.classList.add('native');
    const C = window.Capacitor;
    C.Plugins?.App?.addListener?.('backButton', () => {
      if (closeTopSheet()) return;
      if (app.view !== 'home') return navigate('home');
      C.Plugins.App.exitApp?.();
    });
    // Google sign-in returns from the system browser through com.lumalab.studio://auth-callback?code=… (PKCE)
    C.Plugins?.App?.addListener?.('appUrlOpen', async ({ url }) => {
      const fx = /^lumalab:\/\/fx\/(?:c\/(LL[01]\.[A-Za-z0-9_-]+)|([A-Za-z0-9_-]{8,40}))/.exec(url) || /#\/fx\/(?:c\/(LL[01]\.[A-Za-z0-9_-]+)|([A-Za-z0-9_-]{8,40}))/.exec(url); // 1.8.5 shared FX preset
      if (fx) return openFx(fx[1] ? { fxCode: fx[1] } : { fxId: fx[2] });
      try { const u = new URL(url), code = u.searchParams.get('code'), join = /#\/join\/([A-Za-z0-9_-]+)/.exec(url)?.[1]; if (join) { sessionStorage.setItem('lumalab.pendingJoin', join); if (!code) return navigate({ view: 'join', route: { view: 'join', token: join } }); } const { auth, cloudConfigured } = await import('./cloud.js'); const oerr = u.searchParams.get('error_description'); if (oerr) { try { await C.Plugins?.Browser?.close?.(); } catch { } return toast(`Google sign-in failed: ${oerr}`); } if (cloudConfigured && code) { try { await C.Plugins?.Browser?.close?.(); } catch { /* Android closes the tab itself */ } await auth.exchangeCode(code); toast('Signed in'); app.emit('signedin'); navigate(sessionStorage.getItem('lumalab.pendingJoin') ? { view: 'join', route: { view: 'join', token: sessionStorage.getItem('lumalab.pendingJoin') } } : 'studio'); } } catch (e) { toast(e.message || 'Sign-in failed'); }
    });
    C.Plugins?.App?.addListener?.('appStateChange', s => { if (!s.isActive) { if (app.project && app.dirty) saveProject({ quiet: true }); } });
    // only USB / wired inputs get a toast: Bluetooth call-mode (SCO) and telephony devices come and go whenever the
    // microphone opens or closes, and announcing those made "Audio input connected" pop up over and over
    onNativeInputsChanged(d => { const real = (d.devices || []).filter(x => x.isUsb || /usb|wired|headset_wired|line/i.test(x.typeName || '')); if (real.length) toast(d.event === 'added' ? `Audio input connected: ${real.map(x => x.name).join(', ')}` : `Audio input disconnected: ${real.map(x => x.name).join(', ')}`); });
  } else if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => { });
    // 1.7.6: a new version took over — offer a reload (after saving) instead of silently running mixed old/new files
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || document.querySelector('.sw-update')) return;
      const b = document.createElement('div'); b.className = 'sw-update glass'; b.setAttribute('role', 'status');
      b.innerHTML = `<span>A new version of LumaLab is ready.</span><button class="btn primary sm" data-swreload>Reload</button><button class="icon-btn sm" data-swlater aria-label="Later">${icon('x')}</button>`;
      document.body.appendChild(b);
      b.onclick = async e => { if (e.target.closest('[data-swlater]')) return b.remove(); if (e.target.closest('[data-swreload]')) { if (app.project && app.dirty) await saveProject({ quiet: true }); location.reload(); } };
    });
  }
  // audio interruptions (phone call, another app taking audio focus, iOS "interrupted" state): stop cleanly and resume later
  engine.addEventListener('statechange', () => {
    const st = engine.ctx?.state;
    if ((st === 'suspended' || st === 'interrupted') && engine.playing) { stopAllAudio(); toast('Audio was interrupted — playback stopped. Press play to continue.'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && engine.ctx && engine.ctx.state !== 'running' && engine.ctx.state !== 'closed') engine.resume(); });
  window.addEventListener('error', e => console.warn('LumaLab error', e.error || e.message));
  window.addEventListener('unhandledrejection', e => console.warn('LumaLab rejection', e.reason));
  import('./errors.js').then(m => m.installErrorCapture()).catch(() => { }); // 1.7.3: offer to report crashes
  window.__lumalab = { app, engine, store, stopAllAudio };
  // 1.8.1: fetch + compile the studio while Home is idle, so the first tap on Record opens it at once
  (window.requestIdleCallback || (f => setTimeout(f, 1200)))(() => { studioP().catch(() => { }); if (cloudOn && hasStoredSession()) import('./ui/account.js').catch(() => { }); }, { timeout: 3000 });
}

/** 1.7.6: tab strips that scroll sideways fade at the edge that has more tabs (so clipped tabs are discoverable) */
const FADE_SEL = '.vs-groups, .ap-groups, .lib-tabs, .bh-tabs, .pfx-tabs, .chips.scroll';
function initScrollFades() {
  const upd = el => { const more = el.scrollWidth > el.clientWidth + 2; el.classList.toggle('scroll-fade', more); if (!more) return; el.classList.toggle('at-start', el.scrollLeft <= 2); el.classList.toggle('at-end', el.scrollLeft + el.clientWidth >= el.scrollWidth - 2); };
  document.addEventListener('scroll', e => { const el = e.target; if (el?.matches?.(FADE_SEL)) upd(el); }, true);
  let q = 0; const all = () => { q = 0; document.querySelectorAll(FADE_SEL).forEach(upd); };
  new MutationObserver(() => { if (!q) q = requestAnimationFrame(all); }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', () => { if (!q) q = requestAnimationFrame(all); });
}

boot();
