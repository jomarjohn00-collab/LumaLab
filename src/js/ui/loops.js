// 1.8.1 Loop Library (studio → Add track → Loops, or Track tools → Loop Library). Drums, bass, chords and melodies made
// by LumaLab's own instruments in the project's key and tempo: tap ▶ to preview (seamless loop, faded in and out), tap +
// to put it on a new track at the bar under the centre line as a looping clip — one undo step, saved with the project.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, commit } from '../state.js';
import { engine } from '../audio/engine.js';
import { store, audioRecord } from '../store/db.js';
import { uid, createTrack, addAudioClip, toggleClipLoop } from '../model/project.js';
import { LOOPS, LOOP_PACKS, findLoop, loopCaption, loopTrackType, LOOP_COLORS } from '../model/loops.js';
import { renderLoop } from '../audio/loopgen.js';
import { secPerBar } from '../dsp/music.js';

const PACK_ICON = { drums: 'drums', bass: 'bass', chords: 'keys', melody: 'note' };
let preview = null; // { id, src, gain }
const ctxRate = () => engine.ctx?.sampleRate || 48000;

export function stopLoopPreview() {
  if (!preview) return; const { src, gain } = preview, ctx = engine.ctx; preview = null;
  try { const t = ctx.currentTime; gain.gain.cancelScheduledValues(t); gain.gain.setTargetAtTime(0, t, 0.008); src.stop(t + 0.06); } catch { /* already stopped */ }
  document.querySelectorAll('.lp-row.playing').forEach(r => { r.classList.remove('playing'); const b = $('[data-lpplay]', r); if (b) { b.innerHTML = icon('play'); b.setAttribute('aria-label', `Preview ${b.dataset.name}`); } });
}
/** preview one loop (stops the song and any other preview); resolves when it starts */
export async function previewLoop(id) {
  const loop = findLoop(id); if (!loop) return;
  if (preview?.id === id) { stopLoopPreview(); return false; }
  stopLoopPreview();
  if (engine.playing) document.dispatchEvent(new Event('lumalab:stop'));
  if (!engine.ctx) await engine.init();
  await engine.resume?.();
  const r = await renderLoop(loop, app.project, ctxRate()), ctx = engine.ctx;
  const b = new AudioBuffer({ numberOfChannels: 2, length: r.chans[0].length, sampleRate: r.sr }); r.chans.forEach((x, i) => b.copyToChannel(x, i));
  const src = ctx.createBufferSource(); src.buffer = b; src.loop = true;
  const gain = ctx.createGain(); gain.gain.value = 0; src.connect(gain).connect(ctx.destination);
  const t = ctx.currentTime + 0.02; src.start(t); gain.gain.setTargetAtTime(0.85, t, 0.008); // ~8 ms fade in: no click
  preview = { id, src, gain };
  src.onended = () => { if (preview?.src === src) preview = null; };
  return true;
}
/** put a loop on a new track at the bar under the centre line; returns the new clip */
export async function addLoop(id, { repeats = 2 } = {}) {
  const loop = findLoop(id); if (!loop) return null;
  if (app.readOnly || app.canEditProject === false) { toast('This project is read-only'); return null; }
  const p0 = app.project, r = await renderLoop(loop, p0, ctxRate());
  const aid = uid('aud');
  await store.putAudio(audioRecord(aid, `${loop.name} (loop)`, r.sr, r.chans));
  const b = new AudioBuffer({ numberOfChannels: 2, length: r.chans[0].length, sampleRate: r.sr }); r.chans.forEach((x, i) => b.copyToChannel(x, i));
  engine.cacheBuffer(aid, b);
  const bar = secPerBar(p0.bpm, p0.beatsPerBar, p0.beatUnit), at = Math.max(0, Math.floor((engine.position + 1e-6) / bar) * bar);
  let clip = null;
  const t = commit(`Add loop ${loop.name}`, p => {
    const tr = createTrack(p, 'audio', loop.name); tr.color = LOOP_COLORS[loopTrackType(loop)]; tr.loopId = loop.id;
    clip = addAudioClip(p, tr.id, aid, at, r.seconds, loop.name); clip.sourceDuration = r.seconds;
    toggleClipLoop(p, clip.id); clip.duration = r.seconds * Math.max(1, repeats);
    return tr;
  });
  app.selectedTrack = t.id; app.selectedClip = null;
  return clip;
}

