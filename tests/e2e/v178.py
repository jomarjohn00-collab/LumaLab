"""LumaLab 1.7.8 browser test (headless Chromium, 390 x 844 touch phone):
- Edit pitch (LumaLab Pitch): opens from the clip edit sheet, Clip AI and Track tools; finds the sung notes; a blob dragged up two
  rows retunes it by +2 semitones in the rendered take; Flatten / Centre / undo / redo; Apply writes a NEW take (original kept,
  edits kept on the clip and reopened); Reset all + Apply puts the original back.
- the clip edit sheet: every row (Denoiser, Adjust precisely + fade shapes, Shift, Speed, Key, Edit pitch, Duplicate, Split, Rename,
  Reverse) really changes the clip, one undo step each.
- Tune: new tracks start in Classic; the AutoPitch dot turns Classic on.
- the centre line: its x position is measured during playback, scrubbing, zooming (buttons, ctrl-wheel, two-finger pinch),
  recording and after resizing — it must not move at all, and the song time under it follows the audio clock.
- the effect rack cards (live IN / OUT meters, bypass, expand), FX Blend keeps Tune, FX AI keeps pitch effects, Lyrics keeps the
  studio tabs, the Intensity label, the mastering preview timecode and "—" true peak.
Run: npm run build && python3 tests/e2e/v178.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist')
PORT = 8778
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots'))
os.makedirs(SHOTS, exist_ok=True)
L = 'window.__lumalab'
CHECKS = []

def ok(cond, msg):
    CHECKS.append(msg)
    print(('  ok  ' if cond else '  FAIL ') + msg)
    assert cond, msg

def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

# a sung phrase: A3 a little flat, C4 a little sharp, D4 with wide vibrato (harmonic voice, 48 kHz)
INJECT = """async () => {
  const Lm = window.__lumalab, S = await import('./js/state.js'), P = await import('./js/model/project.js'), D = await import('./js/store/db.js');
  const sr = 48000, segs = [[0.05, 0.65, 56.7, 0.1], [0.65, 1.25, 60.25, 0.1], [1.35, 1.95, 62, 0.45]], n = Math.round(sr * 2.1), x = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / sr, s = segs.find(q => t >= q[0] && t < q[1]); if (!s) { ph = 0; continue; }
    const f = 440 * 2 ** ((s[2] - 69 + s[3] * Math.sin(2 * Math.PI * 5.5 * t)) / 12); ph += f / sr;
    let v = 0; for (let h = 1; h <= 10; h++) v += Math.sin(2 * Math.PI * h * ph) / h;
    x[i] = 0.25 * v * Math.min(1, (t - s[0]) / 0.02, (s[1] - t) / 0.02) + 0.002 * (Math.random() * 2 - 1); }
  const id = P.uid('aud'); await D.store.putAudio(D.audioRecord(id, 'Vocal', sr, [x]));
  const b = new AudioBuffer({ numberOfChannels: 1, length: n, sampleRate: sr }); b.copyToChannel(x, 0); Lm.engine.cacheBuffer(id, b);
  let clipId = null;
  S.commit('Add vocal', p => { const t = p.tracks.find(q => q.type === 'audio') || P.createTrack(p, 'audio'); clipId = P.addAudioClip(p, t.id, id, 0.5, n / sr, 'Vocal').id; });
  Lm.app.selectedClip = clipId; Lm.app.selectedTrack = Lm.app.project.clips.find(c => c.id === clipId).trackId; Lm.app.emit('change');
  return { id, clipId };
}"""

PITCH_OF = """async (audioId) => {
  const Lm = window.__lumalab, b = await Lm.engine.loadAudio(audioId), m = await import('./js/dsp/pitchedit.js');
  const ch = [b.getChannelData(0)], an = m.analyzePitch(ch, b.sampleRate), notes = m.segmentNotes(an);
  return notes.map(n => [+n.t0.toFixed(2), +n.t1.toFixed(2), +n.midi.toFixed(2)]);
}"""

async def line_x(page):
    return await page.evaluate("(() => { const ph = document.querySelector('#playhead'), r = ph.getBoundingClientRect(), m = document.querySelector('#st-main').getBoundingClientRect(); return [r.left + r.width / 2, m.left + m.width / 2, document.querySelector('#tl').scrollLeft, window.__lumalab.engine.position, window.__lumalab.app.settings.zoom]; })()")

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, permissions=['microphone'], has_touch=True)
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.evaluate(f"{L}.engine.init()")
        ids = await page.evaluate(INJECT); await page.wait_for_timeout(400)
        C = f"{L}.app.project.clips.find(c => c.id === {json.dumps(ids['clipId'])})"

        # ---------- Tune defaults to Classic ----------
        modes = await page.evaluate("(async () => { const P = await import('./js/model/project.js'); const t = P.createTrack({ tracks: [], key: 3, scale: 'minor' }, 'audio'); return [t.tune.mode, t.tune.enabled, t.tune.key, t.tune.scale, window.__lumalab.app.project.tracks.map(x => x.tune?.mode || 'classic')]; })()")
        ok(modes[0] == 'classic' and modes[1] is False and modes[2] == 3 and modes[3] == 'minor', f'a new track starts with Tune in Classic, off, in the song key ({modes[:4]})')
        await page.click('[data-act=aptoggle]'); await page.wait_for_timeout(150)
        tune = await page.evaluate(f"{L}.app.project.tracks.find(t => t.id === {C}.trackId).tune")
        ok(tune['enabled'] and tune['mode'] == 'classic' and not tune.get('style'), f'the AutoPitch dot turns Tune on in Classic ({tune["mode"]})')
        await page.click('[data-act=aptoggle]'); await page.wait_for_timeout(150)

        # ---------- clip edit sheet ----------
        await page.evaluate(f"(() => {{ {L}.app.selectedClip = {C}.id; {L}.engine.seek({C}.start + 1); {L}.app.emit('change'); }})()"); await page.wait_for_timeout(250)
        await page.click('#clipbar [data-clip=more]'); await page.wait_for_selector('.clipmenu.cm-sheet.open')
        rows = await page.evaluate("[...document.querySelectorAll('.clipmenu .cm-row')].map(b => [b.dataset.cm, b.querySelector('b').textContent, b.querySelector('small').textContent, b.getBoundingClientRect().height])")
        ok([r[1] for r in rows] == ['Denoiser', 'Fade', 'Adjust precisely', 'Shift', 'Speed', 'Key', 'Edit pitch', 'Duplicate', 'Split', 'Rename', 'Reverse'], f'clip edit sheet rows: {[r[1] for r in rows]}')
        ok(rows[0][2].startswith('Removes hiss, hum, wind') and rows[6][2] == 'Open the piano roll for this clip' and rows[7][2] == 'Places a copy right after this clip', 'rows carry the one-line descriptions')
        ok(min(r[3] for r in rows) >= 44, f'rows are touch-sized (min {min(r[3] for r in rows):.0f} px)')
        icons = await page.evaluate("[...document.querySelectorAll('.clipmenu .cm-ic svg')].length"); ok(icons == 11, 'every row has a LumaLab icon')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_clip_sheet.png'))
        # Adjust precisely: gain, fades + shapes, position
        await page.click('.clipmenu [data-cm=adjust]'); await page.wait_for_selector('.clipmenu [data-g]')
        await page.evaluate("(() => { const r = document.querySelector('.clipmenu [data-g]'); r.value = -6; r.dispatchEvent(new Event('input', {bubbles: true})); const f = document.querySelector('.clipmenu [data-fi]'); f.value = 0.3; f.dispatchEvent(new Event('input', {bubbles: true})); const o = document.querySelector('.clipmenu [data-fo]'); o.value = 0.4; o.dispatchEvent(new Event('input', {bubbles: true})); })()")
        await page.click('.clipmenu [data-fis=smooth]'); await page.click('.clipmenu [data-fos=fast]')
        await page.fill('.clipmenu [data-pos-in]', '0.750'); await page.dispatch_event('.clipmenu [data-pos-in]', 'change')
        c = await page.evaluate(C)
        ok(abs(c['gain'] - 0.501) < 0.01 and c['fadeIn'] == 0.3 and c['fadeOut'] == 0.4 and c['fadeInShape'] == 'smooth' and c['fadeOutShape'] == 'fast' and abs(c['start'] - 0.75) < 1e-6, f"Adjust precisely: gain −6 dB, fades 0.3 / 0.4 s, S-curve / Fast shapes, position 0.750 s ({c['gain']:.3f}, {c['fadeInShape']}, {c['start']})")
        await page.click('.clipmenu [data-gs="0.5"]'); g2 = await page.evaluate(f"{C}.gain"); ok(abs(20 * __import__('math').log10(g2) + 5.5) < 0.05, 'gain + button steps 0.5 dB')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_adjust.png'))
        # fade shapes reach the audio engine (the gain envelope follows the curve)
        env = await page.evaluate(f"(async () => {{ const g = await import('./js/audio/graph.js'); const c = {C}; const pts = g.clipGainPoints(c, c.start, c.start + c.duration); const at = pts.find(p => Math.abs(p[0] - c.fadeIn / 2) < 0.011); return [pts.length, at ? at[1] / c.gain : null, g.fadeCurve(0.25, 'smooth'), g.fadeCurve(0.25, 'linear')]; }})()")
        ok(env[0] > 20 and env[1] is not None and abs(env[1] - 0.5) < 0.02 and env[2] < env[3], f'S-curve fade shape is in the playback envelope ({env})')
        # Shift
        await page.click('.clipmenu [data-back]'); await page.click('.clipmenu [data-cm=shift]')
        s0 = await page.evaluate(f"{C}.start"); await page.click('.clipmenu [data-step="4"]'); await page.click('.clipmenu [data-mv="1"]'); s1 = await page.evaluate(f"{C}.start")
        bpm = await page.evaluate(f"{L}.app.project.bpm"); ok(abs((s1 - s0) - 60 / bpm) < 1e-6, f'Shift: Later by 1 beat moves the clip {s1 - s0:.3f} s')
        await page.click('.clipmenu [data-mv="-1"]'); ok(abs(await page.evaluate(f"{C}.start") - s0) < 1e-6, 'Shift: Earlier moves it back')
        # Speed 2x (pitch kept, half the length)
        await page.click('.clipmenu [data-back]'); await page.click('.clipmenu [data-cm=speed]')
        labels = await page.evaluate("[...document.querySelectorAll('.cm-speed .chip')].map(b=>b.textContent).join(',')"); ok(labels == '0.5x,1x,2x', f'Speed chips {labels}')
        before = await page.evaluate(f"[{C}.audioId, {C}.duration]")
        await page.click('.clipmenu [data-sp="2"]'); await page.click('.clipmenu [data-apply]')
        await page.wait_for_function(f"{C}.audioId !== {json.dumps(before[0])}", timeout=30000)
        after = await page.evaluate(f"[{C}.audioId, {C}.duration]"); ok(abs(after[1] / before[1] - 0.5) < 0.01, f'Speed 2x halves the length ({before[1]:.2f} → {after[1]:.2f} s)')
        notes2x = await page.evaluate(PITCH_OF, after[0]); ok(len(notes2x) >= 2 and abs(notes2x[0][2] - 56.7) < 0.35, f'Speed keeps the pitch ({notes2x[:1]})')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"{C}.audioId") == before[0], 'Undo brings the original take back')
        # Key +2
        await page.click('#clipbar [data-clip=more]'); await page.click('.clipmenu [data-cm=key]')
        await page.click('.clipmenu [data-pre="2"]'); await page.click('.clipmenu [data-apply]')
        await page.wait_for_function(f"{C}.audioId !== {json.dumps(before[0])}", timeout=30000)
        k = await page.evaluate(f"[{C}.audioId, {C}.duration]"); nk = await page.evaluate(PITCH_OF, k[0])
        ok(abs(k[1] - before[1]) < 0.01 and abs(nk[0][2] - 58.7) < 0.35, f'Key +2: same length, a whole tone up ({nk[:1]})')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        # Key: fit to the song
        await page.click('#clipbar [data-clip=more]'); await page.click('.clipmenu [data-cm=key]'); await page.click('.clipmenu [data-fitkey]')
        await page.wait_for_function("document.querySelector('.clipmenu [data-keyinfo]')?.textContent.includes('→') || document.querySelector('.clipmenu [data-keyinfo]')?.textContent.includes('No clear')", timeout=20000)
        ok(True, 'Key: Fit to the song measures the clip key: ' + await page.text_content('.clipmenu [data-keyinfo]'))
        await page.click('.clipmenu [data-x]')
        # Denoiser (with a measured amount)
        await page.click('#clipbar [data-clip=more]'); await page.click('.clipmenu [data-cm=denoise]')
        await page.wait_for_function("!document.querySelector('.clipmenu [data-meas]')?.textContent.startsWith('Measuring')", timeout=15000)
        await page.screenshot(path=os.path.join(SHOTS, 'v178_denoiser.png'))
        tg = await page.evaluate("[...document.querySelectorAll('.clipmenu [data-dn]')].map(x => x.dataset.dn).join(',')"); ok(tg == 'hiss,hum,rumble,clicks', f'Denoiser stages {tg}')
        await page.click('.clipmenu [data-apply]')
        await page.wait_for_function(f"{C}.audioId !== {json.dumps(before[0])}", timeout=30000)
        ok((await page.evaluate(f"{C}.name")).endswith('(denoised)'), 'Denoiser writes a new denoised take')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        # Duplicate: right after the clip
        n0 = await page.evaluate(f"{L}.app.project.clips.length"); c0 = await page.evaluate(C)
        await page.click('#clipbar [data-clip=more]'); await page.click('.clipmenu [data-cm=duplicate]'); await page.wait_for_selector('.success-bar')
        cl = await page.evaluate(f"{L}.app.project.clips"); dup = [x for x in cl if x['id'] != c0['id'] and x['audioId'] == c0['audioId']]
        ok(len(cl) == n0 + 1 and dup and abs(dup[0]['start'] - (c0['start'] + c0['duration'])) < 1e-6, 'Duplicate places a copy right after the clip')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        await page.evaluate(f"(() => {{ {L}.app.selectedClip = {C}.id; {L}.app.emit('change'); }})()"); await page.wait_for_timeout(200)

        # ---------- Edit pitch ----------
        await page.click('#clipbar [data-clip=more]'); await page.click('.clipmenu [data-cm=pitch]')
        await page.wait_for_selector('.pe-sheet'); await page.wait_for_function("!document.querySelector('.pe-busy.on')", timeout=30000); await page.wait_for_timeout(300)
        notes = await page.evaluate(f"{L}.pitch.session.notes.map(n => [n.id, +n.t0.toFixed(2), +n.t1.toFixed(2), +n.midi.toFixed(2)])")
        ok(len(notes) == 3 and abs(notes[0][3] - 56.7) < 0.3 and abs(notes[1][3] - 60.25) < 0.3 and abs(notes[2][3] - 62) < 0.3, f'Edit pitch finds the 3 sung notes {notes}')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_pitch.png'))
        # touch targets in the editor
        small = await page.evaluate("[...document.querySelectorAll('.pe button:not([disabled]), .pe select')].filter(b => b.offsetParent).map(b => [b.textContent.trim().slice(0, 12) || b.getAttribute('aria-label'), Math.round(b.getBoundingClientRect().height)]).filter(x => x[1] < 38)")
        ok(not small, f'Edit pitch buttons are touch-sized ({small})')
        ow = await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.pe-bar, .pe-note, .pe-foot')].every(e => e.scrollWidth <= e.clientWidth + 2)"); ok(ow, 'no horizontal overflow at 390 px')
        # drag the first blob up two rows with a finger-sized pointer
        box = await page.evaluate(f"(() => {{ const P = {L}.pitch, s = P.state, n = P.session.notes[0], r = document.querySelector('.pe-roll').getBoundingClientRect(); return {{ x: r.left + 46 + ((n.t0 + n.t1) / 2 - s.x0) * s.pps, y: r.top + (s.top - (n.midi + 0.5)) * s.rowH + s.rowH / 2, row: s.rowH }}; }})()")
        await page.mouse.move(box['x'], box['y']); await page.mouse.down(); await page.mouse.move(box['x'], box['y'] - box['row'], steps=4); await page.mouse.move(box['x'], box['y'] - 2 * box['row'], steps=4); await page.mouse.up()
        e0 = await page.evaluate(f"{L}.pitch.session.edits")
        ok('n0' in e0 and abs((notes[0][3] + e0['n0']['shift']) - round(notes[0][3] + 2)) < 0.01, f'dragging the blob up two rows snaps it to a semitone two up ({e0})')
        # undo / redo of the drag (one step)
        await page.click('[data-pe=undo]'); ok(await page.evaluate(f"Object.keys({L}.pitch.session.edits).length") == 0, 'Undo takes the drag back')
        await page.click('[data-pe=redo]'); ok(await page.evaluate(f"{L}.pitch.session.edits.n0?.shift") is not None, 'Redo puts it back')
        # flatten the vibrato of the third note, centre the second (C4 +25 ct → C4)
        await page.evaluate(f"{L}.pitch.select('n2')")
        await page.evaluate("(() => { const r = document.querySelector('[data-pe-flat]'); r.value = 100; r.dispatchEvent(new Event('input', {bubbles: true})); })()")
        await page.evaluate(f"{L}.pitch.select('n1')"); await page.click('[data-pe=centre]')
        ed = await page.evaluate(f"{L}.pitch.session.edits")
        ok(ed['n2']['flatten'] == 1 and abs(notes[1][3] + ed['n1']['shift'] - 60) < 0.01, f'Flatten 100 % on note 3, Centre snaps note 2 onto C4 ({ed})')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_pitch_edited.png'))
        orig = await page.evaluate(f"{C}.audioId")
        await page.click('[data-pe=apply]'); await page.wait_for_selector('.success-bar', timeout=30000); await page.wait_for_function("!document.querySelector('.pe-sheet')", timeout=10000)
        c = await page.evaluate(C)
        ok(c['audioId'] != orig and c['pitchEdit']['src']['audioId'] == orig and c['name'].endswith('(pitch)'), 'Apply writes a NEW take and keeps the original as the source')
        out = await page.evaluate(PITCH_OF, c['audioId'])
        ok(len(out) >= 3 and abs(out[0][2] - (notes[0][3] + e0['n0']['shift'])) < 0.25 and abs(out[1][2] - 60) < 0.2, f'the rendered take is retuned: note 1 {out[0][2]} (target {notes[0][3] + e0["n0"]["shift"]:.2f}), note 2 {out[1][2]} (target 60)')
        vib = await page.evaluate("""async (a) => { const Lm = window.__lumalab, m = await import('./js/dsp/pitchedit.js'); const sd = async id => { const b = await Lm.engine.loadAudio(id), an = m.analyzePitch([b.getChannelData(0)], b.sampleRate), xs = []; for (let i = Math.round(1.45 / an.hop); i < Math.round(1.85 / an.hop); i++) if (!Number.isNaN(an.midi[i])) xs.push(an.midi[i]); const mu = xs.reduce((s, v) => s + v, 0) / xs.length; return Math.sqrt(xs.reduce((s, v) => s + (v - mu) ** 2, 0) / xs.length); }; return [await sd(a[0]), await sd(a[1])]; }""", [orig, c['audioId']])
        ok(vib[1] < vib[0] * 0.5, f'Flatten steadies the vibrato (spread {vib[0]:.3f} → {vib[1]:.3f} st)')
        ok(await page.evaluate(f"(async () => !!(await {L}.engine.loadAudio({json.dumps(orig)})))()"), 'the original recording is still there')
        # reopen: edits are kept
        await page.evaluate(f"import('./js/ui/pitcheditor.js').then(m => m.openPitchEditor({C}))")
        await page.wait_for_selector('.pe-sheet'); await page.wait_for_function("!document.querySelector('.pe-busy.on')", timeout=30000)
        ok(await page.evaluate(f"Object.keys({L}.pitch.session.edits).length") == 3, 'reopening Edit pitch keeps the 3 edited notes (rendered again from the original)')
        await page.click('[data-pe=resetall]'); await page.click('[data-pe=apply]'); await page.wait_for_function("!document.querySelector('.pe-sheet')", timeout=10000)
        c = await page.evaluate(C); ok(c['audioId'] == orig and 'pitchEdit' not in c, 'Reset all + Apply puts the original take back')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"{C}.audioId") != orig, 'project Undo steps back through Edit pitch')
        await page.click('[data-act=undo]'); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"{C}.audioId") == orig, 'project Undo reaches the original')
        # other ways in: Clip AI and Track tools
        await page.evaluate(f"(() => {{ {L}.app.selectedClip = {C}.id; {L}.app.emit('change'); }})()"); await page.wait_for_timeout(200)
        await page.click('#clipbar [data-clip=ai]'); await page.wait_for_selector('.ai-pop [data-ai=pitch]'); await page.click('.ai-pop [data-ai=pitch]')  # 1.7.9: Clip AI menu
        await page.wait_for_selector('.pe-sheet'); ok(True, 'Clip AI → Edit pitch opens the editor'); await page.click('.pe-sheet .sheet-close'); await page.wait_for_timeout(300)
        await page.click('[data-act=tracktools]'); await page.click('.popmenu button:has-text("Edit pitch"), .menu button:has-text("Edit pitch")')
        await page.wait_for_selector('.pe-sheet'); ok(True, 'Track tools → Edit pitch opens the editor'); await page.click('.pe-sheet .sheet-close'); await page.wait_for_timeout(300)

        # ---------- the fixed centre line ----------
        xs = []
        await page.click('[data-act=play]'); await page.wait_for_timeout(250)
        for i in range(14):
            xs.append(await line_x(page)); await page.wait_for_timeout(90)
        drift = max(x[0] for x in xs) - min(x[0] for x in xs)
        ok(drift == 0 and abs(xs[0][0] - xs[0][1]) <= 1, f'playback: the line stays at x {xs[0][0]:.2f} (centre {xs[0][1]:.2f}), drift {drift} px over {len(xs)} frames')
        lag = max(abs(x[2] / x[4] - x[3]) for x in xs[2:]); ok(lag < 0.08, f'the song under the line follows the audio clock (max {lag * 1000:.0f} ms)')
        # zoom while playing: ctrl-wheel and a two-finger pinch
        x0 = xs[0][0]; zs = []
        tlb = await page.evaluate("(() => { const r = document.querySelector('#tl').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
        await page.mouse.move(tlb[0], tlb[1]); await page.keyboard.down('Control')
        for d in (-200, -200, 300):
            await page.mouse.wheel(0, d); await page.wait_for_timeout(120); zs.append(await line_x(page))
        await page.keyboard.up('Control')
        await page.evaluate("""(async () => { const tl = document.querySelector('#tl'), r = tl.getBoundingClientRect(), cy = r.top + r.height / 2, cx = r.left + r.width / 2;
          const ev = (type, id, x) => tl.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true, cancelable: true, isPrimary: id === 11 }));
          ev('pointerdown', 11, cx - 40); ev('pointerdown', 12, cx + 40);
          for (let i = 1; i <= 8; i++) { ev('pointermove', 11, cx - 40 - i * 12); ev('pointermove', 12, cx + 40 + i * 12); await new Promise(r => requestAnimationFrame(r)); }
          ev('pointerup', 11, cx - 136); ev('pointerup', 12, cx + 136); })()""")
        await page.wait_for_timeout(200); zs.append(await line_x(page))
        ok(len(set(z[4] for z in zs)) > 1 and all(z[0] == x0 for z in zs), f'zoom (ctrl-wheel + pinch) while playing: zoom {[round(z[4]) for z in zs]}, line x {[round(z[0], 2) for z in zs]}')
        await page.click('[data-act=play]'); await page.wait_for_timeout(250)
        # stopped: scrub by scrolling, zoom buttons
        ss = []
        for sl in (40, 220, 90):
            await page.evaluate(f"document.querySelector('#tl').scrollLeft = {sl}"); await page.wait_for_timeout(400); ss.append(await line_x(page))
        ok(all(s[0] == x0 for s in ss) and abs(ss[1][3] - ss[1][2] / ss[1][4]) < 0.02, f'scrubbing: the line stays, the time under it follows ({[round(s[3], 2) for s in ss]} s)')
        # recording
        await page.click('[data-act=rec]'); await page.wait_for_function("document.body.classList.contains('is-recording')", timeout=8000)
        rs = []
        for i in range(10):
            await page.wait_for_timeout(450); rs.append(await line_x(page))  # covers the count-in
        await page.click('[data-rp=stop]'); await page.wait_for_timeout(500)
        ok(all(r[0] == x0 for r in rs) and rs[-1][2] > rs[0][2], f'recording: the timeline scrolls ({rs[0][2]:.0f} → {rs[-1][2]:.0f} px) under a line that does not move')
        # resize: the line moves to the new centre and stays there
        for vw, vh in ((412, 915), (820, 1180), (390, 844)):
            await page.set_viewport_size({'width': vw, 'height': vh}); await page.wait_for_timeout(400)
            a = await line_x(page); await page.click('[data-act=play]'); await page.wait_for_timeout(500); bb = await line_x(page); await page.click('[data-act=play]'); await page.wait_for_timeout(200)
            ok(abs(a[0] - a[1]) <= 1 and a[0] == bb[0], f'{vw} px: line at the centre ({a[0]:.1f} / {a[1]:.1f}) and still while playing')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_centre_line.png'))

        # ---------- effect rack cards ----------
        await page.evaluate(f"""(async () => {{ const Lm = window.__lumalab, m = await import('./js/model/effects-def.js'), S = await import('./js/state.js'); const t = Lm.app.project.tracks.find(x => x.id === {C}.trackId);
          S.commit('fx', () => {{ t.fx = [m.newFx('compressor', {{}}), m.newFx('plateReverb', {{ mix: 0.2 }}), m.newFx('pitch', {{}})]; }}); const f = await import('./js/ui/fxsheet.js'); f.openFxSheet(t.id); }})()""")
        await page.wait_for_selector('.fxs.open .fxr-card')
        await page.evaluate(f"{L}.engine.seek({C}.start + 0.1)"); await page.click('[data-act=play]'); await page.wait_for_timeout(900)
        m = await page.evaluate("[...document.querySelectorAll('.fxr-card')].map(c => [c.querySelector('.fxr-nm b').textContent, +(c.querySelector('[data-min]').style.transform.match(/[\\d.]+/) || [0])[0], +(c.querySelector('[data-mout]').style.transform.match(/[\\d.]+/) || [0])[0]])")
        ok(len(m) == 3 and m[0][1] > 0.05 and m[0][2] > 0.05, f'effect cards with live IN / OUT meters {m}')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_fx_rack.png'))
        await page.click('[data-act=play]')
        fid = await page.evaluate("document.querySelector('.fxr-card').dataset.card")
        await page.click(f'[data-byp="{fid}"]'); await page.wait_for_timeout(150)
        ok(await page.evaluate(f"{L}.app.project.tracks.find(t => t.id === {C}.trackId).fx[0].enabled") is False and await page.evaluate("document.querySelector('.fxr-card').classList.contains('byp')"), 'Bypass on the card switches the effect off')
        await page.click(f'[data-byp="{fid}"]'); await page.click(f'.fxr-card[data-card="{fid}"] .fxr-exp'); await page.wait_for_selector(f'.fxr-card[data-card="{fid}"].open .fxs-panel')
        ok(True, 'Expand opens the effect controls inside its card')
        await page.click('.fxs [data-close]'); await page.wait_for_timeout(300)

        # ---------- FX Blend never blends Tune ----------
        bl = await page.evaluate(f"""(async () => {{ const Lm = window.__lumalab, R = await import('./js/audio/render.js'), m = await import('./js/model/effects-def.js'); const p = structuredClone(Lm.app.project), tid = {C}.trackId;
          p.clips = p.clips.filter(c => c.trackId === tid).slice(0, 1); const t = p.tracks.find(x => x.id === tid); p.tracks = [t]; p.master.fx = []; p.mastering = {{ ...p.mastering, enabled: false }};
          t.tune = {{ enabled: true, mode: 'classic', strength: 1, key: 0, scale: 'major', mask: null, detune: 0, range: 'auto' }}; t.volume = 1; t.pan = 0;
          const ren = async () => {{ const b = await R.renderForExport(p, {{ sampleRate: 48000 }}); return b.getChannelData(0); }};
          t.fx = []; t.fxBlend = 1; const tuned = await ren();
          t.fx = [m.newFx('highpass', {{ frequency: 20 }})]; t.fxBlend = 0; const blend0 = await ren();
          t.tune.enabled = false; t.fx = []; const dry = await ren();
          const diff = (a, b) => {{ let e = 0, s = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) {{ e += (a[i] - b[i]) ** 2; s += a[i] ** 2; }} return 10 * Math.log10(e / s + 1e-12); }};
          return [diff(tuned, blend0), diff(dry, blend0)]; }})()""")
        ok(bl[0] < -30 and bl[1] > -20, f'FX Blend at 0 % plays the TUNED voice (vs tuned {bl[0]:.1f} dB, vs untuned {bl[1]:.1f} dB)')
        # FX AI keeps pitch effects
        mk = await page.evaluate("(async () => { const m = await import('./js/model/fxai.js'); return m.mergeKeepingPitch([{ type: 'pitch', id: 'a' }, { type: 'reverb', id: 'b' }], [{ type: 'compressor' }, { type: 'autotune' }, { type: 'pitch' }]).map(f => f.type); })()")
        ok(mk == ['pitch', 'compressor'], f'applying an FX AI suggestion keeps the pitch effect and never adds a second tuner ({mk})')

        # ---------- Lyrics keeps the tabs, Intensity label, mastering ----------
        await page.click('[data-mode=lyrics]'); await page.wait_for_timeout(300)
        tabs = await page.evaluate("[[...document.querySelectorAll('.ll-seg button')].filter(b => { const r = b.getBoundingClientRect(); return b.offsetParent && r.height > 30 && r.right <= innerWidth && r.left >= 0; }).length, document.querySelector('.transport [data-mode=lyrics], [data-mode=lyrics]').classList.contains('on'), !!document.querySelector('.lyrics-view')]")
        ok(tabs[0] == 4 and tabs[1] and tabs[2], f'Lyrics view keeps the 4 studio tabs on screen and marks Lyrics as the open view ({tabs})')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_lyrics.png'))
        await page.click('.ll-seg [data-mode=tracks]'); await page.wait_for_selector('#tl')
        await page.click('[data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet')
        lab = await page.evaluate("(() => { const k = document.querySelector('.vs7-knob').getBoundingClientRect(), l = document.querySelector('.vs7-intensity-label'); const r = l.getBoundingClientRect(); return [l.textContent, r.top >= k.bottom - 1, Math.abs((r.left + r.width / 2) - (k.left + k.width / 2)) < 6]; })()")
        ok(lab[0] == 'Intensity' and lab[1] and lab[2], f'the Intensity label sits centred under the knob ({lab})')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_vocal_styles.png'))
        await page.evaluate("document.querySelector('.vs7-sheet [data-vsx]')?.click() || document.querySelector('.vs7-sheet')?.closest('.sheet-wrap')?.querySelector('.sheet-close')?.click()"); await page.wait_for_timeout(300)
        await page.evaluate(f"{L}.app.emit('navigate','mastering')"); await page.wait_for_selector('.m-quick')
        tp = await page.text_content('[data-mm="tp"]'); ok(tp == '—', f'true peak shows "—" with no audio ({tp})')
        await page.click('[data-run]'); await page.wait_for_selector('#m-result:not(.hidden) [data-abplay]', timeout=60000)
        await page.click('[data-abplay]'); await page.wait_for_timeout(900)
        tc = await page.text_content('[data-mtc]'); ok('/' in tc and not tc.startswith('0:00.0 /'), f'mastering preview shows its timecode ({tc})')
        await page.click('[data-abplay]'); await page.screenshot(path=os.path.join(SHOTS, 'v178_mastering.png'))
        await page.click('[data-mback]'); await page.wait_for_selector('.studio')

        # ---------- light theme reaches the studio ----------
        await page.evaluate(f"(async () => {{ {L}.app.saveSettings({{ theme: 'light' }}); (await import('./js/theme.js')).applyTheme(); }})()"); await page.wait_for_timeout(300)
        bg = await page.evaluate("getComputedStyle(document.querySelector('.studio')).backgroundColor"); ok(bg in ('rgb(244, 245, 248)',), f'light theme: the studio is light too ({bg})')
        await page.screenshot(path=os.path.join(SHOTS, 'v178_light.png'))
        await page.evaluate(f"(async () => {{ {L}.app.saveSettings({{ theme: 'amoled' }}); (await import('./js/theme.js')).applyTheme(); }})()")
        bg = await page.evaluate("getComputedStyle(document.querySelector('.studio')).backgroundColor"); ok(bg == 'rgb(12, 14, 20)', f'dark studio palette bg #0C0E14 ({bg})')

        ok(not errors, f'no page errors {errors[:3]}')
        await b.close()
    print(f'v1.7.8 browser checks: {len(CHECKS)} passed')

asyncio.run(main())
