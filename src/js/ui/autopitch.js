// AutoPitch sheet (studio tool row → AutoPitch): on/off, key + scale picker with AutoDetect Key, a big Intensity knob
// (1–100 %), AutoPitch styles in categories that apply instantly (Undo restores the previous chain), and the core
// controls: retune speed, humanize, formant and mix. Everything edits the track's own `autotune` effect.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, commit, changed, track, snapshotForUndo } from '../state.js';
import { engine } from '../audio/engine.js';
import { NOTE_NAMES, SCALE_LABELS, keyLabel, tunerScale } from '../dsp/scales.js';
import { detectKey } from '../dsp/analysis.js';
import { STYLE_GROUPS, findStyle, styleChain, newFx } from '../model/effects-def.js';

const TUNED = ['autotune', 'pitchcorrect', 'harmony'];
/** styles that contain AutoPitch (the others live in +Fx → Vocal style) */
export const autoPitchGroups = () => STYLE_GROUPS.map(g => ({ ...g, styles: g.styles.filter(s => s.chain.some(([t]) => t === 'autotune')) })).filter(g => g.styles.length);
export const apFx = t => t?.fx.find(f => f.type === 'autotune') || null;
const clampPct = v => Math.max(1, Math.min(100, Math.round(v)));

/** ensure the track has an AutoPitch effect (added first in the chain, in the project key); returns it */
export function ensureAutoPitch(t, p = app.project) {
  let f = apFx(t);
  if (!f) commit('AutoPitch on', () => { f = newFx('autotune', { key: p.key, scale: tunerScale(p.scale), strength: 0.85, speed: 25 }); t.fx.unshift(f); t.fxPreset = ''; t.style = null; });
  return apFx(t);
}

/** set the key/scale of every tuner on the track (AutoPitch, Pitch Correction, Harmony) */
export function setTrackKey(t, key, scale) {
  for (const f of t.fx) if (TUNED.includes(f.type)) { f.params.key = key; f.params.scale = tunerScale(scale); }
}

/**
 * Detect the key of a track's recordings (first 45 s of audio, mono). Falls back to the project key when there is
 * nothing to analyse or the detection is not confident.
 * @returns {{key:number, scale:string, confident:boolean, source:'detected'|'guess'|'project', name:string}}
 */
export async function autoDetectKey(t, p = app.project, { maxSeconds = 45 } = {}) {
  const clips = p.clips.filter(c => c.trackId === t.id && c.audioId).sort((a, b) => a.start - b.start);
  const parts = []; let total = 0, sr = 44100;
  for (const c of clips) {
    if (total >= maxSeconds) break;
    const buf = engine.buffers.get(c.audioId) || await engine.loadAudio(c.audioId); if (!buf) continue;
    sr = buf.sampleRate; const a = buf.getChannelData(0), b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a;
    const s0 = Math.max(0, Math.floor((c.offset || 0) * sr)), n = Math.min(a.length - s0, Math.floor(Math.min(c.duration, maxSeconds - total) * sr));
    if (n <= 0) continue; const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = 0.5 * (a[s0 + i] + b[s0 + i]);
    parts.push(m); total += n / sr;
  }
  if (!parts.length) return { key: p.key, scale: tunerScale(p.scale), confident: false, source: 'project', name: keyLabel(p.key, tunerScale(p.scale)) };
  const all = new Float32Array(parts.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of parts) { all.set(x, o); o += x.length; }
  await new Promise(r => setTimeout(r, 0));
  const k = detectKey(all, sr);
  if (k.key == null) return { key: p.key, scale: tunerScale(p.scale), confident: false, source: 'project', name: keyLabel(p.key, tunerScale(p.scale)) };
  return { key: k.key, scale: k.mode, confident: !!k.confident, source: k.confident ? 'detected' : 'guess', name: keyLabel(k.key, k.mode) };
}

