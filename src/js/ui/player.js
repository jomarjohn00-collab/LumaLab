// 1.6.9 persistent mini-player for published music (Home feed, release pages, profiles, Library). One <audio> element
// for the whole app, streamed from short-lived signed URLs (preload "none" until Play — light on low-end phones and
// mobile data). It sits above the bottom bar on every screen except the Studio, and never plays at the same time as the
// Studio: starting a song stops Studio playback, and pressing Play in the Studio pauses the song.
import { $, esc, icon, toast, h } from './dom.js';
import { fmtDur } from '../model/publishing.js';

let audio = null, bar = null, queue = [], idx = -1, current = null, playCounted = false, listeners = new Set();
const data = () => import('../releases.js');

function ensure() {
  if (audio) return;
  audio = new Audio(); audio.preload = 'none';
  bar = h(`<div class="mini-player" id="mini-player" hidden role="region" aria-label="Now playing">
    <button class="mp-art" data-mp="open" aria-label="Open release"><span></span></button>
    <button class="mp-meta" data-mp="open"><b></b><small></small></button>
    <button class="icon-btn mp-btn" data-mp="prev" aria-label="Previous">${icon('prev')}</button>
    <button class="icon-btn mp-btn mp-play" data-mp="toggle" aria-label="Play">${icon('play')}</button>
    <button class="icon-btn mp-btn" data-mp="next" aria-label="Next">${icon('next')}</button>
    <button class="icon-btn mp-btn" data-mp="close" aria-label="Close player">${icon('x')}</button>
    <i class="mp-prog"><i></i></i></div>`);
  document.getElementById('app')?.appendChild(bar);
  bar.onclick = e => {
    const b = e.target.closest('[data-mp]'); if (!b) return;
    const a = b.dataset.mp;
    if (a === 'toggle') return toggle();
    if (a === 'next') return step(1);
    if (a === 'prev') return audio.currentTime > 3 ? (audio.currentTime = 0) : step(-1);
    if (a === 'close') { audio.pause(); bar.hidden = true; document.body.classList.remove('has-player'); current = null; emit(); return; }
    if (a === 'open' && current) import('./feed.js').then(m => m.openRelease({ id: current.release.id }));
  };
  const prog = $('.mp-prog > i', bar);
  let lastPaint = 0;
  audio.ontimeupdate = () => {
    const now = performance.now(); if (now - lastPaint < 250) return; lastPaint = now; // ~4 Hz: cheap on low-end phones
    prog.style.width = (audio.duration ? (audio.currentTime / audio.duration) * 100 : 0) + '%';
    if (!playCounted && audio.currentTime > 5 && current) { playCounted = true; data().then(m => m.recordPlay(current.release.id)); }
  };
  audio.onplay = audio.onpause = () => { paintButton(); emit(); };
  audio.onended = () => step(1, true);
  audio.onerror = () => { if (current) toast('This track could not be played'); paintButton(); emit(); };
  // the Studio and published music never play at once
  import('../audio/engine.js').then(({ engine }) => engine.addEventListener('transport', () => { if (engine.playing && !audio.paused) audio.pause(); })).catch(() => { });
}
function paintButton() { const b = $('.mp-play', bar); if (b) { b.innerHTML = icon(audio.paused ? 'play' : 'pause'); b.setAttribute('aria-label', audio.paused ? 'Play' : 'Pause'); } }
const emit = () => listeners.forEach(f => { try { f(state()); } catch { } });

/** what is playing: {releaseId, trackId, playing} */
export const state = () => ({ releaseId: current?.release.id || null, trackId: current?.track?.id || null, playing: !!audio && !audio.paused && !!current });
export const onPlayerChange = f => { listeners.add(f); return () => listeners.delete(f); };

async function load(i, autoplay = true) {
  const item = queue[i]; if (!item) return;
  idx = i; current = item; playCounted = false;
  const m = await data();
  let tr = item.track;
  if (!tr?.path) {
    const full = await m.getRelease({ id: item.release.id });
    if (!full || full.preview_only || !full.tracks?.length) { toast(full?.preview_only ? 'Sign in to listen to this release' : 'This release has no playable tracks'); return; }
    // expand an album into the queue: its tracks in order, starting with the chosen one
    const at = Math.max(0, full.tracks.findIndex(t => t.id === item.trackId));
    const items = full.tracks.map(t => ({ release: { ...item.release, ...(full.release || {}) }, track: t }));
    queue.splice(i, 1, ...items); idx = i + at; current = queue[idx]; tr = current.track;
  }
  try { audio.src = await m.audioUrl(tr.path); } catch (e) { toast(e.message || 'This track is not available'); return; }
  try { const { engine } = await import('../audio/engine.js'); if (engine.playing) engine.stop(); } catch { /* studio not loaded */ }
  ensureBar(); paint();
  if (autoplay) audio.play().catch(() => toast('Tap play to start'));
  emit();
}
function ensureBar() { bar.hidden = false; document.body.classList.add('has-player'); }
function paint() {
  const r = current.release, t = current.track;
  $('.mp-art span', bar).innerHTML = r.artwork_url ? `<img src="${esc(r.artwork_url)}" alt="" loading="lazy" decoding="async">` : icon('master');
  $('.mp-meta b', bar).textContent = t?.title || r.title;
  $('.mp-meta small', bar).textContent = `${r.artist_name || r.username || ''}${t?.duration_s ? ' · ' + fmtDur(t.duration_s) : ''}`;
  paintButton();
}
function step(d, auto = false) {
  const n = idx + d;
  if (n < 0 || n >= queue.length) { if (auto) { paintButton(); emit(); } return; }
  load(n);
}
export function toggle() { if (!audio || !current) return; if (audio.paused) audio.play().catch(() => { }); else audio.pause(); }

/**
 * Play a release (a card's Play button): `list` = the releases shown around it, so Next continues down the feed.
 * Tapping Play on what is already playing pauses it.
 */
export function playRelease(release, list = [release], trackId = null) {
  ensure();
  if (current?.release.id === release.id && (!trackId || current.track?.id === trackId)) return toggle();
  queue = list.map(r => ({ release: r, trackId: r.id === release.id ? trackId : null }));
  load(Math.max(0, list.findIndex(r => r.id === release.id)));
}
export function pausePlayer() { try { audio?.pause(); } catch { } }
