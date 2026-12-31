// Tiny DOM helpers: element builder, sheets, menus, toasts, dialogs, icons.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

const P = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  // 1.7.8 clip edit sheet (Lucide-style, 24 px, 2 px stroke)
  denoise: P('<path d="M9 3h6v5l3 3v2H6v-2l3-3z"/><path d="M6 13v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6"/><path d="M10 17v4M14 17v4"/>'),
  shiftLR: P('<circle cx="12" cy="12" r="9"/><path d="M8 10h8l-2.5-2.5M16 14H8l2.5 2.5"/>'),
  copyPlus: P('<path d="M7 6.5A7.5 7.5 0 0 0 7 17.5"/><circle cx="14" cy="12" r="6"/><path d="M14 9.5v5M11.5 12h5"/>'),
  // 1.7.2 studio icons
  arrowLeft: P('<path d="M19 12H5M11 18l-6-6 6-6"/>'),
  grid: P('<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16M4 12h16"/>'),
  sliders: P('<path d="M6 4v16M12 4v16M18 4v16"/><path d="M3.5 15h5M9.5 8h5M15.5 13h5"/>'),
  refresh: P('<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4.5h-4.5"/>'),
  tune: P('<path d="M3 17h3l2.5-7 3 8 2.5-6 1.5 5H21"/><path d="M3 21h18" opacity=".45"/>'),
  note: P('<path d="M9 18V5l10-2v4L9 9"/><circle cx="6.5" cy="18" r="2.5"/>'),
  drum: P('<ellipse cx="12" cy="10" rx="8" ry="3.2"/><path d="M4 10v5.5c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V10"/><path d="M8 12.8v5.4M12 13.3v5.4M16 12.8v5.4"/><path d="M6 3l4 5M18 3l-4 5"/>'),
  pianoKeys: P('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M8 5v14M13 5v14M18 5v14" opacity=".55"/><path d="M6.5 5v7M11 5v7M15.5 5v7" stroke-width="2.6"/>'),
  pencilSpark: P('<path d="M4 20h4L18 10l-4-4L4 16z"/><path d="M19 3v3M17.5 4.5h3"/>'),
  power: P('<path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>'),
  arrowUp: P('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  arrowDown: P('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  globe: P('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>'),
  send: P('<path d="M21 3L10 14"/><path d="M21 3l-7 18-4-7-7-4z"/>'),
  bookmark: P('<path d="M6 3h12v18l-6-4-6 4z"/>'),
  reset: P('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>'),
  screenRec: P('<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="M16 10l5-3v10l-5-3"/><circle cx="9.5" cy="12" r="2"/>'),
  fileUp: P('<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>'),
  micPlus: P('<rect x="8" y="2.5" width="7" height="11" rx="3.5"/><path d="M5 10.5a6.5 6.5 0 0 0 13 0M11.5 17v4"/>'),
  midi: P('<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="9" r="1"/><circle cx="16" cy="10" r="1"/><path d="M9 15h6"/>'),
  plusCircle: P('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'),
  chevDown: P('<path d="M6 9l6 6 6-6"/>'),
  chevUp: P('<path d="M6 15l6-6 6 6"/>'),
  waveBars: P('<path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 8v8"/>'),
  home: P('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'),
  studio: P('<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>'),
  folder: P('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  fx: P('<path d="M4 20l6-16M14 8h6M14 8l6 8M20 8l-6 8"/><path d="M5 12h6"/>'),
  master: P('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'),
  settings: P('<circle cx="12" cy="12" r="3"/><path d="M12 2l2.2 2.6 3.4-.5.9 3.3 3 1.7-1.3 3.1 1.3 3.1-3 1.7-.9 3.3-3.4-.5L12 22l-2.2-2.6-3.4.5-.9-3.3-3-1.7L3.8 12 2.5 8.9l3-1.7.9-3.3 3.4.5z"/>'),
  mic: P('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>'),
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.5"/><rect x="14" y="4" width="5" height="16" rx="1.5"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>',
  rec: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="8"/></svg>',
  toStart: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="3" height="16" rx="1"/><path d="M20 5v14a1 1 0 0 1-1.6.8L9 12.8a1 1 0 0 1 0-1.6l9.4-7A1 1 0 0 1 20 5z"/></svg>',
  undo: P('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  redo: P('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>'),
  metro: P('<path d="M9 3h6l4 18H5z"/><path d="M12 15l5-9"/><path d="M7 15h10"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  mixer: P('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
  back: P('<path d="M15 18l-6-6 6-6"/>'),
  share: P('<path d="M12 3v13M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'),
  download: P('<path d="M12 3v13M7 11l5 5 5-5"/><path d="M5 21h14"/>'),
  upload: P('<path d="M12 16V3M7 8l5-5 5 5"/><path d="M5 21h14"/>'),
  trash: P('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  copy: P('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  wave: P('<path d="M3 10v4M7 7v10M11 4v16M15 8v8M19 6v12M23 11v2"/>'),
  feather: P('<path d="M20.2 3.8a6 6 0 0 0-8.5 0L5 10.5V19h8.5l6.7-6.7a6 6 0 0 0 0-8.5z"/><path d="M16 8L2 22M17.5 15H9"/>'),
  hexagon: P('<path d="M12 2l8.7 5v10L12 22l-8.7-5V7z"/><circle cx="12" cy="12" r="3"/>'),
  volume: P('<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9.5a4 4 0 0 1 0 5M19.5 7a7.5 7.5 0 0 1 0 10"/>'),
  normalize: P('<path d="M4 3h16M4 21h16"/><path d="M12 7v10M9 10l3-3 3 3M9 14l3 3 3-3"/>'),
  transpose: P('<path d="M7 17V5l-3 3"/><circle cx="7" cy="18" r="2"/><path d="M17 4v16M14 7l3-3 3 3M14 17l3 3 3-3"/>'),
  stretch: P('<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/><path d="M5 4c4 3 10 3 14 0M5 20c4-3 10-3 14 0"/>'),
  shift: P('<rect x="9" y="4" width="6" height="16" rx="2"/><path d="M5 9l-3 3 3 3M19 9l3 3-3 3"/>'),
  fade: P('<path d="M3 20L9 6h6l6 14"/><circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/>'),
  reverse: P('<path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4"/>'),
  ai: P('<rect x="3" y="4" width="15" height="16" rx="3"/><path d="M7 16l2.5-7 2.5 7M8 13.5h3M15 9v7"/><path d="M20 3v4M18 5h4"/>'),
  dots: P('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>'),
  snow: P('<path d="M12 2v20M3.3 7l17.4 10M3.3 17l17.4-10"/><path d="M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5M3.9 10.3l3.4-.9-.9-3.4M20.1 13.7l-3.4.9.9 3.4M6.4 18l.9-3.4-3.4-.9M17.6 6l-.9 3.4 3.4.9"/>'),
  split: P('<path d="M12 3v18"/><path d="M5 8l-3 4 3 4M19 8l3 4-3 4"/>'),
  drums: P('<ellipse cx="12" cy="9" rx="8" ry="3"/><path d="M4 9v6c0 1.7 3.6 3 8 3s8-1.3 8-3V9"/><path d="M17 3l-3 5M7 3l3 5"/>'),
  keys: P('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v10M13 4v10M18 4v10M8 14v6M13 14v6"/>'),
  bass: P('<path d="M19 3l2 2-7 7"/><path d="M14 12a4 4 0 1 1-5.7 5.6A4 4 0 0 0 4 13a3 3 0 0 1 5-3.5 3 3 0 0 1 5 2.5z"/>'),
  check: P('<path d="M5 12l5 5 9-10"/>'),
  x: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  headphones: P('<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><rect x="3" y="14" width="4" height="7" rx="2"/><rect x="17" y="14" width="4" height="7" rx="2"/>'),
  edit: P('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
  heart: P('<path d="M12 20.5s-7.5-4.6-9.3-9.2C1.5 8.2 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.5 3.7 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/>'),
  image: P('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>'),
  star: P('<path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.3L12 17.5 6.5 20.4l1-6.3L3 9.7l6.2-.9z"/>'),
  magnet: P('<path d="M6 3v8a6 6 0 0 0 12 0V3"/><path d="M6 7h4M14 7h4"/>'),
  zoomIn: P('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4M11 8v6M8 11h6"/>'),
  zoomOut: P('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4M8 11h6"/>'),
  wand: P('<path d="M15 4V2M15 10V8M11 6h2M17 6h2"/><path d="M3 21l12-12"/>'),
  search: P('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4"/>'),
  usb: P('<path d="M12 2v15"/><path d="M8 6l4-4 4 4"/><path d="M7 10v3l5 3 5-3v-3"/><circle cx="12" cy="20" r="2"/>'),
  chevron: P('<path d="M9 6l6 6-6 6"/>'),
  loop: P('<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>'),
  speed: P('<path d="M12 14l4-6"/><path d="M3.5 18a9 9 0 1 1 17 0"/>'),
  piano: P('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v10M12 4v10M17 4v10"/><path d="M7 14v6M12 14v6M17 14v6"/>'),
  cloud: P('<path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/>'),
  user: P('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  sparkle: P('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  importAudio: P('<path d="M9 18V6l9-2v4"/><circle cx="6.5" cy="18" r="2.5"/><path d="M18 13v8M14 17h8"/>'),
  bell: P('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'),
  chat: P('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z"/>'),
  users: P('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>'),
  userPlus: P('<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M19 8v6M16 11h6"/>'),
  link: P('<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>'),
  archive: P('<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"/>'),
  flag: P('<path d="M4 21V4M4 4h13l-2 4 2 4H4"/>'),
  block: P('<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>'),
  eye: P('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  stems: P('<path d="M3 12h4l2-6 3 12 3-9 2 3h4"/><path d="M3 20h18M3 4h18" opacity=".5"/>'),
  prev: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  gauge: P('<path d="M3.5 17a9 9 0 1 1 17 0"/><path d="M12 13l4-4"/><circle cx="12" cy="13" r="1.2"/>'),
  verified: '<svg class="vbadge" viewBox="0 0 24 24" aria-label="Verified" role="img"><path fill="#1d9bf0" d="M12 1.5l2.6 1.9 3.2-.2 1 3 2.6 1.9-1 3.1 1 3.1-2.6 1.9-1 3-3.2-.2L12 22.5l-2.6-1.9-3.2.2-1-3L2.6 16l1-3.1-1-3.1 2.6-1.9 1-3 3.2.2z"/><path d="M7.8 12.3l2.8 2.8 5.6-5.8" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  info: P('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  history: P('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 3"/>'),
};
export const icon = n => ICONS[n] || '';

let toastTimer = null;
export function toast(msg, ms = 2600) {
  let t = $('#toast');
  if (!t) { t = h('<div id="toast" role="status" aria-live="polite"></div>'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/** bottom sheet; returns {el, close}. content is an HTML string or element */
export function sheet(content, { title = '', full = false, onClose, cls = '', key = '' } = {}) {
  // 1.7.7: a keyed sheet opens once — a second open while it is still up returns the open one (no stacked dialogs)
  if (key) { const open = findSheet(key); if (open) return open; }
  const wrap = h(`<div class="sheet-wrap"><div class="sheet-backdrop"></div><section class="sheet glass ${full ? 'full' : ''} ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header class="sheet-head"><h2>${esc(title)}</h2><button class="chip sheet-playing" data-sheet-stop title="Playback continues behind this window — tap to stop" aria-label="Stop playback">${icon('stop')}<span>Playing</span></button><button class="icon-btn sheet-close" aria-label="Close">${icon('x')}</button></header>
    <div class="sheet-body"></div></section></div>`);
  const body = $('.sheet-body', wrap);
  if (typeof content === 'string') body.innerHTML = content; else if (content) body.appendChild(content);
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  const close = () => { if (closed) return; closed = true; wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 220); onClose?.(); sheetStack.splice(sheetStack.indexOf(api), 1); };
  $('.sheet-backdrop', wrap).onclick = close; $('.sheet-close', wrap).onclick = close;
  $('[data-sheet-stop]', wrap).onclick = () => document.dispatchEvent(new Event('lumalab:stop')); // 1.7.6: playback state is always visible
  const api = { el: wrap, body, close, key, reused: false };
  sheetStack.push(api);
  return api;
}
export const sheetStack = [];
/** 1.7.7: the open sheet with this key (or null) */
export const findSheet = key => (key && sheetStack.find(s => s.key === key)) || null;
/**
 * 1.7.7 single-flight guard for "open a dialog" actions that await the network before showing anything: while a call
 * with the same key is still running, further calls return that same promise instead of starting another one, so
 * repeated or slow taps open exactly one sheet. Pure (no DOM) — unit-tested in tests/v177.test.mjs.
 */
const inflight = new Map();
export function singleFlight(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  let p;
  try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
  const done = p.finally(() => { if (inflight.get(key) === done) inflight.delete(key); });
  inflight.set(key, done);
  return done;
}
export const inFlight = key => inflight.has(key);
export const closeTopSheet = () => { const s = sheetStack[sheetStack.length - 1]; if (s) { s.close(); return true; } return false; };

/**
 * 1.7.6: open the system file picker from a real button. Must be called synchronously inside the tap handler (before
 * any await) so the browser / Android WebView allows it. Resolves with the chosen files ([] when cancelled).
 */
export function pickFiles({ accept = '', multiple = false } = {}) {
  return new Promise(res => {
    const inp = h(`<input type="file" hidden ${multiple ? 'multiple' : ''}>`); if (accept) inp.accept = accept;
    let done = false; const finish = files => { if (done) return; done = true; inp.remove(); res(files); };
    inp.onchange = () => finish([...(inp.files || [])]);
    inp.addEventListener('cancel', () => finish([]));
    document.body.appendChild(inp);
    inp.click();
  });
}

/** popup menu anchored to an element: items [{label, icon, danger, action}]. Closes on Escape and on any tap outside it
 * (the tap still reaches what was tapped — 1.7.6) */
/** 1.8.2: the usable screen box: the visual viewport minus the safe-area insets (status bar, notch, gesture bar) */
export function viewportBox() {
  const vv = globalThis.visualViewport, H = vv?.height || innerHeight, W = vv?.width || innerWidth, oy = vv?.offsetTop || 0, ox = vv?.offsetLeft || 0;
  let st = 0, sb = 0;
  try { const p = document.createElement('div'); p.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'; document.body.appendChild(p); const cs = getComputedStyle(p); st = parseFloat(cs.paddingTop) || 0; sb = parseFloat(cs.paddingBottom) || 0; p.remove(); } catch { /* */ }
  return { top: oy + st, bottom: oy + H - sb, left: ox, right: ox + W };
}
/** 1.8.2: where a menu of size mw × mh opens for an anchor rect r inside box: [top, left, maxHeight] — below the anchor,
 * else above it, else pinned to the top of the box; never outside the box (8 px margins) */
export function menuPlace(r, mw, mh, box, gap = 6, pad = 8) {
  const minT = box.top + pad, maxB = box.bottom - pad, maxH = Math.max(120, maxB - minT), h = Math.min(mh, maxH);
  let top = r.bottom + gap;
  if (top + h > maxB) top = r.top - gap - h >= minT ? r.top - gap - h : Math.max(minT, maxB - h);
  const left = Math.max(box.left + pad, Math.min(box.right - mw - pad, r.right - mw));
  return [Math.round(top), Math.round(left), Math.round(maxH)];
}
export function closeMenus() { const m = document.querySelector('.popmenu'); if (!m) return false; m._close?.(); m.remove(); return true; }
export function menu(anchor, items) {
  closeMenus();
  const m = h(`<div class="popmenu glass" role="menu">${items.map((it, i) => `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}">${it.icon ? icon(it.icon) : ''}<span>${esc(it.label)}</span></button>`).join('')}</div>`);
  document.body.appendChild(m);
  // 1.8.2: the menu always opens inside the visible screen — below the status bar / notch and above the gesture bar
  // (Android draws the app edge-to-edge), capped to that height and scrolling inside when it is taller (a track menu
  // with 17 items used to run off the top of the screen)
  const r = anchor.getBoundingClientRect(), [top, left, maxH] = menuPlace(r, m.offsetWidth || 220, m.scrollHeight, viewportBox());
  m.style.maxHeight = maxH + 'px'; m.style.top = top + 'px'; m.style.left = left + 'px';
  const unbind = () => { document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', key, true); };
  const off = e => { if (!m.contains(e.target)) { m.remove(); unbind(); } };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); m.remove(); unbind(); anchor.focus?.(); } };
  m._close = unbind;
  setTimeout(() => { document.addEventListener('pointerdown', off, true); document.addEventListener('keydown', key, true); });
  m.onclick = e => { const b = e.target.closest('button'); if (!b) return; m.remove(); unbind(); items[+b.dataset.i].action(); };
  m.querySelector('button')?.focus({ preventScroll: true });
}

export function prompt(title, value = '', { placeholder = '', ok = 'Save' } = {}) {
  return new Promise(res => {
    const s = sheet(`<form class="dlg"><input class="field" name="v" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="80" autocomplete="off"><div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary">${esc(ok)}</button></div></form>`, { title, onClose: () => res(null) });
    const f = $('form', s.body), inp = $('input', f);
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
    $('[data-c]', f).onclick = () => s.close();
    f.onsubmit = e => { e.preventDefault(); const v = inp.value.trim(); res(v || null); s.close(); };
  });
}

export function confirmDlg(title, text, { ok = 'OK', danger = false } = {}) {
  return new Promise(res => {
    let done = false;
    const s = sheet(`<div class="dlg"><p class="muted">${esc(text)}</p><div class="row-end"><button class="btn ghost" data-c>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button></div></div>`, { title, onClose: () => { if (!done) res(false); } });
    $('[data-c]', s.body).onclick = () => s.close();
    $('[data-ok]', s.body).onclick = () => { done = true; res(true); s.close(); };
  });
}

export const fmtTime = (t, tenths = true) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return `${String(m).padStart(2, '0')}:${(tenths ? s.toFixed(1) : Math.floor(s).toString()).padStart(tenths ? 4 : 2, '0')}`; };
export const fmtDate = ts => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtDb = v => (Number.isFinite(v) ? v.toFixed(1) : '−∞');
