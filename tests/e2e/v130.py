"""v1.3.0 browser checks: loop playback wraps, speed/key shift, tap tempo, keyboard notes, chain blend, preset preview/edit.
Run: npm run build && python3 tests/e2e/v130.py"""
import asyncio, http.server, threading, functools, sys, os
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8767
def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()
J = 'window.__lumalab'
async def main():
    threading.Thread(target=serve, daemon=True).start(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 1280, 'height': 860}, permissions=['microphone'])
        page = await ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None); page.on('pageerror', lambda e: errors.append(str(e)))
        def ok(c, m): print(('✓ ' if c else '✗ ') + m, flush=True); assert c, m
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=beat]'); await page.wait_for_selector('.studio'); await page.wait_for_timeout(500)
        while await page.locator('.sheet-close').count(): await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(200)
        # tap tempo
        await page.click('[data-act=bpm]')
        for _ in range(5): await page.click('[data-tap]'); await page.wait_for_timeout(500)
        v = int(await page.input_value('[data-bpm]')); ok(110 <= v <= 130, f'tap tempo ~120 BPM (got {v})')
        await page.fill('[data-bpm]', '120'); await page.click('[data-set]')
        ok(await page.evaluate(f'{J}.app.project.bpm') == 120, 'tempo set')
        # loop: 1 bar at 120 bpm = 2 s
        await page.click('[data-act=transport]'); await page.fill('[data-lfrom]', '1'); await page.fill('[data-lto]', '1'); await page.click('[data-lset]')
        L = await page.evaluate(f'{J}.app.project.loop'); ok(L['on'] and abs(L['end'] - 2) < 1e-6, f'loop region bars 1-1 = {L}')
        await page.click('[data-act=play]'); await page.wait_for_timeout(3000)
        pos = await page.evaluate(f'{J}.engine.position'); ok(0 <= pos < 2, f'playhead wrapped inside loop (pos {pos:.2f}s after 3 s)')
        await page.click('[data-act=play]')
        # speed + key shift
        await page.click('[data-act=transport]')
        await page.evaluate("(()=>{const r=document.querySelector('[data-speed]'); r.value=75; r.dispatchEvent(new Event('change',{bubbles:true}));})()")
        await page.check('[data-keep]')
        rate, pitch = await page.evaluate(f'[{J}.engine.rate, {J}.engine.pitch]'); ok(rate == 0.75 and pitch == 5, f'speed 75% with key kept (+{pitch} st)')
        await page.click('[data-reset]'); await page.click('.sheet-close')
        ok(await page.evaluate(f'{J}.engine.rate') == 1, 'speed reset')
        await page.click('[data-act=loop]'); ok(not await page.evaluate(f'{J}.app.project.loop.on'), 'loop toggled off')
        # keyboard: plays a note on a synth track and records it
        await page.click('[data-act=keyboard]'); await page.wait_for_selector('.keys')
        await page.click('[data-act=play]') if False else None
        await page.evaluate(f'{J}.engine.play(0)'); await page.click('[data-krec]'); await page.wait_for_timeout(200)
        k = page.locator('.key[data-i="0"]'); box = await k.bounding_box()
        await page.mouse.move(box['x'] + box['width'] / 2, box['y'] + 150); await page.mouse.down(); await page.wait_for_timeout(400); await page.mouse.up()
        await page.keyboard.down('d'); await page.wait_for_timeout(300); await page.keyboard.up('d')
        await page.click('[data-krec]'); await page.evaluate(f'{J}.engine.stop()')
        n = await page.evaluate(f"{J}.app.project.clips.filter(c=>c.kind==='notes').reduce((a,c)=>a+c.pattern.notes.length,0)"); ok(n >= 2, f'keyboard recorded {n} notes')
        await page.click('.sheet-close')
        # chain blend + preset preview + edit
        await fx_rack(page); await page.click('.fxs [data-all]'); await page.select_option('[data-preset]', 'Studio'); await page.wait_for_timeout(200)
        await page.evaluate("(()=>{const r=document.querySelector('[data-blend]'); r.value=40; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
        bl = await page.evaluate(f'{J}.app.project.tracks[0].fxBlend'); ok(abs(bl - 0.4) < 1e-9, 'chain blend 40%')
        await page.click('[data-savepreset]'); await page.fill('.dlg input', 'Mine'); await page.click('.dlg .btn.primary'); await page.wait_for_timeout(200); await page.click('.sheet-close')
        await page.click('#nav [data-nav=effects]'); await page.click('[data-cat="myfx"]'); await page.click('[data-upedit="Mine"]'); await page.fill('[data-n]', 'Mine 2'); await page.fill('[data-d]', 'warm test'); await page.click('[data-save]')
        ups = await page.evaluate(f'{J}.app.settings.userPresets'); ok(ups[0]['name'] == 'Mine 2' and ups[0]['desc'] == 'warm test', 'preset renamed with description')
        before = await page.evaluate(f'{J}.app.project.tracks[0].fx.length')
        await page.click('[data-cat="genre"]'); await page.click('[data-preview="preset:Vintage"]'); await page.wait_for_selector('[data-revert]')
        mid = await page.evaluate(f'{J}.app.project.tracks[0].fxPreset'); ok(mid == 'Vintage', 'preview applied Vintage')
        await page.click('[data-revert]'); after = await page.evaluate(f'[{J}.app.project.tracks[0].fx.length, {J}.app.project.tracks[0].fxPreset]')
        ok(after[0] == before and after[1] != 'Vintage', 'preview reverted')
        # FLAC + mono export
        await page.click('#nav [data-nav=studio]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=export]'); await page.select_option('select[name=format]', 'flac'); await page.select_option('select[name=channels]', 'mono')
        async with page.expect_download(timeout=60000) as dl: await page.click('[data-go]')
        d = await dl.value; data = open(await d.path(), 'rb').read(); ok(data[:4] == b'fLaC' and (data[20] >> 1) & 7 == 0, f'FLAC mono export {d.suggested_filename} {len(data)} bytes')
        await page.wait_for_timeout(800)
        # version history: manual saves create versions; restore as copy
        await page.click('[data-act=save]'); await page.wait_for_selector('.np-sheet [data-name]'); await page.fill('.np-sheet [data-name]', 'Versions test'); await page.click('.np-sheet .np-ok'); await page.wait_for_selector('.ll-snack.show')  # 1.7.4: first Save asks for the project details
        await page.evaluate(f"{J}.app.project.bpm = 97"); await page.click('[data-act=save]'); await page.wait_for_timeout(300)
        vl = await page.evaluate(f"{J}.store.listVersions({J}.app.project.id).then(l=>l.map(v=>[v.reason,v.project.bpm]))"); print('  versions', vl); vs = len(vl); ok(vs >= 2, f'{vs} versions saved')
        await page.click('#nav [data-nav=projects]'); await page.click('.prow.current [data-menu]'); await page.click('.popmenu button:has-text("Version history")')
        await page.wait_for_selector('.vrow'); await page.locator('[data-copy]').nth(1).click(); await page.wait_for_selector('.studio')
        info = await page.evaluate(f"[{J}.app.project.bpm, {J}.app.project.name]"); print('  copy:', info)
        ok(info[0] == 120 and '(' in info[1], 'opened the older version as a copy')
        # desktop docked inspector + AutoPitch chip + automatic mastering
        ok(await page.locator('#st-insp .insp-tabs').count() == 1, 'desktop shows the docked inspector')
        await page.click('#st-insp [data-itab=mixer]'); ok(await page.locator('#st-insp .vstrip').count() >= 2, 'inspector mixer strips')
        await page.evaluate("(()=>{const r=document.querySelector('#st-insp [data-svol]'); r.value=0.5; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
        tid = await page.evaluate("document.querySelector('#st-insp [data-svol]').dataset.svol")
        ok(await page.evaluate(f"{J}.app.project.tracks.find(t=>t.id==='{tid}').volume") == 0.5, 'inspector fader sets track volume')
        await page.click('#st-insp [data-itab=master]'); await page.click('#st-insp [data-mpreset="Warm"]'); await page.click('#st-insp [data-mint="85"]')
        ms = await page.evaluate(f"{J}.app.project.mastering"); ok(ms['preset'] == 'Warm' and ms['intensity'] == 85 and ms['enabled'], 'inspector mastering tiles + Heavy')
        await page.evaluate(f"(()=>{{const a={J}.app; a.selectedTrack=a.project.tracks.find(t=>t.type==='audio')?.id || a.project.tracks[0].id; a.emit('change');}})()")
        aud = await page.evaluate(f"{J}.app.project.tracks.some(t=>t.type==='audio')")
        if aud:
            await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet'); await page.click('.vs7-sheet [data-vsset]'); await page.wait_for_selector('.tune-sheet')  # 1.7.7: the AutoPitch pill opens Vocal Styles; its settings button opens LumaTune; await page.click('.tune-sheet [data-ton]'); await page.wait_for_timeout(100); on = await page.evaluate(f"!!{J}.app.project.tracks.find(t=>t.id==={J}.app.selectedTrack).tune?.enabled"); ok(on, 'Tune chip turns LumaTune on (1.7.6: track.tune)'); await page.click('.tune-sheet .sheet-close'); await page.wait_for_timeout(250); await page.evaluate("document.querySelector('.vs7-sheet [data-vsx]')?.click()"); await page.wait_for_timeout(250)
        await page.evaluate(f"{J}.app.emit('navigate','mastering')"); await page.click('[data-auto]')
        await page.wait_for_selector('.m-stats', timeout=60000); why = await page.inner_text('[data-autowhy]'); ok('·' in why, f'automatic mastering: {why}')
        await b.close()
    bad = [e for e in errors if 'favicon' not in e]
    if bad: print('CONSOLE ERRORS:\n' + '\n'.join(bad)); sys.exit(1)
    print('V130 OK')
asyncio.run(main())
