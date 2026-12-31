// LUMA FX AI panel: chat history, prompt chips, generated effect rack with editable parameters, Preview (Keep/Revert),
// Apply FX, Regenerate, Undo/Redo between suggestions, Save Preset. On-device rule-based generator (model/fxai.js);
// if this build's Supabase AI function is connected you can switch to the server model, whose JSON is validated
// against the effect catalogue. "Analyze my track" runs a real measurement of the selected track's audio first.
import { $, esc, icon, sheet, toast } from './dom.js';
import { app, commit, track, undo } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS, newFx } from '../model/effects-def.js';
import { generateChain, validateServerChain, FXAI_EXAMPLES, categoryFor, clampParams, INTENTS, mergeKeepingPitch } from '../model/fxai.js';
import { analyzeVoice } from '../dsp/analysis.js';

const HKEY = 'lumalab.fxai.history.v1';
const loadHist = () => { try { return JSON.parse(localStorage.getItem(HKEY) || '[]'); } catch { return []; } };
const saveHist = h => { try { localStorage.setItem(HKEY, JSON.stringify(h.slice(-40))); } catch { /* full */ } };

/** real measurement of the selected track: up to 60 s of its audio clips, mixed (no effects) */
export async function measureTrack(trackId, seconds = 60) {
  const p = app.project, clips = p.clips.filter(c => c.trackId === trackId && c.kind === 'audio').sort((a, b) => a.start - b.start);
  if (!clips.length) return null;
  const parts = []; let total = 0, sr = 48000;
  for (const c of clips) {
    const b = await engine.loadAudio(c.audioId); if (!b) continue; sr = b.sampleRate;
    const from = Math.floor(c.offset * sr), n = Math.min(Math.floor(c.duration * sr), b.length - from, Math.floor((seconds - total) * sr)); if (n <= 0) continue;
    const mono = new Float32Array(n); for (let ch = 0; ch < b.numberOfChannels; ch++) { const x = b.getChannelData(ch); for (let i = 0; i < n; i++) mono[i] += x[from + i] / b.numberOfChannels; }
    parts.push(mono); total += n / sr; if (total >= seconds) break;
  }
  if (!parts.length) return null;
  const all = new Float32Array(parts.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of parts) { all.set(x, o); o += x.length; }
  return analyzeVoice(all, sr);
}

