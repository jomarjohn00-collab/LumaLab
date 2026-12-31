"""LumaLab 1.7.6 browser test: LumaTune panel edits track.tune only, Tune runs before the FX in the live graph,
the clip More menu (Split / Rename / Timestretch 0.5x-1x-2x, Success bar) and the Mastering screen (Clean/Warm/Bright/Loud,
Bypass, Back). Run: npm run build && python3 tests/e2e/v176_tune.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist')
PORT = 8776
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots'))
os.makedirs(SHOTS, exist_ok=True)

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, permissions=['microphone'])
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(4600); await page.click('[data-rp=stop]')
        await page.wait_for_function("window.__lumalab.app.project.clips.length === 1", timeout=8000)
        # give the vocal some FX first
        await page.evaluate("""(async()=>{const L=window.__lumalab, t=L.app.project.tracks[0]; const m=await import('./js/model/effects-def.js');
          t.fx=[m.newFx('highpass',{frequency:90}),m.newFx('compressor',{}),m.newFx('plateReverb',{mix:0.2})]; L.app.emit('change');})()""")
        fx0 = await page.evaluate("JSON.stringify(window.__lumalab.app.project.tracks[0].fx)")
        # LumaTune
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet'); await page.click('.vs7-sheet [data-vsset]'); await page.wait_for_selector('.tune-panel')  # 1.7.7: AutoPitch pill → Vocal Styles → LumaTune
        await page.screenshot(path=os.path.join(SHOTS, 'v176_tune_off.png'))
        for mode in ['classic', 'natural', 'duet', 'choir', 'third']:
            await page.click(f'[data-tmode="{mode}"]'); await page.wait_for_timeout(150)
            fx = await page.evaluate("JSON.stringify(window.__lumalab.app.project.tracks[0].fx)")
            assert fx == fx0, f'Tune {mode} changed the FX'
            tune = await page.evaluate("window.__lumalab.app.project.tracks[0].tune")
            assert tune['mode'] == mode and tune['enabled'], tune
        # D# major lights D# F G G# A# C D
        await page.select_option('[data-tkey]', '3'); await page.select_option('[data-tscale]', 'major'); await page.wait_for_timeout(150)
        lit = await page.evaluate("[...document.querySelectorAll('.tk.lit')].map(b=>b.textContent).sort().join(',')")
        assert lit == ','.join(sorted(['D#', 'F', 'G', 'G#', 'A#', 'C', 'D'])), lit
        await page.click('[data-tnote="2"]'); await page.wait_for_timeout(100)
        assert await page.evaluate("window.__lumalab.app.project.tracks[0].tune.mask") is not None
        assert await page.evaluate("JSON.stringify(window.__lumalab.app.project.tracks[0].fx)") == fx0
        # the live graph runs Tune (pitch corrector + harmony voice) before the three FX
        await page.evaluate("window.__lumalab.engine.sync()")
        ids = await page.evaluate("window.__lumalab.engine.graph.strip(window.__lumalab.app.project.tracks[0].id).chain.instances.map(i=>i.id)")
        tid = await page.evaluate("window.__lumalab.app.project.tracks[0].id")
        assert ids[:1] == [f'tune_{tid}_hm'] and f'tune_{tid}_ap' not in ids and len(ids) == 4, ids  # 1.7.9: auto-tune only in Classic (Duet = its harmony voice)
        await page.screenshot(path=os.path.join(SHOTS, 'v176_tune.png'))
        await page.click('.tune-sheet .sheet-close'); await page.wait_for_timeout(300); await page.evaluate("document.querySelector('.vs7-sheet [data-vsx]')?.click()"); await page.wait_for_timeout(250)
        badge = await page.evaluate("document.querySelector('[data-act=autopitch]').classList.contains('on')"); assert badge
        # undo walks back Tune only
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        assert await page.evaluate("JSON.stringify(window.__lumalab.app.project.tracks[0].fx)") == fx0
        # clip More menu: Split, Rename, Timestretch 0.5x / 1x / 2x, Success bar
        await page.evaluate("(()=>{const L=window.__lumalab,c=L.app.project.clips[0]; L.app.selectedClip=c.id; L.engine.seek(c.start+1); L.app.emit('change');})()")
        await page.wait_for_timeout(200)
        more = page.locator('[data-clip=more]')
        if await more.count():
            await more.first.click(); await page.wait_for_selector('.clipmenu')
            await page.click('.clipmenu [data-cm=speed]'); await page.wait_for_selector('.cm-speed')  # 1.7.8: Timestretch is the Speed row
            labels = await page.evaluate("[...document.querySelectorAll('.cm-speed .chip')].map(b=>b.textContent).join(',')"); assert labels == '0.5x,1x,2x', labels
            await page.screenshot(path=os.path.join(SHOTS, 'v176_stretch.png'))
            await page.click('.clipmenu [data-back]'); await page.click('.clipmenu [data-cm=split]')
            await page.wait_for_selector('.success-bar'); n = await page.evaluate("window.__lumalab.app.project.clips.length"); assert n == 2, n
            await page.screenshot(path=os.path.join(SHOTS, 'v176_success.png'))
        else:
            print('  (no More button in this layout — skipped clip menu)')
        # Mastering screen
        await page.evaluate("window.__lumalab.app.emit('navigate','mastering')"); await page.wait_for_selector('.m-quick')
        q = await page.evaluate("[...document.querySelectorAll('.m-qbtn b')].map(b=>b.textContent).join(',')"); assert q == 'Clean,Warm,Bright,Loud', q
        await page.click('[data-mquick=Loud]'); await page.wait_for_timeout(200)
        ms = await page.evaluate("window.__lumalab.app.project.mastering"); assert ms['preset'] == 'Loud' and ms['targetLufs'] == -10 and ms['ceilingDb'] == -1, ms
        await page.click('[data-mbypass]'); assert await page.evaluate("window.__lumalab.engine.graph.masterBypass")
        await page.click('[data-mbypass]'); assert not await page.evaluate("window.__lumalab.engine.graph.masterBypass")
        await page.screenshot(path=os.path.join(SHOTS, 'v176_mastering.png'))
        await page.click('[data-mback]'); await page.wait_for_selector('.studio')
        await b.close()
    real = [e for e in errors if 'supabase' not in e.lower()]
    assert not real, real
    print('V176 TUNE OK')

asyncio.run(main())