/** the Loop Library sheet */
export function openLoopLibrary() {
  if (!app.project) return toast('Open a project first');
  let pack = 'all';
  const s = sheet('<div class="lp"></div>', { title: 'Loop Library', cls: 'lp-sheet', key: 'loops', onClose: () => stopLoopPreview() });
  if (s.lp) return s; s.lp = true;
  const box = $('.lp', s.body), p = () => app.project;
  const draw = (cv, peaks, color) => {
    const dpr = Math.min(3, window.devicePixelRatio || 1), w = cv.clientWidth || 96, h = cv.clientHeight || 28; cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr); g.fillStyle = color; const bw = w / peaks.length;
    for (let i = 0; i < peaks.length; i++) { const a = Math.max(1, peaks[i] / 0.5 * (h / 2 - 1)); g.fillRect(i * bw, h / 2 - a, Math.max(1, bw - 0.6), a * 2); }
  };
  const paintPeaks = async (row, id) => { const loop = findLoop(id); const r = await renderLoop(loop, p(), ctxRate()); const cv = $('canvas', row); if (cv && row.isConnected) { draw(cv, r.peaks, LOOP_COLORS[loopTrackType(loop)]); row.classList.add('rendered'); } };
  const render = () => {
    const list = LOOPS.filter(l => pack === 'all' || l.pack === pack);
    box.innerHTML = `<p class="small muted lp-note">Made by LumaLab in your song's key and tempo — ${esc(loopCaption({ bars: 4, pack: 'chords' }, p()).split(' · ').slice(1).join(' · '))}. Preview, then add one to a new track.</p>
      <nav class="lp-tabs" role="tablist">${[['all', 'All'], ...LOOP_PACKS.map(x => [x.id, x.name])].map(([id, n]) => `<button role="tab" class="${id === pack ? 'on' : ''}" aria-selected="${id === pack}" data-lppack="${id}">${n}</button>`).join('')}</nav>
      <div class="lp-list" role="list">${list.map(l => `<div class="lp-row ${preview?.id === l.id ? 'playing' : ''}" role="listitem" data-loop="${l.id}" style="--lc:${LOOP_COLORS[loopTrackType(l)]}">
        <button class="lp-play" data-lpplay="${l.id}" data-name="${esc(l.name)}" aria-label="${preview?.id === l.id ? 'Stop' : 'Preview'} ${esc(l.name)}">${icon(preview?.id === l.id ? 'stop' : 'play')}</button>
        <span class="lp-ic">${icon(PACK_ICON[l.pack] || 'note')}</span>
        <span class="lp-txt"><b>${esc(l.name)}</b><small>${esc(loopCaption(l, p()))}</small></span>
        <canvas class="lp-wave" aria-hidden="true"></canvas>
        <button class="lp-add" data-lpadd="${l.id}" aria-label="Add ${esc(l.name)} to a new track">${icon('plus')}</button></div>`).join('')}</div>`;
    // waveforms appear as loops are rendered (cached): draw the ones already made, then the rest while idle
    const rows = $$('.lp-row', box); let i = 0;
    const next = () => { if (!s.el.isConnected || i >= rows.length) return; const row = rows[i++]; paintPeaks(row, row.dataset.loop).finally(() => (window.requestIdleCallback || setTimeout)(next, { timeout: 400 })); };
    next();
  };
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.lppack) { pack = d.lppack; return render(); }
    if (d.lpplay) {
      const row = b.closest('.lp-row'); b.disabled = true;
      try { const on = await previewLoop(d.lpplay); if (on && row.isConnected) { row.classList.add('playing'); b.innerHTML = icon('stop'); b.setAttribute('aria-label', `Stop ${d.name}`); paintPeaks(row, d.lpplay); } }
      catch (err) { toast(err.message || 'Could not play the loop'); } finally { b.disabled = false; }
      return;
    }
    if (d.lpadd) {
      b.disabled = true; stopLoopPreview();
      try { const c = await addLoop(d.lpadd); if (c) { toast(`${findLoop(d.lpadd).name} added · loops ${Math.round(c.duration / c.loopLen)}×`, 1600); s.close(); } }
      catch (err) { toast(err.message || 'Could not add the loop'); } finally { b.disabled = false; }
    }
  });
  render();
  return s;
}
