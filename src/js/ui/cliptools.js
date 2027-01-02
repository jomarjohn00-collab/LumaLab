// 1.6.6 clip tools (1.7.8: the clip edit sheet — Denoiser, Adjust precisely, Shift, Speed, Key, Edit pitch, Duplicate …)
// and the AI button (measured auto-clean / auto-vocal). Every change goes through commit() (one undo step); audio
// processing writes a NEW recording for exactly the clip's region and points the clip at it — the original stays.
import { $, esc, icon, toast, sheet, prompt } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { store, audioRecord } from '../store/db.js';
import { FADE_CURVES } from '../audio/graph.js';
import { uid, maxFade, setClipFades, nudgeClip, slipClip, replaceClipAudio, splitClip, duplicateClip } from '../model/project.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { secPerBar } from '../dsp/music.js';
import { clipOp, clipInfoOf } from '../audio/render.js';
import { normalizeGain, clipStats, autoCleanPlan, keyFitSemis, tempoFitRatio } from '../dsp/clipops.js';
import { analyzeVoice } from '../dsp/analysis.js';
import { autoVocalChain } from '../model/autovocal.js';
import { dropPeaks } from './waveform.js';

const db = v => 20 * Math.log10(Math.max(1e-4, v));
const isAudio = c => c?.kind === 'audio';

/** the clip's audible region (a looped clip: one loop) as fresh channel copies */
export async function regionOf(c) {
  const buf = await engine.loadAudio(c.audioId); if (!buf) throw new Error('This clip\'s audio is not on this device.');
  const sr = buf.sampleRate, from = Math.floor(c.offset * sr), len = Math.max(1, Math.min(buf.length - from, Math.round((c.loopLen || c.duration) * sr)));
  return { sr, chans: Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice(from, from + len)) };
}

let busy = false;
/** 1.7.6: a processing overlay on the clip while its audio is worked on */
function clipBusy(id, on) { for (const n of document.querySelectorAll(`.clip[data-clip-id="${id}"]`)) n.classList.toggle('clip-busy', on); }
/** 1.7.6: the green "Success" bar after a clip edit (Undo is one tap away in the transport) */
export function successBar(text = 'Success') {
  document.querySelector('.success-bar')?.remove();
  const b = document.createElement('div'); b.className = 'success-bar'; b.setAttribute('role', 'status');
  b.innerHTML = `${icon('check')}<span>${esc(text)}</span>`; document.body.appendChild(b);
  requestAnimationFrame(() => b.classList.add('on')); setTimeout(() => { b.classList.remove('on'); setTimeout(() => b.remove(), 250); }, 1600);
}
/** run an audio op in the DSP worker on the clip's region and point the clip at the result (undoable) */
export async function processClip(c, op, params, label, suffix) {
  return processClipWith(c, label, suffix, (chans, sr) => clipOp(op, chans, sr, params));
}
/** 1.7.9: same as processClip, with any renderer (chans, sr) => Promise<chans> (Clip AI's offline effect renders) */
export async function processClipWith(c, label, suffix, render) {
  if (busy) return toast('Still processing the last clip…');
  busy = true; clipBusy(c.id, true);
  try {
    const { sr, chans } = await regionOf(c);
    const out = await render(chans, sr);
    const id = uid('aud'), seconds = out[0].length / sr;
    await store.putAudio(audioRecord(id, `${c.name || 'Clip'} (${label.toLowerCase()})`, sr, out));
    const b = new AudioBuffer({ numberOfChannels: out.length, length: out[0].length, sampleRate: sr }); out.forEach((x, i) => b.copyToChannel(x, i));
    engine.cacheBuffer(id, b); dropPeaks(id);
    const loops = c.loopLen ? c.duration / c.loopLen : 0;
    commit(label, p => { const cc = replaceClipAudio(p, c.id, id, seconds, suffix); if (cc && loops) { cc.loopLen = seconds; cc.duration = seconds * loops; } });
    successBar(`${label} · Success`);
    return true;
  } catch (e) { console.error(e); toast(e.message || `${label} failed`); return false; }
  finally { busy = false; clipBusy(c.id, false); }
}

export async function normalizeClip(c) {
  if (!isAudio(c)) return toast('Normalize works on audio clips');
  const { chans } = await regionOf(c), g = normalizeGain(chans, -1);
  commit('Normalize clip', p => { const cc = p.clips.find(x => x.id === c.id); if (cc) cc.gain = g; });
  successBar(`Normalize · clip gain ${db(g) >= 0 ? '+' : ''}${db(g).toFixed(1)} dB`);
}

