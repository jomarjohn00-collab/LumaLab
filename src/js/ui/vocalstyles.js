// 1.7.7 Vocal Styles panel (studio tool row → AutoPitch pill). One big Intensity knob whose ring is drawn — and
// animated — in the style of the open category (Essentials: blue dotted arc · Hip Hop: red flame · Hyperpop: orange
// radiating ticks · Sci-Fi: teal wavy ring), the word under it (Light … Heaviest), the categories, and a row of round
// style buttons. Header: the track, its key / scale ("Chromatic" by default for hard styles), Tune settings and close.
// Everything here edits track.tune only (model/tune.js): a style never touches the FX rack, and recordings stay dry.
import { $, esc, icon, sheet, toast, menu } from './dom.js';
import { app, commit, changed, track, snapshotForUndo } from '../state.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { STYLE_CATEGORIES, VOCAL_STYLES, findTuneStyle, tuneStyleId, intensityWord, normTune, setTuneStyle, TUNE_SCALES, tuneCorrects } from '../model/tune.js';
import { styleArt } from '../model/style-art.js';

/* ------------------------------ own style glyphs (24×24, stroke) ------------------------------ */
const G = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const STYLE_ICONS = {
  vsClassic: G('<path d="M5 19l9-9"/><path d="M14 4l6 6-4 1-3-3z"/><circle cx="6" cy="18" r="1.2"/>'),
  vsDuet: G('<circle cx="8.5" cy="10" r="3.5"/><circle cx="15.5" cy="10" r="3.5"/><path d="M4 19c1.2-2.5 3-3.5 4.5-3.5M20 19c-1.2-2.5-3-3.5-4.5-3.5"/>'),
  vsHarmony: G('<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="1.6"/><circle cx="14" cy="12" r="1.6"/><circle cx="10" cy="17" r="1.6"/>'),
  vsNatural: G('<path d="M12 21c-5-3-7-7-7-11a7 7 0 0 1 14 0c0 4-2 8-7 11z"/><path d="M12 21V9"/><path d="M12 13l-3-2M12 11l3-2"/>'),
  vsThird: G('<circle cx="12" cy="12" r="8"/><path d="M12 4v16M5.1 8l13.8 8M5.1 16l13.8-8"/>'),
  vsRap: G('<path d="M3 12c2-5 4-5 6 0s4 5 6 0 4-5 6 0"/><circle cx="12" cy="12" r="9"/>'),
  vsStone: G('<path d="M5 15l3-8 7-2 4 6-3 8-8 1z"/><path d="M8 7l3 6 8-2M11 13l-3 7"/>'),
  vsYummy: G('<path d="M7 20l3-9 7 2-3 9"/><path d="M10 11c-1-4 1-7 4-7 2.5 0 4 2 3 9"/>'),
  vsCard: G('<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M9 8h6M9 12h6M12 15.5l1.5 1.5-1.5 1.5-1.5-1.5z"/>'),
  vsOcean: G('<path d="M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 14c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 19c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>'),
  vsStack: G('<rect x="4" y="6" width="16" height="4" rx="2"/><rect x="4" y="14" width="16" height="4" rx="2"/><path d="M8 8h.01M8 16h.01"/>'),
  vsAdlib: G('<path d="M4 14v-4l9-5v14l-9-5z"/><path d="M17 9c1.5 1.5 1.5 4.5 0 6M19.5 6.5c3 3 3 8 0 11"/>'),
  vsSim: G('<circle cx="12" cy="12" r="8"/><path d="M8 12a4 4 0 0 1 8 0M10 12a2 2 0 0 0 4 0"/><path d="M12 4v3"/>'),
  vsShift: G('<path d="M12 20V6M7 11l5-5 5 5"/><path d="M5 20h14"/><circle cx="12" cy="4" r="1"/>'),
  vsHyper: G('<path d="M4 6l8 6-8 6M20 6l-8 6 8 6"/>'),
  vsBitz: G('<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="9" y="14" width="6" height="6"/><path d="M7 10v4h2M17 10v4h-2"/>'),
  vsAmped: G('<rect x="5" y="4" width="14" height="16" rx="2"/><circle cx="12" cy="13" r="4"/><path d="M8 7.5h.01M11 7.5h.01M14 7.5h2"/>'),
  vsRobot: G('<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 8V5M9 13h.01M15 13h.01M9.5 16.5h5"/><circle cx="12" cy="4" r="1"/>'),
  vsFuture: G('<path d="M4 18l6-6 3 3 7-7"/><path d="M15 8h5v5"/><path d="M4 7h4M4 11h2"/>'),
  vsKraft: G('<circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="7" r="2.5"/><circle cx="12" cy="17" r="2.5"/><path d="M9 8.5l2 6M15 8.5l-2 6M9.5 7h5"/>'),
  vsGorgon: G('<path d="M12 21c-4 0-7-3-7-7 0-5 3-9 7-9s7 4 7 9c0 4-3 7-7 7z"/><path d="M9 11c.5 1 1.5 1 2 0M13 11c.5 1 1.5 1 2 0M5 9C3 8 3 5 4 4M19 9c2-1 2-4 1-5"/>'),
  vsHalo: G('<ellipse cx="12" cy="6" rx="6" ry="2.2"/><path d="M8 21l1-9h6l1 9"/><circle cx="12" cy="13.5" r="1"/>'),
};

