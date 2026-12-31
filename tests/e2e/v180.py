"""LumaLab 1.8.0 browser test (412 x 915 touch phone, fake microphone): the Vocal Styles panel shows a 1–100 % Intensity
slider for every non-correcting style (default 70 %), the value is shown live, saved per track in the project, never adds
pitch correction, changes the running chain in place (no rebuild), and the panel fits the phone. Also: the smooth-FX
engine never swaps a track from its live chain to pre-rendered audio while playing, and Report a bug goes to the team
inbox. Screenshot: $SHOTS/v180-intensity.png.  Run: npm run build && python3 tests/e2e/v180.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8782
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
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
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
        page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(3000); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=8000)
        T = f"{J}.app.project.tracks.find(t=>t.id==={J}.app.selectedTrack)"
        await page.evaluate(f"(()=>{{const L={J}, t=L.app.project.tracks.find(t=>t.type==='audio'); L.app.selectedTrack=t.id; L.app.emit('change');}})()")
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        await page.click('[data-vscat="hiphop"]'); await page.click('[data-vsstyle="modernRap"]'); await page.wait_for_timeout(150)
        ok(await page.locator('[data-vsamt]').count() == 1, 'Modern Rap shows the Intensity slider')
        ok(await page.locator('[data-vsk]').count() == 0, 'no pitch-correction knob on Modern Rap')
        ok(await page.eval_on_selector('[data-vsamt]', 'e => [e.min, e.max, e.value].join()') == '1,100,70', 'slider 1–100 %, default 70 %')
        ok((await page.inner_text('[data-vsamtval]')).strip() == '70%', 'value shown: 70%')
        chain0 = await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return m.tuneChain({T}).map(f=>f.type);}})()")
        ok('autotune' not in chain0 and 'pitchcorrect' not in chain0, f'Modern Rap chain has no pitch correction {chain0}')
        await page.wait_for_timeout(400)
        # move the slider to 25 %: live value, saved per track, chain updated in place (same ids)
        ids0 = await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return m.tuneChain({T}).map(f=>f.id).join();}})()")
        await page.eval_on_selector('[data-vsamt]', "e => { e.value = 25; e.dispatchEvent(new Event('input', {bubbles: true})); }")
        ok((await page.inner_text('[data-vsamtval]')).strip() == '25%', 'value updates live while dragging (25%)')
        await page.eval_on_selector('[data-vsamt]', "e => e.dispatchEvent(new Event('change', {bubbles: true}))")
        ok(abs(await page.evaluate(f"{T}.tune.amount") - 0.25) < 1e-9, 'saved in the project: track.tune.amount = 0.25')
        ids1 = await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return m.tuneChain({T}).map(f=>f.id).join();}})()")
        ok(ids0 == ids1, 'same chain ids: the running effects are updated in place (smoothed), not rebuilt')
        mixes = await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); const t=structuredClone({T}); t.tune.amount=1; const a=m.tuneChain(t).find(f=>f.type==='compressor').params.ratio; t.tune.amount=0.25; const c=m.tuneChain(t).find(f=>f.type==='compressor').params.ratio; return [a,c];}})()")
        ok(mixes[0] > mixes[1] > 1, f'Intensity scales the compression ratio {mixes}')
        # other track / undo keeps it per track
        await page.evaluate(f"{J}.app.emit('change')"); await page.wait_for_timeout(200)
        ok((await page.inner_text('[data-vsamtval]')).strip() == '25%', 'panel shows the saved value after a refresh')
        # Classic keeps its own correction knob, no slider
        await page.click('[data-vscat="essentials"]'); await page.click('[data-vsstyle="classic"]'); await page.wait_for_timeout(150)
        ok(await page.locator('[data-vsk]').count() == 1 and await page.locator('[data-vsamt]').count() == 0, 'Classic: correction knob, no style slider')
        await page.click('[data-vsstyle="natural"]'); await page.wait_for_timeout(150)
        ok(await page.locator('[data-vsamt]').count() == 1, 'Natural (no correction) has the slider too')
        await page.click('[data-vscat="hiphop"]'); await page.click('[data-vsstyle="modernRap"]'); await page.wait_for_timeout(250)
        ow = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
        ok(ow <= 0, f'no horizontal overflow at 412 px ({ow})')
        box = await page.eval_on_selector('[data-vsamt]', 'e => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.height]; }')
        ok(box[0] >= 0 and box[1] <= 412 and box[2] >= 40, f'slider on screen with a ≥ 40 px touch target {box}')
        await page.screenshot(path=os.path.join(SHOTS, 'v180-intensity.png'))
        # smooth-FX engine policy: while playing, a live track is never swapped to pre-rendered audio
        r = await page.evaluate(f"""(async()=>{{const L={J}, e=L.engine || (await import('./js/audio/engine.js')).engine; await e.play(0); await new Promise(r=>setTimeout(r,300));
            const t={T}; const pre0=e.isPrerendered(t.id); t.tune.amount=0.6; e.sync(); await new Promise(r=>setTimeout(r,2500)); const pre1=e.isPrerendered(t.id); const busy=e.preBusy; e.stop(); return [pre0, pre1, busy];}})()""")
        ok(r[1] is False, f'no live → pre-rendered swap while playing {r}')
        # bug report goes to the team inbox with the founder in CC
        bug = await page.evaluate("(async()=>{const m=await import('./js/model/bugreport-core.js'); const fd=m.buildReport({message:'x', email:'', info:{app_version:'1.8.0', platform:'web'}}); return [m.BUG_ENDPOINT, fd.get('_cc'), m.mailtoUrl('S','B')];})()")
        ok(bug[0] == 'https://formsubmit.co/ajax/lumalabb1@gmail.com' and bug[1] == 'jomarjohn00@gmail.com' and bug[2].startswith('mailto:lumalabb1@gmail.com?cc=jomarjohn00%40gmail.com'), f'bug reports → lumalabb1@gmail.com, cc jomarjohn00@gmail.com {bug}')
        ok(not errs, f'no page errors {errs[:3]}')
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.8.0 checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
