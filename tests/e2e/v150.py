"""v1.5.0 browser checks (headless Chromium):
- MP4 video import through the studio's "+♪" button: the picker accepts audio AND video, an "Importing…" card with progress,
  the video's audio lands on a NEW track at the playhead as a playable clip with a waveform (+Fx / AutoPitch work on it)
- MOV + WebM video, drag-and-drop of an MP4 onto the timeline, the <video>-element fallback, clear error for a video with no audio
- fixed centre playhead while playing, library tabs/search/archive, Viewer read-only, social screens in Local mode, solid UI
Needs ffmpeg to make the test videos. Run: npm run build && python3 tests/e2e/v150.py"""
import asyncio, http.server, threading, functools, sys, os, subprocess, tempfile, base64
from playwright.async_api import async_playwright
import sys as _sys, os as _os; _sys.path.insert(0, _os.path.dirname(__file__)); from ui172 import strip, session, close_session, fx_rack, track_menu, nav  # 1.7.2 studio layout
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8769
J = 'window.__lumalab'
def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()

def make_media(d):
    v = ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15']
    a = lambda r: ['-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate={r}']
    def ff(name, args):
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *args, os.path.join(d, name)], check=True)
        return os.path.join(d, name)
    venc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'] if b'libx264' in subprocess.run(['ffmpeg', '-v', 'error', '-encoders'], capture_output=True).stdout else ['-c:v', 'mpeg4']
    return {
        'mp4': ff('Lyrics Video.mp4', [*v, *a(44100), '-t', '3', *venc, '-c:a', 'aac', '-b:a', '96k']),
        'mov': ff('clip.mov', [*v, *a(48000), '-t', '2', '-ac', '2', *venc, '-c:a', 'aac']),
        'webm': ff('clip.webm', [*v, *a(48000), '-t', '2', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus']),
        'silent': ff('no-audio.mp4', [*v, '-t', '2', *venc]),
    }

async def main():
    threading.Thread(target=serve, daemon=True).start(); errors = []
    tmp = tempfile.mkdtemp(); media = make_media(tmp)
    def ok(c, m): print(('✓ ' if c else '✗ ') + m, flush=True); assert c, m
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        page = await b.new_page(viewport={'width': 412, 'height': 860})
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        # ---- solid identity
        st = await page.evaluate("""(() => { const c = document.querySelector('.qa'); const s = getComputedStyle(c); return [getComputedStyle(document.body).backgroundColor, s.backgroundColor, s.borderTopColor, s.backdropFilter || s.webkitBackdropFilter || 'none'] })()""")
        ok(st[0] == 'rgb(12, 14, 20)' and st[1] == 'rgb(22, 26, 35)' and st[2] == 'rgb(38, 44, 58)' and st[3] in ('none', ''), f'1.7.8 studio palette: #0C0E14 UI, #161A23 panels, #262C3A borders, no blur {st}')
        # ---- studio "+♪" import of an MP4 (Android picker must offer audio AND video)
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        tracks0 = await page.evaluate(f'{J}.app.project.tracks.length')
        await page.evaluate(f'{J}.engine.seek(1.5)')
        async with page.expect_file_chooser() as fc_info: await page.click('.st-tools [data-act=import]')
        fc = await fc_info.value
        acc = await fc.element.get_attribute('accept')
        ok(acc.startswith('audio/*,video/*') and 'video/mp4' in acc and 'video/quicktime' in acc and fc.is_multiple(), f'picker accepts audio + video ({acc[:60]}…)')
        await fc.set_files(media['mp4'])
        await page.wait_for_selector('.import-card')
        await page.wait_for_selector('.import-card.done, .import-card.failed', timeout=30000)
        card = await page.inner_text('.import-card'); print('  card:', card.replace('\n', ' | '))
        ok('Audio imported from video' in card and '0:03' in card and 'KB' in card, 'import result shows name, duration and size')
        pr = await page.evaluate(f"(() => {{ const p = {J}.app.project, t = p.tracks[p.tracks.length - 1], c = p.clips.find(c => c.trackId === t.id); return {{ n: p.tracks.length, name: t.name, type: t.type, start: c.start, dur: c.duration, src: c.source, aid: c.audioId }} }})()")
        ok(pr['n'] == tracks0 + 1 and pr['type'] == 'audio' and pr['name'] == 'Lyrics Video', f'new audio track named after the video {pr["name"]}')
        ok(abs(pr['start'] - 1.5) < 0.01 and abs(pr['dur'] - 3) < 0.15 and pr['src']['kind'] == 'video', f'clip at the playhead (start {pr["start"]}, {pr["dur"]:.2f}s)')
        stored = await page.evaluate(f"{J}.store.getAudio('{pr['aid']}').then(r => [r.sampleRate, r.channels.length, new Float32Array(r.channels[0]).reduce((m, x) => Math.max(m, Math.abs(x)), 0)])")
        ok(stored[2] > 0.1, f'decoded audio stored (rate {stored[0]}, peak {stored[2]:.2f})')
        await page.wait_for_timeout(400)
        painted = await page.evaluate(f"""(() => {{ const cv = document.querySelector('.clip[data-clip-id="' + {J}.app.project.clips.at(-1).id + '"] canvas'); const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }})()""")
        ok(painted > 50, f'waveform drawn ({painted} px)')
        method = await page.evaluate("""(async () => { const r = await fetch('data:video/mp4;base64,""" + base64.b64encode(open(media['mp4'], 'rb').read()).decode() + """'); const f = new File([await r.blob()], 'x.mp4', { type: 'video/mp4' }); const { decodeMediaFile } = await import('./js/audio/media-import.js'); const x = await decodeMediaFile(f, window.__lumalab.engine.ctx, { deviceMemory: 1 }); return [x.method, x.codec, +x.buffer.duration.toFixed(2)]; })()""")
        ok(method[0] == 'demux' and method[1] == 'AAC', f'MP4 audio read by extracting only the audio track (low-memory path) {method}')
        # +Fx / AutoPitch on the imported track, then play it
        await page.click('.st-tools [data-act=autopitch]'); await page.wait_for_selector('.vs7-sheet'); await page.click('.vs7-sheet [data-vsset]'); await page.wait_for_selector('.tune-sheet')  # 1.7.7 Vocal Styles → LumaTune
        ok(not await page.evaluate(f"!!{J}.app.project.tracks.at(-1).tune?.enabled"), '1.7.6/1.7.7: opening Vocal Styles / Tune does not switch it on by itself')
        await page.click('.tune-sheet [data-ton]'); await page.wait_for_timeout(100)
        ok(await page.evaluate(f"!!{J}.app.project.tracks.at(-1).tune?.enabled && !{J}.app.project.tracks.at(-1).fx.some(f => f.type === 'autotune')"), 'Tune works on the imported track (and is not an effect)')
        await page.click('.tune-sheet .sheet-close'); await page.wait_for_timeout(250); await page.evaluate("document.querySelector('.vs7-sheet [data-vsx]')?.click()"); await page.wait_for_timeout(250)
        await page.evaluate(f'{J}.engine.seek(1.5)'); await page.click('[data-act=play]'); await page.wait_for_timeout(1200)
        pos = await page.evaluate(f'{J}.engine.position'); await page.click('[data-act=play]')
        ok(pos > 2.2, f'imported clip plays (position {pos:.2f}s)')
        # ---- MOV + WebM through the same path (also the add-row button)
        for key in ('mov', 'webm'):
            n0 = await page.evaluate(f'{J}.app.project.tracks.length')
            async with page.expect_file_chooser() as fc_info: await page.click('.st-tools [data-act=import]')
            await (await fc_info.value).set_files(media[key])
            await page.wait_for_function(f'{J}.app.project.tracks.length > {n0} || !!document.querySelector(".import-card.failed")', timeout=30000)
            ok(await page.evaluate(f'{J}.app.project.tracks.length') == n0 + 1, f'{key.upper()} video audio imported on a new track')
        # ---- a video with no audio: clear error, nothing added
        n0 = await page.evaluate(f'{J}.app.project.tracks.length')
        async with page.expect_file_chooser() as fc_info: await page.click('.st-tools [data-act=import]')
        await (await fc_info.value).set_files(media['silent'])
        await page.wait_for_selector('.import-card.failed', timeout=30000)
        t = await page.inner_text('.import-card'); ok('no audio track' in t and await page.evaluate(f'{J}.app.project.tracks.length') == n0, f'no-audio video → clear error ({t.splitlines()[-2] if len(t.splitlines()) > 1 else t})')
        # ---- the <video> element fallback (real-time capture) works in this browser
        fb = await page.evaluate("""(async () => { const r = await fetch('data:video/webm;base64,""" + base64.b64encode(open(media['webm'], 'rb').read()).decode() + """'); const f = new File([await r.blob()], 'f.webm', { type: 'video/webm' }); const { captureWithMediaElement } = await import('./js/audio/media-import.js'); const x = await captureWithMediaElement(f, window.__lumalab.engine.ctx); let pk = 0; const d = x.buffer.getChannelData(0); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); return [+x.buffer.duration.toFixed(2), +pk.toFixed(2)]; })()""")
        ok(abs(fb[0] - 2) < 0.3 and fb[1] > 0.1, f'<video> fallback captured the audio {fb}')
        # ---- drag & drop an MP4 onto the timeline
        n0 = await page.evaluate(f'{J}.app.project.tracks.length')
        await page.evaluate("""(async () => { const r = await fetch('data:video/mp4;base64,""" + base64.b64encode(open(media['mp4'], 'rb').read()).decode() + """'); const f = new File([await r.blob()], 'dropped.mp4', { type: 'video/mp4' }); const dt = new DataTransfer(); dt.items.add(f); const m = document.querySelector('#st-main'); m.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); m.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 300, clientY: 200 })); })()""")
        await page.wait_for_function(f'{J}.app.project.tracks.length > {n0}', timeout=30000)
        ok(await page.evaluate(f"{J}.app.project.tracks.at(-1).name") == 'dropped', 'MP4 dropped on the timeline imports its audio')
        # ---- fixed centre playhead: content scrolls under a playhead that stays in the middle
        await page.evaluate(f"{J}.app.saveSettings({{ zoom: 300 }})"); await page.evaluate(f"{J}.app.emit('change')")
        await page.evaluate(f'{J}.engine.seek(0)'); await page.click('[data-act=play]'); await page.wait_for_timeout(2500)
        geo = await page.evaluate("""(() => { const tl = document.querySelector('#tl'), ph = document.querySelector('#playhead'), hw = parseFloat(getComputedStyle(tl.firstElementChild).getPropertyValue('--hw')); const r = tl.getBoundingClientRect(), x = ph.getBoundingClientRect().left; return [x - r.left, tl.clientWidth / 2, tl.scrollLeft]; })()""")
        await page.click('[data-act=play]')
        ok(geo[2] > 0 and abs(geo[0] - geo[1]) < 12, f'playhead stays at the screen centre while the timeline scrolls (x {geo[0]:.0f} vs centre {geo[1]:.0f}, scroll {geo[2]:.0f})')
        await page.evaluate(f"{J}.app.saveSettings({{ zoom: 60 }})")
        # ---- Viewer read-only (shared project role)
        await page.evaluate("import('./js/ui/social.js').then(m => m.applyRole('viewer', 'u1'))")
        n0 = await page.evaluate(f'{J}.app.project.tracks.length')
        await page.evaluate(f"import('./js/state.js').then(s => s.commit('x', p => p.tracks.pop()))")
        ok(await page.evaluate(f'{J}.app.project.tracks.length') == n0 and await page.evaluate("document.querySelector('.studio').classList.contains('read-only')"), 'Viewer cannot change the project')
        await page.evaluate("import('./js/ui/social.js').then(m => m.applyRole('owner', 'u1'))")
        # ---- library: tabs, search, archive
        await page.goto(f'http://127.0.0.1:{PORT}/#projects'); await page.wait_for_selector('.lib-tabs')
        tabs = await page.eval_on_selector_all('.lib-tabs [data-tab]', 'b => b.map(x => x.dataset.tab)')
        ok(tabs == ['mine', 'singles', 'albums', 'eps', 'shared'], f'library tabs {tabs}')  # 1.7.9: Projects · Singles · Albums · EPs · Collaborations
        grid = await page.eval_on_selector_all('.lib-grid [data-tab]', 'b => b.map(x => x.dataset.tab)')
        ok(set(['mine', 'shared', 'liked', 'recent', 'invites', 'drafts', 'archived']) == set(grid), f'library shortcut grid {grid}')
        await page.click('.prow [data-menu]'); await page.click('.popmenu button:has-text("Archive")'); await page.wait_for_timeout(300)
        ok(await page.locator('.prow').count() == 0, 'archived project leaves My Projects')
        await page.click('.lib-grid [data-tab=archived]'); await page.wait_for_selector('.prow'); ok(True, 'and shows under Archived')
        await page.click('.lib-grid [data-tab=recent]'); await page.wait_for_timeout(200); ok(await page.locator('.prow').count() == 0, 'recent hides archived projects')
        await page.click('.lib-tabs [data-tab=shared]'); await page.wait_for_selector('[data-list] .card'); ok('Local mode' in await page.inner_text('[data-list]'), 'Shared tab explains Local mode')
        # ---- social screens are honest without an account service
        for h in ('#people', '#inbox', '#/u/someone', '#/join/abcdefghijklmnop'):
            await page.goto(f'http://127.0.0.1:{PORT}/{h}'); await page.wait_for_selector('#view .card')
            ok('Local mode' in await page.inner_text('#view'), f'{h} says Local mode instead of pretending')
        await b.close()
    if errors: print('PAGE ERRORS:\n' + '\n'.join(errors)); sys.exit(1)
    print('V150 OK')
asyncio.run(main())
