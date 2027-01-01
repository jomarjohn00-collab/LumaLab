// 1.8.5 recording latency compensation — which delay a new take is moved back by (pure; unit-tested).
//
// Order (the first that applies wins, then the fine-tune is added):
//   1. manual   — the absolute "Latency compensation" value from Settings (1.6.x behaviour, kept as the override);
//   2. calibrated — the "Auto-detect delay" result for the output that is playing right now (speaker, wired headphones,
//                   a given Bluetooth headset, USB …), remembered per output and re-applied whenever that output is used;
//   3. estimate — what the system reports: AudioContext baseLatency + outputLatency + the microphone track's latency
//                 (getSettings().latency), with Android's own output figure when it reports more; over Bluetooth, a
//                 reported output part that is implausibly small for a Bluetooth link is replaced by the Bluetooth value.
//   + fine-tune (−100 … +100 ms) on top of 2 and 3.
// The take itself is never cut: the clip keeps the whole recording and its `offset` skips the delay, and the clip
// records how that number was made (clip.latency = { ms, source, route }) so it can be changed later.

export const FINE_TUNE_RANGE = [-100, 100];
export const BT_DEFAULT_MS = 200;
export const ESTIMATE_MARGIN_MS = 4;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fin = v => typeof v === 'number' && Number.isFinite(v);

/** what kind of output a label / native route is: 'bluetooth' | 'wired' | 'usb' | 'speaker' */
export function routeKind(label = '', nativeKind = '') {
  if (['bluetooth', 'wired', 'usb', 'speaker'].includes(nativeKind)) return nativeKind;
  const l = String(label || '');
  if (/bluetooth|\bbt\b|airpods|buds|a2dp|hands-?free|\ble\b audio|wh-|wf-/i.test(l)) return 'bluetooth';
  if (/usb/i.test(l)) return 'usb';
  if (/head(phone|set)|wired|earphone|line out|3\.5/i.test(l)) return 'wired';
  return 'speaker';
}

/** a stable key for one output: its kind + its name (a Bluetooth headset keeps its own value) */
export function routeKey({ kind = 'speaker', name = '' } = {}) {
  const n = String(name || '').toLowerCase().replace(/\s+/g, ' ').replace(/[^a-z0-9 ._-]/g, '').trim().slice(0, 48);
  return `${['bluetooth', 'wired', 'usb', 'speaker'].includes(kind) ? kind : 'speaker'}${n && kind !== 'speaker' ? `:${n}` : ''}`;
}
export const ROUTE_LABEL = { speaker: 'Phone speaker', wired: 'Wired headphones', usb: 'USB audio', bluetooth: 'Bluetooth' };
export const routeLabel = r => `${ROUTE_LABEL[r?.kind] || 'Speaker'}${r?.name && r.kind !== 'speaker' ? ` (${r.name})` : ''}`;

/**
 * The system's own estimate (ms). ctx: {baseLatency, outputLatency} in seconds; inputLatency in seconds (track
 * settings); nativeOutputMs from Android (-1 / null = unknown); bluetooth: the output is Bluetooth.
 */
export function estimateLatencyMs({ baseLatency = 0, outputLatency = 0, inputLatency = null, nativeOutputMs = null, bluetooth = false, btMs = BT_DEFAULT_MS } = {}) {
  const base = fin(baseLatency) ? baseLatency * 1000 : 0;
  let out = fin(outputLatency) ? outputLatency * 1000 : 0;
  if (fin(nativeOutputMs) && nativeOutputMs > 0 && nativeOutputMs < 1000 && nativeOutputMs > out) out = nativeOutputMs; // Android's figure includes the mixer / device part the WebView leaves out
  if (bluetooth && out < 80) out = fin(btMs) ? btMs : BT_DEFAULT_MS;                          // a Bluetooth link is never that fast
  const inp = fin(inputLatency) && inputLatency >= 0 && inputLatency < 1 ? inputLatency * 1000 : 10; // unknown input: a typical 10 ms
  return Math.round(base + out + inp + ESTIMATE_MARGIN_MS);
}

