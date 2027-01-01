"""LumaLab 1.8.3 browser test (360 x 780 and 390 x 844 touch phones; Clip AI panels also at 412 x 915; fake microphone).
- multitrack view: every track lane has its header beside it (colour stripe, name, M / S, volume) and its clips drawn
  with the waveform renderer; the lane volume slider changes the track volume (one undo step)
- Vocal Styles: every preset is an art card (generated gradient + pattern + icon); the selected non-Classic preset has a
  Blend slider 0–100 % (track.tune.blend) and never gets pitch correction; Classic has no Blend; picking a style shows
  no toast over the description; AutoPitch voice-preset sheet shows an icon on every preset
- AutoPitch pill: "Style" for a non-Classic style (no autotune in the chain), "On" for Classic, "Off" when off
- LumaLab AI chat applies project actions itself (tempo, add track, mute, vocal style, mastering), each one undo step
- device ban screen (signed out) and the new-project cloud sync rule
- Clip AI tool panels (Voice Cleaner, Voice Changer, Harmonizer, Splitter, Beat Match, Auto vocal chain) stay fully on
  screen, clear of the clip toolbar, with no element overflowing its container or the viewport and no clipped text;
  Edit pitch and Audio-to-MIDI open / run without page overflow
Screenshots: $SHOTS/v183-*.png.  Run: npm run build && python3 tests/e2e/v183.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8785
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
T = f"{J}.app.project.tracks.find(t=>t.type==='audio')"
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def close_sheets(page):
    await page.evaluate("document.querySelectorAll('[data-vsx]').forEach(b => b.click()); document.querySelector('.clipmenu')?.remove()")
    for _ in range(5):
        vis = page.locator('.sheet-close:visible')
        if await vis.count() == 0: break
        await vis.last.click(); await page.wait_for_timeout(300)

# every element of a container: inside the container's box and the viewport, and no text clipped inside it
OVERFLOW_JS = """(sel) => {
  const box = document.querySelector(sel); if (!box) return ['no ' + sel];
  const b = box.getBoundingClientRect(), vw = innerWidth, vh = innerHeight, bad = [];
  if (b.left < -0.5 || b.right > vw + 0.5 || b.top < -0.5 || b.bottom > vh + 0.5) bad.push(`container ${Math.round(b.left)}..${Math.round(b.right)} x ${Math.round(b.top)}..${Math.round(b.bottom)} vs ${vw}x${vh}`);
  if (box.scrollWidth > box.clientWidth + 1) bad.push(`container scrolls sideways ${box.scrollWidth}>${box.clientWidth}`);
  for (const el of box.querySelectorAll('*')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    const r = el.getBoundingClientRect(); if (!r.width && !r.height) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const name = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 24) + '"';
    if (r.left < b.left - 1 || r.right > b.right + 1) bad.push(`${name} outside its panel (${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(b.left)}..${Math.round(b.right)})`);
    if (r.left < -1 || r.right > vw + 1) bad.push(`${name} outside the viewport`);
    const p = el.parentElement; if (p && p !== box.parentElement) { const pr = p.getBoundingClientRect(), pcs = getComputedStyle(p); if (pcs.display !== 'contents' && (r.left < pr.left - 1 || r.right > pr.right + 1)) bad.push(`${name} overflows its container ${p.tagName.toLowerCase()}.${p.className}`); }
    if (['p', 'li', 'button', 'label', 'b', 'small', 'span'].includes(el.tagName.toLowerCase()) && el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible') bad.push(`${name} text clipped (${el.scrollWidth}>${el.clientWidth})`);
  }
  return bad.slice(0, 6);
}"""

async def record(page):
    await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
    await page.click('[data-act=rec]')
    await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
    await page.wait_for_timeout(3500); await page.click('[data-rp=stop]')
    await page.wait_for_function(f"{J}.app.project.clips.length === 1", timeout=6000)
    await page.wait_for_timeout(500)

async def clip_ai(page, w, tag):
    """every Clip AI tool panel at this width"""
    await close_sheets(page)
    await page.evaluate(f"(()=>{{const L={J}, c=L.app.project.clips.find(c=>c.kind==='audio'); L.app.selectedTrack=c.trackId; L.app.selectedClip=c.id; document.querySelector('#tl') && (document.querySelector('#tl').scrollLeft = 0); L.engine.seek(c.start + 0.5); L.app.emit('change');}})()")
    await page.wait_for_timeout(400)
    for tool, title in [('cleaner', 'Voice Cleaner'), ('changer', 'Voice Changer'), ('harmonizer', 'Harmonizer'), ('splitter', 'Splitter'), ('beatmatch', 'Beat Match'), ('chain', 'Auto vocal chain')]:
        await page.evaluate("document.querySelector('.clipmenu')?.remove()")
        await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop.open')
        await page.click(f'.ai-pop [data-ai={tool}]'); await page.wait_for_selector('.ai-pop .aip-panel')
        if tool in ('cleaner', 'chain'):
            await page.wait_for_function("!document.querySelector('.ai-pop .aip-panel')?.textContent.includes('Measuring')", timeout=15000)
        await page.wait_for_timeout(250)
        bad = await page.evaluate(OVERFLOW_JS, '.ai-pop')
        ok(not bad, f'{tag}: Clip AI {title} panel — nothing overflows / clipped {bad}')
        ov = await page.evaluate("(()=>{const m=document.querySelector('.ai-pop').getBoundingClientRect(), b=document.querySelector('#clipbar'); if (!b || b.hidden) return 0; const r=b.getBoundingClientRect(); const x=Math.max(0, Math.min(m.right, r.right)-Math.max(m.left, r.left)), y=Math.max(0, Math.min(m.bottom, r.bottom)-Math.max(m.top, r.top)); return x*y;})()")
        ok(ov == 0, f'{tag}: {title} panel is not under the clip toolbar (overlap {ov:.0f} px²)')
        wd = await page.evaluate("(()=>{const m=document.querySelector('.ai-pop').getBoundingClientRect(); return [m.width, innerWidth];})()")
        ok(wd[1] >= 600 or wd[0] >= wd[1] - 17, f'{tag}: {title} panel uses the phone width ({wd[0]:.0f} of {wd[1]})')
        if tool == 'cleaner': await page.screenshot(path=f'{SHOTS}/v183-{w}-voicecleaner.png')
        if tool == 'beatmatch' and w == 390: await page.screenshot(path=f'{SHOTS}/v183-{w}-beatmatch.png')
    await page.evaluate("document.querySelector('.clipmenu')?.remove()")
    # Edit pitch opens its own sheet — on screen, nothing sideways
    await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop.open'); await page.click('.ai-pop [data-ai=pitch]')
    await page.wait_for_selector('.sheet', timeout=15000); await page.wait_for_timeout(800)
    pe = await page.evaluate("(()=>{const s=[...document.querySelectorAll('.sheet')].pop(), r=s.getBoundingClientRect(), b=s.querySelector('.sheet-body'); return [r.left >= -1 && r.right <= innerWidth + 1, b ? b.scrollWidth <= b.clientWidth + 1 || getComputedStyle(b).overflowX === 'hidden' : true, document.scrollingElement.scrollWidth <= innerWidth];})()")
    ok(all(pe), f'{tag}: Edit pitch sheet on screen, no sideways scroll {pe}')
    await close_sheets(page)
    # Audio-to-MIDI runs and adds a track
    n0 = await page.evaluate(f"{J}.app.project.tracks.length")
    await page.evaluate(f"(()=>{{const L={J}, c=L.app.project.clips.find(c=>c.kind==='audio'); L.app.selectedClip=c.id; L.app.emit('change');}})()"); await page.wait_for_timeout(300)
    await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop.open'); await page.click('.ai-pop [data-ai=midi]')
    try: await page.wait_for_function(f"{J}.app.project.tracks.length > {n0} || /No sung or played notes/.test(document.querySelector('#toast')?.textContent || '')", timeout=20000); added = True
    except Exception: added = False
    sw = await page.evaluate("[document.scrollingElement.scrollWidth, innerWidth]")
    ok(added and sw[0] <= sw[1], f'{tag}: Audio-to-MIDI runs (new Keys track or a no-notes message), no page overflow ({added}, {sw})')
    await page.evaluate(f"(()=>{{const L={J}; while (L.app.project.tracks.length > {n0}) L.app.project.tracks.pop(); L.app.emit('change');}})()")
    await page.locator('#toast, .success-bar').evaluate_all('e => e.forEach(x => x.classList.remove("show"))')

async def phone(b, w, h, full):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=['microphone'])
    page = await ctx.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
    tag = f'{w}px'
    ok(str(await page.evaluate("window.__lumalabVersion")).startswith('1.8.'), f'{tag}: app reports version 1.8.x')  # 1.8.4: not pinned
    await page.evaluate(f"{J}.app.saveSettings({{ trackHeader: 'wide' }})")  # 1.8.4: phones default to 'auto'; this suite checks the 1.8.3 full header
    await record(page)

    if full:
        # ---------- multitrack lanes ----------
        await page.evaluate(f"(async()=>{{const L={J}, m=await import('./js/model/project.js'); L.app.history.push(L.app.project,'x'); m.createTrack(L.app.project,'drums','Drums'); L.app.emit('change');}})()")
        await page.evaluate("document.querySelector('#tl').scrollLeft = 0"); await page.wait_for_timeout(500)
        rows = await page.evaluate("""(()=>[...document.querySelectorAll('.tl-inner.mt .tl-row[data-track]')].map(r=>{const h=r.querySelector('.tl-head').getBoundingClientRect(), lane=r.querySelector('.tl-lane').getBoundingClientRect();
          const vis=s=>{const e=r.querySelector(s); if(!e) return false; const x=e.getBoundingClientRect(); return x.width>0 && x.height>0 && x.left>=h.left-1 && x.right<=h.right+1;};
          return {name: vis('.trk-name'), m: vis('.ms .m'), s: vis('.ms .s'), vol: vis('.mt-vol'), stripe: getComputedStyle(r.querySelector('.tl-head')).boxShadow.includes('inset'), beside: Math.abs(lane.top-h.top)<2 && lane.left>=h.right-1};}))()""")
        ok(len(rows) == 2 and all(all(r.values()) for r in rows), f'{tag}: each lane has its header beside it — colour stripe, name, M / S, volume {rows}')
        canv = await page.evaluate("(()=>{const c=document.querySelector('.tl-row[data-type=audio] .clip canvas'); if(!c) return 0; const x=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0; for(let i=3;i<x.length;i+=4) if(x[i]>0) n++; return n;})()")
        ok(canv > 50, f'{tag}: the clip is drawn with the waveform renderer ({canv} painted px)')
        await page.eval_on_selector('.tl-row[data-type=audio] .mt-vol', "e => { e.value = 0.5; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); }")
        ok(abs(await page.evaluate(f"{T}.volume") - 0.5) < 1e-6, f'{tag}: lane volume slider sets the track volume')
        await page.evaluate(f"{J}.app.history && document.querySelector('[data-act=undo]').click()"); await page.wait_for_timeout(200)
        ok(abs(await page.evaluate(f"{T}.volume") - 0.8) < 1e-6, f'{tag}: one Undo brings the volume back')
        await page.screenshot(path=f'{SHOTS}/v183-{w}-multitrack.png')

        # ---------- Vocal Styles cards + Blend + pill ----------
        await page.evaluate(f"(()=>{{const L={J}; L.app.selectedTrack={T}.id; L.app.emit('change');}})()")
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        await page.click('[data-vscat="hiphop"]'); await page.wait_for_timeout(150)
        cards = await page.evaluate("[...document.querySelectorAll('.vs9-card')].map(c=>[!!c.querySelector('.vs9-art svg *'), !!c.querySelector('.vs7-ic svg'), getComputedStyle(c).backgroundImage.includes('gradient'), c.textContent.trim()])")
        ok(len(cards) == 7 and all(c[0] and c[1] and c[2] for c in cards), f'{tag}: Hip Hop presets are art cards (pattern + icon + gradient) {[c[3] for c in cards]}')
        await page.click('[data-vsstyle="ocean"]'); await page.wait_for_timeout(250)
        toast_over = await page.evaluate("(()=>{const d=document.querySelector('.vs7-desc').getBoundingClientRect(); const t=document.querySelector('#toast.show'); if(!t) return false; const r=t.getBoundingClientRect(); return !!(r.width && r.bottom>d.top && r.top<d.bottom && r.right>d.left && r.left<d.right);})()")
        ok(not toast_over and 'Ocean' in await page.inner_text('.vs7-desc'), f'{tag}: no toast covers the style description')
        ok(await page.locator('[data-vsblend]').count() == 1 and await page.eval_on_selector('[data-vsblend]', 'e => [e.min, e.max, e.value].join()') == '0,100,100', f'{tag}: Blend slider 0–100 %, default 100 %')
        await page.eval_on_selector('[data-vsblend]', "e => { e.value = 40; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); }")
        ok(abs(await page.evaluate(f"{T}.tune.blend") - 0.4) < 1e-9 and (await page.inner_text('[data-vsblendval]')).strip() == '40%', f'{tag}: Blend saved per track (0.40) and shown')
        ch = await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return [m.tuneChain({T}).map(f=>f.type), m.tuneBlend({T}.tune)];}})()")
        ok('autotune' not in ch[0] and 'pitchcorrect' not in ch[0] and abs(ch[1] - 0.4) < 1e-9, f'{tag}: Ocean + Blend: no pitch correction {ch}')
        ok(await page.locator('[data-vsamt]').count() == 1, f'{tag}: Style Intensity control is still there')
        if w == 390:
            rd = await page.evaluate(f"""(async()=>{{const L={J}, r=await import('./js/audio/render.js'), p=structuredClone(L.app.project), t=p.tracks.find(t=>t.type==='audio');
              const go=async b=>{{t.tune.blend=b; const buf=await r.renderFreeze(p, t.id, {{sampleRate: 48000}}); return buf.getChannelData(0);}};
              const a=await go(1), c=await go(0.4); let d=0, fin=true, pk=0, jump=0; for (let i=0;i<Math.min(a.length,c.length);i++){{ d+=Math.abs(a[i]-c[i]); if(!Number.isFinite(c[i])) fin=false; pk=Math.max(pk,Math.abs(c[i])); if(i) jump=Math.max(jump,Math.abs(c[i]-c[i-1])); }}
              return [d > 1, fin, pk <= 1.0, jump];}})()""")
            ok(rd[0] and rd[1] and rd[2], f'{tag}: Blend 40 % renders differently from 100 %, finite, no overs {rd}')
        vis = await page.evaluate("(()=>{const r=document.querySelector('[data-vsblend]'); r.scrollIntoView({block:'nearest'}); const b=r.getBoundingClientRect(), tools=document.querySelector('.studio .st-tools').getBoundingClientRect(); return [b.top >= 0 && b.bottom <= tools.top + 1, b.left >= 0 && b.right <= innerWidth, Math.round(b.height)];})()")
        ok(vis[0] and vis[1] and vis[2] >= 40, f'{tag}: Blend slider scrolls into view above the tool row, ≥ 40 px touch target {vis}')
        pill = await page.evaluate("[document.querySelector('[data-ap-pill]').dataset.apState, document.querySelector('[data-ap-pill] .tune-badge').textContent, getComputedStyle(document.querySelector('[data-ap-pill] .tune-badge'), '::before').content]")
        ok(pill[0] == 'style' and pill[1] == 'Style' and 'Style' in pill[2], f'{tag}: AutoPitch pill reads "Style" for Ocean {pill}')
        await page.screenshot(path=f'{SHOTS}/v183-{w}-vocalstyles.png')
        await page.click('[data-vscat="essentials"]'); await page.click('[data-vsstyle="classic"]'); await page.wait_for_timeout(200)
        pill = await page.evaluate("document.querySelector('[data-ap-pill]').dataset.apState")
        ok(await page.locator('[data-vsblend]').count() == 0 and pill == 'on', f'{tag}: Classic: no Blend, pill "On" ({pill})')
        ok(await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return m.tuneBlend({T}.tune);}})()") == 1, f'{tag}: Classic always plays at 100 %')
        await close_sheets(page)
        await page.click('[data-act=aptoggle]'); await page.wait_for_timeout(150)
        ok(await page.evaluate("document.querySelector('[data-ap-pill]').dataset.apState") == 'off', f'{tag}: pill "Off" when AutoPitch is off')
        # AutoPitch voice presets: an icon on every preset of every tab
        await page.evaluate(f"import('./js/ui/autopitch.js').then(m => m.openAutoPitch({T}.id))"); await page.wait_for_selector('.ap-sheet')
        tabs = await page.eval_on_selector_all('[data-apgroup]', 'e => e.map(x => x.dataset.apgroup)'); missing = []
        for g in tabs:
            await page.click(f'[data-apgroup="{g}"]'); await page.wait_for_timeout(60)
            missing += await page.evaluate("[...document.querySelectorAll('.ap-styles .vs-ic')].filter(i=>!i.querySelector('svg')).map(i=>i.parentElement.textContent.trim())")
        ok(tabs and not missing, f'{tag}: AutoPitch presets all have icons ({len(tabs)} tabs) {missing[:4]}')
        await close_sheets(page)

        # ---------- LumaLab AI applies project actions ----------
        await page.evaluate("import('./js/ui/aichat.js').then(m => { window.__aic = m.openAIChat(); })"); await page.wait_for_selector('.aic-sheet')
        await page.evaluate("window.__aic.ask('Set the BPM to 92')"); await page.wait_for_timeout(200)
        ok(await page.evaluate(f"{J}.app.project.bpm") == 92, f'{tag}: AI sets the tempo')
        await page.evaluate("[...document.querySelectorAll('.aic-msg [data-do=undo]')].pop().click()"); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"{J}.app.project.bpm") == 100, f'{tag}: one Undo restores the tempo')
        n0 = await page.evaluate(f"{J}.app.project.tracks.length")
        for q in ['add a bass track called Low End', 'mute the drums', 'apply Stone to vocals', 'master it with Warm', 'set volume of drums to 60%', 'rename track 1 to Hook']:
            await page.evaluate(f"window.__aic.ask({q!r})"); await page.wait_for_timeout(150)
        r = await page.evaluate(f"(()=>{{const p={J}.app.project; return [p.tracks.length, p.tracks.some(t=>t.name==='Low End'&&t.type==='bass'), p.tracks.find(t=>t.type==='drums').mute, {T}.tune.style, {T}.tune.enabled, p.mastering.enabled && p.mastering.preset, Math.round(p.tracks.find(t=>t.type==='drums').volume*100), p.tracks[0].name];}})()")
        ok(r[0] == n0 + 1 and r[1] and r[2] and r[3] == 'stone' and r[4] and r[5] == 'Warm' and r[6] == 60 and r[7] == 'Hook', f'{tag}: AI chat applies add / mute / style / mastering / volume / rename {r}')
        ok(await page.evaluate(f"(async()=>{{const m=await import('./js/model/tune.js'); return !m.tuneChain({T}).some(f=>f.type==='autotune');}})()"), f'{tag}: AI-applied Stone has no pitch correction')
        await page.screenshot(path=f'{SHOTS}/v183-{w}-aichat.png')
        await close_sheets(page)

        # ---------- device ban screen + sync rule ----------
        await page.evaluate("import('./js/ui/banscreen.js').then(m => m.showBanScreen({ banned: true, kind: 'device', reason: 'x', since: new Date().toISOString() }))")
        await page.wait_for_selector('.ban-screen .ban-device')
        txt = await page.inner_text('.ban-screen')
        ok('This device is banned' in txt and 'Sign in to appeal' in txt and 'clearing the app data' in txt, f'{tag}: device ban screen (signed out)')
        await page.screenshot(path=f'{SHOTS}/v183-{w}-deviceban.png')
        await page.evaluate("import('./js/ui/banscreen.js').then(m => m.hideBanScreen())")
        rule = await page.evaluate("(async()=>{const q=await import('./js/model/sync-queue.js'); return [q.autoSyncMode({id:'p'}, {signedIn:true}), q.autoSyncMode({id:'p'}, {signedIn:false}), q.autoSyncMode({id:'p', cloud:{role:'owner'}}, {signedIn:true})];})()")
        ok(rule == ['soon', False, 'later'], f'{tag}: a new project syncs at once when signed in {rule}')

    await clip_ai(page, w, tag)
    sw = await page.evaluate("[document.scrollingElement.scrollWidth, innerWidth]")
    ok(sw[0] <= sw[1], f'{tag}: no page-level horizontal overflow ({sw})')
    ok(not errs, f'{tag}: no page errors {errs[:3]}')
    await ctx.close()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        await phone(b, 390, 844, True)
        await phone(b, 360, 780, True)
        await phone(b, 412, 915, False)
        await b.close()
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.8.3 checks passed'}")
    sys.exit(1 if fails else 0)

asyncio.run(main())
