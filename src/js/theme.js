// Theme: accent color, background style, automatic light mode for low-end phones.
import { app } from './state.js';
export const VERSION = '1.2.0';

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
  const low = s.lowPower === 'on' || (s.lowPower === 'auto' && isLowEnd());
  root.classList.toggle('lowfx', low);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', '#000000');
}

function hexToRgb(h) { const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(h) || [0, '8b', '5c', 'ff']; return [1, 2, 3].map(i => parseInt(m[i], 16)); }
