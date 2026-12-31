// Voice presets sheet (studio tool row → Auto Tune). 1.7.3: a vocal-preset picker, not a generic effect: on/off, key +
// scale picker with AutoDetect Key, a big "Pitch Correction Intensity" knob (1–100 %, Light → Heaviest), preset
// categories (Essentials · Hip Hop · Hyperpop · Sci-Fi from model/voice-presets.js, then the genre styles) where every
// preset is its own real chain (pitch correction character + tone / dynamics / colour / space) applied instantly
// (Undo restores the previous chain), live monitoring with headphones, and the advanced tuner controls.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, commit, changed, track, snapshotForUndo } from '../state.js';
import { engine } from '../audio/engine.js';
import { NOTE_NAMES, SCALE_LABELS, keyLabel, tunerScale } from '../dsp/scales.js';
import { detectKey } from '../dsp/analysis.js';
import { STYLE_GROUPS, findStyle, styleChain, newFx } from '../model/effects-def.js';
import { VOICE_GROUPS, findVoicePreset, voicePresetChain, presetTune, intensityLabel } from '../model/voice-presets.js';

const TUNED = ['autotune', 'pitchcorrect', 'harmony'];
/** styles that contain AutoPitch (the others live in +Fx → Vocal style) */
export const autoPitchGroups = () => STYLE_GROUPS.map(g => ({ ...g, styles: g.styles.filter(s => s.chain.some(([t]) => t === 'autotune')) })).filter(g => g.styles.length);
const VOICE_IDS = new Set(VOICE_GROUPS.map(g => g.id));
/** 1.7.3: the sheet's tabs — the voice presets first, then the genre styles that aren't covered by them */
export const voiceSheetGroups = () => [
  ...VOICE_GROUPS.map(g => ({ id: g.id, name: g.name, voice: true, styles: g.presets })),
  ...autoPitchGroups().filter(g => !VOICE_IDS.has(g.id)).map(g => ({ ...g, voice: false })),
];
const PRESET_ICON = { classic: 'tune', natural: 'feather', duet: 'users', harmony: 'stems', third: 'note', rap: 'mic', hard: 'hexagon', trap: 'wave', adlib: 'sparkle', punch: 'gauge', glitch: 'zoomIn', sugar: 'star', angel: 'heart', robot: 'ai', alien: 'globe', holo: 'eye' };

/** 1.8.3: every genre AutoPitch preset gets a real icon (it showed only its first letter before) */
const GENRE_ICON = [[/trap|drill|rap|hip.?hop|grime|bars/, 'mic'], [/choir|harmon|duet|stack|double|gospel/, 'users'], [/robot|sci|alien|future|cyber|vocoder|glitch/, 'ai'],
  [/r&b|rnb|soul|love|silk|smooth|neo/, 'heart'], [/pop|sugar|bright|hyper|k-?pop|star/, 'star'], [/rock|punk|metal|grit|hard|grunge|emo/, 'hexagon'],
  [/edm|electro|house|club|dance|techno|dubstep|trance/, 'waveBars'], [/lo-?fi|tape|vintage|retro|old/, 'feather'], [/reggae|latin|afro|world|dancehall|amapiano|opm/, 'globe'],
  [/country|folk|acoustic|indie|ballad|singer/, 'note'], [/jazz|blues|lounge/, 'pianoKeys'], [/angel|dream|ether|ambient|space|halo/, 'sparkle'], [/auto.?tune|tune|classic|t-?pain/, 'tune']];
export const genrePresetIcon = (name = '', desc = '') => { const t = `${name} ${desc}`.toLowerCase(); return (GENRE_ICON.find(([re]) => re.test(String(name).toLowerCase())) || GENRE_ICON.find(([re]) => re.test(t)) || [null, 'tune'])[1]; };

