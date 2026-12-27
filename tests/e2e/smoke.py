"""Browser smoke test: drives the real web build in headless Chromium with a fake microphone.
Run: npm run build && python3 tests/e2e/smoke.py   (needs: pip install playwright && python3 -m playwright install chromium)"""
import asyncio, http.server, threading, functools, sys, os, json
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist')
PORT = 8765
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
        ctx = await b.new_context(viewport={'width': 412, 'height': 860}, accept_downloads=True, permissions=['microphone'])
        page = await ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        async def step(name, coro):
            print('·', name, flush=True); return await coro
        await page.goto(f'http://127.0.0.1:{PORT}/#home')
        await page.wait_for_selector('.hero')
        await page.screenshot(path=os.path.join(SHOTS, 'home.png'))
        # record vocals
        await step('record vocals quick action', page.click('[data-q=record]'))
        await page.wait_for_selector('.studio')
        await step('start recording', page.click('[data-act=rec]'))
        await page.wait_for_function("window.__lumalab.app && document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(5200)  # count-in (1 bar @100bpm = 2.4s) + ~2.5s audio
        await page.screenshot(path=os.path.join(SHOTS, 'recording.png'))
        await step('pause', page.click('[data-rp=pause]'))
        await page.wait_for_timeout(500)
        await step('resume', page.click('[data-rp=pause]'))
        await page.wait_for_timeout(1000)
        await step('stop recording', page.click('[data-rp=stop]'))
        await page.wait_for_function("window.__lumalab.app.project.clips.length === 1", timeout=8000)
        clip = await page.evaluate("window.__lumalab.app.project.clips[0]")
        print('  recorded clip', round(clip['duration'], 2), 's, offset', round(clip['offset'], 3))
        assert clip['duration'] > 2.5, clip
        # split / duplicate / undo
        await page.evaluate("window.__lumalab.engine.seek(window.__lumalab.app.project.clips[0].start + 1)")
        await step('split', page.click('[data-clip=split]'))
        n = await page.evaluate("window.__lumalab.app.project.clips.length"); assert n == 2, n
        await step('undo', page.click('[data-act=undo]'))
        n = await page.evaluate("window.__lumalab.app.project.clips.length"); assert n == 1, n
        await step('redo', page.click('[data-act=redo]'))
        n = await page.evaluate("window.__lumalab.app.project.clips.length"); assert n == 2, n
        # effects: apply preset with autotune
        await step('open fx', fx_rack(page))
        await step('fx sheet → all settings', page.click('.fxs [data-all]'))  # 1.7.0: the chip opens the effects sheet
        await page.select_option('[data-preset]', 'Modern Pop')
        await page.wait_for_timeout(300)
        await page.screenshot(path=os.path.join(SHOTS, 'fx.png'))
        # v1.2 vocal style + intensity + harmony + save preset
        await step('vocal style Big Harmony', page.click('.vs-btn[data-style="Big Harmony"]'))
        if await page.locator('.sheet [data-ok]').count(): await page.click('.sheet [data-ok]')
        await page.wait_for_timeout(300)
        types = await page.evaluate("window.__lumalab.app.project.tracks[0].fx.map(f=>f.type).join(',')"); assert 'harmony' in types, types
        await page.evaluate("(()=>{const r=document.querySelector('[data-intensity]'); r.value=40; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
        await page.wait_for_timeout(400)
        st = await page.evaluate("JSON.stringify(window.__lumalab.app.project.tracks[0].style)"); assert '"intensity":0.4' in st, st
        bl = await page.evaluate("window.__lumalab.app.project.tracks[0].fx.find(f=>f.type==='harmony').params.blend"); assert abs(bl - 0.4) < 1e-9, bl
        await page.screenshot(path=os.path.join(SHOTS, 'vocalstyle.png'))
        await step('save preset', page.click('[data-savepreset]'))
        await page.fill('.dlg input', 'Smoke Preset'); await page.click('.dlg .btn.primary'); await page.wait_for_timeout(300)
        n = await page.evaluate("window.__lumalab.app.settings.userPresets.length"); assert n == 1, n
        await page.click('.sheet-close')
        # drum track
        await step('add drum track', page.click('[data-act=addtrack]'))
        await page.click('[data-type=drums]')
        await page.wait_for_selector('.seq-grid')
        await page.click('.cell[data-r=clap][data-i="4"]')
        await page.click('[data-act=play]'); await page.wait_for_timeout(800)
        await page.screenshot(path=os.path.join(SHOTS, 'drums.png'))
        await page.click('[data-act=play]'); await page.click('[data-dock-close]')  # 1.7.2: the Beat Maker is the panel under the timeline
        # synth track + piano roll
        await step('add synth track', page.click('[data-act=addtrack]'))
        await page.click('[data-type=synth]')
        await page.wait_for_selector('.roll-grid')
        await page.click('.rc[data-m="64"][data-s="0"]'); await page.click('.rc[data-m="67"][data-s="4"]')
        await page.screenshot(path=os.path.join(SHOTS, 'roll.png'))
        await page.click('.sheet-close')
        notes = await page.evaluate("window.__lumalab.app.project.clips.find(c=>c.kind==='notes').pattern.notes.length"); assert notes == 2, notes
        # playback with all fx
        await step('play', page.click('[data-act=play]')); await page.wait_for_timeout(1500)
        pos = await page.evaluate("window.__lumalab.engine.position"); assert pos > 0.5, pos
        await page.click('[data-act=mixer]'); await page.wait_for_timeout(600)
        await page.screenshot(path=os.path.join(SHOTS, 'mixer.png'))
        await page.click('[data-act=play]')
        await page.click('[data-mode=tracks]')
        await page.screenshot(path=os.path.join(SHOTS, 'studio.png'))
        # export WAV
        await session(page); await step('export wav', page.click('[data-act=export]'))
        async with page.expect_download(timeout=60000) as dl:
            await page.click('[data-go]')
        d = await dl.value; path = await d.path(); size = os.path.getsize(path)
        print('  exported', d.suggested_filename, size, 'bytes'); assert size > 100000
        await page.wait_for_timeout(800)
        # export MP3
        await page.click('[data-act=export]'); await page.select_option('select[name=format]', 'mp3')
        async with page.expect_download(timeout=90000) as dl:
            await page.click('[data-go]')
        d = await dl.value; path = await d.path(); head = open(path,'rb').read(3)
        print('  exported', d.suggested_filename, os.path.getsize(path), 'bytes', head); assert head[:3] == b'ID3' or head[0] == 0xff
        await page.wait_for_timeout(800)
        # mastering
        await step('mastering', nav(page, 'mastering'))
        await page.click('[data-preset="Hip-Hop"]')
        await page.click('[data-run]')
        await page.wait_for_selector('.m-stats', timeout=60000)
        stats = await page.inner_text('.m-stats'); print('  ', stats.replace('\n', ' '))
        await page.click('[data-abplay]'); await page.wait_for_timeout(500); await page.click('[data-ab=A]'); await page.click('[data-abplay]')
        await page.screenshot(path=os.path.join(SHOTS, 'mastering.png'))
        # projects persistence
        await step('projects', nav(page, 'projects'))
        await page.wait_for_selector('.prow')
        await page.reload(); await page.wait_for_selector('#view'); await page.wait_for_function('window.__lumalab && window.__lumalab.app.project', timeout=20000)  # boot reopens the last project asynchronously
        cnt = await page.evaluate("window.__lumalab.store.listProjects().then(l=>l.length)"); assert cnt >= 1
        restored = await page.evaluate("window.__lumalab.app.project && window.__lumalab.app.project.clips.length"); print('  reopened project clips:', restored); assert restored >= 4
        for v in ['effects', 'settings', 'home']:
            await page.evaluate(f"window.__lumalab.app.emit('navigate', '{v}')"); await page.wait_for_timeout(300)
        await page.screenshot(path=os.path.join(SHOTS, 'settings.png')) if False else None
        # v1.3.0: every effect renders offline (finite, non-silent output) through the real Web Audio builders
        await step('render every effect offline', page.wait_for_timeout(10))
        res = await page.evaluate("""(async()=>{
          const fx = await import('./js/audio/effects.js'), defs = await import('./js/model/effects-def.js');
          const out = {};
          for (const type of Object.keys(defs.EFFECTS)) {
            const ctx = new OfflineAudioContext(2, 24000, 48000); await fx.ensureWorklets(ctx);
            const src = ctx.createOscillator(); src.frequency.value = 220; src.type = 'sawtooth';
            const g = ctx.createGain(); g.gain.value = 0.3; src.connect(g);
            const chain = fx.buildChain(ctx, [defs.newFx(type)], g, ctx.destination); src.start();
            const buf = await ctx.startRendering(); const d = buf.getChannelData(0);
            let peak = 0, ok = true; for (const v of d) { if (!Number.isFinite(v)) ok = false; peak = Math.max(peak, Math.abs(v)); }
            out[type] = ok ? +peak.toFixed(3) : 'NaN'; fx.disposeChain(chain);
          }
          return out; })()""")
        print('  effect peaks', res)
        bad_fx = [k for k, v in res.items() if v == 'NaN' or v < 0.01]
        assert not bad_fx, bad_fx
        lim = res['limiter']; assert lim <= 0.95, ('limiter ceiling exceeded', lim)
        await b.close()
    bad = [e for e in errors if 'favicon' not in e]
    if bad: print('CONSOLE ERRORS:\n' + '\n'.join(bad)); sys.exit(1)
    print('SMOKE OK')

asyncio.run(main())
