"""LumaLab 1.7.3 browser checks (headless Chromium, fake microphone, fake Supabase client):
live monitoring really reaches the output (also with the track muted / another track soloed) through the voice preset,
the Voice presets picker applies distinct chains, Report a bug from the logo menu (FormSubmit payload with steps),
the AI assistant answers offline, badge offers (accept), badge applications and the founder's requests list.
Screenshots at 390x844 go to $SHOTS (v173-*.png).  Run: npm run build && python3 tests/e2e/v173.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright
import sys as _sys; _sys.path.insert(0, os.path.dirname(__file__)); from ui172 import session  # 1.7.2 studio layout

DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8773
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
J = 'window.__lumalab'
fails = []
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)

FAKE = r"""
(() => {
  const now = new Date().toISOString();
  const db = { profiles: [{ id: 'u1', username: 'jair', display_name: 'Jair', musician_roles: ['singer'] }], notifications: [
      { id: 'n1', user_id: 'u1', actor: 'u9', type: 'badge_offer', body: 'beta_tester:Beta Tester', created_at: now, read_at: null },
      { id: 'n2', user_id: 'u1', actor: 'u9', type: 'badge_application', body: 'approved:verified', created_at: now, read_at: null }],
    badge_applications: [], bug_reports: [], project_shares: [], projects: [], follows: [], blocks: [] };
  localStorage.setItem('lumalab.rolesAsked.u1', '1');
  localStorage.setItem('lumalab.badgeOffersSeen', JSON.stringify(['beta_tester@' + '2026-12-28T00:00:00Z']));
  let offers = [{ badge: 'beta_tester', name: 'Beta Tester', color: '#38bdf8', category: 'community', description: 'Helped test LumaLab before release', note: 'Thanks for testing 1.7.3!', issued_at: '2026-12-28T00:00:00Z', issuer: 'jair' }];
  const queue = [
    { id: 'a1', user_id: 'u2', username: 'mika_beats', badge: 'verified', specialty: 'producer', specialty_text: 'Trap & drill producer', reason: 'I have produced for 12 local artists and release a beat tape every month.', portfolio_links: ['https://soundcloud.com/mika_beats', 'https://youtube.com/@mikabeats'], status: 'pending', created_at: now },
    { id: 'a2', user_id: 'u3', username: 'ria.sings', badge: 'beta_tester', specialty: null, reason: 'I record every day and love finding bugs.', portfolio_links: [], status: 'pending', created_at: now },
    { id: 'a3', user_id: 'u4', username: 'dj_tala', badge: 'platform_authority', specialty: 'dj', specialty_text: 'Manila club DJ', reason: 'I run a 40k-member producer community and teach mixing.', portfolio_links: ['https://instagram.com/dj_tala'], status: 'pending', created_at: now }];
  const calls = []; let session = { access_token: 't', user: { id: 'u1', email: 'jairu6767@gmail.com', email_confirmed_at: now } };
  const RPC = {
    can_issue_badges: () => true, my_privileges: () => ({ owner: true, admin: true, role: 'owner' }), sync_owner_privileges: () => true,
    my_badge_offers: () => offers, respond_badge: a => { offers = offers.filter(o => o.badge !== a.p_badge); return a.p_accept ? 'active' : 'declined'; },
    give_badge: a => (a.p_username === 'nobody' ? (() => { throw new Error('No LumaLab user with that username'); })() : { status: 'pending', user_id: 'u5' }),
    badge_application_queue: () => queue.filter(q => q.status === 'pending'), review_badge_application: a => { const q = queue.find(x => x.id === a.p_id); q.status = a.p_approve ? 'approved' : 'declined'; return { id: q.id, status: q.status }; },
    my_invitations: () => [], badges_of: () => [], verified_users: () => [], am_i_app_admin: () => true,
  };
  class Q { constructor(t) { this.t = t; this.f = []; this.op = 'select'; }
    select(c, o) { if (o?.head) this.head = true; return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; } limit() { return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; } is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    update(p) { this.op = 'update'; this.patch = p; return this; } insert(r) { this.op = 'insert'; this.row = r; return this; } upsert(r) { this.op = 'upsert'; this.row = r; return this; }
    delete() { this.op = 'delete'; return this; } maybeSingle() { this.one = true; return this; } single() { this.one = true; return this; }
    then(res) { const T = (db[this.t] ||= []);
      if (this.op === 'insert') { const r = { id: crypto.randomUUID(), created_at: now, status: 'pending', ...this.row }; T.push(r); calls.push(['insert', this.t, r]); return res({ data: [r], error: null }); }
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
    storage: { from: () => ({ upload: async () => ({ data: {}, error: null }), getPublicUrl: p => ({ data: { publicUrl: 'https://example.invalid/' + p } }) }) },
    _db: db, _calls: calls,
  };
})();
"""

CLEAR = "document.querySelectorAll('#toast, .toast').forEach(t => { t.style.display = 'none'; })"
async def snap(page, name):
    await page.evaluate(CLEAR); await page.wait_for_timeout(120); await page.screenshot(path=os.path.join(SHOTS, name))
    await page.evaluate("document.querySelectorAll('#toast, .toast').forEach(t => { t.style.display = ''; })")

def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

LEVEL = f"""(async () => {{ const e = {J}.engine, an = e.ctx.createAnalyser(); an.fftSize = 2048; e.graph.master.final.connect(an);
  await new Promise(r => setTimeout(r, 400)); const b = new Float32Array(2048); let m = 0;
  for (let k = 0; k < 20; k++) {{ an.getFloatTimeDomainData(b); for (const v of b) m = Math.max(m, Math.abs(v)); await new Promise(r => setTimeout(r, 60)); }}
  e.graph.master.final.disconnect(an); return m; }})()"""

async def main():
    threading.Thread(target=serve, daemon=True).start()
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        # ------------------------------------------------ studio: monitoring + voice presets (Local mode)
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True, permissions=['microphone'])
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.evaluate(f"(()=>{{const a={J}.app; const t=a.project.tracks.find(t=>t.type==='audio'); a.selectedTrack=t.id; a.emit('change');}})()")
        await page.click('.st-tools [data-act=autopitch]'); await page.wait_for_selector('.ap-sheet')
        title = await page.inner_text('.ap-sheet .sheet-title') if await page.locator('.ap-sheet .sheet-title').count() else ''
        groups = await page.eval_on_selector_all('[data-apgroup]', 'e => e.map(x => x.textContent.trim())')
        ok(groups[:4] == ['Essentials', 'Hip Hop', 'Hyperpop', 'Sci-Fi'], f'voice preset categories {groups[:4]} ({title})')
        tid = await page.evaluate(f"{J}.app.selectedTrack"); T = f"{J}.app.project.tracks.find(t=>t.id==='{tid}')"
        await page.click('[data-apvoice="Classic"]'); await page.wait_for_timeout(150)
        classic = await page.evaluate(f"[{T}.fx.map(f=>f.type), {T}.fx[0].params.speed, {T}.voicePreset.name]")
        await page.click('[data-apgroup=hiphop]'); await page.click('[data-apvoice="Modern Rap"]'); await page.wait_for_timeout(150)
        rap = await page.evaluate(f"[{T}.fx.map(f=>f.type), {T}.fx[0].params.speed, {T}.voicePreset.name]")
        ok(classic[2] == 'Classic' and rap[2] == 'Modern Rap' and classic[0] != rap[0] and rap[1] <= classic[1], f'presets apply different real chains {classic} vs {rap}')
        lab = await page.inner_text('[data-aplab]')
        await page.evaluate("(()=>{const r=document.querySelector('[data-apk]'); r.value=20; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
        soft = await page.evaluate(f"[{T}.fx[0].params.speed, {T}.fx[0].params.strength]"); lab2 = await page.inner_text('[data-aplab]')
        ok(soft[0] > rap[1] and lab2 == 'Light' and lab in ('Heavy', 'Heaviest'), f'intensity knob: {lab} -> {lab2}, speed {rap[1]} -> {soft[0]} ms')
        await page.evaluate("(()=>{const r=document.querySelector('[data-apk]'); r.value=88; r.dispatchEvent(new Event('input',{bubbles:true}));})()")
        # monitoring through the preset
        await page.click('[data-apmon]'); await page.wait_for_function(f"{J}.app.settings.monitoring === true", timeout=8000); await page.wait_for_timeout(600)
        st = await page.evaluate(f"(async()=>{{const r=(await import('./js/audio/recorder.js')).recorder; return {{open: r.isOpen, mon: r.monitoring, chain: r.monChain?.instances?.length || 0, hint: {J}.engine.latencyHint}}; }})()")
        n_fx = len(rap[0])
        ok(st['open'] and st['mon'] and st['chain'] == n_fx and st['hint'] == 'interactive', f'monitor on: mic open, preset chain of {n_fx} effects, low-latency buffer {st}')
        lvl = await page.evaluate(LEVEL)
        ok(lvl > 0.01, f'you hear yourself: monitored signal reaches the output (peak {lvl:.3f})')
        await page.evaluate(f"(()=>{{const a={J}.app; const t={T}; t.mute=true; a.project.tracks.forEach(x=>{{ if(x.id!==t.id) x.solo=true; }}); {J}.engine.sync(); }})()")
        lvl2 = await page.evaluate(LEVEL)
        ok(lvl2 > 0.01, f'still audible with the track muted and another track soloed (peak {lvl2:.3f})')
        await page.evaluate(f"(()=>{{const a={J}.app; a.project.tracks.forEach(x=>{{x.mute=false; x.solo=false;}}); {J}.engine.sync(); }})()")
        hint = await page.inner_text('.ap-monhint') if await page.locator('.ap-monhint').count() else ''
        ok('headphones' in hint, 'headphones hint shown while monitoring')
        await snap(page, 'v173-voice-presets.png')
        await page.click('[data-apmon]'); await page.wait_for_function(f"{J}.app.settings.monitoring === false", timeout=8000); await page.wait_for_timeout(300)
        off = await page.evaluate("(async()=>{const r=(await import('./js/audio/recorder.js')).recorder; return [r.isOpen, r.monitoring];})()")
        ok(off == [False, False], f'monitor off closes the mic {off}')
        await page.click('.ap-sheet .sheet-close'); await page.wait_for_timeout(250)
        # record with monitoring on: the take still records, mic stays open afterwards
        await page.evaluate(f"{J}.app.saveSettings({{ countIn: 0 }})")
        await session(page); await page.click('[data-act=monitor]'); await page.wait_for_function(f"{J}.app.settings.monitoring === true", timeout=8000)
        await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        nc = await page.evaluate(f"{J}.app.project.clips.length")
        await page.click('[data-act=rec]'); await page.wait_for_timeout(2200); await page.click('[data-rp=stop]')
        await page.wait_for_function(f"{J}.app.project.clips.length > {nc}", timeout=8000)
        still = await page.evaluate("(async()=>{const r=(await import('./js/audio/recorder.js')).recorder; return r.isOpen && r.monitoring;})()")
        ok(still, 'recording with monitoring on works and monitoring keeps running after the take')
        # Report a bug from the logo menu
        sent = {}
        async def formsubmit(route):
            sent['body'] = route.request.post_data_buffer or b''; await route.fulfill(status=200, content_type='application/json', body=json.dumps({'success': 'true', 'message': 'ok'}))
        await page.route('https://formsubmit.co/**', formsubmit)
        await session(page); await page.click('[data-act=bug]'); await page.wait_for_selector('.bug-sheet form')
        await page.fill('.bug-sheet [name=message]', 'Monitoring was silent on my phone')
        await page.fill('.bug-sheet [name=steps]', '1. Open the studio\n2. Tap Auto Tune\n3. Tap the headphones')
        await snap(page, 'v173-bug-report.png')
        await page.click('.bug-sheet [data-send]'); await page.wait_for_timeout(800)
        body = sent.get('body', b'').decode('utf8', 'ignore')
        ok('Monitoring was silent' in body and 'steps_to_reproduce' in body and 'Tap the headphones' in body and ('LumaLab ' + __import__('json').load(open(os.path.join(os.path.dirname(__file__), '..', '..', 'package.json')))['version']) in body, 'bug report sent to FormSubmit with steps + version')
        # AI assistant offline help
        await page.evaluate("localStorage.setItem('lumalab.ai.v1', JSON.stringify({ provider: 'offline' }))")
        await page.evaluate("import('./js/ui/account.js').then(m => m.openAssistant('help'))"); await page.wait_for_selector('.assistant [data-ask]')
        await page.fill('.assistant [data-q]', 'how do I hear myself while recording?'); await page.click('.assistant [data-ask]')
        await page.wait_for_function("/headphones/i.test(document.querySelector('.assistant [data-out]')?.textContent || '')", timeout=8000)
        ok(True, 'AI assistant answers offline (no Edge Function needed)')
        await ctx.close()

        # ------------------------------------------------ badges (fake Supabase, signed in as the founder)
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
        await ctx.add_init_script(FAKE)
        page = await ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#inbox'); await page.wait_for_selector('.inbox [data-bacc]', timeout=15000)
        txt = await page.inner_text('.inbox')
        ok('offered you the Beta Tester badge' in txt and 'Verified badge request was approved' in txt, 'badge notifications rendered')
        await snap(page, 'v173-badge-notification.png')
        await page.click('.inbox [data-bacc="beta_tester"]'); await page.wait_for_timeout(500)
        calls = await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'respond_badge')")
        ok(calls and calls[0][1] == {'p_badge': 'beta_tester', 'p_accept': True}, f'Accept calls respond_badge {calls}')
        # Badges → My badges with an offer (accept screen)
        await page.evaluate("window.__offerBack = true")
        await page.evaluate("(()=>{ const c = window.LUMALAB_TEST_CLOUD; c._calls.length = 0; })()")
        await page.evaluate("import('./js/ui/badges.js').then(m => m.openBadges({ tab: 'apply', badge: 'verified' }))"); await page.wait_for_selector('.bh-form [name=reason]')
        await page.fill('.bh-form [name=reason]', 'I release a song every month and produce for my friends.')
        await page.click('.bh-form [data-spec=singer]'); await page.fill('.bh-form [name=spectext]', 'R&B singer-songwriter')
        await page.fill('.bh-form [name=links]', 'soundcloud.com/jair\nhttps://youtube.com/@jair')
        await snap(page, 'v173-badge-application.png')
        await page.click('.bh-form [data-send]'); await page.wait_for_timeout(600)
        ins = await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'insert' && c[1] === 'badge_applications').map(c => c[2])")
        ok(ins and ins[0]['badge'] == 'verified' and ins[0]['specialty'] == 'singer' and ins[0]['portfolio_links'] == ['https://soundcloud.com/jair', 'https://youtube.com/@jair'], f'application stored {ins[:1]}')
        await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(300)
        # beta tester: simple form
        await page.evaluate("import('./js/ui/badges.js').then(m => m.openBadges({ tab: 'apply', badge: 'beta_tester' }))"); await page.wait_for_selector('.bh-form [name=reason]')
        ok(await page.locator('.bh-form [name=links]').count() == 0, 'Beta Tester application is one short question')
        await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(300)
        # founder: requests list (one-tap approve) and give by username
        await page.evaluate("import('./js/ui/badges.js').then(m => m.openBadges({ tab: 'requests' }))"); await page.wait_for_selector('.bdg-req')
        n0 = await page.locator('.bdg-req').count()
        await snap(page, 'v173-founder-requests.png')
        await page.click('.bdg-req [data-approve="a1"]'); await page.wait_for_timeout(500)
        n1 = await page.locator('.bdg-req').count()
        rv = await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'review_badge_application').map(c => c[1])")
        ok(n0 == 3 and n1 == 2 and rv and rv[0]['p_id'] == 'a1' and rv[0]['p_approve'] is True, f'one-tap approve ({n0} -> {n1}) {rv}')
        await page.click('[data-tab=give]'); await page.wait_for_selector('.bh-form [name=user]')
        await page.fill('.bh-form [name=user]', '@ria.sings'); await page.click('.bh-form [data-b=beta_tester]'); await page.fill('.bh-form [name=note]', 'Thanks for testing!')
        await page.click('.bh-form [data-send]'); await page.wait_for_timeout(500)
        gv = await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'give_badge').map(c => c[1])")
        ok(gv and gv[0]['p_username'] == 'ria.sings' and gv[0]['p_badge'] == 'beta_tester', f'give a badge by username {gv}')
        msg = await page.inner_text('.bh-form [data-msg]'); ok('gets a notification to accept' in msg, msg)
        await snap(page, 'v173-give-badge.png')
        await page.locator('.sheet-close').last.click(); await page.wait_for_timeout(300)
        # an offer waiting on the My badges tab (accept screen)
        await page.evaluate("(()=>{ const r = window.LUMALAB_TEST_CLOUD; r.rpc = (orig => async (fn, a) => fn === 'my_badge_offers' ? { data: [{ badge: 'verified', name: 'Verified', category: 'verified', description: 'Identity confirmed by LumaLab', note: 'Welcome to LumaLab!', issued_at: new Date().toISOString(), issuer: 'jair' }], error: null } : orig(fn, a))(r.rpc); })()")
        await page.evaluate("import('./js/ui/badges.js').then(m => m.openBadges({ tab: 'mine' }))"); await page.wait_for_selector('.bdg-offer [data-accept]')
        await snap(page, 'v173-badge-accept.png')
        ok(await page.locator('.bdg-offer [data-decline]').count() == 1, 'offer card has Accept and Decline')
        await ctx.close()
        await b.close()
    bad = [e for e in errors if 'formsubmit' not in e.lower()]
    ok(not bad, f'no page errors {bad[:3]}')
    if fails: print('FAILED:', fails); raise SystemExit(1)
    print('V173 OK')

asyncio.run(main())