export function openFxAI(targetId = app.selectedTrack) {
  if (!app.project) return toast('Open a project first');
  let tgt = track(targetId); if (!tgt) return toast('Select a track first');
  const hist = loadHist();
  const hasAudio = app.project.clips.some(c => c.trackId === tgt.id && c.kind === 'audio'); // 1.7.4
  let suggestions = [], cur = -1, variation = 0, lastPrompt = '', useServer = false, serverOk = false, previewing = false;
  const s = sheet(`<div class="fxai">
      <p class="small muted fxai-mode" data-mode>LUMA FX AI · rule-based assistant on this device — it builds chains from your words; it does not listen to audio unless you tick “Analyze”.</p>
      <div class="fxai-quick"><button class="btn primary" data-auto ${hasAudio ? '' : 'disabled'}>${icon('wand')} Analyze “${esc(tgt.name)}” &amp; make FX</button><button class="btn ghost" data-create>${icon('plus')} Create your own FX</button></div>
      <p class="small muted">${hasAudio ? 'Analyze listens to the real audio of the track (level, noise, brightness, sibilance, low end) and builds a chain that fits it. Or describe any sound below — voice, beat, guitar, anything.' : 'Record or import audio on this track to let FX AI analyze it. You can still describe a sound below.'}</p>
      <div class="fxai-chat" data-chat></div>
      <div class="chips fxai-ex">${FXAI_EXAMPLES.map(x => `<button class="chip" data-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <form class="fxai-in" data-form><input class="field" data-q placeholder="Describe the sound you want…" maxlength="300" autocomplete="off"><button class="btn primary" type="submit">${icon('sparkle')}</button></form>
      <div class="row-gap small"><label class="check"><input type="checkbox" data-analyze ${hasAudio ? 'checked' : 'disabled'}> Analyze “${esc(tgt.name)}” first (measures level, noise floor, brightness, sibilance)</label>
        <label class="check" data-srvwrap hidden><input type="checkbox" data-server> Use the online AI model</label></div>
      <div data-rack></div>
    </div>`, { title: 'FX AI', full: true, onClose: () => { if (previewing) { /* keep whatever was previewed; the bar decides */ } } });
  const $c = sel => $(sel, s.body);

  // server model available? (Supabase Edge Function connected) — optional
  import('../cloud.js').then(m => m.aiStatus()).then(st => { serverOk = !!(st.ok && st.online); $c('[data-srvwrap]').hidden = !serverOk; }).catch(() => { });

  const renderChat = () => {
    $c('[data-chat]').innerHTML = hist.length ? hist.slice(-12).map(m => `<div class="fxai-msg ${m.role}"><p>${esc(m.text)}</p>${m.meta ? `<small class="muted">${esc(m.meta)}</small>` : ''}</div>`).join('')
      : '<p class="small muted">Ask for a sound, for example “warm R&B vocal with a little echo”. The chain appears below; preview it, tweak it and apply it to the track.</p>';
    $c('[data-chat]').scrollTop = 1e9;
  };
  const renderRack = () => {
    const sug = suggestions[cur], box = $c('[data-rack]');
    if (!sug) { box.innerHTML = ''; return; }
    box.innerHTML = `<section class="card fxai-rack"><div class="sec-head"><b>${esc(sug.title)}</b><small class="muted">${sug.source === 'server' ? 'AI model (server)' : 'on-device rules'}${sug.analyzed ? ' · uses your measured audio' : ''} · ${cur + 1}/${suggestions.length}</small></div>
      ${sug.notes.map(n => `<p class="small warn">${esc(n)}</p>`).join('')}
      <div class="fxai-cards">${sug.chain.map((f, i) => { const d = EFFECTS[f.type], keys = Object.entries(d.params).filter(([, p]) => !p.type).slice(0, 3);
        return `<div class="fxai-card"><div class="fxai-ch"><b>${i + 1}. ${esc(d.name)}</b><small class="muted">${esc(d.tag)}</small><button class="btn ghost xs" data-full="${i}" aria-label="All settings for ${esc(d.name)}">All settings</button><button class="icon-btn xs" data-drop="${i}" aria-label="Remove ${esc(d.name)} from the chain">${icon('x')}</button></div><p class="small muted">${esc(f.why || d.desc)}</p>
          ${keys.map(([k, p]) => `<label class="ctl sm"><span>${esc(p.label)} <b data-v="${i}-${k}">${fmt(p, f.params[k])}</b></span><input type="range" min="${p.min}" max="${p.max}" step="${p.step}" value="${f.params[k]}" data-i="${i}" data-k="${k}"></label>`).join('')}</div>`; }).join('')}</div>
      <div class="row-gap fxai-acts">
        ${(sug.actions || []).includes('automix') ? `<button class="btn" data-automix>${icon('sparkle')} Smart Auto-Mix</button>` : ''}<button class="btn" data-preview>${icon('play')} Preview</button><button class="btn primary" data-apply>${icon('check')} Apply FX</button>
        <button class="btn ghost" data-regen>${icon('history')} Regenerate</button><button class="icon-btn" data-sundo aria-label="Previous suggestion" ${cur > 0 ? '' : 'disabled'}>${icon('undo')}</button><button class="icon-btn" data-sredo aria-label="Next suggestion" ${cur < suggestions.length - 1 ? '' : 'disabled'}>${icon('redo')}</button>
        <button class="btn ghost" data-save>${icon('star')} Save preset</button></div></section>`;
  };
  const fmt = (p, v) => (p.pct ? Math.round(v * 100) + '%' : (+v).toFixed(p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2) + (p.unit ? ' ' + p.unit : ''));

  const ask = async (text, { regen = false } = {}) => {
    text = String(text || '').trim(); if (!text) return;
    lastPrompt = text; if (!regen) variation = 0;
    if (!regen) hist.push({ role: 'user', text });
    let analysis = null, analysisMs = 0;
    if ($c('[data-analyze]')?.checked) { const t0 = performance.now(); analysis = await measureTrack(tgt.id); analysisMs = Math.round(performance.now() - t0); }
    let sug = null;
    if (useServer && serverOk) {
      try {
        const { askAI } = await import('../cloud.js');
        const r = await askAI('fxchain', text, { effects: Object.fromEntries(Object.entries(EFFECTS).map(([k, d]) => [k, Object.keys(d.params)])), analysis, key: app.project.key, scale: app.project.scale, bpm: app.project.bpm, variation });
        const json = JSON.parse(String(r.reply || '').replace(/^```(json)?|```$/g, '').trim());
        const chain = validateServerChain(json);
        if (chain) sug = { title: text, chain, notes: json.notes ? [String(json.notes).slice(0, 300)] : [], analyzed: !!analysis, source: 'server', intents: [] };
      } catch (e) { hist.push({ role: 'ai', text: `The server AI model didn't return a usable chain (${e.message}). Using the on-device rules instead.` }); }
    }
    if (!sug) {
      const g = generateChain(text, { variation, analysis, key: app.project.key, scale: app.project.scale, bpm: app.project.bpm });
      sug = { title: g.understood ? g.intents.map(i => INTENTS[i].label).join(' + ') : 'Studio vocal (default)', chain: g.chain, notes: g.notes, analyzed: g.analyzed, source: 'rules', intents: g.intents, actions: g.actions || [] };
    }
    suggestions = suggestions.slice(0, cur + 1); suggestions.push(sug); cur = suggestions.length - 1;
    const meas = analysis ? `Measured ${analysis.seconds.toFixed(0)} s of “${tgt.name}” in ${analysisMs} ms: peak ${analysis.peakDb.toFixed(1)} dBFS, noise floor ${analysis.noiseFloorDb.toFixed(0)} dBFS, brightness ${Math.round(analysis.centroidHz)} Hz.` : 'No audio was analyzed — the chain is built from your words.';
    hist.push({ role: 'ai', text: `${regen ? 'Another take: ' : ''}${sug.chain.map(f => EFFECTS[f.type].name).join(' → ')}`, meta: meas });
    saveHist(hist); renderChat(); renderRack();
  };

  // 1.7.8: applying a suggestion keeps the track's pitch effects (Pitch correction, Pitch Shift, Harmony, Formant …) where
  // they were and never touches Tune (track.tune); a suggested pitch effect of a type the track already has is skipped
  const applyTo = (label) => { const sug = suggestions[cur]; commit(label, () => { const t = track(tgt.id); t.fx = mergeKeepingPitch(t.fx, sug.chain.map(f => newFx(f.type, f.params))); t.fxPreset = ''; t.style = null; }); };

  s.body.addEventListener('submit', e => { e.preventDefault(); const q = $c('[data-q]'); ask(q.value); q.value = ''; });
  s.body.addEventListener('input', e => {
    const el = e.target; if (el.dataset.i == null) return;
    const f = suggestions[cur].chain[+el.dataset.i], p = EFFECTS[f.type].params[el.dataset.k];
    f.params[el.dataset.k] = +el.value; f.params = clampParams(f.type, f.params);
    $c(`[data-v="${el.dataset.i}-${el.dataset.k}"]`).textContent = fmt(p, f.params[el.dataset.k]);
  });
  s.body.addEventListener('change', e => { if (e.target.matches('[data-server]')) { useServer = e.target.checked; $c('[data-mode]').textContent = useServer ? "LUMA FX AI · the AI model on this app's server suggests the chain (validated against LumaLab's effects); no audio is sent." : 'LUMA FX AI · rule-based assistant on this device — it builds chains from your words; it does not listen to audio unless you tick “Analyze”.'; } });
  s.body.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ex) return ask(b.dataset.ex);
    if (b.dataset.auto !== undefined) { const a = $c('[data-analyze]'); if (a) a.checked = true; b.disabled = true; try { await ask(tgt.type === 'audio' ? `clean professional vocal that fits this voice` : 'professional mix polish'); } finally { b.disabled = false; } return; }
    if (b.dataset.create !== undefined) return import('./customfx.js').then(m => m.openCustomFxCreator({ targetId: tgt.id }));
    if (b.dataset.regen !== undefined) { variation++; return ask(lastPrompt, { regen: true }); }
    // 1.7.1: edit any generated effect in its full editor, drop one, or run Smart Auto-Mix for beat/vocal balance
    if (b.dataset.full !== undefined) { const sg = suggestions[cur], i = +b.dataset.full, f = sg.chain[i]; return import('./fxeditor.js').then(m => m.openEffectEditor({ fx: { type: f.type, params: f.params, enabled: true }, mode: 'slot', subtitle: `Luma AI chain · effect ${i + 1}`, onChange: x => { f.params = x.params; }, onClose: () => renderRack() })); }
    if (b.dataset.drop !== undefined) { const sg = suggestions[cur]; sg.chain.splice(+b.dataset.drop, 1); return renderRack(); }
    if (b.dataset.automix !== undefined) return import('./automix.js').then(m => m.openAutoMix());
    if (b.dataset.sundo !== undefined && cur > 0) { cur--; return renderRack(); }
    if (b.dataset.sredo !== undefined && cur < suggestions.length - 1) { cur++; return renderRack(); }
    if (b.dataset.apply !== undefined) { applyTo('LUMA FX AI chain'); hist.push({ role: 'ai', text: `Applied to “${tgt.name}”. Undo in the Studio brings the previous effects back.` }); saveHist(hist); renderChat(); toast('FX applied'); return; }
    if (b.dataset.preview !== undefined) {
      applyTo('Preview LUMA FX AI chain'); previewing = true;
      let started = false;
      if (!engine.playing && app.project.clips.length) { await engine.init(); await engine.resume(); const c = app.project.clips.find(x => x.trackId === tgt.id) || app.project.clips[0]; await engine.play(c.start); started = true; }
      const bar = sheet(`<div class="dlg preview-bar"><p>Previewing the chain on <b>${esc(tgt.name)}</b>${app.project.clips.length ? '' : ' — record or import audio to hear it'}.</p><div class="row-end"><button class="btn ghost" data-revert>Revert</button><button class="btn primary" data-keep>Keep</button></div></div>`, { title: 'Preview', cls: 'compact', onClose: () => { previewing = false; if (started && engine.playing) engine.stop(); } });
      $('[data-revert]', bar.body).onclick = () => { if (app.history.canUndo) undo(); toast('Reverted'); bar.close(); };
      $('[data-keep]', bar.body).onclick = () => { toast('Kept'); bar.close(); };
      return;
    }
    if (b.dataset.save !== undefined) {
      const sug = suggestions[cur], { prompt } = await import('./dom.js');
      const name = ((await prompt('Save preset', `FX AI — ${lastPrompt}`.slice(0, 40), { placeholder: 'Preset name' })) || '').trim(); if (!name) return;
      const ups = (app.settings.userPresets || []).filter(u => u.name !== name);
      ups.unshift({ name, created: Date.now(), desc: lastPrompt.slice(0, 80), category: categoryFor(sug.intents || []), chain: sug.chain.map(f => [f.type, { ...f.params }, true]) });
      app.saveSettings({ userPresets: ups }); toast(`Saved “${name}” to My presets`);
    }
  });
  renderChat();
  return s;
}

