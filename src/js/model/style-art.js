// 1.8.3 preset art for the Vocal Styles cards: every style gets its own generated cover — a two-colour gradient in its
// category's colour family and a small vector pattern in the category's motif (Essentials: dots · Hip Hop: flames ·
// Hyperpop: rays · Sci-Fi: waves), seeded by the style id so it is the same on every device and every render.
// Pure (no DOM): returns colours and an SVG string. The card's icon sits on top (ui/vocalstyles.js STYLE_ICONS).

/** small stable hash of a string → 32-bit unsigned */
export function seedOf(str) { let h = 2166136261; for (const ch of String(str)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
/** mulberry32 PRNG from a seed → () => [0, 1) */
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const hex = n => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
export function hexToHsl(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return [255, 0.6, 0.6];
  const v = parseInt(m[1], 16), r = (v >> 16 & 255) / 255, g = (v >> 8 & 255) / 255, b = (v & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1)); let hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hh *= 60; if (hh < 0) hh += 360; return [hh, s, l];
}
export function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${hex((r + m) * 255)}${hex((g + m) * 255)}${hex((b + m) * 255)}`;
}

const f1 = n => (Math.round(n * 10) / 10).toString();
/** the pattern for a category motif, drawn in a 100 × 100 box */
function motif(kind, R) {
  let g = '';
  if (kind === 'dots') {
    for (let i = 0; i < 14; i++) g += `<circle cx="${f1(R() * 100)}" cy="${f1(R() * 100)}" r="${f1(2 + R() * 9)}" opacity="${f1(0.15 + R() * 0.45)}"/>`;
  } else if (kind === 'flame') {
    for (let i = 0; i < 6; i++) { const x = 8 + i * 16 + R() * 6, h = 35 + R() * 50, w = 7 + R() * 6; g += `<path d="M${f1(x - w)} 100Q${f1(x - w * 1.4)} ${f1(100 - h * 0.55)} ${f1(x + w * 0.3)} ${f1(100 - h)}Q${f1(x + w * 1.5)} ${f1(100 - h * 0.5)} ${f1(x + w)} 100Z" opacity="${f1(0.2 + R() * 0.35)}"/>`; }
  } else if (kind === 'ticks') {
    const cx = 20 + R() * 60, cy = 20 + R() * 60;
    for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2 + R() * 0.2, r0 = 10 + R() * 8, r1 = 40 + R() * 45; g += `<line x1="${f1(cx + r0 * Math.cos(a))}" y1="${f1(cy + r0 * Math.sin(a))}" x2="${f1(cx + r1 * Math.cos(a))}" y2="${f1(cy + r1 * Math.sin(a))}" stroke-width="${f1(1.5 + R() * 3)}" opacity="${f1(0.2 + R() * 0.4)}"/>`; }
  } else {
    for (let i = 0; i < 5; i++) { const y = 15 + i * 18 + R() * 6, amp = 4 + R() * 7, fr = 1.5 + R() * 2.5; let d = ''; for (let x = 0; x <= 100; x += 5) d += `${d ? 'L' : 'M'}${x} ${f1(y + amp * Math.sin((x / 100) * Math.PI * 2 * fr + i))}`; g += `<path d="${d}" fill="none" stroke-width="${f1(1.5 + R() * 2)}" opacity="${f1(0.25 + R() * 0.4)}"/>`; }
  }
  return g;
}

/**
 * The generated cover of one style: { a, b, angle, svg }. a / b are the gradient colours (#rrggbb), angle the gradient
 * direction in degrees, svg the pattern layer (white strokes / fills, sized to cover the card).
 * @param {{id:string, cat:string}} style
 * @param {{color:string, ring:string}} category  (model/tune.js STYLE_CATEGORIES entry)
 */
export function styleArt(style, category) {
  const R = rng(seedOf(style?.id || 'style')), [h, s] = hexToHsl(category?.color || '#7C6CFF');
  const a = hslToHex(h + (R() - 0.5) * 36, Math.min(0.95, s * 0.9 + 0.1), 0.42 + R() * 0.12);
  const b = hslToHex(h + 40 + R() * 60, Math.min(0.9, s * 0.7 + 0.15), 0.16 + R() * 0.08);
  const angle = Math.round(110 + R() * 120);
  const svg = `<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true" fill="#fff" stroke="#fff">${motif(category?.ring || 'dots', R)}</svg>`;
  return { a, b, angle, svg };
}