/* ------------------------------ the knob and its ring ------------------------------ */
const A0 = -225, SPAN = 270, C = 100;
const pt = (r, deg) => [C + r * Math.cos(deg * Math.PI / 180), C + r * Math.sin(deg * Math.PI / 180)];
const f1 = n => n.toFixed(1);
/** the category ring for intensity k (0..1): SVG markup */
export function ringSvg(kind, k) {
  const end = A0 + SPAN * Math.max(0, Math.min(1, k)); let g = '';
  if (kind === 'dots') {
    const N = 34;
    for (let i = 0; i < N; i++) { const a = A0 + SPAN * i / (N - 1), on = a <= end + 0.01, [x, y] = pt(80, a), r = 1.6 + 2.2 * i / (N - 1); g += `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}" class="${on ? 'on' : 'off'}" style="--i:${i}"/>`; }
  } else if (kind === 'ticks') {
    const N = 44;
    for (let i = 0; i < N; i++) { const a = A0 + SPAN * i / (N - 1), on = a <= end + 0.01, len = 6 + 10 * ((i * 37) % 11) / 10 + 8 * i / N, [x0, y0] = pt(76, a), [x1, y1] = pt(76 + len, a); g += `<line x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x1)}" y2="${f1(y1)}" class="${on ? 'on' : 'off'}" style="--i:${i % 7}"/>`; }
  } else if (kind === 'wave') {
    const path = (a1, a2) => { let d = ''; for (let a = a1; a <= a2; a += 2) { const r = 82 + 7 * Math.sin((a - A0) * Math.PI / 180 * 14), [x, y] = pt(r, a); d += (d ? 'L' : 'M') + f1(x) + ' ' + f1(y); } return d; };
    g += `<path class="off" d="${path(A0, A0 + SPAN)}"/>` + (k > 0.005 ? `<path class="on" d="${path(A0, end)}"/>` : '');
  } else { // flame
    const tongues = []; const N = 18;
    for (let i = 0; i < N; i++) { const a = A0 + SPAN * i / (N - 1); if (a > end + 0.01) break; tongues.push(a); }
    const flame = (a, h, w) => { const [bx1, by1] = pt(70, a - w), [bx2, by2] = pt(70, a + w), [tx, ty] = pt(70 + h, a + w * 0.6), [cx1, cy1] = pt(70 + h * 0.55, a - w * 1.2), [cx2, cy2] = pt(70 + h * 0.6, a + w * 1.6); return `M${f1(bx1)} ${f1(by1)}Q${f1(cx1)} ${f1(cy1)} ${f1(tx)} ${f1(ty)}Q${f1(cx2)} ${f1(cy2)} ${f1(bx2)} ${f1(by2)}Z`; };
    g += tongues.map((a, i) => `<path class="on fl" style="--i:${i % 5}" d="${flame(a, 10 + 10 * Math.abs(Math.sin(i * 2.3)) + 34 * Math.pow(i / (N - 1), 1.6), 12)}"/>`).join(''); // the flame grows toward the end of the arc
    g += `<path class="off" d="M${pt(72, A0).map(f1).join(' ')}A72 72 0 1 1 ${pt(72, A0 + SPAN).map(f1).join(' ')}"/>`;
  }
  const [nx, ny] = pt(44, end);
  return `<svg class="vs7-svg" viewBox="0 0 200 200" aria-hidden="true"><g class="ring ${kind}">${g}</g>
    <circle class="face" cx="100" cy="100" r="62"/><circle class="face-hl" cx="100" cy="100" r="61"/>
    <line class="needle" x1="${f1(pt(30, end)[0])}" y1="${f1(pt(30, end)[1])}" x2="${f1(nx)}" y2="${f1(ny)}"/></svg>`;
}

