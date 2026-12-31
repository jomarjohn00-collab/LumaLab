// 1.7.9 Clip AI — the AI button on the clip pill opens a compact tool menu that pops out of the clip, like the
// reference: Voice Cleaner · Voice Changer · Harmonizer · Splitter · Audio-to-MIDI · Beat Match · Edit pitch ·
// Auto vocal chain · Ask AI. A row with › opens its options inside the same menu (‹ goes back). Every tool really
// runs on this device: audio tools render a NEW take for exactly the clip's region (the original recording is never
// written, one undo step), Audio-to-MIDI and Beat Match add tracks to the project. Also the shared "idea" helpers the
// AI chat uses (beat / chords / bass into the project).
import { $, esc, icon, toast } from './dom.js';
import { app, commit, track } from '../state.js';
import { createTrack, addPatternClip } from '../model/project.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { clipStats, autoCleanPlan } from '../dsp/clipops.js';
import { analyzeVoice } from '../dsp/analysis.js';
import { autoVocalChain } from '../model/autovocal.js';
import { beatIdea, chordIdea, bassIdea, notesToPattern, IDEA_GENRES, ideaGenre } from '../model/songstarter.js';
import { regionOf, processClip, processClipWith, normalizeClip, successBar } from './cliptools.js';

const isAudio = c => c?.kind === 'audio';
const keyName = (p = app.project) => `${NOTE_NAMES[p.key || 0]} ${p.scale === 'minor' ? 'Minor' : 'Major'}`;

/** the tools of the menu: [id, icon, label, has options] */
export const CLIP_AI_TOOLS = [
  ['cleaner', 'denoise', 'Voice Cleaner', true],
  ['changer', 'tune', 'Voice Changer', true],
  ['harmonizer', 'stems', 'Harmonizer', true],
  ['splitter', 'split', 'Splitter', true],
  ['midi', 'midi', 'Audio-to-MIDI', false],
  ['beatmatch', 'drums', 'Beat Match', true],
  ['pitch', 'piano', 'Edit pitch', false],
  ['chain', 'wand', 'Auto vocal chain', true],
  ['ask', 'sparkle', 'Ask AI', false],
];
/** Voice Changer voices: one effect each, rendered onto the clip */
export const VOICE_CHANGES = [
  ['deep', 'Deep', 'deepVoice', { pitch: -4, formant: -2, weight: 0.5, mix: 1 }],
  ['bright', 'Bright', 'brightVoice', { amount: 0.6, air: 0.6, mix: 1 }],
  ['chipmunk', 'Chipmunk', 'pitch', { semitones: 7, formant: 3 }],
  ['monster', 'Monster', 'pitch', { semitones: -7, formant: -3 }],
  ['robot', 'Robot', 'robot', { freq: 60, metal: 0.5, mix: 0.85 }],
  ['alien', 'Alien', 'alien', { pitch: 5, formant: -3, ring: 0.3, mix: 1 }],
  ['radio', 'Radio', 'radio', { drive: 0.35, noise: 0.08, mix: 1 }],
  ['phone', 'Telephone', 'telephone', { drive: 0.25, mix: 1 }],
];
/** Harmonizer: voices added around the clip, in the song key */
export const HARMONIES = [
  ['third', 'Third above', { thirdUp: 0.6 }],
  ['fifth', 'Fifth above', { fifthUp: 0.55 }],
  ['octave', 'Octave down', { octaveDown: 0.6 }],
  ['stack', 'Third + fifth', { thirdUp: 0.5, fifthUp: 0.4 }],
  ['choir', 'Choir', { thirdUp: 0.4, fifthUp: 0.35, octaveDown: 0.3, octaveUp: 0.15 }],
];

/* ------------------------------ offline render of an effect onto a clip ------------------------------ */
let fxMod = null;
/** run `fxList` over the channels offline: same length out, latency removed, peaks kept under −0.2 dBFS (no clipping) */
export async function renderFxOnChannels(chans, sr, fxList) {
  fxMod ??= await import('../audio/effects.js');
  const len = chans[0].length, pad = Math.round(sr * 0.25);
  const ctx = new OfflineAudioContext(2, len + pad, sr);
  await fxMod.ensureWorklets(ctx);
  const buf = ctx.createBuffer(chans.length, len, sr); chans.forEach((x, i) => buf.copyToChannel(x, i));
  const src = ctx.createBufferSource(); src.buffer = buf;
  const out = ctx.createGain(); out.connect(ctx.destination);
  const chain = fxMod.buildChain(ctx, fxList.map((f, i) => ({ id: `cai${i}`, enabled: true, ...f })), src, out);
  src.start(0);
  const r = await ctx.startRendering();
  const L = Math.min(pad, Math.max(0, Math.round((chain.latency || 0) * sr)));
  const res = [0, 1].map(ch => r.getChannelData(ch).slice(L, L + len));
  let peak = 0; for (const x of res) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (!(a < 8)) x[i] = 0; else if (a > peak) peak = a; } // NaN / runaway guard
  const lim = 0.977; if (peak > lim) { const g = lim / peak; for (const x of res) for (let i = 0; i < x.length; i++) x[i] *= g; }
  return res;
}
const renderFx = (c, fxList, label, suffix) => processClipWith(c, label, suffix, (chans, sr) => renderFxOnChannels(chans, sr, fxList));

