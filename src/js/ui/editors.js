// Drum machine (step sequencer) and piano roll (synth / bass) editors.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { DRUM_ROWS, stepSec } from '../dsp/music.js';
import { DRUM_VOICES, kitOut, INSTRUMENTS, playNote, renderPatternClip } from '../audio/instruments.js';
import { NOTE_NAMES, inScale } from '../dsp/scales.js';
import { sourceLength } from '../model/project.js';

/** looping preview of a pattern through its track strip (so track effects are heard) */
function previewer(clip) {
  let src = null, startedAt = 0, timer = 0, raf = 0;
  const api = {
    playing: false,
    async start(onStep) {
      await engine.init(); await engine.resume(); engine.sync();
      api.stop(true);
      const p = app.project, t = track(clip.trackId);
      const buf = await renderPatternClip(clip, p.bpm, engine.ctx.sampleRate, t?.instrument);
      const len = sourceLength(p, clip);
      src = engine.ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.loopStart = 0; src.loopEnd = len;
      src.connect(engine.graph.strip(clip.trackId)?.input || engine.graph.master.input);
      startedAt = engine.ctx.currentTime + 0.03; src.start(startedAt);
      api.playing = true;
      const st = stepSec(p.bpm, 4);
      const tick = () => { raf = requestAnimationFrame(tick); const ph = ((engine.ctx.currentTime - startedAt) % len + len) % len; onStep?.(Math.floor(ph / st)); };
      tick();
    },
    stop(silent) { try { src?.stop(); src?.disconnect(); } catch { /* */ } src = null; cancelAnimationFrame(raf); clearTimeout(timer); api.playing = false; if (!silent) api.onStop?.(); },
  };
  return api;
}

function editSession(clipId) {
  const before = JSON.stringify(app.project);
  const clip = app.project.clips.find(c => c.id === clipId);
  const orig = JSON.stringify(clip.pattern);
  return {
    clip,
    finish() {
      if (JSON.stringify(clip.pattern) !== orig) {
        // push the pre-edit snapshot so the whole editing session is one undo step
        app.history.push(JSON.parse(before), 'Edit pattern');
        clip.duration = Math.min(clip.duration, sourceLength(app.project, clip) - clip.offset);
        changed();
      }
    },
  };
}

export function openDrumEditor(clipId) {
  const ses = editSession(clipId), clip = ses.clip, pat = clip.pattern;
  let page = 0, cur = -1;
  const pv = previewer(clip);
  const s = sheet('<div class="seq"></div>', { title: 'Drum machine', full: true, onClose: () => { pv.stop(true); ses.finish(); } });
  const box = $('.seq', s.body);
  const render = () => {
    const pages = pat.bars;
    box.innerHTML = `<div class="seq-bar">
        <button class="btn primary sm" data-play>${icon(pv.playing ? 'stop' : 'play')}<span>${pv.playing ? 'Stop' : 'Play'}</span></button>
        <label class="ctl inline"><span>Bars</span><select class="field" data-bars>${[1, 2, 4].map(b => `<option ${b === pat.bars ? 'selected' : ''}>${b}</option>`).join('')}</select></label>
        <label class="ctl inline swing"><span>Swing <b>${Math.round(pat.swing * 100)}%</b></span><input type="range" min="0" max="0.6" step="0.01" value="${pat.swing}" data-swing></label>
        <button class="btn ghost sm" data-clear>${icon('trash')}<span>Clear</span></button>
      </div>
      ${pages > 1 ? `<div class="seq-pages">${Array.from({ length: pages }, (_, i) => `<button class="chip ${i === page ? 'on' : ''}" data-page="${i}">Bar ${i + 1}</button>`).join('')}</div>` : ''}
      <div class="seq-grid" style="--cols:16">${DRUM_ROWS.map(r => `<button class="seq-name" data-hit="${r.id}">${esc(r.name)}</button>${Array.from({ length: 16 }, (_, k) => { const i = page * 16 + k, v = pat.rows[r.id][i]; return `<button class="cell ${v === 2 ? 'acc' : v ? 'on' : ''} ${k % 4 === 0 ? 'beat' : ''}" data-r="${r.id}" data-i="${i}" aria-label="${esc(r.name)} step ${i + 1}"></button>`; }).join('')}`).join('')}</div>
      <p class="small muted">Tap a step to turn it on, tap again for an accent, once more to clear. Tap a sound name to hear it. Effects on this track apply to the preview.</p>`;
    highlight(cur);
  };
  const highlight = step => {
    cur = step;
    $$('.cell.now', box).forEach(c => c.classList.remove('now'));
    if (step >= 0 && Math.floor(step / 16) === page) $$(`.cell[data-i="${step}"]`, box).forEach(c => c.classList.add('now'));
  };
  const restart = () => { if (pv.playing) pv.start(highlight); };
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.r) {
      const row = pat.rows[b.dataset.r], i = +b.dataset.i; row[i] = (row[i] + 1) % 3;
      b.className = `cell ${row[i] === 2 ? 'acc' : row[i] ? 'on' : ''} ${(i % 16) % 4 === 0 ? 'beat' : ''}`;
      if (row[i]) { await engine.init(); await engine.resume(); DRUM_VOICES[b.dataset.r](engine.ctx, kitOut(engine.ctx, engine.graph.strip(clip.trackId)?.input || engine.ctx.destination, clip.pattern.kit), engine.ctx.currentTime + 0.01, row[i] === 2 ? 1 : 0.72, clip.pattern.kit); }
      restart(); return;
    }
    if (b.dataset.hit) { await engine.init(); await engine.resume(); DRUM_VOICES[b.dataset.hit](engine.ctx, kitOut(engine.ctx, engine.graph.strip(clip.trackId)?.input || engine.ctx.destination, clip.pattern.kit), engine.ctx.currentTime + 0.01, 0.9, clip.pattern.kit); return; }
    if (b.dataset.play !== undefined) { if (pv.playing) pv.stop(true); else await pv.start(highlight); render(); return; }
    if (b.dataset.page) { page = +b.dataset.page; render(); return; }
    if (b.dataset.clear !== undefined) { for (const r of DRUM_ROWS) pat.rows[r.id].fill(0); render(); restart(); }
  });
  box.addEventListener('input', e => { if (e.target.dataset.swing !== undefined) { pat.swing = +e.target.value; e.target.previousElementSibling.querySelector('b').textContent = Math.round(pat.swing * 100) + '%'; } });
  box.addEventListener('change', e => {
    if (e.target.dataset.swing !== undefined) restart();
    if (e.target.dataset.bars !== undefined) {
      const nb = +e.target.value, ns = nb * 16;
      for (const r of DRUM_ROWS) { const old = pat.rows[r.id]; pat.rows[r.id] = Array.from({ length: ns }, (_, i) => old[i] ?? old[i % old.length] ?? 0); }
      pat.bars = nb; pat.steps = ns; page = Math.min(page, nb - 1);
      clip.duration = sourceLength(app.project, clip) - clip.offset;
      render(); restart();
    }
  });
  render();
}