const FLAT = { 1: 'D♭', 3: 'E♭', 6: 'G♭', 8: 'A♭', 10: 'B♭' };
/** C, C♯/D♭, D … like the reference key row */
const noteLabel = i => (FLAT[i] ? `${NOTE_NAMES[i].replace('#', '♯')}/${FLAT[i]}` : NOTE_NAMES[i]);
/** 1.8.1 scale chips in the reference order (Custom first, then Chromatic) */
const SCALE_ORDER = [['chromatic', 'Chromatic'], ['major', 'Major'], ['minor', 'Minor'], ['majorPentatonic', 'Major Pentatonic'], ['minorPentatonic', 'Minor Pentatonic']].filter(([v]) => TUNE_SCALES.some(s => s[0] === v));
const scaleLabel = x => (x.scale === 'chromatic' && x.mask == null ? 'Chromatic' : `${NOTE_NAMES[x.key]} ${(TUNE_SCALES.find(s => s[0] === x.scale)?.[1] || x.scale)}`);

/** 1.8.3 preset art card: generated gradient + pattern (model/style-art.js) with the style's icon and name */
function card(v, c, sel) {
  const art = styleArt(v, c);
  return `<button class="vs7-st vs9-card ${sel ? 'on' : ''}" data-vsstyle="${v.id}" role="option" aria-selected="${sel}" title="${esc(v.desc)}" style="--a:${art.a};--b:${art.b};--ang:${art.angle}deg"><span class="vs9-art" aria-hidden="true">${art.svg}</span><span class="vs7-ic">${STYLE_ICONS[v.icon] || icon('tune')}</span><small>${esc(v.name)}</small></button>`;
}

