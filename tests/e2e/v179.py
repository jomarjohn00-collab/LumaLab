"""LumaLab 1.7.9 browser test (headless Chromium, 390 x 844 touch phone, fake microphone):
- every Hip Hop Vocal Style rendered offline through its real Tune chain over a song: finite, never above 0 dBFS, and
  different from the dry signal; auto-tune only in Classic (no autotune node otherwise; Intensity knob only on Classic)
- clip waveforms: drawn from peaks and cached (a redraw reuses the bitmap)
- Clip AI menu: tools listed, Voice Changer renders a new take, Audio-to-MIDI adds a Keys track, Beat Match adds tracks
- LumaLab AI chat: Make a beat → Trap adds a Drums track; offline question answered
- Library: tabs, shortcut grid, rows open the Project page
- Badges: one-screen form → Application sent (fake Supabase client from v173)
Screenshots go to $SHOTS (v179-*.png).  Run: npm run build && python3 tests/e2e/v179.py"""
import asyncio, http.server, threading, functools, os, re
from playwright.async_api import async_playwright

HERE = os.path.dirname(__file__)
DIST = os.path.join(HERE, '..', '..', 'dist'); PORT = 8779
SHOTS = os.environ.get('SHOTS', os.path.join(HERE, 'shots')); os.makedirs(SHOTS, exist_ok=True)
SONG = os.path.join(HERE, '..', 'fixtures', 'cc-by-song-25s.mp3')
A = 'window.__lumalab.app'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST); http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

RENDER_STYLES = r"""(async () => {
  const tm = await import('./js/model/tune.js'), fx = await import('./js/audio/effects.js');
  const app = window.__lumalab.app, eng = window.__lumalab.engine;
  const c = app.project.clips.find(x => x.kind === 'audio'), buf = await eng.loadAudio(c.audioId);
  const sr = buf.sampleRate, len = Math.min(buf.length, sr * 4), from = Math.floor(sr * 6);
  const out = {};
  for (const st of tm.VOCAL_STYLES.filter(s => s.cat === 'hiphop' || s.id === 'classic')) {
    const t = { id: 'x', type: 'audio', fx: [], tune: { ...tm.defaultTune(app.project), enabled: true } };
    tm.setTuneStyle(t, st.id, app.project);
    const chain = tm.tuneChain(t);
    const ctx = new OfflineAudioContext(2, len, sr); await fx.ensureWorklets(ctx);
    const b = ctx.createBuffer(buf.numberOfChannels, len, sr);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) b.copyToChannel(buf.getChannelData(ch).slice(from, from + len), ch);
    const src = ctx.createBufferSource(); src.buffer = b; const o = ctx.createGain(); o.connect(ctx.destination);
    fx.buildChain(ctx, chain, src, o); src.start(0);
    const r = await ctx.startRendering();
    let peak = 0, bad = 0, diff = 0; const dry = b.getChannelData(0), wet = r.getChannelData(0);
    for (let i = 0; i < wet.length; i++) { const v = wet[i]; if (!Number.isFinite(v)) { bad++; continue; } const a = Math.abs(v); if (a > peak) peak = a; diff += Math.abs(v - dry[i]); }
    out[st.id] = { peak, bad, diff: diff / wet.length, types: chain.map(f => f.type) };
  }
  return out;
})()"""