export function openAutoPitch(trackId) {
  const t0 = track(trackId); if (!t0) return;
  const s = sheet('<div class="apsheet"></div>', { title: 'AutoPitch', cls: 'ap-sheet', onClose: () => app.emit('change') });
  const box = $('.apsheet', s.body);
  const groups = autoPitchGroups();
  let group = groups.find(g => g.styles.some(x => x.name === t0.style?.name))?.id || groups[0].id, keyOpen = false, gesture = null;

  const knobPct = t => { const f = apFx(t); if (!f) return 85; return clampPct(t.style && findStyle(t.style.name) ? (t.style.intensity ?? 0.85) * 100 : f.params.strength * 100); };
  const knob = (pct, on) => { const C = 2 * Math.PI * 44, arc = C * 0.75, k = pct / 100;
    return `<div class="vs-knob ap-knob ${on ? '' : 'idle'}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="44" style="stroke-dasharray:${arc} ${C}"/><circle class="val" cx="50" cy="50" r="44" style="stroke-dasharray:${arc * k} ${C}"/></svg>
      <i class="vs-needle" style="transform:rotate(${-135 + 270 * k}deg)"></i>
      <input type="range" min="1" max="100" step="1" value="${pct}" data-apk aria-label="AutoPitch intensity" ${on ? '' : 'disabled'}>
      <span class="vs-pct" data-appct>${on ? pct + '%' : 'Off'}</span><small class="vs-lab muted">Intensity</small></div>`; };
  const slider = (k, label, min, max, step, val, fmt) => `<label class="ap-ctl"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-app="${k}" aria-label="${label}"><b class="mono" data-apv="${k}">${fmt(val)}</b></label>`;
  const FMT = { speed: v => (+v <= 0 ? 'Instant' : `${Math.round(v)} ms`), humanize: v => `${Math.round(v * 100)}%`, formant: v => `${+v > 0 ? '+' : ''}${(+v).toFixed(1)} st`, mix: v => `${Math.round(v * 100)}%` };

  const render = () => {
    const t = track(trackId); if (!t) return s.close();
    const f = apFx(t), on = !!f?.enabled, key = f ? Number(f.params.key) : app.project.key, scale = f ? tunerScale(f.params.scale) : tunerScale(app.project.scale);
    const g = groups.find(x => x.id === group) || groups[0], cur = t.style?.name;
    box.innerHTML = `
      <div class="ap-top">
        <button class="ap-switch ${on ? "on" : ""}" data-apon role="switch" aria-checked="${on}" aria-label="AutoPitch on/off"><i></i></button><b class="ap-state">${on ? 'On' : 'Off'}</b>
        <span class="spacer"></span>
        <button class="chip ap-keypill ${keyOpen ? 'on' : ''}" data-apkey aria-expanded="${keyOpen}" aria-label="Key and scale">${esc(keyLabel(key, scale))} <span aria-hidden="true">${keyOpen ? '▴' : '▾'}</span></button>
      </div>
      ${keyOpen ? `<div class="ap-keys glass" role="group" aria-label="Key and scale">
        <div class="ap-row" role="radiogroup" aria-label="Key">${NOTE_NAMES.map((n, i) => `<button class="ap-k ${i === key ? 'on' : ''}" data-apnote="${i}" role="radio" aria-checked="${i === key}">${n}</button>`).join('')}</div>
        <div class="ap-row" role="radiogroup" aria-label="Scale">${Object.entries(SCALE_LABELS).map(([k, l]) => `<button class="ap-k wide ${k === scale ? 'on' : ''}" data-apscale="${k}" role="radio" aria-checked="${k === scale}">${esc(l)}</button>`).join('')}</div>
        <button class="btn block" data-apdetect>${icon('sparkle')} AutoDetect Key</button><p class="small muted" data-apdmsg></p></div>` : ''}
      ${knob(knobPct(t), on)}
      <div class="chips vs-groups ap-groups" role="tablist">${groups.map(x => `<button class="chip ${x.id === g.id ? 'on' : ''}" data-apgroup="${x.id}" role="tab" aria-selected="${x.id === g.id}">${esc(x.name)}</button>`).join('')}</div>
      <div class="vs-styles ap-styles">${g.styles.map(x => `<button class="vs-btn ${x.name === cur ? 'on' : ''}" data-apstyle="${esc(x.name)}" title="${esc(x.desc)}"><span class="vs-ic">${esc(x.name.slice(0, 1))}</span><small>${esc(x.name)}</small></button>`).join('')}</div>
      <div class="ap-ctls ${f ? '' : 'disabled'}">
        ${slider('speed', 'Retune speed', 0, 200, 1, f?.params.speed ?? 25, FMT.speed)}
        ${slider('humanize', 'Humanize', 0, 1, 0.01, f?.params.humanize ?? 0, FMT.humanize)}
        ${slider('formant', 'Formant', -6, 6, 0.1, f?.params.formant ?? 0, FMT.formant)}
        ${slider('mix', 'Mix', 0, 1, 0.01, f?.params.mix ?? 1, FMT.mix)}
      </div>
      <p class="small muted ap-note">Fast retune = hard, robotic tune; slow = natural. Humanize lets long notes keep their vibrato. Styles apply instantly — Undo brings back your previous effects.</p>`;
  };

  const center = () => box.querySelectorAll('.ap-row .on').forEach(el => { const row = el.parentElement; row.scrollLeft = el.offsetLeft - row.clientWidth / 2 + el.clientWidth / 2; });
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset, t = track(trackId); if (!t) return;
    if (d.apon !== undefined) { const f = apFx(t); if (!f) ensureAutoPitch(t); else commit(f.enabled ? 'AutoPitch off' : 'AutoPitch on', () => { f.enabled = !f.enabled; }); render(); return; }
    if (d.apkey !== undefined) { keyOpen = !keyOpen; render(); center(); return; }
    if (d.apnote !== undefined || d.apscale !== undefined) {
      const f = ensureAutoPitch(t), key = d.apnote !== undefined ? +d.apnote : Number(f.params.key), scale = d.apscale || f.params.scale;
      commit('AutoPitch key', () => setTrackKey(t, key, scale)); render(); center(); return;
    }
    if (d.apdetect !== undefined) {
      const msg = $('[data-apdmsg]', box); b.disabled = true; if (msg) msg.textContent = 'Listening to this track…';
      try {
        const r = await autoDetectKey(t); ensureAutoPitch(t);
        commit('AutoDetect key', () => setTrackKey(t, r.key, r.scale)); render(); center();
        const m2 = $('[data-apdmsg]', box);
        const txt = r.source === 'detected' ? `Detected ${r.name}` : r.source === 'guess' ? `Best guess ${r.name} (low confidence — check it by ear)` : `Nothing recorded on this track yet — using the project key (${r.name})`;
        if (m2) m2.textContent = txt; toast(txt, 2200);
      } catch (err) { if (msg) msg.textContent = `Could not detect the key: ${err.message}`; b.disabled = false; }
      return;
    }
    if (d.apgroup) { group = d.apgroup; render(); return; }
    if (d.apstyle) {
      const st = findStyle(d.apstyle); if (!st) return;
      const prev = apFx(t), key = prev ? Number(prev.params.key) : app.project.key, scale = prev ? prev.params.scale : tunerScale(app.project.scale);
      const k = (t.style?.intensity ?? (prev ? prev.params.strength : app.settings.styleIntensity ?? 0.85));
      commit(`AutoPitch style ${st.name}`, () => { t.fx = styleChain(st, Math.max(0.01, k), app.project); setTrackKey(t, key, scale); t.style = { name: st.name, intensity: Math.max(0.01, k) }; t.fxPreset = ''; });
      render(); toast(`Style: ${st.name}`, 1200); return;
    }
  });

  box.addEventListener('input', e => {
    const el = e.target, t = track(trackId); if (!t) return;
    if (el.dataset.apk !== undefined) {
      const pct = clampPct(+el.value), k = pct / 100, f = apFx(t); if (!f) return;
      if (gesture !== 'apk') { snapshotForUndo('AutoPitch intensity'); gesture = 'apk'; }
      const st = t.style && findStyle(t.style.name);
      if (st) { const c = styleChain(st, k, app.project); if (c.length === t.fx.length && c.every((x, i) => x.type === t.fx[i].type)) { const keep = { key: f.params.key, scale: f.params.scale }; c.forEach((x, i) => { Object.assign(t.fx[i].params, x.params); t.fx[i].enabled = x.enabled || t.fx[i].type === 'autotune'; }); setTrackKey(t, Number(keep.key), keep.scale); t.style.intensity = k; } else { t.style = null; f.params.strength = k; } }
      else f.params.strength = k;
      if (f.params.strength < 0.01) f.params.strength = 0.01;
      const kn = el.closest('.vs-knob'), C = 2 * Math.PI * 44; $('.val', kn).style.strokeDasharray = `${C * 0.75 * k} ${C}`; $('.vs-needle', kn).style.transform = `rotate(${-135 + 270 * k}deg)`; $('[data-appct]', kn).textContent = pct + '%';
      changed({ render: false }); return;
    }
    if (el.dataset.app) {
      const k = el.dataset.app, f = apFx(t) || ensureAutoPitch(t);
      if (gesture !== 'ap' + k) { snapshotForUndo(`AutoPitch ${k}`); gesture = 'ap' + k; }
      f.params[k] = +el.value; const v = $(`[data-apv="${k}"]`, box); if (v) v.textContent = FMT[k](+el.value);
      changed({ render: false });
    }
  });
  box.addEventListener('change', () => { gesture = null; });
  render();
  return s;
}
