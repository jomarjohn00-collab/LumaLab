"""LumaLab 1.8.5 Audio Stretch browser test (headless Chromium, 360 x 780 and 412 x 900 touch phones).
Opens Audio Stretch from the Home tile, loads a 440 Hz test tone, checks: no sideways overflow, the piano ruler shows A4,
speed −/+ (0.05 steps) and pitch ♭/♯ (0.5 st) update the readouts, markers + A/B loop, realtime playback through the
AudioWorklet advances the position and wraps inside the loop, and the WAV export has the stretched length.
Screenshots: $SHOTS/v185-stretch-*.png.  Run: npm run build && python3 tests/e2e/v185_stretch.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8791
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

LOAD = """async () => { const sr = 48000, n = sr * 6, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sr);
  await window.__stretch.setSource([x, x.slice()], sr, 'Test tone'); return true; }"""

async def phone(b, w, h):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, has_touch=True, is_mobile=True, device_scale_factor=2)
    page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
    await page.click('[data-stretch]'); await page.wait_for_selector('[data-ast]')
    ok(await page.locator('[data-empty]').is_visible(), f'{w}px: empty state offers Audio or video')
    await page.evaluate(LOAD); await page.wait_for_timeout(400)
    st = lambda: page.evaluate('window.__stretch.state()')
    s = await st()
    ok(abs(s['dur'] - 6) < 0.01, f'{w}px: source loaded ({s["dur"]:.2f} s)')
    ok(s['note'] == 'A4', f'{w}px: pitch ruler shows A4 (got {s["note"]})')
    ov = await page.evaluate("""() => { const b = document.querySelector('.ast-sheet .sheet-body'); const r = [...b.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => e.className || e.tagName); return { sw: b.scrollWidth, cw: b.clientWidth, r: r.slice(0, 5) }; }""")
    ok(ov['sw'] <= ov['cw'] + 1 and not ov['r'], f'{w}px: nothing overflows sideways {ov}')
    for _ in range(2): await page.click('[data-sp="-1"]')
    await page.click('[data-st="1"]'); await page.click('[data-st="1"]')
    s = await st(); sv = await page.text_content('[data-speedv]'); pv = await page.text_content('[data-semiv]')
    ok(abs(s['speed'] - 0.9) < 1e-9 and sv == '0.90x', f'{w}px: speed − ×2 → 0.90x ({sv})')
    ok(s['semis'] == 1 and pv.startswith('+1.00'), f'{w}px: pitch ♯ ×2 → +1 st ({pv})')
    await page.evaluate('window.__stretch.seek(1)'); await page.click('[data-a]'); await page.click('[data-mark]')
    await page.evaluate('window.__stretch.seek(2)'); await page.click('[data-b]')
    s = await st()
    ok(s['A'] == 1 and s['B'] == 2 and s['loop'] and s['marks'] == [1], f'{w}px: marker + A/B loop set ({s["A"]}, {s["B"]}, {s["marks"]})')
    await page.evaluate('window.__stretch.seek(1.2)'); await page.click('[data-play]')
    pos = []
    for _ in range(12): await page.wait_for_timeout(200); pos.append((await st())['pos'])
    await page.click('[data-play]')
    ok(max(pos) > 1.3, f'{w}px: realtime playback advances (max {max(pos):.2f} s)')
    ok(all(0.9 < p < 2.1 for p in pos) and min(pos[3:]) < max(pos[:6]), f'{w}px: playback stays in and wraps the A/B loop {[round(p, 2) for p in pos]}')
    size = await page.evaluate('window.__stretch.render().then(r => r.blob.size)')
    want = 44 + round(48000 * 1 / 0.9) * 2 * 2
    ok(abs(size - want) <= 8, f'{w}px: WAV export of the loop at 0.90x has the stretched length ({size} vs {want} bytes)')
    await page.screenshot(path=os.path.join(SHOTS, f'v185-stretch-{w}.png'))
    ok(not errs, f'{w}px: no page errors {errs[:2]}')
    await ctx.close()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        for w, h in [(360, 780), (412, 900)]: await phone(b, w, h)
        await b.close()
    print('FAILED: ' + '; '.join(fails) if fails else 'all Audio Stretch checks passed'); sys.exit(1 if fails else 0)
asyncio.run(main())
