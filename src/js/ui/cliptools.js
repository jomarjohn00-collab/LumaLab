// 1.6.6 clip tools: the ⋮ menu (Gain, Normalize, Transpose, Timestretch, Shift, Fade | Denoise, Reverse)
// and the AI button (measured auto-clean / auto-vocal). Every change goes through commit() (one undo step); audio
// processing writes a NEW recording for exactly the clip's region and points the clip at it — the original stays.
import { $, esc, icon, toast, sheet, prompt } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { store, audioRecord } from '../store/db.js';
import { uid, setClipFades, nudgeClip, slipClip, replaceClipAudio, splitClip } from '../model/project.js';
import { secPerBar } from '../dsp/music.js';
import { clipOp } from '../audio/render.js';
import { normalizeGain, clipStats, autoCleanPlan } from '../dsp/clipops.js';
import { analyzeVoice } from '../dsp/analysis.js';
import { autoVocalChain } from '../model/autovocal.js';
import { dropPeaks } from './waveform.js';

const db = v => 20 * Math.log10(Math.max(1e-4, v));
const isAudio = c => c?.kind === 'audio';

/** the clip's audible region (a looped clip: one loop) as fresh channel copies */
async function regionOf(c) {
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
  if (busy) return toast('Still processing the last clip…');
  busy = true; clipBusy(c.id, true);
  try {
    const { sr, chans } = await regionOf(c);
    const out = await clipOp(op, chans, sr, params);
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

/** ⋮ menu: a popover under the clip toolbar; items with › open their own panel in place */
export function openClipMore(anchor, c, { refresh } = {}) {
  document.querySelector('.clipmenu')?.remove();
  const m = document.createElement('div'); m.className = 'clipmenu glass'; m.setAttribute('role', 'menu');
  const audio = isAudio(c);
  const rows = [
    ['gain', 'volume', 'Gain', true, true], ['normalize', 'normalize', 'Normalize', false, audio], ['transpose', 'transpose', 'Transpose', true, audio],
    ['stretch', 'stretch', 'Timestretch', true, audio], ['shift', 'shift', 'Shift', true, true], ['fade', 'fade', 'Fade', true, true],
    ['-'], ['denoise', 'wand', 'Denoise', false, audio], ['reverse', 'reverse', 'Reverse', false, audio],
    ['-'], ['split', 'split', 'Split at playhead', false, true], ['rename', 'edit', 'Rename', false, true],
  ];
  const list = () => rows.map(([k, ic, label, sub, on]) => k === '-' ? '<hr>' : `<button role="menuitem" data-cm="${k}" ${on ? '' : 'disabled title="Audio clips only"'}>${icon(ic)}<span>${label}</span>${sub ? `<i class="chev">${icon('chevron')}</i>` : ''}</button>`).join('');
  m.innerHTML = list();
  document.body.appendChild(m);
  const place = () => {
    const r = anchor.getBoundingClientRect(), mw = Math.min(300, innerWidth - 16), mh = m.offsetHeight;
    let top = r.bottom + 8; if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 8);
    m.style.width = mw + 'px'; m.style.top = top + 'px'; m.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
  };
  place();
  const close = () => { m.remove(); document.removeEventListener('pointerdown', off, true); };
  const off = e => { if (!m.contains(e.target) && !anchor.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  const cur = () => app.project.clips.find(x => x.id === c.id);
  const back = `<button class="cm-back" data-back>${icon('back')}<span>Back</span></button>`;
  const panel = (html, bind) => { m.innerHTML = back + `<div class="cm-panel">${html}</div>`; place(); bind?.(); $('[data-back]', m).onclick = () => { m.innerHTML = list(); place(); }; };
  const bar = secPerBar(app.project.bpm, app.project.beatsPerBar, app.project.beatUnit), grid = bar / 16;
  m.onclick = async e => {
    const b = e.target.closest('[data-cm]'); if (!b || b.disabled) return;
    const k = b.dataset.cm, cc = cur(); if (!cc) return close();
    if (k === 'normalize') { close(); return normalizeClip(cc); }
    if (k === 'denoise') {
      close(); const { sr, chans } = await regionOf(cc), st = clipStats(chans, sr);
      const amount = Math.max(0.35, Math.min(1, (50 - st.snrDb) / 30));
      return processClip(cc, 'denoise', { amount, reductionDb: -18 }, 'Denoise', '(denoised)');
    }
    if (k === 'reverse') { close(); return processClip(cc, 'reverse', {}, 'Reverse', '(reversed)'); }
    if (k === 'split') {
      const at = engine.position; close();
      if (at <= cc.start + 0.01 || at >= cc.start + cc.duration - 0.01) return toast('Move the playhead inside the clip to split it');
      commit('Split clip', p => splitClip(p, cc.id, at)); refresh?.(); return successBar('Split · Success');
    }
    if (k === 'rename') {
      close(); const n = await prompt('Rename clip', cc.name || 'Clip', { ok: 'Rename' }); if (!n || !n.trim()) return;
      commit('Rename clip', p => { const x = p.clips.find(y => y.id === cc.id); if (x) x.name = n.trim().slice(0, 60); }); refresh?.(); return successBar('Renamed');
    }
    if (k === 'gain') {
      let pushed = false;
      panel(`<label class="ctl"><span>Clip gain <b data-v>${db(cc.gain ?? 1).toFixed(1)} dB</b></span><input type="range" min="-24" max="12" step="0.5" value="${db(cc.gain ?? 1).toFixed(1)}" data-g aria-label="Clip gain"></label><div class="row-gap"><button class="chip" data-g0>0 dB</button></div>`, () => {
        const r = $('[data-g]', m);
        r.oninput = () => { if (!pushed) { snapshotForUndo('Clip gain'); pushed = true; } cur().gain = Math.pow(10, r.value / 20); $('[data-v]', m).textContent = `${(+r.value).toFixed(1)} dB`; changed(); };
        $('[data-g0]', m).onclick = () => { commit('Clip gain 0 dB', () => { cur().gain = 1; }); r.value = 0; $('[data-v]', m).textContent = '0.0 dB'; };
      });
    }
    if (k === 'transpose') {
      let st = 0;
      panel(`<p class="small muted">Pitch up or down, same length (time-stretch + resample).</p><div class="cm-step"><button class="icon-btn" data-dn aria-label="Down a semitone">−</button><b data-st>0 st</b><button class="icon-btn" data-up aria-label="Up a semitone">+</button></div><div class="row-gap">${[-12, -5, -2, 2, 5, 7, 12].map(v => `<button class="chip" data-pre="${v}">${v > 0 ? '+' : ''}${v}</button>`).join('')}</div><button class="btn primary wide" data-apply>Apply</button>`, () => {
        const show = () => ($('[data-st]', m).textContent = `${st > 0 ? '+' : ''}${st} st`);
        $('[data-dn]', m).onclick = () => { st = Math.max(-12, st - 1); show(); }; $('[data-up]', m).onclick = () => { st = Math.min(12, st + 1); show(); };
        m.querySelectorAll('[data-pre]').forEach(x => (x.onclick = () => { st = +x.dataset.pre; show(); }));
        $('[data-apply]', m).onclick = () => { if (!st) return close(); close(); processClip(cur(), 'transpose', { semis: st }, `Transpose ${st > 0 ? '+' : ''}${st}`, `(${st > 0 ? '+' : ''}${st} st)`); };
      });
    }
    if (k === 'stretch') {
      let pct = 100;
      panel(`<p class="small muted">Change the length without changing the pitch.</p><label class="ctl"><span>Length <b data-pv>100 %</b></span><input type="range" min="50" max="200" step="1" value="100" data-pct aria-label="Length"></label><div class="row-gap cm-speed" role="group" aria-label="Speed">${[[200, '0.5x'], [100, '1x'], [50, '2x']].map(([v, l]) => `<button class="chip" data-pre="${v}" title="${l === '1x' ? 'Original length' : l === '0.5x' ? 'Half speed (twice as long)' : 'Double speed (half as long)'}">${l}</button>`).join('')}</div><div class="row-gap">${[75, 125, 150].map(v => `<button class="chip" data-pre="${v}">${v} %</button>`).join('')}<button class="chip" data-fit>Fit to bar</button></div><button class="btn primary wide" data-apply>Apply</button>`, () => {
        const r = $('[data-pct]', m), show = () => { r.value = pct; $('[data-pv]', m).textContent = `${pct} % · ${(cur().duration * pct / 100).toFixed(2)} s`; };
        r.oninput = () => { pct = +r.value; show(); };
        m.querySelectorAll('[data-pre]').forEach(x => (x.onclick = () => { pct = +x.dataset.pre; show(); }));
        $('[data-fit]', m).onclick = () => { const d = cur().loopLen || cur().duration, bars = Math.max(1, Math.round(d / bar)); pct = Math.round(Math.max(50, Math.min(200, bars * bar / d * 100))); show(); };
        $('[data-apply]', m).onclick = () => { if (pct === 100) return close(); close(); processClip(cur(), 'stretch', { ratio: pct / 100 }, `Timestretch ${pct} %`, `(${pct}%)`); };
      });
    }
    if (k === 'shift') {
      panel(`<p class="small muted">Move the clip, or slide the audio inside it (the clip stays put).</p><div class="cm-two"><span>Clip</span><button class="chip" data-mv="-1">${icon('back')} 1/16</button><button class="chip" data-mv="1">1/16 ${icon('chevron')}</button></div>${isAudio(cc) ? `<div class="cm-two"><span>Audio</span><button class="chip" data-sl="-1">◀ 10 ms</button><button class="chip" data-sl="1">10 ms ▶</button></div>` : ''}<p class="small mono" data-pos></p>`, () => {
        const show = () => { const x = cur(); $('[data-pos]', m).textContent = `start ${x.start.toFixed(3)} s · offset ${x.offset.toFixed(3)} s`; refresh?.(); };
        m.querySelectorAll('[data-mv]').forEach(x => (x.onclick = () => { commit('Shift clip', p => nudgeClip(p, c.id, +x.dataset.mv * grid)); show(); }));
        m.querySelectorAll('[data-sl]').forEach(x => (x.onclick = async () => { const buf = await engine.loadAudio(cur().audioId); commit('Slip audio', p => slipClip(p, c.id, +x.dataset.sl * 0.01, buf ? { [cur().audioId]: buf.duration } : {})); show(); }));
        show();
      });
    }
    if (k === 'fade') {
      const max = Math.min(10, cc.duration), step = max > 2 ? 0.05 : 0.01; let pushed = false;
      panel(`<label class="ctl"><span>Fade in <b data-fiv>${(cc.fadeIn || 0).toFixed(2)} s</b></span><input type="range" min="0" max="${max}" step="${step}" value="${cc.fadeIn || 0}" data-fi aria-label="Fade in"></label><label class="ctl"><span>Fade out <b data-fov>${(cc.fadeOut || 0).toFixed(2)} s</b></span><input type="range" min="0" max="${max}" step="${step}" value="${cc.fadeOut || 0}" data-fo aria-label="Fade out"></label><div class="row-gap"><button class="chip" data-f0>No fades</button></div>`, () => {
        const upd = (k2, el) => { if (!pushed) { snapshotForUndo('Clip fade'); pushed = true; } setClipFades(app.project, c.id, { [k2]: +el.value }); const x = cur(); $('[data-fiv]', m).textContent = `${(x.fadeIn || 0).toFixed(2)} s`; $('[data-fov]', m).textContent = `${(x.fadeOut || 0).toFixed(2)} s`; changed({ render: false }); refresh?.(); };
        $('[data-fi]', m).oninput = e2 => upd('fadeIn', e2.target); $('[data-fo]', m).oninput = e2 => upd('fadeOut', e2.target);
        $('[data-f0]', m).onclick = () => { commit('No fades', p => setClipFades(p, c.id, { fadeIn: 0, fadeOut: 0 })); $('[data-fi]', m).value = 0; $('[data-fo]', m).value = 0; $('[data-fiv]', m).textContent = $('[data-fov]', m).textContent = '0.00 s'; refresh?.(); };
      });
    }
  };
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
    <section class="glass pad-box"><b>${icon('fx')} Auto vocal chain for “${esc(t?.name || 'track')}”</b><ul class="small">${chain.chain.map(f => `<li><b>${esc(f.name)}</b> — ${esc(f.why)}</li>`).join('')}</ul><button class="btn primary sm" data-vocal ${t?.frozen ? 'disabled' : ''}>${t?.frozen ? 'Unfreeze the track first' : 'Apply to track FX'}</button></section></div>`, { title: 'Clip AI' });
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
