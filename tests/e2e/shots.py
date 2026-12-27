"""Responsive screenshots: phone, tablet (portrait + landscape) and desktop for the key screens.
Run: npm run build && SHOTS=out/dir python3 tests/e2e/shots.py
Also fails on console errors and on horizontal overflow (page wider than the viewport)."""
import asyncio, http.server, threading, functools, sys, os, math, struct, wave, tempfile
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist')
PORT = 8766
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots'))
os.makedirs(SHOTS, exist_ok=True)
SIZES = {'phone': (412, 892), 'tablet-portrait': (820, 1180), 'tablet-landscape': (1180, 820), 'desktop': (1440, 900)}

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

def demo_wav():
    """4 s sung-ish test tone (vibrato + harmonics) so waveforms look real."""
    path = os.path.join(tempfile.gettempdir(), 'lumalab-demo.wav'); sr = 44100
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); frames = bytearray()
        for i in range(sr * 4):
            t = i / sr; f = 220 * (1 + 0.01 * math.sin(2 * math.pi * 5 * t)); env = abs(math.sin(math.pi * t / 1.0)) ** 0.5
            v = env * (0.5 * math.sin(2 * math.pi * f * t) + 0.2 * math.sin(4 * math.pi * f * t) + 0.1 * math.sin(6 * math.pi * f * t))
            frames += struct.pack('<h', int(max(-1, min(1, v)) * 20000))
        w.writeframes(bytes(frames))
    return path

async def overflow(page):
    return await page.evaluate("document.documentElement.scrollWidth - innerWidth")

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors, problems = [], []
    wav = demo_wav()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        for name, (w, h) in SIZES.items():
            ctx = await b.new_context(viewport={'width': w, 'height': h}, permissions=['microphone'], has_touch=name != 'desktop', device_scale_factor=1)
            page = await ctx.new_page()
            page.on('console', lambda m: errors.append(f'{name}: {m.text}') if m.type == 'error' else None)
            page.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
            async def shot(s):
                o = await overflow(page)
                if o > 1: problems.append(f'{name}/{s}: horizontal overflow {o}px')
                await page.screenshot(path=os.path.join(SHOTS, f'{name}-{s}.png'))
            await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero'); await page.wait_for_timeout(400)
            await shot('home')
            await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
            await page.set_input_files('#hidden-import', wav); await page.wait_for_function("window.__lumalab.app.project.clips.length >= 1", timeout=15000)
            await page.evaluate("""(async()=>{const {app}=window.__lumalab; app.selectedClip=app.project.clips[0].id; app.emit('change');})()""")
            await page.wait_for_timeout(600)
            await shot('studio')
            await page.click('[data-act=addtrack]'); await page.wait_for_timeout(300)
            await shot('newtrack')
            await page.click('[data-type=drums]'); await page.wait_for_selector('.seq-grid'); await page.wait_for_timeout(300)
            await shot('drums')
            await page.click('[data-dock-close]'); await page.wait_for_timeout(200)
            await fx_rack(page); await page.wait_for_timeout(500)
            await shot('fx')
            await page.click('.fxs [data-close]'); await page.wait_for_timeout(300)
            await page.click('[data-act=mixer]'); await page.wait_for_timeout(500)
            await shot('mixer')
            await page.click('[data-mode=tracks]')
            for v in ['projects', 'effects', 'mastering', 'settings']:
                await page.evaluate(f"window.__lumalab.app.emit('navigate', '{v}')"); await page.wait_for_timeout(500)
                await shot(v)
            await page.evaluate("window.__lumalab.app.emit('navigate', 'account')"); await page.wait_for_timeout(600); await shot('account')
            await page.evaluate("window.__lumalab.app.emit('navigate', 'home')"); await page.wait_for_timeout(300)
            await page.click('#nav [data-nav=create]'); await page.wait_for_timeout(300); await shot('create'); await page.click('.sheet-close')
            await ctx.close()
        await b.close()
    bad = [e for e in errors if 'favicon' not in e]
    for x in problems: print('LAYOUT:', x)
    if bad: print('CONSOLE ERRORS:\n' + '\n'.join(bad))
    print('shots in', SHOTS)
    sys.exit(1 if bad or problems else 0)

asyncio.run(main())
