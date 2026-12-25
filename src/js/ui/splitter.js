// LumaLab Splitter: import a song or video, separate it into "Vocals" and "Others", play the stems with faders,
// mute/solo, speed, pitch and loop, see the detected BPM and key, export the stems (WAV/MP3) or send them to the Studio
// as two tracks. Recently imported songs are kept on this device (IndexedDB) until you delete them.
import { $, $$, esc, icon, toast, sheet, confirmDlg, fmtTime, fmtDate } from './dom.js';
import { app, newProject, commit, saveProject, engineOpts } from '../state.js';
import { store, audioRecord } from '../store/db.js';
import { engine } from '../audio/engine.js';
import { decodeMediaFile } from '../audio/media-import.js';
import { StemPlayer } from '../audio/stem-player.js';
import { encode } from '../audio/render.js';
import { shareOrDownload } from '../audio/native.js';
import { createTrack, addAudioClip, uid } from '../model/project.js';
import { MEDIA_ACCEPT, importErrorText, formatBytes, baseName } from '../model/media.js';
import { splitLimitSeconds, SPLIT, splitJobs, addPartial, splitterPoolSize } from '../dsp/splitter.js';
import { NOTE_NAMES } from '../dsp/scales.js';

export const STEM_COLORS = { vocals: '#f31b2c', others: '#3d8bff' };
const STEM_LABEL = { vocals: 'Vocals', others: 'Others' };
const player = new StemPlayer();
let root = null, current = null, worker = null, raf = 0, job = null, peaks = null;

const getWorker = () => (worker ??= new Worker(new URL('../audio/splitter-worker.js', import.meta.url), { type: 'module' }));
let reqId = 0;
function call(msg, transfer = [], onProgress) {
  const w = getWorker(), id = ++reqId;
  return new Promise((resolve, reject) => {
    const h = e => { const d = e.data; if (d.id !== id) return; if (d.progress) return onProgress?.(d.progress); w.removeEventListener('message', h); d.error ? reject(Object.assign(new Error(d.error), { code: d.code })) : resolve(d); };
    w.addEventListener('message', h); w.postMessage({ ...msg, id }, transfer);
  });
}

/* ---------- 1.6.7 parallel splitter: a pool of workers, each separating its own chunks of the song ---------- */
const newWorker = () => new Worker(new URL('../audio/splitter-worker.js', import.meta.url), { type: 'module' });
function callW(w, msg, transfer = [], onProgress) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    const h = e => { const d = e.data; if (d.id !== id) return; if (d.progress) return onProgress?.(d.progress); w.removeEventListener('message', h); w.removeEventListener('error', er); d.error ? reject(Object.assign(new Error(d.error), { code: d.code })) : resolve(d); };
    const er = ev => { w.removeEventListener('message', h); w.removeEventListener('error', er); reject(new Error(ev.message || 'Splitter worker failed')); };
    w.addEventListener('message', h); w.addEventListener('error', er); w.postMessage({ ...msg, id }, transfer);
  });
}
export const fmtEta = s => (!(s > 0) || !isFinite(s) ? '' : s < 60 ? `about ${Math.max(1, Math.round(s))} s left` : `about ${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s left`);

/**
 * Separate L/R with `size` workers in parallel. Worker 0 downloads/loads the model first (one download), the others then
 * load it from the cache. Jobs = model chunks (~12 s of audio each), handed to whichever worker is free; partial stems
 * are summed (exactly equal to a one-worker split). Reports progress with an ETA. `pool.workers` is kept for cancel.
 */
