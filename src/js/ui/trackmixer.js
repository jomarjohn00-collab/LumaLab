// 1.8.4 Track mixer panel (phones): tapping a track header opens every track's controls over the timeline — number,
// name, + FX, M / S, ⋮ menu, volume slider and a pan knob with a value bubble (100% R · C · 6% L) — then the
// LumaLab AutoMix row, the Mastering switch and the master volume with a live meter. Tap outside it (or the header
// again) to close. The track buttons reuse the studio's own actions (data-act + data-track), so undo, read-only rules
// and contributor rights are exactly those of the lane headers.
import { app, changed, snapshotForUndo, commit } from '../state.js';
import { engine } from '../audio/engine.js';
import { icon, esc } from './dom.js';
import { panLabel, panAngle, panFromDrag } from '../model/pan.js';
export { panLabel, panAngle, panFromDrag };

export function trackMixerHtml(p) {
  const rows = p.tracks.map((t, i) => {
    const fx = t.fx.filter(f => f.enabled).length;
    return `<div class="tmx-row ${app.selectedTrack === t.id ? 'sel' : ''}" data-track="${t.id}" style="--c:${t.color}">
      <div class="tmx-top"><span class="tmx-n">${i + 1}</span><span class="tmx-name">${esc(t.name)}</span>
        <button class="tmx-fx ${fx ? 'has' : ''}" data-act="fx" aria-label="Effects on ${esc(t.name)}">${fx ? `FX ${fx}` : '+ FX'}</button>
        <span class="tmx-ms"><button class="m ${t.mute ? 'on' : ''}" data-act="mute" aria-pressed="${!!t.mute}" aria-label="Mute ${esc(t.name)}">M</button><button class="s ${t.solo ? 'on' : ''}" data-act="solo" aria-pressed="${!!t.solo}" aria-label="Solo ${esc(t.name)}">S</button></span>
        <button class="icon-btn sm tmx-more" data-act="trackmenu" aria-label="Track menu">${icon('more')}</button></div>
      <div class="tmx-bot"><input type="range" class="ll-range tmx-vol" min="0" max="1.5" step="0.01" value="${t.volume}" data-tvol aria-label="${esc(t.name)} volume" style="--v:${(t.volume / 1.5) * 100}%">
        <span class="tmx-pan" data-pan role="slider" tabindex="0" aria-label="${esc(t.name)} pan" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="${Math.round((t.pan || 0) * 100)}" aria-valuetext="${panLabel(t.pan)}"><i class="knob" style="--a:${panAngle(t.pan)}deg"></i><small class="l">L</small><small class="r">R</small><b class="bubble" hidden>${panLabel(t.pan)}</b></span></div>
    </div>`;
  }).join('');
  const m = p.mastering || {}, mv = p.master?.volume ?? 1;
  return `<div class="tmix glass" id="tmix" role="dialog" aria-label="Track mixer">
    ${rows || '<p class="muted small tmx-empty">No tracks yet — tap + to add one.</p>'}
    <button class="tmx-line tmx-automix" data-tmx="automix">${icon('sliders')}<span>AutoMix</span><i class="ai-badge">AI</i><span class="spacer"></span>${icon('chevron')}</button>
    <div class="tmx-line tmx-master ${m.enabled ? 'on' : ''}"><button class="tmx-mlabel" data-act="mastering">${icon('master')}<span>Mastering<small>${esc(m.preset || 'Universal')} · ${Math.round(m.intensity ?? 50)}</small></span></button>
      <button class="ll-switch ${m.enabled ? 'on' : ''}" data-tmx="mastering" role="switch" aria-checked="${!!m.enabled}" aria-label="Mastering on / off"><i></i></button></div>
    <div class="tmx-line tmx-mvol">${icon('volume')}<input type="range" class="ll-range" min="0" max="1.5" step="0.01" value="${mv}" data-mvol aria-label="Master volume" style="--v:${(mv / 1.5) * 100}%"><span class="tmx-db mono">${mv > 0 ? (20 * Math.log10(mv)).toFixed(1) : '−∞'} dB</span><i class="tmx-meter"><b></b></i></div>
  </div>`;
}

