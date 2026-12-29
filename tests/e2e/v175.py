"""LumaLab 1.7.5 browser checks (headless Chromium at phone size 412x915, plus 360 and tablet for layout):
 1-7  Preset browser like the reference: ★ / My Presets / New / Recommended tabs, photo cards in a 3-column grid,
      Generate · Create · Search dock; Create preset with a NAME and a PHOTO (real file picker + crop), the card shows
      the photo, applying it shows the photo + name above the chain, edit name/photo, favourite, delete; survives reload.
 8-9  AutoPitch in the browser: AudioWorklet render keeps the exact length and snaps a slide to the scale.
10-13 Collaboration (fake Supabase client): the Notifications screen shows Accept / Decline for invitations, Accept
      calls respond_to_invite(accept) and the card stops offering the buttons, Decline likewise; the invite sheet shows
      the invitee's name + @username in the chip and sends invite_user_to_project after uploading the project.
14    No sideways scrolling and every sheet inside the screen at 412x915 (and 360x780, 800x1280) on every screen
      touched by 1.7.5; screenshots in $SHOTS (v175-*.png).
Run: npm run build && python3 tests/e2e/v175.py"""
import asyncio, http.server, threading, functools, os, sys, base64
from playwright.async_api import async_playwright

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8776
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()
CLEAR = "document.querySelectorAll('#toast, .toast').forEach(t => { t.style.display = 'none'; })"
async def snap(page, name):
    await page.evaluate(CLEAR); await page.wait_for_timeout(150); await page.screenshot(path=os.path.join(SHOTS, name))
    await page.evaluate("document.querySelectorAll('#toast, .toast').forEach(t => { t.style.display = ''; })")
OVER = """(() => { const W = innerWidth, bad = [];
  const inScroller = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll') && p.getBoundingClientRect().right <= W + 1.5) return true; } return false; };
  for (const el of document.querySelectorAll('.sheet, .sheet *, .pfx-dock, .pfx-gal .pg-card, .note, .to-chip')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > W + 1.5 || r.left < -1.5) && getComputedStyle(el).position !== 'fixed' && !inScroller(el)) bad.push((el.className || el.tagName).toString().slice(0, 40)); }
  return { over: document.documentElement.scrollWidth - W, bad: [...new Set(bad)].slice(0, 6) }; })()"""

SETUP = """async () => {
  const S = await import('./js/state.js'), P = await import('./js/model/project.js'), D = await import('./js/store/db.js');
  const { app, engine } = window.__lumalab; await engine.init(); await S.newProject();
  const sr = 48000, n = sr * 4, voc = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / sr, f = 196 * 2 ** ((t / 4) * 7 / 12); ph += 2 * Math.PI * f / sr; voc[i] = 0.3 * Math.min(1, t / 0.05, (4 - t) / 0.05) * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph)); }
  await D.store.putAudio(D.audioRecord('a_voc', 'Vocal', sr, [voc]));
  S.commit('setup', p => { const v = P.createTrack(p, 'audio', 'Vocal'); P.addAudioClip(p, v.id, 'a_voc', 0, 4, 'Vocal'); app.selectedTrack = v.id; });
  await engine.prepare(); return app.project.tracks[0].id; }"""

