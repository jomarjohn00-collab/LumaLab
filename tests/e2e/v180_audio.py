"""LumaLab 1.8.0 audio QA (headless Chromium, the real export path — audio/render.js renderMix through the same MixGraph,
Tune chain, FX rack, mastering and safety limiter the studio plays). At 44.1 kHz AND 48 kHz, plus a source recorded at
another rate (16 / 44.1 / 48 kHz — Bluetooth / USB mics), a vocal-like phrase + a 440 Hz sine are rendered through:
dry, AutoPitch off / on, every vocal style at 100 / 70 / 1 % Intensity, every effect type and every mastering preset.
Checks: no NaN, no sample above 0 dBFS, the right length and a 440 Hz sine (no speed-up), no discontinuity spikes
(clicks / crackle), and that each one audibly changes the sound. Writes $SHOTS/v180-audio.json.
Run: npm run build && python3 tests/e2e/v180_audio.py      (QA_ONLY=modernRap,reverb to limit, QA_RATES=48000)"""
import asyncio, http.server, threading, functools, os, sys, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8781
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
ONLY = [t for t in os.environ.get('QA_ONLY', '').split(',') if t] or None
RATES = [int(r) for r in os.environ.get('QA_RATES', '44100,48000').split(',')]  # 44.1 kHz: Intensity 100 % + 1 %; 48 kHz: 100 / 70 / 1 %
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    fails = []; out = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        page = await b.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        page.set_default_timeout(0)
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        for sr in RATES:
            res = await page.evaluate("""async ([sr, only, quick]) => { const Q = await import('./js/audio/qa180.js'); return Q.qaAll({ sr, only, quick }); }""", [sr, ONLY, sr != RATES[-1]])  # the last rate gets every Intensity step
            out[sr] = res
            n = len(res['rows']); bad = res['errors']
            print(f"{'  ok  ' if not bad else '  FAIL'} {sr} Hz: {n} renders — finite, ≤ 0 dBFS, right length + pitch, no spikes, each changes the sound", flush=True)
            for e in bad: print('        ' + e, flush=True)
            fails += bad
        await b.close()
    json.dump(out, open(os.path.join(SHOTS, 'v180-audio.json'), 'w'), indent=1)
    if errs: print('  FAIL page errors', errs[:3]); fails += errs
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all audio QA checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