/**
 * 1.7.8 clip edit sheet (⋮ on the clip pill): a list like a pro editor — icon, title and a line that says what it does.
 * Every row works and every change is one undo step; audio rows write a NEW recording (the original is never touched).
 *   Denoiser · Adjust precisely · Shift · Speed · Key · Edit pitch · Duplicate · Split · Rename · Reverse
 */
export const CLIP_ROWS = [
  ['denoise', 'denoise', 'Denoiser', 'Removes hiss, hum, wind, room noise and clicks', true],
  ['fade', 'fade', 'Fade', 'Fade in and fade out, with a curve', false], // 1.8.5
  ['adjust', 'sliders', 'Adjust precisely', 'Gain, fades, fade shapes and position', false],
  ['shift', 'shiftLR', 'Shift', 'Slide it earlier or later until it fits', false],
  ['speed', 'gauge', 'Speed', 'Fit it to the beat, or make it faster or slower', true],
  ['key', 'note', 'Key', 'Fit it to the song, or move it up or down', true],
  ['pitch', 'piano', 'Edit pitch', 'Open the piano roll for this clip', true],
  ['duplicate', 'copyPlus', 'Duplicate', 'Places a copy right after this clip', false],
  ['split', 'split', 'Split', 'Cut the clip in two at the playhead', false],
  ['rename', 'edit', 'Rename', 'Give the clip its own name', false],
  ['reverse', 'reverse', 'Reverse', 'Play the audio backwards', true],
];
const SHAPES = [['linear', 'Linear'], ['smooth', 'S-curve'], ['fast', 'Fast'], ['slow', 'Slow']];
const STEPS = [['16', '1/16'], ['8', '1/8'], ['4', '1 beat'], ['1', '1 bar'], ['ms', '10 ms']];

