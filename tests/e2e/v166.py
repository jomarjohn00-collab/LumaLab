"""LumaLab 1.6.6 browser checks (real Web Audio engine + the app UI in headless Chromium):
  * track FX and mastering apply AT THE SAME TIME (offline render through both vs FX-only vs master-only vs neither),
    and toggling mastering on the live graph never rebuilds or bypasses the track FX chain;
  * nothing leaves the master over 0 dBFS (safety limiter at -0.3 dBFS; without it the same hot mix clips);
  * freeze: the frozen render played back matches the live FX render (null test), frozen tracks skip their FX;
  * clip pill (split/delete/duplicate/loop/AI/more) appears over the selected clip with trim handles, and every clip
    tool works and is undoable: gain, normalize, transpose, timestretch, shift, fade, denoise, reverse, loop;
  * Clip AI + Auto Vocal build chains from real measurements; Tape Saturation and Vocal Rider render.
Screenshots: SHOTS=dir (default tests/e2e/shots). Run: npm run build && python3 tests/e2e/v166.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8776
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

AUDIO = r"""
async () => {
  const { store, engine } = window.__lumalab;
  const { audioRecord } = await import('./js/store/db.js');
  const P = await import('./js/model/project.js'), R = await import('./js/audio/render.js'), E = await import('./js/model/effects-def.js');
  const sr = 48000, secs = 3, out = {};
  const mk = async (id, fn, amp = 0.3) => { const L = new Float32Array(sr * secs), Rr = new Float32Array(sr * secs); for (let i = 0; i < L.length; i++) { const t = i / sr; L[i] = Rr[i] = amp * fn(t, i); } await store.putAudio(audioRecord(id, id, sr, [L, Rr])); engine.buffers.delete(id); };
  await mk('aud_t_mix', t => 0.7 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 5000 * t));
  await mk('aud_t_hot', t => Math.sin(2 * Math.PI * 330 * t), 0.9);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  await mk('aud_t_voc', (t) => (t % 0.5 < 0.3 ? Math.sin(2 * Math.PI * 196 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) : 0) + 0.02 * rnd(), 0.5);
  const proj = (aud, fx = [], mastering = false, n = 1, vol = 1) => {
    const p = P.createProject('t'); for (let k = 0; k < n; k++) { const t = P.createTrack(p, 'audio', 'V' + k); t.volume = vol; t.fx = structuredClone(fx); P.addAudioClip(p, t.id, aud, 0, secs); }
    p.mastering = { enabled: mastering, preset: 'Hip-Hop', intensity: 80, targetLufs: -10, ceilingDb: -1, gainDb: 6 }; return p;
  };
  const goertzel = (x, f, a, b) => { const w = 2 * Math.PI * f / sr, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = a; i < b; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; } return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / (b - a); };
  const db = v => 20 * Math.log10(Math.max(1e-12, v));
  const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
  const peak = buf => { let m = 0; for (let c = 0; c < buf.numberOfChannels; c++) { const x = buf.getChannelData(c); for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > m) m = v; } } return m; };
  const measure = buf => { const x = buf.getChannelData(0), a = sr * 0.5, b = sr * 2.5; return { hf: db(goertzel(x, 5000, a, b)), lf: db(goertzel(x, 220, a, b)), rms: db(rms(x, a, b)), peak: db(peak(buf)) }; };
  // 1) FX and mastering together
  const LP = [E.newFx('lowpass', { frequency: 1000 })];
  const v = {};
  for (const [k, fx, m] of [['none', [], false], ['fx', LP, false], ['master', [], true], ['both', LP, true]]) v[k] = measure(await R.renderMix(proj('aud_t_mix', fx, m), { sampleRate: sr }));
  out.combo = v;
  // export path with mastering: track FX present in the mastered export
  const ex = await R.renderForExport(proj('aud_t_mix', LP, true), { sampleRate: sr, withMastering: true });
  out.exportBoth = measure(ex);
  // 2) safety limiter: two hot tracks at +3.5 dB fader
  out.hot = measure(await R.renderMix(proj('aud_t_hot', [], false, 2, 1.5), { sampleRate: sr }));
  out.hotNoLimiter = measure(await R.renderMix(proj('aud_t_hot', [], false, 2, 1.5), { sampleRate: sr, limiter: false }));
  out.hotMastered = measure(await R.renderMix(proj('aud_t_hot', [], true, 2, 1.5), { sampleRate: sr }));
  // 3) freeze null test (deterministic chain incl. a reverb and a delay; clip fades)
  const chain = [E.newFx('highpass', { frequency: 120 }), E.newFx('eq3', { high: 4 }), E.newFx('compressor', { threshold: -24, ratio: 3, makeup: 3 }), E.newFx('tape', { drive: 0.4 }), E.newFx('delay', { time: 0.2, feedback: 0.3, mix: 0.3 }), E.newFx('studioReverb', { mix: 0.2 }), E.newFx('rider', {})];
  const pf = proj('aud_t_voc', chain, false, 1, 0.8); pf.clips[0].fadeIn = 0.2; pf.clips[0].fadeOut = 0.4; pf.tracks[0].pan = -0.3;
  const live = await R.renderMix(pf, { sampleRate: sr, mastering: 'off', limiter: false });
  const fr = await R.renderFreeze(pf, pf.tracks[0].id, { sampleRate: sr });
  const fch = [0, 1].map(c => fr.getChannelData(c).slice());
  await store.putAudio(audioRecord('frz_test', 'frz', sr, fch)); engine.buffers.delete('frz_test');
  const pz = structuredClone(pf); P.freezeTrack(pz, pz.tracks[0].id, 'frz_test');
  const frozen = await R.renderMix(pz, { sampleRate: sr, mastering: 'off', limiter: false });
  { const a = live.getChannelData(0), b = frozen.getChannelData(0), n = Math.min(a.length, b.length); let e = 0, s = 0; for (let i = 0; i < n; i++) { e += (a[i] - b[i]) ** 2; s += a[i] * a[i]; } out.freezeNullDb = 10 * Math.log10(e / s); out.freezeLen = [a.length, b.length]; }
  // 4) the live graph: mastering on/off never rebuilds or bypasses the track FX
  await engine.init(); const pl = proj('aud_t_mix', [E.newFx('compressor', {}), E.newFx('plateReverb', {})], false);
  engine.setProject(pl); engine.sync();
  const s = engine.graph.strip(pl.tracks[0].id), before = s.chain.instances.map(i => i.id).join(',');
  pl.mastering.enabled = true; engine.sync(); const on = engine.graph.masteringActive, after = s.chain.instances.map(i => i.id).join(','), same = engine.graph.strip(pl.tracks[0].id).chain === s.chain;
  pl.mastering.enabled = false; engine.sync();
  out.liveGraph = { before, after, same, masteringOn: on, masteringOff: engine.graph.masteringActive, wet: s.wet.gain.value };
  // 5) new effects render finite audio
  for (const ty of ['tape', 'rider']) { const b = await R.renderMix(proj('aud_t_voc', [E.newFx(ty, {})]), { sampleRate: sr, mastering: 'off' }); const x = b.getChannelData(0); let ok = true; for (let i = 0; i < x.length; i += 97) if (!Number.isFinite(x[i])) ok = false; out['fx_' + ty] = { finite: ok, rms: db(rms(x, sr * 0.5, sr * 2.5)) }; }
  return out;
}
"""

async def main():
    threading.Thread(target=serve, daemon=True).start(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, permissions=['microphone'], has_touch=True)
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e))); page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        r = await page.evaluate(AUDIO); print(json.dumps(r, indent=1))
        c = r['combo']
        # FX alone kills the 5 kHz partial; mastering alone adds level; BOTH = FX applied AND mastering applied
        assert c['fx']['hf'] < c['none']['hf'] - 20, 'track FX applied'
        assert c['master']['rms'] > c['none']['rms'] + 3, 'mastering applied'
        assert c['both']['hf'] < c['master']['hf'] - 20, 'track FX still applied with mastering on'
        assert c['both']['rms'] > c['fx']['rms'] + 3, 'mastering still applied with track FX on'
        assert r['exportBoth']['hf'] < c['none']['hf'] - 20 and r['exportBoth']['peak'] <= -0.9, 'export: FX + mastering + true-peak ceiling'
        for k, m in list(c.items()) + [('hot', r['hot']), ('hotMastered', r['hotMastered'])]: assert m['peak'] <= -0.29, (k, m)
        assert r['hotNoLimiter']['peak'] > 3, 'sanity: the same mix clips without the limiter'
        assert r['freezeNullDb'] < -40, ('freeze must match the live render', r['freezeNullDb'])
        lg = r['liveGraph']; assert lg['before'] == lg['after'] and lg['same'] and lg['masteringOn'] and not lg['masteringOff'], lg
        assert r['fx_tape']['finite'] and r['fx_rider']['finite']
        print('· engine checks OK')

        # ---- UI: record a take, clip pill + tools
        A = "window.__lumalab.app"
        await page.evaluate("location.hash = '#home'"); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('[data-act=rec]')
        await page.wait_for_function("document.querySelector('#recpanel') && !document.querySelector('#recpanel').hidden", timeout=8000)
        await page.wait_for_timeout(4500); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{A}.project.clips.length === 1", timeout=8000)
        await page.evaluate(f"{A}.saveSettings({{zoom: 70}})"); await page.evaluate(f"{A}.emit('change')"); await page.wait_for_timeout(300)
        clip = page.locator('.clip').first; await clip.tap(); await page.wait_for_timeout(300)
        await page.wait_for_selector('#clipbar:not([hidden])')
        cb = await page.locator('#clipbar').bounding_box(); cl = await clip.bounding_box()
        print('  pill', cb, 'clip', cl); assert cb['y'] + cb['height'] <= cl['y'] + 2 or cb['y'] >= cl['y'] + cl['height'] - 2, 'pill sits above/below the clip'
        names = await page.evaluate("[...document.querySelectorAll('#clipbar button:not([hidden])')].map(b => b.dataset.clip)"); print('  pill buttons', names)
        assert names == ['split', 'del', 'dup', 'loop', 'ai', 'more'], names
        handles = await page.evaluate("[...document.querySelectorAll('.clip.sel .edge')].map(e => getComputedStyle(e, '::after').borderRadius)"); assert len(handles) == 2, handles
        await page.screenshot(path=os.path.join(SHOTS, 'v166-clip-pill.png'))
        C = f"{A}.project.clips[0]"
        await page.click('#clipbar [data-clip=more]'); await page.wait_for_selector('.clipmenu')
        items = await page.evaluate("[...document.querySelectorAll('.clipmenu .cm-row b')].map(b => b.textContent.trim())"); print('  menu', items)
        assert items == ['Denoiser', 'Fade', 'Adjust precisely', 'Shift', 'Speed', 'Key', 'Edit pitch', 'Duplicate', 'Split', 'Rename', 'Reverse'], items  # 1.7.8 clip edit sheet
        await page.screenshot(path=os.path.join(SHOTS, 'v166-clip-menu.png'))
        # Fade (1.7.8: in Adjust precisely)
        await page.click('.clipmenu [data-cm=adjust]'); await page.evaluate("(() => { const r = document.querySelector('.clipmenu [data-fi]'); r.value = 0.5; r.dispatchEvent(new Event('input', {bubbles: true})); const o = document.querySelector('.clipmenu [data-fo]'); o.value = 0.8; o.dispatchEvent(new Event('input', {bubbles: true})); })()")
        f = await page.evaluate(f"[{C}.fadeIn, {C}.fadeOut]"); print('  fades', f); assert f == [0.5, 0.8], f  # 1.8.5: each fade ≤ half the clip
        await page.screenshot(path=os.path.join(SHOTS, 'v166-clip-fade.png'))
        await page.evaluate("(() => { const r = document.querySelector('.clipmenu [data-g]'); r.value = -6; r.dispatchEvent(new Event('input', {bubbles: true})); })()")
        g = await page.evaluate(f"{C}.gain"); assert abs(g - 0.501) < 0.01, g
        await page.click('.clipmenu [data-back]'); await page.click('.clipmenu [data-cm=shift]')
        s0 = await page.evaluate(f"{C}.start"); await page.click('.clipmenu [data-mv="1"]'); s1 = await page.evaluate(f"{C}.start"); assert s1 > s0, (s0, s1)
        # Normalize (in Adjust precisely)
        await page.click('.clipmenu [data-back]'); await page.click('.clipmenu [data-cm=adjust]'); await page.click('.clipmenu [data-norm]'); await page.wait_for_timeout(500)
        g2 = await page.evaluate(f"{C}.gain"); print('  normalized gain', g2); assert abs(g2 - 0.501) > 0.01
        await page.click('.clipmenu [data-x]'); await page.wait_for_timeout(200)
        async def op(name, extra=None):
            before = await page.evaluate(f"[{C}.audioId, {C}.duration]")
            await page.click('#clipbar [data-clip=more]'); await page.click(f'.clipmenu [data-cm={name}]')
            if extra: await extra()
            await page.wait_for_function(f"{C}.audioId !== {json.dumps(before[0])}", timeout=30000)
            after = await page.evaluate(f"[{C}.audioId, {C}.duration]"); print(f'  {name}', before, '->', after); return before, after
        async def stretch():  # 1.7.8 Speed: 0.75x = 1.333x as long
            await page.click('.clipmenu [data-sp="0.75"]'); await page.click('.clipmenu [data-apply]')
        b4, af = await op('speed', stretch); assert abs(af[1] / b4[1] - 1 / 0.75) < 0.01
        async def tr():
            await page.click('.clipmenu [data-pre="5"]'); await page.click('.clipmenu [data-apply]')
        b4, af = await op('key', tr); assert abs(af[1] - b4[1]) < 0.01
        async def dn():
            await page.wait_for_selector('.clipmenu [data-apply]'); await page.click('.clipmenu [data-apply]')
        await op('denoise', dn); await op('reverse')
        n_undo = await page.evaluate(f"(() => {{ const ids = []; for (let i = 0; i < 4; i++) {{ document.querySelector('[data-act=undo]').click(); ids.push({C}.audioId); }} return ids; }})()"); print('  undo audio ids', n_undo)
        assert len(set(n_undo)) == 4
        # Loop
        d0 = await page.evaluate(f"{C}.duration"); await page.click('#clipbar [data-clip=loop]'); await page.wait_for_timeout(200)
        lp = await page.evaluate(f"[{C}.loopLen, {C}.duration]"); assert abs(lp[1] - 2 * d0) < 1e-6 and abs(lp[0] - d0) < 1e-6, lp
        await page.screenshot(path=os.path.join(SHOTS, 'v166-clip-loop.png'))
        await page.evaluate("window.__lumalab.engine.seek(0)"); await page.click('[data-act=play]'); await page.wait_for_timeout(1200); await page.click('[data-act=play]')
        await page.click('#clipbar [data-clip=loop]'); assert await page.evaluate(f"{C}.loopLen") is None
        # Clip AI -> Auto vocal chain from measurements
        await page.click('#clipbar [data-clip=ai]'); await page.click('.ai-pop [data-ai=chain]'); await page.wait_for_selector('.clip-ai', timeout=15000)  # 1.7.9: Clip AI menu → Auto vocal chain
        txt = await page.inner_text('.clip-ai'); print('  clip AI:', txt[:200].replace('\n', ' | ')); assert 'noise floor' in txt and 'dBFS' in txt
        await page.screenshot(path=os.path.join(SHOTS, 'v166-clip-ai.png'))
        await page.click('.ai-pop [data-vocal]'); await page.wait_for_timeout(300)
        fx = await page.evaluate(f"{A}.project.tracks[0].fx.map(f => f.type)"); print('  auto vocal', fx); assert fx[0] == 'highpass' and fx[-1] == 'limiter' and 'compressor' in fx

        # ---- mastering on together with the track FX, live
        await page.evaluate(f"(() => {{ const p = {A}.project; p.mastering.enabled = true; p.mastering.preset = 'Pop'; p.mastering.gainDb = 3; window.__lumalab.engine.sync(); {A}.emit('change'); }})()")
        st = await page.evaluate(f"[window.__lumalab.engine.graph.masteringActive, window.__lumalab.engine.graph.strip({A}.project.tracks[0].id).chain.instances.length]"); print('  live: mastering', st[0], 'track FX instances', st[1]); assert st[0] and st[1] >= 5
        await page.evaluate("window.__lumalab.engine.seek(0)"); await page.click('[data-act=play]'); await page.wait_for_timeout(1500)
        await page.screenshot(path=os.path.join(SHOTS, 'v166-studio-fx-mastering.png'))
        pk = await page.evaluate("Math.max(...window.__lumalab.engine.graph.readMeter(window.__lumalab.engine.graph.master))"); print('  live master peak', pk); assert pk <= 0.967
        await page.click('[data-act=play]')
        await page.click('[data-act=mixer]'); await page.wait_for_timeout(400); await page.screenshot(path=os.path.join(SHOTS, 'v166-mixer-fx-mastering.png')); await page.click('[data-act=mixer]')
        await page.evaluate("location.hash = '#mastering'"); await page.wait_for_selector('.mastering'); await page.evaluate("document.querySelector('[data-enabled]').scrollIntoView({block: 'center'})"); await page.wait_for_timeout(300)
        await page.screenshot(path=os.path.join(SHOTS, 'v166-mastering-page.png'))
        await page.evaluate("location.hash = '#studio'"); await page.wait_for_selector('.studio'); await page.wait_for_timeout(400)

        # ---- freeze from the track menu
        await track_menu(page); await page.click('.popmenu >> text=Freeze >> nth=0')
        await page.wait_for_function(f"!!{A}.project.tracks[0].frozen", timeout=30000)
        chip = await page.evaluate("(() => { const r = document.querySelector('.tl-row[data-track]'); const c = r.querySelector('.fx-chip'); return c ? c.innerText : (r.querySelector('.trk-flag.frz') ? 'Frozen' : r.innerText); })()"); assert 'Frozen' in chip, chip
        await page.evaluate("window.__lumalab.engine.seek(0)"); await page.click('[data-act=play]'); await page.wait_for_timeout(1200)
        fz = await page.evaluate(f"[window.__lumalab.engine.graph.isFrozen({A}.project.tracks[0]), window.__lumalab.engine.graph.strip({A}.project.tracks[0].id).chain.instances.length]"); print('  frozen playing, live FX instances', fz)
        assert fz[0] and fz[1] == 0
        await page.screenshot(path=os.path.join(SHOTS, 'v166-frozen-track.png'))
        await page.click('[data-act=play]')
        await track_menu(page); await page.screenshot(path=os.path.join(SHOTS, 'v166-track-menu-frozen.png'))
        await page.click('.popmenu >> text=Unfreeze'); await page.wait_for_timeout(300)
        assert not await page.evaluate(f"{A}.project.tracks[0].frozen")
        # Auto Vocal button in the FX panel (measures the track)
        await fx_rack(page); await page.click('.fxs [data-all]'); await page.wait_for_selector('[data-autovocal]'); await page.click('[data-autovocal]')
        await page.wait_for_selector('.clip-ai', timeout=15000); txt = await page.inner_text('.clip-ai'); assert 'Measured' in txt, txt
        await page.screenshot(path=os.path.join(SHOTS, 'v166-auto-vocal.png'))
        await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(300)
        while await page.locator('.sheet-close').count(): await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(250)
        # ---- Lyrics tab: full-screen editor, ruler + transport stay, autosaves in the project, assistant (offline rhymes + honest AI state)
        tabs = await page.evaluate("[...document.querySelectorAll('.studio [data-mode]')].map(b => b.dataset.mode).sort()"); assert tabs == ['lyrics', 'project', 'tracks'], tabs  # 1.7.2: tracks in the segmented pill, lyrics on the transport, project in the session drawer
        await page.click('[data-mode=lyrics]'); await page.wait_for_selector('.ly-text')
        ph = await page.get_attribute('.ly-text', 'placeholder'); assert ph == 'Add lyrics/notes here...', ph
        await page.screenshot(path=os.path.join(SHOTS, 'v166-lyrics-empty.png'))
        for sel in ['.ly-ruler canvas', '[data-act=rec]', '[data-act=play]', '[data-act=undo]', '[data-act=redo]', '.ly-assist']: assert await page.locator(sel).first.is_visible(), sel
        await page.fill('.ly-text', ''); await page.type('.ly-text', 'Sa ilalim ng buwan\nWalking alone tonight')
        ly = await page.evaluate(f"{A}.project.lyrics"); assert ly == 'Sa ilalim ng buwan\nWalking alone tonight', ly
        await page.evaluate("window.__lumalab.engine.seek(4)"); await page.wait_for_timeout(200)
        await page.click('.ly-assist'); await page.wait_for_selector('.lyas [data-rhymes] .chip')
        w = await page.input_value('.lyas [data-word]'); chips = await page.evaluate("[...document.querySelectorAll('.lyas [data-rhymes] .chip')].map(b => b.textContent)"); print('  rhymes for', w, chips[:8])
        assert w == 'tonight' and 'light' in chips, chips
        await page.wait_for_function("!/Checking/.test(document.querySelector('[data-aistate]').textContent)", timeout=10000)
        ai = await page.inner_text('[data-aistate]'); print('  AI state:', ai); assert 'not configured' in ai or 'Sign in' in ai or 'Connected' in ai or 'Free AI' in ai or 'Offline help' in ai  # 1.7.3: free AI / offline help without a deploy
        if 'Connected' not in ai and 'Free AI' not in ai: assert await page.locator('[data-ai=next]').is_disabled()
        await page.screenshot(path=os.path.join(SHOTS, 'v166-lyrics-assistant.png'))
        await page.click('.lyas [data-ins=light]'); await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(300)
        ly = await page.evaluate(f"{A}.project.lyrics"); assert ly.endswith('light'), ly
        await page.screenshot(path=os.path.join(SHOTS, 'v166-lyrics.png'))
        await page.click('[data-act=undo]'); await page.wait_for_timeout(300); assert not (await page.evaluate(f"{A}.project.lyrics")).endswith('light')
        # saved with the project (autosave path)
        saved = await page.evaluate(f"(async () => {{ const st = await import('./js/state.js'); await st.saveProject(); const all = await window.__lumalab.store.listProjects(); return all.find(x => x.id === {A}.project.id)?.lyrics; }})()"); assert saved and saved.startswith('Sa ilalim'), saved
        # ---- Project tab
        await session(page); await page.click('[data-mode=project]'); await page.wait_for_selector('.project-view')
        rows = await page.evaluate("[...document.querySelectorAll('.pj-row span')].map(s => s.textContent)"); print('  project rows', rows); assert 'Tempo' in rows and 'Mastering' in rows and 'Lyrics' in rows
        await page.screenshot(path=os.path.join(SHOTS, 'v166-project-tab.png'))
        m0 = await page.evaluate("window.__lumalab.engine.metronome"); await page.click('.pj-row[data-act=metro]'); assert await page.evaluate("window.__lumalab.engine.metronome") != m0
        await page.click('[data-mode=tracks]'); await page.wait_for_selector('.tl-row[data-track]')
        errs = [e for e in errors if 'favicon' not in e]
        print('errors:', errs); assert not errs, errs
        await b.close()
    print('V166 OK')
asyncio.run(main())
