// 1.6.9 built-in artwork editor: the document model, templates and the renderer (pure; draws on any CanvasRenderingContext2D,
// unit-tested in Node with a recording context). Artwork is a square image made in LumaLab — background (solid colour,
// gradient or a photo with in-app adjustments), shapes and text layers — exported as a JPEG and attached to the release.
// Coordinates are fractions of the square (0–1) so the same document renders at any size.

export const ART_SIZE = 1400; // exported pixels (square; streaming services ask for ≥ 1400 px)
export const FONTS = [
  ['sans', 'Clean', 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif'],
  ['serif', 'Serif', 'Georgia, "Times New Roman", serif'],
  ['mono', 'Mono', 'ui-monospace, Menlo, Consolas, monospace'],
  ['condensed', 'Condensed', '"Arial Narrow", "Roboto Condensed", Arial, sans-serif'],
  ['rounded', 'Rounded', '"Trebuchet MS", "Verdana", sans-serif'],
];
export const fontStack = k => (FONTS.find(f => f[0] === k) || FONTS[0])[2];
export const SWATCHES = ['#000000', '#ffffff', '#f31b2c', '#ff7a1a', '#ffc23d', '#2bd98f', '#14c8d8', '#3d8bff', '#8b5cff', '#ff5cc8', '#9a9aa6', '#1c1c22'];
export const SHAPES = ['circle', 'ring', 'rect', 'triangle', 'line', 'wave', 'vinyl'];
export const ADJUST_DEFAULTS = { brightness: 100, contrast: 100, saturate: 100, blur: 0, grayscale: 0, darken: 0, zoom: 1, x: 0, y: 0 };

const clamp = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(+v) ? +v : a));
const isColor = c => /^#[0-9a-f]{6}$/i.test(String(c || ''));

export function textLayer(text, o = {}) {
  return { kind: 'text', text: String(text ?? '').slice(0, 80), x: 0.5, y: 0.5, size: 0.08, color: '#ffffff', font: 'sans', weight: 800, align: 'center', shadow: true, upper: false, rotation: 0, opacity: 1, ...o };
}
export function shapeLayer(shape, o = {}) {
  return { kind: 'shape', shape: SHAPES.includes(shape) ? shape : 'circle', x: 0.5, y: 0.5, size: 0.4, color: '#f31b2c', rotation: 0, opacity: 1, ...o };
}

/** templates: each a function of (title, artist) → document */
export const TEMPLATES = {
  studio: { label: 'Studio', make: (t, a) => ({ bg: { type: 'gradient', colors: ['#0b0b0f', '#3a0a10'], angle: 135 }, layers: [shapeLayer('vinyl', { x: 0.5, y: 0.44, size: 0.56, color: '#f31b2c' }), textLayer(t, { y: 0.83, size: 0.075 }), textLayer(a, { y: 0.91, size: 0.038, weight: 500, color: '#c9c9d1' })] }) },
  sunset: { label: 'Sunset', make: (t, a) => ({ bg: { type: 'gradient', colors: ['#ff7a1a', '#8b5cff'], angle: 180 }, layers: [shapeLayer('circle', { x: 0.5, y: 0.42, size: 0.42, color: '#ffc23d', opacity: 0.95 }), shapeLayer('wave', { x: 0.5, y: 0.66, size: 1, color: '#1c1c22', opacity: 0.55 }), textLayer(t, { y: 0.82, size: 0.08, upper: true }), textLayer(a, { y: 0.9, size: 0.04, weight: 600 })] }) },
  minimal: { label: 'Minimal', make: (t, a) => ({ bg: { type: 'solid', colors: ['#f4f1ea', '#f4f1ea'], angle: 0 }, layers: [shapeLayer('line', { x: 0.5, y: 0.55, size: 0.5, color: '#1c1c22' }), textLayer(t, { y: 0.46, size: 0.07, color: '#1c1c22', font: 'serif', weight: 600 }), textLayer(a, { y: 0.62, size: 0.035, color: '#4a4a52', weight: 400, upper: true, shadow: false })] }) },
  neon: { label: 'Neon', make: (t, a) => ({ bg: { type: 'solid', colors: ['#050507', '#050507'], angle: 0 }, layers: [shapeLayer('ring', { x: 0.5, y: 0.5, size: 0.72, color: '#ff5cc8' }), shapeLayer('ring', { x: 0.5, y: 0.5, size: 0.6, color: '#14c8d8', opacity: 0.8 }), textLayer(t, { y: 0.5, size: 0.085, color: '#ffffff', font: 'condensed', upper: true }), textLayer(a, { y: 0.92, size: 0.034, color: '#14c8d8', weight: 600, upper: true })] }) },
  bold: { label: 'Bold type', make: (t, a) => ({ bg: { type: 'solid', colors: ['#f31b2c', '#f31b2c'], angle: 0 }, layers: [textLayer(t, { x: 0.08, y: 0.3, size: 0.14, align: 'left', upper: true, font: 'condensed', weight: 900, shadow: false }), textLayer(a, { x: 0.08, y: 0.88, size: 0.045, align: 'left', weight: 700, color: '#000000', shadow: false }), shapeLayer('rect', { x: 0.82, y: 0.8, size: 0.2, color: '#000000' })] }) },
  ocean: { label: 'Ocean', make: (t, a) => ({ bg: { type: 'gradient', colors: ['#14c8d8', '#0b2a6b'], angle: 160 }, layers: [shapeLayer('wave', { x: 0.5, y: 0.6, size: 1, color: '#ffffff', opacity: 0.35 }), shapeLayer('wave', { x: 0.5, y: 0.7, size: 1, color: '#ffffff', opacity: 0.2 }), textLayer(t, { y: 0.3, size: 0.08, font: 'rounded' }), textLayer(a, { y: 0.38, size: 0.038, weight: 500 })] }) },
  photo: { label: 'Photo', make: (t, a) => ({ bg: { type: 'image', colors: ['#111111', '#333333'], angle: 0, adjust: { ...ADJUST_DEFAULTS, darken: 25 } }, layers: [textLayer(t, { y: 0.84, size: 0.075 }), textLayer(a, { y: 0.91, size: 0.036, weight: 500 })] }) },
};

