"""LumaLab 1.8.2 browser test (360 x 780 and 412 x 915 touch phones, fake microphone).
- layouts the owner reported: Vocal Styles tabs never cover the "No pitch correction" box; the mixer is never wider than
  the phone (long track name) and is not scrolled sideways; Shift's Earlier / Later share the row; the track menu opens
  inside the screen; the FX AI sheet does not scroll sideways; no page-level horizontal overflow
- take saving: the clip is in the project right after Stop and the audio is in IndexedDB within 3 s
- crackle: live scheduling lead >= the context's output buffer (baseLatency); the offline click suite still finds 0 clicks
- moderation UI: the ban screen shows the reason, refuses a too-short appeal; sync status is 'local' when signed out
Screenshots: $SHOTS/v182-*.png.  Run: npm run build && python3 tests/e2e/v182.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8784
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

LONG = 'jairu. - 2 on - 179861326203'

async def close_sheets(page):
    await page.evaluate("document.querySelectorAll('[data-vsx]').forEach(b => b.click())")
    for _ in range(4):
        vis = page.locator('.sheet-close:visible')
        if await vis.count() == 0: break
        await vis.last.click(); await page.wait_for_timeout(300)

async def phone(b, w, h, first):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
    page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
    if first: ok(str(await page.evaluate("window.__lumalabVersion")).startswith('1.8.'), 'app reports version 1.8.x')
    await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
    tag = f'{w}px'

    # ---------- take saving ----------
    await page.click('[data-act=rec]')
    await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
    await page.wait_for_timeout(4500); await page.click('[data-rp=stop]')
    await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=4000)
    ok(True, f'{tag}: the take is a clip right after Stop')
    stored = await page.evaluate(f"(async () => {{ const L = {J}, id = L.app.project.clips[0].audioId; for (let i = 0; i < 30; i++) {{ if (await L.store.getAudio(id)) return true; await new Promise(r => setTimeout(r, 100)); }} return false; }})()")
    ok(stored, f'{tag}: the take is stored in IndexedDB within 3 s')
    await page.evaluate(f"(()=>{{const L={J}, t=L.app.project.tracks.find(t=>t.type==='audio'); t.name={LONG!r}; L.app.selectedTrack=t.id; L.app.emit('change');}})()")
    await page.wait_for_timeout(300)

    # ---------- crackle: live lead ----------
    if first:
        r = await page.evaluate(f"(async () => {{ const e = {J}.engine; await e.init(); return [e.lead(), e.ctx.baseLatency || 0, e.latencyHint]; }})()")
        ok(r[0] >= min(0.12, r[1]) and r[0] >= 0.006, f'live lead {r[0]*1000:.1f} ms >= output buffer {r[1]*1000:.1f} ms (hint {r[2]})')
        rows = await page.evaluate("(async () => { const m = await import('./js/audio/clicktest181.js'); return await m.clickSuite({ sr: 48000 }); })()")
        ok(len(rows) == 8 and all(x['clicks'] == 0 and x['finite'] for x in rows), f"offline click suite: {sum(x['clicks'] for x in rows)} clicks in {len(rows)} renders")

    # ---------- mixer ----------
    await page.evaluate("document.querySelector('#tl') && (document.querySelector('#tl').scrollLeft = 600)")
    await page.click('[data-act=mixer]'); await page.wait_for_timeout(500)
    m = await page.evaluate("(()=>{const main=document.querySelector('#st-main'), mx=document.querySelector('.mx8'); const r=[...mx.children].map(e=>e.getBoundingClientRect()); return {sl: main.scrollLeft, sw: mx.scrollWidth, cw: mx.clientWidth, left: Math.min(...r.map(x=>x.left)), right: Math.max(...r.map(x=>x.right)), vw: innerWidth};})()")
    ok(m['sl'] == 0 and m['sw'] <= m['cw'] + 1 and m['left'] >= 0 and m['right'] <= m['vw'] + 0.5, f'{tag}: mixer fits the phone with a long name (scroll {m["sl"]}, {m["sw"]}/{m["cw"]} px, {m["left"]:.0f}..{m["right"]:.0f})')
    await page.screenshot(path=f'{SHOTS}/v182-{w}-mixer.png')
    await page.locator('.mx8 [data-act=trackmenu]').first.click(); await page.wait_for_timeout(300)
    mr = await page.evaluate("(()=>{const m=document.querySelector('.popmenu').getBoundingClientRect(); return [m.top, m.bottom, m.left, m.right, innerHeight, innerWidth];})()")
    ok(mr[0] >= 0 and mr[1] <= mr[4] and mr[2] >= 0 and mr[3] <= mr[5], f'{tag}: track menu inside the screen ({mr[0]:.0f}..{mr[1]:.0f} of {mr[4]})')
    await page.screenshot(path=f'{SHOTS}/v182-{w}-menu.png')
    await page.keyboard.press('Escape'); await page.mouse.click(5, 5); await page.wait_for_timeout(200)
    await page.click('[data-act=mixer]'); await page.wait_for_timeout(300)

    # ---------- Vocal Styles ----------
    await page.evaluate("import('./js/ui/vocalstyles.js').then(m => m.openVocalStyles())"); await page.wait_for_timeout(600)
    await page.click('[data-vscat=hiphop]'); await page.wait_for_timeout(250)
    await page.locator('[data-vsstyle]').first.click(); await page.wait_for_timeout(400)
    v = await page.evaluate("(()=>{const n=document.querySelector('[data-vsnocorr]'), t=document.querySelector('.vs7-tabs'); return n && t ? [n.getBoundingClientRect().bottom, t.getBoundingClientRect().top] : null;})()")
    ok(v is not None and v[0] <= v[1] + 0.5, f'{tag}: Vocal Styles tabs below the "No pitch correction" box ({v})')
    await page.screenshot(path=f'{SHOTS}/v182-{w}-vocalstyles.png')
    await close_sheets(page)

    # ---------- FX AI ----------
    await page.evaluate("import('./js/ui/fxai.js').then(m => m.openFxAI())"); await page.wait_for_timeout(600)
    f = await page.evaluate("(()=>{const b=[...document.querySelectorAll('.sheet-body')].pop(); return [b.scrollWidth, b.clientWidth, getComputedStyle(b).overflowX];})()")
    ok(f[0] <= f[1] + 1 or f[2] == 'hidden', f'{tag}: FX AI sheet does not scroll sideways ({f})')
    await page.screenshot(path=f'{SHOTS}/v182-{w}-fxai.png')
    await close_sheets(page)

    # ---------- Shift ----------
    await page.evaluate(f"(async()=>{{const c={J}.app.project.clips[0]; const m=await import('./js/ui/cliptools.js'); m.openClipMore(document.querySelector('.clip')||document.body, c, {{}});}})()"); await page.wait_for_timeout(500)
    await page.locator('.clipmenu button', has_text='Shift').first.click(); await page.wait_for_timeout(400)
    s = await page.evaluate("(()=>{const bs=[...document.querySelectorAll('.cm-two.big .btn')]; return bs.map(b=>[b.getBoundingClientRect().width, b.scrollWidth, b.clientWidth]);})()")
    ok(len(s) == 2 and abs(s[0][0] - s[1][0]) < 2 and all(x[1] <= x[2] + 1 for x in s), f'{tag}: Shift Earlier / Later share the row, labels not clipped ({s})')
    await page.screenshot(path=f'{SHOTS}/v182-{w}-shift.png')
    await page.keyboard.press('Escape'); await close_sheets(page)

    sw = await page.evaluate("[document.scrollingElement.scrollWidth, innerWidth]")
    ok(sw[0] <= sw[1], f'{tag}: no page-level horizontal overflow ({sw})')

    # ---------- moderation UI + sync status ----------
    if first:
        st = await page.evaluate("import('./js/sync.js').then(m => m.syncStatus())")
        ok(st == 'local', f'sync status when signed out: {st}')
        await page.evaluate("import('./js/ui/banscreen.js').then(m => m.showBanScreen({ banned: true, kind: 'spam', reason: 'Automatic ban: too many follows in a short time (spam)', since: new Date().toISOString(), appeal: null }))")
        await page.wait_for_selector('.ban-screen')
        txt = await page.inner_text('.ban-screen')
        ok('banned' in txt and 'too many follows' in txt and 'Send appeal' in txt, 'ban screen shows the reason and the appeal form')
        await page.fill('#ban-msg', 'short'); await page.click('.ban-form button[type=submit]'); await page.wait_for_timeout(200)
        ok(not await page.locator('[data-err]').is_hidden(), 'a too-short appeal is refused on the device')
        await page.screenshot(path=f'{SHOTS}/v182-{w}-ban.png')
        await page.evaluate("import('./js/ui/banscreen.js').then(m => m.hideBanScreen())")
    ok(not errs, f'{tag}: no page errors {errs[:3]}')
    await ctx.close()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        await phone(b, 412, 915, True)
        await phone(b, 360, 780, False)
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.8.2 checks passed'}")
    sys.exit(1 if fails else 0)

asyncio.run(main())
