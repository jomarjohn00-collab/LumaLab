// LumaLab bootstrap: navigation, global events, Android back button, crash safety.
import { $, $$, icon, toast, closeTopSheet } from './ui/dom.js';
import { app, openProject, saveProject } from './state.js';
import { store } from './store/db.js';
import { engine } from './audio/engine.js';
import { applyTheme, VERSION } from './theme.js';
import { mountStudio, unmountStudio, refreshStudio, updateTransport, studioKey, importAudioFile, stopAllAudio } from './ui/studio.js';
import { mountHome, mountProjects, mountEffects, mountMastering, mountSettings, stopMasteringPreview } from './ui/views.js';
import { isNative, onNativeInputsChanged } from './audio/native.js';

const NAV = [
  ['home', 'Home', 'home'], ['studio', 'Studio', 'studio'], ['projects', 'Projects', 'folder'],
  ['effects', 'Effects', 'fx'], ['mastering', 'Mastering', 'master'], ['settings', 'Settings', 'settings'],
];
const mounts = { home: mountHome, studio: mountStudio, projects: mountProjects, effects: mountEffects, mastering: mountMastering, settings: mountSettings };

function buildNav() {
  $('#nav').innerHTML = `<div class="nav-brand"><span class="logo-mark"></span><b>LumaLab <i>Studio</i></b></div>` +
    NAV.map(([id, label, ic]) => `<button data-nav="${id}" aria-label="${label}">${icon(ic)}<span>${label}</span></button>`).join('');
  $('#nav').onclick = e => { const b = e.target.closest('[data-nav]'); if (b) navigate(b.dataset.nav); };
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
  $('#version').textContent = VERSION;
  app.addEventListener('navigate', e => navigate(e.detail));
  app.addEventListener('settings', () => applyTheme());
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
  const unlock = () => { engine.init().then(() => engine.resume()); window.removeEventListener('pointerdown', unlock, true); };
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
    C.Plugins?.App?.addListener?.('appStateChange', s => { if (!s.isActive) { if (app.project && app.dirty) saveProject({ quiet: true }); } });
    onNativeInputsChanged(d => { const usb = (d.devices || []).filter(x => x.isUsb); toast(d.event === 'added' ? `Audio input connected${usb.length ? ': ' + usb.map(x => x.name).join(', ') : ''}` : 'Audio input disconnected'); });
  } else if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => { });
  }
  window.addEventListener('error', e => console.error('LumaLab error', e.error || e.message));
  window.addEventListener('unhandledrejection', e => console.error('LumaLab rejection', e.reason));
  window.__lumalab = { app, engine, store, stopAllAudio };
}

boot();
