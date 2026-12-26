// 1.7.1 Smart Auto-Mix panel (Save & Auto-Mix). Renders every audible track through its own effects, measures it
// (BS.1770 loudness, true peak, crest factor, bands, width), plans the changes (model/automix.js), renders the original
// and the auto-mixed song for a real before/after (loudness + true peak + vocal-vs-music balance), and lets you preview
// A/B, apply (undoable), undo, or save the result as a new version. The recordings themselves are never changed.
import { $, esc, sheet, toast, fmtDb } from './dom.js';
import { app, commit, saveProject, undo } from '../state.js';
import { engine } from '../audio/engine.js';
import { store } from '../store/db.js';
import { renderMix } from '../audio/render.js';
import { integratedLoudness, truePeak } from '../dsp/loudness.js';
import { AUTOMIX_PROFILES, planAutoMix, applyAutoMix, measureTrack, trackRole, vocalBalance, fitFaders } from '../model/automix.js';
import { EFFECTS } from '../model/effects-def.js';
import { ICON } from './fxicons.js';

const chansOf = b => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));
const lin2db = v => 20 * Math.log10(Math.max(1e-9, v));
/** measure every audible track of a project (rendered through its FX, post-fader) */
export async function measureProject(p, { sampleRate = 22050, onStep } = {}) {
  const out = [], recorded = new Set(p.clips.filter(c => c.kind === 'audio' && /^Take /.test(c.name || '')).map(c => c.trackId));
  const audible = p.tracks.filter(t => !t.mute && p.clips.some(c => c.trackId === t.id));
  for (const [i, t] of audible.entries()) {
    onStep?.(`Measuring ${t.name} (${i + 1}/${audible.length})…`, i / audible.length);
    const b = await renderMix(p, { sampleRate, trackIds: [t.id], mastering: 'off', limiter: false, tail: 0.5 });
    const ch = chansOf(b), m = measureTrack(ch, sampleRate, { lufs: integratedLoudness(ch, sampleRate), truePeakDb: lin2db(truePeak(ch)) });
    out.push({ id: t.id, name: t.name, role: trackRole(t, { recorded: recorded.has(t.id) }), volume: t.volume ?? 1, pan: t.pan ?? 0, muted: false, fxTypes: (t.fx || []).filter(f => f.enabled).map(f => f.type), m });
    await new Promise(r => setTimeout(r, 0));
  }
  return out;
}
/**
 * plan + apply + MEASURE AGAIN: the vocal/music balance is checked on real re-renders (compression, EQ and limiting change
 * loudness too) and the vocals are corrected until they land within 0.75 dB of the profile target (max 3 passes).
 */
export async function autoMixProject(p0, profile = 'Balanced', custom = {}, { sampleRate = 22050, onStep } = {}) {
  const meas = await measureProject(p0, { sampleRate, onStep: (t, x) => onStep?.(t, x * 0.5) });
  if (!meas.length) throw new Error('Nothing to mix yet — record or import audio first.');
  const plan = planAutoMix(meas, profile, custom); let p1 = applyAutoMix(p0, plan), meas2 = null, passes = 0;
  const target = profile === 'Custom' ? (custom.offset ?? 1) : AUTOMIX_PROFILES[profile].offset;
  for (; passes < 3; passes++) {
    onStep?.(`Checking the new balance (pass ${passes + 1})…`, 0.5 + passes * 0.12);
    meas2 = await measureProject(p1, { sampleRate }); const bal = vocalBalance(meas2);
    if (bal == null || Math.abs(bal - target) <= 0.75) break;
    const k = Math.pow(10, Math.max(-12, Math.min(12, target - bal)) / 20);
    for (const t of p1.tracks) if (meas2.find(m => m.id === t.id)?.role === 'vocal') t.volume = t.volume * k;
    fitFaders(p1);
    for (const c of plan.tracks) if (meas2.find(m => m.id === c.id)?.role === 'vocal') c.gainDb = +(c.gainDb + 20 * Math.log10(k)).toFixed(1);
  }
  return { plan, project: p1, meas, meas2, balBefore: vocalBalance(meas), balAfter: vocalBalance(meas2), passes: passes + 1 };
}
async function songStats(p, sr) { const b = await renderMix(p, { sampleRate: sr }), ch = chansOf(b); return { buf: b, lufs: integratedLoudness(ch, sr), tp: lin2db(truePeak(ch)) }; }

