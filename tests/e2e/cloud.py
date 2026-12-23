"""Account/cloud UI against an in-memory fake Supabase client (window.LUMALAB_TEST_CLOUD), plus Local-mode status.
Verifies the real UI code paths: sign up (verification message), sign in, profile save, upload a project with audio,
list it, invite a collaborator, sign out. Run: npm run build && python3 tests/e2e/cloud.py"""
import asyncio, http.server, threading, functools, sys, os
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8768
FAKE = r"""
(() => {
  const db = { profiles: [], projects: [], project_shares: [] }, files = {}; let session = null; const subs = [];
  const emit = ev => subs.forEach(f => f(ev, session));
  class Q { constructor(t) { this.t = t; this.f = []; this.op = 'select'; this.one = false; }
    select() { return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; }
    maybeSingle() { this.one = 'maybe'; return this; } single() { this.one = 'single'; return this; }
    insert(row) { this.op = 'insert'; this.row = row; return this; } upsert(row) { this.op = 'upsert'; this.row = row; return this; }
    delete() { this.op = 'delete'; return this; }
    then(res, rej) { try { res(this.run()); } catch (e) { rej(e); } }
    run() { const T = db[this.t];
      if (this.op === 'insert') { const r = { id: crypto.randomUUID(), created_at: new Date().toISOString(), status: 'pending', ...this.row }; if (T.some(x => x.project_id === r.project_id && x.invitee_email === r.invitee_email)) return { data: null, error: { message: 'duplicate key' } }; T.push(r); return { data: [r], error: null }; }
      if (this.op === 'upsert') { const i = T.findIndex(x => x.id === this.row.id); if (i >= 0) T[i] = { ...T[i], ...this.row }; else T.push({ ...this.row }); return { data: null, error: null }; }
      let rows = T.filter(r => this.f.every(f => f(r)));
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
    rpc: async (fn, a) => ({ data: fn === 'invite_project_name' ? 'X' : null, error: null }),
    storage: { from: b => ({
      list: async prefix => ({ data: Object.keys(files).filter(k => k.startsWith(b + '/' + prefix + '/')).map(k => ({ name: k.split('/').pop() })), error: null }),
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
        t = await page.inner_text('.account'); ok('Local mode' in t and 'unavailable' in t, 'Local mode explains that cloud + AI are off')
        ok(await page.is_disabled('[data-openai]'), 'AI button disabled in Local mode')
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
        await page.fill('.share [name=email]', 'friend@x.io'); await page.click('.share button.primary'); await page.wait_for_selector('.share [data-rv]')
        sh = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.project_shares[0]"); ok(sh['invitee_email'] == 'friend@x.io' and sh['project_id'] == pid and sh['role'] == 'editor', 'collaboration invite created')
        await page.click('.sheet-close'); await page.click('[data-out]'); await page.wait_for_selector('.auth'); ok(True, 'signed out')
        await b.close()
    if errors: print('PAGE ERRORS:\n' + '\n'.join(errors)); sys.exit(1)
    print('CLOUD OK')
asyncio.run(main())
