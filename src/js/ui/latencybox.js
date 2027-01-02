// 1.8.5 "Recording delay" box (Input sheet + Settings → Recording): the delay the next take is moved back by, where
// it comes from, one-tap "Auto-detect delay" (loop-back calibration, stored for the output that is playing) and a
// fine-tune slider. The manual "Latency compensation" value in Settings still overrides everything.
import { $, esc, toast } from './dom.js';
import { app } from '../state.js';
import { route, refreshRoute, takeLatency, autoDetectDelay, calibrationFor } from '../audio/latency.js';
import { routeLabel, FINE_TUNE_RANGE } from '../model/latency.js';

const SRC = { manual: 'manual value from Settings', calibrated: 'auto-detected for this output', estimate: 'estimated from what the system reports' };
export function latencyBoxHtml() {
  const l = takeLatency(), trim = app.settings.latencyTrimMs || 0;
  return `<div class="lat-box" data-latbox>
    <div class="lat-row"><span>Recording delay <b class="lat-val" data-latv>${l.ms} ms</b></span><small class="muted" data-latsrc>${esc(routeLabel(route))} · ${SRC[l.source]}</small></div>
    <div class="lat-row"><button type="button" class="btn sm" data-latcal>Auto-detect delay</button><span class="lat-res small" data-latres role="status" aria-live="polite"></span></div>
    <p class="lat-note">Takes are moved back by this delay so they line up with the beat. <b>Auto-detect</b>: unplug wired headphones and turn the volume up — LumaLab plays a few clicks through the speaker and listens with the microphone (about 4 s). For Bluetooth earbuds, hold one earbud next to the phone's microphone: Bluetooth gets its own, larger delay. Each output keeps its own value and is used again whenever it plays.</p>
    <label class="ctl"><span>Fine-tune <b data-lattv>${trim > 0 ? '+' : ''}${trim} ms</b></span><input type="range" min="${FINE_TUNE_RANGE[0]}" max="${FINE_TUNE_RANGE[1]}" step="1" value="${trim}" data-lattrim aria-label="Fine-tune recording delay"></label>
    ${app.settings.latencyMs != null ? '<p class="small muted">A manual latency value is set in Settings → Recording and overrides this. Tap “Use auto estimate” there to go back to automatic.</p>' : ''}
  </div>`;
}
export function bindLatencyBox(root, { onChange } = {}) {
  const box = $('[data-latbox]', root); if (!box) return;
  const paint = () => { const l = takeLatency(), v = $('[data-latv]', box), s = $('[data-latsrc]', box); if (v) v.textContent = `${l.ms} ms`; if (s) s.textContent = `${routeLabel(route)} · ${SRC[l.source]}`; };
  refreshRoute().then(paint).catch(() => { });
  box.addEventListener('input', e => {
    if (!e.target.matches('[data-lattrim]')) return;
    const v = Math.round(+e.target.value); app.saveSettings({ latencyTrimMs: v });
    $('[data-lattv]', box).textContent = `${v > 0 ? '+' : ''}${v} ms`; paint(); onChange?.();
  });
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-latcal]'); if (!b || b.disabled) return;
    const res = $('[data-latres]', box); b.disabled = true; res.className = 'lat-res small';
    try {
      const r = await autoDetectDelay({ onStatus: t => { res.textContent = t; } });
      res.classList.add(r.ok ? 'ok' : 'bad');
      res.textContent = r.ok ? `Measured ${Math.round(r.latencyMs)} ms (${r.runs.length} runs, ±${(r.spreadMs / 2).toFixed(1)} ms) — saved for ${routeLabel(route)}` : r.reason;
      if (r.ok) toast(`Recording delay set to ${Math.round(r.latencyMs)} ms for ${routeLabel(route)}`);
    } catch (err) { res.classList.add('bad'); res.textContent = err.name === 'NotAllowedError' ? 'Microphone permission is needed to measure the delay.' : `Couldn't measure: ${err.message || err}`; }
    finally { b.disabled = false; paint(); onChange?.(); }
  });
  return { paint, calibrated: () => calibrationFor() };
}
