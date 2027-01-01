"""LumaLab 1.8.4 browser test (headless Chromium; 360 x 780 touch phone for the UI part).
AUDIO — the user's report "it gets sped up and cracks when adding FX or autotune". A melody of exact equal-tempered notes
plays through the REAL live engine (engine.js + MixGraph in a running AudioContext, captured after the safety limiter)
at 44.1 kHz and 48 kHz while, mid-playback:
  fx+tune: a compressor + reverb is added, Tune (Classic) goes on, off, on again and the reverb is removed;
  pre:     a track that started on its pre-rendered "smooth FX" copy goes live when Tune goes on, a look-ahead limiter is
           added, Tune goes off and the compressor is bypassed.
Checks: 0 clicks (second-difference detector), tempo within 0.5 % (fit of every note change against the offline render of
the same note), capture length within 0.5 %, pitch of every untuned note within 0.5 % (8.6 cents), note changes on time
(≤ 12 ms untuned, ≤ 45 ms tuned — the tuner itself glides ~30 ms into a new note, measured on the offline render), and
every change handed over (engine.handovers). A baseline run with no changes has to pass the same checks.
UI — phone track headers like the reference (name + FX at 0:00, no M / S / volume squeezed in; folded to an icon column
while scrolled), the Track mixer panel (tap a header: M / S / FX / volume / pan knob with a value bubble, AutoMix,
Mastering switch, master volume; a tap on the lanes closes it), the clip tool pill never covers a track header, and the
Account page can't be dragged sideways.
Screenshots: $SHOTS/v184-*.png.  Run: npm run build && python3 tests/e2e/v184.py   (V184_AUDIO=0 / V184_UI=0 to skip a part)"""
import asyncio, http.server, threading, functools, os, sys, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8786
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

def judge(r, steps):
    bad = []
    if r['clicks'] != 0: bad.append(f"{r['clicks']} clicks at {r['clickAt']}")
    if abs(r['tempoRatio'] - 1) > 0.005: bad.append(f"tempo {r['tempoRatio']}")
    if abs(r['durationErrPct']) > 0.5: bad.append(f"length {r['durationErrPct']} %")
    if r['dryPitchErrCents'] > 8.6: bad.append(f"untuned pitch off by {r['dryPitchErrCents']} cents")
    if r['dryTimingErrMs'] > 12: bad.append(f"untuned note change {r['dryTimingErrMs']} ms late/early")
    if r['tunedTimingErrMs'] > 45: bad.append(f"tuned note change {r['tunedTimingErrMs']} ms late/early")
    if r['tunedPitchErrCents'] > 20: bad.append(f"tuned pitch {r['tunedPitchErrCents']} cents from the offline tuner")
    if r['notesMeasured'] < 20: bad.append(f"only {r['notesMeasured']} notes measured")
    if steps != 'none' and len(r['steps']) != 4: bad.append('not every change ran')
    return bad

async def audio(b):
    page = await b.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    page.set_default_timeout(0)
    await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
    out = {}
    for sr in [44100, 48000]:
        for steps in ['none', 'fx+tune', 'pre']:
            for attempt in (1, 2):  # a shared CI runner can drop one real-time block; a real bug fails twice
                r = await page.evaluate("async ([sr, steps]) => { const L = await import('./js/audio/livetest184.js'); return L.liveRun({ sr, steps }); }", [sr, steps])
                bad = judge(r, steps)
                if not bad: break
                print(f'        attempt {attempt} {sr} {steps}: {bad}', flush=True)
            out[f'{sr}-{steps}'] = r
            ok(r['ctxRate'] == sr, f'{sr} Hz context')
            ok(not bad, f"{sr} Hz live {steps}: clicks {r['clicks']}, tempo ×{r['tempoRatio']}, length {r['durationErrPct']:+} %, untuned pitch ≤ {r['dryPitchErrCents']} ct / timing ≤ {r['dryTimingErrMs']} ms, tuned timing ≤ {r['tunedTimingErrMs']} ms, max jump {r['maxJump']} {bad}")
            if steps != 'none': ok(r['steps'][-1]['handovers'] >= 4, f"{sr} Hz {steps}: every live change handed the track over ({r['steps'][-1]['handovers']})")
    json.dump(out, open(os.path.join(SHOTS, 'v184-audio.json'), 'w'), indent=1)
    ok(not errs, f'audio: no page errors {errs[:2]}')
    await page.close()

