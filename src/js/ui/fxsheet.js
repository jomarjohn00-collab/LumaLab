// 1.7.0 track effects sheet: slides up over the timeline (the transport stays usable, so you can play while you tweak).
//   header: track selector + close · preset pack row ("N presets" + the applied preset) · effect slots in chain order + "+"
//   slot panel: on/off, slot number, move / remove, a live meter fed by AnalyserNodes on the real effect, preset + ducking
//   dropdowns and 2-3 big knobs; Pitch correction gets style tabs, a Strength knob, key + scale and a piano note picker.
// Everything edits the same project data as the full effects panel (Undo works), and every knob drives real DSP.
import { $, $$, esc, icon, toast, sheet, sheetStack, menu } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, FX_PRESETS, RACK_TYPES, TUNE_STYLES, STYLE_GROUPS, CHAIN_PRESETS, findStyle, styleChain, chainFromPreset, newFx, ADD_DEFAULTS, defaultParams } from '../model/effects-def.js';
import { NOTE_NAMES, SCALES, tunerScale, midiName } from '../dsp/scales.js';
import { fmt } from './fxfmt.js';
import { openFxPanel, openPicker } from './fxpanel.js';

/* ---------------- small helpers (exported for tests) ---------------- */
const S = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
export const FX_ICONS = {
  noise: S('<path d="M3 12h2l2-5 3 10 3-12 3 9 2-2h3"/><path d="M17 4l4 4M21 4l-4 4"/>'),
  deess: S('<path d="M15.5 6.5C14.6 5 13.4 4.5 12 4.5c-2.2 0-3.7 1.3-3.7 3 0 4 7.6 2.6 7.6 7.4 0 2-1.8 3.6-4.1 3.6-1.7 0-3.1-.7-4-2.2"/><path d="M4 20L20 4"/>'),
  chorus: S('<path d="M3 9c3-4 6 4 9 0s6 4 9 0"/><path d="M3 15c3-4 6 4 9 0s6 4 9 0"/>'),
  eq: S('<path d="M3 16c3 0 4-8 7-8s3 9 6 9 3-5 5-5"/><circle cx="10" cy="8" r="1.6"/><circle cx="16" cy="17" r="1.6"/>'),
  filter: S('<path d="M3 8h9c3 0 4 1 5 4l2 6"/><path d="M3 17h18" opacity=".35"/>'),
  balancer: S('<path d="M5 20V9M9 20V5M13 20v-8M17 20V7M21 20v-5"/>'),
  reverb: S('<path d="M4 20V6M8 20V9M12 20v-8M16 20v-5M20 20v-3"/>'),
  delay: S('<circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.2"/><path d="M21.5 12h.01"/>'),
  punch: S('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  tune: S('<path d="M9 18V5l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="15" r="3"/><path d="M3 3l3 3"/>'),
  generic: S('<path d="M4 20l6-16M14 8h6M14 8l6 8M20 8l-6 8"/><path d="M5 12h6"/>'),
  classic: S('<path d="M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.5 6.8 19.2l1-5.9L3.5 9.2l5.9-.8z"/>'),
  duet: S('<path d="M3 12c2-5 4 5 6 0s4 5 6 0 4 5 6 0"/><path d="M3 17c2-3 4 3 6 0" opacity=".5"/>'),
  choir: S('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  natural: S('<path d="M12 21c0-6 0-9 0-9"/><path d="M12 12c-5 0-7-3-7-7 4 0 7 2 7 7z"/><path d="M12 14c4 0 6-2 6-5-3 0-6 1.5-6 5z"/>'),
  thin: S('<path d="M12 3v18M8 7l4-4 4 4"/>'),
  sliders: S('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  left: S('<path d="M15 6l-6 6 6 6"/>'), right: S('<path d="M9 6l6 6-6 6"/>'), updown: S('<path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/>'),
};
// 1.7.8: every effect gets an icon from its family (reverb, delay, dynamics, EQ …) when it has none of its own
const CAT_ICON = { reverb: 'reverb', space: 'reverb', delay: 'delay', dynamics: 'punch', drive: 'punch', eq: 'eq', tone: 'filter', modulation: 'chorus', pitch: 'tune', vocal: 'deess', polish: 'balancer', creative: 'generic' };
export const fxIcon = type => FX_ICONS[EFFECTS[type]?.icon] || FX_ICONS[CAT_ICON[EFFECTS[type]?.category]] || FX_ICONS.generic;
/** knobs shown for an effect: the rack effects declare theirs; any other effect shows its first three continuous params */
export function knobsFor(type) {
  const d = EFFECTS[type]; if (!d) return [];
  if (d.knobs) return d.knobs;
  return Object.entries(d.params).filter(([k, p]) => !p.type && k !== 'mix').slice(0, 3).map(([k]) => k);
}
/** value shown under a knob */
export function knobText(type, k, v) {
  const p = EFFECTS[type]?.params[k]; if (!p) return '';
  if (type === 'sweepFilter' && k === 'cutoff') return Math.abs(v - 0.5) < 0.03 ? 'Open' : v < 0.5 ? `LP ${Math.round((0.5 - v) * 200)}` : `HP ${Math.round((v - 0.5) * 200)}`;
  if (p.knob && !p.unit) return String(Math.round(v * 100));
  return fmt(p, v);
}
/** scale notes lit on the piano (pitch classes 0-11) */
export function scaleNotes(key, scale) { const iv = SCALES[tunerScale(scale)] || SCALES.major; return iv.map(i => (Number(key) + i) % 12); }
const clamp01 = x => Math.max(0, Math.min(1, x));
const toNorm = (p, v) => (p.log ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min));
const fromNorm = (p, n) => { n = clamp01(n); let v = p.log ? p.min * Math.pow(p.max / p.min, n) : p.min + n * (p.max - p.min); const st = p.step || 0.01; v = Math.round(v / st) * st; return +Math.max(p.min, Math.min(p.max, v)).toFixed(6); };
const projectScale = () => (String(app.project?.scale || 'major').toLowerCase().includes('minor') || ['dorian', 'phrygian', 'blues', 'minorPentatonic'].includes(app.project?.scale) ? 'minor' : 'major');
const presetCount = () => STYLE_GROUPS.reduce((n, g) => n + g.styles.length, 0) + Object.keys(CHAIN_PRESETS).length;

/* ---------------- the sheet ---------------- */
let cur = null; // the open sheet (one at a time)
export const fxSheetOpen = () => !!cur;
export function closeFxSheet() { cur?.close(); }

export function openFxSheet(trackId, { slot } = {}) {
  if (!track(trackId)) return;
  if (cur) { cur.setTrack(trackId, slot); return cur; }
  const host = $('.studio .st-body') || document.body;
  const el = document.createElement('section');
  el.className = 'fxs glass'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Track effects');
  host.appendChild(el);
  let tid = trackId, sel = slot || null, shownSel = null, raf = 0, taps = null, lastFrame = 0, gesture = null, hist = [], pitchInst = null, detected = -1;

  const T = () => track(tid);
  const fxOf = () => T()?.fx || [];
  const selFx = () => fxOf().find(f => f.id === sel) || null;

  function render() {
    const t = T(); if (!t) return close();
    if (sel && !selFx()) sel = null;
    const fx = fxOf(), f = selFx(), chip = t.style?.name || (t.fxPreset ? t.fxPreset.replace(/^u:/, '') : '') || 'No preset';
    el.style.setProperty('--tc', t.color || '#a35bff');
    el.innerHTML = `
      <header class="fxs-head">
        <button class="fxs-track" data-tsel aria-label="Choose track"><i class="dot"></i><b>${esc(t.name)}</b>${FX_ICONS.updown}</button>
        <span class="spacer"></span>
        <button class="icon-btn sm" data-all title="All effect settings" aria-label="All effect settings">${FX_ICONS.sliders}</button>
        <button class="icon-btn sm" data-close aria-label="Close effects">${icon('x')}</button>
      </header>
      <div class="fxs-pack"><button class="fxs-count" data-presets>${presetCount()} presets</button><button class="fxs-chip ${chip === 'No preset' ? 'none' : ''}" data-presets title="Presets">${esc(chip)}</button></div>
      <div class="fxs-slots" role="list">${fx.map((x, i) => `<button class="fxs-slot ${x.id === sel ? 'on' : ''} ${x.enabled ? '' : 'off'}" role="listitem" data-slot="${x.id}" aria-label="${i + 1}. ${esc(EFFECTS[x.type]?.name || x.type)}${x.enabled ? '' : ' (off)'}"><span class="ic">${fxIcon(x.type)}</span><small>${esc(EFFECTS[x.type]?.name || (x.type === 'custom' ? x.custom?.name || 'Custom FX' : x.type))}</small></button>`).join('')}
        <button class="fxs-slot add" data-addfx aria-label="Add an effect"><span class="ic">${icon('plus')}</span><small>Add</small></button></div>
      <div class="fxs-body">${fx.length ? rackHtml(t, fx, f) : `<p class="muted fxs-hint">No effects on this track yet. Tap + to add one, or pick a preset.</p>`}</div>`;
    $('.fxs-slot.on', el)?.scrollIntoView({ block: 'nearest', inline: 'center' });
    // 1.7.8: the rack can be taller than the sheet; when a different effect opens, bring its card (and its controls) into view
    if (sel !== shownSel) { shownSel = sel; if (sel) $('.fxr-card.open', el)?.scrollIntoView({ block: 'nearest' }); }
    setupPitch();
  }

  /* 1.7.8 effect rack: one card per effect in chain order — live IN / OUT meters, Bypass, and expand for its controls */
  function rackHtml(t, fx, f) {
    return `<div class="fxr" role="list" aria-label="Effect rack">${fx.map((x, i) => {
      const nm = EFFECTS[x.type]?.name || (x.type === 'custom' ? x.custom?.name || 'Custom FX' : x.type), open = f && x.id === f.id;
      return `<div class="fxr-card ${open ? 'open' : ''} ${x.enabled ? '' : 'byp'}" role="listitem" data-card="${x.id}">
        <div class="fxr-head">
          <span class="fxr-ic">${fxIcon(x.type)}</span>
          <span class="fxr-nm"><b>${esc(nm)}</b><small>${i + 1} · ${x.enabled ? esc(EFFECTS[x.type]?.tag || 'Effect') : 'Bypassed'}</small></span>
          <span class="fxr-meters" aria-hidden="true"><span class="fxr-m"><i data-min="${x.id}"></i></span><span class="fxr-m out"><i data-mout="${x.id}"></i></span><small>IN</small><small>OUT</small></span>
          <button class="fxr-byp ${x.enabled ? '' : 'on'}" data-byp="${x.id}" aria-pressed="${!x.enabled}" aria-label="Bypass ${esc(nm)}" title="Bypass">${icon('power')}</button>
          <button class="fxr-exp" data-slot="${x.id}" aria-expanded="${!!open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(nm)}">${icon(open ? 'chevUp' : 'chevDown')}</button>
        </div>
        ${open ? panelHtml(t, x, i) : ''}</div>`;
    }).join('')}</div>`;
  }

  function knobHtml(f, k, big = false) {
    const p = EFFECTS[f.type].params[k], v = f.params[k] ?? p.def, n = clamp01(toNorm(p, v));
    const C = 2 * Math.PI * 40, arc = C * 0.75;
    return `<div class="fxs-knob ${big ? 'big' : ''}" data-knob="${k}">
      <div class="dial" data-dial="${k}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="40" style="stroke-dasharray:${arc} ${C}"/><circle class="val" cx="50" cy="50" r="40" style="stroke-dasharray:${arc * n} ${C}"/></svg>
        <i class="cap"><i class="needle" style="transform:rotate(${-135 + 270 * n}deg)"></i></i></div>
      <input class="fxs-range" type="range" min="0" max="1000" step="1" value="${Math.round(n * 1000)}" data-k="${k}" aria-label="${esc(p.label)}">
      <b class="lab">${esc(p.label)}</b><span class="v" data-kv="${k}">${esc(knobText(f.type, k, v))}</span></div>`;
  }

  function panelHtml(t, f, i) {
    const d = EFFECTS[f.type];
    if (!d) return `<div class="fxs-panel"><p class="muted">${esc(f.type === 'custom' ? 'Custom FX' : f.type)} — edit it in All settings.</p><button class="btn sm" data-all>${FX_ICONS.sliders} All settings</button></div>`;
    const presets = Object.keys(FX_PRESETS[f.type] || {});
    const head = `<div class="fxs-phead">
        <label class="switch sm" title="On / off"><input type="checkbox" data-en ${f.enabled ? 'checked' : ''} aria-label="${esc(d.name)} on"><span></span></label>
        <b class="nm">${esc(d.name)}</b><span class="spacer"></span><span class="num" title="Position in the chain">${i + 1}</span>
        <button class="icon-btn sm" data-move="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move earlier">${FX_ICONS.left}</button>
        <button class="icon-btn sm" data-move="1" ${i === fxOf().length - 1 ? 'disabled' : ''} aria-label="Move later">${FX_ICONS.right}</button>
        <button class="icon-btn sm" data-rm aria-label="Remove effect">${icon('x')}</button></div>`;
    const presetSel = `<select class="field fxs-sel" data-fxpreset aria-label="Effect preset"><option value="">Custom</option>${presets.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select>`;
    const others = app.project.tracks.filter(x => x.id !== t.id);
    const duckSel = `<select class="field fxs-sel" data-duck aria-label="Ducking"><option value="">Not ducked</option>${others.map(x => `<option value="${esc(x.id)}" ${t.duck?.source === x.id ? 'selected' : ''}>Duck under ${esc(x.name)}</option>`).join('')}</select>`;
    const duckAmt = t.duck?.source ? `<label class="fxs-duckamt"><span>Duck depth</span><input type="range" min="0" max="100" step="1" value="${Math.round((t.duck.amount ?? 0.6) * 100)}" data-duckamt aria-label="Duck depth"><b>${Math.round((t.duck.amount ?? 0.6) * 100)}</b></label>` : '';
    if (f.type === 'tunePro') {
      const lit = new Set(scaleNotes(f.params.key, f.params.scale)), key = Number(f.params.key);
      const piano = `<div class="fxs-piano" role="group" aria-label="Key">
        <div class="blacks">${[1, 3, -1, 6, 8, 10].map(n => n < 0 ? '<span class="gap"></span>' : `<button class="pk black ${lit.has(n) ? 'lit' : ''} ${n === key ? 'root' : ''}" data-pkey="${n}" aria-label="${NOTE_NAMES[n]}">${NOTE_NAMES[n]}</button>`).join('')}</div>
        <div class="whites">${[0, 2, 4, 5, 7, 9, 11].map(n => `<button class="pk white ${lit.has(n) ? 'lit' : ''} ${n === key ? 'root' : ''}" data-pkey="${n}" aria-label="${NOTE_NAMES[n]}">${NOTE_NAMES[n]}</button>`).join('')}</div></div>`;
      return `<div class="fxs-panel tune">${head}
        <div class="fxs-styles" role="tablist">${TUNE_STYLES.map(([v, l]) => `<button class="fxs-style ${f.params.style === v ? 'on' : ''}" role="tab" aria-selected="${f.params.style === v}" data-tstyle="${v}">${FX_ICONS[v]}<small>${l}</small></button>`).join('')}</div>
        <div class="fxs-knobs one">${knobHtml(f, 'strength', true)}</div>
        <div class="fxs-row"><select class="field fxs-sel" data-tkey aria-label="Key">${NOTE_NAMES.map((n, j) => `<option value="${j}" ${j === key ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <select class="field fxs-sel" data-tscale aria-label="Scale">${[['major', 'Major'], ['minor', 'Minor']].map(([v, l]) => `<option value="${v}" ${f.params.scale === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        ${piano}
        <div class="fxs-pitch small mono" data-pitchread>Sing or play the track to see the detected note</div>
        <div class="fxs-row">${presetSel}${duckSel}</div>${duckAmt}
        <button class="btn ghost sm fxs-more" data-all>${FX_ICONS.sliders} More settings</button></div>`;
    }
    const ks = knobsFor(f.type);
    return `<div class="fxs-panel">${head}
      <div class="fxs-vis" data-vis="${d.visual || 'spectrum'}"><canvas></canvas><span class="db mono" data-db>—</span><small class="unit">${d.visual === 'gr' ? 'dB' : 'dBFS'}</small></div>
      <div class="fxs-row">${presetSel}${duckSel}</div>${duckAmt}
      <div class="fxs-knobs n${ks.length}">${ks.map(k => knobHtml(f, k)).join('')}</div>
      ${d.rack ? '' : `<button class="btn ghost sm fxs-more" data-all>${FX_ICONS.sliders} More settings</button>`}</div>`;
  }

  /* ---- editing ---- */
  const touched = t => { t.fxPreset = ''; t.style = null; };
  function setParam(k, v, live = true) {
    const t = T(), f = selFx(); if (!f) return;
    const g = f.id + k; if (gesture !== g) { snapshotForUndo(`${EFFECTS[f.type].name} ${EFFECTS[f.type].params[k].label}`); gesture = g; }
    f.params[k] = v; touched(t);
    const p = EFFECTS[f.type].params[k], n = clamp01(toNorm(p, v)), kn = $(`[data-knob="${k}"]`, el);
    if (kn) {
      const C = 2 * Math.PI * 40; $('.val', kn).style.strokeDasharray = `${C * 0.75 * n} ${C}`; $('.needle', kn).style.transform = `rotate(${-135 + 270 * n}deg)`;
      $('[data-kv]', kn).textContent = knobText(f.type, k, v); const r = $('.fxs-range', kn); if (r && +r.value !== Math.round(n * 1000)) r.value = Math.round(n * 1000);
    }
    const ps = $('[data-fxpreset]', el); if (ps) ps.value = '';
    const ch = $('.fxs-chip', el); if (ch) { ch.textContent = 'No preset'; ch.classList.add('none'); }
    if (live) changed({ render: false });
  }
  const endGesture = () => { gesture = null; };

  // knob drag: up / right = more, 220 px = the whole range; double-tap = default
  let drag = null, lastTap = { k: '', t: 0 };
  el.addEventListener('pointerdown', e => {
    const dial = e.target.closest('[data-dial]'); if (!dial) return;
    const f = selFx(); if (!f) return;
    const k = dial.dataset.dial, p = EFFECTS[f.type].params[k];
    const now = performance.now();
    if (lastTap.k === k && now - lastTap.t < 320) { setParam(k, p.def); endGesture(); lastTap = { k: '', t: 0 }; return; }
    lastTap = { k, t: now };
    drag = { k, p, x: e.clientX, y: e.clientY, n0: clamp01(toNorm(p, f.params[k] ?? p.def)), id: e.pointerId };
    dial.setPointerCapture?.(e.pointerId); dial.classList.add('active'); e.preventDefault();
  });
  el.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const n = drag.n0 + ((e.clientX - drag.x) - (e.clientY - drag.y)) / 220;
    setParam(drag.k, fromNorm(drag.p, n));
  });
  const up = e => { if (!drag || (e && e.pointerId !== drag.id)) return; $(`[data-dial="${drag.k}"]`, el)?.classList.remove('active'); drag = null; endGesture(); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);

  el.addEventListener('input', e => {
    const x = e.target;
    if (x.classList.contains('fxs-range')) { const f = selFx(); if (!f) return; setParam(x.dataset.k, fromNorm(EFFECTS[f.type].params[x.dataset.k], +x.value / 1000)); return; }
    if (x.dataset.duckamt !== undefined) {
      const t = T(); if (gesture !== 'duck') { snapshotForUndo('Duck depth'); gesture = 'duck'; }
      t.duck = { ...(t.duck || {}), amount: +x.value / 100 }; x.nextElementSibling.textContent = x.value; changed({ render: false });
    }
  });
  el.addEventListener('change', e => {
    const x = e.target, t = T(), f = selFx(); endGesture();
    if (x.classList.contains('fxs-range')) return;
    if (x.dataset.en !== undefined && f) { commit(x.checked ? 'Effect on' : 'Effect off', () => { f.enabled = x.checked; touched(t); }); return; }
    if (x.dataset.fxpreset !== undefined && f && x.value) {
      const pr = FX_PRESETS[f.type]?.[x.value]; if (!pr) return;
      commit(`${EFFECTS[f.type].name}: ${x.value}`, () => { const keep = f.type === 'tunePro' ? { key: f.params.key, scale: f.params.scale } : {}; Object.assign(f.params, defaultParams(f.type), pr, keep); touched(t); });
      toast(`${EFFECTS[f.type].name}: ${x.value}`); return;
    }
    if (x.dataset.duck !== undefined) {
      const src = x.value;
      if (src && track(src)?.duck?.source === t.id) { toast(`${track(src).name} is already ducked under this track`); x.value = t.duck?.source || ''; return; }
      commit(src ? 'Duck track' : 'Stop ducking', () => { t.duck = src ? { source: src, amount: t.duck?.amount ?? 0.6 } : null; });
      toast(src ? `${t.name} now ducks whenever ${track(src).name} plays` : 'Ducking off'); return;
    }
    if (x.dataset.tkey !== undefined && f) { commit('Pitch correction key', () => { f.params.key = Number(x.value); touched(t); }); return; }
    if (x.dataset.tscale !== undefined && f) { commit('Pitch correction scale', () => { f.params.scale = x.value; touched(t); }); }
  });
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !el.contains(b)) return;
    const d = b.dataset, t = T(), f = selFx();
    if (d.close !== undefined) return close();
    if (d.all !== undefined) { const id = tid; close(); return openFxPanel(id); }
    if (d.slot) { sel = sel === d.slot ? null : d.slot; hist = []; untap(); render(); return; }
    if (d.byp) { const x = fxOf().find(q => q.id === d.byp); if (!x) return; commit(x.enabled ? 'Bypass effect' : 'Effect on', () => { x.enabled = !x.enabled; touched(t); }); return; }
    if (d.addfx !== undefined) return addSheet();
    if (d.presets !== undefined) return presetSheet();
    if (d.tsel !== undefined) return menu(b, app.project.tracks.map(x => ({ label: `${x.name}${x.fx.filter(q => q.enabled).length ? ` · FX ${x.fx.filter(q => q.enabled).length}` : ''}`, icon: x.id === tid ? 'check' : '', action: () => setTrack(x.id) })));
    if (d.move && f) { const i = fxOf().indexOf(f), j = i + Number(d.move); if (j < 0 || j >= fxOf().length) return; commit('Reorder effects', () => { const [x] = t.fx.splice(i, 1); t.fx.splice(j, 0, x); touched(t); }); return; }
    if (d.rm !== undefined && f) { const name = EFFECTS[f.type]?.name || 'Effect'; commit('Remove effect', () => { t.fx = t.fx.filter(x => x.id !== f.id); touched(t); }); sel = null; toast(`${name} removed — Undo brings it back`); render(); return; }
    if (d.tstyle && f) { commit(`Pitch correction: ${d.tstyle}`, () => { f.params.style = d.tstyle; touched(t); }); return; }
    if (d.pkey !== undefined && f) { commit('Pitch correction key', () => { f.params.key = Number(d.pkey); touched(t); }); }
  });

  function addFx(type) {
    const t = T(); if (!t) return;
    const extra = type === 'tunePro' ? { key: app.project.key ?? 0, scale: projectScale() } : EFFECTS[type]?.params.key && EFFECTS[type]?.params.scale ? { key: app.project.key ?? 0, scale: tunerScale(app.project.scale) } : {};
    const f = newFx(type, { ...(ADD_DEFAULTS[type] || {}), ...extra });
    commit(`Add ${EFFECTS[type]?.name || type}`, () => { t.fx.push(f); touched(t); });
    sel = f.id; hist = []; render(); app.saveSettings({ recentFx: [type, ...(app.settings.recentFx || []).filter(x => x !== type)].slice(0, 12) });
  }
  function addSheet() {
    const s = sheet(`<div class="fxs-add">${RACK_TYPES.map(k => `<button class="fxs-addtile" data-type="${k}">${fxIcon(k)}<b>${esc(EFFECTS[k].name)}</b><small>${esc(EFFECTS[k].tag)}</small></button>`).join('')}
      <button class="fxs-addtile more" data-more>${FX_ICONS.generic}<b>All effects…</b><small>${Object.keys(EFFECTS).length} in the library</small></button></div>`, { title: 'Add an effect', cls: 'fxs-addsheet' });
    s.body.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.type) { s.close(); addFx(b.dataset.type); return; }
      if (b.dataset.more !== undefined) { s.close(); openPicker(tid, f => { if (f) sel = f.id; render(); }); }
    };
  }
  function presetSheet() {
    const t = T();
    const s = sheet(`<div class="fxs-presets">${STYLE_GROUPS.map(g => `<section><h3>${esc(g.name)}</h3><div class="chips">${g.styles.map(x => `<button class="chip ${t.style?.name === x.name ? 'on' : ''}" data-style="${esc(x.name)}" title="${esc(x.desc)}">${esc(x.name)}</button>`).join('')}</div></section>`).join('')}
      <section><h3>Chains</h3><div class="chips">${Object.keys(CHAIN_PRESETS).map(n => `<button class="chip ${t.fxPreset === n ? 'on' : ''}" data-chain="${esc(n)}">${esc(n)}</button>`).join('')}</div></section>
      <section><div class="chips"><button class="chip ghost" data-clear>Clear all effects</button></div></section></div>`, { title: `${presetCount()} presets`, cls: 'fxs-presetsheet' });
    s.body.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.style) { const st = findStyle(b.dataset.style), k = t.style?.intensity ?? app.settings.styleIntensity ?? 0.7; commit(`Style ${st.name}`, () => { t.fx = styleChain(st, k, app.project); t.style = { name: st.name, intensity: k }; t.fxPreset = ''; }); toast(`Preset: ${st.name}`); }
      else if (b.dataset.chain) { const n = b.dataset.chain; commit(`Preset ${n}`, () => { t.style = null; t.fx = chainFromPreset(n); t.fxPreset = n; t.fx.forEach(f => { if (EFFECTS[f.type]?.params.key && EFFECTS[f.type]?.params.scale) { f.params.key = app.project.key; f.params.scale = f.type === 'tunePro' ? projectScale() : tunerScale(app.project.scale); } }); }); toast(`Preset: ${n}`); }
      else if (b.dataset.clear !== undefined) { commit('Clear effects', () => { t.fx = []; t.style = null; t.fxPreset = ''; }); }
      else return;
      sel = null; s.close(); render();
    };
  }

  /* ---- live meters (only the open slot is measured; ~30 fps; nothing runs while the sheet is closed) ---- */
  function instFor(f) {
    const strip = engine.graph?.strip(tid);
    const outer = strip?.chain?.instances.find(x => x.id === f.id); if (!outer) return null;
    return { outer, inner: outer.inner || outer };
  }
  function untap() { if (!taps) return; try { taps.outer.input.disconnect(taps.anIn); } catch { /* */ } try { taps.outer.output.disconnect(taps.anOut); } catch { /* */ } taps = null; }
  function tap(x) {
    untap(); const ctx = engine.ctx; if (!ctx || !x) return;
    const anIn = ctx.createAnalyser(), anOut = ctx.createAnalyser(); anIn.fftSize = anOut.fftSize = 1024; anOut.smoothingTimeConstant = 0.72;
    try { x.outer.input.connect(anIn); x.outer.output.connect(anOut); } catch { return; }
    taps = { ...x, anIn, anOut, freq: new Uint8Array(anOut.frequencyBinCount), tIn: new Float32Array(1024), tOut: new Float32Array(1024) };
  }
  const rms = (an, buf) => { an.getFloatTimeDomainData(buf); let e = 0; for (let i = 0; i < buf.length; i++) e += buf[i] * buf[i]; return Math.sqrt(e / buf.length); };
  /* 1.7.8 rack meters: two small analysers per running effect (input and output), only while the sheet is open */
  const rack = new Map();
  function unrack() { for (const r of rack.values()) { try { r.outer.input.disconnect(r.anIn); } catch { /* */ } try { r.outer.output.disconnect(r.anOut); } catch { /* */ } } rack.clear(); }
  function rackFrame() {
    const ctx = engine.ctx; if (!ctx) return;
    const live = new Set();
    for (const f of fxOf()) {
      const mi = $(`[data-min="${f.id}"]`, el), mo = $(`[data-mout="${f.id}"]`, el); if (!mi || !mo) continue;
      const x = f.enabled ? instFor(f) : null;
      if (!x) { mi.style.transform = mo.style.transform = 'scaleX(0)'; continue; }
      let r = rack.get(f.id);
      if (!r || r.outer !== x.outer) {
        if (r) { try { r.outer.input.disconnect(r.anIn); r.outer.output.disconnect(r.anOut); } catch { /* */ } }
        const anIn = ctx.createAnalyser(), anOut = ctx.createAnalyser(); anIn.fftSize = anOut.fftSize = 512;
        try { x.outer.input.connect(anIn); x.outer.output.connect(anOut); } catch { continue; }
        r = { outer: x.outer, anIn, anOut, buf: new Float32Array(512), vi: 0, vo: 0 }; rack.set(f.id, r);
      }
      live.add(f.id);
      const lvl = an => { an.getFloatTimeDomainData(r.buf); let p = 0; for (let i = 0; i < r.buf.length; i++) { const a = Math.abs(r.buf[i]); if (a > p) p = a; } return p > 1e-5 ? Math.max(0, Math.min(1, (20 * Math.log10(p) + 60) / 60)) : 0; };
      const i = lvl(r.anIn), o = lvl(r.anOut); r.vi = Math.max(i, r.vi * 0.86); r.vo = Math.max(o, r.vo * 0.86);
      mi.style.transform = `scaleX(${r.vi.toFixed(3)})`; mo.style.transform = `scaleX(${r.vo.toFixed(3)})`;
      mo.parentElement.classList.toggle('hot', r.vo > 0.97);
    }
    for (const [id, r] of rack) if (!live.has(id)) { try { r.outer.input.disconnect(r.anIn); r.outer.output.disconnect(r.anOut); } catch { /* */ } rack.delete(id); }
  }
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!el.isConnected) { close(); return; }
    if (now - lastFrame < 33) return; lastFrame = now;
    rackFrame();
    const f = selFx(), vis = $('.fxs-vis', el); if (!f || !vis) { untap(); return; }
    const x = f.enabled ? instFor(f) : null;
    if (!x) { untap(); } else if (!taps || taps.outer !== x.outer) tap(x);
    const cv = $('canvas', vis), W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const col = getComputedStyle(el).getPropertyValue('--tc').trim() || '#a35bff', dbEl = $('[data-db]', vis);
    const mode = vis.dataset.vis;
    if (mode === 'gr') {
      let gr = 0, live = false;
      if (taps) {
        const i = rms(taps.anIn, taps.tIn), o = rms(taps.anOut, taps.tOut);
        if (typeof taps.inner.reduction === 'function') { gr = taps.inner.reduction(); live = i > 1e-4; }
        else if (i > 1e-3) { gr = 20 * Math.log10((o + 1e-9) / i); live = true; }
      }
      hist.push(live ? Math.max(-24, Math.min(12, gr)) : 0); if (hist.length > 60) hist.shift();
      const bw = W / 60;
      g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, H / 3, W, 1);
      hist.forEach((v, j) => { const h0 = Math.abs(v) / 24 * (H * 0.9); g.fillStyle = col; g.globalAlpha = 0.35 + 0.65 * (j / hist.length); if (v < 0) g.fillRect(j * bw + 1, 0, bw - 2, h0); else g.fillRect(j * bw + 1, H / 3 - h0, bw - 2, h0); });
      g.globalAlpha = 1; if (dbEl) dbEl.textContent = live ? (gr > 0 ? '+' : '') + gr.toFixed(1) : '0.0';
    } else {
      const N = 30; let level = -Infinity;
      if (taps) {
        taps.anOut.getByteFrequencyData(taps.freq);
        const bins = taps.freq.length, ny = engine.ctx.sampleRate / 2, bw = W / N;
        for (let j = 0; j < N; j++) {
          const f0 = 50 * Math.pow(16000 / 50, j / N), f1 = 50 * Math.pow(16000 / 50, (j + 1) / N);
          const a = Math.max(1, Math.floor(f0 / ny * bins)), b = Math.max(a + 1, Math.ceil(f1 / ny * bins)); let m = 0;
          for (let q = a; q < b && q < bins; q++) m = Math.max(m, taps.freq[q]);
          const h0 = Math.max(2, (m / 255) * H * 0.95); g.fillStyle = col; g.globalAlpha = 0.45 + 0.55 * (m / 255); g.fillRect(j * bw + 1, H - h0, bw - 2, h0);
        }
        g.globalAlpha = 1; const o = rms(taps.anOut, taps.tOut); level = o > 1e-5 ? 20 * Math.log10(o) : -Infinity;
      } else { g.fillStyle = 'rgba(255,255,255,.1)'; for (let j = 0; j < N; j++) g.fillRect(j * W / N + 1, H - 2, W / N - 2, 2); }
      if (dbEl) dbEl.textContent = Number.isFinite(level) ? level.toFixed(1) : '—';
    }
  }
  function setupPitch() {
    if (pitchInst) { pitchInst.onPitch = null; pitchInst = null; }
    const f = selFx(); if (!f || f.type !== 'tunePro' || !f.enabled) return;
    const x = instFor(f); if (!x) return;
    pitchInst = x.inner; detected = -1;
    pitchInst.onPitch = dd => {
      const rd = $('[data-pitchread]', el); if (!rd) return;
      if (!(dd.freq > 0)) { rd.textContent = 'Sing or play the track to see the detected note'; $$('.pk.now', el).forEach(k => k.classList.remove('now')); return; }
      const m = 69 + 12 * Math.log2(dd.freq / 440), pc = ((Math.round(dd.target >= 0 ? dd.target : m) % 12) + 12) % 12;
      rd.textContent = `${midiName(m)} → ${dd.target >= 0 ? midiName(dd.target) : '—'} (${dd.shift >= 0 ? '+' : ''}${Math.round(dd.shift * 100)} ct)`;
      if (pc !== detected) { detected = pc; $$('.pk', el).forEach(k => k.classList.toggle('now', +k.dataset.pkey === pc)); }
    };
  }
  const onChange = () => { if (!drag) render(); };
  app.addEventListener('change', onChange);

  // 1.7.8: while the rack is open its track plays through the live chain (Smooth FX pre-render paused for it) so every meter reads real audio
  const hold = id => { engine.liveHold = new Set(id ? [id] : []); engine.sync(); };
  function setTrack(id, slot) { tid = id; sel = slot || null; hist = []; untap(); unrack(); hold(id); render(); }
  function close() {
    if (!cur) return; cur = null;
    cancelAnimationFrame(raf); untap(); unrack(); hold(null); if (pitchInst) pitchInst.onPitch = null;
    app.removeEventListener('change', onChange);
    el.classList.remove('open'); setTimeout(() => el.remove(), 230);
    const i = sheetStack.indexOf(api); if (i >= 0) sheetStack.splice(i, 1);
    document.body.classList.remove('fxs-on');
    app.emit('change');
  }
  const api = { el, body: el, close, setTrack, get trackId() { return tid; }, get selected() { return sel; } };
  cur = api; sheetStack.push(api);
  hold(tid);
  render();
  document.body.classList.add('fxs-on');
  requestAnimationFrame(() => el.classList.add('open'));
  raf = requestAnimationFrame(frame);
  return api;
}
