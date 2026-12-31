// 1.7.6 LumaTune panel (studio tool row → Tune). Works ONLY on track.tune — it never reads or writes the track's
// effects (track.fx): no FX preset is loaded, no effect is added or removed and no FX knob moves. Recording stays dry;
// Tune runs live (monitoring), on playback and in exports, and can be changed at any time.
import { $, esc, icon, sheet, toast } from './dom.js';
import { app, commit, changed, track, snapshotForUndo } from '../state.js';
import { engine } from '../audio/engine.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { TUNE_MODES, TUNE_SCALES, TUNE_ALGORITHMS, normTune, setTuneMode, tuneNotes, toggleTuneNote, tuneCorrects } from '../model/tune.js';

const MODE_ICON = { classic: 'tune', natural: 'feather', duet: 'users', choir: 'stems', third: 'note' };
const BLACK = new Set([1, 3, 6, 8, 10]);

export function openTune(trackId) {
  let tid = trackId;
  const audioTracks = () => app.project.tracks.filter(t => t.type === 'audio');
  if (!track(tid) || track(tid).type !== 'audio') tid = audioTracks()[0]?.id;
  if (!tid) return toast('Add a vocal (audio) track first');
  const s = sheet('<div class="tune-panel"></div>', { title: 'LumaTune', cls: 'tune-sheet', onClose: () => { stop(); app.removeEventListener('change', onChange); app.emit('change'); } });
  const box = $('.tune-panel', s.body);
  let gesture = null, raf = 0, sung = -1, lastTap = 0, pitchInst = null;
  const T = () => track(tid);
  const tune = () => normTune(T()?.tune, app.project);
  const locked = () => app.readOnly || !app.canEditTrack(T());
  /** apply a change to track.tune only (one undo step) */
  const setTune = (label, fn) => { if (locked()) return toast('This track is read-only'); commit(label, () => { const t = T(); const x = normTune(t.tune, app.project); fn(x); t.tune = normTune(x, app.project); }, { render: false }); render(); };

  const knob = (pct, on) => { const C = 2 * Math.PI * 44, arc = C * 0.75, k = pct / 100;
    return `<div class="vs-knob tune-knob ${on ? '' : 'idle'}" title="Strength — double-tap to reset"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="trk" cx="50" cy="50" r="44" style="stroke-dasharray:${arc} ${C}"/><circle class="val" cx="50" cy="50" r="44" style="stroke-dasharray:${arc * k} ${C}"/></svg>
      <i class="vs-needle" style="transform:rotate(${-135 + 270 * k}deg)"></i>
      <input type="range" min="0" max="100" step="1" value="${pct}" data-tstr aria-label="Tune strength">
      <span class="vs-pct" data-tpct>${pct}%</span><small class="vs-lab muted">Strength</small></div>`; };

  const render = () => {
    const t = T(); if (!t) return s.close();
    const x = tune(), on = x.enabled, lit = new Set(tuneNotes(x)), pct = Math.round(x.strength * 100), mon = !!app.settings.monitoring;
    const hm = Math.round(x.harmonyMix * 100), alg = TUNE_ALGORITHMS.find(a => a.id === x.algorithm) || TUNE_ALGORITHMS[0];
    box.innerHTML = `
      <section class="ap-settings" aria-label="AutoPitch settings">
        <header><button class="icon-btn sm" data-apinfo aria-label="About AutoPitch settings" title="About these settings">${icon('info')}</button><b>AutoPitch Settings</b><span></span></header>
        <div class="ap-set-row"><label for="aphm">Harmony Mix</label><output class="ap-pct" data-aphmv for="aphm">${hm} %</output></div>
        <input id="aphm" type="range" class="ap-range" min="0" max="100" step="1" value="${hm}" data-aphm style="--p:${hm}%" aria-label="Harmony mix" aria-valuetext="${hm} percent">
        <div class="ap-set-row"><label for="apalg">Algorithm</label><span class="dd"><select id="apalg" data-apalg aria-label="Algorithm">${TUNE_ALGORITHMS.map(a => `<option value="${a.id}" ${a.id === alg.id ? 'selected' : ''}>${a.name}</option>`).join('')}</select></span></div>
        <p class="small muted" data-apdesc>${esc(alg.desc)}${tuneCorrects(x) ? '' : ' <b>Applies to Classic</b> — the style on this track does not pitch-correct.'} Harmony Mix sets how loud the harmony voices of Duet, Choir, Third and harmony styles are.</p>
        <p class="small ap-info" data-apinfotext hidden>AutoPitch settings belong to this track's Tune only — they never change its effects. Recordings stay dry; you can change these any time.</p>
      </section>
      <div class="tune-top">
        <label class="tune-trk"><span class="sr-only">Track</span><span class="dd"><select data-ttrack aria-label="Track">${audioTracks().map(a => `<option value="${a.id}" ${a.id === t.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>${icon('chevDown')}</span></label>
        <button class="ap-switch ${on ? 'on' : ''}" data-ton role="switch" aria-checked="${on}" aria-label="Tune on/off"><i></i></button><b class="ap-state">${on ? 'On' : 'Off'}</b>
        <span class="spacer"></span>
        <button class="chip" data-tlearn title="Listen to this track and set the key">${icon('sparkle')} Learn key</button>
        <button class="icon-btn sm ap-mon ${mon ? 'on' : ''}" data-tmon aria-pressed="${mon}" aria-label="Hear yourself (live monitoring)" title="Hear yourself through Tune — use headphones">${icon('headphones')}</button>
      </div>
      <p class="small muted" data-tmsg>${mon ? 'Live monitoring is on — wear headphones.' : 'Records dry. Tune plays live, on playback and in exports, and you can change it any time.'}</p>
      <div class="tune-modes" role="radiogroup" aria-label="Tune mode">${TUNE_MODES.map(m => `<button class="vs-btn ${m.id === x.mode ? 'on' : ''}" data-tmode="${m.id}" role="radio" aria-checked="${m.id === x.mode}" title="${esc(m.desc)}"><span class="vs-ic">${icon(MODE_ICON[m.id])}</span><small>${esc(m.name)}</small></button>`).join('')}</div>
      <p class="small muted tune-desc">${esc(TUNE_MODES.find(m => m.id === x.mode).desc)}</p>
      <div class="tune-mid">${x.mode === 'classic' ? knob(pct, on) : `<p class="tune-nocorr small muted">${icon('info')} No pitch correction in ${esc((TUNE_MODES.find(m => m.id === x.mode) || {}).name || x.mode)} — only <b>Classic</b> auto-tunes. Its harmony voices still play.</p>`}
        <div class="tune-ks">
          <label class="ctl"><span>Key</span><span class="dd"><select data-tkey aria-label="Key">${NOTE_NAMES.map((n, i) => `<option value="${i}" ${i === x.key ? 'selected' : ''}>${n}</option>`).join('')}</select>${icon('chevDown')}</span></label>
          <label class="ctl"><span>Scale</span><span class="dd"><select data-tscale aria-label="Scale">${TUNE_SCALES.map(([k, l]) => `<option value="${k}" ${k === x.scale && x.mask == null ? 'selected' : ''}>${esc(l)}</option>`).join('')}${x.mask != null ? '<option value="" selected>Custom notes</option>' : ''}</select>${icon('chevDown')}</span></label>
          <label class="ctl"><span>Voice range</span><span class="dd"><select data-trange aria-label="Voice range">${[['auto', 'Auto'], ['low', 'Low (bass / baritone)'], ['mid', 'Mid (tenor / alto)'], ['high', 'High (soprano)']].map(([k, l]) => `<option value="${k}" ${k === x.range ? 'selected' : ''}>${l}</option>`).join('')}</select>${icon('chevDown')}</span></label>
        </div></div>
      <div class="tune-keys" role="group" aria-label="Scale notes — tap to turn a note on or off">${NOTE_NAMES.map((n, i) => `<button class="tk ${BLACK.has(i) ? 'blk' : ''} ${lit.has(i) ? 'lit' : ''} ${sung === i ? 'sung' : ''}" data-tnote="${i}" aria-pressed="${lit.has(i)}" aria-label="${n}">${n}</button>`).join('')}</div>
      ${x.mask != null ? '<button class="chip" data-tunmask>Back to the scale</button>' : ''}
      <label class="ctl tune-det"><span>Detune <b data-tdetv>${x.detune ? `${x.detune > 0 ? '+' : ''}${x.detune} ct` : 'Off'}</b></span><input type="range" class="ll-range" min="-100" max="100" step="1" value="${x.detune}" data-tdet aria-label="Detune in cents"></label>
      <div class="tune-meter" aria-label="Input level"><span class="small muted">Input</span><div class="tm-bar"><i data-tmeter></i></div><span class="small mono" data-tnow>—</span></div>`;
    bindPitch();
  };

  /** the sung note glows on the keyboard (from the running pitch corrector of this track) */
  const bindPitch = () => {
    const strip = engine.graph?.strip(tid), inst = strip?.chain?.instances?.find(i => i.id === `tune_${tid}_ap`);
    if (pitchInst && pitchInst !== inst) pitchInst.onPitch = null;
    pitchInst = inst || null;
    if (pitchInst) pitchInst.onPitch = d => {
      const pc = d.target >= 0 ? ((Math.round(d.target) % 12) + 12) % 12 : -1; const el = $('[data-tnow]', box);
      if (el) el.textContent = d.freq > 0 && d.target >= 0 ? `${NOTE_NAMES[pc]} · ${d.freq.toFixed(0)} Hz` : '—';
      if (pc !== sung) { sung = pc; box.querySelectorAll('.tk').forEach(k => k.classList.toggle('sung', +k.dataset.tnote === pc)); }
    };
  };
  const meter = () => {
    const strip = engine.graph?.strip(tid), bar = $('[data-tmeter]', box);
    if (bar && strip) { const [l, r] = engine.graph.readMeter(strip), p = Math.max(l, r), db = 20 * Math.log10(Math.max(1e-5, p)); bar.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`; bar.classList.toggle('hot', db > -3); }
    raf = requestAnimationFrame(meter);
  };
  const stop = () => { cancelAnimationFrame(raf); if (pitchInst) pitchInst.onPitch = null; };

  box.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.apinfo !== undefined) { const i = $('[data-apinfotext]', box); if (i) i.hidden = !i.hidden; return; }
    if (d.ton !== undefined) return setTune(tune().enabled ? 'Tune off' : 'Tune on', x => { x.enabled = !x.enabled; });
    if (d.tmode) return setTune(`Tune ${d.tmode}`, x => { Object.assign(x, setTuneMode({ tune: x }, d.tmode, app.project)); });
    if (d.tnote !== undefined) return setTune('Tune notes', x => { toggleTuneNote(x, +d.tnote); });
    if (d.tunmask !== undefined) return setTune('Tune scale', x => { x.mask = null; });
    if (d.tmon !== undefined) { const st = await import('./studio.js'); await st.setMonitoring(!app.settings.monitoring, { trackId: tid }); return render(); }
    if (d.tlearn !== undefined) {
      const msg = $('[data-tmsg]', box); b.disabled = true; if (msg) msg.textContent = 'Listening to this track…';
      try {
        const { autoDetectKey } = await import('./autopitch.js'); const r = await autoDetectKey(T());
        setTune('Learn key', x => { x.key = r.key; x.scale = TUNE_SCALES.some(([k]) => k === r.scale) ? r.scale : r.scale === 'minor' ? 'minor' : 'major'; x.mask = null; });
        const txt = r.source === 'detected' ? `Key: ${r.name}` : r.source === 'guess' ? `Best guess ${r.name} — check it by ear` : 'Nothing recorded on this track yet — kept the project key';
        toast(txt, 2200); const m2 = $('[data-tmsg]', box); if (m2) m2.textContent = txt;
      } catch (err) { if (msg) msg.textContent = `Could not learn the key: ${err.message}`; b.disabled = false; }
    }
  });
  box.addEventListener('change', e => {
    const el = e.target, d = el.dataset; gesture = null;
    if (d.ttrack !== undefined) { stop(); tid = el.value; app.selectedTrack = tid; render(); raf = requestAnimationFrame(meter); return app.emit('change'); }
    if (d.tkey !== undefined) return setTune('Tune key', x => { x.key = +el.value; });
    if (d.tscale !== undefined && el.value) return setTune('Tune scale', x => { x.scale = el.value; x.mask = null; });
    if (d.trange !== undefined) return setTune('Voice range', x => { x.range = el.value; });
    if (d.apalg !== undefined) return setTune('AutoPitch algorithm', x => { x.algorithm = el.value; });
    if (d.aphm !== undefined) { gesture = null; return render(); }
  });
  // knob + detune: live while dragging, one undo step per gesture
  const live = (label, fn) => {
    if (locked()) return; const t = T();
    if (gesture !== label) { snapshotForUndo(label); gesture = label; }
    const x = normTune(t.tune, app.project); fn(x); t.tune = normTune(x, app.project); changed({ render: false });
  };
  box.addEventListener('input', e => {
    const el = e.target, d = el.dataset;
    if (d.tstr !== undefined) {
      const k = +el.value / 100; live('Tune strength', x => { x.strength = k; x.enabled = true; });
      const kn = el.closest('.vs-knob'), C = 2 * Math.PI * 44; kn.classList.remove('idle'); $('.val', kn).style.strokeDasharray = `${C * 0.75 * k} ${C}`; $('.vs-needle', kn).style.transform = `rotate(${-135 + 270 * k}deg)`; $('[data-tpct]', kn).textContent = `${el.value}%`;
      const sw = $('[data-ton]', box); if (sw && !sw.classList.contains('on')) { sw.classList.add('on'); sw.setAttribute('aria-checked', 'true'); $('.ap-state', box).textContent = 'On'; }
    }
    if (d.aphm !== undefined) { // 1.8.1 Harmony Mix: live while dragging, one undo step
      const v = Math.max(0, Math.min(100, Math.round(+el.value))); live('Harmony mix', x => { x.harmonyMix = v / 100; });
      el.style.setProperty('--p', v + '%'); el.setAttribute('aria-valuetext', `${v} percent`); const o = $('[data-aphmv]', box); if (o) o.textContent = `${v} %`;
    }
    if (d.tdet !== undefined) {
      let v = +el.value; if (Math.abs(v) <= 3) v = 0; // the centre is Off
      live('Detune', x => { x.detune = v; }); $('[data-tdetv]', box).textContent = v ? `${v > 0 ? '+' : ''}${v} ct` : 'Off';
    }
  });
  // double-tap the knob: back to the default strength (85 %)
  box.addEventListener('pointerdown', e => { if (!e.target.closest('.tune-knob')) return; const now = performance.now(); if (now - lastTap < 320) { setTune('Reset strength', x => { x.strength = 0.85; }); lastTap = 0; } else lastTap = now; });
  const onChange = () => { if (!s.el.isConnected) return app.removeEventListener('change', onChange); if (!document.activeElement?.matches?.('input[type=range]')) { render(); } };
  app.addEventListener('change', onChange);
  // the graph builds Tune's nodes on the next sync; re-bind the sung-note readout after a structural change
  app.addEventListener('audiochange', () => { if (s.el.isConnected) setTimeout(bindPitch, 60); });
  render(); raf = requestAnimationFrame(meter);
  return s;
}