/** apply a voice preset to a track (keeps the track's key/scale); returns the new chain */
export function applyVoicePreset(t, preset, intensity, p = app.project) {
  const prev = apFx(t), key = prev ? Number(prev.params.key) : p.key, scale = prev ? prev.params.scale : tunerScale(p.scale);
  const k = Math.max(0.01, Math.min(1, intensity));
  t.fx = voicePresetChain(preset, k, { key, scale: preset.tune.scale ? 'major' : scale });
  if (!preset.tune.scale) setTrackKey(t, key, scale); else { const f = apFx(t); if (f) f.params.key = key; for (const x of t.fx) if (x.type === 'harmony') { x.params.key = key; x.params.scale = tunerScale(scale); } }
  t.voicePreset = { name: preset.name, intensity: k }; t.style = null; t.fxPreset = `Voice: ${preset.name}`;
  return t.fx;
}
/** move a voice preset's correction along the intensity knob (only the AutoPitch parameters change) */
export function setVoiceIntensity(t, k) {
  const vp = t.voicePreset && findVoicePreset(t.voicePreset.name), f = apFx(t); if (!vp || !f) return false;
  const q = presetTune(vp, k, { key: f.params.key, scale: f.params.scale });
  for (const key of ['strength', 'speed', 'flex']) f.params[key] = q[key];
  t.voicePreset.intensity = k; return true;
}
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
  const s = sheet('<div class="apsheet"></div>', { title: 'Voice presets', cls: 'ap-sheet', onClose: () => app.emit('change') });
  const box = $('.apsheet', s.body);
  const groups = voiceSheetGroups();
  const curName = t => t.voicePreset?.name || t.style?.name || '';
  let group = groups.find(g => g.styles.some(x => x.name === curName(t0)))?.id || groups[0].id, keyOpen = false, advOpen = false, gesture = null;

  const knobPct = t => { const f = apFx(t); if (!f) return 85; if (t.voicePreset && findVoicePreset(t.voicePreset.name)) return clampPct((t.voicePreset.intensity ?? 0.85) * 100); return clampPct(t.style && findStyle(t.style.name) ? (t.style.intensity ?? 0.85) * 100 : f.params.strength * 100); };
  const knob = (pct, on) => { const C = 2 * Math.PI * 44, arc = C * 0.75, k = pct / 100;
    return `<div class="vs-knob ap-knob ${on ? '' : 'idle'}" title="Pitch Correction Intensity"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="44" style="stroke-dasharray:${arc} ${C}"/><circle class="val" cx="50" cy="50" r="44" style="stroke-dasharray:${arc * k} ${C}"/></svg>
      <i class="vs-needle" style="transform:rotate(${-135 + 270 * k}deg)"></i>
      <input type="range" min="1" max="100" step="1" value="${pct}" data-apk aria-label="Pitch correction intensity" ${on ? '' : 'disabled'}>
      <span class="vs-pct" data-appct>${on ? pct + '%' : 'Off'}</span><small class="vs-lab muted" data-aplab>${on ? intensityLabel(k) : 'Intensity'}</small></div>`; };
  const slider = (k, label, min, max, step, val, fmt) => `<label class="ap-ctl"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-app="${k}" aria-label="${label}"><b class="mono" data-apv="${k}">${fmt(val)}</b></label>`;
  const FMT = { speed: v => (+v <= 0 ? 'Instant' : `${Math.round(v)} ms`), humanize: v => `${Math.round(v * 100)}%`, formant: v => `${+v > 0 ? '+' : ''}${(+v).toFixed(1)} st`, mix: v => `${Math.round(v * 100)}%`, flex: v => `${Math.round(v * 100)}%` };

  const render = () => {
    const t = track(trackId); if (!t) return s.close();
    const f = apFx(t), on = !!f?.enabled, key = f ? Number(f.params.key) : app.project.key, scale = f ? tunerScale(f.params.scale) : tunerScale(app.project.scale);
    const g = groups.find(x => x.id === group) || groups[0], cur = curName(t), sel = g.styles.find(x => x.name === cur);
    const mon = !!app.settings.monitoring;
    box.innerHTML = `
      <div class="ap-top">
        <button class="ap-switch ${on ? "on" : ""}" data-apon role="switch" aria-checked="${on}" aria-label="Auto Tune on/off"><i></i></button><b class="ap-state">${on ? 'On' : 'Off'}</b>
        <span class="spacer"></span>
        <button class="icon-btn sm ap-mon ${mon ? 'on' : ''}" data-apmon aria-pressed="${mon}" aria-label="Hear yourself (live monitoring)" title="Hear yourself through the preset — use headphones">${icon('headphones')}</button>
        <button class="chip ap-keypill ${keyOpen ? 'on' : ''}" data-apkey aria-expanded="${keyOpen}" aria-label="Key and scale">${esc(keyLabel(key, scale))} <span aria-hidden="true">${keyOpen ? '▴' : '▾'}</span></button>
      </div>
      ${mon ? `<p class="small ap-monhint">${icon('headphones')} Live monitoring is on — wear headphones so the speaker doesn't feed back into the mic.</p>` : ''}
      ${keyOpen ? `<div class="ap-keys glass" role="group" aria-label="Key and scale">
        <div class="ap-row" role="radiogroup" aria-label="Key">${NOTE_NAMES.map((n, i) => `<button class="ap-k ${i === key ? 'on' : ''}" data-apnote="${i}" role="radio" aria-checked="${i === key}">${n}</button>`).join('')}</div>
        <div class="ap-row" role="radiogroup" aria-label="Scale">${Object.entries(SCALE_LABELS).map(([k, l]) => `<button class="ap-k wide ${k === scale ? 'on' : ''}" data-apscale="${k}" role="radio" aria-checked="${k === scale}">${esc(l)}</button>`).join('')}</div>
        <button class="btn block" data-apdetect>${icon('sparkle')} AutoDetect Key</button><p class="small muted" data-apdmsg></p></div>` : ''}
      ${!cur || cur === 'Classic' ? knob(knobPct(t), on) : `<p class="ap-nocorr small muted">${icon('info')} No pitch correction on ${esc(cur)} — only <b>Classic</b> auto-tunes your voice. This preset is its EQ, compression, saturation, de-ess and space.</p>`}
      <div class="chips vs-groups ap-groups" role="tablist">${groups.map(x => `<button class="chip ${x.id === g.id ? 'on' : ''}" data-apgroup="${x.id}" role="tab" aria-selected="${x.id === g.id}">${esc(x.name)}</button>`).join('')}</div>
      <div class="vs-styles ap-styles" role="listbox" aria-label="Voice presets">${g.styles.map(x => `<button class="vs-btn ${x.name === cur ? 'on' : ''}" ${g.voice ? `data-apvoice="${esc(x.name)}"` : `data-apstyle="${esc(x.name)}"`} title="${esc(x.desc)}" role="option" aria-selected="${x.name === cur}"><span class="vs-ic">${icon(g.voice ? PRESET_ICON[x.icon] || 'tune' : genrePresetIcon(x.name, x.desc))}</span><small>${esc(x.name)}</small></button>`).join('')}</div>
      <p class="small muted ap-desc" data-apdesc>${sel ? esc(sel.desc) : 'Pick a preset — each one is its own pitch-correction style and vocal chain.'}</p>
      <button class="chip ap-adv ${advOpen ? 'on' : ''}" data-apadv aria-expanded="${advOpen}">${icon('sliders')} Fine-tune ${advOpen ? '▴' : '▾'}</button>
      ${advOpen ? `<div class="ap-ctls ${f ? '' : 'disabled'}">
        ${slider('speed', 'Retune speed', 0, 200, 1, f?.params.speed ?? 25, FMT.speed)}
        ${slider('flex', 'Flex Tune', 0, 1, 0.01, f?.params.flex ?? 0, FMT.flex)}
        ${slider('humanize', 'Humanize', 0, 1, 0.01, f?.params.humanize ?? 0, FMT.humanize)}
        ${slider('formant', 'Formant', -6, 6, 0.1, f?.params.formant ?? 0, FMT.formant)}
        ${slider('mix', 'Mix', 0, 1, 0.01, f?.params.mix ?? 1, FMT.mix)}
      </div>
      <p class="small muted ap-note">Fast retune = hard, robotic tune; slow = natural. Humanize lets long notes keep their vibrato. Presets apply instantly — Undo brings back your previous effects.</p>` : ''}`;
  };

  const center = () => box.querySelectorAll('.ap-row .on').forEach(el => { const row = el.parentElement; row.scrollLeft = el.offsetLeft - row.clientWidth / 2 + el.clientWidth / 2; });
  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset, t = track(trackId); if (!t) return;
    if (d.apon !== undefined) { const f = apFx(t); if (!f) ensureAutoPitch(t); else commit(f.enabled ? 'AutoPitch off' : 'AutoPitch on', () => { f.enabled = !f.enabled; }); render(); return; }
    if (d.apmon !== undefined) { const st = await import('./studio.js'); await st.setMonitoring(!app.settings.monitoring, { trackId }); render(); return; }
    if (d.apadv !== undefined) { advOpen = !advOpen; render(); return; }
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
    if (d.apvoice) {
      const vp = findVoicePreset(d.apvoice); if (!vp) return;
      const k = t.voicePreset?.intensity ?? t.style?.intensity ?? 0.85;
      commit(`Voice preset ${vp.name}`, () => applyVoicePreset(t, vp, k));
      render(); toast(`Voice preset: ${vp.name}`, 1200); return;
    }
    if (d.apstyle) {
      const st = findStyle(d.apstyle); if (!st) return;
      const prev = apFx(t), key = prev ? Number(prev.params.key) : app.project.key, scale = prev ? prev.params.scale : tunerScale(app.project.scale);
      const k = (t.style?.intensity ?? t.voicePreset?.intensity ?? (prev ? prev.params.strength : app.settings.styleIntensity ?? 0.85));
      commit(`AutoPitch style ${st.name}`, () => { t.fx = styleChain(st, Math.max(0.01, k), app.project); setTrackKey(t, key, scale); t.style = { name: st.name, intensity: Math.max(0.01, k) }; t.voicePreset = null; t.fxPreset = ''; });
      render(); toast(`Style: ${st.name}`, 1200); return;
    }
  });

  box.addEventListener('input', e => {
    const el = e.target, t = track(trackId); if (!t) return;
    if (el.dataset.apk !== undefined) {
      const pct = clampPct(+el.value), k = pct / 100, f = apFx(t); if (!f) return;
      if (gesture !== 'apk') { snapshotForUndo('AutoPitch intensity'); gesture = 'apk'; }
      const st = !t.voicePreset && t.style && findStyle(t.style.name);
      if (t.voicePreset && setVoiceIntensity(t, k)) { /* preset correction moved along its light → heavy range */ }
      else if (st) { const c = styleChain(st, k, app.project); if (c.length === t.fx.length && c.every((x, i) => x.type === t.fx[i].type)) { const keep = { key: f.params.key, scale: f.params.scale }; c.forEach((x, i) => { Object.assign(t.fx[i].params, x.params); t.fx[i].enabled = x.enabled || t.fx[i].type === 'autotune'; }); setTrackKey(t, Number(keep.key), keep.scale); t.style.intensity = k; } else { t.style = null; f.params.strength = k; } }
      else f.params.strength = k;
      if (f.params.strength < 0.01) f.params.strength = 0.01;
      const kn = el.closest('.vs-knob'), C = 2 * Math.PI * 44; $('.val', kn).style.strokeDasharray = `${C * 0.75 * k} ${C}`; $('.vs-needle', kn).style.transform = `rotate(${-135 + 270 * k}deg)`; $('[data-appct]', kn).textContent = pct + '%'; $('[data-aplab]', kn).textContent = intensityLabel(k);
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
