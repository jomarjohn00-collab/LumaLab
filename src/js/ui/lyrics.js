// 1.6.6 studio tabs beside Tracks: Lyrics (a full-screen lyrics/notes editor saved inside the project, so it autosaves
// and syncs to the cloud with it) with the Lyrics Assistant, and Project (song settings in one place).
import { $, esc, icon, sheet, toast } from './dom.js';
import { app, changed, snapshotForUndo } from '../state.js';
import { engine } from '../audio/engine.js';
import { secPerBar } from '../dsp/music.js';
import { NOTE_NAMES, SCALE_LABELS } from '../dsp/scales.js';
import { rhymesFor, lastWord } from '../model/rhymes.js';
import { lyricsScrollTarget } from '../model/lyrics-scroll.js';

let editing = false, userScrollUntil = 0;

/**
 * Auto-scroll: maps the song position onto the lyrics (the whole text spans the song), keeping the current line about
 * a third of the way down. Called from the studio's playhead loop; does nothing unless enabled and playing/recording.
 */
export function lyricsAutoScroll(pos, running) {
  if (!running || !app.settings.lyricsAutoScroll || performance.now() < userScrollUntil) return;
  const ta = document.querySelector('.ly-text'); if (!ta || document.activeElement === ta && ta.selectionStart !== ta.selectionEnd) return;
  const max = ta.scrollHeight - ta.clientHeight; if (max <= 0) return;
  const p = app.project, dur = Math.max(30, p?.clips?.reduce((m, c) => Math.max(m, c.start + c.duration), 0) || 0, pos + 15);
  const target = lyricsScrollTarget(pos, dur, max);
  ta.scrollTop += (target - ta.scrollTop) * 0.15;
}


/** Lyrics tab: ruler (scrub) + textarea; keeps the DOM while typing so the caret never jumps */
export function renderLyrics(main) {
  const p = app.project, txt = p.lyrics || '';
  const ta = $('.ly-text', main);
  if (ta) { if (ta.value !== txt && document.activeElement !== ta) ta.value = txt; drawLyricsRuler(); return; }
  main.onclick = null; main.oninput = null; main.onchange = null;
  const size = app.settings.lyricsSize || 20, auto = !!app.settings.lyricsAutoScroll;
  main.innerHTML = `<div class="lyrics-view" style="--ly-size:${size}px">
    <div class="ly-ruler" aria-label="Timeline ruler — drag to scrub"><canvas></canvas><i class="ly-dot"></i></div>
    <div class="ly-bar" role="toolbar" aria-label="Lyrics tools">
      <button class="ly-assist" data-lyassist>${icon('feather')}<span><span class="lyl">Lyrics </span>Assistant</span></button>
      <span class="spacer"></span>
      <button class="chip toggle ${auto ? 'on' : ''}" data-lyauto aria-pressed="${auto}" title="Scroll the lyrics with the song while it plays or records">Auto-scroll</button>
      <button class="icon-btn sm" data-lysize="-2" aria-label="Smaller text"><b>A−</b></button><button class="icon-btn sm" data-lysize="2" aria-label="Bigger text"><b>A+</b></button>
    </div>
    <textarea class="ly-text" placeholder="Add lyrics/notes here..." aria-label="Lyrics and notes" spellcheck="true" autocapitalize="sentences"></textarea>
  </div>`;
  const t = $('.ly-text', main); t.value = txt;
  t.addEventListener('focus', () => { editing = false; });
  t.addEventListener('input', () => {
    if (!editing) { snapshotForUndo('Edit lyrics'); editing = true; } // one undo step per editing session
    app.project.lyrics = t.value; changed({ render: false });
  });
  t.addEventListener('blur', () => { editing = false; });
  $('[data-lyassist]', main).onclick = () => openLyricsAssistant(t);
  const view = $('.lyrics-view', main);
  $('[data-lyauto]', main).onclick = e => { const on = !app.settings.lyricsAutoScroll; app.saveSettings({ lyricsAutoScroll: on }); e.currentTarget.classList.toggle('on', on); e.currentTarget.setAttribute('aria-pressed', on); };
  main.querySelectorAll('[data-lysize]').forEach(b => { b.onclick = () => { const v = Math.max(14, Math.min(34, (app.settings.lyricsSize || 20) + Number(b.dataset.lysize))); app.saveSettings({ lyricsSize: v }); view.style.setProperty('--ly-size', v + 'px'); }; });
  // touching / scrolling the text pauses auto-scroll for a few seconds so you can read back or edit
  for (const ev of ['pointerdown', 'wheel', 'keydown', 'touchstart']) t.addEventListener(ev, () => { userScrollUntil = performance.now() + 4000; }, { passive: true });
  // drag the ruler to scrub
  const r = $('.ly-ruler', main);
  r.addEventListener('pointerdown', e => {
    r.setPointerCapture(e.pointerId); const x0 = e.clientX, t0 = engine.position, pps = app.settings.zoom || 60;
    const mv = ev => { engine.seek(Math.max(0, t0 - (ev.clientX - x0) / pps)); drawLyricsRuler(); };
    r.addEventListener('pointermove', mv); r.addEventListener('pointerup', () => r.removeEventListener('pointermove', mv), { once: true });
  });
  requestAnimationFrame(drawLyricsRuler);
}

