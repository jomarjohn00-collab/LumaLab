// 1.7.1 AI Vocal Enhancer panel: pick Light / Studio / Advanced, analyse the take (noise floor, level, dynamics,
// brightness, sibilance), see every processing step and why, A/B it against the untouched original, apply or undo.
// The enhancer is ONE custom FX at the front of the track's chain; the recording itself is never modified.
import { $, esc, sheet, toast } from './dom.js';
import { app, commit, changed, track } from '../state.js';
import { engine } from '../audio/engine.js';
import { EFFECTS } from '../model/effects-def.js';
import { ENHANCER_MODES, enhancerChain, enhancerDef } from '../model/vocal-enhancer.js';
import { newCustomFx } from '../model/custom-fx.js';
import { ICON } from './fxicons.js';

const isEnh = f => f.type === 'custom' && f.custom?.enhancer;
export function openEnhancer(trackId = app.selectedTrack) {
  const t0 = track(trackId); if (!t0) { toast('Select a vocal track in the Studio first'); return null; }
  let mode = 'studio', analysis = null, ab = 'B', playing = false, temp = null;
  const had = t0.fx.find(isEnh) ? structuredClone(t0.fx.find(isEnh)) : null;
  if (had) mode = had.custom.enhancer;
  const s = sheet('<div class="enh"></div>', { title: 'AI Vocal Enhancer', cls: 'enhsheet', onClose: () => finish(false) });
  const box = $('.enh', s.body);
  const tr = () => track(trackId);
  // live: the enhancer sits at the front of the chain while the panel is open (A = bypassed, B = on)
  const place = () => { const t = tr(); if (!t) return; t.fx = t.fx.filter(f => !isEnh(f) || f === temp); const d = enhancerDef(mode, analysis); if (!temp) { temp = newCustomFx(d); t.fx.unshift(temp); } else { temp.custom = d; } temp.enabled = ab === 'B'; changed({ render: false }); };
  const draw = () => { const ch = enhancerChain(mode, analysis);
    box.innerHTML = `<p class="small muted">Improves a recorded vocal while keeping your natural voice. Your original recording is never changed — switch A/B to compare.</p>
      <div class="enh-modes">${ENHANCER_MODES.map(([k, l, dsc]) => `<button type="button" class="enh-mode ${mode === k ? 'on' : ''}" data-mode="${k}"><b>${l}</b><small>${esc(dsc)}</small></button>`).join('')}</div>
      <div class="row-gap"><button type="button" class="btn ghost sm" data-an>${ICON.sparkle}<span>${analysis ? 'Analyzed ✓ — analyze again' : 'Analyze my vocal'}</span></button>
        <div class="seg"><button type="button" class="${ab === 'A' ? 'on' : ''}" data-ab="A">A · Original</button><button type="button" class="${ab === 'B' ? 'on' : ''}" data-ab="B">B · Enhanced</button></div>
        <button type="button" class="btn ghost sm" data-play>${playing && engine.playing ? ICON.stop : ICON.play}<span>${playing && engine.playing ? 'Stop' : 'Play'}</span></button></div>
      ${analysis ? `<p class="small">Measured: noise floor ${analysis.noiseFloorDb?.toFixed(0)} dBFS · level ${analysis.rmsDb?.toFixed(0)} dBFS · crest ${analysis.crestDb?.toFixed(0)} dB · brightness ${Math.round(analysis.centroidHz || 0)} Hz · sibilance ${Math.round((analysis.sibilance || 0) * 100)}%</p>` : ''}
      <ol class="enh-steps">${ch.chain.map(f => `<li><b>${esc(EFFECTS[f.type].name)}</b><span class="small muted">${esc(f.why)}</span></li>`).join('')}</ol>
      <footer class="fxe-foot">${had ? '<button type="button" class="btn ghost" data-remove>Remove enhancer</button>' : ''}<button type="button" class="btn ghost" data-cancel>Cancel</button><button type="button" class="btn primary" data-apply>${ICON.check}<span>Apply ${esc(ENHANCER_MODES.find(m => m[0] === mode)[1])}</span></button></footer>`; };
  let applied = false, removed = false;
  function finish() {
    if (playing && engine.playing) engine.stop();
    const t = tr(); if (!t) return;
    t.fx = t.fx.filter(f => f !== temp); if (had && !removed) t.fx.unshift(had); changed({ render: false }); // back to the state before the panel
    if (applied) { const d = enhancerDef(mode, analysis); const f = newCustomFx(d); commit(`AI Vocal Enhancer (${mode})`, () => { const tt = tr(); tt.fx = tt.fx.filter(x => !isEnh(x)); tt.fx.unshift(f); }); toast(`Enhancer ${mode} applied — Undo or A/B any time`); }
    else if (removed) { commit('Remove AI Vocal Enhancer', () => { const tt = tr(); tt.fx = tt.fx.filter(x => !isEnh(x)); }); toast('Enhancer removed'); }
  }
  place(); draw();
  box.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.mode) { mode = d.mode; place(); draw(); return; }
    if (d.ab) { ab = d.ab; place(); draw(); return; }
    if (d.an !== undefined) { b.disabled = true; try { const { measureTrack } = await import('./fxai.js'); analysis = await measureTrack(trackId); if (!analysis) toast('No recording on this track yet — using safe defaults'); } catch (err) { toast(err.message); } place(); draw(); return; }
    if (d.play !== undefined) { if (!app.project.clips.some(c => c.trackId === trackId)) return toast('Record or import a vocal on this track first'); await engine.init(); await engine.resume(); if (engine.playing) { engine.stop(); playing = false; } else { await engine.play(engine.pos); playing = true; } draw(); return; }
    if (d.remove !== undefined) { removed = true; s.close(); return; }
    if (d.cancel !== undefined) return s.close();
    if (d.apply !== undefined) { applied = true; s.close(); }
  };
  return s;
}
