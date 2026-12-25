"""LumaLab 1.6.5 Custom FX builder UI at phone width (390 px, headless Chromium): open it from a track's effects, stack
three effects from the searchable picker, reorder, switch to parallel routing, add a macro with two targets, name and
categorise it, add it to the track, save it to My custom FX, check the effect card knobs, the picker and the Effects
page, that nothing overflows the screen, and that the live engine builds the rack.
Run: npm run build && python3 tests/e2e/v165_builder.py"""
import asyncio, http.server, threading, functools, json, os
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8775; OUT = os.path.join(os.path.dirname(__file__), 'shots'); os.makedirs(OUT, exist_ok=True)
OVER = r"""() => { const s = document.querySelector('.sheet-wrap:last-of-type .sheet'); const r = { docOverflow: document.documentElement.scrollWidth - innerWidth };
  if (s) { r.sheetSW = s.scrollWidth; r.sheetCW = s.clientWidth; r.wide = [...s.querySelectorAll('*')].filter(e => { const q = e.getBoundingClientRect(); return q.width && q.right > innerWidth + 1; }).slice(0, 6).map(e => e.tagName + '.' + [...e.classList].join('.') + ' r=' + Math.round(e.getBoundingClientRect().right)); }
  return r; }"""
async def main():
    h=functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST); http.server.SimpleHTTPRequestHandler.log_message=lambda *a: None
    threading.Thread(target=lambda: http.server.ThreadingHTTPServer(('127.0.0.1',PORT),h).serve_forever(),daemon=True).start()
    async with async_playwright() as p:
        b=await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg=await ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
        def ok(c,m): print(('✓ ' if c else '✗ ')+m, flush=True); assert c, m
        await pg.goto(f'http://127.0.0.1:{PORT}/#home'); await pg.wait_for_selector('.hero')
        await pg.click('[data-q=beat]'); await pg.wait_for_selector('.studio'); await pg.wait_for_timeout(600)
        while await pg.locator('.sheet-close').count(): await pg.locator('.sheet-close').last.click(); await pg.wait_for_timeout(250)
        await pg.click('.st-tools [data-act=selfx]'); await pg.wait_for_selector('.fxpanel')
        await pg.click('[data-build]'); await pg.wait_for_selector('.fxb')
        ok(await pg.locator('.fxb [data-meta=name]').count() == 1, 'builder opened')
        for t in ['plateReverb', 'distortion', 'pingpong']:
            await pg.click('.fxb [data-addslot]'); await pg.wait_for_selector('.picker [data-q]')
            await pg.fill('.picker [data-q]', {'plateReverb':'plate','distortion':'distortion','pingpong':'ping'}[t])
            await pg.click(f'.picker [data-type={t}]'); await pg.wait_for_timeout(250)
        ok(await pg.locator('.fxb [data-slot]').count() == 3, '3 effects stacked')
        await pg.click('.fxb [data-sup="2"]'); await pg.wait_for_timeout(150)
        names = await pg.locator('.fxb [data-slot] .fx-title b').all_inner_texts(); print('  order', names)
        ok('Ping' in names[1], 'reorder moved ping-pong up')
        await pg.select_option('.fxb [data-meta=routing]', 'parallel'); await pg.wait_for_timeout(150)
        ok(await pg.locator('.fxb [data-smix]').count() == 3, 'parallel shows branch amounts')
        await pg.click('.fxb [data-addmacro]'); await pg.wait_for_timeout(150)
        await pg.click('.fxb [data-tadd="0"]'); await pg.wait_for_timeout(150)
        ok(await pg.locator('.fxb .fxb-target').count() == 2, 'macro with two targets')
        await pg.fill('.fxb [data-mname="0"]', 'Space')
        await pg.fill('.fxb [data-meta=name]', 'My Space Rack')
        await pg.select_option('.fxb [data-meta=category]', 'Cinematic')
        lay = await pg.evaluate(OVER); print('  layout', json.dumps(lay)); ok(lay['docOverflow'] <= 0 and not lay.get('wide'), 'builder fits a 390 px screen')
        await pg.screenshot(path=f'{OUT}/builder_390.png', full_page=False)
        await pg.click('.fxb [data-addtrack]'); await pg.wait_for_timeout(300)
        await pg.click('.fxb [data-save]'); await pg.wait_for_timeout(300)
        await pg.locator('.sheet-close').last.click(); await pg.wait_for_timeout(300)
        cards = await pg.locator('.fxpanel .fx-card .fx-title b').all_inner_texts(); print('  chain', cards)
        ok(any('My Space Rack' in c for c in cards), 'custom FX is on the track')
        await pg.locator('.fxpanel .fx-card .fx-title').last.click(); await pg.wait_for_timeout(200)
        knobs = await pg.locator('.fxpanel .fx-card.open .params input[type=range]').count(); ok(knobs == 3, f'custom card shows Mix, Output, Space ({knobs})')
        await pg.screenshot(path=f'{OUT}/fxpanel_custom_390.png')
        ok((await pg.evaluate(OVER))['docOverflow'] <= 0, 'effects panel fits a 390 px screen')
        await pg.click('.fxpanel [data-add]'); await pg.wait_for_selector('.picker')
        ok(await pg.locator('.picker [data-custom="My Space Rack"]').count() == 1, 'saved custom FX appears in the effect picker')
        await pg.locator('.sheet-close').last.click(); await pg.wait_for_timeout(200)
        # play briefly to make sure the engine builds the rack live without errors
        for _ in range(4):
            if await pg.locator('.sheet-wrap.open .sheet-close').count(): await pg.locator('.sheet-wrap.open .sheet-close').last.click(timeout=3000); await pg.wait_for_timeout(300)
        await pg.click('[data-act=play]') if await pg.locator('[data-act=play]').count() else None
        await pg.wait_for_timeout(1200)
        st = await pg.evaluate("(async () => { const { engine } = await import('./js/audio/engine.js'); const out = []; for (const x of engine.graph?.instances() || []) out.push(x.inst.type); return out; })()")
        print('  live instances', st)
        ok('custom' in st and 'plateReverb' in st, 'live graph contains the custom rack and its slots')
        await pg.goto(f'http://127.0.0.1:{PORT}/#effects'); await pg.wait_for_selector('#cat-custom')
        ok(await pg.locator('#cat-custom [data-custom="My Space Rack"]').count() == 1, 'Effects page lists My custom FX')
        await pg.locator('#cat-custom').screenshot(path=f'{OUT}/effects_custom_390.png')
        ok(not errs, f'no page errors {errs}')
        print('BUILDER OK')
        await b.close()
asyncio.run(main())
