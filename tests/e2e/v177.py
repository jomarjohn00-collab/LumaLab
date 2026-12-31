"""LumaLab 1.7.7 browser test: AutoPitch pill (dot = on/off, label = Vocal Styles, settings = LumaTune), Vocal Styles
edits track.tune only, track menu order + long-press, Mastering Reference Matching (real reference file, fitted bands in
the live mastering chain), and the studio / Vocal Styles / Mastering at 360, 820 and 1366 px with no horizontal overflow.
Run: npm run build && python3 tests/e2e/v177.py"""
import asyncio, http.server, threading, functools, os, sys, wave, struct, math, random, base64
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8778
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

def dark_reference(path, sr=44100, secs=4):
    """noise through a one-pole low-pass: a much darker song than the fake-mic take"""
    rnd = random.Random(5); y = 0.0; fr = []
    for _ in range(sr * secs):
        y += 0.15 * (rnd.uniform(-1, 1) - y); v = int(max(-1, min(1, y * 2.5)) * 32767); fr.append(struct.pack('<hh', v, v))
    with wave.open(path, 'wb') as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr); w.writeframes(b''.join(fr))

async def overflow(page): return await page.evaluate("document.documentElement.scrollWidth - innerWidth")

async def main():
    threading.Thread(target=serve, daemon=True).start()
    ref = os.path.join(SHOTS, 'v177-dark-reference.wav'); dark_reference(ref)
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, permissions=['microphone'])
        page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(3500); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=8000)
        await page.evaluate(f"""(async()=>{{const L={J}, t=L.app.project.tracks.find(t=>t.type==='audio'); L.app.selectedTrack=t.id; const m=await import('./js/model/effects-def.js');
          t.fx=[m.newFx('highpass',{{frequency:90}}),m.newFx('plateReverb',{{mix:0.2}})]; L.app.emit('change');}})()""")
        T = f"{J}.app.project.tracks.find(t=>t.id==={J}.app.selectedTrack)"
        fx0 = await page.evaluate(f"JSON.stringify({T}.fx)")
        # AutoPitch dot: on / off without opening anything
        await page.click('[data-act=aptoggle]'); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"!!{T}.tune?.enabled") and not await page.locator('.vs7-sheet').count(), 'AutoPitch dot turns Tune on (no panel)')
        ok(await page.evaluate("document.querySelector('[data-act=aptoggle]').getAttribute('aria-checked')") == 'true', 'dot is a switch, aria-checked true')
        await page.click('[data-act=aptoggle]'); await page.wait_for_timeout(150)
        ok(not await page.evaluate(f"!!{T}.tune?.enabled"), 'AutoPitch dot turns Tune off again')
        # label → Vocal Styles; a second tap does not stack a second panel
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        await page.evaluate("document.querySelector('[data-act=autopitch]').click()"); await page.wait_for_timeout(200)
        ok(await page.locator('.vs7-sheet').count() == 1, 'Vocal Styles opens once')
        tabs = await page.eval_on_selector_all('[data-vscat]', 'e => e.map(x => x.textContent.trim())')
        ok(len(tabs) >= 4, f'categories {tabs}')
        for cat in await page.eval_on_selector_all('[data-vscat]', 'e => e.map(x => x.dataset.vscat)'):
            await page.click(f'[data-vscat="{cat}"]'); await page.wait_for_timeout(60)
            sid = await page.eval_on_selector('[data-vsstyle]', 'e => e.dataset.vsstyle')
            await page.click(f'[data-vsstyle="{sid}"]'); await page.wait_for_timeout(80)
            ok(await page.evaluate(f"{T}.tune.enabled") and await page.evaluate(f"JSON.stringify({T}.fx)") == fx0, f'{cat}: style {sid} turns AutoPitch on, FX untouched')
        ok(await page.locator('[data-vsnocorr]').count() == 1 and await page.locator('[data-vsk]').count() == 0, '1.7.9: no Intensity (pitch correction) knob on a non-Classic style')
        await page.click('[data-vscat="essentials"]'); await page.click('[data-vsstyle="classic"]'); await page.wait_for_timeout(80)
        await page.evaluate("(()=>{const r=document.querySelector('[data-vsk]'); r.value=80; r.dispatchEvent(new Event('input',{bubbles:true})); r.dispatchEvent(new Event('change',{bubbles:true}));})()")
        ok(abs(await page.evaluate(f"{T}.tune.strength") - 0.8) < 1e-6, 'intensity knob 80 %')
        ok(await page.evaluate("document.querySelector('[data-act=autopitch]').classList.contains('on')"), 'pill shows On')
        await page.screenshot(path=os.path.join(SHOTS, 'v177-vocalstyles-412.png'))
        await page.click('.vs7-sheet [data-vsset]'); await page.wait_for_selector('.tune-sheet .tune-panel'); ok(True, 'settings button opens LumaTune')
        await page.click('.tune-sheet .sheet-close'); await page.wait_for_timeout(250)
        await page.click('.vs7-sheet [data-vsx]'); await page.wait_for_timeout(300)
        # track menu order
        if not await page.locator('.tl-row[data-track] [data-act=trackmenu]').count(): await page.locator('.tl-row[data-track] [data-act=strip]').first.click(); await page.wait_for_timeout(200)  # phone: compact header → mini strip
        await page.locator('.tl-row[data-track] [data-act=trackmenu]').first.click(); await page.wait_for_selector('.popmenu')
        labels = await page.eval_on_selector_all('.popmenu button', 'e => e.map(x => x.textContent.trim())')
        want = ['Effects', 'Duplicate', 'Move Up', 'Move Down', 'Collapse', 'Freeze', 'Rename', 'Change Color', 'Export as MP3', 'Export as WAV']
        ok([l for l in labels if l in want] == want and labels[-1] == 'Remove', f'track menu {labels}')
        await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        head = page.locator('.tl-row[data-track] .tl-head').first; bb = await head.bounding_box()
        await page.mouse.move(bb['x'] + 20, bb['y'] + 10); await page.mouse.down(); await page.wait_for_timeout(700)
        ok(await page.locator('.popmenu').count() == 1, 'long-press on the track header opens the track menu')
        await page.mouse.up(); await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        # Mastering Reference Matching
        await page.evaluate(f"{J}.app.emit('navigate','mastering')"); await page.wait_for_selector('[data-mref]')
        await page.evaluate("b => { document.body.dataset.v177ref = b; }", base64.b64encode(open(ref, 'rb').read()).decode())
        async with page.expect_file_chooser() as fc: await page.click('[data-mref]')
        await (await fc.value).set_files(ref)
        await page.wait_for_selector('[data-mrefbands]', timeout=60000)
        mt = await page.evaluate(f"{J}.app.project.mastering.match")
        ok(mt and mt['on'] and 1 <= len(mt['bands']) <= 8, f"reference matched: {len(mt['bands']) if mt else 0} bands {mt and mt['bands']}")
        # every band moves the mix toward the reference: its sign is the sign of (reference − mix) at its frequency
        signs = await page.evaluate(f"""(async()=>{{const M=await import('./js/dsp/matcheq.js'), R=await import('./js/audio/render.js'), L={J};
          const p=structuredClone(L.app.project); delete p.mastering.match; const mix=await R.renderMix(p,{{sampleRate:L.engine.ctx.sampleRate,mastering:'pre',limiter:false}});
          const ab=await (await fetch('data:audio/wav;base64,' + document.body.dataset.v177ref)).arrayBuffer(); const ref=await L.engine.ctx.decodeAudioData(ab);
          const ch=b=>Array.from({{length:b.numberOfChannels}},(_,i)=>b.getChannelData(i)); const f=M.fitMatchEq(M.bandSpectrum(ch(mix),mix.sampleRate).db, M.bandSpectrum(ch(ref),ref.sampleRate).db);
          return L.app.project.mastering.match.bands.map(b=>{{const i=M.MATCH_CENTERS.reduce((bi,c,j)=>Math.abs(Math.log(c/b.freq))<Math.abs(Math.log(M.MATCH_CENTERS[bi]/b.freq))?j:bi,0); return Math.sign(b.gain)===Math.sign(f.target[i]);}});}})()""")
        ok(signs and all(signs), f'every band moves the mix toward the reference {signs}')
        ok(await page.evaluate(f"{J}.app.project.mastering.enabled"), 'mastering switched on')
        await page.evaluate(f"{J}.engine.sync()"); await page.wait_for_timeout(300)
        live = await page.evaluate(f"(()=>{{const m={J}.engine.graph?.master?.mst; return m ? m.matchBands.map(b=>[Math.round(b.frequency.value), +b.gain.value.toFixed(1)]) : null; }})()")
        ok(live is not None and sum(1 for f, g in live if abs(g) > 0.05) == len(mt['bands']), f'live mastering chain runs the bands {live}')
        await page.evaluate("(()=>{const r=document.querySelector('[data-mrefamount]'); r.value=50; r.dispatchEvent(new Event('change',{bubbles:true}));})()")
        ok(abs(await page.evaluate(f"{J}.app.project.mastering.match.amount") - 0.5) < 1e-6, 'match amount 50 %')
        await page.screenshot(path=os.path.join(SHOTS, 'v177-reference-412.png'), full_page=True)
        await page.click('[data-mrefclear]'); await page.wait_for_timeout(200)
        ok(not await page.evaluate(f"!!{J}.app.project.mastering.match"), 'Clear removes the match')
        # viewports
        for w, h in [(360, 780), (820, 1180), (1366, 900)]:
            await page.set_viewport_size({'width': w, 'height': h}); await page.wait_for_timeout(400)
            await page.evaluate(f"{J}.app.emit('navigate','mastering')"); await page.wait_for_timeout(400)
            o1 = await overflow(page); await page.screenshot(path=os.path.join(SHOTS, f'v177-mastering-{w}.png'))
            await page.evaluate(f"{J}.app.emit('navigate','studio')"); await page.wait_for_selector('.studio .st-tools'); await page.wait_for_timeout(400)
            tools_fit = await page.evaluate("(()=>{const t=document.querySelector('.st-tools'); return [...t.querySelectorAll('button')].filter(b=>b.offsetParent).every(b=>{const r=b.getBoundingClientRect(); return r.right<=innerWidth+1 && r.left>=-1;});})()")
            await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet'); await page.wait_for_timeout(350)
            o2 = await overflow(page); vs_fit = await page.evaluate("(()=>{const s=document.querySelector('.vs7-sheet'); const r=s.getBoundingClientRect(); return r.right<=innerWidth+1 && r.left>=-1 && s.scrollWidth<=s.clientWidth+1;})()")
            await page.screenshot(path=os.path.join(SHOTS, f'v177-studio-{w}.png'))
            await page.click('.vs7-sheet [data-vsx]'); await page.wait_for_timeout(300)
            ok(o1 <= 1 and o2 <= 1 and tools_fit and vs_fit, f'{w}px: no horizontal overflow (mastering {o1}, studio {o2}), tool row fits {tools_fit}, Vocal Styles fits {vs_fit}')
        ok(not errs, f'no page errors {errs[:3]}')
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.7.7 browser checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