export async function poolSplit(L, R, { method = 'ai', fast = false, size = 2, sampleRate = SPLIT.sampleRate, onStage, pool = {} } = {}) {
  const len = L.length, jobs = splitJobs(len), n = Math.max(1, Math.min(size, jobs.length));
  const threads = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? Math.max(1, Math.floor(((navigator.hardwareConcurrency || 4) - 1) / n)) : 1;
  pool.workers = Array.from({ length: n }, newWorker);
  const t0 = performance.now();
  // analysis (tempo, key, stereo width) on its own worker while the model loads
  const aw = newWorker(); pool.workers.push(aw);
  const analysisP = callW(aw, { cmd: 'analyze', L: L.slice(), R: R.slice(), sampleRate }).finally(() => aw.terminate());
  onStage?.('model', 0);
  const first = await callW(pool.workers[0], { cmd: 'prepare', method, fast, threads }, [], ({ stage, p }) => onStage?.(stage, p));
  await Promise.all(pool.workers.slice(1, n).map(w => callW(w, { cmd: 'prepare', method, fast, threads })));
  const tl = performance.now(), loadMs = tl - t0;
  const out = { vocals: [new Float32Array(len), new Float32Array(len)], others: [new Float32Array(len), new Float32Array(len)] };
  let next = 0, done = 0;
  onStage?.('split', 0, '');
  const run = async w => {
    while (next < jobs.length) {
      const j = jobs[next++], l = L.slice(j.from, j.to), r = R.slice(j.from, j.to);
      const part = await callW(w, { cmd: 'chunk', method, fast, threads, sampleRate, L: l, R: r, base: j.from, total: len, range: j.range }, [l.buffer, r.buffer]);
      addPartial(out, part); done++;
      const el = (performance.now() - tl) / 1000, eta = done ? el / done * (jobs.length - done) : 0;
      onStage?.('split', done / jobs.length, fmtEta(eta));
    }
  };
  await Promise.all(pool.workers.slice(0, n).map(run));
  const a = await analysisP;
  for (const w of pool.workers) w.terminate(); pool.workers = [];
  return { vocals: out.vocals, others: out.others, analysis: a.analysis, width: a.width, method, fast, workers: n, threads: first.threads, loadMs: Math.round(loadMs), ms: Math.round(performance.now() - t0) };
}

export const bpmText = a => (a?.tempo?.confident && a.tempo.bpm ? `${Math.round(a.tempo.bpm)} BPM` : '— BPM');
export const keyText = a => (a?.key?.confident && a.key.key != null ? `${NOTE_NAMES[a.key.key]} ${a.key.mode}` : '— key');

export async function mountSplitter(el) {
  root = el;
  await engine.init(engineOpts());
  const items = await store.listSplits();
  el.innerHTML = `<div class="splitter">
    <header class="sec-head"><div><h1>${icon('stems')} Splitter</h1><p class="muted small">Separate the vocals from the music of any song — on this device, no limits.</p></div></header>
    <section class="sp-main" data-main></section>
    <section class="sp-recent"><div class="sec-head"><h2>Recently imported</h2></div><div data-recent>${recentHtml(items)}</div></section>
  </div>`;
  el.onclick = onClick;
  renderMain();
  cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
}
export function unmountSplitter() { cancelAnimationFrame(raf); raf = 0; player.pause(); }

const recentHtml = items => items.length ? items.map(it => `<div class="sp-item card ${current?.id === it.id ? 'current' : ''}">
    <button class="sp-open" data-open="${it.id}"><span class="sp-art">${icon('stems')}</span><span class="sp-meta"><b>${esc(it.name)}</b>
    <small class="muted">${fmtTime(it.duration, false)} · ${bpmText(it.analysis)} · ${keyText(it.analysis)} · ${it.method === 'ai' ? 'AI split' : 'Quick split'} · ${fmtDate(it.created)}</small></span></button>
    <button class="icon-btn sm danger" data-del="${it.id}" aria-label="Delete ${esc(it.name)}">${icon('trash')}</button></div>`).join('')
  : '<p class="muted small">Songs you split appear here, so you can come back to them.</p>';

async function refreshRecent() { const box = $('[data-recent]', root); if (box) box.innerHTML = recentHtml(await store.listSplits()); }

