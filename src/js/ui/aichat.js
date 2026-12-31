// 1.7.9 LumaLab AI — a chat like the reference's assistant: idea tiles (Make a beat · Chord idea · Write lyrics ·
// Hip Hop vocal · Clean my vocal · Master my song), prompt chips, a message thread and a composer. The tiles and the
// buttons in replies are real actions on the open project (they add tracks, apply a Vocal Style, clean a clip, open
// Mastering, put lyrics in the Lyrics tab) and each one is a single undo step. Questions go through the same fallback
// chain as before: your key → the server function → the free AI (opt-in) → offline help (cloud.js askAI).
// 1.8.3: typed requests that change the project ("set the BPM to 92", "apply Ocean to vocals", "mute the drums",
// "add a bass track", "rename track 1 to Hook", "vocals volume 80%", "master it with Warm") are applied first, each one
// undo step (model/ai-actions.js); then the song-starter intents; then the AI answer chain, in the same order as before.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, commit, track, undo } from '../state.js';
import { askAI, aiStatus, aiSettings } from '../cloud.js';
import { NOTE_NAMES } from '../dsp/scales.js';
import { IDEA_GENRES, ideaGenre, lyricIdea, intentOf } from '../model/songstarter.js';
import { VOCAL_STYLES, setTuneStyle, HIPHOP_STYLE_IDS, findTuneStyle } from '../model/tune.js';
import { parseAction, checkAction, applyAction, actionLabel } from '../model/ai-actions.js';

export const AI_TILES = [
  ['beat', 'drums', 'Make a beat', 'Drums in your tempo'],
  ['chords', 'keys', 'Chord idea', 'Chords + bass in your key'],
  ['lyrics', 'edit', 'Write lyrics', 'A verse to start from'],
  ['vocal', 'mic', 'Hip Hop vocal', 'One-tap rap vocal sound'],
  ['clean', 'denoise', 'Clean my vocal', 'Remove noise from a take'],
  ['master', 'master', 'Master my song', 'Loud, clear and balanced'],
];
export const AI_PROMPTS = ['How do I hear myself while recording?', 'My voice sounds muddy', 'Set the BPM to 90', 'Master it with Warm', 'What does a de-esser do?', 'How loud should my song be?'];
const projectCtx = async () => { try { return (await import('./account.js')).projectContext(); } catch { return null; } };
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^#+\s*(.+)$/gm, '<b>$1</b>').replace(/^\s*[-*]\s+/gm, '• ').replace(/\n/g, '<br>');
const songKey = () => (app.project ? `${NOTE_NAMES[app.project.key || 0]} ${app.project.scale === 'minor' ? 'minor' : 'major'}` : '');