async def ui(b):
    ctx = await b.new_context(viewport={'width': 360, 'height': 780}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
    page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
    ok(str(await page.evaluate("window.__lumalabVersion")).startswith('1.8.'), 'app reports version 1.8.x')
    # a project with three audio tracks and a clip on each (no microphone needed)
    await page.evaluate(f"""(async()=>{{ const L={J}, P=await import('./js/model/project.js'), S=await import('./js/state.js');
      const p=P.createProject('Header test'); const sr=48000, n=sr*4, b=new AudioBuffer({{numberOfChannels:2,length:n,sampleRate:sr}}), a=new Float32Array(n);
      for (let i=0;i<n;i++) a[i]=0.3*Math.sin(2*Math.PI*220*i/sr)*(0.5+0.5*Math.sin(2*Math.PI*3*i/sr)); b.copyToChannel(a,0); b.copyToChannel(a,1);
      L.engine.cacheBuffer('hdr184', b);
      for (const nm of ['jairu. - right here - 1798774519313', '4-Others - take', '1-Vocals - lead']) {{ const t=P.createTrack(p,'audio',nm); P.addAudioClip(p,t.id,'hdr184',0.5,4,nm); }}
      p.tracks[2].fx=[{{...(await import('./js/model/effects-def.js')).newFx('compressor',{{}})}}];
      await S.openProject(p); location.hash='#studio'; }})()""")
    await page.wait_for_selector('.studio .tl-row[data-track]'); await page.wait_for_timeout(500)
    await page.evaluate("document.querySelector('#tl').scrollLeft = 0"); await page.wait_for_timeout(300)
    h = await page.evaluate("""(()=>[...document.querySelectorAll('.tl-row[data-track]')].map(r=>{const hd=r.querySelector('.tl-head').getBoundingClientRect(); const vis=s=>{const e=r.querySelector(s); if(!e) return false; const x=e.getBoundingClientRect(), cs=getComputedStyle(e); return cs.display!=='none' && x.width>0 && x.left>=hd.left-1 && x.right<=hd.right+1;};
      return {name: vis('.trk-name'), fx: vis('.fx-chip'), ms: vis('.ms'), vol: vis('.mt-vol'), w: Math.round(hd.width)};}))()""")
    ok(len(h) == 3 and all(x['name'] and x['fx'] and not x['ms'] and not x['vol'] for x in h), f'phone header at 0:00 = name + FX (M / S / volume moved to the Track mixer) {h}')
    await page.screenshot(path=f'{SHOTS}/v184-360-headers.png')
    # folds to the icon column once the song scrolls away from the start
    await page.evaluate(f"{J}.engine.seek(6)"); await page.wait_for_timeout(700)  # the song moves under the fixed centre line
    fold = await page.evaluate("(()=>{const i=document.querySelector('.tl-inner'); return [i.classList.contains('compact-head'), Math.round(document.querySelector('.tl-row[data-track] .tl-head').getBoundingClientRect().width), !!document.querySelector('.tl-row[data-track]:nth-of-type(4) .trk-fxb, .trk-fxb')];})()")
    ok(fold[0] and fold[1] <= 60 and fold[2], f'scrolled: headers fold to an icon column with an Fx badge on the track with effects {fold}')
    await page.screenshot(path=f'{SHOTS}/v184-360-folded.png')
    await page.evaluate(f"{J}.engine.seek(0)"); await page.wait_for_timeout(600)
    # Track mixer panel
    await page.click('.tl-row[data-track] .trk-icon'); await page.wait_for_selector('#tmix')
    mx = await page.evaluate("""(()=>{const m=document.querySelector('#tmix'), r=m.getBoundingClientRect(); const rows=[...m.querySelectorAll('.tmx-row')];
      return {rows: rows.length, each: rows.every(x=>x.querySelector('[data-act=mute]') && x.querySelector('[data-act=solo]') && x.querySelector('[data-act=fx]') && x.querySelector('[data-tvol]') && x.querySelector('[data-pan]') && x.querySelector('[data-act=trackmenu]')),
        automix: !!m.querySelector('[data-tmx=automix]'), master: !!m.querySelector('[data-tmx=mastering]'), mvol: !!m.querySelector('[data-mvol]'), inView: r.left>=0 && r.right<=innerWidth+1, sideways: m.scrollWidth<=m.clientWidth+1};})()""")
    ok(mx['rows'] == 3 and mx['each'] and mx['automix'] and mx['master'] and mx['mvol'] and mx['inView'] and mx['sideways'], f'tap a header: Track mixer with M / S / FX / volume / pan / ⋮ per track, AutoMix, Mastering, master volume {mx}')
    # pan knob: drag right, bubble shows "… R", the track pans
    k = page.locator('.tmx-row').nth(0).locator('[data-pan]'); bb = await k.bounding_box()
    await page.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await page.mouse.down()
    await page.mouse.move(bb['x'] + bb['width'] / 2 + 75, bb['y'] + bb['height'] / 2, steps=6)
    bub = await page.evaluate("(()=>{const b=document.querySelector('.tmx-row [data-pan] .bubble'); return [b.hidden, b.textContent];})()")
    await page.screenshot(path=f'{SHOTS}/v184-360-mixer-pan.png')
    await page.mouse.up()
    pan = await page.evaluate(f"{J}.app.project.tracks[0].pan")
    ok(0.4 <= pan <= 0.6 and not bub[0] and bub[1].endswith('R'), f'pan knob drag → pan {pan}, bubble "{bub[1]}"')
    # M in the panel mutes that track (same action as the lane header)
    await page.click('.tmx-row >> nth=1 >> [data-act=mute]'); await page.wait_for_timeout(300)
    ok(await page.evaluate(f"{J}.app.project.tracks[1].mute") is True, 'M in the Track mixer mutes the track (panel stays open)')
    ok(await page.locator('#tmix').count() == 1, 'the panel is still open after an edit')
    was = await page.evaluate(f"!!{J}.app.project.mastering?.enabled")
    await page.click('[data-tmx=mastering]'); await page.wait_for_timeout(300)
    ok(await page.evaluate(f"!!{J}.app.project.mastering?.enabled") != was, 'Mastering switch toggles mastering')
    await page.screenshot(path=f'{SHOTS}/v184-360-mixer.png')
    # a tap on the lanes closes it
    below = await page.evaluate("(()=>{const m=document.querySelector('#tmix').getBoundingClientRect(), t=document.querySelector('.st-tools').getBoundingClientRect(); return Math.round((m.bottom + t.top) / 2);})()")
    await page.mouse.click(300, below); await page.wait_for_timeout(300)  # empty timeline below the panel
    ok(await page.locator('#tmix').count() == 0 and await page.locator('.sheet:visible').count() == 0, 'a tap on the timeline closes the Track mixer (and opens nothing else)')
    # clip tool pill never covers a track header
    await page.evaluate(f"(()=>{{const L={J}; L.app.selectedClip=L.app.project.clips[0].id; L.app.selectedTrack=L.app.project.clips[0].trackId; L.app.emit('change');}})()"); await page.wait_for_timeout(500)
    ov = await page.evaluate("""(()=>{const b=document.querySelector('#clipbar'); if (!b || b.hidden) return -1; const r=b.getBoundingClientRect(); let o=0;
      for (const h of document.querySelectorAll('.tl-row[data-track] .tl-head')) { const q=h.getBoundingClientRect(); o += Math.max(0, Math.min(r.right,q.right)-Math.max(r.left,q.left)) * Math.max(0, Math.min(r.bottom,q.bottom)-Math.max(r.top,q.top)); }
      return Math.round(o);})()""")
    ok(ov == 0, f'clip tool pill does not cover any track header (overlap {ov} px²)')
    inview = await page.evaluate("(()=>{const r=document.querySelector('#clipbar').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth+1;})()")
    ok(inview, 'clip tool pill fully on screen')
    await page.screenshot(path=f'{SHOTS}/v184-360-clipbar.png')
    # Account page: never wider than the phone
    await page.evaluate("location.hash = '#account'"); await page.wait_for_timeout(900)
    sw = await page.evaluate("[document.scrollingElement.scrollWidth, innerWidth, document.querySelector('.account')?.scrollWidth || 0]")
    ok(sw[0] <= sw[1] and sw[2] <= sw[1], f'Account page cannot be dragged sideways {sw}')
    fe = await page.evaluate("import('./js/errors.js').then(m => [m.friendlyError(new TypeError('Failed to fetch')), m.friendlyError(new Error('Invalid login'))])")
    ok('Failed to fetch' not in fe[0] and 'connection' in fe[0] and fe[1] == 'Invalid login', f'"TypeError: Failed to fetch" is shown in plain words {fe}')
    ok(not errs, f'ui: no page errors {errs[:2]}')
    await ctx.close()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        if os.environ.get('V184_UI', '1') != '0': await ui(b)
        if os.environ.get('V184_AUDIO', '1') != '0': await audio(b)
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.8.4 checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
