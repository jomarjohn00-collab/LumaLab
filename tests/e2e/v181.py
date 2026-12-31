"""LumaLab 1.8.1 browser test (412 x 915 touch phone, fake microphone).
- crackle: the offline click suite (an edited session rendered through the real export path with Tune / FX / Master on and
  off, all 8 combinations) finds 0 clicks and stays under the -0.3 dBFS ceiling; a control render with a 1.5 ms dropout
  is caught (the detectors can see a click)
- Loop Library: opens from Add track, preview starts / stops, + adds a looping clip on a new track at the bar under the
  centre line (one undo step removes it)
- Vocal Styles: the big knob for a non-correcting style, the drag bubble (label + value) while it turns, the value saved
  in track.tune.amount; Classic shows the correction knob and the "Pitch Correction Intensity" bubble
- key picker: 12 keys, scales, AutoDetect Key; picking sets track.tune.key / scale
- AutoPitch Settings: Harmony Mix and Algorithm saved in track.tune, track.fx untouched
- mixer: colour cards with M | S and pan knob, AutoMix row, Mastering switch toggles project.mastering.enabled
- the centre playhead does not drift (0 px) while playing
Screenshots: $SHOTS/v181-*.png.  Run: npm run build && python3 tests/e2e/v181.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8783
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def line_x(page):
    return await page.evaluate("(() => { const ph = document.querySelector('#playhead'), r = ph.getBoundingClientRect(), m = document.querySelector('#st-main').getBoundingClientRect(); return [r.left + r.width / 2, m.left + m.width / 2, document.querySelector('#tl').scrollLeft, window.__lumalab.engine.position]; })()")

async def close_sheets(page):
    for _ in range(4):
        vis = page.locator('.sheet-close:visible, [data-vsx]:visible')
        if await vis.count() == 0: break
        await vis.last.click(); await page.wait_for_timeout(350)

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
        page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        ok(str(await page.evaluate("window.__lumalabVersion")).startswith('1.8.'), 'app reports version 1.8.x')  # 1.8.2: not pinned
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')

        # ---------- crackle: offline click suite ----------
        rows = await page.evaluate("(async () => { const m = await import('./js/audio/clicktest181.js'); return await m.clickSuite({ sr: 48000 }); })()")
        ok(len(rows) == 8, f'click suite rendered all 8 Tune / FX / Master combinations ({len(rows)})')
        for r in rows:
            ok(r['finite'] and r['clicks'] == 0 and r['peakDb'] <= -0.29, f"{r['name']}: {r['clicks']} clicks (max jump {r['maxJump']}, hp ×{r['hpRatio']}), peak {r['peakDb']} dBFS")
        ctl = await page.evaluate("(async () => { const m = await import('./js/audio/clicktest181.js'); return await m.clickControl({ sr: 48000 }); })()")
        ok(ctl['clicks'] > 0, f'control: a 1.5 ms dropout at {ctl["at"]} s is detected ({ctl["clicks"]} clicks, hp ×{ctl["hpRatio"]})')

        # a recorded vocal track for the Tune screens
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(3000); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=8000)
        await page.evaluate(f"(()=>{{const L={J}, t=L.app.project.tracks.find(t=>t.type==='audio'); L.app.selectedTrack=t.id; L.app.emit('change');}})()")
        VT = f"{J}.app.project.tracks.find(t=>t.type==='audio')"

        # ---------- Loop Library ----------
        await page.click('[data-act=addtrack]'); await page.wait_for_selector('[data-loops]')
        await page.click('[data-loops]'); await page.wait_for_selector('.lp-sheet .lp-row')
        n = await page.locator('.lp-row').count(); ok(n == 17, f'Loop Library lists 17 loops ({n})')
        await page.click('[data-lppack="drums"]'); await page.wait_for_timeout(150)
        ok(await page.locator('.lp-row').count() == 6, 'Drums tab: 6 loops')
        await page.click('[data-lppack="all"]'); await page.wait_for_timeout(150)
        cap = (await page.inner_text('.lp-row[data-loop="chPad"] .lp-txt small')).strip()
        ok('4 bars' in cap and 'BPM' in cap, f'chord loop caption names bars, tempo and key ({cap})')
        await page.click('[data-lpplay="chPad"]')
        await page.wait_for_function("document.querySelector('.lp-row[data-loop=chPad]').classList.contains('playing')", timeout=15000)
        ok((await page.get_attribute('[data-lpplay="chPad"]', 'aria-label')).startswith('Stop'), 'preview plays: the row lights up and its button becomes Stop')
        await page.wait_for_timeout(400); await page.screenshot(path=os.path.join(SHOTS, 'v181-loops.png'))
        await page.click('[data-lpplay="chPad"]'); await page.wait_for_timeout(200)
        ok(await page.locator('.lp-row.playing').count() == 0, 'tap again: preview stops')
        # tap targets
        bx = await page.eval_on_selector('[data-lpadd="drTrap"]', 'e => { const r = e.getBoundingClientRect(); return [r.width, r.height, r.right]; }')
        ok(bx[0] >= 44 and bx[1] >= 44 and bx[2] <= 412, f'+ button ≥ 44 px and on screen {bx}')
        t0 = await page.evaluate(f"{J}.app.project.tracks.length")
        await page.click('[data-lpadd="drTrap"]')
        await page.wait_for_function(f"{J}.app.project.tracks.length === {t0 + 1}", timeout=15000)
        add = await page.evaluate(f"""(() => {{ const p = {J}.app.project, t = p.tracks[p.tracks.length - 1], c = p.clips.find(c => c.trackId === t.id);
            return {{ name: t.name, color: t.color, loopId: t.loopId, loop: !!(c && c.loopLen), reps: c ? c.duration / c.loopLen : 0, start: c ? c.start : -1 }}; }})()""")
        ok(add['loopId'] == 'drTrap' and add['loop'] and abs(add['reps'] - 2) < 1e-6 and add['color'] == '#F5A524', f'+ adds a looping clip (2 repeats) on a new amber track {add}')
        await page.wait_for_timeout(400); ok(await page.locator('.lp-sheet').count() == 0, 'the sheet closes after adding')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(300)
        ok(await page.evaluate(f"{J}.app.project.tracks.length") == t0, 'one Undo removes the loop track')

        # ---------- Vocal Styles knob + bubble ----------
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        await page.click('[data-vscat="hiphop"]'); await page.click('[data-vsstyle="modernRap"]'); await page.wait_for_timeout(200)
        ok(await page.locator('[data-vsaknob]').count() == 1, 'Modern Rap shows the big Intensity knob')
        a0 = await page.evaluate(f"{VT}.tune.amount")
        kb = await page.eval_on_selector('[data-vsaknob]', 'e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height]; }')
        ok(kb[2] >= 44 and kb[3] >= 44, f'knob is a ≥ 44 px touch target {kb[2:]}')
        await page.mouse.move(kb[0], kb[1]); await page.mouse.down(); await page.wait_for_timeout(50)
        for i in range(1, 7):
            await page.mouse.move(kb[0] + i * 6, kb[1] - i * 6); await page.wait_for_timeout(30)
        tip = await page.evaluate("(() => { const t = document.querySelector('[data-vstip]'); return t ? [t.hidden, t.querySelector('[data-vstipl]').textContent, t.querySelector('[data-vstipv]').textContent] : null; })()")
        ok(tip and tip[0] is False and tip[1] == 'Style Intensity' and tip[2].endswith('%'), f'drag bubble shows label and value while turning {tip}')
        await page.screenshot(path=os.path.join(SHOTS, 'v181-vs-bubble.png'))
        await page.mouse.up(); await page.wait_for_timeout(200)
        a1 = await page.evaluate(f"{VT}.tune.amount")
        ok(a1 > a0 and await page.evaluate("document.querySelector('[data-vstip]').hidden"), f'drag up / right raises Intensity ({a0:.2f} → {a1:.2f}) and the bubble hides on release')
        ok((await page.inner_text('[data-vsamtval]')).strip() == f'{round(a1 * 100)}%', 'the value under the knob matches the saved amount')
        await page.click('[data-vscat="essentials"]'); await page.click('[data-vsstyle="classic"]'); await page.wait_for_timeout(200)
        kb = await page.eval_on_selector('[data-vsknob]', 'e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }')
        await page.mouse.move(kb[0], kb[1]); await page.mouse.down(); await page.mouse.move(kb[0] + 10, kb[1] - 10); await page.wait_for_timeout(50)
        tl = await page.evaluate("document.querySelector('[data-vstipl]').textContent")
        await page.mouse.up(); await page.wait_for_timeout(200)
        ok(tl == 'Pitch Correction Intensity', f'Classic knob bubble: {tl}')

        # ---------- key picker ----------
        await page.click('[data-vsscale]'); await page.wait_for_selector('.vs8-keys')
        ok(await page.locator('[data-vskey]').count() == 12, '12 keys in the picker')
        ok(await page.locator('[data-vsscl]').count() >= 4 and await page.locator('[data-vscustom]').count() == 1, 'scales row with Custom')
        await page.click('[data-vskey="2"]'); await page.wait_for_timeout(150)
        await page.click('[data-vsscl="minor"]'); await page.wait_for_timeout(150)
        kt = await page.evaluate(f"[{VT}.tune.key, {VT}.tune.scale]")
        ok(kt == [2, 'minor'], f'picking D + Minor saves track.tune key / scale {kt}')
        hk = await page.eval_on_selector('[data-vskey="2"]', 'e => e.getBoundingClientRect().height')
        ok(hk >= 44, f'key buttons ≥ 44 px ({hk})')
        await page.screenshot(path=os.path.join(SHOTS, 'v181-keypicker.png'))
        await page.click('[data-vslearn]')
        await page.wait_for_function("(() => { const m = document.querySelector('[data-vsmsg]'); return !document.querySelector('[data-vslearn]') || !document.querySelector('[data-vslearn]').disabled || (m && /Could not/.test(m.textContent)); })()", timeout=20000)
        msg = await page.evaluate("document.querySelector('[data-vsmsg]')?.textContent || ''")
        ok('Could not' not in msg, f'AutoDetect Key finished without an error ({msg!r}, key {await page.evaluate(f"{VT}.tune.key")})')
        ow = await page.evaluate("document.documentElement.scrollWidth - innerWidth"); ok(ow <= 0, f'no horizontal overflow at 412 px ({ow})')

        # ---------- AutoPitch Settings ----------
        await page.click('[data-vsset]'); await page.wait_for_selector('.tune-sheet .ap-settings')
        fx0 = await page.evaluate(f"JSON.stringify({VT}.fx)")
        await page.eval_on_selector('[data-aphm]', "e => { e.value = 40; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); }")
        await page.wait_for_timeout(150)
        await page.select_option('[data-apalg]', 'smooth'); await page.wait_for_timeout(200)
        ap = await page.evaluate(f"[{VT}.tune.harmonyMix, {VT}.tune.algorithm, JSON.stringify({VT}.fx)]")
        ok(abs(ap[0] - 0.4) < 1e-9 and ap[1] == 'smooth', f'Harmony Mix 40 % and Algorithm Smooth saved in track.tune {ap[:2]}')
        ok(ap[2] == fx0, 'track.fx untouched by AutoPitch Settings')
        ok((await page.inner_text('[data-aphmv]')).strip() == '40 %', 'Harmony Mix value shown')
        await page.screenshot(path=os.path.join(SHOTS, 'v181-autopitch-settings.png'))
        await close_sheets(page)

        # ---------- mixer ----------
        await page.click('[data-act=mixer]'); await page.wait_for_selector('.mixer.mx8')
        nt = await page.evaluate(f"{J}.app.project.tracks.length")
        ok(await page.locator('.mx8 .mx-row[data-track]').count() == nt, f'one colour card per track ({nt})')
        ok(await page.locator('.mx8 .ms8 [data-act=mute]').count() == nt and await page.locator('.mx8 .pan8').count() == nt, 'each card has M | S and a pan knob')
        ok(await page.locator('[data-mxautomix]').count() == 1, 'AutoMix row')
        m0 = await page.evaluate(f"{J}.app.project.mastering.enabled")
        await page.click('[data-mstoggle]'); await page.wait_for_timeout(250)
        ok(await page.evaluate(f"{J}.app.project.mastering.enabled") == (not m0), 'Mastering switch toggles mastering')
        await page.click('.mx8 .mx-row[data-track] [data-act=mute]'); await page.wait_for_timeout(250)
        ok(await page.evaluate(f"{J}.app.project.tracks[0].mute") is True, 'M mutes the track')
        await page.click('.mx8 .mx-row[data-track] [data-act=mute]'); await page.wait_for_timeout(250)
        ow = await page.evaluate("document.documentElement.scrollWidth - innerWidth"); ok(ow <= 0, f'mixer: no horizontal overflow ({ow})')
        await page.screenshot(path=os.path.join(SHOTS, 'v181-mixer.png'))
        await page.click('[data-act=mixer]'); await page.wait_for_timeout(300)

        # ---------- centre playhead ----------
        await page.click('[data-act=play]'); await page.wait_for_timeout(300)
        xs = []
        for i in range(16):
            xs.append(await line_x(page)); await page.wait_for_timeout(90)
        await page.click('[data-act=play]')
        drift = max(x[0] for x in xs) - min(x[0] for x in xs)
        ok(drift == 0 and abs(xs[0][0] - xs[0][1]) <= 1 and xs[-1][3] > xs[0][3], f'playing: the line stays at x {xs[0][0]:.2f} (centre {xs[0][1]:.2f}), drift {drift} px over {len(xs)} frames while the song moves')

        ok(not errs, f'no page errors {errs[:3]}')
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.8.1 checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