export function openAIChat({ task = 'help', clipId = null } = {}) {
  const cfg = aiSettings.get();
  const s = sheet(`<div class="dlg assistant aic">
      <div class="aic-top"><span class="aic-av">${icon('sparkle')}</span><div><b>LumaLab AI</b><p class="small" data-st>Checking…</p></div></div>
      <div class="aic-tiles" role="list">${AI_TILES.map(([k, ic, l, sub]) => `<button class="aic-tile" data-tile="${k}" role="listitem"><span class="aic-ti">${icon(ic)}</span><b>${l}</b><small>${sub}</small></button>`).join('')}</div>
      <div class="aic-thread" data-out aria-live="polite"><div class="aic-msg ai"><p>Hi! I can start a song with you — a beat, chords, lyrics — fix your vocal sound, or answer any question about LumaLab. Tap an idea or ask me anything.</p></div></div>
      <div class="aic-prompts">${AI_PROMPTS.map(q => `<button class="chip" data-prompt="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <form class="aic-compose" data-form><textarea class="field" rows="1" maxlength="800" data-q placeholder="Ask LumaLab AI…" aria-label="Message"></textarea><button class="aic-send" data-ask aria-label="Send">${icon('send')}</button></form>
      <details class="ai-set"><summary class="small">AI settings</summary>
        <label class="ctl"><span>Answer with</span><select class="field" data-prov>
          <option value="auto" ${cfg.provider !== 'offline' ? 'selected' : ''}>Best available (your key → server → free AI → offline help)</option>
          <option value="offline" ${cfg.provider === 'offline' ? 'selected' : ''}>Offline help only (no internet)</option></select></label>
        <label class="switch"><input type="checkbox" role="switch" data-free ${cfg.free === true ? 'checked' : ''}><span></span>Use the free public AI when there's no key (opt-in: your question is sent to the public pollinations.ai service)</label>
        <label class="ctl"><span>Your API key <small class="muted">(optional — OpenRouter or any OpenAI-compatible service; stored only on this device)</small></span><input class="field" type="password" data-key autocomplete="off" placeholder="sk-or-…" value="${esc(cfg.key || '')}"></label>
        <label class="ctl"><span>Endpoint <small class="muted">(empty = OpenRouter)</small></span><input class="field" data-url placeholder="https://openrouter.ai/api/v1/chat/completions" value="${esc(cfg.url || '')}"></label>
        <label class="ctl"><span>Model <small class="muted">(empty = automatic)</small></span><input class="field" data-model placeholder="openrouter/auto" value="${esc(cfg.model || '')}"></label>
        <div class="row-end"><button type="button" class="btn sm ghost" data-clearkey>Remove key</button><button type="button" class="btn sm primary" data-saveai>Save</button></div>
        <p class="small muted">Your question and a summary of the open project (track names, effects, tempo, key — no audio) are sent to the AI service shown above; offline help never leaves the device.</p>
      </details></div>`, { title: 'LumaLab AI', full: true, cls: 'aic-sheet' });
  const body = s.body, thread = $('[data-out]', body), q = $('[data-q]', body);
  const status = async () => { const r = await aiStatus(); const el = $('[data-st]', body); if (el) { el.textContent = r.online ? 'Online · ' + (r.mode === 'key' ? 'your key' : r.mode === 'edge' ? 'server' : 'free AI') : 'Offline help + on-device tools'; el.className = 'small ' + (r.online ? 'ok' : 'muted'); el.title = r.text; } };
  status();
  const scroll = () => requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  const say = (who, html) => { const d = document.createElement('div'); d.className = `aic-msg ${who}`; d.innerHTML = html; thread.appendChild(d); scroll(); return d; };
  const needProject = () => { if (app.project) return true; say('ai', '<p>Open or create a project first — then I can put ideas straight into it.</p>'); return false; };
  const genreChips = act => `<div class="aic-chips">${IDEA_GENRES.map(g => `<button class="chip" data-do="${act}" data-genre="${g.id}">${g.name}</button>`).join('')}</div>`;
  const audioTrack = () => { const t = track(app.selectedTrack); return t?.type === 'audio' ? t : app.project?.tracks.find(x => x.type === 'audio') || null; };
  const clipFor = t => { const cs = app.project.clips.filter(c => c.kind === 'audio' && (!t || c.trackId === t.id)); return cs.find(c => c.id === (clipId || app.selectedClip)) || cs[0] || null; };

  async function act(kind, o = {}) {
    if (kind === 'beat') {
      if (!o.genre) return say('ai', `<p>Which vibe? I'll make it at ${app.project?.bpm || 100} BPM.</p>${genreChips('beat')}`);
      if (!needProject()) return;
      const { addBeatIdea } = await import('./clipai.js'); const g = ideaGenre(o.genre);
      addBeatIdea(g.id, { at: 0, cover: 0 });
      return say('ai', `<p>Added a <b>${g.name}</b> beat on a new Drums track — 2 bars, ${g.name} kit${g.swing ? ', with swing' : ''}. Open the Beat Maker to change any step.</p><div class="aic-chips"><button class="chip" data-do="openbeat">Open Beat Maker</button><button class="chip" data-do="chords" data-genre="${g.id}">Add chords too</button><button class="chip" data-do="undo">Undo</button></div>`);
    }
    if (kind === 'chords') {
      if (!o.genre) return say('ai', `<p>Chords in ${esc(songKey() || 'your key')} — pick a style:</p>${genreChips('chords')}`);
      if (!needProject()) return;
      const { addChordIdea } = await import('./clipai.js'); const idea = addChordIdea(o.genre);
      return say('ai', `<p>Added <b>${esc(idea.names.join(' – '))}</b> (${esc(idea.chords.map(c => c.roman).join(' – '))}) in ${esc(songKey())} on a Chords track, with a bass line underneath.</p><div class="aic-chips"><button class="chip" data-do="beat" data-genre="${o.genre}">Add a beat</button><button class="chip" data-do="undo">Undo</button></div>`);
    }
    if (kind === 'lyrics') {
      if (!o.topic) return say('ai', `<p>What's the song about? Type it, or pick one:</p><div class="aic-chips">${[['hustle', 'Hustle'], ['love', 'Love'], ['party', 'Party'], ['pain', 'Heartbreak']].map(([k, l]) => `<button class="chip" data-do="lyrics" data-topic="${k === 'pain' ? 'sad and alone' : k}">${l}</button>`).join('')}</div>`);
      const wait = say('ai', '<p class="muted">Writing…</p>');
      let lines = null, via = '';
      try { const j = await askAI('lyrics', `Write 4 to 8 lines for a song about: ${o.topic}`, await projectCtx()); lines = String(j.reply || '').split('\n').map(x => x.replace(/^\s*[-*•\d.]+\s*/, '').trim()).filter(Boolean).slice(0, 12); via = { key: 'your key', edge: 'server', free: 'free AI' }[j.via] || ''; }
      catch { /* offline: on-device starter below */ }
      if (!lines?.length) { lines = lyricIdea(o.topic, Date.now() % 97).lines; via = 'on-device starter'; }
      wait.innerHTML = `<p>${lines.map(esc).join('<br>')}</p><p class="small muted">— ${esc(via)}</p><div class="aic-chips"><button class="chip" data-do="addlyrics">Add to Lyrics</button><button class="chip" data-do="lyrics" data-topic="${esc(o.topic)}">Another one</button></div>`;
      wait.dataset.lyrics = lines.join('\n'); scroll(); return;
    }
    if (kind === 'addlyrics') {
      if (!needProject()) return; const txt = o.text || '';
      commit('Lyrics from AI', p => { p.lyrics = (p.lyrics ? p.lyrics.replace(/\s+$/, '') + '\n\n' : '') + txt; });
      return say('ai', '<p>Added to the <b>Lyrics</b> tab of this project.</p>');
    }
    if (kind === 'vocal') {
      const t = app.project && audioTrack();
      if (!t) { if (needProject()) say('ai', '<p>Add or record a vocal track first, then tap Hip Hop vocal again.</p>'); return; }
      if (!o.style) return say('ai', `<p>Pick a Hip Hop vocal for <b>${esc(t.name)}</b> (Tune + its own clean chain, your effects stay):</p><div class="aic-chips">${HIPHOP_STYLE_IDS.map(id => `<button class="chip" data-do="vocal" data-style="${id}">${esc(findTuneStyle(id).name)}</button>`).join('')}</div>`);
      const st = VOCAL_STYLES.find(x => x.id === o.style);
      commit(`Vocal Style · ${st.name}`, () => setTuneStyle(t, st.id, app.project));
      return say('ai', `<p><b>${esc(st.name)}</b> is on <b>${esc(t.name)}</b> — ${esc(st.desc)} Turn the Intensity knob in AutoPitch for more or less.</p><div class="aic-chips"><button class="chip" data-do="openstyles">Open Vocal Styles</button><button class="chip" data-do="undo">Undo</button></div>`);
    }
    if (kind === 'clean') {
      if (!needProject()) return; const c = clipFor(audioTrack());
      if (!c) return say('ai', '<p>There is no recorded audio to clean yet.</p>');
      const ct = await import('./cliptools.js'), { clipStats, autoCleanPlan } = await import('../dsp/clipops.js');
      const { sr, chans } = await ct.regionOf(c), plan = autoCleanPlan(clipStats(chans, sr));
      if (!plan.plan.length) return say('ai', `<p>“${esc(c.name || 'This clip')}” is already clean:</p><ul class="small">${plan.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`);
      for (const [op, p] of plan.plan) { const cur = app.project.clips.find(x => x.id === c.id); if (op === 'denoise') await ct.processClip(cur, 'denoise', p, 'Voice Cleaner', '(clean)'); if (op === 'normalize') await ct.normalizeClip(app.project.clips.find(x => x.id === c.id)); }
      return say('ai', `<p>Cleaned “${esc(c.name || 'clip')}” into a new take (the original is kept):</p><ul class="small">${plan.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul><div class="aic-chips"><button class="chip" data-do="undo">Undo</button></div>`);
    }
    if (kind === 'master') { if (!needProject()) return; s.close(); return import('./projectflow.js').then(m => m.masteringSheet()); }
    if (kind === 'openbeat') { s.close(); return import('./studio.js').then(m => m.openBeatMaker()); }
    if (kind === 'openstyles') { const t = audioTrack(); s.close(); if (t) return import('./vocalstyles.js').then(m => m.openVocalStyles(t.id)); return; }
    if (kind === 'undo') { undo(); return say('ai', '<p>Undone.</p>'); }
  }

  /** 1.8.3: a project action the assistant applies itself (tempo, key, vocal style, tracks, mute / solo, volume,
   *  mastering) — one commit = one undo step */
  function projectAction(a) {
    if (!needProject()) return;
    const o = { selected: app.selectedTrack, select: id => { app.selectedTrack = id; } }, chk = checkAction(app.project, a, o);
    if (!chk.ok) return say('ai', `<p>${esc(chk.reply)}</p>`);
    let reply = null;
    commit(actionLabel(a), p => { reply = applyAction(p, a, o); });
    if (reply == null) return say('ai', '<p>This project is read-only for you — duplicate it from the Library to edit a copy.</p>');
    return say('ai', `<p>${esc(reply)}</p><div class="aic-chips"><button class="chip" data-do="undo">Undo</button>${a.act === 'style' ? '<button class="chip" data-do="openstyles">Open Vocal Styles</button>' : ''}</div>`);
  }

  async function ask(text) {
    say('me', `<p>${esc(text)}</p>`);
    const pa = parseAction(text); if (pa) return projectAction(pa); // 1.8.3: project actions first
    const it = intentOf(text);
    if (it) return act(it.act, { genre: it.genre, topic: it.topic });
    const wait = say('ai', '<p class="muted">Thinking…</p>');
    try {
      const j = await askAI(task, text, await projectCtx());
      const via = { key: 'your key', edge: 'server', free: 'free AI', offline: 'offline help' }[j.via] || '';
      wait.innerHTML = `${j.note ? `<p class="small muted">${esc(j.note)}</p>` : ''}<p>${md(j.reply || '(no answer)')}</p>${via ? `<p class="small muted">— ${via}${j.model ? ' · ' + esc(j.model) : ''}</p>` : ''}`;
    } catch (err) { wait.innerHTML = `<p class="warn">${esc(err.message)}</p>`; }
    scroll();
  }

  body.addEventListener('click', async e => {
    const tile = e.target.closest('[data-tile]'); if (tile) { say('me', `<p>${esc(tile.querySelector('b').textContent)}</p>`); return act(tile.dataset.tile); }
    const d = e.target.closest('[data-do]');
    if (d) { const msg = d.closest('.aic-msg'); return act(d.dataset.do, { genre: d.dataset.genre, topic: d.dataset.topic, style: d.dataset.style, text: msg?.dataset.lyrics }); }
    const pr = e.target.closest('[data-prompt]'); if (pr) return ask(pr.dataset.prompt);
    if (e.target.closest('[data-saveai]')) { aiSettings.set({ provider: $('[data-prov]', body).value, free: $('[data-free]', body).checked, key: $('[data-key]', body).value.trim(), url: $('[data-url]', body).value.trim(), model: $('[data-model]', body).value.trim() }); toast('AI settings saved'); return status(); }
    if (e.target.closest('[data-clearkey]')) { aiSettings.clearKey(); $('[data-key]', body).value = ''; toast('Key removed from this device'); return status(); }
  });
  const send = () => { const v = q.value.trim(); if (!v) return; q.value = ''; q.style.height = ''; ask(v); };
  $('[data-form]', body).onsubmit = e => { e.preventDefault(); send(); };
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  q.addEventListener('input', () => { q.style.height = ''; q.style.height = Math.min(120, q.scrollHeight) + 'px'; });
  return { sheet: s, ask, act, el: body, tiles: () => $$('[data-tile]', body) };
}