/* ------------------------------ ideas into the project (also used by the AI chat) ------------------------------ */
const loopTo = (c, sec) => { const one = c.duration; if (sec > one + 0.01) { c.loopLen = one; c.duration = Math.ceil(sec / one) * one; } };
/** a beat in `genre` on a new Drums track at `at` (s); loops to cover `cover` seconds */
export function addBeatIdea(genre = 'trap', { at = 0, cover = 0 } = {}) {
  const g = ideaGenre(genre);
  const res = commit(`Beat idea · ${g.name}`, p => {
    const t = createTrack(p, 'drums', `${g.name} Beat`);
    const c = addPatternClip(p, t.id, 'drums', at, beatIdea(g.id)); c.name = `${g.name} beat`; c.userNamed = true;
    if (cover) loopTo(c, cover);
    app.selectedTrack = t.id; return { track: t, clip: c };
  });
  return res;
}
/** chords (Keys / Pad) + a bass line in the song key on two new tracks */
export function addChordIdea(genre = 'trap', { at = 0, cover = 0, bass = true } = {}) {
  const P = app.project, g = ideaGenre(genre), idea = chordIdea(P.key || 0, P.scale === 'minor' ? 'minor' : 'major', g.id);
  commit(`Chord idea · ${idea.names.join(' ')}`, p => {
    const t = createTrack(p, 'synth', 'Chords'); t.instrument = idea.pattern.instrument;
    const c = addPatternClip(p, t.id, 'notes', at, idea.pattern); c.name = idea.names.join(' – '); c.userNamed = true; if (cover) loopTo(c, cover);
    if (bass) { const b = createTrack(p, 'bass', 'Bass'); const bp = bassIdea(idea.chords, g.id); b.instrument = bp.instrument; const bc = addPatternClip(p, b.id, 'notes', at, bp); bc.name = 'Bass'; bc.userNamed = true; if (cover) loopTo(bc, cover); }
    app.selectedTrack = t.id;
  });
  return idea;
}

/* ------------------------------ tools ------------------------------ */
async function measure(c) {
  const { sr, chans } = await regionOf(c), st = clipStats(chans, sr), plan = autoCleanPlan(st), v = analyzeVoice(chans, sr);
  return { sr, chans, st, plan, v };
}
/** Audio-to-MIDI: the sung notes of the clip become a piano-roll clip on a new Keys track, under the clip */
export async function audioToMidi(c) {
  if (!isAudio(c)) return toast('Audio-to-MIDI works on audio clips');
  toast('Listening for notes…', 2500);
  const { sr, chans } = await regionOf(c);
  const { pitchAnalyzeOf } = await import('../audio/render.js');
  const an = await pitchAnalyzeOf(chans, sr);
  if (!an.notes?.length) return toast('No sung or played notes found in this clip');
  const pat = notesToPattern(an.notes, app.project.bpm, { instrument: 'keys' });
  commit('Audio-to-MIDI', p => {
    const t = createTrack(p, 'synth', `${(track(c.trackId)?.name || 'Clip')} MIDI`); t.instrument = 'keys';
    const nc = addPatternClip(p, t.id, 'notes', c.start, pat); nc.name = 'MIDI'; nc.userNamed = true;
    app.selectedTrack = t.id;
  });
  successBar(`Audio-to-MIDI · ${pat.notes.length} notes on a new Keys track`);
  return pat;
}
async function splitClipAudio(c) {
  try {
    toast('Preparing this clip for the Splitter…', 3000);
    const { sr, chans } = await regionOf(c), { encode } = await import('../audio/render.js');
    const b = new AudioBuffer({ numberOfChannels: chans.length, length: chans[0].length, sampleRate: sr }); chans.forEach((x, i) => b.copyToChannel(x, i));
    const file = new File([await encode(b, { format: 'wav', bitDepth: 16 })], `${c.name || 'clip'}.wav`, { type: 'audio/wav' });
    app.emit('navigate', 'splitter');
    const m = await import('./splitter.js'); setTimeout(() => m.__splitter.startSplit(file), 400);
  } catch (e) { toast(e.message || 'Could not open the Splitter'); }
}

