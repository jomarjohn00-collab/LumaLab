// Audio diagnostics panel (1.6.5): what the engine and the microphone report, what the capture worklet measured
// (clipping, dropouts, clicks), CPU/interface load where the platform exposes it, and plain-language troubleshooting.
// Values the browser does not expose are shown as "not available" — never estimated.
import { $, esc, icon, sheet, toast } from './dom.js';
import { app } from '../state.js';
import { engine } from '../audio/engine.js';
import { recorder } from '../audio/recorder.js';
import { bluetoothOutput, isNative, nativeAudioInfo } from '../audio/native.js';
import { diagnose, dbfs } from '../dsp/recdiag.js';
import { EFFECTS } from '../model/effects-def.js';

// interface freezes (long tasks) since the studio opened — the UI thread, not the audio thread
const perf = { longTasks: 0, longestMs: 0, since: Date.now() };
try { new PerformanceObserver(l => { for (const e of l.getEntries()) { perf.longTasks++; perf.longestMs = Math.max(perf.longestMs, e.duration); } }).observe({ type: 'longtask', buffered: false }); } catch { perf.unsupported = true; }

// audio render load + underruns, only where Chrome exposes them (AudioContext.renderCapacity / playbackStats)
let capacity = null, capCtx = null;
function watchCapacity() {
  const ctx = engine.ctx; if (!ctx || capCtx === ctx) return; capCtx = ctx; capacity = null;
  try { const rc = ctx.renderCapacity; if (rc?.start) { rc.addEventListener('update', e => { capacity = { avg: e.averageLoad, peak: e.peakLoad, underrunRatio: e.underrunRatio }; }); rc.start({ updateInterval: 1 }); } } catch { /* not supported */ }
}

const HEAVY = new Set(['autotune', 'pitchcorrect', 'harmony', 'pitch', 'formant', 'shimmer', 'alien', 'deepVoice']);
function fxLoad() {
  const p = app.project; if (!p) return { total: 0, heavy: 0, onMonitored: 0 };
  const all = [...p.tracks.flatMap(t => t.fx), ...p.master.fx].filter(f => f.enabled);
  const sel = p.tracks.find(t => t.id === app.selectedTrack);
  return { total: all.length, heavy: all.filter(f => HEAVY.has(f.type)).length, onMonitored: (sel?.fx || []).filter(f => f.enabled).length };
}

export async function collectDiagnostics() {
  watchCapacity();
  const ctx = engine.ctx, i = recorder.info || {}, st = recorder.stats || {}, ts = recorder.trackStats();
  const ps = ctx?.playbackStats; // Chrome: {underrunEvents, underrunDuration, totalDuration, averageLatency, …} when available
  const fx = fxLoad();
  const bt = isNative() ? await bluetoothOutput() : false;
  return {
    inputOpen: recorder.isOpen, device: recorder.deviceLabel || '', usb: !!i.usb, disconnects: recorder.disconnects, unstable: recorder.disconnects > 0,
    deviceChanged: !!recorder.deviceChanged, recording: recorder.state,
    contextState: ctx?.state || 'not started', contextRate: ctx?.sampleRate || null, inputRate: i.inputRate || null, channels: recorder.isOpen ? recorder.channels : null,
    inputLatencyMs: i.latency != null ? Math.round(i.latency * 1000) : null, baseLatencyMs: ctx?.baseLatency != null ? Math.round(ctx.baseLatency * 1000) : null,
    outputLatencyMs: ctx?.outputLatency ? Math.round(ctx.outputLatency * 1000) : null,
    processing: i.processing || null, peakProtect: !!i.peakProtect,
    peak: st.peakHold || recorder.peak || 0, clipped: st.clipped || 0, dropouts: st.dropouts || 0, clicks: st.clicks || 0, poolMisses: st.allocs || 0, gaps: st.gaps || 0,
    mainThreadLagMs: st.maxLagMs || 0, droppedFrames: ts ? ts.droppedFrames : null, underruns: ps?.underrunEvents ?? null,
    renderLoad: capacity ? capacity.avg : null, renderPeak: capacity ? capacity.peak : null, longTasks: perf.unsupported ? null : perf.longTasks, longestMs: Math.round(perf.longestMs),
    monitoring: !!recorder.monitoring, monitorMode: recorder.monitorMode, monitorLatencyMs: recorder.monitoring ? recorder.monitorLatencyMs() : null, bluetoothOutput: bt,
    processingFx: fx.onMonitored, effects: fx.total, heavyEffects: fx.heavy,
  };
}

const na = '<span class="muted">not available</span>';
const val = (v, unit = '') => (v == null ? na : esc(String(v)) + unit);