function renderMain() {
  const main = $('[data-main]', root); if (!main) return;
  if (job) {
    main.innerHTML = `<div class="sp-job card"><b data-jtitle>${esc(job.name)}</b><p class="small muted" data-jstage>Preparing…</p>
      <div class="progress"><i data-jbar style="width:0%"></i></div><div class="row-end"><button class="btn ghost sm" data-cancel>Cancel</button></div></div>`;
    return;
  }
  if (!current) {
    const lim = splitLimitSeconds(navigator.deviceMemory || 4), method = app.settings.splitMethod || 'ai';
    main.innerHTML = `<div class="sp-import card" data-drop>
      <div class="sp-import-ic">${icon('upload')}</div>
      <b>Import a song</b><small class="muted">MP3, WAV, M4A, FLAC, OGG — or the sound of an MP4/MOV/WebM video. Up to ${Math.round(lim / 60)} minutes on this device.</small>
      <label class="btn primary">${icon('importAudio')} Choose file<input type="file" accept="${MEDIA_ACCEPT}" hidden data-file></label>
      <div class="seg-tabs sp-method" role="radiogroup" aria-label="Split method">
        <button class="chip ${method === 'ai' ? 'on' : ''}" data-method="ai" role="radio" aria-checked="${method === 'ai'}">AI split · best quality</button>
        <button class="chip ${method === 'quick' ? 'on' : ''}" data-method="quick" role="radio" aria-checked="${method === 'quick'}">Quick split · karaoke-style</button></div>
      ${method === 'ai' ? `<label class="switch sp-fast"><input type="checkbox" data-fast ${app.settings.splitFast ? 'checked' : ''}><span></span><b>Fast mode</b> <small class="muted">vocals model only — about 2× faster, slightly less clean instrumental</small></label>` : ''}
      <p class="small muted" data-mstatus>${method === 'ai' ? `AI split runs the open-source Spleeter model on this device, on several CPU cores in parallel. It needs a one-time ${app.settings.splitFast ? '50' : '90'} MB download (model + engine), then works offline.` : 'Quick split removes what is panned in the centre of a stereo mix. Instant and no download, but lower quality (bass and drums can leak into the vocals).'}</p>
    </div>`;
    const dz = $('[data-drop]', main);
    dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); }; dz.ondragleave = () => dz.classList.remove('over');
    dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) startSplit(f); };
    $('[data-file]', main).onchange = e => { const f = e.target.files[0]; if (f) startSplit(f); e.target.value = ''; };
    const fx = $('[data-fast]', main); if (fx) fx.onchange = () => { app.saveSettings({ splitFast: fx.checked }); renderMain(); };
    if (method === 'ai') call({ cmd: 'status', fast: !!app.settings.splitFast }).then(r => { const s = r.status, el = $('[data-mstatus]', main); if (el && s.cached) el.innerHTML = `AI split runs the open-source Spleeter model on this device. Model downloaded (${formatBytes(s.bytes)}) — works offline, on several CPU cores in parallel. <button class="link" data-delmodel>Remove it</button>`; }).catch(() => { });
    return;
  }
  const a = current.analysis, st = player.stems;
  main.innerHTML = `<div class="sp-player card">
    <div class="sp-head"><div><b class="sp-title">${esc(current.name)}</b><small class="muted">${current.method === 'ai' ? `AI split (Spleeter${current.fast ? ', fast' : ''})` : 'Quick split (karaoke-style)'} · ${fmtTime(current.duration, false)}</small></div>
      <span class="spacer"></span><span class="chip static" title="${a?.tempo?.bpm ? `Detected ${a.tempo.bpm} BPM (confidence ${Math.round((a.tempo.confidence || 0) * 100)}%)` : 'Tempo not detected'}">${bpmText(a)}</span>
      <span class="chip static" title="${a?.key?.name ? `Best match ${a.key.name} (confidence ${Math.round((a.key.confidence || 0) * 100)}%)` : 'Key not detected'}">${keyText(a)}</span></div>
    <div class="sp-faders">${['vocals', 'others'].map(k => `<div class="sp-strip" style="--c:${STEM_COLORS[k]}">
        <div class="vfader" role="slider" tabindex="0" aria-label="${STEM_LABEL[k]} volume" aria-valuemin="0" aria-valuemax="150" aria-valuenow="${Math.round(st[k].gain * 100)}" data-fader="${k}"><i class="vf-fill" style="height:${st[k].gain / 1.5 * 100}%"></i><i class="vf-knob" style="bottom:${st[k].gain / 1.5 * 100}%"></i></div>
        <small class="mono" data-db="${k}">${dbText(st[k].gain)}</small>
        <div class="ms"><button class="m ${st[k].mute ? 'on' : ''}" data-mute="${k}" aria-label="Mute ${STEM_LABEL[k]}">M</button><button class="s ${st[k].solo ? 'on' : ''}" data-solo="${k}" aria-label="Solo ${STEM_LABEL[k]}">S</button></div>
        <b>${STEM_LABEL[k]}</b></div>`).join('')}</div>
    <div class="sp-wave"><canvas data-wave aria-label="Waveform — tap or drag to seek"></canvas><div class="sp-times mono"><span data-pos>00:00</span><span>${fmtTime(current.duration, false)}</span></div></div>
    <div class="sp-ctrls">
      <label class="sp-ctl"><span>Speed</span><select class="field sm" data-speed>${[0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5].map(v => `<option value="${v}" ${v === player.speed ? 'selected' : ''}>${v.toFixed(2)}x</option>`).join('')}</select></label>
      <button class="chip toggle ${player.loop ? 'on' : ''}" data-loop aria-pressed="${player.loop}">${icon('loop')} Loop</button>
      <div class="sp-ctl sp-pitch"><span>Pitch</span><button class="icon-btn sm" data-pitch="-1" aria-label="Pitch down">−</button><b class="mono" data-st>${player.semitones > 0 ? '+' : ''}${player.semitones} st</b><button class="icon-btn sm" data-pitch="1" aria-label="Pitch up">+</button></div>
    </div>
    <div class="sp-transport"><button class="icon-btn" data-prev aria-label="Previous">${icon('prev')}</button><button class="icon-btn play big" data-play aria-label="Play">${icon(player.playing ? 'pause' : 'play')}</button><button class="icon-btn" data-next aria-label="Next">${icon('next')}</button></div>
    <div class="row-gap sp-actions"><button class="btn" data-export>${icon('download')} Export stems</button><button class="btn primary" data-studio>${icon('studio')} Open in Studio</button><button class="btn ghost" data-new>${icon('upload')} Split another</button></div>
  </div>`;
  bindFaders(main); drawWave();
}

