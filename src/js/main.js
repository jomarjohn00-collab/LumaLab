// LumaLab bootstrap: navigation, global events, Android back button, crash safety.
import { $, $$, icon, toast, closeTopSheet } from './ui/dom.js';
import { app, openProject, saveProject, engineOpts } from './state.js';
import { store } from './store/db.js';
import { engine } from './audio/engine.js';
import { applyTheme, VERSION } from './theme.js';
import { mountStudio, unmountStudio, refreshStudio, updateTransport, studioKey, importAudioFile, stopAllAudio } from './ui/studio.js';
import { mountHome, mountProjects, mountEffects, mountMastering, mountSettings, stopMasteringPreview } from './ui/views.js';
import { isNative, onNativeInputsChanged } from './audio/native.js';
import { openCreateSheet } from './ui/views.js';
import { t } from './i18n.js';

// phone: bottom bar Home · Library · (+) Create · Studio · Mastering; tablet/desktop sidebar shows every screen
const NAV = [
  ['home', 'Home', 'home'], ['projects', 'Library', 'folder'], ['create', 'Create', 'plus'], ['studio', 'Studio', 'studio'],
  ['effects', 'Effects', 'fx'], ['mastering', 'Mastering', 'master'], ['account', 'Account', 'user'], ['settings', 'Settings', 'settings'],
];
const mounts = { home: mountHome, studio: mountStudio, projects: mountProjects, effects: mountEffects, mastering: mountMastering, settings: mountSettings, account: el => import('./ui/account.js').then(m => m.mountAccount(el)) }; // account/cloud code loads only when used

function buildNav() {
  $('#nav').innerHTML = `<div class="nav-brand"><span class="logo-mark"></span><b>LumaLab <i>Studio</i></b></div>` +
    NAV.map(([id, label, ic]) => `<button data-nav="${id}" class="nav-${id}" aria-label="${label}">${id === 'create' ? `<i class="plus-btn">${icon(ic)}</i>` : icon(ic)}<span>${t(label)}</span></button>`).join('');
  $('#nav').onclick = e => { const b = e.target.closest('[data-nav]'); if (!b) return; if (b.dataset.nav === 'create') return openCreateSheet(); navigate(b.dataset.nav); };
}

export function navigate(view, { push = true } = {}) {
  if (app.view === 'studio' && view !== 'studio') unmountStudio();
  if (app.view === 'mastering' && view !== 'mastering') stopMasteringPreview();
  app.view = view;
  $$('#nav [data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === view));
  const el = $('#view');
  el.className = `view view-${view}`;
  el.onclick = el.oninput = el.onchange = null;
  mounts[view](el);
  document.body.dataset.view = view;
  if (push) history.pushState({ view }, '', `#${view}`);
}

async function boot() {
  applyTheme();
  buildNav();
  $('#version').textContent = VERSION; window.__lumalabVersion = VERSION;
  if (window.LUMALAB_CONFIG?.SUPABASE_URL || window.LUMALAB_TEST_CLOUD) import('./ui/account.js').then(m => m.initAuthListener());
  app.addEventListener('navigate', e => navigate(e.detail));
  app.addEventListener('settings', () => { const l = document.documentElement.lang; applyTheme(); if (document.documentElement.lang !== l) { buildNav(); navigate(app.view, { push: false }); } });
  app.addEventListener('change', () => { if (app.view === 'studio') refreshStudio(); });
  app.addEventListener('saved', e => { if (!e.detail?.quiet) toast('Saved'); if (app.view === 'studio') refreshStudio(); });
  app.addEventListener('project', () => { if (app.view === 'studio') navigate('studio', { push: false }); });
  engine.addEventListener('transport', () => updateTransport());

  // global hidden importer (used by "Master a song")
  const imp = $('#hidden-import');
  imp.onchange = async () => { for (const f of imp.files) await importAudioFile(f, { newTrack: true }); imp.value = ''; };

  // open the last project in the background so Studio is instant
  try {
    const last = localStorage.getItem('lumalab.last');
    const p = last && (await store.getProject(last));
    if (p) await openProject(p);
  } catch (e) { console.warn('could not open last project', e); }

  const start = (location.hash || '#home').slice(1);
  navigate(mounts[start] ? start : 'home', { push: false });
  history.replaceState({ view: app.view }, '', `#${app.view}`);
  window.addEventListener('popstate', e => { if (closeTopSheet()) { history.pushState({ view: app.view }, '', `#${app.view}`); return; } navigate(e.state?.view || 'home', { push: false }); });

  document.addEventListener('keydown', e => { if (app.view === 'studio') studioKey(e); if (e.key === 'Escape') closeTopSheet(); });
  // unlock audio on first gesture (autoplay policies)
  const unlock = () => { engine.init(engineOpts()).then(() => engine.resume()); window.removeEventListener('pointerdown', unlock, true); };
  window.addEventListener('pointerdown', unlock, true);

  // save when the app goes to the background (Android may kill it afterwards)
  document.addEventListener('visibilitychange', () => { if (document.hidden && app.project && app.dirty) saveProject({ quiet: true }); });
  window.addEventListener('pagehide', () => { if (app.project && app.dirty) saveProject({ quiet: true }); });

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
      try { const u = new URL(url), code = u.searchParams.get('code'); const { auth, cloudConfigured } = await import('./cloud.js'); if (cloudConfigured && code) { await auth.exchangeCode(code); toast('Signed in'); navigate('account'); } } catch (e) { toast(e.message || 'Sign-in failed'); }
    });
    C.Plugins?.App?.addListener?.('appStateChange', s => { if (!s.isActive) { if (app.project && app.dirty) saveProject({ quiet: true }); } });
    onNativeInputsChanged(d => { const usb = (d.devices || []).filter(x => x.isUsb); toast(d.event === 'added' ? `Audio input connected${usb.length ? ': ' + usb.map(x => x.name).join(', ') : ''}` : 'Audio input disconnected'); });
  } else if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => { });
  }
  // audio interruptions (phone call, another app taking audio focus, iOS "interrupted" state): stop cleanly and resume later
  engine.addEventListener('statechange', () => {
    const st = engine.ctx?.state;
    if ((st === 'suspended' || st === 'interrupted') && engine.playing) { stopAllAudio(); toast('Audio was interrupted — playback stopped. Press play to continue.'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && engine.ctx && engine.ctx.state !== 'running' && engine.ctx.state !== 'closed') engine.resume(); });
  window.addEventListener('error', e => console.error('LumaLab error', e.error || e.message));
  window.addEventListener('unhandledrejection', e => console.error('LumaLab rejection', e.reason));
  window.__lumalab = { app, engine, store, stopAllAudio };
}

boot();