/**
 * The delay for the next take.
 * @param {object} s  settings: { latencyMs (manual, null = automatic), latencyTrimMs, latencyCal: { [routeKey]: {ms, at, conf} }, btLatencyMs }
 * @param {object} env { route: {kind, name}, estimateMs }
 * @returns {{ms:number, source:'manual'|'calibrated'|'estimate', route:string, trimMs:number, baseMs:number}}
 */
export function resolveLatency(s = {}, { route = { kind: 'speaker' }, estimateMs = 0 } = {}) {
  const key = routeKey(route), trim = clamp(fin(+s.latencyTrimMs) ? +s.latencyTrimMs : 0, ...FINE_TUNE_RANGE);
  if (s.latencyMs != null && fin(+s.latencyMs)) return { ms: Math.max(0, Math.round(+s.latencyMs)), source: 'manual', route: key, trimMs: 0, baseMs: Math.max(0, Math.round(+s.latencyMs)) };
  // wired / USB headphones can't be heard by the microphone: they use their own calibration when there is one, else the
  // phone speaker's (the same audio path up to the jack). Bluetooth never borrows the speaker's value — it has its own.
  const cal = s.latencyCal?.[key] || (route.kind === 'wired' || route.kind === 'usb' ? s.latencyCal?.speaker : null);
  if (cal && fin(cal.ms) && cal.ms >= 0 && cal.ms <= 1000) return { ms: Math.max(0, Math.round(cal.ms + trim)), source: 'calibrated', route: key, trimMs: trim, baseMs: Math.round(cal.ms) };
  let est = fin(estimateMs) ? estimateMs : 0;
  return { ms: Math.max(0, Math.round(est + trim)), source: 'estimate', route: key, trimMs: trim, baseMs: Math.round(est) };
}

/** store one calibration result (keeps the 12 most recent outputs) */
export function withCalibration(cal = {}, key, ms, { conf = 0, at = Date.now() } = {}) {
  const next = { ...(cal || {}), [key]: { ms: Math.round(ms * 10) / 10, conf: Math.round(conf * 10) / 10, at } };
  const keys = Object.keys(next).sort((a, b) => (next[b].at || 0) - (next[a].at || 0)).slice(0, 12);
  return Object.fromEntries(keys.map(k => [k, next[k]]));
}

/**
 * Apply a delay to a fresh take without cutting it: the clip keeps the whole recording, `offset` skips the delay,
 * and clip.latency remembers where the number came from. Never skips more than the take minus 50 ms.
 */
export function applyTakeLatency(clip, lat, takeSeconds) {
  const skip = Math.min(Math.max(0, (lat?.ms || 0) / 1000), Math.max(0, takeSeconds - 0.05));
  clip.offset = (clip.offset || 0) + skip;
  clip.duration = Math.max(0.01, takeSeconds - skip);
  clip.latency = { ms: Math.round(skip * 1000 * 10) / 10, source: lat?.source || 'estimate', route: lat?.route || 'speaker' };
  return clip;
}

/** change a take's compensation later (e.g. after calibrating): moves offset / duration by the difference, start unchanged */
export function retimeTake(clip, newMs, bufferSeconds) {
  const old = (clip.latency?.ms || 0) / 1000, nxt = Math.max(0, newMs / 1000), d = nxt - old;
  const maxOff = Math.max(0, bufferSeconds - 0.05);
  const off = clamp((clip.offset || 0) + d, 0, maxOff), real = off - (clip.offset || 0);
  clip.offset = off; clip.duration = Math.max(0.01, clip.duration - real);
  clip.latency = { ...(clip.latency || {}), ms: Math.round((old + real) * 1000 * 10) / 10 };
  return clip;
}
