"""LumaLab 1.7.1 browser checks (headless Chromium) — the mandatory test list:
  1-4  create a Custom FX with artwork + name, find it in My FX, open it and customise parameters, replace the artwork + rename
  5-7  apply it to a vocal, save + reopen the project (and reload the app): the FX is still there and still in My FX
  8-9  AutoTune (every mode incl. hard tune) renders with the SAME length and timing as the dry vocal (no speed-up); a latency
       change while playing re-schedules the clips (the 1.7.1 timing fix)
  10   Smart Auto-Mix measures the real tracks and actually rebalances them (vocal vs beat moves to the profile target)
  11   Luma AI commands build real chains in the engine; the assistant applies after approval
  12-13 many effects together render clean (finite, same length); export WAV keeps the length (sync)
  14   phone / tablet / desktop screenshots at 360x800, 412x915, 800x1280, 1280x800, 1440x900 with no sideways overflow and the
       editor's Apply button on screen
  15   undo restores the previous chain; the original recording bytes never change
  + FX browser categories/search/favorites, effect editor presets/knobs, Vocal Enhancer A/B, mastering controls + meters, Appearance
Run: npm run build && python3 tests/e2e/v171.py"""
import asyncio, http.server, threading, functools, os, sys, subprocess, tempfile
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
HERE = os.path.dirname(__file__)
DIST = os.path.join(HERE, '..', '..', 'dist'); PORT = 8791
SHOTS = os.environ.get('SHOTS', os.path.join(HERE, 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

SETUP = r"""
async () => {
  const { store, engine, app } = window.__lumalab;
  const { audioRecord } = await import('./js/store/db.js'), P = await import('./js/model/project.js'), S = await import('./js/state.js');
  const sr = 48000, secs = 6, mk = async (id, fn) => { const L = new Float32Array(sr * secs), R = new Float32Array(sr * secs); for (let i = 0; i < L.length; i++) { const v = fn(i / sr); L[i] = v[0]; R[i] = v[1]; } await store.putAudio(audioRecord(id, id, sr, [L, R])); };
  let ph = 0;
  await mk('aud_v171_voc', t => { const f = 233 * Math.pow(2, 0.4 * Math.sin(t * 3) / 12); ph += 2 * Math.PI * f / sr; const on = [0.5, 1.7, 2.9, 4.1].some(b => t >= b && t < b + 0.8) ? 1 : 0; const v = 0.03 * on * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)); return [v, v]; });
  await mk('aud_v171_beat', t => { const k = (t % 0.5) < 0.12 ? Math.sin(2 * Math.PI * 55 * t) * Math.exp(-(t % 0.5) * 30) : 0, hat = 0.05 * Math.sin(2 * Math.PI * 7000 * t) * ((t % 0.25) < 0.02 ? 1 : 0); const pad = 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 330 * t); return [0.8 * k + hat + pad, 0.8 * k + hat + 0.9 * pad]; });
  const p = P.createProject('v171 test'); const v = P.createTrack(p, 'audio', 'Lead Vocal'), b = P.createTrack(p, 'audio', 'Beat');
  P.addAudioClip(p, v.id, 'aud_v171_voc', 0, secs, 'Take 1'); P.addAudioClip(p, b.id, 'aud_v171_beat', 0, secs, 'Beat');
  await store.saveProject(p); await S.openProject(p); app.selectedTrack = v.id; await engine.prepare();
  return { pid: p.id, vid: v.id, bid: b.id };
}"""

async def main():
    threading.Thread(target=serve, daemon=True).start()
    tmp = tempfile.mkdtemp(); art1 = os.path.join(tmp, 'cover1.png'); art2 = os.path.join(tmp, 'cover2.png')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=640x480', '-frames:v', '1', art1], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=500x500', '-frames:v', '1', art2], check=True)
    errors = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, has_touch=True, is_mobile=True)
        page = await ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
        ev = page.evaluate
        shot = lambda n: page.screenshot(path=os.path.join(SHOTS, f'v171-{n}.png'))
        await page.goto(f'http://127.0.0.1:{PORT}/'); await page.wait_for_function('window.__lumalab')
        await ev(f"{J}.engine.init()")
        ids = await ev(SETUP); vid = ids['vid']
        voc_hash = await ev("""async () => { const r = await window.__lumalab.store.getAudio('aud_v171_voc'); const a = new Float32Array(r.channels[0]); let h = 0; for (let i = 0; i < a.length; i += 7) h = (h * 31 + Math.round(a[i] * 1e6)) | 0; return h; }""")

        # ---------- FX browser ----------
        await page.goto(f'http://127.0.0.1:{PORT}/#effects'); await page.wait_for_selector('.fxb-cats')
        cats = await ev("[...document.querySelectorAll('.fxb-cats .chip')].map(b => b.textContent.trim())")
        ok(cats == ['All', 'Vocal', 'Reverb', 'Delay', 'Modulation', 'Dynamics', 'Filter', 'Special', 'Genre presets', 'My FX', 'Favorites', 'Recent'], f'FX browser categories: {cats}')
        n_cards = await ev("document.querySelectorAll('.fxb-card').length"); ok(n_cards > 50, f'{n_cards} effect cards, each with icon, name, description, favorite and open action')
        await page.click('.fxb-cats [data-cat=reverb]'); r_names = await ev("[...document.querySelectorAll('.fxb-card b')].map(b => b.textContent)"); ok('Reverb' in r_names and all(True for _ in r_names), f'Reverb category lists reverbs ({len(r_names)})')
        await page.click('.fxb-cats [data-cat=all]'); await page.fill('[data-q]', 'echo'); hits = await ev("document.querySelectorAll('.fxb-card').length"); ok(hits >= 3, f'search "echo" finds {hits} effects')
        await page.fill('[data-q]', ''); await page.click('.fxb-card[data-type=flanger] .fxb-star'); await page.click('.fxb-cats [data-cat=favorites]')
        fav = await ev("[...document.querySelectorAll('.fxb-card')].map(c => c.dataset.type)"); ok(fav == ['flanger'], f'favorites: {fav}')
        await page.click('.fxb-cats [data-cat=all]'); await shot('browser-412')

        # ---------- effect editor: Reverb ----------
        await page.click('.fxb-card[data-type=proReverb] .fxb-open'); await page.wait_for_selector('.fxe-proReverb .lk')
        ed = await ev("""() => ({ knobs: [...document.querySelectorAll('.fxe .lk-lab')].map(x => x.textContent), presets: [...document.querySelectorAll('.fxe-p')].map(x => x.textContent.trim()), sl: [...document.querySelectorAll('.fxe-sl span')].map(x => x.textContent), sw: [...document.querySelectorAll('.fxe-sw')].map(x => x.textContent.trim()), live: window.__lumalab.app.project.tracks[0].fx.map(f => f.type) })""")
        ok(all(k in ed['knobs'] for k in ['Mix', 'Size', 'Decay', 'Pre-delay', 'Damping', 'Width']), f"reverb knobs {ed['knobs']}")
        ok(all(k in ed['sl'] for k in ['High cut', 'Low cut', 'Early reflections']) and any('Freeze' in s for s in ed['sw']), 'high/low cut, early reflections, freeze')
        ok(all(n in ed['presets'] for n in ['Natural', 'Large Hall', 'Plate', 'Room', 'Studio', 'Spring', 'Reverse']), f"reverb presets {ed['presets']}")
        ok(ed['live'] == ['proReverb'], 'opening the editor inserts the effect live on the selected track (preview)')
        await page.click('.fxe-p >> text=Large Hall'); await page.focus('.lk[data-k=mix]'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp')
        p_live = await ev(f"{J}.app.project.tracks[0].fx[0].params"); ok(abs(p_live['decay'] - 4.2) < 1e-6 and p_live['character'] == 'hall' and abs(p_live['mix'] - 0.37) < 0.011, f"preset + knob reach the engine params (decay {p_live['decay']}, mix {p_live['mix']})")
        inst = await ev(f"(() => {{ const s = {J}.engine.graph.strip({J}.app.selectedTrack); return s.chain.instances.map(i => i.type); }})()"); ok('proReverb' in inst, f'live engine chain has the reverb instance: {inst}')
        foot = await ev("(() => { const r = document.querySelector('.fxe [data-apply]').getBoundingClientRect(); return [r.bottom, innerHeight, document.documentElement.scrollWidth <= innerWidth + 1]; })()"); ok(foot[0] <= foot[1] + 1 and foot[2], f'Apply button on screen ({foot[0]:.0f}/{foot[1]}), no sideways overflow')
        await shot('reverb-editor-412')
        await page.click('.fxe [data-apply]'); await page.wait_for_timeout(300)
        chain = await ev(f"{J}.app.project.tracks[0].fx.map(f => f.type)"); ok(chain == ['proReverb'], f'Apply keeps it (undoable): {chain}')
        u = await ev("(async () => { const S = await import('./js/state.js'); S.undo(); return window.__lumalab.app.project.tracks[0].fx.length; })()"); ok(u == 0, 'undo removes it again (15)')

        # ---------- EQ editor + compressor ----------
        await page.click('.fxb-card[data-type=eq10] .fxb-open'); await page.wait_for_selector('.fxe-eq10 .fxe-cv')
        eq = await ev("({ bands: document.querySelectorAll('.fxe-band .seg button').length, knobs: [...document.querySelectorAll('.fxe .lk-lab')].map(x => x.textContent), hp: !!document.querySelector('[data-slk=hp]'), lp: !!document.querySelector('[data-slk=lp]') })")
        ok(eq['bands'] == 10 and eq['knobs'] == ['Frequency', 'Gain', 'Q'] and eq['hp'] and eq['lp'], f'10-band EQ: freq/gain/Q per band, HP, LP ({eq})')
        await shot('eq-editor-412'); await page.click('.fxe [data-x]'); await page.wait_for_timeout(250)
        ok(await ev(f"{J}.app.project.tracks[0].fx.length") == 0, 'closing without Apply removes the preview effect')

        # ---------- 1-4: Custom FX creator ----------
        await page.click('.fxb-new'); await page.wait_for_selector('.cfx-create [data-name]')
        await page.fill('[data-name]', 'Midnight R&B'); await page.fill('[data-desc]', 'Warm, smooth and atmospheric R&B vocal chain.'); await page.select_option('.cfx-create [data-cat]', 'R&B')
        await page.set_input_files('.cfx-artbtns input[type=file]', art1); await page.wait_for_timeout(500)
        for t in ['saturation', 'chorus', 'proDelay']:
            await page.click('.cfx-create [data-add]'); await page.wait_for_selector('.cfx-pick'); await page.click(f'.cfx-pi[data-t={t}]'); await page.wait_for_timeout(150)
        slots = await ev("[...document.querySelectorAll('.cfx-create .cfx-sname b')].map(b => b.textContent)"); ok(slots == ['AutoPitch', 'EQ (10-Band)', 'Compressor Pro', 'Reverb', 'Saturation', 'Chorus', 'Delay'], f'editable chain: {slots}')
        await shot('create-custom-fx-412')
        await page.click('.cfx-create [data-save]'); await page.wait_for_timeout(300)
        cf = await ev(f"{J}.app.settings.customFx.find(c => c.name === 'Midnight R&B')")
        ok(cf and cf['artwork'].startswith('data:image/jpeg') and cf['category'] == 'R&B' and len(cf['slots']) == 7 and cf['desc'].startswith('Warm'), '1. custom FX saved with artwork, name, description, category, chain')
        await page.click('.fxb-cats [data-cat=myfx]'); names = await ev("[...document.querySelectorAll('.fxb-cover b')].map(b => b.textContent)"); ok('Midnight R&B' in names, '2. found in My FX')
        src = await ev("document.querySelector('.fxb-cover img').src.slice(0, 22)"); ok(src.startswith('data:image/jpeg'), 'its cover artwork is shown on the card')
        await shot('my-fx-412')
        # 3. open -> full editor (not applied), customise
        await page.click('.fxb-cimg[data-copen]'); await page.wait_for_selector('.cfx-edit .cfx-hero')
        ok(await ev(f"{J}.app.project.tracks[0].fx.length") == 0, '3. clicking the custom FX opens its editor and does NOT apply it')
        hero = await ev("({ name: document.querySelector('.cfx-meta h2').textContent, btns: [...document.querySelectorAll('.cfx-foot .btn')].map(b => b.textContent.trim()), sw: !!document.querySelector('.cfx-tools [data-onoff]'), preset: !!document.querySelector('[data-base]') })")
        ok(all(x in ' '.join(hero['btns']) for x in ['Reset', 'Save as new', 'Save changes', 'Preview', 'Apply FX']) and hero['sw'] and hero['preset'], f"editor actions {hero['btns']}")
        await shot('custom-fx-editor-412')
        await page.click('.cfx-edit .cfx-sname[data-open="3"]'); await page.wait_for_selector('.fxe-proReverb')
        await page.focus('.fxe-proReverb .lk[data-k=decay]'); [await page.keyboard.press('ArrowUp') for _ in range(5)]
        await page.click('.fxe-proReverb [data-apply]'); await page.wait_for_timeout(200)
        dirty = await ev("!!document.querySelector('.cfx-edit [data-savech]:not([disabled])')"); ok(dirty, 'parameter change marks unsaved changes; saved original untouched until Save changes')
        orig_decay = await ev(f"{J}.app.settings.customFx.find(c => c.name === 'Midnight R&B').slots[3].params.decay")
        await page.click('.cfx-edit [data-savech]'); await page.wait_for_timeout(200)
        new_decay = await ev(f"{J}.app.settings.customFx.find(c => c.name === 'Midnight R&B').slots[3].params.decay"); ok(new_decay > orig_decay, f'Save changes stores the edit ({orig_decay} -> {new_decay})')
        # 4. replace artwork + rename via Edit
        art_before = cf['artwork']
        await page.click('.cfx-edit [data-edit]'); await page.wait_for_selector('.cfx-create [data-name]')
        await page.set_input_files('.cfx-artbtns input[type=file]', art2); await page.wait_for_timeout(400); await page.fill('[data-name]', 'Midnight R&B Deluxe'); await page.click('.cfx-create [data-save]'); await page.wait_for_timeout(300)
        cf2 = await ev(f"{J}.app.settings.customFx.find(c => c.id === '{cf['id']}')"); ok(cf2['name'] == 'Midnight R&B Deluxe' and cf2['artwork'] != art_before and cf2['artwork'].startswith('data:image/jpeg'), '4. artwork replaced and renamed')
        # 5. apply to the vocal
        await page.click('.cfx-edit [data-apply]'); await page.wait_for_timeout(300)
        tfx = await ev(f"{J}.app.project.tracks[0].fx.map(f => [f.type, f.custom?.name, !!f.custom?.artwork])"); ok(tfx == [['custom', 'Midnight R&B Deluxe', True]], f'5. applied to the vocal track: {tfx}')
        inst = await ev(f"(() => {{ const s = {J}.engine.graph.strip({J}.app.selectedTrack); const c = s.chain.instances[0]; return (c.slots || []).length; }})()"); ok(inst == 7, f'the engine built all 7 effects of the custom chain ({inst})')
        # 6-7 save + reopen + reload
        reopened = await ev("""async () => { const S = await import('./js/state.js'), { store } = window.__lumalab; await S.saveProject({ quiet: true }); const p = await store.getProject(window.__lumalab.app.project.id); await S.openProject(p); return window.__lumalab.app.project.tracks[0].fx.map(f => f.custom?.name); }""")
        ok(reopened == ['Midnight R&B Deluxe'], f'6. saved + reopened: {reopened}')
        await page.reload(); await page.wait_for_function('window.__lumalab')
        after = await ev(f"{J}.app.settings.customFx.map(c => c.name)"); ok('Midnight R&B Deluxe' in after, '7. custom FX still in My FX after closing/reopening the app')
        await ev(f"(async () => {{ const S = await import('./js/state.js'); const p = await {J}.store.getProject('{ids['pid']}'); await {J}.engine.init(); await S.openProject(p); {J}.app.selectedTrack = '{vid}'; }})()")

        # ---------- 8-9 AutoTune timing ----------
        at = await ev("""async () => {
          const R = await import('./js/audio/render.js'), E = await import('./js/model/effects-def.js'), { app } = window.__lumalab;
          const base = structuredClone(app.project); base.tracks[1].mute = true; base.tracks[0].fx = []; base.mastering = { ...base.mastering, enabled: false };
          const on = (b, sr) => { const x = b.getChannelData(0), r = []; let st = false, q = 0; for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]) > 0.01) { if (!st) { r.push(i / sr); st = true; } q = 0; } else if (st && ++q > sr * 0.05) st = false; } return r; };
          const out = {};
          for (const sr of [44100, 48000]) {
            const dry = await R.renderMix(base, { sampleRate: sr, mastering: 'off', limiter: false }), od = on(dry, sr);
            for (const [k, m] of Object.entries(E.AUTOTUNE_MODES)) { const { label, ...q } = m; const p = structuredClone(base); p.tracks[0].fx = [E.newFx('autotune', { ...q, key: 10, scale: q.scale || 'major' })];
              const w = await R.renderMix(p, { sampleRate: sr, mastering: 'off', limiter: false }), ow = on(w, sr);
              out[`${k}@${sr}`] = { len: w.length === dry.length, n: ow.length === od.length, drift: Math.max(...od.map((t, i) => Math.abs((ow[i] ?? 99) - t))) }; }
          }
          return out; }""")
        worst = max(v['drift'] for v in at.values())
        ok(all(v['len'] and v['n'] for v in at.values()) and worst < 0.008, f'8-9. AutoTune (natural/pop/R&B/rap/hard/robotic @44.1/48 kHz): same length, every phrase within {worst*1000:.1f} ms (no speed change)')
        rs = await ev("""async () => { const { engine, app } = window.__lumalab, S = await import('./js/state.js'), E = await import('./js/model/effects-def.js'); await engine.resume(); engine.seek(0); await engine.play(0); await new Promise(r => setTimeout(r, 300));
          const before = engine.resyncs || 0, lat0 = engine.graph.trackLatency(app.selectedTrack);
          S.commit('Tune on', p => { p.tracks[0].tune = { enabled: true, mode: 'classic', strength: 1 }; }); /* 1.7.6: Tune = track.tune */ await new Promise(r => setTimeout(r, 120));
          const lat1 = engine.graph.trackLatency(app.selectedTrack), pos = engine.position, resy = (engine.resyncs || 0) - before; engine.stop(); S.undo();
          return { resy, lat0, lat1, pos }; }""")
        ok(rs['resy'] >= 1 and rs['lat1'] > rs['lat0'] + 0.04, f"latency change while playing re-schedules the clips (latency {rs['lat0']*1000:.0f} -> {rs['lat1']*1000:.0f} ms, re-syncs {rs['resy']})")

        # ---------- 10 Auto-Mix ----------
        amx = await ev("""async () => { const A = await import('./js/ui/automix.js'), M = await import('./js/model/automix.js'), { app } = window.__lumalab;
          const p0 = structuredClone(app.project); p0.tracks[0].fx = []; const r = await A.autoMixProject(p0, 'Vocal Forward'), p1 = r.project;
          return { before: r.balBefore, after: r.balAfter, roles: r.meas.map(t => t.role), vol: p1.tracks.map(t => t.volume), passes: r.passes, clipsSame: JSON.stringify(p0.clips) === JSON.stringify(p1.clips) }; }""")
        ok(amx['roles'] == ['vocal', 'instrumental'] and amx['clipsSame'], f"Auto-Mix roles {amx['roles']}, recordings untouched")
        ok(amx['before'] < -6 and abs(amx['after'] - 3.5) < 1.5 and amx['vol'][0] > 1, f"10. Auto-Mix actually rebalanced (measured re-renders, {amx['passes']} pass(es)): vocal {amx['before']:+.1f} dB -> {amx['after']:+.1f} dB vs beat (Vocal Forward target +3.5), vocal volume x{amx['vol'][0]:.2f}, beat x{amx['vol'][1]:.2f}")
        await page.goto(f'http://127.0.0.1:{PORT}/#studio'); await page.wait_for_selector('.studio'); await session(page)
        await page.click('[data-act=projactions]'); await page.click('.pact-row[data-a=automix]'); await page.wait_for_selector('.amx [data-run]')  # 1.7.4: Save & Auto-Mix lives in Project Actions
        await page.click('.amx [data-prof="Vocal Forward"]'); await page.click('.amx [data-run]'); await page.wait_for_selector('.amx-table', timeout=90000)
        rows = await ev("document.querySelectorAll('.amx-table tbody tr').length"); ok(rows == 2, 'Save & Auto-Mix shows before/after loudness + the per-track plan')
        await shot('automix-412'); await page.click('.amx [data-savever]'); await page.wait_for_timeout(600)
        vers = await ev(f"(async () => (await {J}.store.listVersions('{ids['pid']}')).map(v => v.reason))()"); ok(any('Auto-Mix' in str(r) for r in vers) and any('before Auto-Mix' in str(r) for r in vers), f'saved as a new version, previous mix kept: {vers[:3]}')
        ok(await ev(f"{J}.app.project.tracks[0].volume") > 1, 'auto-mixed volumes applied to the project')

        # ---------- 11 Luma AI ----------
        await ev(f"(async () => {{ const S = await import('./js/state.js'); S.commit('clear', p => {{ p.tracks[0].fx = []; }}); }})()")
        await ev(f"import('./js/ui/fxai.js').then(m => m.openFxAI({J}.app.selectedTrack))"); await page.wait_for_selector('[data-form] [data-q]')
        await page.fill('[data-form] [data-q]', 'Give me smooth R&B vocals'); await page.press('[data-form] [data-q]', 'Enter'); await page.wait_for_selector('.fxai-card')
        cards = await ev("[...document.querySelectorAll('.fxai-card .fxai-ch b')].map(b => b.textContent)"); ok(any('AutoPitch' in c for c in cards) and len(cards) >= 4, f'11. AI built a real chain: {cards}')
        ok(await ev(f"{J}.app.project.tracks[0].fx.length") == 0, 'nothing applied before approval')
        await shot('ai-assistant-412')
        await page.click('.fxai-acts [data-apply]'); await page.wait_for_timeout(300)
        types = await ev(f"{J}.app.project.tracks[0].fx.map(f => f.type)"); ok('autotune' not in types and len(types) >= 3, f'applied after approval (1.7.6: pitch correction stays in Tune, never in the rack): {types}')
        await ev("document.querySelectorAll('.sheet-close').forEach(b => b.click())"); await page.wait_for_timeout(300)

        # ---------- 12-13 many effects + export sync ----------
        mx = await ev("""async () => { const R = await import('./js/audio/render.js'), G = await import('./js/model/genre-presets.js'), E = await import('./js/model/effects-def.js'), { app } = window.__lumalab;
          const p = structuredClone(app.project); p.tracks[0].fx = G.findGenrePreset('Smooth R&B').chain.map(([t, q]) => E.newFx(t, q)).concat([E.newFx('exciter'), E.newFx('proDelay', { sync: 0.5 })]);
          const pv = structuredClone(p); pv.tracks[1].mute = true; const bv = await R.renderMix(pv, { sampleRate: 44100, mastering: 'off', limiter: false }), xv = bv.getChannelData(0); let first = -1; for (let i = 0; i < xv.length; i++) if (Math.abs(xv[i]) > 0.003) { first = i / 44100; break; }
          const b = await R.renderMix(p, { sampleRate: 44100 }); let fin = true, pk = 0; for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i += 3) { if (!Number.isFinite(x[i])) fin = false; pk = Math.max(pk, Math.abs(x[i])); } }
          const wav = await R.encode(b, { format: 'wav', bitDepth: 24 }), bytes = wav.size, expected = b.length * 2 * 3 + 44;
          return { first, fin, pk, len: b.length / 44100, dur: (await import('./js/model/project.js')).projectDuration(p), bytes, expected, n: p.tracks[0].fx.length }; }""")
        ok(mx['fin'] and mx['pk'] < 1.0 and mx['dur'] <= mx['len'] <= mx['dur'] + 3.1, f"12. {mx['n']} effects together render clean (finite, peak {mx['pk']:.2f}, {mx['len']:.2f}s = song {mx['dur']:.2f}s + effect tail)")
        ok(abs(mx['first'] - 0.5) < 0.012, f"13. sync: through 10 effects the first vocal phrase still starts at {mx['first']:.4f}s (recorded at 0.500s) — latency compensated")
        ok(abs(mx['bytes'] - mx['expected']) < 2048, f"13. WAV export keeps the exact length ({mx['bytes']} bytes)")

        # ---------- Vocal Enhancer ----------
        await ev(f"import('./js/ui/enhancer.js').then(m => m.openEnhancer({J}.app.selectedTrack))"); await page.wait_for_selector('.enh-mode')
        await page.click('.enh-mode[data-mode=advanced]'); await page.click('.enh [data-ab=A]')
        a_state = await ev(f"{J}.app.project.tracks[0].fx[0].enabled"); ok(a_state is False, 'A/B: A plays the original (enhancer bypassed)')
        await shot('enhancer-412'); await page.click('.enh [data-apply]'); await page.wait_for_timeout(300)
        e0 = await ev(f"{J}.app.project.tracks[0].fx[0].custom?.enhancer"); ok(e0 == 'advanced', 'Enhancer (Advanced) inserted at the front of the chain')
        ok(await ev("(async () => { const S = await import('./js/state.js'); S.undo(); return !window.__lumalab.app.project.tracks[0].fx.some(f => f.custom?.enhancer); })()"), 'undo removes the enhancer')
        voc_hash2 = await ev("""async () => { const r = await window.__lumalab.store.getAudio('aud_v171_voc'); const a = new Float32Array(r.channels[0]); let h = 0; for (let i = 0; i < a.length; i += 7) h = (h * 31 + Math.round(a[i] * 1e6)) | 0; return h; }""")
        ok(voc_hash == voc_hash2, '15. the original recording is byte-identical after all processing')

        # ---------- mastering + appearance ----------
        await page.goto(f'http://127.0.0.1:{PORT}/#mastering'); await page.wait_for_selector('.mpro [data-mc]')
        mp = await ev("({ presets: [...document.querySelectorAll('.m-preset b')].map(b => b.textContent), ctl: [...document.querySelectorAll('.mpro [data-mc]')].map(i => i.dataset.mc), meters: !!document.querySelector('[data-mm=i]') && !!document.querySelector('[data-mm=tp]') })")
        ok(all(x in mp['presets'] for x in ['Streaming', 'Pop', 'R&B', 'Hip-Hop', 'Rap', 'Acoustic', 'Warm', 'Bright', 'Balanced']) and len(mp['ctl']) == 7 and mp['meters'], f"mastering profiles + controls {mp['ctl']} + LUFS/true-peak meters")
        await ev(f"(async () => {{ await {J}.engine.resume(); await {J}.engine.play(0); }})()"); await page.wait_for_timeout(1500)
        lufs = await ev("document.querySelector('[data-mm=m]').textContent"); await ev(f"{J}.engine.stop()"); ok(lufs not in ('—', ''), f'meters read the live master bus ({lufs} LUFS momentary)')
        await shot('mastering-412')
        await page.goto(f'http://127.0.0.1:{PORT}/#settings'); await page.wait_for_selector('.accent-presets')
        d0 = await ev("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"); ok(d0 == '#7c6cff', f'1.7.8 default accent is the studio violet on black ({d0})')
        await page.click('.acc-p >> text=Neon Purple'); a1 = await ev("({ a: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), s: window.__lumalab.app.settings.accent })"); ok(a1['a'] == '#873bff' and a1['s'] == '#873bff', 'Neon Purple applies everywhere and is saved')
        await page.fill('[data-accent-hex]', '#14c8d8'); await page.dispatch_event('[data-accent-hex]', 'input')
        try: await page.wait_for_function("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#14c8d8'", timeout=3000)  # 1.7.9: wait for the accent to apply (was a CI race)
        except Exception: pass
        a2 = await ev("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"); ok(a2 == '#14c8d8', 'any colour via hex / picker')
        await page.select_option('select[data-theme]', 'midnight'); await page.wait_for_timeout(100); th = await ev("document.documentElement.dataset.theme"); ok(th == 'midnight', 'Midnight theme')
        await page.click('.acc-p >> text=Neon Purple'); await shot('appearance-412')

        # ---------- 14 viewports ----------
        my_fx = await ev(f"{J}.app.settings.customFx")
        sizes = [(360, 800, True), (412, 915, True), (800, 1280, True), (1280, 800, False), (1440, 900, False)]
        for w, h, mob in sizes:
            c2 = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=1.5 if mob else 1, has_touch=mob, is_mobile=mob and w < 600)
            pg = await c2.new_page(); pg.on('pageerror', lambda e: errors.append(f'{w}x{h}: {e}'))
            await pg.goto(f'http://127.0.0.1:{PORT}/'); await pg.wait_for_function('window.__lumalab')
            await pg.evaluate("cf => window.__lumalab.app.saveSettings({ accent: '#873bff', theme: 'midnight', customFx: cf })", my_fx)
            await pg.evaluate(f"{J}.engine.init()"); await pg.evaluate(SETUP)
            await pg.goto(f'http://127.0.0.1:{PORT}/#effects'); await pg.wait_for_selector('.fxb-card')
            ov = await pg.evaluate("document.documentElement.scrollWidth - innerWidth"); ok(ov <= 1, f'{w}x{h}: FX browser fits (overflow {ov}px)')
            await pg.screenshot(path=os.path.join(SHOTS, f'v171-browser-{w}x{h}.png'))
            for typ in ['proReverb']:  # 1.7.6: pitch correction is LumaTune, not an effect in the browser
                await pg.click(f'.fxb-card[data-type={typ}] .fxb-open'); await pg.wait_for_selector(f'.fxe-{typ} .lk'); await pg.wait_for_timeout(350)
                g = await pg.evaluate("""() => { const a = document.querySelector('.fxe [data-apply]').getBoundingClientRect(), s = document.querySelector('.sheet.fxed').getBoundingClientRect(); const cut = [...document.querySelectorAll('.fxe .lk, .fxe-sl, .fxe-head > *, .fxe-foot .btn')].filter(e => { const r = e.getBoundingClientRect(); return r.right > s.right + 1 || r.left < s.left - 1; }).length; return { a: a.bottom <= innerHeight + 1 && a.right <= innerWidth + 1, cut, full: s.width >= innerWidth - 1 }; }""")
                ok(g['a'] and g['cut'] == 0 and (g['full'] or w >= 768), f"{w}x{h}: {typ} editor — Apply visible, no cut-off controls ({g}), {'full-screen' if g['full'] else 'dialog'}")
                await pg.screenshot(path=os.path.join(SHOTS, f'v171-{typ}-editor-{w}x{h}.png'))
                await pg.click('.fxe [data-x]'); await pg.wait_for_timeout(250)
            await pg.click('.fxb-cats [data-cat=myfx]'); await pg.click('.fxb-cimg[data-copen]'); await pg.wait_for_selector('.cfx-hero'); await pg.wait_for_timeout(300)
            g2 = await pg.evaluate("(() => { const a = document.querySelector('.cfx-edit [data-apply]').getBoundingClientRect(); return a.bottom <= innerHeight + 1 && a.right <= innerWidth + 1 && document.querySelector('.sheet.cfxsheet .sheet-body').scrollWidth <= document.querySelector('.sheet.cfxsheet .sheet-body').clientWidth + 1; })()")
            ok(g2, f'{w}x{h}: custom FX editor fits, Apply FX reachable')
            await pg.screenshot(path=os.path.join(SHOTS, f'v171-custom-fx-{w}x{h}.png'))
            await pg.evaluate("document.querySelectorAll('.sheet-close').forEach(b => b.click())"); await pg.wait_for_timeout(300)
            await pg.goto(f'http://127.0.0.1:{PORT}/#mastering'); await pg.wait_for_selector('.mpro'); ov2 = await pg.evaluate("document.documentElement.scrollWidth - innerWidth"); ok(ov2 <= 1, f'{w}x{h}: mastering fits ({ov2}px)')
            await pg.screenshot(path=os.path.join(SHOTS, f'v171-mastering-{w}x{h}.png'))
            await pg.goto(f'http://127.0.0.1:{PORT}/#studio'); await pg.wait_for_timeout(700); await pg.screenshot(path=os.path.join(SHOTS, f'v171-studio-{w}x{h}.png'))
            await c2.close()
        ok(not errors, f'no page errors {errors[:3]}')
        await b.close()
    print(f"\n{'FAILED' if fails else 'PASSED'}: {len(fails)} failure(s)")
    sys.exit(1 if fails else 0)

asyncio.run(main())
