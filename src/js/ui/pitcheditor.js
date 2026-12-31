// 1.7.8 LumaLab Pitch — the Edit pitch piano roll for one audio clip (clip edit sheet → Edit pitch, Clip AI, Track tools).
// The clip's ORIGINAL audio is analysed in the DSP worker (pitch track + note blobs). Blobs sit on a piano-roll grid
// with the key's scale lit; drag a blob up / down to retune it (snaps to the scale, to semitones, or free in cents),
// Centre puts its middle exactly on a note, Flatten pulls drift and vibrato toward a steady line, Reset puts it back.
// Apply renders a NEW take from the original with real pitch shifting (PSOLA, dsp/pitchedit.js) and points the clip at
// it as one project undo step; the original recording is never written, and reopening keeps the edits.
// Touch: one finger on a blob moves it, one finger on empty space pans, two fingers pinch-zoom; every button is ≥ 44 px.
import { $, $$, esc, icon, toast, sheet } from './dom.js';
import { app, commit, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { store, audioRecord } from '../store/db.js';
import { uid, replaceClipAudio } from '../model/project.js';
import { clipOp, pitchAnalyzeOf } from '../audio/render.js';
import { NOTE_NAMES, SCALES, tunerScale, midiName } from '../dsp/scales.js';
import { targetCurve } from '../dsp/pitchedit.js';
import { secPerBar } from '../dsp/music.js';
import { dropPeaks } from './waveform.js';
import { successBar } from './cliptools.js';
import * as S from '../model/pitchsession.js';

const PE_SCALES = [['major', 'Major'], ['minor', 'Minor'], ['majorPentatonic', 'Maj. pent.'], ['minorPentatonic', 'Min. pent.'], ['chromatic', 'Chromatic']];

/** the original region a clip's pitch edit renders from (kept on the clip so edits can be changed later) */
export function pitchSource(c) {
  if (c.pitchEdit?.src?.audioId) return { ...c.pitchEdit.src };
  return { audioId: c.audioId, offset: c.offset || 0, duration: c.loopLen || c.duration };
}
async function loadRegion(src) {
  const buf = await engine.loadAudio(src.audioId); if (!buf) throw new Error('This clip\'s audio is not on this device.');
  const sr = buf.sampleRate, from = Math.floor(src.offset * sr), len = Math.max(1, Math.min(buf.length - from, Math.round(src.duration * sr)));
  return { sr, chans: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice(from, from + len)) };
}