/**
 * Wire the panel (already in the DOM). Returns a dispose function.
 * @param {HTMLElement} box the .tmix element
 */
export function bindTrackMixer(box, { onClose } = {}) {
  let raf = 0;
  const meter = box.querySelector('.tmx-meter b');
  const tick = () => { const g = engine.graph; if (meter && g) { const [a, b] = g.readMeter(g.master); const db = 20 * Math.log10(Math.max(a, b, 1e-6)); meter.style.width = Math.max(0, Math.min(100, (db + 48) / 48 * 100)) + '%'; } raf = requestAnimationFrame(tick); };
  raf = requestAnimationFrame(tick);
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-tmx]'); if (!b) return;
    e.stopPropagation();
    if (b.dataset.tmx === 'automix') { onClose?.(); return import('./automix.js').then(m => m.openAutoMix()); }
    if (b.dataset.tmx === 'mastering') {
      if (!app.canEditProject || app.readOnly) return;
      commit(app.project.mastering?.enabled ? 'Mastering off' : 'Mastering on', p => { p.mastering = { ...(p.mastering || {}), enabled: !p.mastering?.enabled }; });
    }
  });
  box.addEventListener('input', e => {
    const r = e.target; if (r.dataset.mvol === undefined) return;
    if (!app.canEditProject || app.readOnly) return;
    if (!r._g) { snapshotForUndo('Master volume'); r._g = 1; }
    app.project.master.volume = +r.value; r.style.setProperty('--v', (r.value / 1.5) * 100 + '%');
    const db = box.querySelector('.tmx-db'); if (db) db.textContent = `${r.value > 0 ? (20 * Math.log10(r.value)).toFixed(1) : '−∞'} dB`;
    changed({ render: false });
  });
  box.addEventListener('change', e => { if (e.target.dataset.mvol !== undefined) e.target._g = null; });
  // pan knobs: drag up / right = right, down / left = left; double-tap = centre
  box.addEventListener('pointerdown', e => {
    const k = e.target.closest('[data-pan]'); if (!k) return;
    const t = app.project.tracks.find(x => x.id === k.closest('[data-track]')?.dataset.track); if (!t || app.readOnly || !app.canEditTrack(t)) return;
    e.preventDefault(); k.setPointerCapture?.(e.pointerId);
    const now = Date.now(); if (now - (k._last || 0) < 300) { snapshotForUndo('Pan'); t.pan = 0; show(k, t); changed({ render: false }); k._last = 0; return; } k._last = now;
    const x0 = e.clientX, y0 = e.clientY, p0 = t.pan || 0, bub = k.querySelector('.bubble'); let moved = false;
    const mv = ev => { const v = panFromDrag(p0, ev.clientX - x0, ev.clientY - y0); if (v === t.pan) return; if (!moved) { snapshotForUndo('Pan'); moved = true; } t.pan = v; show(k, t); bub.hidden = false; changed({ render: false }); };
    const up = () => { k.removeEventListener('pointermove', mv); k.removeEventListener('pointerup', up); k.removeEventListener('pointercancel', up); setTimeout(() => { bub.hidden = true; }, 700); };
    k.addEventListener('pointermove', mv); k.addEventListener('pointerup', up); k.addEventListener('pointercancel', up);
    bub.hidden = false;
  });
  box.addEventListener('keydown', e => {
    const k = e.target.closest('[data-pan]'); if (!k || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const t = app.project.tracks.find(x => x.id === k.closest('[data-track]')?.dataset.track); if (!t || app.readOnly) return;
    e.preventDefault(); snapshotForUndo('Pan'); t.pan = Math.max(-1, Math.min(1, Math.round(((t.pan || 0) + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -0.05 : 0.05)) * 100) / 100)); show(k, t); changed({ render: false });
  });
  return () => cancelAnimationFrame(raf);
}
function show(k, t) { k.querySelector('.knob').style.setProperty('--a', panAngle(t.pan) + 'deg'); const b = k.querySelector('.bubble'); b.textContent = panLabel(t.pan); k.setAttribute('aria-valuenow', Math.round(t.pan * 100)); k.setAttribute('aria-valuetext', panLabel(t.pan)); }