export function openPianoRoll(clipId, t) {
  // 1.7.2 layout: header (close · instrument · Done), toolbar (bars · grid · zoom · undo / redo · play), keys with note
  // names on the left, every bar in one horizontally scrolling grid with a bar ruler, lavender notes.
  const ses = editSession(clipId), clip = ses.clip, pat = clip.pattern;
  const isBass = t?.type === 'bass';
  const instList = Object.entries(INSTRUMENTS).filter(([k]) => (isBass ? ['sub', 'b808', 'acid'] : ['keys', 'lead', 'pad', 'pluck']).includes(k));
  const lo = isBass ? 24 : 48, hi = isBass ? 60 : 84; // MIDI range shown (bass voices sound an octave lower)
  let len = 1, cw = 30; const past = [], future = [];
  const pv = previewer(clip);
  const s = sheet('<div class="roll ll-roll"></div>', { title: 'Piano roll', full: true, cls: 'roll-sheet', onClose: () => { pv.stop(true); ses.finish(); } });
  const box = $('.roll', s.body);
  const p = app.project;
  const rowsOf = () => { const r = []; for (let m = hi; m >= lo; m--) r.push(m); return r; };
  const nameOf = m => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
  const instName = () => (INSTRUMENTS[t.instrument || pat.instrument]?.name || 'Instrument').replace('Electric Keys', 'Electric Piano');
  const snap = () => { past.push(JSON.stringify(pat.notes)); if (past.length > 100) past.shift(); future.length = 0; };
  const render = () => {
    const rows = rowsOf(), steps = pat.steps;
    box.innerHTML = `<div class="pr-head"><span class="pr-inst">${icon('pianoKeys')}</span><label class="pr-title"><small>Piano roll</small><span class="dd"><select data-inst aria-label="Instrument">${instList.map(([k, v]) => `<option value="${k}" ${(t.instrument || pat.instrument) === k ? 'selected' : ''}>${esc(k === 'keys' ? 'Electric Piano' : v.name)}</option>`).join('')}</select>${icon('chevDown')}</span></label><button class="btn primary sm pr-done" data-done>Done</button></div>
      <div class="pr-tools"><span class="dd sm"><select data-bars aria-label="Length">${[1, 2, 4, 8].map(b => `<option value="${b}" ${b === pat.bars ? 'selected' : ''}>${b} bar${b > 1 ? 's' : ''}</option>`).join('')}</select>${icon('chevDown')}</span>
        <span class="dd sm">${icon('grid')}<select data-len aria-label="Note length">${[[1, '1/16'], [2, '1/8'], [4, '1/4'], [8, '1/2'], [16, '1 bar']].map(([v, l]) => `<option value="${v}" ${v === len ? 'selected' : ''}>${l}</option>`).join('')}</select>${icon('chevDown')}</span>
        <span class="spacer"></span>
        <button class="icon-btn sm" data-zoom="-1" aria-label="Zoom out">${icon('zoomOut')}</button><button class="icon-btn sm" data-zoom="1" aria-label="Zoom in">${icon('zoomIn')}</button>
        <button class="icon-btn sm" data-pundo aria-label="Undo" ${past.length ? '' : 'disabled'}>${icon('undo')}</button><button class="icon-btn sm" data-predo aria-label="Redo" ${future.length ? '' : 'disabled'}>${icon('redo')}</button>
        <button class="icon-btn sm pr-play ${pv.playing ? 'on' : ''}" data-play aria-label="${pv.playing ? 'Stop' : 'Play'}">${icon(pv.playing ? 'stop' : 'play')}</button></div>
      <div class="roll-scroll"><div class="roll-grid" style="--cols:${steps};--cw:${cw}px">
        <div class="pr-corner">${p.beatsPerBar}/${p.beatUnit}</div>${Array.from({ length: pat.bars }, (_, b) => `<div class="pr-bar" style="grid-column: span 16">${b + 1}</div>`).join('')}
        ${rows.map(m => { const black = [1, 3, 6, 8, 10].includes(m % 12), sc = inScale(m, p.key, p.scale); return `<button class="key ${black ? 'black' : ''} ${sc ? 'insc' : ''}" data-key="${m}">${nameOf(m)}</button>${Array.from({ length: steps }, (_, k) => `<div class="rc ${sc ? 'insc' : ''} ${black ? 'blk' : ''} ${k % 4 === 0 ? 'beat' : ''} ${k % 16 === 0 ? 'barl' : ''}" data-m="${m}" data-s="${k}"></div>`).join('')}`; }).join('')}
        <div class="notes-layer"></div>
      </div></div>
      <p class="small muted pr-hint">Tap the grid to add a note, tap a note to delete it. Highlighted rows are in ${NOTE_NAMES[p.key]} ${p.scale}.</p>`;
    drawNotes(rows);
    const sc = $('.roll-scroll', box); const first = pat.notes[0]?.midi ?? (isBass ? 40 : 64);
    sc.scrollTop = Math.max(0, (hi - first - 5) * 30);
  };
  const drawNotes = rows => {
    const layer = $('.notes-layer', box); if (!layer) return;
    layer.innerHTML = pat.notes.map((n, i) => { const r = rows.indexOf(n.midi); if (r < 0) return ''; return `<button class="note" data-n="${i}" style="--r:${r};--x:${n.step};--w:${n.len}" aria-label="${nameOf(n.midi)}"><span>${nameOf(n.midi)}</span></button>`; }).join('');
    const u = $('[data-pundo]', box), rd = $('[data-predo]', box); if (u) u.disabled = !past.length; if (rd) rd.disabled = !future.length;
  };
  const restart = () => { if (pv.playing) pv.start(); };
  const hear = async m => { await engine.init(); await engine.resume(); playNote(engine.ctx, engine.graph.strip(clip.trackId)?.input || engine.ctx.destination, t.instrument || pat.instrument, m, engine.ctx.currentTime + 0.01, 0.35, 0.8); };
  box.addEventListener('click', async e => {
    const n = e.target.closest('[data-n]'); if (n) { snap(); pat.notes.splice(+n.dataset.n, 1); drawNotes(rowsOf()); restart(); return; }
    const c = e.target.closest('.rc'); if (c) { snap(); const m = +c.dataset.m, st = +c.dataset.s; pat.notes.push({ step: st, len: Math.max(1, Math.min(len, pat.steps - st)), midi: m, vel: 0.8 }); drawNotes(rowsOf()); hear(m); restart(); return; }
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.key) return hear(+b.dataset.key);
    if (b.dataset.done !== undefined) return s.close();
    if (b.dataset.play !== undefined) { if (pv.playing) pv.stop(true); else await pv.start(); render(); return; }
    if (b.dataset.zoom) { cw = Math.max(18, Math.min(64, cw + 8 * +b.dataset.zoom)); $('.roll-grid', box)?.style.setProperty('--cw', cw + 'px'); return; }
    if (b.dataset.pundo !== undefined && past.length) { future.push(JSON.stringify(pat.notes)); pat.notes = JSON.parse(past.pop()); drawNotes(rowsOf()); restart(); return; }
    if (b.dataset.predo !== undefined && future.length) { past.push(JSON.stringify(pat.notes)); pat.notes = JSON.parse(future.pop()); drawNotes(rowsOf()); restart(); return; }
  });
  box.addEventListener('change', e => {
    const d = e.target.dataset;
    if (d.len !== undefined) len = +e.target.value;
    if (d.inst !== undefined) { snapshotForUndo('Change sound'); t.instrument = e.target.value; pat.instrument = e.target.value; changed({ render: false }); restart(); toast(INSTRUMENTS[t.instrument].name.replace('Electric Keys', 'Electric Piano')); }
    if (d.bars !== undefined) { snap(); const nb = +e.target.value; pat.bars = nb; pat.steps = nb * 16; pat.notes = pat.notes.filter(n => n.step < pat.steps); clip.duration = sourceLength(app.project, clip) - clip.offset; render(); restart(); }
  });
  render();
}
