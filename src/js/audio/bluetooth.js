// 1.6.7 Bluetooth support: know when playback goes to Bluetooth headphones (A2DP / LE audio) and when a Bluetooth
// headset mic (SCO / LE) is available, so the studio can
//   * compensate the recording latency (a Bluetooth link adds ~150–300 ms that the browser often under-reports),
//   * warn about it, and offer the headset mic as an input,
//   * use a larger audio buffer while Bluetooth is the output (fewer dropouts; the link's delay dwarfs the buffer),
//   * fade the output during a route change instead of letting it crackle.
// Android: the LumaAudio plugin reports the route and fires "routeChanged". Web: Bluetooth is guessed from output
// device labels (shown as "probably" and never used to change latency without the user's say-so).
import { LumaAudio as LumaAudioPlugin } from './native.js';

export const BT_DEFAULT_LATENCY_MS = 200;
export const bt = { output: false, outputName: '', outputType: '', inputs: [], source: 'none', checked: 0 };
const listeners = new Set();
export const onBluetoothChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => { for (const fn of listeners) { try { fn(bt); } catch (e) { console.warn(e); } } };

/** Bluetooth-looking output/input names (web fallback) */
export const looksBluetooth = label => /bluetooth|\bbt\b|airpods|buds|a2dp|hands-?free|headset \(|wh-|wf-/i.test(label || '');

/** refresh the Bluetooth state (native plugin first, device labels on the web) */
export async function refreshBluetooth() {
  const p = LumaAudioPlugin();
  const before = JSON.stringify([bt.output, bt.outputName, bt.inputs.map(i => i.id)]);
  if (p?.getBluetoothState) {
    try { const r = await p.getBluetoothState(); Object.assign(bt, { output: !!r.output, outputName: r.outputName || '', outputType: r.outputType || '', inputs: r.inputs || [], source: 'native' }); } catch { /* older build */ }
  } else if (p?.getOutputRoute) {
    try { const r = await p.getOutputRoute(); Object.assign(bt, { output: !!r.bluetoothOutput, source: 'native' }); } catch { /* */ }
  } else if (navigator.mediaDevices?.enumerateDevices) {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices();
      const out = ds.find(d => d.kind === 'audiooutput' && (d.deviceId === 'default' || d.deviceId === '') && looksBluetooth(d.label)) || null;
      Object.assign(bt, { output: !!out, outputName: out?.label || '', outputType: out ? 'probably' : '', inputs: ds.filter(d => d.kind === 'audioinput' && looksBluetooth(d.label)).map(d => ({ id: d.deviceId, name: d.label, type: 'web' })), source: 'web' });
    } catch { /* */ }
  }
  bt.checked = Date.now();
  if (JSON.stringify([bt.output, bt.outputName, bt.inputs.map(i => i.id)]) !== before) emit();
  return bt;
}

let watching = false;
export function watchBluetooth() {
  if (watching) return; watching = true;
  const p = LumaAudioPlugin();
  try { p?.addListener?.('routeChanged', () => refreshBluetooth()); } catch { /* */ }
  try { p?.addListener?.('inputsChanged', () => refreshBluetooth()); } catch { /* */ }
  navigator.mediaDevices?.addEventListener?.('devicechange', () => refreshBluetooth());
  refreshBluetooth();
}

/**
 * Recording latency compensation in ms.
 * measuredMs = base + output latency the browser reports (+ a small margin). When Bluetooth is the output and the
 * browser's figure is implausibly small for a Bluetooth link, the user's Bluetooth latency (default 200 ms estimate)
 * replaces the reported output part. A manual latency setting always wins.
 */
export function compensationMs({ manualMs = null, measuredMs = 0, outputLatencyMs = 0, btOutput = false, btLatencyMs = BT_DEFAULT_LATENCY_MS } = {}) {
  if (manualMs != null && isFinite(manualMs)) return Math.max(0, manualMs);
  if (btOutput && outputLatencyMs < 80) return Math.round(measuredMs - outputLatencyMs + (btLatencyMs ?? BT_DEFAULT_LATENCY_MS));
  return Math.round(measuredMs);
}