/* ------------------------------ the menu ------------------------------ */
export function openClipAIMenu(anchor, c, { refresh } = {}) {
  document.querySelector('.clipmenu')?.remove();
  const m = document.createElement('div'); m.className = 'clipmenu ai-pop'; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'Clip AI');
  const audio = isAudio(c);
  const list = () => `<div class="aip-list">${CLIP_AI_TOOLS.map(([k, ic, label, more]) => {
    const on = audio || k === 'ask'; return `<button role="menuitem" class="aip-row" data-ai="${k}" ${on ? '' : 'disabled'}><span class="aip-ic">${icon(ic)}</span><span class="aip-l">${label}</span>${more ? `<span class="aip-chev">${icon('chevron')}</span>` : ''}</button>`;
  }).join('')}</div>`;
  const panel = (title, html) => `<header class="aip-head"><button class="icon-btn aip-back" data-back aria-label="Back">${icon('back')}</button><b>${esc(title)}</b></header><div class="aip-panel">${html}</div>`;
  m.innerHTML = list(); document.body.appendChild(m);
  // 1.8.3: a tool panel on a phone uses the full width (8 px margins) and never sits under the clip toolbar; the menu
  // list keeps its compact 300 px. Height is capped to the room left so the panel scrolls inside the screen.
  const place = () => {
    const r = anchor?.getBoundingClientRect?.() || { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 2, bottom: innerHeight / 2 };
    const isPanel = !!m.querySelector('.aip-panel'); m.classList.toggle('aip-open', isPanel);
    const w = isPanel && innerWidth < 600 ? innerWidth - 16 : Math.min(isPanel ? 360 : 300, innerWidth - 16);
    m.style.width = w + 'px'; m.style.maxHeight = '';
    const bar = document.querySelector('.clipbar:not([hidden])')?.getBoundingClientRect?.();
    const below = Math.max(r.bottom, bar && bar.height ? bar.bottom : 0) + 8, above = Math.min(r.top, bar && bar.height ? bar.top : innerHeight) - 8;
    const h = m.offsetHeight, roomBelow = innerHeight - 8 - below, roomAbove = above - 8;
    let top;
    if (h <= roomBelow || roomBelow >= roomAbove) { top = below; if (h > roomBelow) m.style.maxHeight = Math.max(160, roomBelow) + 'px'; }
    else { const hh = Math.min(h, roomAbove); if (h > roomAbove) m.style.maxHeight = Math.max(160, roomAbove) + 'px'; top = Math.max(8, above - hh); }
    m.style.top = top + 'px'; m.style.left = Math.max(8, Math.min(innerWidth - w - 8, isPanel && innerWidth < 600 ? 8 : r.right - w)) + 'px';
  };
  place(); requestAnimationFrame(() => m.classList.add('open'));
  const close = () => { m.remove(); document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', esc_, true); };
  const off = e => { if (!m.contains(e.target) && !anchor?.contains?.(e.target) && !e.target.closest?.('.sheet, .dialog, .toast')) close(); };
  const esc_ = e => { if (e.key === 'Escape') close(); };
  setTimeout(() => { document.addEventListener('pointerdown', off, true); document.addEventListener('keydown', esc_, true); });
  const cur = () => app.project.clips.find(x => x.id === c.id);
  const show = html => { m.innerHTML = html; place(); };
  const P = app.project;

  m.addEventListener('click', async e => {
    if (e.target.closest('[data-back]')) return show(list());
    const t = e.target.closest('[data-ai]'), opt = e.target.closest('[data-opt]');
    const cc = cur(); if (!cc) return close();
    if (opt) {
      const kind = m.dataset.panel, v = opt.dataset.opt;
      if (kind === 'changer') { const x = VOICE_CHANGES.find(q => q[0] === v); close(); return renderFx(cc, [{ type: x[2], params: x[3] }], `Voice Changer · ${x[1]}`, `(${x[1].toLowerCase()})`); }
      if (kind === 'harmonizer') {
        const x = HARMONIES.find(q => q[0] === v); close();
        return renderFx(cc, [{ type: 'harmony', params: { lead: 1, blend: 1, width: 0.7, inKey: 1, key: P.key || 0, scale: P.scale === 'minor' ? 'minor' : 'major', ...x[2] } }], `Harmonizer · ${x[1]}`, '(harmony)');
      }
      if (kind === 'beatmatch') { const chords = $('[data-wc]', m)?.checked !== false; close(); addBeatIdea(v, { at: cc.start, cover: cc.duration }); if (chords) addChordIdea(v, { at: cc.start, cover: cc.duration }); refresh?.(); return successBar(`Beat Match · ${ideaGenre(v).name} in ${keyName()} · ${P.bpm} BPM`); }
      return;
    }
    if (e.target.closest('[data-clean]')) {
      close(); const { plan } = await measure(cc);
      for (const [op, q] of plan.plan) { const x = cur(); if (!x) return; if (op === 'denoise' && !(await processClip(x, 'denoise', q, 'Voice Cleaner', '(clean)'))) return; if (op === 'normalize') await normalizeClip(cur()); }
      if (!plan.plan.length) toast('This clip is already clean');
      return;
    }
    if (e.target.closest('[data-strong]')) { close(); return processClip(cc, 'denoisePro', { amount: 0.85, hiss: true, hum: true, rumble: true, clicks: true }, 'Voice Cleaner · Strong', '(clean)'); }
    if (e.target.closest('[data-splitgo]')) { close(); return splitClipAudio(cc); }
    if (e.target.closest('[data-vocal]')) {
      const tr = track(cc.trackId); close(); if (!tr) return;
      const rg = await regionOf(cc), chain = autoVocalChain(analyzeVoice(rg.chans, rg.sr), { key: P.key, scale: P.scale });
      commit('Auto vocal chain', () => { tr.fx = chain.fx(); tr.fxPreset = 'Auto Vocal'; tr.style = null; });
      return toast('Auto vocal chain applied — every setting came from this clip');
    }
    if (e.target.closest('[data-pitch]')) { close(); return import('./pitcheditor.js').then(x => x.openPitchEditor(cc)); }
    if (!t || t.disabled) return;
    const k = t.dataset.ai; m.dataset.panel = k;
    if (k === 'pitch') { close(); return import('./pitcheditor.js').then(x => x.openPitchEditor(cc)); }
    if (k === 'midi') { close(); return audioToMidi(cc); }
    if (k === 'ask') { close(); return import('./aichat.js').then(x => x.openAIChat({ clipId: cc.id })); }
    if (k === 'changer') return show(panel('Voice Changer', `<p class="small muted">Renders a new take of this clip — the original stays.</p><div class="aip-chips">${VOICE_CHANGES.map(([id, l]) => `<button class="chip" data-opt="${id}">${l}</button>`).join('')}</div>`));
    if (k === 'harmonizer') return show(panel('Harmonizer', `<p class="small muted">Voices in ${esc(keyName())}, mixed into a new take.</p><div class="aip-chips">${HARMONIES.map(([id, l]) => `<button class="chip" data-opt="${id}">${l}</button>`).join('')}</div>`));
    if (k === 'splitter') return show(panel('Splitter', `<p class="small muted">Separates this clip into vocals and music in the Splitter.</p><button class="btn primary wide" data-splitgo>${icon('split')} Split this clip</button>`));
    if (k === 'beatmatch') return show(panel('Beat Match', `<p class="small muted">A beat that fits this clip: ${esc(keyName())} · ${P.bpm} BPM, as long as the clip.</p><div class="aip-chips">${IDEA_GENRES.map(g => `<button class="chip" data-opt="${g.id}">${g.name}</button>`).join('')}</div><label class="switch sm"><input type="checkbox" data-wc checked><span></span>Add chords + bass too</label>`));
    if (k === 'cleaner' || k === 'chain') {
      show(panel(k === 'cleaner' ? 'Voice Cleaner' : 'Auto vocal chain', '<p class="small muted">Measuring this clip…</p>'));
      try {
        const { st, plan, v } = await measure(cc), tr = track(cc.trackId);
        const meas = `<p class="small muted aip-meas">Measured on this clip: peak ${st.peakDb.toFixed(1)} dBFS · voice ${st.loudDb.toFixed(0)} dBFS · noise floor ${st.noiseFloorDb.toFixed(0)} dBFS · brightness ${Math.round(v?.centroidHz || 0)} Hz · sibilance ${Math.round((v?.sibilance || 0) * 100)} %</p>`;
        if (m.dataset.panel !== k || !m.isConnected) return;
        if (k === 'cleaner') show(panel('Voice Cleaner', `<div class="clip-ai">${meas}<ul class="small">${plan.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div><button class="btn primary wide" data-clean>${icon('denoise')} Auto-clean</button><button class="btn wide" data-strong>Strong clean (hiss, hum, rumble, clicks)</button>`));
        else { const chain = autoVocalChain(v, { key: P.key, scale: P.scale }); show(panel('Auto vocal chain', `<div class="clip-ai">${meas}<ul class="small">${chain.chain.map(f => `<li><b>${esc(f.name)}</b> — ${esc(f.why)}</li>`).join('')}</ul></div><button class="btn primary wide" data-vocal ${tr?.frozen ? 'disabled' : ''}>${tr?.frozen ? 'Unfreeze the track first' : 'Apply to track FX'}</button><button class="btn wide" data-pitch>${icon('piano')} Open Edit pitch</button>`)); }
      } catch (err) { show(panel('Clip AI', `<p class="warn small">${esc(err.message)}</p>`)); }
    }
  });
  return { close, el: m };
}