const dbText = g => (g <= 0.0001 ? '−∞ dB' : `${(20 * Math.log10(g)).toFixed(1)} dB`);

function bindFaders(main) {
  for (const f of $$('[data-fader]', main)) {
    const k = f.dataset.fader;
    const set = g => { g = Math.max(0, Math.min(1.5, g)); player.setStem(k, { gain: g }); $('.vf-fill', f).style.height = `${g / 1.5 * 100}%`; $('.vf-knob', f).style.bottom = `${g / 1.5 * 100}%`; f.setAttribute('aria-valuenow', Math.round(g * 100)); $(`[data-db="${k}"]`, main).textContent = dbText(g); };
    const fromY = e => { const r = f.getBoundingClientRect(); set((1 - (e.clientY - r.top) / r.height) * 1.5); };
    f.onpointerdown = e => { f.setPointerCapture(e.pointerId); fromY(e); f.onpointermove = fromY; };
    f.onpointerup = f.onpointercancel = () => { f.onpointermove = null; };
    f.ondblclick = () => set(1);
    f.onkeydown = e => { const g = player.stems[k].gain; if (e.key === 'ArrowUp') set(g + 0.05); else if (e.key === 'ArrowDown') set(g - 0.05); else return; e.preventDefault(); };
  }
  const cv = $('[data-wave]', main); if (!cv) return;
  const seek = e => { const r = cv.getBoundingClientRect(); player.seek((e.clientX - r.left) / r.width * player.duration); };
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); seek(e); cv.onpointermove = seek; };
  cv.onpointerup = cv.onpointercancel = () => { cv.onpointermove = null; };
}

function computePeaks(bufV, bufO, n = 600) {
  const a = bufV.getChannelData(0), b = bufO.getChannelData(0), step = Math.max(1, Math.floor(a.length / n)), v = new Float32Array(n), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { let pv = 0, po = 0; for (let j = i * step, e = Math.min(a.length, j + step); j < e; j += 4) { pv = Math.max(pv, Math.abs(a[j])); po = Math.max(po, Math.abs(b[j])); } v[i] = pv; o[i] = po; }
  return { v, o };
}