export function openDiagnostics() {
  const s = sheet(`<div class="dlg diag"><div data-diag><p class="muted small">Measuring…</p></div>
    <div class="row-gap"><button class="btn ghost sm" data-reset>Reset counters</button><button class="btn ghost sm" data-native ${isNative() ? '' : 'hidden'}>Android audio info</button></div>
    <p class="small muted">Diagnostics observe the audio — they never change your recording. Counters run while the microphone is open.</p></div>`, { title: 'Audio diagnostics', full: true, onClose: () => clearInterval(timer) });
  const box = $('[data-diag]', s.body);
  const render = async () => {
    if (!s.el.isConnected) return clearInterval(timer);
    const d = await collectDiagnostics(), tips = diagnose(d);
    const row = (k, v, cls = '') => `<tr class="${cls}"><th>${esc(k)}</th><td>${v}</td></tr>`;
    box.innerHTML = `<section class="diag-tips">${tips.map(t => `<p class="tip ${t.level}">${t.level === 'error' ? '⚠' : t.level === 'warn' ? '!' : 'i'} ${esc(t.text)}</p>`).join('')}</section>
      <table class="diag-table">
        ${row('Audio input', d.inputOpen ? `${icon(d.usb ? 'usb' : 'mic')} ${esc(d.device || 'Microphone')} — connected` : 'closed (opens when you record)')}
        ${row('Microphone connection', d.unstable ? `<span class="warn">disconnected ${d.disconnects}× this session</span>` : d.inputOpen ? 'stable' : na)}
        ${row('Audio engine state', esc(d.contextState))}
        ${row('Engine sample rate', val(d.contextRate && d.contextRate / 1000, ' kHz'))}
        ${row('Microphone sample rate', d.inputRate ? `${d.inputRate / 1000} kHz${d.inputRate !== d.contextRate ? ' <span class="warn">(resampled)</span>' : ' (no resampling)'}` : na)}
        ${row('Channels recorded', d.channels ? (d.channels === 2 ? 'stereo' : 'mono') : na)}
        ${row('Input latency', val(d.inputLatencyMs, ' ms'))}
        ${row('Output latency (base + device)', d.baseLatencyMs != null ? `${d.baseLatencyMs} ms + ${d.outputLatencyMs != null ? d.outputLatencyMs + ' ms' : 'n/a'}` : na)}
        ${row('Browser processing', d.processing ? `noise suppression ${d.processing.noiseSuppression ? 'on' : 'off'} · echo cancellation ${d.processing.echoCancellation ? 'on' : 'off'} · auto gain ${d.processing.autoGainControl ? 'on' : 'off'}` : na)}
        ${row('Peak protection', d.peakProtect ? 'on (limiter before recording)' : 'off (recording untouched)')}
        ${row('Input peak (held)', d.inputOpen ? `${Number.isFinite(dbfs(d.peak)) ? dbfs(d.peak).toFixed(1) : '−∞'} dBFS` : na, d.clipped ? 'bad' : '')}
        ${row('Clipping events', d.inputOpen ? String(d.clipped) : na, d.clipped ? 'bad' : '')}
        ${row('Dropouts detected in the input', d.inputOpen ? String(d.dropouts) : na, d.dropouts ? 'bad' : '')}
        ${row('Clicks detected in the input', d.inputOpen ? String(d.clicks) : na, d.clicks > 3 ? 'bad' : '')}
        ${row('Input frames dropped by the system', val(d.droppedFrames), d.droppedFrames ? 'bad' : '')}
        ${row('Output buffer underruns', val(d.underruns), d.underruns ? 'bad' : '')}
        ${row('Capture continuity', d.inputOpen ? (d.gaps ? `<span class="warn">${d.gaps} gap(s)</span>` : 'every sample received') : na)}
        ${row('Capture buffers (audio thread)', d.inputOpen ? (d.poolMisses ? `${d.poolMisses} extra allocation(s)` : 'recycled, no allocation') : na)}
        ${row('Audio CPU load', d.renderLoad != null ? `${Math.round(d.renderLoad * 100)} % (peak ${Math.round(d.renderPeak * 100)} %)` : na, d.renderLoad > 0.85 ? 'bad' : '')}
        ${row('Interface freezes (long tasks)', d.longTasks != null ? `${d.longTasks}${d.longTasks ? ` (longest ${d.longestMs} ms)` : ''}` : na)}
        ${row('Captured audio delivery delay (max)', d.inputOpen ? `${Math.max(0, Math.round(d.mainThreadLagMs))} ms` : na)}
        ${row('Effects running', `${d.effects} (${d.heavyEffects} heavy)`)}
        ${row('Monitoring', d.monitoring ? `${d.monitorMode === 'direct' ? 'Direct' : 'with effects'} · ≈ ${d.monitorLatencyMs} ms${d.bluetoothOutput ? ' · Bluetooth output' : ''}` : 'off')}
      </table>`;
  };
  let timer = setInterval(render, 500); render();
  s.body.addEventListener('click', async e => {
    if (e.target.closest('[data-reset]')) { recorder.stats = { ...recorder.stats, clipped: 0, dropouts: 0, clicks: 0, gaps: 0, maxLagMs: 0, peakHold: 0 }; recorder.capture?.port.postMessage({ cmd: 'resetStats' }); recorder.clipped = false; recorder.disconnects = 0; recorder.deviceChanged = false; perf.longTasks = 0; perf.longestMs = 0; toast('Counters reset'); render(); }
    if (e.target.closest('[data-native]')) { const n = await nativeAudioInfo(); toast(n ? `Android output ${n.outputSampleRate} Hz · buffer ${n.framesPerBuffer} frames · low-latency ${n.lowLatency ? 'yes' : 'no'} · pro audio ${n.proAudio ? 'yes' : 'no'}` : 'Not available', 6000); }
  });
}