/** bar ruler centred on the playhead (same zoom as the Tracks view) */
export function drawLyricsRuler() {
  const cv = document.querySelector('.ly-ruler canvas'); if (!cv || !app.project) return;
  const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight; if (!w) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const p = app.project, pps = app.settings.zoom || 60, bar = secPerBar(p.bpm, p.beatsPerBar, p.beatUnit), beat = bar / p.beatsPerBar, pos = engine.position;
  const t0 = pos - w / 2 / pps, t1 = pos + w / 2 / pps;
  g.strokeStyle = 'rgba(255,255,255,.55)'; g.fillStyle = 'rgba(255,255,255,.7)'; g.font = '10px system-ui, sans-serif'; g.lineWidth = 1;
  for (let k = Math.max(0, Math.floor(t0 / beat)); k * beat <= t1; k++) {
    const x = Math.round((k * beat - t0) * pps) + 0.5, isBar = k % p.beatsPerBar === 0;
    g.beginPath(); g.moveTo(x, isBar ? 2 : h * 0.55); g.lineTo(x, h - 1); g.stroke();
    if (isBar) g.fillText(String(k / p.beatsPerBar + 1), x + 3, 11);
  }
}

/** Lyrics Assistant: offline rhymes always; AI suggestions through the existing assistant (Edge Function) when available */
export async function openLyricsAssistant(ta) {
  const sel = ta && ta.selectionEnd > ta.selectionStart ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : '';
  const before = ta ? ta.value.slice(0, ta.selectionEnd || ta.value.length) : '';
  const line = before.split('\n').filter(l => l.trim()).pop() || '';
  const word = lastWord(sel || line);
  const s = sheet(`<div class="lyas">
    <section class="glass pad-box"><div class="row-gap"><b>${icon('feather')} Rhymes</b><small class="muted">offline · spelling-based, approximate · English + Filipino</small></div>
      <label class="ctl"><span>Word</span><input class="field" data-word value="${esc(word)}" placeholder="type a word" autocapitalize="off"></label><div data-rhymes></div></section>
    <section class="glass pad-box"><b>${icon('sparkle')} AI writing help</b><p class="small muted" data-aistate>Checking the AI assistant…</p>
      <div class="row-gap"><button class="btn sm" data-ai="next" disabled>Next lines</button><button class="btn sm" data-ai="rhymes" disabled>Rhymes for the line</button><button class="btn sm" data-ai="rewrite" disabled>${sel ? 'Rewrite selection' : 'Rewrite last line'}</button></div>
      <div data-aiout></div></section></div>`, { title: 'Lyrics Assistant' });
  const own = (app.project.lyrics || '').split(/[^A-Za-zÑñ'-]+/).filter(w => w.length > 2);
  const show = () => {
    const r = rhymesFor($('[data-word]', s.body).value, own), box = $('[data-rhymes]', s.body);
    if (!r.word) { box.innerHTML = '<p class="small muted">Type or select a word.</p>'; return; }
    const chips = list => list.map(w => `<button class="chip" data-ins="${esc(w)}">${esc(w)}</button>`).join('');
    box.innerHTML = `${r.perfect.length ? `<p class="small">Rhymes with <b>${esc(r.word)}</b></p><div class="chips">${chips(r.perfect)}</div>` : `<p class="small muted">No exact rhymes for “${esc(r.word)}” in the offline list.</p>`}${r.near.length ? `<p class="small">Near rhymes</p><div class="chips">${chips(r.near)}</div>` : ''}<p class="small muted">Tap a word to insert it at the cursor.</p>`;
  };
  $('[data-word]', s.body).oninput = show; show();
  const insert = text => {
    if (!ta) return; const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
    snapshotForUndo('Lyrics Assistant'); ta.value = ta.value.slice(0, a) + text + ta.value.slice(b); app.project.lyrics = ta.value; changed({ render: false });
    ta.selectionStart = ta.selectionEnd = a + text.length;
  };
  s.body.addEventListener('click', e => { const b = e.target.closest('[data-ins]'); if (b) { insert((ta && /\S$/.test(ta.value.slice(0, ta.selectionStart)) ? ' ' : '') + b.dataset.ins); toast(`Inserted “${b.dataset.ins}”`, 1200); } });
  // AI: honest availability (Local build / signed out / function missing / ok)
  let st = { ok: false, text: 'The AI assistant is unavailable in this build.' };
  try { const c = await import('../cloud.js'); st = await c.aiStatus(); } catch (e) { st = { ok: false, text: e.message || st.text }; }
  if (!s.el.isConnected) return;
  const online = st.ok && st.online !== false; // 1.7.3: offline help can't write lyrics
  $('[data-aistate]', s.body).textContent = online ? `${st.mode === 'free' ? 'Free AI' : 'Connected'}${st.model ? ' · ' + st.model : ''}. Your lyrics are sent to the assistant only when you tap a button.` : `${st.text} The offline rhyme helper above still works.`;
  s.body.querySelectorAll('[data-ai]').forEach(b => { b.disabled = !online; });
  if (!online) return;
  s.body.querySelectorAll('[data-ai]').forEach(b => b.onclick = async () => {
    const out = $('[data-aiout]', s.body), kind = b.dataset.ai, lyrics = (app.project.lyrics || '').slice(-3000);
    const q = { next: `Suggest the next 4 lines that continue these lyrics in the same language (English, Filipino or Taglish as written), keeping rhythm and rhyme. Lyrics so far:\n${lyrics}`, rhymes: `Give 12 rhymes or near rhymes (same language as the line) for the last word of this lyric line, then 3 alternative line endings: "${line}"`, rewrite: `Rewrite this lyric ${sel ? 'passage' : 'line'} 3 different ways, same meaning and language, singable, with stronger imagery: "${sel || line}"` }[kind];
    out.innerHTML = '<p class="small muted">Thinking…</p>';
    try {
      const { askAI } = await import('../cloud.js'); const j = await askAI('lyrics', q, { name: app.project.name, bpm: app.project.bpm, key: `${NOTE_NAMES[app.project.key]} ${SCALE_LABELS?.[app.project.scale] || app.project.scale}` });
      const text = String(j.reply || '').trim(); if (!text) throw new Error('The assistant returned nothing');
      out.innerHTML = `<pre class="ly-ai">${esc(text)}</pre><div class="row-gap"><button class="btn sm primary" data-put>Insert at cursor</button></div>`;
      $('[data-put]', out).onclick = () => { insert((ta.value && !ta.value.endsWith('\n') ? '\n' : '') + text.replace(/^["“]|["”]$/g, '') + '\n'); toast('Inserted'); };
    } catch (e) { out.innerHTML = `<p class="small">${esc(e.message || 'AI request failed')}</p>`; }
  });
}

/** Project tab: the song's settings in one place (each button uses the studio's existing action) */
export function renderProjectPanel(main) {
  const p = app.project, st = app.settings, ms = p.mastering;
  main.onclick = null; main.oninput = null; main.onchange = null;
  const row = (label, value, act, extra = '') => `<button class="pj-row" data-act="${act}" ${extra}><span>${label}</span><b>${value}</b>${icon('chevron')}</button>`;
  main.innerHTML = `<div class="project-view">
    <h2>Project</h2>
    ${row('Name', esc(p.name), 'rename')}
    ${row('Tempo', `${p.bpm} BPM`, 'bpm')}
    ${row('Time signature', `${p.beatsPerBar}/${p.beatUnit}`, 'sig')}
    ${row('Key', `${NOTE_NAMES[p.key]} ${esc(SCALE_LABELS?.[p.scale] || p.scale)}`, 'key')}
    ${row('Count-in', ['Off', '1 bar', '2 bars'][st.countIn] || 'Off', 'countin')}
    ${row('Metronome', engine.metronome ? 'On' : 'Off', 'metro')}
    ${row('Snap to grid', st.snap ? 'On' : 'Off', 'snap')}
    ${row('Input & recording', esc(st.inputLabel || 'Default microphone'), 'input')}
    ${row('Master effects', `${p.master.fx.filter(f => f.enabled).length} on`, 'masterfx')}
    <button class="pj-row" data-go="mastering"><span>Mastering</span><b>${ms.enabled ? `On · ${esc(ms.preset)}` : 'Off'}</b>${icon('chevron')}</button>
    ${row('Lyrics', p.lyrics ? `${p.lyrics.split(/\s+/).filter(Boolean).length} words` : 'Empty', 'lyricstab')}
    ${row('Track height', `${Math.round((st.trackScale || 1) * 100)} %`, 'vzoom')}
    ${row('Track headers', { auto: 'Auto (name + FX, folds while scrolling; tap for the Track mixer)', wide: 'Always full (M / S / volume in every lane)', compact: 'Always compact' }[st.trackHeader || 'auto'], 'headmode')}
    ${row('Export / share', 'WAV · MP3 · FLAC', 'export')}
    ${row('Publish music', 'Render → release on your profile', 'publish')}
    <p class="small muted">Tracks, lyrics and these settings are saved in the project automatically${p.cloud ? ' and synced to your cloud copy' : ''}.</p>
  </div>`;
  main.onclick = e => { const go = e.target.closest('[data-go]'); if (go) app.emit('navigate', go.dataset.go); };
}
