"""LumaLab 1.8.1 speed measurement (412 x 915 touch phone, Chromium with 4x CPU throttling ≈ a mid-range Android phone).
Prints one JSON line with:
  startup_js_kb / startup_css_kb / startup_requests — what the Home screen downloads before it is interactive
  hero_ms   — navigation → Home visible;  tti_ms — Home visible and the main thread free (2 s with no long task)
  studio_ms — tap Record on Home → studio drawn (next frame)
  account_ms — tap Account → the profile form drawn (Local mode: the local profile card)
  frames    — rAF frame times while the song plays with 8 tracks and the timeline is scrolled and pinch-zoomed:
              p50 / p95 ms and the share of frames over 16.7 ms and over 33 ms
Run: npm run build && python3 tests/e2e/perf181.py [--json out.json]   (env THROTTLE=4 by default)"""
import asyncio, http.server, threading, functools, os, sys, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = int(os.environ.get('PERF_PORT', 8790))
THROTTLE = float(os.environ.get('THROTTLE', 4))
J = 'window.__lumalab'

INIT = """(() => {
  window.__perf = { long: [], hero: 0, ready: 0 };
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__perf.long.push([e.startTime, e.startTime + e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
  const mo = new MutationObserver(() => { if (!window.__perf.hero && document.querySelector('.hero')) { window.__perf.hero = performance.now(); } if (!window.__perf.ready && window.__lumalab) window.__perf.ready = performance.now(); if (window.__perf.hero && window.__perf.ready) mo.disconnect(); });
  document.addEventListener('DOMContentLoaded', () => mo.observe(document.documentElement, { childList: true, subtree: true }));
})()"""

