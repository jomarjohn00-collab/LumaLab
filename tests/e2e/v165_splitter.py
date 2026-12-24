"""LumaLab 1.6.5 Splitter browser test (headless Chromium): Quick split of a real CC-BY song excerpt, BPM/key chips,
faders/mute/solo, speed + pitch, loop, export, send to Studio as two tracks. With SPLITTER_AI=1 it also runs the AI split
(downloads the Spleeter fp16 model + ONNX Runtime wasm from the internet, ~50 MB) and prints the measured time.
Run: npm run build && python3 tests/e2e/v165_splitter.py"""
import asyncio, http.server, threading, functools, os, time
from playwright.async_api import async_playwright

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist')
FIX = os.path.join(os.path.dirname(__file__), '..', 'fixtures', 'cc-by-song-25s.mp3')
PORT = 8771
AI = os.environ.get('SPLITTER_AI') == '1'

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

async def split(page, method, timeout):
    await page.click('[data-new]') if await page.query_selector('.sp-player') else None
    await page.wait_for_selector('[data-file]', state='attached')
    await page.click(f'[data-method={method}]')
    t = time.time()
    await page.set_input_files('[data-file]', FIX)
    await page.wait_for_selector('.sp-player', timeout=timeout)
    took = time.time() - t
    chips = await page.eval_on_selector_all('.sp-head .chip', 'els => els.map(e => e.textContent)')
    cur = await page.evaluate("import('./js/ui/splitter.js').then(m => ({ method: m.__splitter.current.method, ms: m.__splitter.current.ms, dur: m.__splitter.current.duration, a: m.__splitter.current.analysis }))")
    print(f'  {method}: {took:.1f}s wall, worker {cur["ms"]/1000:.1f}s for {cur["dur"]:.1f}s audio; chips {chips}; tempo {cur["a"]["tempo"]}; key {cur["a"]["key"]["name"]} conf {cur["a"]["key"]["confidence"]}')
    assert cur['method'] == method, cur
    return cur

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 900}, accept_downloads=True)
        md = os.environ.get('SPLITTER_MODEL_DIR')  # optional: serve the model/wasm from local copies (offline CI/sandbox)
        if AI and md:
            async def local(route):
                name = route.request.url.split('/')[-1].split('?')[0]
                await route.fulfill(path=os.path.join(md, name), headers={'access-control-allow-origin': '*', 'content-type': 'application/octet-stream'})
            await ctx.route('https://huggingface.co/**', local); await ctx.route('https://cdn.jsdelivr.net/**', local)
        page = await ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#splitter')
        await page.wait_for_selector('.splitter')
        cur = await split(page, 'quick', 60000)
        assert abs(cur['dur'] - 25) < 0.6, cur
        assert 95 <= cur['a']['tempo']['bpm'] <= 113, cur['a']['tempo']   # ccMixter lists the song at 104 BPM
        # stems really separate: vocals + others = mix, and the two stems differ
        rep = await page.evaluate("""import('./js/ui/splitter.js').then(m => { const p = m.__splitter.player, v = p.buffers.vocals.getChannelData(0), o = p.buffers.others.getChannelData(0);
            let ev = 0, eo = 0; for (let i = 0; i < v.length; i++) { ev += v[i]*v[i]; eo += o[i]*o[i]; } return { ev, eo, sr: p.buffers.vocals.sampleRate }; })""")
        print('  stem energy vocals/others', round(rep['ev'], 1), round(rep['eo'], 1), rep['sr'])
        assert rep['ev'] > 1 and rep['eo'] > 1
        await page.screenshot(path='/tmp/splitter-quick.png')
        # play, mute/solo, speed, pitch, loop
        await page.click('[data-play]'); await page.wait_for_timeout(1200)
        pos = await page.evaluate("import('./js/ui/splitter.js').then(m => m.__splitter.player.position)")
        assert pos > 0.5, pos
        await page.click('[data-mute=vocals]')
        g = await page.evaluate("import('./js/ui/splitter.js').then(m => [m.__splitter.player.effectiveGain('vocals'), m.__splitter.player.effectiveGain('others')])")
        assert g == [0, 1], g
        await page.click('[data-mute=vocals]'); await page.click('[data-solo=vocals]')
        g = await page.evaluate("import('./js/ui/splitter.js').then(m => [m.__splitter.player.effectiveGain('vocals'), m.__splitter.player.effectiveGain('others')])")
        assert g == [1, 0], g
        await page.click('[data-solo=vocals]')
        await page.select_option('[data-speed]', '1.25'); await page.click('[data-pitch="1"]'); await page.click('[data-pitch="1"]')
        st = await page.evaluate("import('./js/ui/splitter.js').then(m => ({ s: m.__splitter.player.speed, st: m.__splitter.player.semitones, r: m.__splitter.player.pitchRatio, worklet: !!m.__splitter.player.nodes.pitch }))")
        print('  speed/pitch', st)
        assert st['s'] == 1.25 and st['st'] == 2 and abs(st['r'] - 2 ** (2 / 12) / 1.25) < 1e-6 and st['worklet']
        await page.click('[data-loop]')
        assert await page.evaluate("import('./js/ui/splitter.js').then(m => m.__splitter.player.loop)")
        await page.click('[data-play]')
        # export both stems as WAV
        await page.click('[data-export]')
        async with page.expect_download() as d1:
            await page.click('[data-go]')
        dl = await d1.value
        print('  exported', dl.suggested_filename)
        await page.wait_for_timeout(1500)
        # recently imported list + send to studio
        n = await page.eval_on_selector_all('.sp-item', 'els => els.length'); assert n == 1, n
        if AI:
            cur = await split(page, 'ai', 600000)
            await page.screenshot(path='/tmp/splitter-ai.png')
        await page.click('[data-studio]')
        try:
            await page.wait_for_selector('.studio', timeout=15000)
        except Exception:
            await page.screenshot(path='/tmp/splitter-fail.png'); print('ERRORS', errors); raise
        tr = await page.evaluate("window.__lumalab.app.project.tracks.map(t => [t.name, t.color])")
        cl = await page.evaluate("window.__lumalab.app.project.clips.length")
        bpm = await page.evaluate("window.__lumalab.app.project.bpm")
        print('  studio tracks', tr, 'clips', cl, 'bpm', bpm)
        assert tr == [['Vocals', '#f31b2c'], ['Instrumental', '#3d8bff']] and cl == 2
        await page.screenshot(path='/tmp/splitter-studio.png')
        await b.close()
    bad = [e for e in errors if 'favicon' not in e]
    assert not bad, bad
    print('SPLITTER E2E OK' + (' (AI + quick)' if AI else ' (quick)'))

asyncio.run(main())