let open = null;
export function openPitchEditor(clip) {
  if (!clip || clip.kind !== 'audio') return toast('Edit pitch works on audio clips');
  const t = track(clip.trackId);
  if (app.readOnly || (t && !app.canEditTrack(t))) return toast('This clip is read-only');
  if (open) return open;
  const P = app.project, src = pitchSource(clip);
  const st = { key: clip.pitchEdit?.key ?? t?.tune?.key ?? P.key ?? 0, scale: clip.pitchEdit?.scale ?? (t?.tune?.scale && t.tune.scale !== 'custom' ? t.tune.scale : tunerScale(P.scale || 'major')), snap: clip.pitchEdit?.snap || 'semi', pps: 120, rowH: 22, x0: 0, top: 72, sel: null };
  let region = null, an = null, ses = null, raf = 0, preview = null, previewKey = '', previewBuf = null, busyN = 0;
  const s = sheet(`<div class="pe">
    <div class="pe-bar">
      <button class="icon-btn pe-b" data-pe="undo" aria-label="Undo pitch edit" title="Undo">${icon('undo')}</button>
      <button class="icon-btn pe-b" data-pe="redo" aria-label="Redo pitch edit" title="Redo">${icon('redo')}</button>
      <select class="field pe-sel" data-pe-key aria-label="Key">${NOTE_NAMES.map((n, i) => `<option value="${i}" ${i === +st.key ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <select class="field pe-sel" data-pe-scale aria-label="Scale">${PE_SCALES.map(([v, l]) => `<option value="${v}" ${v === st.scale ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div class="pe-seg" role="radiogroup" aria-label="Snap">${S.SNAP_MODES.map(([v, l]) => `<button class="pe-segb ${v === st.snap ? 'on' : ''}" data-pe-snap="${v}" role="radio" aria-checked="${v === st.snap}">${l}</button>`).join('')}</div>
      <span class="spacer"></span>
      <button class="icon-btn pe-b" data-pe="zout" aria-label="Zoom out" title="Zoom out">${icon('zoomOut')}</button>
      <button class="icon-btn pe-b" data-pe="zin" aria-label="Zoom in" title="Zoom in">${icon('zoomIn')}</button>
    </div>
    <div class="pe-roll" data-pe-roll><canvas class="pe-cv" aria-label="Piano roll: notes of this clip"></canvas>
      <div class="pe-busy" data-pe-busy><span class="spin"></span><b data-pe-msg>Finding the notes…</b></div></div>
    <div class="pe-note" data-pe-note>
      <div class="pe-inforow"><div class="pe-info"><b data-pe-name>Tap a note</b><small class="muted" data-pe-sub>Drag a note up or down to retune it. Two fingers zoom.</small></div>
        <button class="btn sm ghost pe-tb" data-pe="reset" title="Put this note back">${icon('reset')}<span>Reset</span></button></div>
      <div class="pe-tools">
        <button class="icon-btn pe-b" data-pe="down" aria-label="Note down a semitone" title="Down a semitone">${icon('arrowDown')}</button>
        <button class="icon-btn pe-b" data-pe="up" aria-label="Note up a semitone" title="Up a semitone">${icon('arrowUp')}</button>
        <button class="btn sm pe-tb" data-pe="centre" title="Put the middle of the note exactly on the note">${icon('magnet')}<span>Centre</span></button>
        <label class="pe-flat"><span>Flatten <b data-pe-flatv>0</b></span><input type="range" min="0" max="100" step="1" value="0" data-pe-flat aria-label="Flatten drift and vibrato"></label>
      </div>
    </div>
    <div class="pe-foot">
      <button class="btn ghost pe-tb" data-pe="centreall" title="Centre every note">${icon('magnet')}<span>Centre all</span></button>
      <button class="btn ghost pe-tb" data-pe="resetall">${icon('reset')}<span>Reset all</span></button>
      <button class="btn ghost pe-tb pe-soon" disabled title="Moving notes in time is coming soon">${icon('shift')}<span>Note timing · Coming soon</span></button>
      <span class="spacer"></span>
      <button class="btn pe-tb" data-pe="preview">${icon('play')}<span>Preview</span></button>
      <button class="btn primary pe-tb" data-pe="apply">${icon('check')}<span>Apply</span></button>
    </div></div>`, { title: `Edit pitch — ${clip.name || 'Clip'}`, full: true, cls: 'pe-sheet', key: 'pitch', onClose: () => { open = null; cancelAnimationFrame(raf); stopPreview(); ro.disconnect(); } });
  open = s;
  const root = s.body, roll = $('[data-pe-roll]', root), cv = $('canvas', roll), busy = $('[data-pe-busy]', root);
  const setBusy = (on, msg) => { busyN = Math.max(0, busyN + (on ? 1 : -1)); busy.classList.toggle('on', busyN > 0); if (msg) $('[data-pe-msg]', root).textContent = msg; };
  setBusy(true, 'Finding the notes…');

  /* ---------- geometry ---------- */
  const W = () => roll.clientWidth, H = () => roll.clientHeight, KEYS = 46;
  const xOf = sec => KEYS + (sec - st.x0) * st.pps, secOf = x => st.x0 + (x - KEYS) / st.pps;
  const yOf = midi => (st.top - midi) * st.rowH, midiOf = y => st.top - y / st.rowH;
  const clampView = () => { const dur = src.duration, vis = (W() - KEYS) / st.pps; st.x0 = Math.max(0, Math.min(Math.max(0, dur - vis * 0.5), st.x0)); const rows = H() / st.rowH; st.top = Math.max(24 + rows, Math.min(108, st.top)); };
  const lit = () => { const iv = SCALES[tunerScale(st.scale)] || SCALES.chromatic; return new Set(iv.map(i => (i + +st.key) % 12)); };

  /* ---------- drawing ---------- */
  let dirty = true; const redraw = () => { dirty = true; };
  function draw() {
    raf = requestAnimationFrame(draw); if (!dirty || !cv.isConnected) return; dirty = false;
    const w = W(), h = H(); if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio || 1); if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const L = lit(), lo = Math.floor(midiOf(h)), hi = Math.ceil(midiOf(0));
    // rows: scale notes lighter, the key's root tinted
    for (let m = lo; m <= hi; m++) {
      const y = yOf(m + 0.5), pc = ((m % 12) + 12) % 12;
      g.fillStyle = pc === +st.key ? 'rgba(124,108,255,.16)' : L.has(pc) ? 'rgba(255,255,255,.055)' : 'rgba(0,0,0,.18)';
      g.fillRect(KEYS, y, w - KEYS, st.rowH);
      g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(KEYS, y + st.rowH - 1, w - KEYS, 1);
    }
    // bar / beat grid (clip-relative, from the project tempo)
    const bar = secPerBar(P.bpm, P.beatsPerBar, P.beatUnit), beat = bar / (P.beatsPerBar || 4), offs = clip.start % beat;
    for (let tt = -offs; tt < src.duration; tt += beat) { const x = xOf(tt); if (x < KEYS || x > w) continue; const isBar = Math.abs(((clip.start + tt) / bar) - Math.round((clip.start + tt) / bar)) < 1e-3; g.fillStyle = isBar ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.05)'; g.fillRect(Math.round(x), 0, 1, h); }
    if (an && ses) {
      const { target } = targetCurve(an, ses.notes, ses.edits);
      for (const n of ses.notes) {
        const x0 = xOf(n.t0), x1 = xOf(n.t1); if (x1 < KEYS || x0 > w) continue;
        const pm = S.placedMidi(ses, n), y = yOf(pm + 0.5), ed = !!ses.edits[n.id], on = n.id === st.sel;
        const lvl = Math.max(0.35, Math.min(1, n.level * 4));
        g.fillStyle = on ? 'rgba(124,108,255,.95)' : ed ? 'rgba(45,212,191,.85)' : `rgba(124,108,255,${0.35 + 0.4 * lvl})`;
        const r = Math.min(8, st.rowH / 2), bw = Math.max(4, x1 - x0 - 2), bh = st.rowH - 2;
        g.beginPath(); g.roundRect ? g.roundRect(x0 + 1, y + 1, bw, bh, r) : g.rect(x0 + 1, y + 1, bw, bh); g.fill();
        if (on) { g.strokeStyle = '#F2F4F8'; g.lineWidth = 2; g.stroke(); }
        // the original pitch curve (faint) and the edited one (bright)
        const curve = (arr, col, lw) => { g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); let pen = false; for (let i = n.i0; i < n.i1; i++) { const v = arr[i]; if (Number.isNaN(v)) { pen = false; continue; } const X = xOf(i * an.hop + an.hop / 2), Y = yOf(v); if (pen) g.lineTo(X, Y); else { g.moveTo(X, Y); pen = true; } } g.stroke(); };
        if (ed) curve(an.midi, 'rgba(242,244,248,.28)', 1);
        curve(target, 'rgba(242,244,248,.9)', 1.5);
        if (st.rowH >= 18 && bw > 34) { g.fillStyle = on ? '#fff' : 'rgba(12,14,20,.85)'; g.font = '600 11px Inter, system-ui, sans-serif'; g.fillText(midiName(Math.round(pm)), x0 + 6, y + st.rowH / 2 + 4); }
      }
    }
    // the keyboard strip
    g.fillStyle = '#161A23'; g.fillRect(0, 0, KEYS, h);
    for (let m = lo; m <= hi; m++) {
      const y = yOf(m + 0.5), pc = ((m % 12) + 12) % 12, black = [1, 3, 6, 8, 10].includes(pc);
      g.fillStyle = black ? '#0C0E14' : L.has(pc) ? '#2a3040' : '#202532'; g.fillRect(0, y, KEYS - 2, st.rowH - 1);
      if (L.has(pc)) { g.fillStyle = pc === +st.key ? '#7C6CFF' : 'rgba(124,108,255,.45)'; g.fillRect(KEYS - 5, y, 3, st.rowH - 1); }
      if (st.rowH >= 14 && (pc === 0 || L.has(pc))) { g.fillStyle = pc === 0 ? '#F2F4F8' : '#8C93A5'; g.font = '600 10px Inter, system-ui, sans-serif'; g.fillText(midiName(m), 5, y + st.rowH / 2 + 3.5); }
    }
    // preview playhead
    if (preview?.t != null) { const x = xOf(preview.t); if (x >= KEYS && x <= w) { g.fillStyle = '#F2F4F8'; g.fillRect(Math.round(x), 0, 1.5, h); } }
  }
  raf = requestAnimationFrame(draw);
  const ro = new ResizeObserver(() => { clampView(); redraw(); }); ro.observe(roll);

  /* ---------- note panel ---------- */
  function showNote() {
    const n = st.sel && ses && S.noteById(ses, st.sel), dis = !n;
    $$('[data-pe=up],[data-pe=down],[data-pe=centre],[data-pe=reset],[data-pe-flat]', root).forEach(b => (b.disabled = dis));
    $('[data-pe=undo]', root).disabled = !ses?.undo.length; $('[data-pe=redo]', root).disabled = !ses?.redo.length;
    $('[data-pe=resetall]', root).disabled = !ses || !S.editedCount(ses);
    if (!n) { $('[data-pe-name]', root).textContent = ses ? `${ses.notes.length} notes found` : 'Finding the notes…'; $('[data-pe-sub]', root).textContent = ses && !ses.notes.length ? 'No sung notes found in this clip (it may be silent, noisy or a chord).' : 'Tap a note to edit it, or drag it up or down. Two fingers zoom.'; return; }
    const e = S.editOf(ses, n.id), pm = S.placedMidi(ses, n), off = Math.round((n.midi - Math.round(n.midi)) * 100);
    $('[data-pe-name]', root).textContent = `${midiName(n.midi)}${off ? ` ${off > 0 ? '+' : ''}${off} ct` : ''}  →  ${midiName(pm)}${Math.round((pm - Math.round(pm)) * 100) ? ` ${Math.round((pm - Math.round(pm)) * 100) > 0 ? '+' : ''}${Math.round((pm - Math.round(pm)) * 100)} ct` : ''}`;
    $('[data-pe-sub]', root).textContent = `${(n.t1 - n.t0).toFixed(2)} s · shift ${e.shift >= 0 ? '+' : ''}${(e.shift).toFixed(2)} st${e.flatten ? ` · flatten ${Math.round(e.flatten * 100)} %` : ''}`;
    const f = $('[data-pe-flat]', root); f.value = Math.round(e.flatten * 100); $('[data-pe-flatv]', root).textContent = `${Math.round(e.flatten * 100)} %`;
  }
  const after = () => { showNote(); redraw(); };

  /* ---------- analysis ---------- */
  (async () => {
    try {
      region = await loadRegion(src);
      const r = await pitchAnalyzeOf(region.chans, region.sr, { minFreq: 70, maxFreq: 1000 });
      if (!s.el.isConnected) return;
      an = r; ses = S.createSession(r.notes, clip.pitchEdit?.edits || {});
      // start the view on the sung range
      if (r.notes.length) { const ms = r.notes.map(n => n.midi), mid = (Math.min(...ms) + Math.max(...ms)) / 2; st.top = mid + H() / st.rowH / 2; st.pps = Math.max(40, Math.min(400, (W() - KEYS) / Math.max(1, Math.min(src.duration, 8)))); }
      clampView(); after();
    } catch (e) { console.error(e); toast(e.message || 'Could not read the notes of this clip'); $('[data-pe-name]', root).textContent = 'Could not read this clip'; }
    finally { setBusy(false); }
  })();

  /* ---------- gestures: blob drag, pan, pinch ---------- */
  const ptrs = new Map(); let drag = null, pinch = null;
  const hit = (x, y) => { if (!ses) return null; const sec = secOf(x), m = midiOf(y); let best = null; for (const n of ses.notes) { if (sec < n.t0 || sec > n.t1) continue; const d = Math.abs(S.placedMidi(ses, n) - m); if (d <= 0.9 && (!best || d < best.d)) best = { n, d }; } return best?.n || null; };
  roll.addEventListener('pointerdown', e => {
    if (!ses) return; roll.setPointerCapture?.(e.pointerId);
    const r = roll.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    ptrs.set(e.pointerId, { x, y });
    if (ptrs.size === 2) { // pinch: horizontal spread zooms time, vertical spread zooms the rows
      if (drag?.moved && drag.before != null) { ses.edits = JSON.parse(drag.before); } drag = null;
      const [a, b] = [...ptrs.values()]; pinch = { dx: Math.max(30, Math.abs(a.x - b.x)), dy: Math.max(30, Math.abs(a.y - b.y)), pps: st.pps, rowH: st.rowH, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, sec: secOf((a.x + b.x) / 2), midi: midiOf((a.y + b.y) / 2) }; redraw(); return;
    }
    const n = x > KEYS ? hit(x, y) : null;
    if (n) { st.sel = n.id; drag = { kind: 'note', n, y0: y, m0: S.placedMidi(ses, n), before: JSON.stringify(ses.edits), moved: false }; }
    else drag = { kind: 'pan', x0: x, y0: y, sx: st.x0, st: st.top, moved: false, tapSel: true };
    after(); e.preventDefault();
  });
  roll.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    const r = roll.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; ptrs.set(e.pointerId, { x, y });
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()], dx = Math.max(30, Math.abs(a.x - b.x)), dy = Math.max(30, Math.abs(a.y - b.y));
      st.pps = Math.max(20, Math.min(800, pinch.pps * dx / pinch.dx)); st.rowH = Math.max(10, Math.min(48, pinch.rowH * dy / pinch.dy));
      st.x0 = pinch.sec - (pinch.cx - KEYS) / st.pps; st.top = pinch.midi + pinch.cy / st.rowH; clampView(); redraw(); return;
    }
    if (!drag) return;
    if (drag.kind === 'note') {
      const dm = (drag.y0 - y) / st.rowH; if (!drag.moved && Math.abs(drag.y0 - y) < 4) return;
      if (!drag.moved) { drag.moved = true; }
      const sh = S.snappedShift(drag.n, drag.m0 + dm, st.snap, +st.key, st.scale);
      const e0 = S.editOf(ses, drag.n.id); ses.edits[drag.n.id] = { ...e0, shift: Math.max(-24, Math.min(24, sh)) }; after();
    } else {
      if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 6) return; drag.moved = true;
      st.x0 = drag.sx - (x - drag.x0) / st.pps; st.top = drag.st + (y - drag.y0) / st.rowH; clampView(); redraw();
    }
  });
  const up = e => {
    if (!ptrs.delete(e.pointerId)) return;
    if (pinch) { if (ptrs.size < 2) pinch = null; drag = null; return; }
    if (drag?.kind === 'note' && drag.moved) { // the whole drag is one undo step
      const now = JSON.stringify(ses.edits); ses.edits = JSON.parse(drag.before);
      S.change(ses, ed => { Object.keys(ed).forEach(k => delete ed[k]); Object.assign(ed, JSON.parse(now)); });
    } else if (drag?.kind === 'pan' && !drag.moved) st.sel = null;
    drag = null; after();
  };
  roll.addEventListener('pointerup', up); roll.addEventListener('pointercancel', up);
  roll.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const r = roll.getBoundingClientRect(), x = e.clientX - r.left, sec = secOf(x); st.pps = Math.max(20, Math.min(800, st.pps * Math.exp(-e.deltaY / 300))); st.x0 = sec - (x - KEYS) / st.pps; }
    else if (e.shiftKey) st.x0 += e.deltaY / st.pps; else { st.x0 += e.deltaX / st.pps; st.top -= e.deltaY / st.rowH / 2; }
    clampView(); redraw();
  }, { passive: false });

  /* ---------- buttons ---------- */
  root.addEventListener('change', e => {
    const x = e.target;
    if (x.dataset.peKey !== undefined) { st.key = +x.value; redraw(); }
    if (x.dataset.peScale !== undefined) { st.scale = x.value; redraw(); }
  });
  let flatGesture = null;
  root.addEventListener('input', e => {
    const x = e.target; if (x.dataset.peFlat === undefined || !st.sel) return;
    if (flatGesture !== st.sel) { flatGesture = st.sel; S.setFlatten(ses, st.sel, +x.value / 100); } // first move = the undo step
    else { const e0 = S.editOf(ses, st.sel); ses.edits[st.sel] = { ...e0, flatten: +x.value / 100 }; }
    after();
  });
  root.addEventListener('pointerup', () => { flatGesture = null; });
  root.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const snapB = b.dataset.peSnap; if (snapB) { st.snap = snapB; $$('[data-pe-snap]', root).forEach(q => { q.classList.toggle('on', q === b); q.setAttribute('aria-checked', q === b); }); return; }
    const a = b.dataset.pe; if (!a) return;
    if (a === 'zin' || a === 'zout') { const k = a === 'zin' ? 1.4 : 1 / 1.4, mid = secOf(KEYS + (W() - KEYS) / 2); st.pps = Math.max(20, Math.min(800, st.pps * k)); st.rowH = Math.max(10, Math.min(48, st.rowH * Math.sqrt(k))); st.x0 = mid - (W() - KEYS) / 2 / st.pps; clampView(); return redraw(); }
    if (!ses) return;
    if (a === 'undo') { S.undo(ses); return after(); }
    if (a === 'redo') { S.redo(ses); return after(); }
    if (a === 'resetall') { S.resetAll(ses); return after(); }
    if (a === 'centreall') { S.centreAll(ses, +st.key, st.snap === 'scale' ? st.scale : 'chromatic'); return after(); }
    if (a === 'preview') return togglePreview();
    if (a === 'apply') return apply();
    const id = st.sel; if (!id) return;
    if (a === 'up' || a === 'down') { S.nudge(ses, id, a === 'up' ? 1 : -1); return after(); }
    if (a === 'centre') { S.centre(ses, id, +st.key, st.snap === 'scale' ? st.scale : 'chromatic'); return after(); }
    if (a === 'reset') { S.resetNote(ses, id); return after(); }
  });
  root.addEventListener('keydown', e => {
    if (!ses || !st.sel || e.target.closest('select, input')) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); S.nudge(ses, st.sel, e.key === 'ArrowUp' ? 1 : -1); after(); }
  });

  /* ---------- render, preview, apply ---------- */
  async function renderEdited() {
    const key = JSON.stringify(ses.edits);
    if (previewBuf && previewKey === key) return previewBuf;
    setBusy(true, 'Rendering the new pitch…');
    try {
      const out = await clipOp('pitchRender', region.chans.map(c => c.slice()), region.sr, { analysis: { hop: an.hop, frames: an.frames, midi: an.midi, rms: an.rms }, notes: ses.notes, edits: ses.edits });
      previewKey = key; previewBuf = out; return out;
    } finally { setBusy(false); }
  }
  function stopPreview() { if (preview) { try { preview.src.stop(); } catch { /* */ } preview = null; } const b = $('[data-pe=preview]', root); if (b) b.innerHTML = `${icon('play')}<span>Preview</span>`; redraw(); }
  async function togglePreview() {
    if (preview) return stopPreview();
    if (engine.playing) document.dispatchEvent(new Event('lumalab:stop'));
    const out = await renderEdited(); if (!s.el.isConnected) return;
    if (!engine.ctx) await engine.init?.(); const ctx = engine.ctx; if (!ctx) return toast('Audio is not ready yet');
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    const buf = new AudioBuffer({ numberOfChannels: out.length, length: out[0].length, sampleRate: region.sr }); out.forEach((x, i) => buf.copyToChannel(x, i));
    const n = st.sel && S.noteById(ses, st.sel), from = Math.max(0, (n ? n.t0 : st.x0) - 0.4);
    const srcN = ctx.createBufferSource(); srcN.buffer = buf; srcN.connect(ctx.destination); srcN.start(0, from);
    const t0 = ctx.currentTime; preview = { src: srcN, t: from };
    srcN.onended = () => { if (preview?.src === srcN) stopPreview(); };
    $('[data-pe=preview]', root).innerHTML = `${icon('stop')}<span>Stop</span>`;
    const tick = () => { if (!preview || preview.src !== srcN) return; preview.t = from + (ctx.currentTime - t0); redraw(); requestAnimationFrame(tick); }; tick();
  }
  async function apply() {
    stopPreview();
    const cur = app.project.clips.find(x => x.id === clip.id); if (!cur) return s.close();
    const loops = cur.loopLen ? cur.duration / cur.loopLen : 0;
    if (!S.editedCount(ses)) { // nothing edited: put the original back (if this clip had a pitch edit before)
      if (cur.pitchEdit) { commit('Edit pitch: reset', p => { const c = p.clips.find(x => x.id === clip.id); if (!c) return; c.audioId = src.audioId; c.offset = src.offset; c.duration = loops ? src.duration * loops : src.duration; if (loops) c.loopLen = src.duration; c.name = (c.name || '').replace(/ \(pitch\)$/, ''); delete c.pitchEdit; }); successBar('Edit pitch · original restored'); }
      return s.close();
    }
    for (const n of document.querySelectorAll(`.clip[data-clip-id="${clip.id}"]`)) n.classList.add('clip-busy');
    try {
      const out = await renderEdited();
      const id = uid('aud'), seconds = out[0].length / region.sr;
      await store.putAudio(audioRecord(id, `${cur.name || 'Clip'} (pitch)`, region.sr, out));
      const b = new AudioBuffer({ numberOfChannels: out.length, length: out[0].length, sampleRate: region.sr }); out.forEach((x, i) => b.copyToChannel(x, i));
      engine.cacheBuffer(id, b); dropPeaks(id);
      const edits = structuredClone(ses.edits), count = S.editedCount(ses);
      commit(`Edit pitch (${count} note${count > 1 ? 's' : ''})`, p => {
        const c = replaceClipAudio(p, clip.id, id, seconds, '(pitch)'); if (!c) return;
        if (loops) { c.loopLen = seconds; c.duration = seconds * loops; }
        c.pitchEdit = { src: { ...src }, edits, key: +st.key, scale: st.scale, snap: st.snap };
      });
      successBar(`Edit pitch · ${count} note${count > 1 ? 's' : ''} · Success`);
      s.close();
    } catch (e) { console.error(e); toast(e.message || 'Edit pitch failed'); }
    finally { for (const n of document.querySelectorAll(`.clip[data-clip-id="${clip.id}"]`)) n.classList.remove('clip-busy'); }
  }
  showNote();
  // for tests / diagnostics
  s.pitch = { get session() { return ses; }, get analysis() { return an; }, state: st, apply, select: id => { st.sel = id; after(); } };
  if (window.__lumalab) window.__lumalab.pitch = s.pitch;
  return s;
}
