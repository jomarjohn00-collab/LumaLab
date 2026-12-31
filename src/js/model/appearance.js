// 1.7.1 Appearance: any accent colour (named presets + a free colour picker) and a theme. 1.7.2: the default is the
// studio look (near-black + flat lavender); the LumaLab red and every other preset stay one tap away.
// Every colour in the UI reads the CSS variables set here, so the choice applies everywhere.
export const ACCENT_PRESETS = [
  ['LumaLab Lavender', '#a59bff'], ['LumaLab Red', '#f31b2c'], ['Neon Purple', '#873bff'], ['Violet', '#b17aff'], ['Electric Blue', '#3d8bff'], ['Cyan', '#14c8d8'],
  ['Emerald', '#2bd98f'], ['Gold', '#ffc23d'], ['Sunset Orange', '#ff7a1a'], ['Hot Pink', '#ff5cc8'], ['Ice White', '#e8e8f0'],
];
export const DEFAULT_ACCENT = '#7c6cff'; // 1.7.8 studio palette accent (1.7.2–1.7.7: lavender #a59bff; LumaLab red #f31b2c is still a preset)
export const THEMES = [['amoled', 'LumaLab Black (AMOLED)'], ['midnight', 'Midnight'], ['dark', 'Dark grey'], ['light', 'Light']];
export const DEFAULT_THEME = 'amoled';

export const normHex = h => { const m = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(String(h || '').trim()); if (!m) return null; let x = m[1].toLowerCase(); if (x.length === 3) x = x.split('').map(c => c + c).join(''); return '#' + x; };
export const hexToRgb = h => { const x = normHex(h) || DEFAULT_ACCENT; return [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16)); };
const toHex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
/** WCAG relative luminance */
export const luminance = h => { const [r, g, b] = hexToRgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** text colour on top of the accent (black or white, whichever reads better) */
export const onAccent = h => (contrast(h, '#000000') >= contrast(h, '#ffffff') ? '#000000' : '#ffffff');
/** a lighter companion tone (like Violet next to Purple) for gradients, knob arcs and secondary highlights */
export const accent2 = h => { const [r, g, b] = hexToRgb(h); return toHex([r + (255 - r) * 0.38, g + (255 - g) * 0.38, b + (255 - b) * 0.38]); };
/** accent that stays readable as text/lines on the theme background (lightened on dark, darkened on light) */
export function readableAccent(h, theme) {
  const bg = theme === 'light' ? '#f4f4f5' : '#08080c'; let c = normHex(h) || DEFAULT_ACCENT, i = 0;
  while (contrast(c, bg) < 3 && i++ < 12) { const [r, g, b] = hexToRgb(c); c = theme === 'light' ? toHex([r * 0.85, g * 0.85, b * 0.85]) : toHex([r + (255 - r) * 0.15, g + (255 - g) * 0.15, b + (255 - b) * 0.15]); }
  return c;
}
/** the CSS variables for an appearance choice */
export function appearanceVars(accent, theme = DEFAULT_THEME) {
  const a = normHex(accent) || DEFAULT_ACCENT, rgb = hexToRgb(a), a2 = accent2(a);
  return { '--accent': a, '--accent-rgb': rgb.join(','), '--on-accent': onAccent(a), '--accent-2': a2, '--accent-2-rgb': hexToRgb(a2).join(','), '--accent-text': readableAccent(a, theme), '--create': a };
}
/** what is stored on the profile (and accepted from it): { accent, theme } */
export function sanitizeAppearance(x) { const accent = normHex(x?.accent), theme = THEMES.some(t => t[0] === x?.theme) ? x.theme : null; return { ...(accent ? { accent } : {}), ...(theme ? { theme } : {}) }; }
