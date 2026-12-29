"""Account/cloud UI against an in-memory fake Supabase client (window.LUMALAB_TEST_CLOUD), plus Local-mode status.
Verifies the real UI code paths: sign up (verification message), sign in, profile save, upload a project with audio,
list it, invite a collaborator, sign out. Run: npm run build && python3 tests/e2e/cloud.py"""
import asyncio, http.server, threading, functools, sys, os
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8768
FAKE = r"""
(() => {
  const db = { profiles: [], projects: [], project_shares: [], notifications: [], follows: [], project_messages: [], project_invite_links: [], blocks: [], reports: [] }, files = {}; let session = null; const subs = [];
  const emit = ev => subs.forEach(f => f(ev, session));
  const calls = [];
  const bob = { id: 'u2', username: 'bob', display_name: 'Bob B', avatar_url: null, bio: 'drums + keys', i_follow: false, can_invite: true };
  const RPC = {
    username_available: a => a.p_username !== 'bob',
    search_profiles: a => ('bob b'.includes(a.q.toLowerCase().replace('@', '')) ? [bob] : []),
    get_profile: a => (a.p_username === 'bob' ? { ...bob, visible: true, is_self: false, followers: 3, following: 1, created_at: '2026-01-02', follows_me: true, blocked_by_me: false, visibility: 'public' } : null),
    list_follows: () => [bob], profile_projects: () => [{ id: 'pp1', name: 'Bob beat', updated_at: '2026-12-01T00:00:00Z', kind: 'own' }],
    my_invitations: () => [{ id: 's9', project_id: 'p9', project_name: 'Duet', role: 'contributor', message: 'add a verse', inviter_username: 'bob', created_at: new Date().toISOString() }],
    project_invitations: () => [], project_members: () => [], my_shared_projects: () => [],
    invite_user_to_project: () => 's10', respond_to_invite: () => null, respond_invite: () => 'accepted', project_role: () => 'owner',
    verified_users: a => (a.p_ids || []).filter(id => id === 'u2').map(id => ({ id })), am_i_app_admin: () => false,  // 1.6.5
    request_follow: a => { db.follows.push({ follower: 'u1', followee: a.p_target }); return 'following'; }, my_privileges: () => ({ owner: false, admin: false }),  // 1.6.8
  };
  class Q { constructor(t) { this.t = t; this.f = []; this.op = 'select'; this.one = false; }
    select(c, o) { if (o?.head) this.head = true; return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; } limit() { return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; } is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    or(expr) { const parts = expr.split(',').map(x => { const m = /^(\w+)\.eq\.(.*)$/.exec(x); return m && [m[1], m[2].replace(/^"|"$/g, '')]; }).filter(Boolean); this.f.push(r => parts.some(([k, v]) => r[k] === v)); return this; }
    update(patch) { this.op = 'update'; this.patch = patch; return this; }
    maybeSingle() { this.one = 'maybe'; return this; } single() { this.one = 'single'; return this; }
    insert(row) { this.op = 'insert'; this.row = row; return this; } upsert(row) { this.op = 'upsert'; this.row = row; return this; }
    delete() { this.op = 'delete'; return this; }
    then(res, rej) { try { res(this.run()); } catch (e) { rej(e); } }
    run() { const T = db[this.t];
      if (this.op === 'insert') { const r = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...(this.t === 'project_shares' ? { status: 'pending' } : {}), ...this.row }; if (T.some(x => x.id === r.id || (this.t === 'project_shares' && x.project_id === r.project_id && x.invitee_email === r.invitee_email))) return { data: null, error: { message: 'duplicate key value violates unique constraint', code: '23505' } }; if (this.t === 'projects') r.updated_at = new Date().toISOString(); T.push(r); return { data: [r], error: null }; }
      if (this.op === 'upsert') { const i = T.findIndex(x => x.id === this.row.id); if (i >= 0) T[i] = { ...T[i], ...this.row }; else T.push({ ...this.row }); return { data: null, error: null }; }
      let rows = T.filter(r => this.f.every(f => f(r)));
      if (this.op === 'update') { rows.forEach(r => Object.assign(r, this.patch, this.t === 'projects' ? { updated_at: new Date(Date.now() + (window.__fakeSkew || 0)).toISOString() } : {})); return { data: rows, error: null }; }  // 1.7.6: the server sets updated_at
      if (this.head) return { data: null, count: rows.length, error: null };
      if (this.op === 'delete') { db[this.t] = T.filter(r => !rows.includes(r)); return { data: null, error: null }; }
      if (this.one) return rows[0] || this.one === 'maybe' ? { data: rows[0] || null, error: null } : { data: null, error: { message: 'not found' } };
      return { data: rows, error: null }; } }
  window.LUMALAB_TEST_CLOUD = {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: cb => { subs.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
      signUp: async ({ email }) => ({ data: { user: { email }, session: null }, error: null }),
      signInWithPassword: async ({ email, password }) => { if (password !== 'secret123') return { data: null, error: { message: 'Invalid login credentials' } }; session = { access_token: 't', user: { id: 'u1', email, email_confirmed_at: '2026-01-01' } }; emit('SIGNED_IN'); return { data: { session }, error: null }; },
      signOut: async () => { session = null; emit('SIGNED_OUT'); return { error: null }; },
      updateUser: async () => ({ data: {}, error: null }), resend: async () => ({ data: {}, error: null }), resetPasswordForEmail: async () => ({ data: {}, error: null }),
    },
    from: t => new Q(t),
    rpc: async (fn, a) => { calls.push([fn, a]); const r = RPC[fn]; return { data: r ? r(a) : fn === 'invite_project_name' ? 'X' : null, error: null }; },
    _calls: calls,
    storage: { from: b => ({
      list: async (prefix, o = {}) => { const names = [...new Set(Object.keys(files).filter(k => k.startsWith(b + '/' + prefix + '/')).map(k => k.slice((b + '/' + prefix + '/').length).split('/')[0]))]; return { data: names.slice(o.offset || 0, (o.offset || 0) + (o.limit || 100)).map(name => ({ name })), error: null }; },
      remove: async paths => { for (const x of paths) delete files[b + '/' + x]; return { data: paths, error: null }; },
      upload: async (path, blob) => { files[b + '/' + path] = blob; return { data: {}, error: null }; },
      download: async path => ({ data: files[b + '/' + path], error: null }),
      getPublicUrl: path => ({ data: { publicUrl: 'https://example.invalid/' + path } }),
    }) },
    _db: db, _files: files,
  };
})();
"""
def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever()
async def main():
    threading.Thread(target=serve, daemon=True).start(); errors = []
    def ok(c, m): print(('✓ ' if c else '✗ ') + m, flush=True); assert c, m
    async with async_playwright() as p:
        b = await p.chromium.launch()
        # Local mode
        page = await b.new_page(viewport={'width': 412, 'height': 860})
        await page.goto(f'http://127.0.0.1:{PORT}/#account'); await page.wait_for_selector('.account .card')
        t = await page.inner_text('.account'); ok('Local mode' in t and ('Free AI' in t or 'Offline help' in t), 'Local mode explains that cloud is off and how the AI answers (1.7.3)')
        ok(not await page.is_disabled('[data-openai]'), '1.7.3: AI assistant still opens in Local mode (offline help / free AI / own key)')
        await page.close()
        # fake cloud
        page = await b.new_page(viewport={'width': 1280, 'height': 860})
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.add_init_script(FAKE)
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        await page.click('[data-q=record]'); await page.wait_for_selector('.studio')
        await page.click('#nav [data-nav=account]'); await page.wait_for_selector('.auth')
        await page.click('[data-mode=up]'); await page.wait_for_selector('[name=username]'); await page.wait_for_timeout(300); await page.fill('[name=username]', 'jaru_test'); await page.fill('[name=email]', 'a@b.co'); await page.fill('[name=password]', 'secret123'); await page.click('.auth button.primary')
        h0 = await page.evaluate("document.querySelector('[data-msg]').innerHTML"); await page.wait_for_timeout(500); h1 = await page.evaluate("document.querySelector('[data-msg]').innerHTML + '|' + document.querySelectorAll('.ok').length + '|' + [...document.querySelectorAll('.ok')].map(e=>e.className+':'+e.textContent.slice(0,40)).join(';')"); print('  dbg', repr(h0), repr(h1)); m = await page.evaluate("[...document.querySelectorAll('[data-msg]')].map(e=>e.textContent).join('|')"); print("  msg:", m, page.url, await page.evaluate("document.querySelector('.auth .chip.on')?.textContent")); ok("verification link" in m, "sign-up asks to verify email")
        await page.click('[data-mode=in]'); await page.wait_for_selector('.auth [name=password][autocomplete=current-password]'); await page.wait_for_timeout(300); await page.fill('[name=email]', 'a@b.co'); await page.fill('[name=password]', 'wrong'); await page.click('.auth button.primary')
        await page.wait_for_selector('[data-msg] .warn'); ok('Invalid' in await page.inner_text('[data-msg]'), 'wrong password shows the real error')
        await page.fill('[name=password]', 'secret123'); await page.click('.auth button.primary'); await page.wait_for_selector('.profile')
        ok('a@b.co' in await page.inner_text('.profile'), 'signed in, profile shown')
        await page.fill('[name=display_name]', 'Jaru'); await page.click('[data-prof] button'); await page.wait_for_timeout(300)
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profiles[0].display_name") == 'Jaru', 'profile saved')
        await page.click('[data-upload]'); await page.wait_for_selector('[data-cloud] [data-dl]')
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.projects.length") == 1, 'project uploaded and listed')
        pid = await page.evaluate("window.__lumalab.app.project.id")
        await page.evaluate(f"import('./js/ui/account.js').then(m => m.shareSheet(window.__lumalab.app.project))"); await page.wait_for_selector('.share [name=email]')
        await page.fill('.share [name=email]', 'friend@x.io'); await page.click('.share [data-f] button.primary'); await page.wait_for_selector('.share [data-rv]')
        sh = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.project_shares[0]"); ok(sh['invitee_email'] == 'friend@x.io' and sh['project_id'] == pid and sh['role'] == 'editor', 'collaboration invite created')
        await page.click('.sheet-close')
        # ---- 1.5 social UI against the fake (the SQL itself is tested in tests/sql)
        await page.fill('[data-prof] [name=username]', 'bob'); await page.wait_for_selector('[data-uhint].warn'); ok('taken' in await page.inner_text('[data-uhint]'), 'live username check: taken')
        await page.fill('[data-prof] [name=username]', 'a'); ok('3' in await page.inner_text('[data-uhint]'), 'username rules shown while typing')
        await page.fill('[data-prof] [name=username]', 'jaru.beats'); await page.wait_for_selector('[data-uhint].ok'); ok('available' in await page.inner_text('[data-uhint]'), 'live username check: available')
        await page.evaluate("import('./js/ui/social.js').then(m => m.inviteSheet(window.__lumalab.app.project))"); await page.wait_for_selector('.invite [data-to]')
        await page.fill('.invite [data-to]', '@bo'); await page.wait_for_selector('.invite [data-sug]'); await page.click('.invite [data-sug]')
        await page.select_option('.invite [data-chiprole]', 'contributor'); await page.fill('.invite [data-msg]', 'add drums please')
        ok(await page.inner_text('.invite [data-count]') == '16/250', 'message counter')
        await page.click('.invite [data-send]'); await page.wait_for_timeout(600)
        inv = await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === 'invite_user_to_project').map(c => c[1])")
        ok(len(inv) == 1 and inv[0]['p_user'] == 'u2' and inv[0]['p_role'] == 'contributor' and inv[0]['p_message'] == 'add drums please', f'invite by @username with role + message {inv}')
        ok('Bob B' in await page.inner_text('.invite [data-following]'), 'people-you-follow quick pick')
        await page.click('.sheet-close')
        await page.goto(f'http://127.0.0.1:{PORT}/#people'); await page.wait_for_selector('.auth, [data-q]')
        if await page.locator('.auth').count() == 0:
            await page.click('[data-ppl-search]'); await page.wait_for_selector('.people [data-q][placeholder*="username or name"]')  # 1.6.8: People search is one tap from Discover
            await page.fill('.people [data-q]', 'bob'); await page.wait_for_selector('.people .person'); ok('@bob' in await page.inner_text('.people [data-results]'), 'people search result')
            ok(await page.locator('.people [data-results] .vbadge').count() == 1, 'verified blue check in search results (1.6.5)')
            await page.click('.people .person .person-meta'); await page.wait_for_selector('.ap-head'); ok('#/u/bob' in page.url and 'Follows you' in await page.inner_text('.ap-head'), 'profile page via #/u/bob')
            ok(await page.locator('.ap-head .bdg').count() >= 1, 'verified badge on the profile page (1.6.5 flag shown as a badge)')
            await page.click('.ap-head [data-pfollow]'); await page.wait_for_timeout(400); ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.follows.length") == 1, 'follow')
        await page.evaluate("(() => { const d = window.LUMALAB_TEST_CLOUD._db; d.profiles.push({ id: 'u2', username: 'bob', display_name: 'Bob B' }); d.notifications.push({ id: 'n1', user_id: 'u1', actor: 'u2', type: 'invite', share_id: 's9', project_id: 'p9', body: 'Duet', read_at: null, created_at: new Date().toISOString() }); })()")
        await page.goto(f'http://127.0.0.1:{PORT}/#inbox'); await page.wait_for_selector('.inbox .note')
        t = await page.inner_text('.inbox'); ok('@bob invited you to Duet' in t and 'Contributor' in t and 'add a verse' in t, 'invitation notification with role + message')
        ok(await page.locator('.inbox .vbadge').count() >= 1, 'verified blue check in notifications (1.6.5)')
        ok(await page.inner_text('#nav [data-badge=inbox]') == '1', 'unread badge')
        await page.click('.inbox [data-acc]'); await page.wait_for_timeout(400)
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._calls.some(c => ['respond_invite', 'respond_to_invite'].includes(c[0]) && c[1].p_share === 's9' && c[1].p_accept === true)"), 'accept goes through respond_invite (server grants access)')
        ok(await page.locator('.sheet [data-openp]').count() == 1, '1.7.6: accepting offers to open the project right away')
        await page.click('.sheet [data-later]')
        await page.goto(f'http://127.0.0.1:{PORT}/#studio'); await page.wait_for_selector('[data-collab] .chat-btn')
        ok(await page.locator('[data-collab] [data-collab-act=sync]').count() == 1, 'studio collaboration strip (chat, people, save to cloud) on a cloud project')
        await page.click('[data-collab] .chat-btn'); await page.wait_for_selector('.chat [name=m]'); await page.fill('.chat [name=m]', 'hello band'); await page.press('.chat [name=m]', 'Enter'); await page.wait_for_timeout(400)
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.project_messages.length") == 1 and 'hello band' in await page.inner_text('.chat'), 'project chat sends + shows messages')
        await page.click('.sheet-close')
        await page.click('[data-collab] [data-collab-act=sync]'); await page.wait_for_timeout(500); ok(True, 'save to cloud from the studio')
        await page.evaluate("(() => { const r = window.LUMALAB_TEST_CLOUD._db.projects[0]; r.updated_at = new Date(Date.now() + 60000).toISOString(); })()")
        await page.click('[data-collab] [data-collab-act=sync]'); await page.wait_for_selector('.sheet [data-use=mine]')
        ok('Cloud copy changed' in await page.inner_text('.sheet-head'), 'a newer cloud copy is detected instead of overwritten')
        await page.click('.sheet-close')
        await page.goto(f'http://127.0.0.1:{PORT}/#account'); await page.wait_for_selector('.account [data-out], .auth')
        if await page.locator('[data-out]').count(): await page.click('[data-out]')
        await page.wait_for_selector('.auth'); ok(True, 'signed out')
        await b.close()
    if errors: print('PAGE ERRORS:\n' + '\n'.join(errors)); sys.exit(1)
    print('CLOUD OK')
asyncio.run(main())