FAKE = r"""
(() => {
  const now = new Date().toISOString();
  const db = { profiles: [{ id: 'u1', username: 'jairu', display_name: 'jai' }, { id: 'u2', username: 'owner', display_name: 'Owner' }, { id: 'u3', username: 'karlaz', display_name: 'KarLaz' }],
    notifications: [
      { id: 'n1', user_id: 'u1', actor: 'u2', type: 'invite', project_id: 'prjA', share_id: 's1', body: 'Song A', created_at: now, read_at: null },
      { id: 'n2', user_id: 'u1', actor: 'u3', type: 'invite', project_id: 'prjB', share_id: 's2', body: 'Song B', created_at: now, read_at: null }],
    project_shares: [], projects: [], follows: [], blocks: [], project_invite_links: [], fx_presets: [] };
  let invites = [{ id: 's1', project_id: 'prjA', role: 'editor', message: 'add a verse', inviter: 'u2', username: 'owner', name: 'Song A', created_at: now },
                 { id: 's2', project_id: 'prjB', role: 'viewer', message: null, inviter: 'u3', username: 'karlaz', name: 'Song B', created_at: now }];
  localStorage.setItem('lumalab.rolesAsked.u1', '1');
  const calls = []; const session = { access_token: 't', user: { id: 'u1', email: 'jai@example.com', email_confirmed_at: now } };
  const RPC = {
    my_invitations: () => invites, my_privileges: () => ({}), sync_owner_privileges: () => true, verified_users: () => [], badges_of: () => [], my_badge_offers: () => [], am_i_app_admin: () => false,
    respond_to_invite: a => { invites = invites.filter(i => i.id !== a.p_share); db.notifications = db.notifications.filter(n => n.share_id !== a.p_share); return null; },
    respond_invite: a => { invites = invites.filter(i => i.id !== a.p_share); db.notifications = db.notifications.filter(n => n.share_id !== a.p_share); return a.p_accept ? 'accepted' : 'declined'; }, // 1.7.6 database function
    search_profiles: a => db.profiles.filter(p => p.id !== 'u1' && (p.username.includes(String(a.q).replace('@', '')) || p.display_name.toLowerCase().includes(String(a.q).toLowerCase()))).map(p => ({ ...p, can_invite: true })),
    list_follows: () => [], project_invitations: () => [], project_members: () => [{ user_id: 'u1', username: 'jairu', display_name: 'jai', role: 'owner' }], project_role: () => 'owner',
    invite_user_to_project: a => 'share-' + a.p_user, my_shared_projects: () => [],
  };
  class Q { constructor(t) { this.t = t; this.f = []; this.op = 'select'; }
    select(c, o) { if (o?.head) this.head = true; return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; } limit() { return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; } is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    update(p) { this.op = 'update'; this.patch = p; return this; } insert(r) { this.op = 'insert'; this.row = r; return this; } upsert(r) { this.op = 'upsert'; this.row = r; return this; }
    delete() { this.op = 'delete'; return this; } maybeSingle() { this.one = true; return this; } single() { this.one = true; return this; }
    then(res) { const T = (db[this.t] ||= []); calls.push([this.op, this.t, this.row || this.patch || null]);
      if (this.op === 'insert' || this.op === 'upsert') { const r = { created_at: now, ...this.row }; const i = T.findIndex(x => x.id && x.id === r.id); if (i >= 0) T[i] = { ...T[i], ...r }; else T.push(r); return res({ data: [r], error: null }); }
      let rows = T.filter(r => this.f.every(f => f(r)));
      if (this.op === 'update') { rows.forEach(r => Object.assign(r, this.patch)); return res({ data: null, error: null }); }
      if (this.op === 'delete') { db[this.t] = T.filter(r => !rows.includes(r)); return res({ data: null, error: null }); }
      if (this.head) return res({ data: null, count: rows.length, error: null });
      return res({ data: this.one ? rows[0] || null : rows, error: null }); } }
  window.LUMALAB_TEST_CLOUD = {
    auth: { getSession: async () => ({ data: { session } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: async () => ({ error: null }) },
    from: t => new Q(t),
    rpc: async (fn, a) => { calls.push([fn, a]); try { const r = RPC[fn]; return { data: r ? r(a || {}) : null, error: null }; } catch (e) { return { data: null, error: { message: e.message } }; } },
    channel: () => ({ on() { return this; }, subscribe(cb) { cb?.('CHANNEL_ERROR'); return this; }, unsubscribe() {} }), removeChannel() {},
    storage: { from: () => ({ upload: async () => ({ data: {}, error: null }), list: async () => ({ data: [], error: null }), getPublicUrl: p => ({ data: { publicUrl: 'https://example.invalid/' + p } }) }) },
    _db: db, _calls: calls,
  };
})();
"""

