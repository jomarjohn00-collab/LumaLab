// 1.8.5 Audio Stretch (like BandLab AudioStretch): open a song, a video's sound or a Studio track, slow it down or speed
// it up without changing the pitch (0.25×–2×), move the pitch without changing the tempo (−12…+12 st), see the note
// that is playing on a piano ruler, scrub a zoomed waveform under a fixed playhead, set markers and an A/B loop, then
// export a WAV or send the result to the Studio as a new track. Realtime playback: audio/stretch-worklet.js; export:
// stretchOffline — the same engine, so what you hear is what you get.
import { $, esc, icon, toast, sheet, menu, pickFiles, fmtTime } from './dom.js';
import { app, newProject } from '../state.js';
import { engine } from '../audio/engine.js';
import { decodeMediaFile } from '../audio/media-import.js';
import { renderFreeze } from '../audio/render.js';
import { shareOrDownload } from '../audio/native.js';
import { encodeWav } from '../dsp/wav.js';
import { yin } from '../dsp/yin.js';
import { MEDIA_ACCEPT, baseName } from '../model/media.js';
import { stretchOffline, snapSpeed, snapSemis, fmtSpeed, fmtSemis, noteOf, SPEED_MIN, SPEED_MAX, SPEED_STEP, SEMI_MIN, SEMI_MAX, SEMI_STEP } from '../dsp/stretch.js';

const go = v => app.emit('navigate', v);
const loaded = new WeakMap(); // AudioContext → addModule promise
const ZOOM_SPAN = 6; // seconds of source shown in the zoomed waveform
const BLK = 256;     // samples per waveform peak

/** load the stretch worklet into a context once */
export function ensureStretchWorklet(ctx) {
  if (!loaded.has(ctx)) loaded.set(ctx, ctx.audioWorklet.addModule(new URL('../audio/stretch-worklet.js', import.meta.url)));
  return loaded.get(ctx);
}
/** min/max peaks of the mono mix, one pair per BLK samples */
export function peaksOf(chans) {
  const n = chans[0].length, m = Math.ceil(n / BLK), lo = new Float32Array(m), hi = new Float32Array(m), C = chans.length;
  for (let b = 0; b < m; b++) {
    let a = 1, z = -1; const e = Math.min(n, (b + 1) * BLK);
    for (let i = b * BLK; i < e; i++) { let v = 0; for (let c = 0; c < C; c++) v += chans[c][i]; v /= C; if (v < a) a = v; if (v > z) z = v; }
    lo[b] = a; hi[b] = z;
  }
  return { lo, hi };
}
/** skip target: the previous/next marker (or loop point / start), else ±5 s */
export function skipTarget(pos, marks, dir, dur) {
  const pts = [0, ...marks, dur].sort((a, b) => a - b);
  if (dir < 0) { const p = pts.filter(t => t < pos - 0.4).pop(); return Math.max(0, p ?? pos - 5); }
  const p = pts.find(t => t > pos + 0.05); return Math.min(dur, p ?? pos + 5);
}

let S = null; // the open screen