let current = null;
export function closeVocalStyles() { current?.close(); }
/** open the Vocal Styles panel for a track (an audio track; the selected one by default) */
export function openVocalStyles(trackId = app.selectedTrack) {
  const audio = () => app.project.tracks.filter(t => t.type === 'audio');
  let tid = track(trackId)?.type === 'audio' ? trackId : audio()[0]?.id;
  if (!tid) return toast('Add a vocal (audio) track first');
  const s = sheet('<div class="vs7"></div>', { title: 'Vocal Styles', cls: 'vs7-sheet', key: 'vocal-styles', onClose: () => { current = null; app.removeEventListener('change', onChange); window.removeEventListener('resize', place); } });
  if (s.vs7) return s; s.vs7 = true; current = s;
  const box = $('.vs7', s.body), T = () => track(tid);
  const tune = () => normTune(T()?.tune, app.project);
  let cat = findTuneStyle(tuneStyleId(tune()))?.cat || 'essentials', scaleOpen = false, gesture = null;
  const locked = () => app.readOnly || !app.canEditTrack(T());
  const edit = (label, fn) => { if (locked()) { toast('This track is read-only'); return false; } commit(label, () => { const t = T(); const x = normTune(t.tune, app.project); fn(x); t.tune = normTune(x, app.project); }, { render: false }); return true; };

  const render = () => {
    const t = T(); if (!t) return s.close();
    const x = tune(), on = x.enabled, sid = tuneStyleId(x), c = STYLE_CATEGORIES.find(q => q.id === cat) || STYLE_CATEGORIES[0];
    const chrom = x.scale === 'chromatic' && x.mask == null;
    const k = on ? x.strength : 0, styles = VOCAL_STYLES.filter(v => v.cat === c.id), sel = findTuneStyle(sid), corrKnob = !on || sid === 'classic'; // 1.7.9: the Intensity knob is pitch correction — Classic only
    box.innerHTML = `<header class="vs7-head">
        <button class="vs7-trk" data-vstrk aria-label="Track: ${esc(t.name)}">${icon('mic')}<span>${esc(t.name)}</span></button>
        <button class="vs7-scale ${scaleOpen ? 'on' : ''}" data-vsscale aria-expanded="${scaleOpen}" aria-label="Key and scale">${esc(scaleLabel(x))}${icon('chevDown')}</button>
        <span class="spacer"></span>
        <button class="icon-btn sm vs7-set" data-vsset aria-label="Tune settings" title="LumaTune settings: strength, key, notes, detune, voice range">${icon('sliders')}</button>
        <button class="icon-btn sm" data-vsx aria-label="Close">${icon('x')}</button></header>
      ${scaleOpen ? `<div class="vs7-pop vs8-pop" role="group" aria-label="Key and scale">
        <div class="vs7-keys vs8-keys ${chrom ? 'dim' : ''}" role="radiogroup" aria-label="Key${chrom ? ' (not used by Chromatic)' : ''}">${NOTE_NAMES.map((n, i) => `<button class="${i === x.key && !chrom ? 'on' : ''}" data-vskey="${i}" role="radio" aria-checked="${i === x.key}" ${chrom ? 'aria-disabled="true" tabindex="-1"' : ''}>${noteLabel(i)}</button>`).join('')}</div>
        <div class="vs7-scales vs8-scales" role="radiogroup" aria-label="Scale"><button class="${x.mask != null ? 'on' : ''}" data-vscustom role="radio" aria-checked="${x.mask != null}">${icon('sliders')} Custom</button>${SCALE_ORDER.map(([v, l]) => `<button class="${v === x.scale && x.mask == null ? 'on' : ''}" data-vsscl="${v}" role="radio" aria-checked="${v === x.scale && x.mask == null}">${esc(l)}</button>`).join('')}</div>
        <button class="vs8-detect" data-vslearn>${icon('sparkle')} AutoDetect Key</button><small class="muted" data-vsmsg></small></div>` : ''}
      ${corrKnob ? `<div class="vs7-knobwrap"><div class="vs7-knob ring-${c.ring} ${on ? '' : 'idle'}" style="--vc:${c.color}" data-vsknob tabindex="0" role="slider" aria-label="Intensity" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(k * 100)}" aria-valuetext="${intensityWord(k)}">${ringSvg(c.ring, k)}
        <input type="range" class="sr-range" min="0" max="100" step="1" value="${Math.round(k * 100)}" data-vsk aria-label="Intensity"></div>
        <b class="vs7-word" data-vsword>${on ? intensityWord(k) : 'Off'}</b><small class="vs7-intensity-label">Intensity</small></div>
` : `<div class="vs7-knobwrap vs8-amt" data-vsamtbox style="--vc:${c.color}">
        <div class="vs7-knob vs8-aknob ring-${c.ring} ${on ? '' : 'idle'}" style="--vc:${c.color}" data-vsaknob tabindex="0" role="slider" aria-label="${esc(sel?.name || 'Style')} intensity" aria-valuemin="1" aria-valuemax="100" aria-valuenow="${Math.round(x.amount * 100)}" aria-valuetext="${Math.round(x.amount * 100)} percent">${ringSvg(c.ring, x.amount)}
          <input id="vs7amt" type="range" class="vs7-amt-range vs8-krange" min="1" max="100" step="1" value="${Math.round(x.amount * 100)}" data-vsamt aria-label="${esc(sel?.name || 'Style')} intensity" aria-valuetext="${Math.round(x.amount * 100)} percent" style="--p:${Math.round(x.amount * 100)}%"></div>
        <b class="vs7-word" data-vsaword>${intensityWord(x.amount)}</b><small class="vs7-intensity-label">Intensity · <output class="vs7-amt-val" data-vsamtval for="vs7amt">${Math.round(x.amount * 100)}%</output></small>
        <div class="vs7-nocorr vs8-nocorr" data-vsnocorr><b>No pitch correction</b><small>Only <b>Classic</b> auto-tunes — ${esc(sel?.name || 'this style')} is its own EQ, compression, saturation, de-ess and space at ${Math.round(x.amount * 100)}%.</small></div></div>
`}
      <div class="vs8-tip" data-vstip hidden role="status"><span data-vstipl></span><b data-vstipv></b></div>
      <nav class="vs7-tabs" role="tablist">${STYLE_CATEGORIES.map(q => `<button class="${q.id === c.id ? 'on' : ''}" data-vscat="${q.id}" role="tab" aria-selected="${q.id === c.id}">${esc(q.name)}</button>`).join('')}</nav>
      <div class="vs7-styles vs9-cards" role="listbox" aria-label="${esc(c.name)} styles">${styles.map(v => card(v, c, on && v.id === sid)).join('')}</div>
      ${on && sel && !tuneCorrects(x) ? `<div class="vs9-blend" data-vsblendbox><label for="vs9blend">Blend</label>
        <input id="vs9blend" type="range" class="vs9-blend-range" min="0" max="100" step="1" value="${Math.round(x.blend * 100)}" data-vsblend aria-label="${esc(sel.name)} blend (dry / wet)" aria-valuetext="${Math.round(x.blend * 100)} percent wet" style="--p:${Math.round(x.blend * 100)}%">
        <output data-vsblendval for="vs9blend">${Math.round(x.blend * 100)}%</output><small class="muted">Dry ↔ Wet</small></div>` : ''}
      <p class="small muted vs7-desc" data-vsdesc role="status" aria-live="polite">${on && sel ? `<b>${esc(sel.name)}</b> — ${esc(sel.desc)}` : 'Pick a style — AutoPitch turns on. Your recording stays dry; the style plays live and in exports.'}</p>`;
  };
  const paintKnob = k => {
    const kn = $('[data-vsknob]', box); if (!kn) return; const c = STYLE_CATEGORIES.find(q => q.id === cat);
    const svg = $('svg', kn); svg.outerHTML = ringSvg(c.ring, k); kn.setAttribute('aria-valuenow', Math.round(k * 100)); kn.setAttribute('aria-valuetext', intensityWord(k));
    const w = $('[data-vsword]', box); if (w) w.textContent = intensityWord(k); const r = $('[data-vsk]', box); if (r) r.value = Math.round(k * 100);
  };
  const setK = (k, final = false) => {
    k = Math.max(0, Math.min(1, k)); const t = T(); if (!t || locked()) return;
    if (gesture !== 'k') { snapshotForUndo('AutoPitch intensity'); gesture = 'k'; }
    t.tune = normTune({ ...t.tune, enabled: true, strength: k }, app.project); paintKnob(k); changed({ render: false });
    if (final) gesture = null;
  };

  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset, t = T(); if (!t) return;
    if (d.vsx !== undefined) return s.close();
    if (d.vsset !== undefined) { const m = await import('./tune.js'); return m.openTune(t.id); }
    if (d.vstrk !== undefined) { const list = audio(); if (list.length < 2) return; return menu(b, list.map(a => ({ label: a.name, icon: a.id === tid ? 'check' : 'mic', action: () => { tid = a.id; app.selectedTrack = a.id; cat = findTuneStyle(tuneStyleId(tune()))?.cat || cat; app.emit('change'); render(); } }))); }
    if (d.vsscale !== undefined) { scaleOpen = !scaleOpen; return render(); }
    if (d.vscat) { cat = d.vscat; return render(); }
    if (d.vskey !== undefined) { edit('AutoPitch key', x => { x.key = +d.vskey; x.mask = null; if (x.scale === 'chromatic') x.scale = 'major'; }); return render(); } // 1.8.1: a key on a Chromatic track switches it to that key's major
    if (d.vscustom !== undefined) { const m = await import('./tune.js'); m.openTune(t.id); toast('Tap notes on the keyboard to build your own scale', 2200); return; }
    if (d.vsscl) { edit('AutoPitch scale', x => { x.scale = d.vsscl; x.mask = null; }); return render(); }
    if (d.vslearn !== undefined) {
      const msg = $('[data-vsmsg]', box); b.disabled = true; if (msg) msg.textContent = 'Listening to this track…';
      try { const { autoDetectKey } = await import('./autopitch.js'); const r = await autoDetectKey(t); edit('Learn key', x => { x.key = r.key; x.scale = /minor/i.test(r.scale) ? 'minor' : 'major'; x.mask = null; }); render(); toast(r.source === 'detected' ? `Key: ${r.name}` : `Best guess ${r.name}`); }
      catch (err) { if (msg) msg.textContent = `Could not detect the key: ${err.message}`; b.disabled = false; }
      return;
    }
    if (d.vsstyle) {
      const st = findTuneStyle(d.vsstyle); if (!st) return;
      if (locked()) return toast('This track is read-only');
      commit(`Vocal style ${st.name}`, () => { setTuneStyle(t, st.id, app.project); if (st.tune?.scale === 'chromatic') t.tune.scale = 'chromatic'; }, { render: false });
      render(); return; // 1.8.3: no toast — it covered the style description; the description (role=status) announces the style
    }
  });
  // knob: drag up / right = more; arrows; the hidden range input is the accessible / test path
  let drag = null;
  // 1.8.1: while a knob turns, a bubble above it names what it sets and its value (like the reference)
  const tip = (show, kind, pct) => {
    const el = $('[data-vstip]', box); if (!el) return; el.hidden = !show; if (!show) return;
    $('[data-vstipl]', el).textContent = kind === 'a' ? 'Style Intensity' : 'Pitch Correction Intensity'; $('[data-vstipv]', el).textContent = `${Math.round(pct)}%`;
    const kn = $(kind === 'a' ? '[data-vsaknob]' : '[data-vsknob]', box); if (kn) { el.style.top = Math.max(0, kn.offsetTop - 34) + 'px'; }
  };
  box.addEventListener('pointerdown', e => {
    const kn = e.target.closest('[data-vsknob],[data-vsaknob]'); if (!kn) return; e.preventDefault();
    const kind = kn.dataset.vsaknob !== undefined ? 'a' : 'k', x = tune();
    drag = { kind, x: e.clientX, y: e.clientY, k0: kind === 'a' ? x.amount : x.enabled ? x.strength : 0, id: e.pointerId }; kn.setPointerCapture?.(e.pointerId); kn.classList.add('drag');
    tip(true, kind, drag.k0 * 100);
  });
  box.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return; const v = drag.k0 + (e.clientX - drag.x - (e.clientY - drag.y)) / 180;
    if (drag.kind === 'a') { const pct = Math.max(1, Math.min(100, Math.round(v * 100))); setAmt(pct); tip(true, 'a', pct); }
    else { setK(v); tip(true, 'k', Math.max(0, Math.min(1, v)) * 100); }
  });
  const end = () => { if (!drag) return; const kind = drag.kind; drag = null; gesture = null; $('[data-vsknob],[data-vsaknob]', box)?.classList.remove('drag'); tip(false); if (kind === 'a') setAmt(Math.round(tune().amount * 100), true); render(); };
  box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  box.addEventListener('keydown', e => {
    if (e.target.closest('[data-vsaknob]')) { const st = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (!st) return; e.preventDefault(); setAmt(Math.round(tune().amount * 100) + st * 2, true); return; }
    if (!e.target.closest('[data-vsknob]')) return; const st = { ArrowUp: 0.02, ArrowRight: 0.02, ArrowDown: -0.02, ArrowLeft: -0.02 }[e.key]; if (!st) return; e.preventDefault(); setK(tune().strength + st, true); });
  // 1.8.0 style Intensity (1–100 %) for every non-correcting style: track.tune.amount, one undo step per drag
  const setAmt = (pct, final = false) => {
    const t = T(); if (!t || locked()) return; const v = Math.max(1, Math.min(100, Math.round(+pct || 0)));
    if (gesture !== 'a') { snapshotForUndo('Style intensity'); gesture = 'a'; }
    t.tune = normTune({ ...t.tune, amount: v / 100 }, app.project); changed({ render: false });
    const o = $('[data-vsamtval]', box); if (o) o.textContent = `${v}%`; const r = $('[data-vsamt]', box); if (r) { r.style.setProperty('--p', v + '%'); r.setAttribute('aria-valuetext', `${v} percent`); }
    const kn = $('[data-vsaknob]', box); if (kn) { const c = STYLE_CATEGORIES.find(q => q.id === cat) || STYLE_CATEGORIES[0], svg = $('svg', kn); if (svg) svg.outerHTML = ringSvg(c.ring, v / 100); kn.setAttribute('aria-valuenow', v); kn.setAttribute('aria-valuetext', `${v} percent`); const w = $('[data-vsaword]', box); if (w) w.textContent = intensityWord(v / 100); }
    if (final) gesture = null;
  };
  // 1.8.3 Blend (dry ↔ wet of the selected preset): track.tune.blend, one undo step per drag, never touches correction
  const setBlend = (pct, final = false) => {
    const t = T(); if (!t || locked()) return; const v = Math.max(0, Math.min(100, Math.round(+pct || 0)));
    if (gesture !== 'b') { snapshotForUndo('Style blend'); gesture = 'b'; }
    t.tune = normTune({ ...t.tune, blend: v / 100 }, app.project); changed({ render: false });
    const o = $('[data-vsblendval]', box); if (o) o.textContent = `${v}%`; const r = $('[data-vsblend]', box); if (r) { r.style.setProperty('--p', v + '%'); r.setAttribute('aria-valuetext', `${v} percent wet`); }
    if (final) gesture = null;
  };
  box.addEventListener('input', e => { if (e.target.dataset.vsk !== undefined) setK(+e.target.value / 100); if (e.target.dataset.vsamt !== undefined) setAmt(e.target.value); if (e.target.dataset.vsblend !== undefined) setBlend(e.target.value); });
  box.addEventListener('change', e => { if (e.target.dataset.vsk !== undefined) { gesture = null; render(); } if (e.target.dataset.vsamt !== undefined) { setAmt(e.target.value, true); render(); } if (e.target.dataset.vsblend !== undefined) setBlend(e.target.value, true); });
  const onChange = () => { if (!drag && gesture !== 'a' && gesture !== 'b' && s.el.isConnected && !box.contains(document.activeElement)) render(); };
  app.addEventListener('change', onChange);

  // sit between the studio header and the tool row (the tool row and transport stay usable, like the reference)
  const place = () => {
    const tools = document.querySelector('.studio .st-tools'), main = document.querySelector('.studio #st-main');
    const sh = $('.sheet', s.el); if (!tools || !main || !sh) return;
    const tb = tools.getBoundingClientRect(), mt = main.getBoundingClientRect();
    if (tb.top <= 0 || tb.height === 0) return;
    s.el.style.bottom = Math.max(0, innerHeight - tb.top) + 'px'; s.el.classList.add('docked');
    sh.style.height = sh.style.maxHeight = Math.max(320, tb.top - Math.max(0, mt.top)) + 'px';
  };
  place(); window.addEventListener('resize', place);
  render();
  return s;
}