function drawWave() {
  const cv = $('[data-wave]', root); if (!cv || !peaks) return;
  const dpr = Math.min(2, devicePixelRatio || 1), w = cv.clientWidth * dpr, h = cv.clientHeight * dpr; if (!w || !h) return;
  if (cv.width !== w) cv.width = w; if (cv.height !== h) cv.height = h;
  const g = cv.getContext('2d'), n = peaks.v.length, pos = player.duration ? player.position / player.duration : 0;
  g.clearRect(0, 0, w, h);
  const draw = (arr, color, alpha) => { g.fillStyle = color; g.globalAlpha = alpha; for (let i = 0; i < n; i++) { const x = i / n * w, bh = Math.max(1, arr[i] * h * 0.48); g.fillRect(x, h / 2 - bh, Math.max(1, w / n - 0.5), bh * 2); } };
  draw(peaks.o, STEM_COLORS.others, player.effectiveGain('others') ? 0.85 : 0.25);
  draw(peaks.v, STEM_COLORS.vocals, player.effectiveGain('vocals') ? 0.85 : 0.25);
  g.globalAlpha = 1; g.fillStyle = '#fff'; g.fillRect(pos * w - dpr / 2, 0, Math.max(1, dpr), h);
}

let lastDraw = 0;
function tick(t) {
  raf = requestAnimationFrame(tick);
  if (!root?.isConnected) { cancelAnimationFrame(raf); raf = 0; player.pause(); return; }
  if (!current || t - lastDraw < 50) return; lastDraw = t; // 20 fps is plenty for a scrubber
  const p = $('[data-pos]', root); if (p) p.textContent = fmtTime(player.position, false);
  drawWave();
}
player.addEventListener('ended', () => { const b = $('[data-play]', root); if (b) b.innerHTML = icon('play'); });

async function onClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.method) { app.saveSettings({ splitMethod: d.method }); renderMain(); return; }
  if (d.delmodel !== undefined) { if (await confirmDlg('Remove the AI model?', 'The model files are deleted from this device. They download again the next time you use AI split.', { ok: 'Remove' })) { await call({ cmd: 'delete' }); toast('AI model removed'); renderMain(); } return; }
  if (d.cancel !== undefined) { job?.cancel(); return; }
  if (d.open) return openItem(d.open);
  if (d.del) {
    const it = (await store.listSplits()).find(x => x.id === d.del); if (!it) return;
    if (!(await confirmDlg('Delete from Splitter?', `“${it.name}” and its stems are removed from this device. Projects you already sent the stems to keep them.`, { ok: 'Delete', danger: true }))) return;
    await store.deleteSplitRecord(it.id); await store.garbageCollect();
    if (current?.id === it.id) { player.stop(); current = null; peaks = null; renderMain(); }
    refreshRecent(); toast('Deleted'); return;
  }
  if (!current) return;
  if (d.mute) { player.setStem(d.mute, { mute: !player.stems[d.mute].mute }); b.classList.toggle('on', player.stems[d.mute].mute); return; }
  if (d.solo) { player.setStem(d.solo, { solo: !player.stems[d.solo].solo }); b.classList.toggle('on', player.stems[d.solo].solo); return; }
  if (d.play !== undefined) { await player.toggle(); b.innerHTML = icon(player.playing ? 'pause' : 'play'); return; }
  if (d.loop !== undefined) { player.setLoop(!player.loop); b.classList.toggle('on', player.loop); b.setAttribute('aria-pressed', player.loop); return; }
  if (d.pitch) { player.setPitch(player.semitones + Number(d.pitch)); $('[data-st]', root).textContent = `${player.semitones > 0 ? '+' : ''}${player.semitones} st`; return; }
  if (d.prev !== undefined || d.next !== undefined) {
    if (d.prev !== undefined && player.position > 3) return player.seek(0);
    const items = await store.listSplits(), i = items.findIndex(x => x.id === current.id), j = i + (d.next !== undefined ? 1 : -1);
    if (items[j]) { const was = player.playing; await openItem(items[j].id); if (was) { await player.play(0); $('[data-play]', root).innerHTML = icon('pause'); } } else player.seek(0);
    return;
  }
  if (d.export !== undefined) return exportSheet();
  if (d.studio !== undefined) return sendToStudio();
  if (d.new !== undefined) { player.stop(); current = null; peaks = null; renderMain(); refreshRecent(); }
}
document.addEventListener('change', e => { if (e.target.matches?.('[data-speed]') && root?.contains(e.target)) player.setSpeed(Number(e.target.value)); });

