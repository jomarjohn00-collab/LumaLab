// 1.7.2 studio dock: the panel under the timeline with three tabs — Beat Maker (4-row step sequencer that writes a
// looping drum track), Instruments (virtual instruments → piano roll / keyboard) and Mixer (volume, mute, solo, FX).
import { $, $$, esc, icon, toast } from './dom.js';
import { app, commit, changed, snapshotForUndo, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { DRUM_VOICES, INSTRUMENTS, kitOut } from '../audio/instruments.js';
import { createTrack, addPatternClip, projectDuration, typeColor } from '../model/project.js';
import { secPerBar, emptyDrumPattern, defaultBeat } from '../dsp/music.js';
import { BEAT_ROWS, KITS, VIRTUAL_INSTRUMENTS, GM_PADS } from '../model/studio172.js';
export { BEAT_ROWS, KITS, VIRTUAL_INSTRUMENTS };

export const DOCK_TABS = [['beat', 'Beat Maker', 'grid'], ['inst', 'Instruments', 'pianoKeys'], ['mix', 'Mixer', 'sliders']];
export const dockTitle = id => (DOCK_TABS.find(t => t[0] === id) || [])[1] || '';
/** a colour for a new track of `type` that no other track in the project uses yet */
export const colorFor = (project, type) => typeColor(project, type);

const bm = { trackId: null, clipId: null, page: 0, bar: 0, midi: false, hint: true, kit: 'lumalab808' };
let ctx = null; // { root, refresh, repaintClip, openPianoRoll, openKeyboard, openDrumEditor, openFx }
export function initDock(c) { ctx = c; }

/** the drum track + its pattern clip the Beat Maker edits (made on first use: a 1-bar beat looping over the song) */
export function ensureBeat({ create = true, empty = false } = {}) {
  const p = app.project; if (!p) return null;
  let t = track(bm.trackId); if (!t || t.type !== 'drums') { const sel = track(app.selectedTrack); t = sel?.type === 'drums' ? sel : p.tracks.find(x => x.type === 'drums'); }
  let c = t && (p.clips.find(x => x.id === bm.clipId && x.trackId === t.id) || p.clips.find(x => x.trackId === t.id && x.kind === 'drums'));
  if ((!t || !c) && create) {
    commit('Beat Maker', pp => {
      if (!t) { t = createTrack(pp, 'drums', `Beat ${pp.tracks.length + 1}`); t.color = colorFor(pp, 'drums') || t.color; }
      c = addPatternClip(pp, t.id, 'drums', 0, empty || pp.clips.some(x => x.kind === 'drums') ? emptyDrumPattern(1) : defaultBeat());
      c.pattern.kit = bm.kit || c.pattern.kit;
      const bar = secPerBar(pp.bpm, pp.beatsPerBar, pp.beatUnit), len = c.duration;
      c.loopLen = len; c.duration = Math.max(len * 8, Math.ceil(Math.max(projectDuration(pp), bar * 8) / len) * len); // plays in sync over the whole song
      c.name = 'Pattern 1';
    });
  }
  if (!t || !c) return null;
  bm.trackId = t.id; bm.clipId = c.id;
  return { t, c };
}
const patternClips = t => app.project.clips.filter(x => x.trackId === t.id && x.kind === 'drums').sort((a, b) => a.start - b.start);

export function renderDockInto(el, dock) {
  if (!el) return;
  if (!dock || !app.project) { el.innerHTML = ''; return; }
  const tabs = `<div class="dk-tabs" role="tablist">${DOCK_TABS.map(([id, label, ic]) => `<button class="dk-tab ${id === dock ? 'on' : ''}" data-dtab="${id}" role="tab">${icon(ic)}<span>${label}</span></button>`).join('')}<span class="spacer"></span><button class="icon-btn sm dk-close" data-dock-close aria-label="Collapse panel">${icon('chevDown')}</button></div>`;
  el.innerHTML = tabs + `<div class="dk-body dk-${dock}">${dock === 'beat' ? beatHtml() : dock === 'inst' ? instHtml() : mixHtml()}</div>`;
  if (!el._bound) { bind(el); el._bound = true; }
}

/* ---------- Beat Maker ---------- */
function beatHtml() {
  const r = ensureBeat({ create: false });
  // 1.7.6: opening the Beat Maker never adds a track by itself — the empty grid is shown, and the drum track is created
  // on the first step you tap (or with "Start a beat", which loads a starter groove)
  if (!r) return `<div class="bm-ctl"><label class="dd"><select data-kit aria-label="Drum kit">${KITS.map(([k, n]) => `<option value="${k}" ${bm.kit === k ? 'selected' : ''}>${n}</option>`).join('')}</select>${icon('chevDown')}</label><span class="spacer"></span><button class="btn primary sm" data-bm-new>${icon('grid')} Start a beat</button></div>
    <div class="seq-grid bm-grid" style="--cols:8">${BEAT_ROWS.map(([id, name]) => `<button class="bm-name" data-hit="${id}">${name}</button>${Array.from({ length: 8 }, (_, k) => `<button class="cell" data-r="${id}" data-i="${k}" aria-label="${name} step ${k + 1}" aria-pressed="false"></button>`).join('')}`).join('')}</div>
    <div class="bm-foot"><span class="bm-hint">Tap a step to start a drum track</span></div>`;
  const { t, c } = r, pat = c.pattern, pats = patternClips(t), bars = pat.bars || 1;
  bm.bar = Math.min(bm.bar, bars - 1);
  const base = bm.bar * 16 + bm.page * 8;
  return `<div class="bm-ctl">
      <label class="dd"><select data-kit aria-label="Drum kit">${KITS.map(([k, n]) => `<option value="${k}" ${pat.kit === k ? 'selected' : ''}>${n}</option>`).join('')}</select>${icon('chevDown')}</label>
      <label class="dd"><select data-pat aria-label="Pattern">${pats.map((x, i) => `<option value="${x.id}" ${x.id === c.id ? 'selected' : ''}>${esc(x.name && /^Pattern/.test(x.name) ? x.name : `Pattern ${i + 1}`)}</option>`).join('')}<option value="+">+ New empty pattern</option><option value="dup">+ Copy of this pattern</option></select>${icon('chevDown')}</label>
      <button class="dchip ${bm.midi ? 'on' : ''}" data-bmidi title="Play the pads from a MIDI keyboard or pad controller (notes 36 / 38 / 42 / 39)"><i class="dot"></i>MIDI</button>
      ${bars > 1 ? `<button class="dchip" data-bbar title="Bar">Bar ${bm.bar + 1}/${bars}</button>` : ''}
      <span class="spacer"></span>
      <div class="pg" role="group" aria-label="Steps"><button class="${bm.page === 0 ? 'on' : ''}" data-pg="0">1-8</button><button class="${bm.page === 1 ? 'on' : ''}" data-pg="1">9-16</button></div>
    </div>
    <div class="seq-grid bm-grid" style="--cols:8">${BEAT_ROWS.map(([id, name]) => `<button class="bm-name" data-hit="${id}">${name}</button>${Array.from({ length: 8 }, (_, k) => { const i = base + k, v = pat.rows[id]?.[i] || 0; return `<button class="cell ${v === 2 ? 'acc' : v ? 'on' : ''}" data-r="${id}" data-i="${i}" aria-label="${name} step ${i + 1}" aria-pressed="${!!v}"></button>`; }).join('')}`).join('')}</div>
    <div class="bm-foot"><span class="bm-hint ${bm.hint ? '' : 'gone'}">Tap steps to edit your drum track</span><button class="link small" data-bmore>More sounds</button></div>`;
}

async function hit(id, vel = 0.85) {
  await engine.init(); await engine.resume();
  const t = track(bm.trackId), out = (t && engine.graph?.strip(t.id)?.input) || engine.graph?.master?.input || engine.ctx.destination;
  const kit = app.project?.clips.find(x => x.id === bm.clipId)?.pattern?.kit || bm.kit;
  DRUM_VOICES[id]?.(engine.ctx, kitOut(engine.ctx, out, kit), engine.ctx.currentTime + 0.005, vel, kit);
}
/** after a pattern edit: repaint the clip and, while playing, re-render + reschedule so the change is heard at once */
async function patternChanged(c) {
  changed({ render: false });
  ctx?.repaintClip?.(c.id);
  if (engine.playing) { try { await engine.prepare(app.project); engine._resync(); } catch (e) { console.warn(e); } }
}
function toggleStep(id, i, cellEl) {
  let r = ensureBeat({ create: false });
  if (!r) { if (app.readOnly) return toast('You cannot edit this project'); r = ensureBeat({ create: true, empty: true }); if (!r) return; app.selectedTrack = r.t.id; toggleStep(id, i, null); return ctx?.refresh?.(); }
  if (app.readOnly || !app.canEditTrack(r.t)) return toast('You cannot edit this track');
  const row = r.c.pattern.rows[id]; if (!row) return;
  snapshotForUndo('Edit beat');
  row[i] = row[i] ? 0 : 1;
  if (cellEl) { cellEl.className = `cell ${row[i] ? 'on' : ''}`; cellEl.setAttribute('aria-pressed', String(!!row[i])); }
  if (row[i]) hit(id, 0.8);
  if (bm.hint) { bm.hint = false; $('.bm-hint', ctx?.root)?.classList.add('gone'); }
  patternChanged(r.c);
}
/** the step under the playhead, for the moving highlight */
export function beatTick() {
  const el = $('.bm-grid', ctx?.root); if (!el) return;
  const c = app.project?.clips.find(x => x.id === bm.clipId); if (!c) return;
  let step = -1;
  if (engine.playing) {
    const pos = engine.position - c.start;
    if (pos >= 0 && pos < c.duration) { const L = c.loopLen || c.duration, st = 60 / app.project.bpm / 4; step = Math.floor((((pos + (c.offset || 0)) % L) + 1e-6) / st); }
  }
  if (el._step === step) return; el._step = step;
  $$('.cell.now', el).forEach(n => n.classList.remove('now'));
  if (step >= 0) $$(`.cell[data-i="${step}"]`, el).forEach(n => n.classList.add('now'));
}

/* ---------- MIDI pads ---------- */
let midiAcc = null;
async function setMidi(on) {
  bm.midi = on;
  if (!navigator.requestMIDIAccess) { bm.midi = false; return toast('MIDI is not supported by this browser / WebView'); }
  try {
    midiAcc = midiAcc || await navigator.requestMIDIAccess();
    const ins = [...midiAcc.inputs.values()];
    for (const i of ins) i.onmidimessage = !on ? null : m => {
      const [st, d1, d2] = m.data; if ((st & 0xf0) !== 0x90 || !d2) return;
      const id = GM_PADS[d1]; if (!id) return; hit(id, d2 / 127);
      const r = ensureBeat({ create: false }); if (!r || !engine.playing) return;
      const pos = engine.position - r.c.start, L = r.c.loopLen || r.c.duration, st16 = 60 / app.project.bpm / 4; if (pos < 0) return;
      const i2 = Math.round(((pos % L)) / st16) % (r.c.pattern.steps || 16); snapshotForUndo('Record beat'); r.c.pattern.rows[id][i2] = d2 > 110 ? 2 : 1; patternChanged(r.c);
    };
    toast(on ? (ins.length ? `MIDI pads on: ${ins.map(i => i.name).join(', ')} — play while the song runs to record` : 'MIDI on — connect a USB / Bluetooth MIDI controller') : 'MIDI off', 2400);
  } catch { bm.midi = false; toast('MIDI permission was not granted'); }
}

/* ---------- Instruments ---------- */
function instHtml() {
  const tracks = app.project.tracks.filter(t => t.type === 'synth' || t.type === 'bass');
  return `<div class="in-grid">${VIRTUAL_INSTRUMENTS.map(([id, name, type]) => `<button class="in-card" data-inst="${id}" data-ty="${type}"><span class="in-ic">${icon(type === 'bass' ? 'bass' : 'pianoKeys')}</span><b>${esc(name)}</b><small>${type === 'bass' ? 'Bass' : 'Keys'} · piano roll</small></button>`).join('')}</div>
    <div class="in-row"><button class="dchip" data-kbd>${icon('piano')}<span>Play keyboard</span></button><span class="small muted">${tracks.length ? `${tracks.length} instrument track${tracks.length > 1 ? 's' : ''}` : 'Pick a sound to write notes in the piano roll'}</span></div>`;
}
export function openInstrument(instId, { roll = true } = {}) {
  const def = VIRTUAL_INSTRUMENTS.find(v => v[0] === instId) || VIRTUAL_INSTRUMENTS[0], type = def[2];
  let t = track(app.selectedTrack);
  if (!t || t.type !== type) t = app.project.tracks.find(x => x.type === type && x.instrument === def[0]);
  let c = t && app.project.clips.find(x => x.trackId === t.id && x.kind === 'notes');
  commit(`Instrument ${def[1]}`, pp => {
    if (!t) { t = createTrack(pp, type, def[1]); t.color = colorFor(pp, type) || t.color; }
    t.instrument = def[0];
    if (!c) { const bar = secPerBar(pp.bpm, pp.beatsPerBar, pp.beatUnit); c = addPatternClip(pp, t.id, 'notes', Math.floor(engine.position / bar) * bar); }
    c.pattern.instrument = def[0];
  });
  app.selectedTrack = t.id; app.selectedClip = c.id;
  if (roll) ctx?.openPianoRoll?.(c.id, t);
  return { t, c };
}

/* ---------- Mixer ---------- */
const dbOf = v => (20 * Math.log10(Math.max(1e-4, v))).toFixed(1);
function mixHtml() {
  const p = app.project;
  const row = (t, i) => `<div class="mxd-row" data-track="${t.id}" style="--c:${t.color}"><span class="mxd-n">${i + 1}</span><span class="mxd-name">${esc(t.name)}</span>
      <button class="ts-b m ${t.mute ? 'on' : ''}" data-act="mute" aria-label="Mute">M</button><button class="ts-b s ${t.solo ? 'on' : ''}" data-act="solo" aria-label="Solo">S</button><button class="ts-b fx ${t.fx.some(f => f.enabled) ? 'has' : ''}" data-dfx="${t.id}" aria-label="Effects">FX</button>
      <input type="range" class="ll-range" min="0" max="1.5" step="0.01" value="${t.volume}" data-dvol="${t.id}" aria-label="${esc(t.name)} volume" style="--v:${(t.volume / 1.5) * 100}%"><span class="mxd-db mono">${dbOf(t.volume)}</span></div>`;
  return `<div class="mxd">${p.tracks.map(row).join('') || '<p class="muted small pad">No tracks yet — tap + to add one.</p>'}
    <div class="mxd-row master"><span class="mxd-n">M</span><span class="mxd-name">Master</span><span class="spacer"></span><input type="range" class="ll-range" min="0" max="1.5" step="0.01" value="${p.master.volume}" data-dmvol aria-label="Master volume" style="--v:${(p.master.volume / 1.5) * 100}%"><span class="mxd-db mono">${dbOf(p.master.volume)}</span></div></div>`;
}

/* ---------- events ---------- */
function bind(el) {
  let gesture = null;
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset;
    if (d.dtab) return ctx?.setDock?.(d.dtab);
    if (d.dockClose !== undefined) return ctx?.setDock?.(null);
    if (d.r) return toggleStep(d.r, +d.i, b);
    if (d.hit) return hit(d.hit, 0.9);
    if (d.pg !== undefined) { bm.page = +d.pg; return ctx?.renderDock?.(); }
    if (d.bbar !== undefined) { const c = app.project.clips.find(x => x.id === bm.clipId); bm.bar = c ? (bm.bar + 1) % (c.pattern.bars || 1) : 0; return ctx?.renderDock?.(); }
    if (d.bmNew !== undefined) { ensureBeat(); return ctx?.refresh?.(); }
    if (d.bmidi !== undefined) { await setMidi(!bm.midi); return ctx?.renderDock?.(); }
    if (d.bmore !== undefined) { const r = ensureBeat({ create: false }); if (r) ctx?.openDrumEditor?.(r.c.id); return; }
    if (d.inst) return openInstrument(d.inst);
    if (d.kbd !== undefined) return ctx?.openKeyboard?.();
    if (d.dfx) return ctx?.openFx?.(d.dfx);
  });
  el.addEventListener('change', e => {
    const s = e.target, d = s.dataset;
    if (d.pat !== undefined) {
      const r = ensureBeat({ create: false }); if (!r) return;
      if (s.value === '+' || s.value === 'dup') {
        if (app.readOnly || !app.canEditTrack(r.t)) { toast('You cannot edit this track'); return ctx?.renderDock?.(); }
        const pats = patternClips(r.t), last = pats[pats.length - 1], at = last ? last.start + last.duration : 0;
        const src = s.value === 'dup' ? structuredClone(r.c.pattern) : { ...emptyDrumPattern(1), kit: r.c.pattern.kit };
        const c = commit(s.value === 'dup' ? 'Copy pattern' : 'New pattern', pp => { const n = addPatternClip(pp, r.t.id, 'drums', at, src); n.name = `Pattern ${pats.length + 1}`; n.loopLen = n.duration; n.duration *= 4; return n; });
        bm.clipId = c.id; app.selectedClip = c.id; toast(`Pattern ${pats.length + 1} added after the last one`);
      } else { bm.clipId = s.value; app.selectedClip = s.value; }
      bm.page = 0; bm.bar = 0; return ctx?.refresh?.();
    }
    if (d.kit !== undefined) { bm.kit = s.value; const r = ensureBeat({ create: false }); if (r) { snapshotForUndo('Drum kit'); r.c.pattern.kit = s.value; patternChanged(r.c); } hit('kick', 0.9); setTimeout(() => hit('snare', 0.8), 260); }
    gesture = null;
  });
  el.addEventListener('input', e => {
    const s = e.target, d = s.dataset, p = app.project;
    if (d.dvol === undefined && d.dmvol === undefined) return;
    const key = d.dvol || 'm'; if (gesture !== key) { snapshotForUndo('Volume'); gesture = key; }
    if (d.dvol) { const t = track(d.dvol); if (t) t.volume = +s.value; } else p.master.volume = +s.value;
    s.style.setProperty('--v', (+s.value / 1.5) * 100 + '%'); if (s.nextElementSibling) s.nextElementSibling.textContent = dbOf(+s.value);
    changed({ render: false });
  });
}