export function openAutoMix({ fromSave = false } = {}) {
  if (!app.project) { toast('Open a project first'); return null; }
  let profile = app.project.automix?.profile || 'Balanced', custom = { offset: 1, warmth: 0, brightness: 0, width: 0, target: -14 }, res = null, which = 'B', src = null, applied = false, busy = false;
  const s = sheet('<div class="amx"></div>', { title: fromSave ? 'Save & Auto-Mix' : 'Smart Auto-Mix', full: true, cls: 'amxsheet', onClose: () => stopAB() });
  const box = $('.amx', s.body);
  const stopAB = () => { try { src?.stop(); } catch { /* */ } src = null; };
  const playAB = async () => { if (!res) return; stopAB(); if (engine.playing) engine.stop(); await engine.init(); await engine.resume(); const ctx = engine.ctx, b = which === 'A' ? res.before.buf : res.after.buf; src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); const at = res.offset || 0; src.start(0, Math.min(at, b.duration - 0.1)); res.t0 = ctx.currentTime - at; src.onended = () => { if (src && src.buffer === b) { src = null; draw(); } }; draw(); };
  const draw = () => {
    const P = AUTOMIX_PROFILES[profile];
    box.innerHTML = `<p class="small muted">Analyzes vocal and instrumental volume, balance, frequency balance, peaks and clipping, stereo, dynamics and loudness — then balances the mix with ordinary, editable volume / pan / EQ / compression changes and mastering. ${fromSave ? 'The result is saved as a new version; your recordings and the current version stay as they are.' : 'Recordings are never changed.'}</p>
      <h3>Mix profile</h3><div class="amx-profiles">${Object.entries(AUTOMIX_PROFILES).map(([n, p]) => `<button type="button" class="chip ${n === profile ? 'on' : ''}" data-prof="${esc(n)}" title="${esc(p.desc)}">${esc(n)}</button>`).join('')}</div>
      <p class="small">${esc(P.desc)} Vocal ${P.offset >= 0 ? '+' : ''}${profile === 'Custom' ? custom.offset : P.offset} dB vs music · mastering ${esc(P.master)} at ${profile === 'Custom' ? custom.target : P.target} LUFS.</p>
      ${profile === 'Custom' ? `<div class="fxe-sliders">${[['offset', 'Vocal level vs music', -3, 6, 0.5, ' dB'], ['warmth', 'Warmth', -1, 1, 0.1, ''], ['brightness', 'Brightness', -1, 1, 0.1, ''], ['width', 'Width', 0, 0.5, 0.05, ''], ['target', 'Loudness target', -18, -9, 1, ' LUFS']].map(([k, l, a, b, st, u]) => `<label class="fxe-sl"><span>${l}</span><input type="range" min="${a}" max="${b}" step="${st}" value="${custom[k]}" data-cus="${k}"><b class="mono">${custom[k]}${u}</b></label>`).join('')}</div>` : ''}
      <button type="button" class="btn primary wide" data-run ${busy ? 'disabled' : ''}>${ICON.sparkle}<span>${res ? 'Analyze again' : 'Analyze & Auto-Mix'}</span></button>
      <div class="progress" ${busy ? '' : 'hidden'}><i></i><span></span></div>
      ${res ? `<section class="amx-res">
        <div class="m-stats"><div><small>Original mix (A)</small><b>${fmtDb(res.before.lufs)} LUFS</b><span>${fmtDb(res.before.tp)} dBTP · vocal ${res.balBefore == null ? 'n/a' : `${res.balBefore >= 0 ? '+' : ''}${res.balBefore.toFixed(1)} dB`}</span></div><div class="arrow">→</div>
          <div class="after"><small>Auto-Mixed (B)</small><b>${fmtDb(res.after.lufs)} LUFS</b><span>${fmtDb(res.after.tp)} dBTP · vocal ${res.balAfter == null ? 'n/a' : `${res.balAfter >= 0 ? '+' : ''}${res.balAfter.toFixed(1)} dB`}</span></div></div>
        <div class="ab"><button type="button" class="btn primary" data-abplay>${src ? ICON.stop : ICON.play}<span>${src ? 'Stop' : 'Preview'}</span></button><div class="seg"><button type="button" data-ab="A" class="${which === 'A' ? 'on' : ''}">Original Mix</button><button type="button" data-ab="B" class="${which === 'B' ? 'on' : ''}">Auto-Mixed</button></div></div>
        <ul class="amx-notes">${res.plan.notes.map(n => `<li>${ICON.check}<span>${esc(n)}</span></li>`).join('')}</ul>
        <table class="amx-table"><thead><tr><th>Track</th><th>Role</th><th>Level</th><th>Pan</th><th>Added</th></tr></thead><tbody>${res.plan.tracks.map(c => { const m = res.meas.find(x => x.id === c.id); return `<tr><td>${esc(c.name)}</td><td>${m?.role === 'vocal' ? 'Vocal' : 'Music'}</td><td class="mono">${c.gainDb >= 0 ? '+' : ''}${c.gainDb.toFixed(1)} dB</td><td class="mono">${Math.abs(c.pan) < 0.01 ? 'C' : (c.pan < 0 ? 'L' : 'R') + Math.round(Math.abs(c.pan) * 100)}</td><td class="small">${c.add.map(([t, , why]) => `<span title="${esc(why)}">${esc(EFFECTS[t].name)}</span>`).join(', ') || '—'}</td></tr>`; }).join('')}</tbody></table>
      </section>` : ''}
      <footer class="fxe-foot">${applied ? `<button type="button" class="btn ghost" data-undo>${ICON.reset}<span>Undo</span></button>` : ''}<button type="button" class="btn ghost" data-close>Close</button>
        <button type="button" class="btn ghost" data-apply ${res && !applied ? '' : 'disabled'}>${ICON.check}<span>Apply</span></button><button type="button" class="btn primary" data-savever ${res ? '' : 'disabled'}>${ICON.save}<span>Save New Version</span></button></footer>`;
  };
  const step = (t, x) => { const pr = $('.progress', box); if (!pr) return; pr.hidden = false; $('span', pr).textContent = t; $('i', pr).style.width = `${Math.round(x * 100)}%`; };
  async function run() {
    busy = true; draw(); stopAB();
    try {
      await engine.init(); const p0 = structuredClone(app.project), sr = 22050;
      const r = await autoMixProject(p0, profile, profile === 'Custom' ? { ...custom } : {}, { sampleRate: sr, onStep: step });
      step('Rendering before / after…', 0.9);
      const before = await songStats(p0, 44100), after = await songStats(r.project, 44100);
      res = { ...r, before, after, offset: engine.pos || 0 };
      step('Done', 1);
    } catch (err) { console.error(err); toast(err.message || 'Auto-Mix failed'); }
    busy = false; draw();
  }
  const applyNow = () => { if (!res || applied) return; const p1 = res.project; commit(`Auto-Mix (${profile})`, p => { for (const t of p.tracks) { const n = p1.tracks.find(x => x.id === t.id); if (n) { t.volume = n.volume; t.pan = n.pan; t.fx = structuredClone(n.fx); } } p.mastering = structuredClone(p1.mastering); p.automix = structuredClone(p1.automix); }); applied = true; };
  draw();
  box.oninput = e => { const k = e.target.dataset.cus; if (k) { custom[k] = +e.target.value; e.target.nextElementSibling.textContent = custom[k] + (k === 'offset' ? ' dB' : k === 'target' ? ' LUFS' : ''); } };
  box.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.prof) { profile = d.prof; res = null; draw(); return; }
    if (d.run !== undefined) return run();
    if (d.ab) { which = d.ab; if (src) { const at = engine.ctx.currentTime - res.t0; res.offset = at; await playAB(); } else draw(); return; }
    if (d.abplay !== undefined) { if (src) { stopAB(); draw(); } else await playAB(); return; }
    if (d.close !== undefined) return s.close();
    if (d.apply !== undefined) { applyNow(); toast('Auto-Mix applied — Undo brings the previous mix back'); draw(); return; }
    if (d.undo !== undefined) { const l = undo(); if (l) { applied = false; toast(`Undo: ${l}`); } draw(); return; }
    if (d.savever !== undefined) {
      try { await store.addVersion(app.project, 'before Auto-Mix', { minGapMs: 0 }); } catch { /* */ }
      applyNow(); await saveProject({ quiet: true }); try { await store.addVersion(app.project, `Auto-Mix · ${profile}`, { minGapMs: 0 }); } catch { /* */ }
      toast('Saved as a new version (the previous mix is in Version history)'); s.close();
    }
  };
  if (fromSave) saveProject({ quiet: true }).catch(() => { });
  return s;
}