def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def measure():
    threading.Thread(target=serve, daemon=True).start()
    out = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
        await ctx.add_init_script(INIT)
        page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        cdp = await ctx.new_cdp_session(page)
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': THROTTLE})
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.wait_for_timeout(6000)
        st = await page.evaluate("""(() => { const P = window.__perf, hero = P.hero; let tti = hero; const L = P.long.slice().sort((a, b) => a[0] - b[0]);
            for (const [s, e] of L) { if (s - tti >= 2000) break; if (e > tti) tti = e; }
            const res = performance.getEntriesByType('resource').filter(r => r.startTime <= tti);
            const kb = ext => Math.round(res.filter(r => r.name.split('?')[0].endsWith(ext)).reduce((a, r) => a + (r.decodedBodySize || r.encodedBodySize || 0), 0) / 1024);
            const nav = performance.getEntriesByType('navigation')[0];
            return { hero_ms: Math.round(hero), tti_ms: Math.round(tti), dcl_ms: Math.round(nav.domContentLoadedEventEnd), startup_js_kb: kb('.js'), startup_css_kb: kb('.css'), startup_requests: res.length + 1, long_tasks: L.length, long_task_ms: Math.round(L.filter(x => x[0] <= tti).reduce((a, x) => a + x[1] - x[0], 0)) }; })()""")
        out.update(st)
        # Account tab
        t0 = await page.evaluate("performance.now()")
        await page.click('#nav [data-nav=account]')
        await page.wait_for_function("document.querySelector('.account [data-body] .card') !== null", timeout=15000)
        out['account_ms'] = round(await page.evaluate("new Promise(r => requestAnimationFrame(() => r(performance.now())))") - t0)
        await page.click('#nav [data-nav=home]'); await page.wait_for_selector('.hero')
        await page.wait_for_timeout(800)
        # Home → studio
        t0 = await page.evaluate("performance.now()")
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        out['studio_ms'] = round(await page.evaluate("new Promise(r => requestAnimationFrame(() => r(performance.now())))") - t0)
        # 8 tracks with a clip each (one real recording, copied)
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(3500); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=10000)
        await page.evaluate(f"""(async () => {{ const L = {J}, P = await import('./js/model/project.js'), S = await import('./js/state.js'); const p = L.app.project, c0 = p.clips[0];
            S.commit('perf tracks', () => {{ for (let i = 0; i < 7; i++) {{ const t = P.createTrack(p, 'audio', 'Take ' + (i + 2)); for (let k = 0; k < 4; k++) P.addAudioClip(p, t.id, c0.audioId, k * 4 + i * 0.3, c0.duration, 'Take'); }} }}); }})()""")
        await page.wait_for_timeout(1500)
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': THROTTLE})
        await page.click('[data-act=play]'); await page.wait_for_timeout(400)
        if os.environ.get('PROFILE'): await cdp.send('Profiler.enable'); await cdp.send('Profiler.start')
        frames = await page.evaluate("""(async () => { const tl = document.querySelector('#tl'), ts = []; let run = true, last = performance.now();
            const loop = t => { ts.push(t - last); last = t; if (run) requestAnimationFrame(loop); }; requestAnimationFrame(loop);
            const r = tl.getBoundingClientRect(), cy = r.top + r.height / 2, cx = r.left + r.width / 2;
            const ev = (type, id, x) => tl.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true, cancelable: true, isPrimary: id === 11 }));
            const fr = () => new Promise(r => requestAnimationFrame(r));
            for (let rep = 0; rep < 2; rep++) {
              ev('pointerdown', 11, cx - 40); ev('pointerdown', 12, cx + 40);
              for (let i = 1; i <= 20; i++) { ev('pointermove', 11, cx - 40 - i * 5); ev('pointermove', 12, cx + 40 + i * 5); await fr(); }
              ev('pointerup', 11, cx - 140); ev('pointerup', 12, cx + 140);
              ev('pointerdown', 11, cx - 120); ev('pointerdown', 12, cx + 120);
              for (let i = 1; i <= 20; i++) { ev('pointermove', 11, cx - 120 + i * 5); ev('pointermove', 12, cx + 120 - i * 5); await fr(); }
              ev('pointerup', 11, cx - 20); ev('pointerup', 12, cx + 20);
            }
            await new Promise(r => setTimeout(r, 1500)); run = false; ts.shift();
            const s = ts.slice().sort((a, b) => a - b), q = f => +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(1);
            return { n: s.length, p50: q(0.5), p95: q(0.95), over16: +(s.filter(x => x > 17.5).length / s.length).toFixed(3), over33: +(s.filter(x => x > 34).length / s.length).toFixed(3) }; })()""")
        out['frames'] = frames
        if os.environ.get('PROFILE'):
            prof = (await cdp.send('Profiler.stop'))['profile']; nodes = {n['id']: n for n in prof['nodes']}; self_t = {}
            dt = prof['timeDeltas']; 
            for sid, d in zip(prof['samples'], dt):
                n = nodes[sid]; cf = n['callFrame']; k = f"{cf['functionName'] or '(anon)'} {cf['url'].split('/')[-1]}:{cf['lineNumber']}"; self_t[k] = self_t.get(k, 0) + d
            tot = sum(self_t.values()); print('PROFILE total ms', round(tot / 1000))
            for k, v in sorted(self_t.items(), key=lambda x: -x[1])[:30]: print(f'{v / 1000:8.1f} ms  {k}')
            lines = {}
            for n in prof['nodes']:
                if n['callFrame']['functionName'] in ('applyZoom', 'placePlayhead'):
                    for pt in n.get('positionTicks', []): k = (n['callFrame']['functionName'], pt['line']); lines[k] = lines.get(k, 0) + pt['ticks']
            print('LINES', sorted(lines.items(), key=lambda x: -x[1])[:12])
        await page.click('[data-act=play]')
        out['errors'] = errs[:3]
        await b.close()
    return out

if __name__ == '__main__':
    r = asyncio.run(measure()); r['throttle'] = THROTTLE
    print(json.dumps(r))
    if '--json' in sys.argv: open(sys.argv[sys.argv.index('--json') + 1], 'w').write(json.dumps(r, indent=2))