export function openClipMore(anchor, c, { refresh } = {}) {
  document.querySelector('.clipmenu')?.remove();
  const m = document.createElement('div'); m.className = 'clipmenu cm-sheet'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', 'Edit clip');
  const audio = isAudio(c);
  const head = (title, back) => `<header class="cm-head">${back ? `<button class="icon-btn cm-back" data-back aria-label="Back">${icon('back')}</button>` : ''}<b>${esc(title)}</b><span class="spacer"></span><button class="icon-btn" data-x aria-label="Close">${icon('x')}</button></header>`;
  const list = () => head(`Edit ${c.name || 'clip'}`) + `<div class="cm-list" role="menu">${CLIP_ROWS.map(([k, ic, t, sub, au]) => { const on = !au || audio; return `<button role="menuitem" class="cm-row" data-cm="${k}" ${on ? '' : 'disabled'}><span class="cm-ic">${icon(ic)}</span><span class="cm-txt"><b>${t}</b><small>${on ? sub : 'Audio clips only'}</small></span></button>`; }).join('')}</div>`;
  m.innerHTML = list();
  document.body.appendChild(m);
  requestAnimationFrame(() => m.classList.add('open'));
  const close = () => { m.remove(); document.removeEventListener('pointerdown', off, true); };
  const off = e => { if (!m.contains(e.target) && !anchor?.contains?.(e.target) && !e.target.closest?.('.sheet, .dialog, .menu, .toast')) close(); };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  const cur = () => app.project.clips.find(x => x.id === c.id);
  const panel = (title, html, bind) => { m.innerHTML = head(title, true) + `<div class="cm-panel">${html}</div>`; bind?.(); };
  const P = app.project, bar = secPerBar(P.bpm, P.beatsPerBar, P.beatUnit), beat = bar / (P.beatsPerBar || 4);
  const stepSec = k => (k === 'ms' ? 0.01 : k === '1' ? bar : k === '4' ? beat : beat * 4 / +k);
  m.addEventListener('click', async e => {
    if (e.target.closest('[data-x]')) return close();
    if (e.target.closest('[data-back]')) { m.innerHTML = list(); return; }
    const b = e.target.closest('[data-cm]'); if (!b || b.disabled) return;
    const k = b.dataset.cm, cc = cur(); if (!cc) return close();
    if (k === 'pitch') { close(); return import('./pitcheditor.js').then(x => x.openPitchEditor(cc)); }
    if (k === 'reverse') { close(); return processClip(cc, 'reverse', {}, 'Reverse', '(reversed)'); }
    if (k === 'duplicate') {
      close(); const d = commit('Duplicate clip', p => duplicateClip(p, cc.id));
      if (d) app.selectedClip = d.id; refresh?.(); app.emit('change'); return successBar('Duplicate · placed right after');
    }
    if (k === 'split') {
      const at = engine.position; close();
      if (at <= cc.start + 0.01 || at >= cc.start + cc.duration - 0.01) return toast('Move the playhead inside the clip to split it');
      commit('Split clip', p => splitClip(p, cc.id, at)); refresh?.(); return successBar('Split · Success');
    }
    if (k === 'rename') {
      close(); const n = await prompt('Rename clip', cc.name || 'Clip', { ok: 'Rename' }); if (!n || !n.trim()) return;
      commit('Rename clip', p => { const x = p.clips.find(y => y.id === cc.id); if (x) x.name = n.trim().slice(0, 60); }); refresh?.(); return successBar('Renamed');
    }
    if (k === 'denoise') {
      panel('Denoiser', `<p class="small muted" data-meas>Measuring this clip…</p>
        <label class="ctl"><span>Amount <b data-av>Medium</b></span><input type="range" min="0" max="100" step="1" value="60" data-amt aria-label="Denoise amount"></label>
        <div class="cm-toggles">${[['hiss', 'Hiss and room noise', true], ['hum', 'Hum (50 / 60 Hz, found automatically)', true], ['rumble', 'Wind, rumble and handling', true], ['clicks', 'Clicks and pops', true]].map(([n, l, on]) => `<label class="cm-tog"><span>${l}</span><span class="switch sm"><input type="checkbox" data-dn="${n}" ${on ? 'checked' : ''} role="switch" aria-label="${l}"><span></span></span></label>`).join('')}</div>
        <button class="btn primary wide" data-apply>${icon('denoise')} Clean clip</button>`, async () => {
        const r = $('[data-amt]', m), word = v => (v < 34 ? 'Light' : v < 70 ? 'Medium' : 'Strong');
        r.oninput = () => ($('[data-av]', m).textContent = `${word(+r.value)} · ${r.value} %`);
        $('[data-apply]', m).onclick = () => {
          const o = { amount: +r.value / 100 }; m.querySelectorAll('[data-dn]').forEach(x => (o[x.dataset.dn] = x.checked));
          if (!o.hiss && !o.hum && !o.rumble && !o.clicks) return toast('Switch on at least one kind of noise');
          close(); processClip(cur(), 'denoisePro', o, 'Denoiser', '(denoised)');
        };
        try {
          const { sr, chans } = await regionOf(cc), st = clipStats(chans, sr); if (!m.isConnected) return;
          const v = Math.round(Math.max(25, Math.min(100, (50 - st.snrDb) / 30 * 100))); r.value = v; r.oninput();
          $('[data-meas]', m).textContent = `Noise floor ${st.noiseFloorDb.toFixed(0)} dBFS · voice ${st.loudDb.toFixed(0)} dBFS (${Math.max(0, st.snrDb).toFixed(0)} dB apart) — amount set from this clip.`;
        } catch (err) { const el = $('[data-meas]', m); if (el) el.textContent = err.message; }
      });
    }
    if (k === 'fade') {
      // 1.8.5 Fade (BandLab-style): length of each fade in ms (0 … half the clip) and its curve; the same fields the
      // fade handles on the clip's top corners drag. One undo step per slider drag / curve tap.
      let pushed = '';
      const mx = Math.floor(maxFade(cc.duration) * 1000);
      const side = (key, shapeKey, label) => `<div class="cm-field"><span>${label}</span><input type="range" min="0" max="${mx}" step="10" value="${Math.round((cc[key] || 0) * 1000)}" data-fd="${key}" aria-label="${label} length"><b class="mono" data-fdv="${key}">${Math.round((cc[key] || 0) * 1000)} ms</b></div>
        <div class="cm-shapes" role="radiogroup" aria-label="${label} curve">${FADE_CURVES.map(([v, l]) => `<button class="chip ${((cc[shapeKey] || 'linear') === v) ? 'on' : ''}" data-fc="${shapeKey}" data-v="${v}" role="radio" aria-checked="${(cc[shapeKey] || 'linear') === v}">${l}</button>`).join('')}</div>`;
      panel('Fade', side('fadeIn', 'fadeInShape', 'Fade in') + side('fadeOut', 'fadeOutShape', 'Fade out') +
        `<p class="small muted">Up to ${(mx / 1000).toFixed(2)} s each (half the clip). Or drag the handles on the clip's top corners.</p><div class="row-gap"><button class="chip" data-f0>No fades</button></div>`, () => {
        const x = () => cur();
        const show = () => m.querySelectorAll('[data-fd]').forEach(r => { const v = Math.round((x()?.[r.dataset.fd] || 0) * 1000); r.value = v; $(`[data-fdv="${r.dataset.fd}"]`, m).textContent = `${v} ms`; });
        m.querySelectorAll('[data-fd]').forEach(r => (r.oninput = () => {
          const key = r.dataset.fd; if (pushed !== key) { snapshotForUndo('Clip fade'); pushed = key; }
          setClipFades(app.project, c.id, { [key]: +r.value / 1000 }); show(); changed({ render: false }); refresh?.();
        }));
        m.querySelectorAll('[data-fc]').forEach(bb => (bb.onclick = () => {
          const sk = bb.dataset.fc; pushed = '';
          commit('Fade curve', p => setClipFades(p, c.id, { [sk]: bb.dataset.v }));
          m.querySelectorAll(`[data-fc="${sk}"]`).forEach(q => { const on = q === bb; q.classList.toggle('on', on); q.setAttribute('aria-checked', on); }); refresh?.();
        }));
        $('[data-f0]', m).onclick = () => { pushed = ''; commit('No fades', p => setClipFades(p, c.id, { fadeIn: 0, fadeOut: 0 })); show(); refresh?.(); };
      });
    }
    if (k === 'adjust') {
      let pushed = '';
      const g0 = db(cc.gain ?? 1), fmax = maxFade(cc.duration);
      panel('Adjust precisely', `
        <div class="cm-field"><span>Gain</span><button class="icon-btn sm" data-gs="-0.5" aria-label="Gain down 0.5 dB">−</button><input type="range" min="-24" max="12" step="0.5" value="${g0.toFixed(1)}" data-g aria-label="Clip gain"><button class="icon-btn sm" data-gs="0.5" aria-label="Gain up 0.5 dB">+</button><b class="mono" data-v>${g0.toFixed(1)} dB</b></div>
        <div class="row-gap"><button class="chip" data-g0>0 dB</button><button class="chip" data-norm>Normalize to −1 dBFS</button></div>
        <div class="cm-field"><span>Fade in</span><input type="range" min="0" max="${fmax}" step="0.01" value="${cc.fadeIn || 0}" data-fi aria-label="Fade in"><b class="mono" data-fiv>${(cc.fadeIn || 0).toFixed(2)} s</b></div>
        <div class="cm-shapes" role="radiogroup" aria-label="Fade in shape">${SHAPES.map(([v, l]) => `<button class="chip ${((cc.fadeInShape || 'linear') === v) ? 'on' : ''}" data-fis="${v}" role="radio" aria-checked="${(cc.fadeInShape || 'linear') === v}">${l}</button>`).join('')}</div>
        <div class="cm-field"><span>Fade out</span><input type="range" min="0" max="${fmax}" step="0.01" value="${cc.fadeOut || 0}" data-fo aria-label="Fade out"><b class="mono" data-fov>${(cc.fadeOut || 0).toFixed(2)} s</b></div>
        <div class="cm-shapes" role="radiogroup" aria-label="Fade out shape">${SHAPES.map(([v, l]) => `<button class="chip ${((cc.fadeOutShape || 'linear') === v) ? 'on' : ''}" data-fos="${v}" role="radio" aria-checked="${(cc.fadeOutShape || 'linear') === v}">${l}</button>`).join('')}</div>
        <div class="row-gap"><button class="chip" data-f0>No fades</button></div>
        <div class="cm-field"><span>Position</span><button class="icon-btn sm" data-ps="-0.01" aria-label="10 ms earlier">−</button><input class="field mono cm-num" type="number" step="0.001" min="0" value="${cc.start.toFixed(3)}" data-pos-in aria-label="Start in seconds"><button class="icon-btn sm" data-ps="0.01" aria-label="10 ms later">+</button><b class="small muted">s</b></div>`, () => {
        const r = $('[data-g]', m), x = () => cur();
        const showG = () => { const v = db(x().gain ?? 1); r.value = v.toFixed(1); $('[data-v]', m).textContent = `${v >= 0 && v > 0.04 ? '+' : ''}${v.toFixed(1)} dB`; };
        const setG = dB => { if (pushed !== 'g') { snapshotForUndo('Clip gain'); pushed = 'g'; } x().gain = Math.pow(10, Math.max(-24, Math.min(12, dB)) / 20); showG(); changed({ render: false }); refresh?.(); };
        r.oninput = () => setG(+r.value);
        m.querySelectorAll('[data-gs]').forEach(bb => (bb.onclick = () => { pushed = ''; setG(db(x().gain ?? 1) + +bb.dataset.gs); }));
        $('[data-g0]', m).onclick = () => { commit('Clip gain 0 dB', () => { x().gain = 1; }); showG(); };
        $('[data-norm]', m).onclick = async () => { await normalizeClip(x()); showG(); };
        const showF = () => { $('[data-fiv]', m).textContent = `${(x().fadeIn || 0).toFixed(2)} s`; $('[data-fov]', m).textContent = `${(x().fadeOut || 0).toFixed(2)} s`; $('[data-fi]', m).value = x().fadeIn || 0; $('[data-fo]', m).value = x().fadeOut || 0; };
        const upd = (k2, el) => { if (pushed !== k2) { snapshotForUndo('Clip fade'); pushed = k2; } setClipFades(app.project, c.id, { [k2]: +el.value }); showF(); changed({ render: false }); refresh?.(); };
        $('[data-fi]', m).oninput = e2 => upd('fadeIn', e2.target); $('[data-fo]', m).oninput = e2 => upd('fadeOut', e2.target);
        const shape = (attr, key, label) => m.querySelectorAll(`[data-${attr}]`).forEach(bb => (bb.onclick = () => {
          commit(label, p => { const y = p.clips.find(q => q.id === c.id); if (y) y[key] = bb.dataset[attr]; });
          m.querySelectorAll(`[data-${attr}]`).forEach(q => { const on = q === bb; q.classList.toggle('on', on); q.setAttribute('aria-checked', on); }); refresh?.();
        }));
        shape('fis', 'fadeInShape', 'Fade in shape'); shape('fos', 'fadeOutShape', 'Fade out shape');
        $('[data-f0]', m).onclick = () => { commit('No fades', p => setClipFades(p, c.id, { fadeIn: 0, fadeOut: 0 })); showF(); refresh?.(); };
        const pin = $('[data-pos-in]', m), showP = () => (pin.value = x().start.toFixed(3));
        pin.onchange = () => { const v = Math.max(0, +pin.value || 0); commit('Clip position', p => { const y = p.clips.find(q => q.id === c.id); if (y) y.start = v; }); showP(); refresh?.(); };
        m.querySelectorAll('[data-ps]').forEach(bb => (bb.onclick = () => { commit('Nudge clip', p => nudgeClip(p, c.id, +bb.dataset.ps)); showP(); refresh?.(); }));
      });
    }
    if (k === 'shift') {
      let step = '16';
      panel('Shift', `<p class="small muted">Move the whole clip, or slide the audio inside it (the clip stays put).</p>
        <div class="cm-steps" role="radiogroup" aria-label="Step">${STEPS.map(([v, l]) => `<button class="chip ${v === step ? 'on' : ''}" data-step="${v}" role="radio" aria-checked="${v === step}">${l}</button>`).join('')}</div>
        <div class="cm-two big"><button class="btn" data-mv="-1">${icon('back')} Earlier</button><button class="btn" data-mv="1">Later ${icon('chevron')}</button></div>
        ${isAudio(cc) ? `<div class="cm-two"><span class="small muted">Audio inside</span><button class="chip" data-sl="-1">◀ 10 ms</button><button class="chip" data-sl="1">10 ms ▶</button></div>` : ''}<p class="small mono" data-pos></p>`, () => {
        const show = () => { const x = cur(); $('[data-pos]', m).textContent = `start ${x.start.toFixed(3)} s · audio offset ${x.offset.toFixed(3)} s`; refresh?.(); };
        m.querySelectorAll('[data-step]').forEach(x => (x.onclick = () => { step = x.dataset.step; m.querySelectorAll('[data-step]').forEach(q => { q.classList.toggle('on', q === x); q.setAttribute('aria-checked', q === x); }); }));
        m.querySelectorAll('[data-mv]').forEach(x => (x.onclick = () => { commit('Shift clip', p => nudgeClip(p, c.id, +x.dataset.mv * stepSec(step))); show(); }));
        m.querySelectorAll('[data-sl]').forEach(x => (x.onclick = async () => { const buf = await engine.loadAudio(cur().audioId); commit('Slip audio', p => slipClip(p, c.id, +x.dataset.sl * 0.01, buf ? { [cur().audioId]: buf.duration } : {})); show(); }));
        show();
      });
    }
    if (k === 'speed') {
      let spd = 1;
      panel('Speed', `<p class="small muted">Faster or slower without changing the pitch.</p>
        <button class="btn wide" data-fitbeat>${icon('metro')} Fit to the beat (${P.bpm} BPM)</button><p class="small muted" data-fitinfo></p>
        <label class="ctl"><span>Speed <b data-sv>1.00x</b></span><input type="range" min="50" max="200" step="1" value="100" data-spd aria-label="Speed"></label>
        <div class="row-gap cm-speed" role="group" aria-label="Speed">${[[0.5, '0.5x'], [1, '1x'], [2, '2x']].map(([v, l]) => `<button class="chip" data-sp="${v}">${l}</button>`).join('')}</div>
        <div class="row-gap">${[[0.75, '0.75x'], [1.25, '1.25x'], [1.5, '1.5x']].map(([v, l]) => `<button class="chip" data-sp="${v}">${l}</button>`).join('')}<button class="chip" data-fit>Fit to bars</button></div>
        <button class="btn primary wide" data-apply>Apply</button>`, () => {
        const r = $('[data-spd]', m), show = () => { r.value = Math.round(spd * 100); $('[data-sv]', m).textContent = `${spd.toFixed(2)}x · ${((cur().loopLen || cur().duration) / spd).toFixed(2)} s`; };
        r.oninput = () => { spd = +r.value / 100; show(); };
        m.querySelectorAll('[data-sp]').forEach(x => (x.onclick = () => { spd = +x.dataset.sp; show(); }));
        $('[data-fit]', m).onclick = () => { const d = cur().loopLen || cur().duration, bars = Math.max(1, Math.round(d / bar)); spd = Math.max(0.5, Math.min(2, d / (bars * bar))); show(); $('[data-fitinfo]', m).textContent = `Fits exactly ${bars} bar${bars > 1 ? 's' : ''}.`; };
        $('[data-fitbeat]', m).onclick = async () => {
          const info = $('[data-fitinfo]', m); info.textContent = 'Listening for the tempo…';
          try {
            const { sr, chans } = await regionOf(cur()), r2 = await clipInfoOf(chans, sr); if (!m.isConnected) return;
            if (!r2.bpm) { info.textContent = 'No steady beat found in this clip — try Fit to bars or pick a speed.'; return; }
            const ratio = tempoFitRatio(r2.bpm, P.bpm); spd = 1 / ratio; show();
            info.textContent = `This clip is about ${Math.round(r2.bpm)} BPM${r2.bpmConfident ? '' : ' (not sure)'} → ${spd.toFixed(2)}x to sit on ${P.bpm} BPM.`;
          } catch (err) { info.textContent = err.message; }
        };
        $('[data-apply]', m).onclick = () => { if (Math.abs(spd - 1) < 0.005) return close(); close(); processClip(cur(), 'stretch', { ratio: 1 / spd }, `Speed ${spd.toFixed(2)}x`, `(${spd.toFixed(2)}x)`); };
        show();
      });
    }
    if (k === 'key') {
      let st = 0;
      const songKey = `${NOTE_NAMES[((P.key || 0) % 12 + 12) % 12]} ${P.scale === 'minor' ? 'minor' : 'major'}`;
      panel('Key', `<button class="btn wide" data-fitkey>${icon('note')} Fit to the song (${esc(songKey)})</button><p class="small muted" data-keyinfo></p>
        <p class="small muted">Or move it up or down — same length, same speed.</p>
        <div class="cm-step"><button class="icon-btn" data-dn aria-label="Down a semitone">−</button><b data-st>0 st</b><button class="icon-btn" data-up aria-label="Up a semitone">+</button></div>
        <div class="row-gap">${[-12, -5, -2, -1, 1, 2, 5, 7, 12].map(v => `<button class="chip" data-pre="${v}">${v > 0 ? '+' : ''}${v}</button>`).join('')}</div>
        <button class="btn primary wide" data-apply>Apply</button>`, () => {
        const show = () => ($('[data-st]', m).textContent = `${st > 0 ? '+' : ''}${st} st`);
        $('[data-dn]', m).onclick = () => { st = Math.max(-12, st - 1); show(); }; $('[data-up]', m).onclick = () => { st = Math.min(12, st + 1); show(); };
        m.querySelectorAll('[data-pre]').forEach(x => (x.onclick = () => { st = +x.dataset.pre; show(); }));
        $('[data-fitkey]', m).onclick = async () => {
          const info = $('[data-keyinfo]', m); info.textContent = 'Listening for the key…';
          try {
            const { sr, chans } = await regionOf(cur()), r2 = await clipInfoOf(chans, sr); if (!m.isConnected) return;
            if (r2.key == null) { info.textContent = 'No clear key in this clip — move it by ear with − / +.'; return; }
            st = keyFitSemis(r2.key, r2.mode, P.key || 0, P.scale === 'minor' ? 'minor' : 'major'); show();
            info.textContent = `This clip sounds like ${r2.keyName}${r2.keyConfident ? '' : ' (not sure)'} → ${st === 0 ? 'already fits' : `${st > 0 ? '+' : ''}${st} semitones`} for ${songKey}.`;
          } catch (err) { info.textContent = err.message; }
        };
        $('[data-apply]', m).onclick = () => { if (!st) return close(); close(); processClip(cur(), 'transpose', { semis: st }, `Key ${st > 0 ? '+' : ''}${st}`, `(${st > 0 ? '+' : ''}${st} st)`); };
      });
    }
  });
  return { close };
}