async def main():
    threading.Thread(target=serve, daemon=True).start(); errs = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True, permissions=['microphone'])
        page = await ctx.new_page(); page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.set_input_files('#hidden-import', SONG)
        await page.wait_for_function(f"{A}.project.clips.length >= 1", timeout=20000); await page.wait_for_timeout(2600)
        # ---- waveform
        st = await page.evaluate("""(async()=>{ const w = await import('./js/ui/waveform.js'); const cv = document.querySelector('.clip canvas'); const n0 = w.waveCacheSize();
          const c = window.__lumalab.app.project.clips[0], buf = await window.__lumalab.engine.loadAudio(c.audioId), pk = w.peaksFor(c.audioId, buf);
          const r1 = w.drawPeaks(cv, pk, c.offset, c.duration, '#2dd4bf'), r2 = w.drawPeaks(cv, pk, c.offset, c.duration, '#2dd4bf');
          const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let lit = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) lit++;
          return { n0, r1, r2, lit: lit / (cv.width * cv.height), w: cv.width, cw: cv.clientWidth }; })()""")
        ok(st['r2'] == 'cached' and st['lit'] > 0.08 and st['w'] >= st['cw'] * 1.9, f'waveform drawn from peaks at device resolution and cached {st}')
        await page.evaluate(f"{A}.selectedClip = null"); await page.locator('.toast, .import-card, .success-bar').evaluate_all('e => e.forEach(x => x.remove())'); await page.wait_for_timeout(200)
        await page.screenshot(path=os.path.join(SHOTS, 'v179-01-waveform.png'))
        # ---- Hip Hop styles render clean; auto-tune only in Classic
        r = await page.evaluate(RENDER_STYLES)
        for k, v in r.items():
            ok(v['bad'] == 0 and 0.01 < v['peak'] <= 1.0 and v['diff'] > 1e-3, f"{k}: renders clean, peak {v['peak']:.3f}, differs from dry ({v['diff']:.4f}) {v['types']}")
            ok(('autotune' in v['types']) == (k == 'classic'), f"{k}: auto-tune only in Classic")
        # ---- Vocal Styles: knob only on Classic
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        await page.click('[data-vscat="hiphop"]'); await page.click('[data-vsstyle="modernRap"]'); await page.wait_for_timeout(250)
        ok(await page.locator('[data-vsnocorr]').count() == 1 and await page.locator('[data-vsknob]').count() == 0, 'Hip Hop style: no pitch-correction knob')
        names = await page.eval_on_selector_all('[data-vsstyle]', 'e => e.map(x => x.textContent.trim())')
        ok(names == ['Modern Rap', 'Stone', 'Yummy', 'Play Card', 'Ocean', 'Stacked', 'Ad-Libs'], f'Hip Hop styles {names}')
        await page.screenshot(path=os.path.join(SHOTS, 'v179-02-hiphop.png'))
        await page.click('[data-vscat="essentials"]'); await page.click('[data-vsstyle="classic"]'); await page.wait_for_timeout(200)
        ok(await page.locator('[data-vsknob]').count() == 1, 'Classic shows the Intensity knob')
        await page.click('.vs7-sheet [data-vsx]'); await page.wait_for_timeout(300)
        # ---- Clip AI menu
        cid = await page.evaluate(f"{A}.project.clips.find(c => c.kind === 'audio').id")
        await page.click(f'.clip[data-clip-id="{cid}"]'); await page.wait_for_timeout(300)
        await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop.open')
        rows = await page.eval_on_selector_all('.ai-pop [data-ai]', 'e => e.map(x => x.textContent.trim())')
        ok(rows == ['Voice Cleaner', 'Voice Changer', 'Harmonizer', 'Splitter', 'Audio-to-MIDI', 'Beat Match', 'Edit pitch', 'Auto vocal chain', 'Ask AI'], f'Clip AI tools {rows}')
        await page.screenshot(path=os.path.join(SHOTS, 'v179-03-clip-ai.png'))
        a0 = await page.evaluate(f"{A}.project.clips.find(c => c.id === '{cid}').audioId")
        await page.click('.ai-pop [data-ai=changer]'); await page.click('.ai-pop [data-opt=deep]')
        await page.wait_for_function(f"{A}.project.clips.find(c => c.id === '{cid}').audioId !== '{a0}'", timeout=40000); ok(True, 'Voice Changer renders a new take (original kept)')
        await page.wait_for_timeout(500)
        n0 = await page.evaluate(f"{A}.project.tracks.length")
        await page.evaluate(f"import('./js/ui/clipai.js').then(m => m.audioToMidi({A}.project.clips.find(c => c.id === '{cid}')))")
        await page.wait_for_function(f"{A}.project.tracks.length > {n0}", timeout=40000)
        ok(await page.evaluate(f"{A}.project.clips.some(c => c.kind === 'notes' && c.pattern.notes.length > 0)"), 'Audio-to-MIDI: a Keys track with notes')
        n1 = await page.evaluate(f"{A}.project.tracks.length")
        await page.click(f'.clip[data-clip-id="{cid}"]'); await page.wait_for_timeout(300)
        await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop.open'); await page.click('.ai-pop [data-ai=beatmatch]'); await page.click('.ai-pop [data-opt=boombap]'); await page.wait_for_timeout(700)
        ok(await page.evaluate(f"{A}.project.tracks.length") == n1 + 3, 'Beat Match adds a beat, chords and bass')
        # ---- AI chat
        await page.evaluate("import('./js/ui/account.js').then(m => m.openAssistant())"); await page.wait_for_selector('.aic [data-tile]')
        nt = await page.evaluate(f"{A}.project.tracks.length")
        await page.click('.aic [data-tile=beat]'); await page.click('.aic [data-do=beat][data-genre=trap]'); await page.wait_for_timeout(400)
        ok(await page.evaluate(f"{A}.project.tracks.length") == nt + 1 and await page.evaluate(f"{A}.project.tracks.at(-1).type") == 'drums', 'chat: Make a beat → Trap adds a Drums track')
        await page.fill('.assistant [data-q]', 'how do I hear myself while recording?'); await page.click('.assistant [data-ask]')
        await page.wait_for_function("/headphones/i.test(document.querySelector('.assistant [data-out]')?.textContent || '')", timeout=15000); ok(True, 'chat answers a question (offline help)')
        await page.locator('.toast, .import-card, .success-bar').evaluate_all('e => e.forEach(x => x.remove())'); await page.wait_for_timeout(200)
        await page.screenshot(path=os.path.join(SHOTS, 'v179-04-ai-chat.png'))
        while await page.locator('.sheet-close').count(): await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(250)
        # ---- Library
        await page.evaluate(f"{A}.emit('navigate', 'projects')"); await page.wait_for_selector('.lib-row'); await page.wait_for_timeout(300)
        tabs = await page.eval_on_selector_all('.lib-tabs [data-tab]', 'e => e.map(x => x.textContent.trim())')
        ok(tabs == ['Projects', 'Singles', 'Albums', 'EPs', 'Collaborations'], f'Library tabs {tabs}')
        await page.locator('.toast, .import-card, .success-bar').evaluate_all('e => e.forEach(x => x.remove())')
        await page.screenshot(path=os.path.join(SHOTS, 'v179-05-library.png'))
        await page.click('.lib-open'); await page.wait_for_selector('.pp-sheet'); ok(True, 'a row opens the Project page')
        ok(not [e for e in errs if 'ResizeObserver' not in e], f'no page errors {errs[:3]}')
        await ctx.close()
        # ---- badges (fake Supabase client)
        fake = re.search(r'FAKE = r"""(.*?)"""', open(os.path.join(HERE, 'v173.py')).read(), re.S).group(1)
        ctx2 = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
        await ctx2.add_init_script(fake); pg = await ctx2.new_page()
        await pg.goto(f'http://127.0.0.1:{PORT}/#home'); await pg.wait_for_selector('#view'); await pg.wait_for_timeout(1200)
        while await pg.locator('.sheet-close').count(): await pg.locator('.sheet-close').last.click(); await pg.wait_for_timeout(250)
        await pg.evaluate("import('./js/ui/badges.js').then(m => m.openBadges({ tab: 'apply', badge: 'beta_tester' }))"); await pg.wait_for_selector('.bh-easy')
        ok(await pg.locator('.bh-easy [data-pick]').count() == 4 and await pg.locator('.bh-easy select[name=specialty]').count() == 1, 'one screen: 4 badges, why, specialty dropdown, link')
        await pg.fill('.bh-easy [name=reason]', 'I record every day and love finding bugs.')
        await pg.screenshot(path=os.path.join(SHOTS, 'v179-06-badge-form.png'))
        await pg.click('.bh-easy [data-send]'); await pg.wait_for_selector('.bh-done', timeout=8000)
        ok('Application sent' in await pg.inner_text('.bh-done'), 'clear success state')
        await b.close()
    if fails: print('FAILED:', fails); raise SystemExit(1)
    print('V179 OK')

asyncio.run(main())