/** latencyHint to use: a larger buffer ("playback") while Bluetooth is the output, unless the user picked one */
export const latencyHintFor = (setting = 'balanced', btOutput = false, auto = true) => (btOutput && auto && setting === 'balanced' ? 'playback' : setting);

/**
 * 1.7.3 audio buffer choice. 'auto' (default): while live monitoring is on (and not over Bluetooth) the smallest buffer
 * ('interactive') so you hear yourself without an echo; otherwise (1.8.1: in the app and in browsers) the large,
 * crackle-free 'playback' buffer. A fixed choice (interactive / balanced / playback) is respected, except that Bluetooth
 * output still gets the larger buffer when "bigger buffer on Bluetooth" is on.
 */
export function resolveLatencyHint(s = {}, { btOutput = false, native = false, heavyMonitor = false, glitchy = false } = {}) {
  const setting = s.latencyHint || 'auto';
  if (setting !== 'auto') return latencyHintFor(setting, btOutput, s.btBuffer !== false);
  if (btOutput && s.btBuffer !== false) return 'playback';
  // 1.8.2: the smallest buffer only when the monitor chain is light. Monitoring through AutoPitch / a vocal style (PSOLA
  // + compressors + reverb in the audio thread) or on a phone that already had dropouts uses 'balanced' — about one
  // more buffer of delay, but no underruns (the crackle you heard while monitoring, which then carried into playback).
  if (s.monitoring && s.monitorLowLatency !== false) return heavyMonitor || glitchy ? 'balanced' : 'interactive';
  return 'playback'; // 1.8.1: the large, underrun-free buffer everywhere (browsers too) unless you monitor yourself live
}


/* ---------------- 1.8.2 underrun watch ---------------- */
// Chrome reports output glitches through AudioContext.playbackStats (underrunEvents) — older builds through
// playoutStats (fallbackFramesEvents). When dropouts keep happening, the phone is marked "glitchy" for a week and Auto
// picks a bigger buffer the next time the audio restarts (while stopped), instead of crackling every session.
const GLITCH_KEY = 'lumalab.audio.glitchy';
export const glitchCount = ctx => { try { const a = ctx?.playbackStats, b = ctx?.playoutStats; if (a && Number.isFinite(a.underrunEvents)) return a.underrunEvents; if (b && Number.isFinite(b.fallbackFramesEvents)) return b.fallbackFramesEvents; } catch { /* */ } return null; };
export const isGlitchy = (now = Date.now()) => { try { const t = +localStorage.getItem(GLITCH_KEY) || 0; return t > 0 && now - t < 7 * 86400e3; } catch { return false; } };
export const markGlitchy = (on = true) => { try { if (on) localStorage.setItem(GLITCH_KEY, String(Date.now())); else localStorage.removeItem(GLITCH_KEY); } catch { /* */ } };
/** decide from two readings (events, seconds of playing) whether dropouts are frequent: ≥ 3 in the window, ≥ 1 per 20 s */
export const tooManyGlitches = (events, seconds) => events >= 3 && events / Math.max(1, seconds) >= 1 / 20;
let watchTimer = 0;
export function watchGlitches(engine, onGlitchy) {
  clearInterval(watchTimer);
  let base = null, playedS = 0, last = performance.now();
  watchTimer = setInterval(() => {
    const ctx = engine.ctx, n = glitchCount(ctx), now = performance.now(); if (n == null) return;
    if (!engine.playing) { base = n; playedS = 0; last = now; return; }
    if (base == null || n < base) base = n;
    playedS += (now - last) / 1000; last = now;
    if (tooManyGlitches(n - base, playedS)) { if (!isGlitchy()) { markGlitchy(true); onGlitchy?.(n - base); } base = n; playedS = 0; }
  }, 2000);
  return () => clearInterval(watchTimer);
}
