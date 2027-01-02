"""LumaLab 1.8.5 Share FX browser test (headless Chromium, 390 px phone, Local mode — no server needed).
A preset code made in the page (model/shared-fx.js) opens through the web link #/fx/c/<code>: the Import sheet shows a
preview (name + effects) and nothing is saved until "Save to My Presets"; then the preset is in My Presets with only
FX settings. A tampered code (extra "tracks" field) is refused. Run: npm run build && python3 tests/e2e/v185_sharefx.py"""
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

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        pg = await b.new_page(viewport={'width': 390, 'height': 800}, is_mobile=True, has_touch=True)
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        base = f'http://127.0.0.1:{PORT}/index.html'
        await pg.goto(base + '#home'); await pg.wait_for_function('window.__lumalab && window.__lumalab.app', timeout=30000)
        code = await pg.evaluate("""async () => { const m = await import('./js/model/shared-fx.js');
          return m.encodeShareCode({ name: 'Shared Vox 185', creator: 'Tester', blend: 0.6, chain: [['eqTone', {}, true], ['roomVerb', {}, false]] }); }""")
        ok(code.startswith('LL1.'), f'share code made ({len(code)} chars)')
        bad = await pg.evaluate("""async () => { const m = await import('./js/model/shared-fx.js');
          const raw = 'LL0.' + btoa(JSON.stringify({ name: 'X', chain: [['eqTone', {}, true]], tracks: [{ audio: 'x' }] })).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
          try { await m.decodeShareCode(raw); return 'accepted'; } catch (e) { return e.message; } }""")
        ok('Unexpected field' in bad, 'tampered code refused: ' + bad)
        before = await pg.evaluate('(window.__lumalab.app.settings.userPresets || []).length')
        await pg.evaluate(f"location.hash = '#/fx/c/{code}'")
        try: await pg.wait_for_selector('[data-isave]', timeout=10000); ok(True, 'Import sheet opened from the #/fx/c/ link')
        except Exception: ok(False, 'Import sheet opened from the #/fx/c/ link')
        txt = await pg.evaluate("document.querySelector('.sfx')?.innerText || ''")
        ok('Shared Vox 185' in txt and 'Blend 60' in txt, 'preview shows name + Blend')
        ok(await pg.evaluate('(window.__lumalab.app.settings.userPresets || []).length') == before, 'nothing saved before Save')
        await pg.screenshot(path=os.path.join(SHOTS, 'v185-sharefx-import.png'))
        await pg.click('[data-isave]'); await pg.wait_for_timeout(400)
        u = await pg.evaluate("(window.__lumalab.app.settings.userPresets || []).find(x => x.name === 'Shared Vox 185')")
        ok(bool(u) and len(u['chain']) == 2 and u['blend'] == 0.6, 'saved to My Presets with its chain + Blend')
        ok(bool(u) and not any(k in u for k in ('tracks', 'audio', 'project')), 'only FX settings saved')
        ok(not errs, 'no page errors ' + '; '.join(errs[:3]))
        await b.close()
    if fails: print('FAILED:', fails); sys.exit(1)
    print('v185 share fx: all ok')
asyncio.run(main())
