"""LumaLab 1.6.7 browser checks (headless Chromium, fake mic):
  * narrow phones (320, 360, 390, 430 px): nothing in the studio header/bar, recording panel, tool row or transport sticks
    out of the screen; the project title keeps >= 70 px; style names don't wrap; no horizontal page overflow;
  * Lyrics tab while recording: the recording panel collapses to one line and the lyrics area keeps most of the screen;
    lyrics font size and auto-scroll;
  * AutoPitch sheet: key pill + dropdown (12 notes, 12 scales), AutoDetect Key on a recorded 220 Hz (A) take, intensity
    knob 1-100 %, styles apply instantly (undo restores), retune speed / humanize / formant / mix;
  * vocal styles in +Fx apply without a confirm dialog;
  * Splitter with a pool of 2 workers gives the same stems as 1 worker (quick split) and reports an ETA.
Run: npm run build && python3 tests/e2e/v167.py"""
import asyncio, http.server, threading, functools, os, sys, math, struct, wave, tempfile
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8777
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()
def tone_wav():
    path = os.path.join(tempfile.gettempdir(), 'lumalab-a-minor.wav'); sr = 44100
    notes = [220, 261.63, 329.63, 246.94, 293.66, 220, 196, 220]  # A minor-ish phrase
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); fr = bytearray()
        for k, f in enumerate(notes):
            for i in range(int(sr * 0.5)):
                t = i / sr; env = min(1, t * 20) * min(1, (0.5 - t) * 20)
                v = env * (0.5 * math.sin(2 * math.pi * f * t) + 0.2 * math.sin(4 * math.pi * f * t))
                fr += struct.pack('<h', int(v * 20000))
        w.writeframes(bytes(fr))
    return path

