"""LumaLab 1.7.5 FX + mastering audit (headless Chromium, OfflineAudioContext — the same Web Audio builders as live playback
and export). Renders a test signal through EVERY effect type and EVERY mastering preset and asserts:
  1. each output is finite, not silent and measurably different from the dry signal;
  2. each output is measurably different from every other effect (tone, dynamics, stereo width or waveform);
  3. each mastering preset is different from every other preset.
Writes $SHOTS/v175-fx-audit.json. Run: npm run build && python3 tests/e2e/v175_fx.py"""
import asyncio, http.server, threading, functools, os, sys, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8775
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
ONLY = [t for t in os.environ.get('FX_ONLY', '').split(',') if t]
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        res = await page.evaluate("""async (only) => {
          const A = await import('./js/audio/fxaudit.js'), E = await import('./js/model/effects-def.js'), M = await import('./js/model/mastering-def.js');
          const skip = new Set(['sidechain']);   // needs a key track: checked separately
          const types = (only.length ? only.filter(t => E.EFFECTS[t]) : Object.keys(E.EFFECTS)).filter(t => !skip.has(t));
          return A.runAudit({ types, masters: only.length && !only.includes('masters') ? [] : Object.keys(M.MASTERING_PRESETS) }); }""", ONLY)
        await b.close()
    json.dump(res, open(os.path.join(SHOTS, 'v175-fx-audit.json'), 'w'), indent=1)
    ok(not res['errors'], f"every effect builds and renders ({len(res['effects'])} effects, {len(res['masters'])} mastering presets) {res['errors'][:5]}")
    bad = [e for e in res['effects'] + res['masters'] if not e['finite'] or e['peak'] < 1e-3]
    ok(not bad, f"no silent / broken output {[(e['name'], e['peak']) for e in bad]}")
    nodry = [(e['name'], round(e['vsDry'], 2)) for e in res['effects'] + res['masters'] if e['vsDry'] < 1]
    ok(not nodry, f"every effect and mastering preset changes the sound (distance from dry ≥ 1) — weak: {nodry}")
    same = [(x['a'], x['b'], round(x['score'], 2)) for x in res['pairs'] if x['kind'] == 'fx' and x['score'] < 1]
    ok(not same, f"every effect sounds different from every other effect ({sum(1 for x in res['pairs'] if x['kind']=='fx')} pairs) — too close: {same}")
    msame = [(x['a'], x['b'], round(x['score'], 2)) for x in res['pairs'] if x['kind'] == 'master' and x['score'] < 1]
    ok(not msame, f"every mastering preset sounds different from every other ({sum(1 for x in res['pairs'] if x['kind']=='master')} pairs) — too close: {msame}")
    ok(not errs, f"no page errors {errs[:3]}")
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all FX audit checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