/** AI button: real measurements of this clip decide what happens (and the reasons are shown) */
export async function openClipAI(c) {
  if (!isAudio(c)) return toast('Clip AI works on audio clips');
  const { sr, chans } = await regionOf(c), st = clipStats(chans, sr), plan = autoCleanPlan(st), v = analyzeVoice(chans, sr);
  const t = track(c.trackId), chain = autoVocalChain(v, { key: app.project.key, scale: app.project.scale });
  const s = sheet(`<div class="clip-ai">
    <p class="small muted">Measured on this clip: peak ${st.peakDb.toFixed(1)} dBFS · voice ${st.loudDb.toFixed(0)} dBFS · noise floor ${st.noiseFloorDb.toFixed(0)} dBFS · brightness ${Math.round(v?.centroidHz || 0)} Hz · sibilance ${Math.round((v?.sibilance || 0) * 100)} %</p>
    <section class="glass pad-box"><b>${icon('wand')} Auto-clean this clip</b><ul class="small">${plan.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul><button class="btn primary sm" data-clean ${plan.plan.length ? '' : 'disabled'}>Clean clip</button></section>
    <section class="glass pad-box"><b>${icon('piano')} Edit pitch</b><p class="small muted">See every sung note as a blob on a piano roll; drag notes to retune them, centre them or flatten their drift. Renders a new take — the original stays.</p><button class="btn primary sm" data-pitch>Open Edit pitch</button></section>
    <section class="glass pad-box"><b>${icon('fx')} Auto vocal chain for “${esc(t?.name || 'track')}”</b><ul class="small">${chain.chain.map(f => `<li><b>${esc(f.name)}</b> — ${esc(f.why)}</li>`).join('')}</ul><button class="btn primary sm" data-vocal ${t?.frozen ? 'disabled' : ''}>${t?.frozen ? 'Unfreeze the track first' : 'Apply to track FX'}</button></section></div>`, { title: 'Clip AI' });
  $('[data-pitch]', s.body).onclick = () => { s.close(); import('./pitcheditor.js').then(x => x.openPitchEditor(app.project.clips.find(y => y.id === c.id) || c)); };
  $('[data-clean]', s.body).onclick = async () => {
    s.close();
    for (const [op, p] of plan.plan) {
      const cur = app.project.clips.find(x => x.id === c.id); if (!cur) return;
      if (op === 'denoise') { if (!(await processClip(cur, 'denoise', p, 'Denoise', '(clean)'))) return; }
      if (op === 'normalize') await normalizeClip(app.project.clips.find(x => x.id === c.id));
    }
  };
  $('[data-vocal]', s.body).onclick = () => {
    s.close(); if (!t) return;
    commit('Auto vocal chain', () => { t.fx = chain.fx(); t.fxPreset = 'Auto Vocal'; t.style = null; });
    toast('Auto vocal chain applied — every setting came from this clip');
  };
}