OVERFLOW = """() => { const W = innerWidth, bad = [];
  for (const sel of ['.st-top', '.st-bar', '.recpanel:not([hidden])', '.st-tools', '.transport']) {
    for (const el of document.querySelectorAll(sel + ' button, ' + sel + ' .chip, ' + sel + ' .time, ' + sel + ' .rp-timer, ' + sel + ' .rp-state')) {
      const r = el.getBoundingClientRect(); if (!r.width || getComputedStyle(el).visibility === 'hidden') continue;
      const sc = el.closest('.st-tools'); if (sc && sc.scrollWidth > sc.clientWidth + 1) { bad.push('tools row scrolls'); break; }
      if (r.right > W + 0.5 || r.left < -0.5) bad.push(`${sel} ${(el.dataset.act || el.dataset.rp || el.className || el.textContent).toString().slice(0, 30)} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
  }
  const t = document.querySelector('.st-title').getBoundingClientRect().width;
  const st = document.querySelector('#rp-state'); const stateLines = st && st.offsetParent ? Math.round(st.getBoundingClientRect().height / parseFloat(getComputedStyle(st).lineHeight || 20)) : 1;
  return { bad, title: Math.round(t), page: document.documentElement.scrollWidth - W, stateH: st ? st.getBoundingClientRect().height : 0 };
}"""

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    wav = tone_wav()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        for W in (320, 360, 390, 430):
            ctx = await b.new_context(viewport={'width': W, 'height': 760}, permissions=['microphone'], has_touch=True)
            page = await ctx.new_page()
            page.on('console', lambda m: errors.append(f'{W}: {m.text}') if m.type == 'error' else None)
            page.on('pageerror', lambda e: errors.append(f'{W}: {e}'))
            await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
            await page.click('[data-q=record]'); await page.wait_for_selector('.studio'); await page.wait_for_timeout(300)
            await page.evaluate(f"(()=>{{const a={J}.app; a.project.name='My Song Demo Take'; a.emit('change');}})()")
            await session(page); r = await page.evaluate(OVERFLOW)
            ok(not r['bad'] and r['page'] <= 1, f'{W}px studio: everything on screen {r["bad"]} (page overflow {r["page"]})')
            ok(r['title'] >= 70, f'{W}px title keeps {r["title"]} px')
            await close_session(page)
            await page.click('[data-act=rec]'); await page.wait_for_timeout(1800)
            r = await page.evaluate(OVERFLOW)
            ok(not r['bad'], f'{W}px recording panel: Count-in / Pause / Stop on screen {r["bad"]}')
            ok(r['stateH'] < 30, f'{W}px recording state label on one line ({r["stateH"]:.0f} px)')
            await page.screenshot(path=os.path.join(SHOTS, f'v167-{W}-recording.png'))
            await page.click('[data-mode=lyrics]'); await page.wait_for_timeout(400)
            ly = await page.evaluate("""() => { const t = document.querySelector('.ly-text').getBoundingClientRect(), rp = document.querySelector('#recpanel').getBoundingClientRect(); return { h: t.height, top: t.top, bottom: t.bottom, rpTop: rp.top, rpH: rp.height, vh: innerHeight }; }""")
            ok(ly['h'] >= 0.3 * ly['vh'] and ly['bottom'] <= ly['rpTop'] + 1 and ly['rpH'] < 70, f'{W}px lyrics visible above a one-line recording panel ({ly})')
            r = await page.evaluate(OVERFLOW); ok(not r['bad'], f'{W}px lyrics + recording: on screen {r["bad"]}')
            await page.screenshot(path=os.path.join(SHOTS, f'v167-{W}-lyrics.png'))
            await page.click('[data-act=rec]'); await page.wait_for_timeout(600)
            if W == 360:
                # lyrics tools
                await page.fill('.ly-text', '\n'.join(f'line {i} of the song' for i in range(80)))
                fs0 = await page.evaluate("parseFloat(getComputedStyle(document.querySelector('.ly-text')).fontSize)")
                await page.click('[data-lysize="2"]'); fs1 = await page.evaluate("parseFloat(getComputedStyle(document.querySelector('.ly-text')).fontSize)")
                ok(fs1 == fs0 + 2, f'lyrics text bigger ({fs0} -> {fs1})')
                await page.click('[data-lyauto]'); ok(await page.evaluate(f"{J}.app.settings.lyricsAutoScroll === true"), 'auto-scroll toggled on')
                await page.evaluate(f"{J}.engine.seek(30)"); await page.evaluate("document.activeElement.blur()")
                await page.click('[data-act=play]'); await page.wait_for_timeout(1500); await page.click('[data-act=play]')
                st = await page.evaluate("document.querySelector('.ly-text').scrollTop"); ok(st > 20, f'lyrics auto-scrolled while playing (scrollTop {st})')
                ok(await page.evaluate(f"{J}.app.project.lyrics.startsWith('line 0')"), 'lyrics saved in the project')
                await page.click('[data-mode=tracks]'); await page.wait_for_timeout(300)
                # an A-minor take for AutoDetect
                nc = await page.evaluate(f"{J}.app.project.clips.length")
                await page.set_input_files('#hidden-import', wav); await page.wait_for_function(f"{J}.app.project.clips.length > {nc}", timeout=15000)
                await page.evaluate(f"(()=>{{const a={J}.app; const c=a.project.clips.at(-1); a.selectedTrack=c.trackId; a.emit('change');}})()"); await page.wait_for_timeout(300)
                await page.click('.st-tools [data-act=autopitch]'); await page.wait_for_selector('.ap-sheet')
                if not await page.locator('.ap-sheet .ap-switch.on').count(): await page.click('.ap-sheet [data-apon]'); await page.wait_for_timeout(100)  # 1.7.6: turned on by the user
                tid = await page.evaluate(f"{J}.app.selectedTrack")
                AP = f"{J}.app.project.tracks.find(t=>t.id==='{tid}').fx.find(f=>f.type==='autotune')"
                ok(await page.evaluate(f"!!{AP} && {AP}.enabled"), 'AutoPitch added + sheet opened')
                await page.click('[data-apkey]'); n = await page.eval_on_selector_all('[data-apnote]', 'e => e.length'); m = await page.eval_on_selector_all('[data-apscale]', 'e => e.length')
                ok(n == 12 and m == 12, f'key dropdown: {n} notes, {m} scales')
                await page.click('[data-apnote="7"]'); await page.click('[data-apscale="dorian"]')
                ok(await page.evaluate(f"{AP}.params.key === 7 && {AP}.params.scale === 'dorian'"), 'key G Dorian set')
                ok('G Dorian' in await page.inner_text('[data-apkey]'), 'key pill shows G Dorian')
                await page.click('[data-apdetect]'); await page.wait_for_function("/Detected|guess|project key|Could not/.test(document.querySelector('[data-apdmsg]')?.textContent || '')", timeout=20000)
                msg = await page.inner_text('[data-apdmsg]'); kk = await page.evaluate(f"[{AP}.params.key, {AP}.params.scale]")
                ok(kk[0] in (9, 0) and ('Detected' in msg or 'guess' in msg), f'AutoDetect Key: {msg} -> {kk}')
                await page.screenshot(path=os.path.join(SHOTS, 'v167-autopitch.png'))
                # knob
                await page.evaluate("(()=>{const r=document.querySelector('[data-apk]'); r.value=37; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
                ok(abs(await page.evaluate(f"{AP}.params.strength") - 0.37) < 1e-6 and (await page.inner_text('[data-appct]')) == '37%', 'intensity knob 37 %')
                await page.evaluate("(()=>{const r=document.querySelector('[data-apk]'); r.value=0; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
                ok((await page.inner_text('[data-appct]')) == '1%', 'intensity never below 1 %')
                await page.click('[data-apadv]')  # 1.7.3: the tuner controls live under "Fine-tune"
                for k, v in (('speed', 80), ('humanize', 0.5), ('formant', -2), ('mix', 0.75)):
                    await page.evaluate(f"(()=>{{const r=document.querySelector('[data-app={k}]'); r.value={v}; r.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
                    ok(abs(await page.evaluate(f"{AP}.params.{k}") - v) < 1e-6, f'{k} = {v}')
                n0 = await page.evaluate(f"{J}.app.project.tracks.find(t=>t.id==='{tid}').fx.length")
                await page.click('[data-apgroup=rnb]'); await page.click('[data-apstyle="Velvet"]')
                fx = await page.evaluate(f"{J}.app.project.tracks.find(t=>t.id==='{tid}').fx.map(f=>f.type)")
                ok(fx[1] == 'autotune' and len(fx) == 5, f'style Velvet applied instantly {fx}')
                ok(await page.evaluate(f"{AP}.params.scale") in ('minor', 'major', 'dorian', 'chromatic'), 'style keeps the chosen key')
                await page.click('.ap-sheet .sheet-close'); await page.wait_for_timeout(200)
                await page.click('[data-act=undo]'); n1 = await page.evaluate(f"{J}.app.project.tracks.find(t=>t.id==='{tid}').fx.length")
                ok(n1 == n0, f'undo restores the previous chain ({n1} == {n0})')
                # +Fx vocal style without a confirm
                await page.click('.st-tools [data-act=selfx]'); await page.wait_for_selector('.pfx [data-rack]')  # 1.7.2: +FX opens Presets & effects
                await page.click('.pfx [data-rack]'); await page.wait_for_selector('.fxs.open'); await page.click('.fxs [data-all]'); await page.wait_for_selector('.fxpanel')
                await page.click('[data-style="Natural"]'); await page.wait_for_timeout(300)
                ok(await page.query_selector('.confirm, .dlg-confirm') is None and await page.evaluate(f"{J}.app.project.tracks.find(t=>t.id==='{tid}').style?.name") == 'Natural', 'vocal style applied with no confirm')
                lines = await page.evaluate("[...document.querySelectorAll('.vs-btn small')].map(e => Math.round(e.getBoundingClientRect().height))")
                ok(max(lines) < 22, f'style names on one line {lines}')
                await page.click('.sheet-close'); await page.wait_for_timeout(200)
                # Splitter pool: 2 workers == 1 worker, ETA reported
                await page.evaluate(f"{J}.app.emit('navigate','splitter')"); await page.wait_for_selector('.splitter')
                res = await page.evaluate("""async () => { const m = await import('./js/ui/splitter.js'); const n = 44100 * 40, L = new Float32Array(n), R = new Float32Array(n);
                    for (let i = 0; i < n; i++) { const c = 0.3 * Math.sin(i * 0.031); L[i] = c + 0.2 * Math.sin(i * 0.17); R[i] = c - 0.15 * Math.sin(i * 0.07); }
                    const etas = []; const a = await m.poolSplit(L, R, { method: 'quick', size: 1 }); const b = await m.poolSplit(L, R, { method: 'quick', size: 2, onStage: (s, p, e) => e && etas.push(e) });
                    let d = 0; for (const st of ['vocals', 'others']) for (let c = 0; c < 2; c++) for (let i = 0; i < n; i += 7) d = Math.max(d, Math.abs(a[st][c][i] - b[st][c][i]));
                    return { d, workers: b.workers, etas: etas.length, eta: etas[0] || '', tempo: !!b.analysis?.tempo, width: b.width }; }""")
                ok(res['d'] < 1e-6 and res['workers'] == 2 and res['tempo'], f'parallel split == single ({res})')
                ok(res['etas'] >= 1 and 'left' in res['eta'], f'ETA shown ({res["eta"]})')
            await ctx.close()
        await b.close()
    bad = [e for e in errors if 'favicon' not in e]
    if bad: print('CONSOLE ERRORS:\n' + '\n'.join(bad))
    if fails or bad: print(f'V167 FAILED ({len(fails)})'); sys.exit(1)
    print('V167 OK')
asyncio.run(main())