export function newArtwork(title = 'Untitled', artist = '', template = 'studio') {
  const T = TEMPLATES[template] || TEMPLATES.studio;
  return normalizeArtwork({ template, ...T.make(title || 'Untitled', artist || '') });
}

/** keep a document within bounds (anything loaded or edited goes through this) */
export function normalizeArtwork(d = {}) {
  const bg = d.bg || {};
  const out = {
    template: d.template || 'studio',
    bg: { type: ['solid', 'gradient', 'image'].includes(bg.type) ? bg.type : 'solid', colors: [isColor(bg.colors?.[0]) ? bg.colors[0] : '#111111', isColor(bg.colors?.[1]) ? bg.colors[1] : isColor(bg.colors?.[0]) ? bg.colors[0] : '#111111'], angle: clamp(bg.angle ?? 135, 0, 360),
      adjust: Object.fromEntries(Object.entries(ADJUST_DEFAULTS).map(([k, v]) => [k, clamp(bg.adjust?.[k] ?? v, k === 'zoom' ? 1 : k === 'x' || k === 'y' ? -1 : 0, k === 'zoom' ? 4 : k === 'x' || k === 'y' ? 1 : k === 'blur' ? 20 : k === 'grayscale' || k === 'darken' ? 100 : 200)])) },
    layers: (d.layers || []).slice(0, 24).map(l => l.kind === 'text'
      ? { ...textLayer(''), ...l, text: String(l.text ?? '').slice(0, 80), x: clamp(l.x, -0.2, 1.2), y: clamp(l.y, -0.2, 1.2), size: clamp(l.size, 0.015, 0.3), color: isColor(l.color) ? l.color : '#ffffff', align: ['left', 'center', 'right'].includes(l.align) ? l.align : 'center', weight: clamp(l.weight ?? 700, 100, 900), rotation: clamp(l.rotation ?? 0, -180, 180), opacity: clamp(l.opacity ?? 1, 0, 1) }
      : { ...shapeLayer('circle'), ...l, kind: 'shape', shape: SHAPES.includes(l.shape) ? l.shape : 'circle', x: clamp(l.x, -0.2, 1.2), y: clamp(l.y, -0.2, 1.2), size: clamp(l.size, 0.02, 1.5), color: isColor(l.color) ? l.color : '#f31b2c', rotation: clamp(l.rotation ?? 0, -180, 180), opacity: clamp(l.opacity ?? 1, 0, 1) }),
  };
  return out;
}

/** CSS filter string for the photo adjustments (canvas ctx.filter) */
export const photoFilter = a => `brightness(${a.brightness}%) contrast(${a.contrast}%) saturate(${a.saturate}%) grayscale(${a.grayscale}%)${a.blur ? ` blur(${a.blur}px)` : ''}`;

/** source rect of a photo covering the square, with zoom and pan (-1..1) */
export function coverRect(iw, ih, zoom = 1, px = 0, py = 0) {
  const side = Math.min(iw, ih) / Math.max(1, zoom);
  const sx = (iw - side) / 2 * (1 + clamp(px, -1, 1)), sy = (ih - side) / 2 * (1 + clamp(py, -1, 1));
  return { sx: clamp(sx, 0, iw - side), sy: clamp(sy, 0, ih - side), sw: side, sh: side };
}

