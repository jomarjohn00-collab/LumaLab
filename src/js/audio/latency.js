// 1.8.5 recording latency compensation in the app: which output is playing (speaker / wired / USB / a Bluetooth
// headset), the system's own estimate, the per-output "Auto-detect delay" calibration and the delay for the next take.
// The numbers themselves are worked out by model/latency.js (pure) and dsp/latencycal.js (the measurement).
import { engine } from './engine.js';
import { recorder } from './recorder.js';
import { bt, onBluetoothChange } from './bluetooth.js';
import { nativeAudioInfo, isNative } from './native.js';
import { app } from '../state.js';
import { routeKind, routeKey, estimateLatencyMs, resolveLatency, withCalibration } from '../model/latency.js';
import { makeProbe, measureProbe } from '../dsp/latencycal.js';

export const route = { kind: 'speaker', name: '', nativeOutputMs: null, checked: 0 };
const listeners = new Set();
export const onRouteChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };

/** read the output that is playing right now (native route on Android, the default output device's label on the web) */
export async function refreshRoute() {
  const before = routeKey(route);
  if (isNative()) {
    const i = await nativeAudioInfo();
    if (i) Object.assign(route, { kind: routeKind('', i.outputRoute), name: i.outputName || '', nativeOutputMs: Number.isFinite(i.outputLatencyMs) && i.outputLatencyMs > 0 ? i.outputLatencyMs : null });
    if (bt.output && bt.source === 'native') Object.assign(route, { kind: 'bluetooth', name: bt.outputName || route.name });
  } else {
    let label = '';
    try {
      const ds = (await navigator.mediaDevices?.enumerateDevices?.()) || [], sink = engine.ctx?.sinkId || '';
      const out = ds.find(d => d.kind === 'audiooutput' && sink && d.deviceId === sink) || ds.find(d => d.kind === 'audiooutput' && (d.deviceId === 'default' || d.deviceId === '')) || null;
      label = out?.label || '';
    } catch { /* */ }
    const kind = bt.output ? 'bluetooth' : routeKind(label);
    Object.assign(route, { kind, name: kind === 'speaker' ? '' : label.replace(/^default\s*-\s*/i, ''), nativeOutputMs: null });
  }
  route.checked = Date.now();
  if (routeKey(route) !== before) for (const fn of listeners) { try { fn(route); } catch (e) { console.warn(e); } }
  return route;
}
let watching = false;
export function watchRoute() {
  if (watching) return; watching = true;
  onBluetoothChange(() => refreshRoute());
  navigator.mediaDevices?.addEventListener?.('devicechange', () => setTimeout(refreshRoute, 300));
  refreshRoute();
}

/** the system's estimate for the current output (ms) */
export function estimateNow() {
  const ctx = engine.ctx;
  return estimateLatencyMs({ baseLatency: ctx?.baseLatency || 0, outputLatency: ctx?.outputLatency || 0, inputLatency: recorder.info?.latency ?? null, nativeOutputMs: route.nativeOutputMs, bluetooth: route.kind === 'bluetooth', btMs: app.settings.btLatencyMs });
}
/** the delay the next take is moved back by: {ms, source, route, trimMs, baseMs} */
export const takeLatency = () => resolveLatency(app.settings, { route, estimateMs: estimateNow() });
export const calibrationFor = (r = route) => app.settings.latencyCal?.[routeKey(r)] || null;

/**
 * "Auto-detect delay": play the probe through the speaker, record it, measure. Opens the microphone with the browser's
 * echo cancellation / noise suppression / auto gain OFF (they would remove the very clicks we listen for), restores
 * the recorder afterwards. onStatus(text) reports progress. Saves the result for the current output when it is good.
 * @returns {Promise<{ok, latencyMs, runs, spreadMs, confidence, reason, route}>}
 */
export async function autoDetectDelay({ onStatus = () => { }, save = true, openOpts = {} } = {}) {
  await engine.init(); await engine.resume();
  if (recorder.state !== 'idle') throw new Error('Stop recording first');
  if (engine.playing) engine.stop();
  await refreshRoute();
  const wasOpen = recorder.isOpen, prevOpts = recorder.lastOpenOpts;
  onStatus('Opening the microphone…');
  await recorder.open({ ...(prevOpts || {}), ...openOpts, processing: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, peakProtect: false });
  const sr = engine.ctx.sampleRate, p = makeProbe(sr), buf = new AudioBuffer({ numberOfChannels: 1, length: p.signal.length, sampleRate: sr });
  buf.copyToChannel(p.signal, 0);
  let res;
  try {
    onStatus('Listening — keep the phone still and the room quiet…');
    const cap = await recorder.probe(buf);
    res = measureProbe(cap, p);
  } finally {
    if (wasOpen && prevOpts) { try { await recorder.open(prevOpts); } catch { /* reopened on the next record */ } } else recorder.close();
  }
  res.route = routeKey(route);
  if (res.ok && save) app.saveSettings({ latencyCal: withCalibration(app.settings.latencyCal, res.route, res.latencyMs, { conf: res.confidence }) });
  onStatus(res.ok ? `Delay for ${res.route.split(':')[0]}: ${Math.round(res.latencyMs)} ms` : res.reason);
  return res;
}
