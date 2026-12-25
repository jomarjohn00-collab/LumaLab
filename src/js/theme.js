// Theme: accent color, background style, automatic light mode for low-end phones.
import { app } from './state.js';
import { setLang } from './i18n.js';
export const VERSION = '1.7.0';

export function isLowEnd() {
  const mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
  return mem <= 3 || cores <= 4 || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function applyTheme() {
  const s = app.settings, root = document.documentElement;
  root.style.setProperty('--accent', s.accent);
  const rgb = hexToRgb(s.accent); root.style.setProperty('--accent-rgb', rgb.join(','));
  root.style.setProperty('--on-accent', (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) > 160 ? '#000' : '#fff');
  root.dataset.bg = s.background;
  root.dataset.theme = s.theme || 'amoled';                          // amoled (pure black) | dark | light
  root.style.setProperty('--fs', String({ s: 0.9, m: 1, l: 1.12, xl: 1.25 }[s.fontSize] || 1));
  const rm = s.reducedMotion === 'on' || (s.reducedMotion !== 'off' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  root.classList.toggle('reduce-motion', rm);
  root.dataset.layout = s.layout || 'standard';                      // compact | standard | large (track height, control size)
  root.classList.toggle('no-inspector', s.inspector === false);      // desktop/tablet docked inspector
  setLang(s.language || 'en');
  const low = s.lowPower === 'on' || (s.lowPower === 'auto' && isLowEnd());
  root.classList.toggle('lowfx', low);
  const light = root.dataset.theme === 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', light ? '#f4f4f7' : root.dataset.theme === 'dark' ? '#121216' : '#000000');
  document.querySelector('meta[name=color-scheme]')?.setAttribute('content', light ? 'light' : 'dark');
}

function hexToRgb(h) { const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(h) || [0, '8b', '5c', 'ff']; return [1, 2, 3].map(i => parseInt(m[i], 16)); }