/** approximate box of a layer (fractions) for tap-to-select */
export function layerBox(l) {
  if (l.kind === 'text') { const w = Math.min(1.2, Math.max(0.05, (l.text || '').length * l.size * 0.58)), h = l.size * 1.3; const x0 = l.align === 'left' ? l.x : l.align === 'right' ? l.x - w : l.x - w / 2; return { x0, y0: l.y - h / 2, x1: x0 + w, y1: l.y + h / 2 }; }
  const s = l.shape === 'line' || l.shape === 'wave' ? { w: l.size, h: 0.08 } : { w: l.size, h: l.size };
  return { x0: l.x - s.w / 2, y0: l.y - s.h / 2, x1: l.x + s.w / 2, y1: l.y + s.h / 2 };
}
/** top-most layer under a point (fractions), or -1 */
export function hitLayer(doc, x, y) {
  for (let i = doc.layers.length - 1; i >= 0; i--) { const b = layerBox(doc.layers[i]); if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return i; }
  return -1;
}

/** render the document onto a 2D context of `size`×`size`. `image` = the background photo (an Image/ImageBitmap) */
export function drawArtwork(g, doc, size, image = null) {
  const d = normalizeArtwork(doc), S = size;
  g.save();
  g.clearRect(0, 0, S, S);
  // background
  if (d.bg.type === 'gradient') {
    const a = (d.bg.angle - 90) * Math.PI / 180, cx = S / 2, cy = S / 2, r = S / 2;
    const gr = g.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    gr.addColorStop(0, d.bg.colors[0]); gr.addColorStop(1, d.bg.colors[1]); g.fillStyle = gr;
  } else g.fillStyle = d.bg.colors[0];
  g.fillRect(0, 0, S, S);
  if (d.bg.type === 'image' && image) {
    const A = d.bg.adjust, iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height, r = coverRect(iw, ih, A.zoom, A.x, A.y);
    g.save(); g.filter = photoFilter(A); g.drawImage(image, r.sx, r.sy, r.sw, r.sh, 0, 0, S, S); g.restore();
    if (A.darken > 0) { g.fillStyle = `rgba(0,0,0,${A.darken / 100})`; g.fillRect(0, 0, S, S); }
  }
  for (const l of d.layers) {
    g.save(); g.globalAlpha = l.opacity; g.translate(l.x * S, l.y * S); if (l.rotation) g.rotate(l.rotation * Math.PI / 180);
    if (l.kind === 'text') {
      const txt = l.upper ? l.text.toUpperCase() : l.text; if (!txt) { g.restore(); continue; }
      g.font = `${l.weight} ${Math.round(l.size * S)}px ${fontStack(l.font)}`; g.textAlign = l.align; g.textBaseline = 'middle'; g.fillStyle = l.color;
      if (l.shadow) { g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = S * 0.012; g.shadowOffsetY = S * 0.004; }
      g.fillText(txt, 0, 0, S * 0.94);
    } else drawShape(g, l, S);
    g.restore();
  }
  g.restore();
  return d;
}

function drawShape(g, l, S) {
  const s = l.size * S; g.fillStyle = l.color; g.strokeStyle = l.color;
  switch (l.shape) {
    case 'circle': g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 2); g.fill(); break;
    case 'ring': g.lineWidth = Math.max(2, s * 0.045); g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 2); g.stroke(); break;
    case 'rect': g.fillRect(-s / 2, -s / 2, s, s); break;
    case 'triangle': g.beginPath(); g.moveTo(0, -s / 2); g.lineTo(s / 2, s / 2); g.lineTo(-s / 2, s / 2); g.closePath(); g.fill(); break;
    case 'line': g.fillRect(-s / 2, -Math.max(2, S * 0.004), s, Math.max(4, S * 0.008)); break;
    case 'wave': { g.beginPath(); g.moveTo(-s / 2, 0); for (let i = 0; i <= 48; i++) { const x = -s / 2 + (i / 48) * s; g.lineTo(x, Math.sin(i / 48 * Math.PI * 4) * S * 0.035); } g.lineTo(s / 2, S); g.lineTo(-s / 2, S); g.closePath(); g.fill(); break; }
    case 'vinyl': {
      g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 2); g.fillStyle = '#0a0a0c'; g.fill();
      g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = Math.max(1, S * 0.002); for (let k = 0.2; k < 0.5; k += 0.035) { g.beginPath(); g.arc(0, 0, s * k, 0, Math.PI * 2); g.stroke(); }
      g.beginPath(); g.arc(0, 0, s * 0.17, 0, Math.PI * 2); g.fillStyle = l.color; g.fill();
      g.beginPath(); g.arc(0, 0, s * 0.02, 0, Math.PI * 2); g.fillStyle = '#000'; g.fill(); break;
    }
  }
}
