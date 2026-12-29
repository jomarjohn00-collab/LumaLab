"""LumaLab 1.7.0 browser checks (headless Chromium, phone viewport 412x915 @2.6):
  * Account card: name / @username / e-mail on normal one-line rows (never one character per line), buttons below;
  * Project tab: every row fits the screen, also with the large system font;
  * imported audio clips show no file name (waveform only); new tracks get distinct colours;
  * track effects sheet: opens from the "FX n" chip, slots in chain order, + adds rack effects, knobs change the real
    engine parameters, live meters read AnalyserNode data while playing, ducking builds a keyed sidechain in the graph,
    Pitch correction style tabs / key / scale / piano;
  * profile pictures upload with a plain insert (a fake Storage that refuses upserts like the real RLS did);
  * Settings → Report a bug: screenshot capture, multipart POST to FormSubmit with the attachment, e-mail fallback.
Run: npm run build && python3 tests/e2e/v170.py"""
import asyncio, http.server, threading, functools, os, re, sys, shutil, tempfile
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
HERE = os.path.dirname(__file__)
APPV = 'LumaLab ' + __import__('json').load(open(os.path.join(HERE, '..', '..', 'package.json')))['version']  # current app version
DIST = os.path.join(HERE, '..', '..', 'dist'); PORT = 8790
SHOTS = os.environ.get('SHOTS', os.path.join(HERE, 'shots')); os.makedirs(SHOTS, exist_ok=True)
FAKE = re.search(r'FAKE = r"""(.*?)"""', open(os.path.join(HERE, 'cloud.py')).read(), re.S).group(1)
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
    mp3 = os.path.join(tempfile.mkdtemp(), 'jairu. - confidwnt - 1797987 (denoised).mp3')
    shutil.copy(os.path.join(HERE, '..', 'fixtures', 'cc-by-song-25s.mp3'), mp3)
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2.6, has_touch=True, is_mobile=True, permissions=['microphone'])
        await ctx.add_init_script(FAKE)
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        shot = lambda n: page.screenshot(path=os.path.join(SHOTS, f'v170-{n}.png'))

        # ---------- 1. account card ----------
        await page.goto(f'http://127.0.0.1:{PORT}/#account'); await page.wait_for_selector('input[type=email]')
        await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profiles.push({ id: 'u1', username: 'jomarjohn00', display_name: 'Jomar John Andres', avatar_url: null, bio: '', visibility: 'public', invite_policy: 'everyone', musician_roles: ['singer'] })")
        await page.fill('input[type=email]', 'jomarjohn00.jomarjohn00@gmail.com'); await page.fill('input[type=password]', 'secret123')
        await page.locator('form button.primary').first.click(); await page.wait_for_timeout(800)
        await page.goto(f'http://127.0.0.1:{PORT}/#account'); await page.wait_for_selector('.prof-top .prof-id')
        g = await page.evaluate("""() => { const id = document.querySelector('.prof-id'), name = id.querySelector('b'), lines = [...id.children].map(e => e.getBoundingClientRect().height);
          const btns = document.querySelector('.prof-btns').getBoundingClientRect(), idr = id.getBoundingClientRect();
          return { w: idr.width, maxLine: Math.max(...lines), lh: parseFloat(getComputedStyle(name).lineHeight) || 24, btnTop: btns.top, idBottom: idr.bottom, page: document.documentElement.scrollWidth - innerWidth, text: id.innerText }; }""")
        ok(g['w'] > 200, f"name / e-mail column is {g['w']:.0f} px wide (was squeezed to one character)")
        ok(g['maxLine'] < 40, f"every identity row is one line ({g['maxLine']:.0f} px)")
        ok(g['btnTop'] >= g['idBottom'] - 1, 'View profile / Edit artist profile wrap below the name on a phone')
        ok('Jomar John Andres' in g['text'] and '@jomarjohn00' in g['text'] and g['page'] <= 0, 'name, @username and e-mail shown; no sideways scroll')
        await shot('account')

        # ---------- 2. profile picture upload (Storage refuses upserts, like the real RLS without a SELECT policy) ----------
        up = await page.evaluate("""async () => {
          const st = window.LUMALAB_TEST_CLOUD.storage, from = st.from.bind(st), seen = [];
          st.from = b => { const x = from(b), u = x.upload; x.upload = async (path, blob, o = {}) => { seen.push([b, path, !!o.upsert]); if (o.upsert) return { data: null, error: { message: 'new row violates row-level security policy', statusCode: '403' } }; return u(path, blob, o); }; return x; };
          const { artists } = await import('./js/social.js'); const blob = new Blob([new Uint8Array(64)], { type: 'image/webp' });
          const a = await artists.uploadImage('avatar', blob), c = await artists.uploadImage('cover', blob);
          return { a, c, seen }; }""")
        ok(all(not s[2] for s in up['seen']) and all(s[1].startswith('u1/') for s in up['seen']), f"avatar + cover uploaded with a plain insert into the owner's folder {up['seen']}")
        ok(up['a'].startswith('https://') and 'avatar-' in up['a'] and 'cover-' in up['c'], 'public URLs returned for both pictures')

        # ---------- 3. studio: import, clip label, project tab ----------
        await page.goto(f'http://127.0.0.1:{PORT}/#studio'); await page.wait_for_timeout(600)
        if await page.locator('[data-new]').count(): await page.click('[data-new]'); await page.wait_for_timeout(800)
        async with page.expect_file_chooser() as fc: await page.locator('[data-act=import]').first.click()
        await (await fc.value).set_files(mp3)
        await page.wait_for_function(f"{J}.app.project.clips.length > 0", timeout=30000); await page.wait_for_timeout(600)
        cl = await page.evaluate("""() => { const c = document.querySelector('.clip'); return { label: c.querySelector('.clip-name')?.innerText || '', canvas: !!c.querySelector('canvas'), h: c.querySelector('canvas').getBoundingClientRect().height, txt: c.innerText }; }""")
        ok(cl['label'] == '' and 'jairu' not in cl['txt'] and cl['canvas'] and cl['h'] > 30, f"imported clip shows no file name, waveform kept ({cl})")
        src = await page.evaluate(f"{J}.app.project.clips[0].source?.name || ''")
        ok('jairu' in src, 'the file name is still remembered in the clip source')
        await session(page); await page.click('[data-mode=project]'); await page.wait_for_selector('.pj-row')
        for fs in ('1', '1.35'):
            await page.evaluate(f"document.documentElement.style.setProperty('--fs', '{fs}')"); await page.wait_for_timeout(150)
            bad = await page.evaluate("() => [...document.querySelectorAll('.pj-row')].filter(r => { const a = r.getBoundingClientRect(), v = r.querySelector('b').getBoundingClientRect(), s = r.querySelector('svg').getBoundingClientRect(); return a.right > innerWidth + 0.5 || v.right > innerWidth || s.right > innerWidth; }).map(r => r.innerText)")
            ok(not bad, f'Project tab rows fit the screen at font scale {fs} {bad}')
        await shot('project-tab')
        await page.evaluate("document.documentElement.style.removeProperty('--fs')")
        await page.click('[data-mode=tracks]'); await page.wait_for_timeout(300)

        # ---------- 4. effects sheet ----------
        await fx_rack(page)
        hd = await page.evaluate("() => ({ track: !!document.querySelector('.fxs [data-tsel]'), close: !!document.querySelector('.fxs [data-close]'), presets: document.querySelector('.fxs-count').innerText, chip: document.querySelector('.fxs-chip').innerText })")
        ok(hd['track'] and hd['close'] and re.match(r'\d+ presets', hd['presets']), f'sheet header: track selector, close, preset pack {hd}')
        tid = await page.evaluate(f"{J}.app.project.tracks[0].id")
        for typ in ['noiseRemover', 'deEsser', 'chorusPro', 'eqTone', 'sweepFilter', 'balancer', 'roomVerb', 'mDelay', 'punch', 'tunePro']:
            await page.click('.fxs [data-addfx]'); await page.click(f'.fxs-addtile[data-type={typ}]'); await page.wait_for_timeout(120)
        types = await page.evaluate(f"{J}.app.project.tracks[0].fx.map(f => f.type)")
        ok(len(types) == 10, f'ten effects added in chain order {types}')
        slots = await page.evaluate("[...document.querySelectorAll('.fxs-slot:not(.add) small')].map(e => e.innerText)")
        ok(slots[:3] == ['Noise remover', 'De-esser', 'Chorus'] and slots[-1].startswith('Pitch'), f'slot tiles in chain order {slots}')
        chip = await page.evaluate("(() => { const r = document.querySelector('.tl-row[data-track]'), c = r.querySelector('.fx-chip, .fx-mini'); return c ? c.innerText : (r.querySelector('.trk-icon')?.getAttribute('aria-label') || ''); })()")  # 1.7.2 compact header: the count is in the header's label
        ok('FX 10' in chip, f'track header shows the FX count chip ({chip})')
        # tune panel
        lit = await page.evaluate("[...document.querySelectorAll('.fxs-piano .pk.lit')].map(k => k.innerText)")
        ok(sorted(lit) == sorted(['C', 'D', 'E', 'F', 'G', 'A', 'B']), f'C major lights the scale notes {lit}')
        await page.select_option('.fxs [data-tscale]', 'minor'); await page.wait_for_timeout(150)
        lit = await page.evaluate("[...document.querySelectorAll('.fxs-piano .pk.lit')].map(k => k.innerText)")
        ok(sorted(lit) == sorted(['C', 'D', 'D#', 'F', 'G', 'G#', 'A#']), f'C minor {lit}')
        await page.click('.fxs [data-pkey="9"]'); await page.wait_for_timeout(120); await page.click('.fxs [data-tstyle=choir]'); await page.wait_for_timeout(200)
        tp = await page.evaluate(f"(() => {{ const f = {J}.app.project.tracks[0].fx.at(-1), s = {J}.engine.graph?.strip('{tid}'); const i = s?.chain.instances.find(x => x.id === f.id); return {{ key: f.params.key, style: f.params.style, scale: f.params.scale, built: !!i, lat: i ? (i.inner || i).latency : 0 }}; }})()")
        ok(tp['key'] == 9 and tp['style'] == 'choir' and tp['scale'] == 'minor', f'piano key + style tabs + scale edit the effect {tp}')
        ok(tp['built'] and tp['lat'] > 0.01, f'Choir rebuilt the real pitch engine with harmony voices (latency {tp["lat"]*1000:.0f} ms)')
        await shot('fx-tune')
        # knobs change real parameters
        await page.locator('.fxs-slot', has_text='Reverb').click(); await page.wait_for_selector('.fxs-knob')
        nk = await page.locator('.fxs-knob').count(); ok(nk == 3, f'Reverb shows 3 knobs ({nk})')
        await page.evaluate("(() => { const r = document.querySelector('.fxs-knob[data-knob=amount] .fxs-range'); r.value = 800; r.dispatchEvent(new Event('input', { bubbles: true })); })()")
        rv = await page.evaluate(f"{J}.app.project.tracks[0].fx.find(f => f.type === 'roomVerb').params.amount")
        ok(abs(rv - 0.8) < 0.011, f'Amount knob sets the reverb amount ({rv})')
        vtxt = await page.inner_text('.fxs-knob[data-knob=amount] .v'); ok(vtxt == '80', f'knob value readout {vtxt}')
        # drag a knob with the pointer
        d = await page.locator('.fxs-knob[data-knob=length] .dial').bounding_box()
        await page.mouse.move(d['x'] + d['width'] / 2, d['y'] + d['height'] / 2); await page.mouse.down(); await page.mouse.move(d['x'] + d['width'] / 2, d['y'] + d['height'] / 2 - 66, steps=6); await page.mouse.up()
        ln = await page.evaluate(f"{J}.app.project.tracks[0].fx.find(f => f.type === 'roomVerb').params.length")
        ok(abs(ln - 0.6) < 0.05, f'dragging the Length knob up by 66 px adds ~30 ({ln:.2f})')
        # live meters
        await page.click('.transport [data-act=play]'); await page.wait_for_timeout(1500)
        db = await page.inner_text('.fxs-vis [data-db]')
        ok(db not in ('—', '') and float(db) < 0, f'spectrum meter reads the output level ({db} dBFS)')
        await shot('fx-reverb-playing')
        await page.locator('.fxs-slot', has_text='Balancer').click(); await page.wait_for_timeout(1500)
        gr = await page.inner_text('.fxs-vis [data-db]')
        ok(float(gr) < -0.5, f'gain-reduction meter shows real compression ({gr} dB)')
        await shot('fx-balancer-playing')
        await page.click('.transport [data-act=play]'); await page.wait_for_timeout(200)
        # remove + reorder
        n0 = len(types)
        await page.locator('.fxs-slot', has_text='M-Delay').click(); await page.click('.fxs [data-move="-1"]'); await page.wait_for_timeout(120)
        order = await page.evaluate(f"{J}.app.project.tracks[0].fx.map(f => f.type)")
        ok(order.index('mDelay') == order.index('roomVerb') - 1, 'move earlier reorders the chain')
        await page.click('.fxs [data-rm]'); await page.wait_for_timeout(120)
        ok(await page.evaluate(f"{J}.app.project.tracks[0].fx.length") == n0 - 1, 'remove takes the effect out of the chain')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(200)
        ok(await page.evaluate(f"{J}.app.project.tracks[0].fx.length") == n0, 'Undo brings it back (sheet re-renders)')
        # ducking under a second track
        await page.click('.fxs [data-close]'); await page.wait_for_timeout(300)
        await page.click('[data-act=addtrack]'); await page.wait_for_timeout(200)
        if await page.locator('[data-type=midi]').count(): await page.click('[data-type=midi]'); await page.wait_for_timeout(400)  # 1.7.6: Beat Maker no longer adds a track by itself
        for _ in range(4): await page.evaluate("document.querySelectorAll('.sheet-wrap .sheet-close').forEach(b => b.click())"); await page.wait_for_timeout(260)
        cols = await page.evaluate(f"{J}.app.project.tracks.map(t => t.color)")
        ok(len(set(cols)) == len(cols), f'tracks get distinct colours {cols}')
        await fx_rack(page)
        await page.locator('.fxs-slot', has_text='EQ').click()
        t2 = await page.evaluate(f"{J}.app.project.tracks[1].id")
        await page.select_option('.fxs [data-duck]', t2); await page.wait_for_timeout(300)
        dk = await page.evaluate(f"(() => ({{ duck: {J}.app.project.tracks[0].duck, keyed: !!{J}.engine.graph?.duckingOf('{tid}') }}))()")
        ok(dk['duck'] and dk['duck']['source'] == t2 and dk['keyed'], f'"Duck under" keys a sidechain from the other track {dk}')
        await page.select_option('.fxs [data-duck]', ''); await page.wait_for_timeout(200)
        ok(not await page.evaluate(f"!!{J}.engine.graph?.duckingOf('{tid}')"), 'Not ducked turns it off')
        await page.click('.fxs [data-all]'); await page.wait_for_selector('.fxpanel')
        ok(True, 'All settings opens the full effects panel'); await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(250)

        # ---------- 5. bug report ----------
        posts = []
        async def formsubmit(route):
            posts.append(route.request.post_data_buffer or b'')
            if len(posts) == 1: await route.fulfill(status=200, content_type='application/json', body='{"success":"true","message":"The form was submitted successfully."}')
            else: await route.fulfill(status=200, content_type='application/json', body='{"success":"false","message":"This form needs Activation. We\'ve sent you an email containing an \'Activate Form\' link."}')
        await page.route('https://formsubmit.co/**', formsubmit)
        await page.goto(f'http://127.0.0.1:{PORT}/#settings'); await page.wait_for_selector('[data-bug]')
        await page.click('[data-bug]'); await page.wait_for_selector('.bugform')
        info = await page.text_content('.bug-info pre')
        ok(APPV in info and 'screen' in info, 'version + device details are included automatically')
        await page.fill('.bugform textarea', 'The effects sheet does something odd when I tap the reverb knob twice.')
        await page.click('.bugform [data-capture]'); await page.wait_for_selector('.bug-pill'); await page.click('.bug-pill [data-now]')
        await page.wait_for_selector('.bugform [data-shot]:not([hidden])', timeout=15000)
        sz = await page.evaluate("(async () => { const i = document.querySelector('.bug-shot img'); await i.decode(); return [i.naturalWidth, i.naturalHeight]; })()")
        ok(sz[0] >= 400 and sz[1] >= 800, f'"Capture app screen" makes a screenshot of the app ({sz[0]}×{sz[1]})')
        await shot('bug-report')
        await page.click('.bugform [data-send]'); await page.wait_for_selector('.bugform', state='detached', timeout=10000)
        body = posts[0].decode('latin-1')
        ok('name="attachment"; filename="lumalab-screenshot.jpg"' in body and 'reverb knob twice' in body and 'name="app_version"' in body and APPV in body, 'multipart POST to FormSubmit with message, version and the screenshot attached')
        # fallback when FormSubmit is not activated yet
        await page.click('[data-bug]'); await page.wait_for_selector('.bugform')
        await page.fill('.bugform textarea', 'Second report'); await page.click('.bugform [data-send]')
        await page.wait_for_selector('.bugform [data-fb]:not([hidden])')
        fb = await page.inner_text('.bugform [data-fb]')
        ok('confirm' in fb and await page.locator('.bugform [data-email]').count() == 1, f'activation pending → e-mail app fallback offered ({fb[:80]}…)')
        await shot('bug-fallback')
        ok(not errors, f'no page errors {errors[:3]}')
        await b.close()
    if fails: print('FAILED:', fails); sys.exit(1)
    print('V170 OK')

asyncio.run(main())