async function loadBuffer(id) { const b = await engine.loadAudio(id); if (!b) throw new Error('The stems of this song are missing'); return b; }
async function openItem(id) {
  const it = (await store.listSplits()).find(x => x.id === id); if (!it) return;
  try {
    const vocals = await loadBuffer(it.audio.vocals), others = await loadBuffer(it.audio.others);
    player.load({ vocals, others }); current = it; peaks = computePeaks(vocals, others); renderMain(); refreshRecent();
  } catch (e) { toast(e.message); }
}

/** decode (any audio or video), resample to 44.1 kHz stereo, separate in the worker, store, open */
async function startSplit(file, opts = {}) {
  if (job) return toast('A split is already running');
  const method = app.settings.splitMethod || 'ai', ctl = new AbortController();
  let cancelled = false; const pool = { workers: [] };
  job = { name: baseName(file.name), poolSize: opts.poolSize, cancel: () => { cancelled = true; ctl.abort(); worker?.terminate(); worker = null; for (const w of pool.workers) w.terminate(); pool.workers = []; job = null; renderMain(); toast('Split cancelled'); } };
  renderMain();
  const stage = (txt, p) => { const s = $('[data-jstage]', root), bar = $('[data-jbar]', root); if (s) s.textContent = txt; if (bar && p != null) bar.style.width = `${Math.round(p * 100)}%`; };
  try {
    player.pause();
    stage('Reading the file…', 0.02);
    const { buffer } = await decodeMediaFile(file, engine.ctx, { signal: ctl.signal, onProgress: (f, s) => stage(`${s || 'Decoding'}…`, f * 0.1) });
    if (cancelled) return;
    const lim = splitLimitSeconds(navigator.deviceMemory || 4);
    if (buffer.duration > lim + 1) throw new Error(`This song is ${fmtTime(buffer.duration, false)} long. On this device the Splitter handles up to ${Math.round(lim / 60)} minutes.`);
    stage('Preparing audio…', 0.1);
    const sr = SPLIT.sampleRate, off = new OfflineAudioContext(2, Math.ceil(buffer.duration * sr), sr), src = off.createBufferSource();
    src.buffer = buffer; src.connect(off.destination); src.start();
    const rendered = await off.startRendering(); if (cancelled) return;
    const L = rendered.getChannelData(0).slice(), R = (rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0)).slice();
    const fast = method === 'ai' && !!app.settings.splitFast;
    const names = { download: 'Downloading the AI model (one time)…', model: 'Starting the AI model…', split: method === 'ai' ? `Separating vocals (AI${fast ? ', fast' : ''})…` : 'Separating vocals (quick)…' };
    const span = { download: [0.12, 0.3], model: [0.3, 0.32], split: method === 'ai' ? [0.32, 0.97] : [0.12, 0.97] };
    const size = splitterPoolSize({ cores: navigator.hardwareConcurrency || 4, memoryGb: navigator.deviceMemory || 4, method, fast });
    let res;
    try {
      res = await poolSplit(L, R, { method, fast, size: job.poolSize || size, sampleRate: sr, pool,
        onStage: (s, p, eta) => { const [a, b] = span[s] || [0.1, 0.12]; stage(`${names[s] || s} ${s === 'split' || s === 'download' ? Math.round(p * 100) + '%' : ''}${eta ? ' · ' + eta : ''}`, a + (b - a) * p); } });
    } catch (err) {
      if (cancelled) return;
      for (const w of pool.workers || []) w.terminate();
      if (method === 'ai') { // model could not load (offline, storage) -> offer the quick split
        job = null; renderMain();
        if (await confirmDlg('AI split unavailable', `${err.message}. Use Quick split instead? It's instant and works offline, but sounds like karaoke-style separation (lower quality).`, { ok: 'Quick split' })) { app.saveSettings({ splitMethod: 'quick' }); return startSplit(file); }
        return;
      }
      throw err;
    }
    if (cancelled) return;
    stage('Saving…', 0.98);
    const id = uid('spl'), vid = id + '_vocals', oid = id + '_others';
    await store.putAudio(audioRecord(vid, `${job.name} — Vocals`, sr, res.vocals));
    await store.putAudio(audioRecord(oid, `${job.name} — Others`, sr, res.others));
    const rec = { id, name: job.name, created: Date.now(), duration: res.vocals[0].length / sr, sampleRate: sr, method: res.method, fast: !!res.fast, workers: res.workers, analysis: res.analysis, width: res.width, ms: res.ms, audio: { vocals: vid, others: oid } };
    await store.saveSplit(rec); store.persist();
    job = null;
    if (res.method === 'quick' && res.width < 0.02) toast('This file is (almost) mono, so Quick split cannot separate it — use AI split', 5000);
    else toast(`Split in ${(res.ms / 1000).toFixed(1)} s (${res.workers} parallel worker${res.workers === 1 ? '' : 's'})`);
    await openItem(id);
  } catch (err) {
    if (cancelled) return;
    console.error(err); job = null; renderMain();
    toast(err.code ? importErrorText(file.name, err, 'audio') : (err.message || 'Split failed'), 5000);
  }
}

