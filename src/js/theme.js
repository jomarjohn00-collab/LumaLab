// Theme: accent color, background style, automatic light mode for low-end phones.
import { app } from './state.js';
import { setLang } from './i18n.js';
import { appearanceVars } from './model/appearance.js';
export const VERSION = '1.7.1';

export function isLowEnd() {
  const mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
  return mem <= 3 || cores <= 4 || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function applyTheme() {
  const s = app.settings, root = document.documentElement;
  // 1.7.1: every accent-derived colour comes from model/appearance.js (accent, lighter companion, readable text tone)
  for (const [k, v] of Object.entries(appearanceVars(s.accent, s.theme || 'amoled'))) root.style.setProperty(k, v);
  root.dataset.bg = s.background;
  root.dataset.theme = s.theme || 'amoled';                          // amoled (pure black) | dark | light
  root.style.setProperty('--fs', String({ s: 0.9, m: 1, l: 1.12, xl: 1.25 }[s.fontSize] || 1));
  const rm = s.reducedMotion === 'on' || (s.reducedMotion !== 'off' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  root.classList.toggle('reduce-motion', rm);
  root.dataset.layout = s.layout || 'standard';                      // compact | standard | large (track height, control size)
  root.classList.toggle('no-inspector', s.inspector === false);      // desktop/tablet docked inspector
  setLang(s.language || 'en');
  window.dispatchEvent(new Event('lumalab-theme'));
  const low = s.lowPower === 'on' || (s.lowPower === 'auto' && isLowEnd());
  root.classList.toggle('lowfx', low);
  const light = root.dataset.theme === 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', light ? '#f4f4f7' : root.dataset.theme === 'dark' ? '#121216' : root.dataset.theme === 'midnight' ? '#08080c' : '#000000');
  document.querySelector('meta[name=color-scheme]')?.setAttribute('content', light ? 'light' : 'dark');
}

