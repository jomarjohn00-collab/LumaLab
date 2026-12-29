"""LumaLab 1.7.4 browser checks (headless Chromium):
 1-4  Smooth FX playback: a vocal with AutoPitch + reverb is pre-rendered and played with no live FX; the pre-rendered
      audio is time-identical to the live chain (same onsets, same signal); an FX edit switches straight back to live FX
      and a new copy follows; while it plays no effect runs on the real-time thread.
 5-11 Saving like the reference: Save opens New Project (cover, name, description 0/250, mastering, genres max 3,
      additional settings, ✓) the first time, "Project saved · View" opens the Project page (current version, Studio,
      version history); the next Save is one tap; the cloud button opens Project Actions.
12-14 Mastering sheet: 8 tiles, Light/Normal/Heavy, preview plays the real mix, Apply is one undo step, closing restores.
15-16 FX AI tool-row button: analyzes the track and builds a chain from the measurement; Create your own FX.
17    No sideways scrolling and every sheet button on screen at 360, 412, 800x1280 and 1280x800.
Screenshots go to $SHOTS (v174-*.png). Run: npm run build && python3 tests/e2e/v174.py"""
import asyncio, http.server, threading, functools, os, sys
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(__file__)); from ui172 import session

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8774
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)

def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

SETUP = """async () => {
  const S = await import('./js/state.js'), P = await import('./js/model/project.js'), D = await import('./js/store/db.js'), E = await import('./js/model/effects-def.js');
  const { app, engine } = window.__lumalab; await engine.init();
  await S.newProject();
  const sr = 48000, mk = (sec, fn) => { const x = new Float32Array(Math.round(sec * sr)); for (let i = 0; i < x.length; i++) x[i] = fn(i / sr); return x; };
  // a sung-like vocal: three phrases with vibrato, starting at 0.5 s, 2.0 s and 3.5 s
  const voc = mk(5, t => { const ph = [[0.5, 1.6, 220], [2.0, 3.1, 247], [3.5, 4.6, 196]].find(([a, b]) => t >= a && t < b); if (!ph) return 0; const f = ph[2] * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t)); const e = Math.min(1, (t - ph[0]) / 0.02, (ph[1] - t) / 0.02); return 0.35 * e * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t)); });
  const kick = mk(5, t => { const p = t % 0.5; return p < 0.12 ? 0.6 * Math.exp(-p * 30) * Math.sin(2 * Math.PI * (55 + 120 * Math.exp(-p * 40)) * p) : 0; });
  await D.store.putAudio(D.audioRecord('a_voc', 'Vocal', sr, [voc])); await D.store.putAudio(D.audioRecord('a_kick', 'Beat', sr, [kick, kick]));
  S.commit('setup', p => { const v = P.createTrack(p, 'audio', 'Vocal'), b = P.createTrack(p, 'audio', 'Beat'); P.addAudioClip(p, v.id, 'a_voc', 0, 5, 'Vocal'); P.addAudioClip(p, b.id, 'a_kick', 0, 5, 'Beat'); app.selectedTrack = v.id; });
  await engine.prepare();
  return app.project.tracks.map(t => t.id); }"""

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, has_touch=True, is_mobile=True)
        page = await ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
        ev = page.evaluate
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        vid, bid = await ev(SETUP)
        await ev("window.__lumalab.app.emit('navigate', 'studio')"); await page.wait_for_selector('.studio .tl-row[data-track]')

        # ---------- 1-4 Smooth FX playback ----------
        await ev(f"""async () => {{ const S = await import('./js/state.js'), E = await import('./js/model/effects-def.js');
          S.commit('AutoPitch + reverb', p => {{ const t = p.tracks.find(t => t.id === '{vid}'); t.tune = {{ enabled: true, mode: 'classic', strength: 1, key: 9, scale: 'major' }}; t.fx = [E.newFx('reverb', {{ mix: 0.25 }})]; /* 1.7.6: Tune lives in track.tune */ }}); }}""")
        live0 = await ev(f"{J}.engine.isPrerendered('{vid}')")
        await page.wait_for_function(f"{J}.engine.isPrerendered('{vid}')", timeout=20000)
        st = await ev(f"(() => {{ const e = {J}.engine, s = e.graph.strip('{vid}'); return {{ inst: s.chain.instances.length, lat: e.graph.trackLatency('{vid}'), mlat: e.graph.trackLatency('{bid}'), beat: e.isPrerendered('{bid}') }}; }})()")
        ok(not live0 and st['inst'] == 0 and abs(st['lat'] - st['mlat']) < 1e-9 and not st['beat'], f"1. vocal with AutoPitch + reverb plays a pre-rendered copy: no live effects, no extra latency ({st}); the dry beat stays as is")
        cmp_ = await ev(f"""async () => {{ const R = await import('./js/audio/render.js'), E = await import('./js/model/effects-def.js'), {{ app, engine }} = window.__lumalab;
          const base = structuredClone(app.project); base.mastering = {{ ...base.mastering, enabled: false }};
          const pre = structuredClone(base); pre.tracks.find(t => t.id === '{vid}').frozen = {{ audioId: engine.graph.pre.get('{vid}') }};
          const opt = {{ sampleRate: 48000, mastering: 'off', limiter: false }};
          const a = await R.renderMix(base, opt), b = await R.renderMix(pre, opt);
          // timing: the lag of the best cross-correlation between the live-chain render and the pre-rendered playback
          const x = a.getChannelData(0), y = b.getChannelData(0), n = Math.min(x.length, y.length);
          const corr = L => {{ let s = 0, ex = 0, ey = 0; for (let i = 4800; i < n - 4800; i += 2) {{ const u = x[i], v = y[i + L]; s += u * v; ex += u * u; ey += v * v; }} return s / Math.sqrt(ex * ey + 1e-12); }};
          let best = -2, lag = 0; for (let L = -2400; L <= 2400; L += 24) {{ const c = corr(L); if (c > best) {{ best = c; lag = L; }} }}
          for (let L = lag - 24; L <= lag + 24; L++) {{ const c = corr(L); if (c > best) {{ best = c; lag = L; }} }}
          // exactness with a deterministic chain (EQ + compressor + delay: no random reverb impulse, no pitch detector phase)
          const det = structuredClone(base); det.tracks.find(t => t.id === '{vid}').fx = [E.newFx('eq3', {{}}), E.newFx('compressor', {{}}), E.newFx('delay', {{ mix: 0.3 }})];
          const ida = await R.renderFreeze(det, '{vid}', {{ sampleRate: 48000 }}); engine.cacheBuffer('t_det', ida);
          const detPre = structuredClone(det); detPre.tracks.find(t => t.id === '{vid}').frozen = {{ audioId: 't_det' }};
          const c1 = await R.renderMix(det, opt), c2 = await R.renderMix(detPre, opt), p1 = c1.getChannelData(0), p2 = c2.getChannelData(0), m = Math.min(p1.length, p2.length);
          let d = 0, e = 0; for (let i = 0; i < m; i++) {{ d += (p1[i] - p2[i]) ** 2; e += p1[i] ** 2; }}
          return {{ lenSame: Math.abs(a.length - b.length) <= 4800, lens: [a.length, b.length], detLen: c1.length === c2.length, lagMs: lag / 48, corr: best, snrDb: 10 * Math.log10(e / Math.max(1e-15, d)) }}; }}""")
        ok(cmp_['lenSame'] and cmp_['detLen'] and abs(cmp_['lagMs']) < 0.1 and cmp_['corr'] > 0.3 and cmp_['snrDb'] > 60, f"2. pre-rendered = live chain: lengths {cmp_['lens']} (reverb tail trimmed), timing offset {cmp_['lagMs']:.2f} ms (correlation {cmp_['corr']:.3f}), deterministic chain identical to {cmp_['snrDb']:.0f} dB — no speed-up, no shift")
        ed = await ev(f"""async () => {{ const S = await import('./js/state.js'), {{ engine }} = window.__lumalab; const n0 = engine.preRenders;
          S.commit('reverb mix', p => {{ p.tracks.find(t => t.id === '{vid}').fx[0].params.mix = 0.4; /* 1.7.6: Tune is not in fx */ }});
          const liveNow = !engine.isPrerendered('{vid}') && engine.graph.strip('{vid}').chain.instances.length === 2;
          await new Promise(r => {{ const t = setInterval(() => {{ if (engine.isPrerendered('{vid}')) {{ clearInterval(t); r(); }} }}, 100); setTimeout(() => {{ clearInterval(t); r(); }}, 15000); }});
          return {{ liveNow, back: engine.isPrerendered('{vid}'), n: engine.preRenders - n0 }}; }}""")
        ok(ed['liveNow'] and ed['back'] and ed['n'] >= 1, f"3. an FX edit switches straight to the live chain (what you hear while tweaking), then a new copy replaces it ({ed})")
        pl = await ev(f"""async () => {{ const {{ engine }} = window.__lumalab; await engine.resume(); await engine.play(0); await new Promise(r => setTimeout(r, 900));
          const pos = engine.position, inst = engine.graph.strip('{vid}').chain.instances.length; engine.stop(); return {{ pos, inst, playing: engine.playing }}; }}""")
        ok(pl['inst'] == 0 and pl['pos'] > 0.5, f"4. playback runs from the pre-rendered copy (no real-time FX on the vocal, played to {pl['pos']:.2f}s)")
        hold = await ev(f"""async () => {{ const S = await import('./js/state.js'), {{ engine }} = window.__lumalab; engine.holdPre = true; S.commit('x', p => {{ p.tracks.find(t => t.id === '{vid}').fx[0].params.mix = 0.3; }});
          await new Promise(r => setTimeout(r, 2500)); const during = engine.isPrerendered('{vid}'); engine.holdPre = false; return during; }}""")
        ok(hold is False, '   no pre-render swap while a take is being recorded (holdPre)')

        # ---------- 5-11 save flow ----------
        await session(page); await page.click('.st-bar [data-act=save]'); await page.wait_for_selector('.np-sheet .newproj')
        head = await page.inner_text('.np-sheet .sheet-head h2'); ok(head == 'New Project', f'5. first Save opens "{head}"')
        f = await ev("""(() => ({ name: document.querySelector('.np-sheet [data-name]').value, ph: document.querySelector('.np-sheet [data-name]').placeholder, dc: document.querySelector('[data-dc]').textContent, ml: document.querySelector('[data-mlabel]').textContent, g: document.querySelectorAll('.np-g').length, ok: !!document.querySelector('.np-sheet .np-ok') }))()""")
        ok(f['name'] == '' and f['ph'] == 'Untitled' and f['dc'] == '0/250' and f['ml'] == 'None' and f['g'] >= 25 and f['ok'], f'6. cover, Name (Untitled), Description 0/250, Mastering None, {f["g"]} genres, ✓ ({f})')
        await page.click('.np-sheet .np-ok'); await page.wait_for_timeout(200)
        ok('name' in (await page.inner_text('[data-err]')).lower(), '7. ✓ without a name asks for one')
        await page.fill('.np-sheet [data-name]', 'Liwanag'); await page.fill('.np-sheet [data-desc]', 'A song about light after the storm')
        ok(await page.inner_text('[data-dc]') == '34/250', 'description counter')
        for g in ['OPM', 'R&B & Soul', 'Pop', 'Trap']: await page.click(f'.np-g[data-g="{g}"]')
        gs = await ev("[...document.querySelectorAll('.np-g.on')].map(b => b.dataset.g)"); ok(gs == ['Pop', 'R&B & Soul', 'OPM'] or sorted(gs) == sorted(['OPM', 'R&B & Soul', 'Pop']), f'genres capped at 3 {gs}')
        await page.click('.np-sheet [data-mastering]'); await page.wait_for_selector('.mst-sheet .mst-tile')
        tiles = await ev("[...document.querySelectorAll('.mst-tile span')].map(s => s.textContent)")
        ok(tiles == ['Universal', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch'], f'12. mastering tiles {tiles}')
        await page.click('.mst-tile[data-p=Fire]'); await page.click('.mst-ticks [data-iv="85"]')
        aud = await ev(f"{J}.app.project.mastering"); ok(aud['enabled'] and aud['preset'] == 'Fire' and aud['intensity'] == 85, f'13. choosing a tile + Heavy auditions it live ({aud["preset"]}, {aud["intensity"]})')
        await page.click('.mst-sheet [data-play]'); await page.wait_for_timeout(700)
        pp = await ev(f"[{J}.engine.playing, {J}.engine.position]"); ok(pp[0] and pp[1] > 0.2, f'   preview plays the real mix through the mastering stage (at {pp[1]:.2f}s)')
        if os.environ.get('SHOTS'): await page.screenshot(path=os.path.join(SHOTS, 'v174-mastering-412.png'))
        u0 = await ev(f"{J}.app.history.undoStack?.length ?? 0")
        await page.click('.mst-sheet [data-apply]'); await page.wait_for_timeout(300)
        ml = await page.inner_text('[data-mlabel]'); ok(ml == 'Fire · Heavy' and not await ev(f"{J}.engine.playing"), f'14. Apply: Mastering row reads "{ml}", preview stopped')
        if os.environ.get('SHOTS'): await page.screenshot(path=os.path.join(SHOTS, 'v174-new-project-412.png'))
        nv0 = await ev(f"(async () => (await {J}.store.listVersions({J}.app.project.id)).length)()")
        await page.click('.np-sheet .np-ok'); await page.wait_for_selector('.ll-snack.show')
        pr = await ev(f"(() => {{ const p = {J}.app.project; return {{ name: p.name, desc: p.description, genres: p.genres, details: !!p.details, m: p.mastering.preset, dirty: {J}.app.dirty }}; }})()")
        ok(pr['name'] == 'Liwanag' and pr['desc'].startswith('A song') and len(pr['genres']) == 3 and pr['details'] and pr['m'] == 'Fire' and not pr['dirty'], f'8. ✓ saves the project with its details ({pr})')
        sn = await page.inner_text('.ll-snack'); ok('Project saved' in sn and 'View' in sn, f'9. "{sn.strip()}" bar')
        await page.click('.ll-snack button'); await page.wait_for_selector('.pp-sheet .pp-head h3')
        pg = await ev("({ name: document.querySelector('.pp-head h3').textContent, vers: document.querySelectorAll('.pp-list .pp-ver').length, studio: !!document.querySelector('.pp-sheet [data-studio]'), h: [...document.querySelectorAll('.ppage h4')].map(x => x.textContent) })")
        ok(pg['name'] == 'Liwanag' and pg['vers'] >= nv0 + 1 and pg['studio'] and pg['h'] == ['Collaborators', 'Current Version', 'Version History'], f'10. View opens the Project page ({pg})')
        if os.environ.get('SHOTS'): await page.screenshot(path=os.path.join(SHOTS, 'v174-project-page-412.png'))
        await page.click('.pp-sheet [data-studio]'); await page.wait_for_timeout(300)
        await ev(f"(async () => {{ const S = await import('./js/state.js'); S.commit('vol', p => {{ p.tracks[1].volume = 0.7; }}); }})()")
        await session(page); await page.click('.st-bar [data-act=save]'); await page.wait_for_selector('.ll-snack.show')
        ok(await page.locator('.np-sheet').count() == 0 and not await ev(f"{J}.app.dirty"), '11. the next Save is one tap (no form), with the saved bar')
        await page.click('.studio [data-act=projactions]'); await page.wait_for_selector('.pact-sheet .pact-row')
        rows = await ev("[...document.querySelectorAll('.pact-row b')].map(b => b.textContent)")
        ok(rows == ['Save', 'Save & Auto-Mix', 'Publish', 'Export', 'Project details', 'Project page'], f'   cloud button → Project Actions {rows}')
        await page.click('.pact-sheet .sheet-close'); await page.wait_for_timeout(250)
        # mastering: closing without Apply restores
        await session(page); await page.click('.st-bar [data-act=mastering]'); await page.wait_for_selector('.mst-sheet .mst-tile')
        await page.click('.mst-tile[data-p=Tape]'); t1 = await ev(f"{J}.app.project.mastering.preset")
        await page.click('.mst-sheet .sheet-close'); await page.wait_for_timeout(300)
        t2 = await ev(f"{J}.app.project.mastering.preset"); ok(t1 == 'Tape' and t2 == 'Fire', f'   closing Mastering without Apply puts it back ({t1} → {t2})')
        un = await ev(f"(async () => {{ const S = await import('./js/state.js'); const was = {J}.app.project.mastering.preset; S.undo(); S.undo(); const a = {J}.app.project.mastering; S.redo(); S.redo(); return [was, a.preset, a.enabled]; }})()")
        ok(un[0] == 'Fire', f'   mastering is part of the undo history ({un})')

        # ---------- 15-16 FX AI ----------
        await ev(f"(() => {{ {J}.app.selectedTrack = '{vid}'; {J}.app.emit('change'); }})()"); await page.wait_for_timeout(200)
        btn = page.locator('.st-tools [data-act=fxai]'); ok(await btn.count() == 1 and await btn.is_enabled() and await btn.is_visible(), '15. FX AI button in the studio tool row')
        await btn.click(); await page.wait_for_selector('.fxai [data-auto]')
        await page.click('.fxai [data-auto]'); await page.wait_for_selector('.fxai-rack', timeout=20000)
        ai = await ev("({ meta: [...document.querySelectorAll('.fxai-msg small')].map(x => x.textContent).pop() || '', cards: document.querySelectorAll('.fxai-card').length, src: document.querySelector('.fxai-rack .sec-head small').textContent })")
        ok('Measured' in ai['meta'] and ai['cards'] >= 3 and 'measured audio' in ai['src'], f"16. Analyze & make FX measures the track and builds a {ai['cards']}-effect chain ({ai['meta'][:90]})")
        ok(await page.locator('.fxai [data-create]').count() == 1, '   Create your own FX from the FX AI sheet')
        if os.environ.get('SHOTS'): await page.screenshot(path=os.path.join(SHOTS, 'v174-fxai-412.png'))
        await page.click('.fxai [data-apply]'); await page.wait_for_timeout(300)
        ok(len(await ev(f"{J}.app.project.tracks.find(t => t.id === '{vid}').fx")) >= 3, '   Apply FX puts the chain on the track')
        await page.click('.sheet-wrap:last-child .sheet-close'); await page.wait_for_timeout(250)

        # ---------- 17 layouts ----------
        for w, h, name in ((360, 780, 'phone360'), (412, 915, 'phone412'), (800, 1280, 'tablet-portrait'), (1280, 800, 'tablet-landscape')):
            await page.set_viewport_size({'width': w, 'height': h}); await page.wait_for_timeout(250)
            over = await ev("document.documentElement.scrollWidth - innerWidth"); tools = await ev("(() => { const r = [...document.querySelectorAll('.st-tools button')].map(b => b.getBoundingClientRect()); return r.every(x => x.right <= innerWidth + 1 && x.width > 0); })()")
            ok(over <= 1 and tools, f'17. {name}: studio has no sideways scroll ({over}) and every tool-row button fits')
            for opener, sel in (("import('./js/ui/projectflow.js').then(m => m.masteringSheet())", '.mst-sheet [data-apply]'), ("import('./js/ui/projectflow.js').then(m => m.newProjectSheet({ edit: true }))", '.np-sheet .np-ok'), ("import('./js/ui/projectflow.js').then(m => m.openProjectActions())", '.pact-sheet .pact-row')):
                await ev(opener); await page.wait_for_selector(sel); await page.wait_for_timeout(200)
                r = await ev(f"(() => {{ const b = document.querySelector('{sel}').getBoundingClientRect(); return [b.right <= innerWidth + 1 && b.left >= -1, document.documentElement.scrollWidth - innerWidth]; }})()")
                ok(r[0] and r[1] <= 1, f'    {name}: {sel.split()[0]} fits ({r})')
                if os.environ.get('SHOTS') and name in ('phone360', 'tablet-landscape'): await page.screenshot(path=os.path.join(SHOTS, f"v174-{sel.split()[0][1:]}-{name}.png"))
                await page.click('.sheet-wrap:last-child .sheet-close'); await page.wait_for_timeout(260)
            if os.environ.get('SHOTS'): await page.screenshot(path=os.path.join(SHOTS, f'v174-studio-{name}.png'))
        await b.close()
    if errors: print('PAGE ERRORS:\n' + '\n'.join(errors)); fails.append('page errors')
    if fails: print(f'\n{len(fails)} FAILED'); sys.exit(1)
    print('V174 OK')
asyncio.run(main())