export function openStretch({ trackId } = {}) {
  if (S) { S.sheet.el.querySelector('.sheet')?.focus?.(); return S; }
  const s = sheet(`<div class="ast" data-ast>
    <div class="ast-top"><h1>Audio Stretch</h1><button class="btn ghost sm" data-open>${icon('upload')} Open</button></div>
    <div class="ast-file" data-name>No audio yet</div>
    <div class="ast-empty" data-empty><b>Open a song to practice with</b><small class="muted">Audio file, the sound of a video, or a track from your project. Change the speed without changing the pitch — or the key without changing the speed.</small>
      <div class="ast-actions" style="justify-content:center"><button class="btn primary" data-src="file">${icon('fileUp')} Audio or video</button>${app.project?.tracks?.some(t => t.type === 'audio') ? `<button class="btn ghost" data-src="track">${icon('stems')} Project track</button>` : ''}</div></div>
    <div data-main hidden style="display:grid;gap:10px">
      <div class="ast-keys"><canvas data-keys></canvas><span class="ast-note" data-note>–</span></div>
      <div class="ast-zoom" data-zoom><canvas></canvas></div>
      <div class="ast-time"><span data-pos>00:00.0</span><span data-out></span><span data-dur>00:00.0</span></div>
      <div class="ast-overview" data-ov><canvas></canvas></div>
      <div class="ast-marks"><button class="chip" data-mark>${icon('plus')} Marker</button><button class="chip" data-a>A</button><button class="chip" data-b>B</button><button class="chip" data-loop>Loop</button><span data-marklist style="display:contents"></span></div>
      <div class="ast-ctl">
        <div class="ast-box"><h2>Speed <small class="muted">pitch stays</small></h2><button class="ast-val link" data-speedv title="Reset">1.00x</button>
          <div class="ast-step"><button data-sp="-1" aria-label="Slower">−</button><input type="range" data-speed min="${SPEED_MIN}" max="${SPEED_MAX}" step="${SPEED_STEP}" value="1" aria-label="Speed"><button data-sp="1" aria-label="Faster">+</button></div></div>
        <div class="ast-box"><h2>Pitch <small class="muted">tempo stays</small></h2><button class="ast-val link" data-semiv title="Reset">0.00 st</button>
          <div class="ast-step"><button data-st="-1" aria-label="Pitch down">♭</button><input type="range" data-semis min="${SEMI_MIN}" max="${SEMI_MAX}" step="${SEMI_STEP}" value="0" aria-label="Pitch"><button data-st="1" aria-label="Pitch up">♯</button></div></div>
      </div>
      <div class="ast-transport"><button class="icon-btn" data-skip="-1" aria-label="Skip back">${icon('prev')}</button><button class="ast-play" data-play aria-label="Play">${icon('play')}</button><button class="icon-btn" data-skip="1" aria-label="Skip forward">${icon('next')}</button></div>
      <div class="ast-actions"><button class="btn ghost" data-export>${icon('download')} Export WAV</button><button class="btn primary" data-send>${icon('plus')} Send to studio</button></div>
    </div>
    <div class="ast-status" data-status></div>
  </div>`, { title: 'Audio Stretch', full: true, cls: 'ast-sheet', key: 'stretch', onClose: () => close() });
  const el = s.body;
  S = { sheet: s, el, chans: null, sr: 48000, dur: 0, name: '', speed: 1, semis: 0, marks: [], A: null, B: null, loop: false, pos: 0, playing: false, node: null, peaks: null, raf: 0, note: null, lastPitch: 0, scratch: new Float32Array(2048) };
  const st = S, q = k => $(`[data-${k}]`, el), status = m => (q('status').textContent = m || '');

  const post = m => st.node?.port.postMessage(m);
  async function ensureNode() {
    await engine.init(); await engine.resume();
    const ctx = engine.ctx; await ensureStretchWorklet(ctx);
    if (!st.node) {
      st.node = new AudioWorkletNode(ctx, 'luma-stretch', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      st.node.connect(ctx.destination);
      st.node.port.onmessage = ({ data: d }) => { if (d.pos != null && st.playing) st.pos = d.pos; if (d.ended) { setPlaying(false); st.pos = st.dur; } };
      st.sentSrc = null;
    }
    if (st.sentSrc !== st.chans) { post({ source: st.chans.map(c => c.slice()) }); st.sentSrc = st.chans; }
    post({ params: { speed: st.speed, semis: st.semis }, loop: loopRange() });
  }
  const loopRange = () => (st.loop && st.A != null && st.B != null && st.B - st.A > 0.1 ? [st.A, st.B] : null);

  async function setSource(chans, sr, name) {
    setPlaying(false);
    st.chans = chans; st.sr = sr; st.dur = chans[0].length / sr; st.name = name; st.pos = 0; st.marks = []; st.A = st.B = null; st.loop = false;
    st.peaks = peaksOf(chans);
    q('name').textContent = name; q('empty').hidden = true; q('main').hidden = false; q('dur').textContent = fmtTime(st.dur);
    renderMarks(); status(''); draw();
    try { await ensureNode(); } catch (e) { console.error(e); status('Playback is not available on this device: ' + (e.message || e)); }
  }
  async function fromFile(fp) {
    const file = (await fp)?.[0]; if (!file) return;
    status(`Opening ${file.name}…`);
    try {
      await engine.init(); await engine.resume();
      const r = await decodeMediaFile(file, engine.ctx, { onProgress: f => status(`Opening ${file.name}… ${Math.round(f * 100)} %`) });
      const b = r.buffer, chans = Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i).slice());
      await setSource(chans, b.sampleRate, baseName(file.name));
    } catch (e) { console.error(e); status(e.message || 'Could not open this file'); }
  }
  async function fromTrack(id) {
    const t = app.project?.tracks.find(x => x.id === id); if (!t) return;
    status(`Rendering “${t.name}”…`);
    try {
      await engine.init();
      const b = await renderFreeze(app.project, id, { sampleRate: engine.ctx?.sampleRate || 48000 });
      await setSource([b.getChannelData(0).slice(), b.getChannelData(Math.min(1, b.numberOfChannels - 1)).slice()], b.sampleRate, `${app.project.name} · ${t.name}`);
    } catch (e) { console.error(e); status(e.message || 'Could not render this track'); }
  }
  function pickTrack(anchor) {
    const ts = (app.project?.tracks || []).filter(t => t.type === 'audio' && app.project.clips.some(c => c.trackId === t.id));
    if (!ts.length) return toast('This project has no audio tracks with clips');
    menu(anchor, ts.map(t => ({ label: t.name, icon: 'wave', action: () => fromTrack(t.id) })));
  }

  function setPlaying(on) {
    if (on && !st.chans) return;
    st.playing = !!on;
    const b = q('play'); if (b) { b.innerHTML = icon(on ? 'pause' : 'play'); b.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
    if (on) {
      document.dispatchEvent(new Event('lumalab:stop')); // the Studio transport stops: one player at a time
      if (st.pos >= st.dur - 0.05) st.pos = loopRange()?.[0] ?? 0;
      ensureNode().then(() => post({ seek: st.pos, playing: true })).catch(e => { status(e.message); st.playing = false; });
    } else post({ playing: false });
  }
  function seek(t) {
    st.pos = Math.max(0, Math.min(st.dur, t));
    if (st.node) post({ seek: st.pos });
    draw();
  }
  function setSpeed(v) { st.speed = snapSpeed(v); q('speed').value = st.speed; q('speedv').textContent = fmtSpeed(st.speed); post({ params: { speed: st.speed } }); draw(); }
  function setSemis(v) { st.semis = snapSemis(v); q('semis').value = st.semis; q('semiv').textContent = fmtSemis(st.semis); post({ params: { semis: st.semis } }); st.lastPitch = 0; }
  function setLoopPts() {
    if (st.A != null && st.B != null && st.B < st.A) [st.A, st.B] = [st.B, st.A];
    post({ loop: loopRange() });
    q('a').classList.toggle('on', st.A != null); q('b').classList.toggle('on', st.B != null); q('loop').classList.toggle('on', !!loopRange());
    draw();
  }
  function renderMarks() {
    q('marklist').innerHTML = st.marks.map((t, i) => `<button class="chip" data-jump="${i}" title="Long-press to remove">${i + 1} · ${fmtTime(t)}</button>`).join('');
    setLoopPts();
  }

  // ---------- drawing ----------
  const fit = cv => { const d = devicePixelRatio || 1, w = Math.max(1, Math.round(cv.clientWidth * d)), h = Math.max(1, Math.round(cv.clientHeight * d)); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } return { w, h, d }; };
  const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
  function wave(cv, t0, t1, playX) {
    const { w, h, d } = fit(cv), g = cv.getContext('2d'), p = st.peaks, acc = css('--accent', '#7C6CFF');
    g.clearRect(0, 0, w, h); if (!p) return;
    const toX = t => ((t - t0) / (t1 - t0)) * w, lp = loopRange() || (st.A != null && st.B != null ? [st.A, st.B] : null);
    if (lp) { g.fillStyle = 'rgba(124,108,255,.22)'; g.fillRect(toX(lp[0]), 0, toX(lp[1]) - toX(lp[0]), h); }
    const bps = st.sr / BLK, mid = h / 2;
    g.fillStyle = '#8C93A5';
    for (let x = 0; x < w; x++) {
      const a = Math.floor((t0 + (x / w) * (t1 - t0)) * bps), b = Math.max(a + 1, Math.floor((t0 + ((x + 1) / w) * (t1 - t0)) * bps));
      if (b <= 0 || a >= p.lo.length) continue;
      let lo = 0, hi = 0; for (let i = Math.max(0, a); i < Math.min(p.lo.length, b); i++) { if (p.lo[i] < lo) lo = p.lo[i]; if (p.hi[i] > hi) hi = p.hi[i]; }
      g.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95));
    }
    g.fillStyle = '#ffb020';
    for (const t of st.marks) g.fillRect(toX(t) - d, 0, 2 * d, h);
    g.fillStyle = '#2bd98f';
    for (const t of [st.A, st.B]) if (t != null) g.fillRect(toX(t) - d, 0, 2 * d, h);
    g.fillStyle = acc; g.fillRect((playX ?? toX(st.pos)) - d, 0, 2 * d, h);
  }
  function keys() {
    const cv = q('keys'), { w, h } = fit(cv), g = cv.getContext('2d');
    const center = st.note?.midi ?? 60, lo = center - 12, n = 25, kw = w / n;
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < n; i++) {
      const m = lo + i, black = [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12), on = st.note && m === st.note.midi;
      g.fillStyle = on ? css('--accent', '#7C6CFF') : black ? '#202532' : '#F2F4F8';
      g.fillRect(i * kw + 0.5, 0, kw - 1, black ? h * 0.75 : h);
      if (((m % 12) + 12) % 12 === 0) { g.fillStyle = '#5b6275'; g.font = `${Math.round(h * 0.3)}px sans-serif`; g.fillText('C' + (Math.floor(m / 12) - 1), i * kw + 2, h - 3); }
    }
  }
  function detect() {
    if (!st.chans) return;
    const a = Math.floor(st.pos * st.sr), buf = st.scratch, C = st.chans.length;
    if (a + buf.length > st.chans[0].length) { st.note = null; return; }
    for (let i = 0; i < buf.length; i++) { let v = 0; for (let c = 0; c < C; c++) v += st.chans[c][a + i]; buf[i] = v / C; }
    const f = yin(buf, st.sr, { minFreq: 60, maxFreq: 1100 }).freq;
    st.note = f > 0 ? noteOf(f * Math.pow(2, st.semis / 12)) : null;
  }
  function draw() {
    if (!st.chans) return;
    const z = $('canvas', q('zoom')), ov = $('canvas', q('ov'));
    wave(z, st.pos - ZOOM_SPAN / 2, st.pos + ZOOM_SPAN / 2, z.width / 2); // fixed playhead in the middle
    wave(ov, 0, st.dur);
    q('pos').textContent = fmtTime(st.pos);
    q('out').textContent = st.speed !== 1 ? `${fmtSpeed(st.speed)} · ${fmtTime((st.dur - st.pos) / st.speed)} left` : '';
    q('note').textContent = st.note ? `${st.note.name} ${st.note.cents >= 0 ? '+' : ''}${st.note.cents}¢` : '–';
    keys();
  }
  const loop = ts => {
    if (!S) return;
    if (ts - st.lastPitch > 100) { st.lastPitch = ts; detect(); }
    if (st.playing || st.dirty) { st.dirty = false; draw(); }
    st.raf = requestAnimationFrame(loop);
  };
  st.raf = requestAnimationFrame(loop);
  const ro = new ResizeObserver(() => draw()); ro.observe(el);

  // ---------- gestures ----------
  let drag = null;
  q('zoom').onpointerdown = e => { if (!st.chans) return; drag = { x: e.clientX, t: st.pos, was: st.playing }; e.currentTarget.setPointerCapture(e.pointerId); if (st.playing) setPlaying(false); };
  q('zoom').onpointermove = e => { if (!drag) return; const w = e.currentTarget.clientWidth || 1; st.pos = Math.max(0, Math.min(st.dur, drag.t - ((e.clientX - drag.x) / w) * ZOOM_SPAN)); st.dirty = true; };
  q('zoom').onpointerup = q('zoom').onpointercancel = () => { if (!drag) return; const was = drag.was; drag = null; seek(st.pos); if (was) setPlaying(true); };
  q('ov').onpointerdown = e => { if (!st.chans) return; const r = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * st.dur); };

  // ---------- buttons ----------
  q('speed').oninput = e => setSpeed(e.target.value);
  q('semis').oninput = e => setSemis(e.target.value);
  let press = 0;
  el.addEventListener('pointerdown', e => { const j = e.target.closest('[data-jump]'); if (j) press = setTimeout(() => { st.marks.splice(+j.dataset.jump, 1); press = -1; renderMarks(); toast('Marker removed'); }, 600); });
  el.addEventListener('pointerup', () => { if (press > 0) clearTimeout(press); });
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if ('open' in d) return pickSource(b);
    if (d.src === 'file') return fromFile(pickFiles({ accept: MEDIA_ACCEPT }));
    if (d.src === 'track') return pickTrack(b);
    if ('play' in d) return setPlaying(!st.playing);
    if (d.skip) return seek(skipTarget(st.pos, [...st.marks, ...(st.A != null ? [st.A] : []), ...(st.B != null ? [st.B] : [])], +d.skip, st.dur));
    if (d.sp) return setSpeed(st.speed + +d.sp * SPEED_STEP);
    if (d.st) return setSemis(st.semis + +d.st * SEMI_STEP);
    if ('speedv' in d) return setSpeed(1);
    if ('semiv' in d) return setSemis(0);
    if ('mark' in d) { if (!st.marks.some(t => Math.abs(t - st.pos) < 0.05)) st.marks.push(st.pos); st.marks.sort((a, b) => a - b); return renderMarks(); }
    if (d.jump != null) { if (press === -1) { press = 0; return; } return seek(st.marks[+d.jump] ?? st.pos); }
    if ('a' in d) { st.A = st.A != null && Math.abs(st.A - st.pos) < 0.05 ? null : st.pos; return setLoopPts(); }
    if ('b' in d) { st.B = st.B != null && Math.abs(st.B - st.pos) < 0.05 ? null : st.pos; if (st.A != null && st.B != null) st.loop = true; return setLoopPts(); }
    if ('loop' in d) { if (st.A == null || st.B == null) return toast('Set A and B first'); st.loop = !st.loop; return setLoopPts(); }
    if ('export' in d) return exportWav();
    if ('send' in d) return sendToStudio();
  };
  function pickSource(anchor) {
    const items = [{ label: 'Audio or video file', icon: 'fileUp', action: () => fromFile(pickFiles({ accept: MEDIA_ACCEPT })) }];
    if (app.project?.tracks?.some(t => t.type === 'audio')) items.push({ label: 'Track from this project', icon: 'stems', action: () => pickTrack(anchor) });
    menu(anchor, items);
  }

  // ---------- export ----------
  async function render() {
    const lp = loopRange(), start = lp?.[0] ?? 0, end = lp?.[1] ?? st.dur;
    status(`Rendering ${fmtSpeed(st.speed)} · ${fmtSemis(st.semis)}…`);
    await new Promise(r => setTimeout(r, 30)); // let the status paint
    const out = stretchOffline(st.chans, st.sr, { speed: st.speed, semis: st.semis, start, end });
    const tag = `${st.speed !== 1 ? ` ${fmtSpeed(st.speed)}` : ''}${st.semis ? ` ${st.semis > 0 ? '+' : ''}${st.semis}st` : ''}`;
    return { blob: new Blob([encodeWav(out, st.sr, 16)], { type: 'audio/wav' }), name: `${st.name}${tag || ' stretch'}`.replace(/[\\/:*?"<>|]/g, '_') };
  }
  async function exportWav() {
    if (!st.chans) return;
    try { const { blob, name } = await render(); await shareOrDownload(blob, `${name}.wav`); status(`Exported ${name}.wav`); } catch (e) { console.error(e); status(e.message || 'Export failed'); }
  }
  async function sendToStudio() {
    if (!st.chans) return;
    try {
      const { blob, name } = await render();
      setPlaying(false);
      if (!app.project) await newProject(name);
      const m = await import('./studio.js');
      await m.importAudioFile(new File([blob], `${name}.wav`, { type: 'audio/wav' }), { newTrack: true });
      status('Added to the Studio as a new track'); s.close(); go('studio');
    } catch (e) { console.error(e); status(e.message || 'Could not send to the Studio'); }
  }

  function close() {
    if (!S) return;
    cancelAnimationFrame(st.raf); ro.disconnect();
    try { st.node?.port.postMessage({ playing: false }); st.node?.disconnect(); } catch { /* */ }
    S = null;
  }
  // test hook (browser tests read the state; nothing in the app uses it)
  window.__stretch = { state: () => ({ speed: st.speed, semis: st.semis, pos: st.pos, dur: st.dur, playing: st.playing, marks: [...st.marks], A: st.A, B: st.B, loop: !!loopRange(), note: st.note?.name || null }), setSource, seek, render };
  if (trackId) fromTrack(trackId);
  return S;
}
export const closeStretch = () => S?.sheet.close();