function exportSheet() {
  const s = sheet(`<div class="dlg">
    <label class="ctl"><span>Stems</span><select class="field" data-which><option value="both">Vocals + Others (2 files)</option><option value="vocals">Vocals only</option><option value="others">Others (instrumental) only</option></select></label>
    <label class="ctl"><span>Format</span><select class="field" data-fmt><option value="wav24">WAV 24-bit</option><option value="wav16">WAV 16-bit</option><option value="mp3">MP3 320 kbps</option><option value="mp3-192">MP3 192 kbps</option></select></label>
    <p class="small muted">Exports the stems as separated (your fader, speed and pitch settings are for listening only).</p>
    <div class="row-end"><button class="btn primary" data-go>${icon('download')} Export</button></div><p class="small muted" data-status></p></div>`, { title: 'Export stems' });
  $('[data-go]', s.body).onclick = async () => {
    const which = $('[data-which]', s.body).value, f = $('[data-fmt]', s.body).value, status = $('[data-status]', s.body);
    const opts = f.startsWith('wav') ? { format: 'wav', bitDepth: f === 'wav16' ? 16 : 24 } : { format: 'mp3', kbps: f === 'mp3' ? 320 : 192 };
    const ext = opts.format === 'wav' ? 'wav' : 'mp3', list = which === 'both' ? ['vocals', 'others'] : [which];
    try {
      for (const k of list) {
        status.textContent = `Encoding ${STEM_LABEL[k]}…`;
        const blob = await encode(player.buffers[k], opts, x => { status.textContent = `Encoding ${STEM_LABEL[k]}… ${Math.round(x * 100)}%`; });
        await shareOrDownload(blob, `${current.name} - ${STEM_LABEL[k]}.${ext}`.replace(/[\\/:*?"<>|]/g, '_'));
      }
      status.textContent = 'Done'; toast('Stems exported'); s.close();
    } catch (err) { status.textContent = err.message; }
  };
}

/** new project with the two stems as tracks (Vocals red, Instrumental blue); tempo and key from the analysis when confident */
async function sendToStudio() {
  const it = current; player.pause();
  await newProject(`${it.name} (split)`);
  commit('Splitter stems', p => {
    const a = it.analysis;
    if (a?.tempo?.confident && a.tempo.bpm) p.bpm = Math.max(30, Math.min(300, Math.round(a.tempo.bpm)));
    if (a?.key?.confident && a.key.key != null) { p.key = a.key.key; p.scale = a.key.mode; }
    p.tracks = []; p.clips = [];
    const v = createTrack(p, 'audio', 'Vocals'); v.color = STEM_COLORS.vocals;
    const o = createTrack(p, 'audio', 'Instrumental'); o.color = STEM_COLORS.others;
    addAudioClip(p, v.id, it.audio.vocals, 0, it.duration, 'Vocals');
    addAudioClip(p, o.id, it.audio.others, 0, it.duration, 'Instrumental');
  });
  await saveProject({ quiet: true });
  app.emit('navigate', 'studio');
  toast('Stems added as two tracks');
}

// exposed for tests
export const __splitter = { player, get current() { return current; }, startSplit, openItem };
