"""v1.6.0 browser checks: volume/pan automation lanes, pinch + button zoom, track height, maximize.
Run: npm run build && python3 tests/e2e/v160.py"""
import asyncio, http.server, threading, functools, os
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8767
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()
PINCH = """([x0,x1,y,k]) => { const tl=document.querySelector('#tl'); const ev=(type,id,x)=>tl.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',clientX:x,clientY:y,bubbles:true,cancelable:true,isPrimary:id===1}));
  ev('pointerdown',1,x0); ev('pointerdown',2,x1); const c=(x0+x1)/2, h=(x1-x0)/2; ev('pointermove',2,c+h*k); ev('pointermove',1,c-h*k); ev('pointerup',1,c-h*k); ev('pointerup',2,c+h*k); }"""
async def main():
    threading.Thread(target=serve, daemon=True).start(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 860}, permissions=['microphone'], has_touch=True)
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e))); page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(5500); await page.click('[data-rp=stop]')
        await page.wait_for_function("window.__lumalab.app.project.clips.length === 1", timeout=8000)
        A = "window.__lumalab.app"
        # playhead: hairline centred on the screen during playback (BandLab style)
        await page.evaluate("window.__lumalab.app.saveSettings({zoom: 160})"); await page.evaluate("window.__lumalab.app.emit('change')"); await page.evaluate("window.__lumalab.engine.seek(0)")
        await page.click('[data-act=play]'); await page.wait_for_timeout(3500)
        ph = await page.locator('#playhead').bounding_box(); vw = await page.evaluate("document.querySelector('#tl').getBoundingClientRect()")
        await page.screenshot(path=os.path.join(SHOTS, 'playhead.png')); await page.click('[data-act=play]'); await page.wait_for_timeout(300)
        cx = vw['x'] + vw['width'] / 2; print('  playhead x', round(ph['x'] + ph['width'] / 2), 'screen centre', round(cx), 'width', ph['width'])
        assert abs(ph['x'] + ph['width'] / 2 - cx) < 4 and ph['width'] < 2.5, ph
        await page.evaluate("window.__lumalab.app.saveSettings({zoom: 60})"); await page.evaluate("window.__lumalab.app.emit('change')"); await page.evaluate("window.__lumalab.engine.seek(0)"); await page.evaluate("document.querySelector('#tl').scrollLeft = 0"); await page.wait_for_timeout(300)
        # stopped: line is still in the centre, and dragging the timeline scrubs the song under it
        dbg = await page.evaluate("(() => { const tl = document.querySelector('#tl'); return [tl.scrollLeft, tl.scrollWidth, tl.clientWidth, window.__lumalab.engine.position, window.__lumalab.app.settings.zoom, getComputedStyle(tl.firstElementChild).getPropertyValue('--pad')]; })()"); print('  dbg', dbg)
        ph = await page.locator('#playhead').bounding_box(); assert abs(ph['x'] + ph['width'] / 2 - cx) < 4, ('stopped', ph, cx)
        await page.evaluate("(() => { const tl = document.querySelector('#tl'); tl.scrollLeft = 2 * window.__lumalab.app.settings.zoom; })()"); await page.wait_for_timeout(400)
        pos = await page.evaluate("window.__lumalab.engine.position"); print('  scrub to', round(pos, 2)); assert abs(pos - 2) < 0.05, pos
        ph = await page.locator('#playhead').bounding_box(); assert abs(ph['x'] + ph['width'] / 2 - cx) < 4, ('scrub', ph, cx)
        await page.screenshot(path=os.path.join(SHOTS, 'scrub.png'))
        await page.evaluate("window.__lumalab.engine.seek(0)"); await page.evaluate("document.querySelector('#tl').scrollLeft = 0"); await page.wait_for_timeout(300)
        # automation lane from the track menu
        await page.click('.tl-row[data-track] [data-act=trackmenu]'); await page.click('text=Volume automation')
        await page.wait_for_selector('.auto-svg'); print('· volume lane open')
        box = await page.locator('.auto-svg').bounding_box()
        z = await page.evaluate(f"{A}.settings.zoom")
        await page.mouse.click(box['x'] + 0.5 * z, box['y'] + box['height'] * 0.2); await page.wait_for_timeout(400)
        await page.mouse.click(box['x'] + 2.5 * z, box['y'] + box['height'] * 0.9); await page.wait_for_timeout(400)
        pts = await page.evaluate(f"{A}.project.tracks[0].auto.volume"); print('  points', pts)
        assert len(pts) == 2 and pts[0][1] > pts[1][1], pts
        await page.screenshot(path=os.path.join(SHOTS, 'automation.png'))
        # playback follows the lane
        await page.evaluate("window.__lumalab.engine.seek(0)"); await page.click('[data-act=play]'); await page.wait_for_timeout(2600)
        g = await page.evaluate(f"window.__lumalab.engine.graph.strip({A}.project.tracks[0].id).volume.gain.value"); print('  gain at ~2.5 s', round(g, 3))
        await page.click('[data-act=play]'); await page.wait_for_timeout(300)
        assert g < pts[0][1] - 0.2, g
        g2 = await page.evaluate(f"window.__lumalab.engine.graph.strip({A}.project.tracks[0].id).volume.gain.value"); assert abs(g2 - await page.evaluate(f"{A}.project.tracks[0].volume")) < 0.05, g2
        # pan lane switch + close
        await page.click('[data-act=autolane]'); await page.wait_for_timeout(200)
        assert await page.evaluate(f"{A}.project.tracks[0].autoLane") == 'pan'
        await page.click('[data-act=autoclose]'); await page.wait_for_timeout(200)
        assert await page.locator('.auto-svg').count() == 0
        # undo brings the lane back
        await page.click('[data-act=undo]'); await page.wait_for_timeout(200); assert await page.locator('.auto-svg').count() == 1; print('· lane switch / close / undo ok')
        # zoom buttons + pinch
        z0 = await page.evaluate(f"{A}.settings.zoom"); await page.click('[data-act=zoomin]'); z1 = await page.evaluate(f"{A}.settings.zoom"); assert z1 > z0
        await page.evaluate(PINCH, [150, 250, 300, 2.0]); await page.wait_for_timeout(400); z2 = await page.evaluate(f"{A}.settings.zoom"); print('  zoom', z0, z1, round(z2)); assert z2 > z1 * 1.6, z2
        await page.evaluate(PINCH, [150, 250, 300, 0.5]); await page.wait_for_timeout(400); z3 = await page.evaluate(f"{A}.settings.zoom"); assert z3 < z2 * 0.7, z3
        h0 = await page.evaluate("document.querySelector('.tl-row[data-track]').offsetHeight"); await page.click('[data-act=vzoom]'); await page.wait_for_timeout(300)
        h1 = await page.evaluate("document.querySelector('.tl-row[data-track]').offsetHeight"); print('  track height', h0, '->', h1); assert h1 > h0
        await page.click('[data-act=vzoom]'); await page.click('[data-act=vzoom]'); await page.wait_for_timeout(300)
        # maximize
        await page.click('[data-act=maximize]'); await page.wait_for_timeout(500)
        assert await page.evaluate("document.body.classList.contains('studio-max')"); assert not await page.locator('#nav').is_visible()
        await page.screenshot(path=os.path.join(SHOTS, 'maximized.png'))
        await page.click('[data-act=maximize]'); await page.wait_for_timeout(300); assert await page.locator('#nav').is_visible(); print('· zoom / pinch / height / maximize ok')
        # collapse from the menu
        await page.click('.tl-row[data-track] [data-act=trackmenu]'); await page.click('text=Collapse'); await page.wait_for_timeout(200)
        assert await page.evaluate("document.querySelector('.tl-row[data-track]').offsetHeight") <= 44
        bad = [e for e in errors if 'favicon' not in e and 'supabase' not in e.lower()]
        assert not bad, bad
        print('V160 OK'); await b.close()
asyncio.run(main())