# a tiny real PNG (red/black 64x64) for the photo picker
def png_bytes():
    import zlib, struct
    w = h = 64; raw = b''.join(b'\x00' + b''.join((b'\xf3\x1b\x2c' if (x // 8 + y // 8) % 2 else b'\x10\x10\x14') for x in range(w)) for y in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    photo = os.path.join(SHOTS, 'v175-test-photo.png'); open(photo, 'wb').write(png_bytes())
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, has_touch=True, is_mobile=True)
        page = await ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
        ev = page.evaluate
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        vid = await ev(SETUP)
        await ev("window.__lumalab.app.emit('navigate', 'studio')"); await page.wait_for_selector('.studio .tl-row[data-track]')

        # ---------- 1-7 preset browser ----------
        await ev(f"import('./js/ui/presets.js').then(m => m.openPresets('{vid}', {{ tab: 'mine' }}))"); await page.wait_for_selector('.pfx .pfx-tabs')
        tabs = await ev("[...document.querySelectorAll('.pfx-tabs button')].map(b => b.textContent.trim() || b.getAttribute('aria-label'))")
        dock = await ev("[...document.querySelectorAll('.pfx-dock button')].map(b => b.textContent.trim() || b.getAttribute('aria-label'))")
        ok(tabs[:4] == ['Favourites', 'My Presets', 'New', 'Recommended'] and any('Generate' in d for d in dock) and any('Create' in d for d in dock) and 'Search presets' in dock, f"1. tabs ★ / My Presets / New / Recommended and the Generate · Create · Search dock ({tabs}, {dock})")
        await snap(page, 'v175-presets-empty.png')
        await page.click('.pfx-tabs [data-ptab=new]'); await page.wait_for_timeout(150)
        cols = await ev("(() => { const c = [...document.querySelectorAll('.pfx-gal .pg-card')].slice(0, 3).map(e => e.getBoundingClientRect()); return { n: document.querySelectorAll('.pfx-gal .pg-card').length, row: c.length === 3 && Math.abs(c[0].top - c[2].top) < 2, square: c.length && Math.abs(document.querySelector('.pg-art').getBoundingClientRect().width - document.querySelector('.pg-art').getBoundingClientRect().height) < 2, badges: document.querySelectorAll('.pg-new').length }; })()")
        ok(cols['n'] >= 6 and cols['row'] and cols['square'] and cols['badges'] >= 6, f"2. New tab: 3-column grid of square preset cards with New badges ({cols})")
        await snap(page, 'v175-presets-new.png')
        # create with a name and a photo
        await page.click('.pfx-tabs [data-ptab=mine]'); await page.wait_for_timeout(100)
        await page.click('.pfx-dock [data-pcreate]'); await page.wait_for_selector('.preset-make')
        async with page.expect_file_chooser() as fc: await page.click('[data-pmphoto]')
        await (await fc.value).set_files(photo)
        await page.wait_for_selector('.crop [data-ok]'); await page.click('.crop [data-ok]')
        await page.wait_for_selector('.pm-photo.has img')
        await page.fill('[data-pmname]', 'telephony')
        await snap(page, 'v175-preset-create.png')
        await page.click('[data-pmsave]'); await page.wait_for_timeout(300)
        card = await ev("(() => { const c = [...document.querySelectorAll('.pfx-gal .pg-card')].find(e => e.textContent.includes('telephony')); const img = c?.querySelector('.pg-art.photo img'); return { found: !!c, img: !!img && img.src.startsWith('data:image/'), w: img?.naturalWidth || 0 }; })()")
        stored = await ev("(() => { const u = (window.__lumalab.app.settings.userPresets || []).find(x => x.name === 'telephony'); return u && { id: !!u.id, img: (u.image || '').slice(0, 15), fx: u.chain.length }; })()")
        ok(card['found'] and card['img'] and stored and stored['id'] and stored['img'].startswith('data:image/'), f"3. Create preset with name + photo: the card shows the photo ({card}, {stored})")
        await snap(page, 'v175-presets-mine.png')
        # apply -> chain header shows the photo and the name
        await page.click('.pfx-gal .pg-card:has-text("telephony") .pg-hit'); await page.wait_for_timeout(250)
        head = await ev("(() => { const h = document.querySelector('.pfx-headrow'); return h && { img: !!h.querySelector('img.pfx-headimg'), name: h.querySelector('.pfx-title')?.textContent }; })()")
        ok(head and head['img'] and head['name'] == 'telephony', f"4. applied preset shows its photo and name above the chain ({head})")
        await snap(page, 'v175-preset-applied.png')
        # edit name, favourite, delete via the card menu
        await page.click('.pfx-tabs [data-ptab=mine]'); await page.wait_for_timeout(100)
        await page.click('.pfx-gal .pg-card:has-text("telephony") .pg-more'); await page.wait_for_selector('.pm-actions')
        await snap(page, 'v175-preset-menu.png')
        await page.click('.pm-actions [data-pa=edit]'); await page.wait_for_selector('.preset-make [data-pmname]')
        await page.fill('[data-pmname]', 'telephony 2'); await page.click('[data-pmsave]'); await page.wait_for_timeout(250)
        renamed = await ev("(window.__lumalab.app.settings.userPresets || []).map(u => u.name)")
        ok('telephony 2' in renamed and 'telephony' not in renamed, f"5. edit name keeps one preset (renamed) {renamed}")
        await page.click('.pfx-gal .pg-card:has-text("telephony 2") .pg-star'); await page.wait_for_timeout(100)
        await page.click('.pfx-tabs [data-ptab=fav]'); await page.wait_for_timeout(100)
        favs = await ev("[...document.querySelectorAll('.pfx-gal .pg-card b')].map(b => b.textContent)")
        ok('telephony 2' in favs, f"6. ★ favourites tab lists the starred preset {favs}")
        # reload: still there (local), then delete
        await page.reload(); await page.wait_for_selector('.hero, .studio', timeout=15000)
        kept = await ev("(window.__lumalab.app.settings.userPresets || []).map(u => [u.name, !!u.image])")
        tid = await ev(SETUP)
        await ev("window.__lumalab.app.emit('navigate', 'studio')"); await page.wait_for_selector('.studio .tl-row[data-track]', timeout=15000)
        await ev(f"import('./js/ui/presets.js').then(m => m.openPresets('{tid}', {{ tab: 'mine' }}))"); await page.wait_for_selector('.pfx .pfx-gal')
        await page.click('.pfx-gal .pg-card:has-text("telephony 2") .pg-more'); await page.wait_for_selector('.pm-actions')
        await page.click('.pm-actions [data-pa=delete]'); await page.wait_for_timeout(200)
        conf = page.locator('.sheet button:has-text("Delete")').last
        if await conf.count(): await conf.click(); await page.wait_for_timeout(200)
        left = await ev("(window.__lumalab.app.settings.userPresets || []).map(u => u.name)")
        ok(['telephony 2', True] in kept and 'telephony 2' not in left, f"7. presets survive a reload with their photo, and delete removes them ({kept} -> {left})")
        await ev("document.querySelectorAll('.sheet-wrap, .sheet-backdrop').forEach(()=>{}); window.__lumalab.app.emit('navigate', 'home')")

        # ---------- 8-9 AutoPitch AudioWorklet ----------
        at = await ev("""async () => { const E = await import('./js/audio/effects.js'), D = await import('./js/model/effects-def.js'), Y = await import('./js/dsp/yin.js');
          const sr = 48000, n = sr * 3, ctx = new OfflineAudioContext(1, n, sr); await E.ensureWorklets(ctx);
          const buf = ctx.createBuffer(1, n, sr), x = buf.getChannelData(0); let ph = 0;
          for (let i = 0; i < n; i++) { const t = i / sr, f = 196 * 2 ** ((t / 3) * 7 / 12); ph += 2 * Math.PI * f / sr; x[i] = 0.3 * Math.min(1, t / 0.05, (3 - t) / 0.05) * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph)); }
          const src = ctx.createBufferSource(); src.buffer = buf; const ch = E.buildChain(ctx, [D.newFx('autotune', { strength: 1, speed: 0, key: 0, scale: 'major' })], src, ctx.destination); src.start();
          const out = (await ctx.startRendering()).getChannelData(0), lat = Math.round(ch.latency * sr), M = [0, 2, 4, 5, 7, 9, 11]; let inT = 0, tot = 0;
          for (let s = lat + 4800; s + 2048 < n - 2400; s += 960) { const r = Y.yin(out.subarray(s, s + 2048), sr, { minFreq: 70, maxFreq: 800 }); if (!(r.freq > 0)) continue; const m = 69 + 12 * Math.log2(r.freq / 440); let b = 9; for (let o = 2; o < 8; o++) for (const q of M) b = Math.min(b, Math.abs(m - (12 * o + q))); tot++; if (b < 0.2) inT++; }
          return { len: out.length === n, lat, inTune: inT / Math.max(1, tot), frames: tot }; }""")
        ok(at['len'] and at['frames'] > 60, f"8. AutoPitch worklet keeps the exact length (latency {at['lat']} samples, compensated by the mixer)")
        ok(at['inTune'] >= 0.95, f"9. AutoPitch worklet snaps a sliding tone to C major ({at['inTune']:.0%} of frames within 20 cents)")
        # ---------- 9b leave the studio: Save / Discard / Cancel ----------
        tid = await ev(SETUP)
        await ev("window.__lumalab.app.emit('navigate', 'studio')"); await page.wait_for_selector('.studio .tl-row[data-track]')
        await ev("""async () => { const S = await import('./js/state.js'); const { app } = window.__lumalab; app.project.details = { description: '', genres: [] }; app.project.name = 'Saved song'; await S.saveProject(); S.commit('rename track', p => { p.tracks[0].name = 'Edited'; }); }""")
        await page.click('.studio [data-act=back]'); await page.wait_for_selector('.leave-dlg')
        btns = await ev("[...document.querySelectorAll('.leave-dlg button')].map(b => b.textContent.trim())")
        await snap(page, 'v175-leave-studio.png')
        await page.click('.leave-dlg [data-ld]'); await page.wait_for_selector('.sheet button:has-text("Discard Changes")'); await page.click('.sheet button:has-text("Discard Changes")'); await page.wait_for_timeout(400)
        after = await ev("({ name: window.__lumalab.app.project.tracks[0].name, view: window.__lumalab.app.view })")
        ok(btns == ['Cancel', 'Discard', 'Save'] and after['name'] != 'Edited' and after['view'] != 'studio', f"9b. leaving the studio with unsaved edits asks Cancel / Discard / Save; Discard goes back to the last save ({btns}, {after})")
        await ctx.close()

        # ---------- 10-13 collaboration with a fake Supabase client ----------
        ctx2 = await b.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, has_touch=True, is_mobile=True)
        await ctx2.add_init_script(FAKE)
        page = await ctx2.new_page(); page.on('pageerror', lambda e: errors.append(str(e))); ev = page.evaluate
        await page.goto(f'http://127.0.0.1:{PORT}/#inbox'); await page.wait_for_timeout(600)
        await ev("window.__lumalab.app.emit('navigate', 'inbox')"); await page.wait_for_selector('.inbox [data-acc]', timeout=15000)
        n0 = await ev("({ acc: document.querySelectorAll('.inbox [data-acc]').length, dec: document.querySelectorAll('.inbox [data-dec]').length })")
        ok(n0['acc'] == 2 and n0['dec'] == 2, f"10. Notifications show Accept and Decline on each invitation {n0}")
        await snap(page, 'v175-inbox-invites.png')
        await page.click('.inbox [data-acc="s1"]'); await page.wait_for_timeout(500)
        st1 = await ev("({ calls: window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'respond_to_invite' || c[0] === 'respond_invite').map(c => [c[1].p_share, c[1].p_accept]), acc: document.querySelectorAll('.inbox [data-acc]').length })")
        ok(['s1', True] in st1['calls'] and st1['acc'] == 1, f"11. Accept answers the invitation (respond_to_invite accept) and its buttons go away {st1}")
        await page.evaluate("document.querySelectorAll('.sheet-wrap .sheet-close').forEach(b => b.click())"); await page.wait_for_timeout(300)  # 1.7.6: accepting offers to open the project
        await page.click('.inbox [data-dec="s2"]'); await page.wait_for_timeout(500)
        st2 = await ev("({ calls: window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'respond_to_invite' || c[0] === 'respond_invite').map(c => [c[1].p_share, c[1].p_accept]), acc: document.querySelectorAll('.inbox [data-acc], .inbox [data-dec]').length })")
        ok(['s2', False] in st2['calls'] and st2['acc'] == 0, f"12. Decline answers with accept=false and the card is cleared {st2}")
        await snap(page, 'v175-inbox-answered.png')
        # invite sheet: chip shows name + @username, sending uploads the project then invites
        await ev(SETUP.replace("return app.project.tracks[0].id;", "return 1;"))
        await ev("import('./js/ui/social.js').then(m => m.inviteSheet(window.__lumalab.app.project))"); await page.wait_for_selector('.invite [data-to]')
        await page.fill('.invite [data-to]', 'own'); await page.wait_for_selector('.invite [data-sug]', timeout=5000); await page.click('.invite [data-sug]')
        chip = await ev("document.querySelector('.to-chip .to-who')?.textContent.trim()")
        await page.click('.invite [data-send]'); await page.wait_for_timeout(800)
        sent = await ev("(() => { const c = window.LUMALAB_TEST_CLOUD._calls; return { up: c.some(x => ['upsert', 'insert', 'update'].includes(x[0]) && x[1] === 'projects'), inv: c.filter(x => x[0] === 'invite_user_to_project').map(x => [x[1].p_user, x[1].p_role]) }; })()")
        ok(chip == 'Owner @owner' and sent['up'] and ['u2', 'editor'] in sent['inv'], f"13. invite chip shows name + @username ({chip!r}); Send uploads the project and invites ({sent})")
        await snap(page, 'v175-invite-sheet.png')
        lay = await ev(OVER)
        ok(lay['over'] <= 0 and not lay['bad'], f"14a. invite sheet fits 412 px {lay}")
        await ctx2.close()

        # ---------- 14 layout at phone / small phone / tablet ----------
        for (w, h) in [(412, 915), (360, 780), (800, 1280)]:
            c3 = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=True, is_mobile=w < 600)
            pg = await c3.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
            await pg.goto(f'http://127.0.0.1:{PORT}/#home'); await pg.wait_for_selector('.hero')
            tid = await pg.evaluate(SETUP)
            await pg.evaluate("window.__lumalab.app.emit('navigate', 'studio')"); await pg.wait_for_selector('.studio .tl-row[data-track]')
            res = {}
            for tab in ['mine', 'new', 'vocal', 'fav', 'chain']:
                await pg.evaluate(f"import('./js/ui/presets.js').then(m => m.openPresets('{tid}', {{ tab: '{tab}' }}))"); await pg.wait_for_timeout(250)
                res[tab] = await pg.evaluate(OVER)
                if tab == 'new' and w == 412: await pg.screenshot(path=os.path.join(SHOTS, f'v175-layout-{w}-presets.png'))
            await pg.evaluate("import('./js/ui/autopitch.js').then(m => m.openAutoPitch(window.__lumalab.app.project.tracks[0].id))"); await pg.wait_for_timeout(300)
            res['voice'] = await pg.evaluate(OVER)
            await pg.screenshot(path=os.path.join(SHOTS, f'v175-layout-{w}-voice.png'))
            bad = {k: v for k, v in res.items() if v['over'] > 0 or v['bad']}
            ok(not bad, f"14. {w}x{h}: no sideways scroll, sheets inside the screen (presets tabs, voice presets) {bad}")
            await c3.close()
        await b.close()
    ok(not [e for e in errors if 'ResizeObserver' not in e], f"no page errors {errors[:4]}")
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all 1.7.5 browser checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
