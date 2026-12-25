"""1.6.8 artist profiles in the real UI against an in-memory fake Supabase (window.LUMALAB_TEST_CLOUD): sign-up role
question, owner profile with badges, badge information, tabs, no audio-file upload (1.6.9: only Studio renders are published), edit profile with image cropping and
link validation, privacy / private account, follow requests, Discover filters, verification application, admin review
and badge management, report, and phone / tablet / desktop layouts without horizontal overflow.
The SQL rules themselves (owner by verified e-mail, who may grant badges, RLS) are tested in tests/sql/v168_profiles.test.sql.
Run: npm run build && python3 tests/e2e/v168.py   (SHOTS=dir saves screenshots)"""
import asyncio, http.server, threading, functools, sys, os, base64
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8771
SHOTS = os.environ.get('SHOTS')
def _png(w=300, h=200):  # a real gradient PNG, built without extra packages
    import zlib, struct
    raw = b''.join(b'\x00' + bytes(v for x in range(w) for v in (x * 255 // w, y * 255 // h, 120)) for y in range(h))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw)) + ch(b'IEND', b'')
PNG = _png()
FAKE = r"""
(() => {
  const now = new Date().toISOString();
  const owner = { id: 'u1', username: 'jomarjohn00', display_name: 'Jomar John Andres', avatar_url: null, cover_url: null, artist_name: null, accent_color: null,
    bio: 'Independent artist, singer, and music producer creating music and exploring new sounds through LumaLab.', visibility: 'public', invite_policy: 'everyone',
    musician_roles: ['singer', 'music_producer', 'beatmaker'], genres: ['OPM'], instruments: [], social_links: {}, featured_project: null, featured_track: 't1', created_at: '2026-12-01T00:00:00Z', verified: true };
  const ana = { id: 'u3', username: 'ana_sings', display_name: 'Ana Reyes', avatar_url: null, cover_url: null, artist_name: 'ANA', accent_color: '#14c8d8', bio: 'Vocalist from Cebu',
    visibility: 'followers', musician_roles: ['singer', 'songwriter'], genres: ['R&B'], instruments: ['Vocals'], social_links: { instagram: 'https://instagram.com/ana' }, created_at: '2026-10-01T00:00:00Z' };
  const db = { profiles: [owner, ana], projects: [], project_shares: [], notifications: [], follows: [], project_messages: [], project_invite_links: [], blocks: [], reports: [],
    profile_projects: [{ id: 't1', user_id: 'u1', kind: 'track', title: 'Liwanag', audio_url: 'https://example.invalid/liwanag.mp3', artwork_url: null, genre: 'OPM', description: 'First single', is_public: true, created_at: now },
                       { id: 'r1', user_id: 'u1', kind: 'credit', title: 'Album X', url: 'https://example.invalid/x', credit_role: 'Producer', is_public: true, created_at: now }],
    profile_settings: [], verification_requests: [], follow_requests: [{ requester: 'u4', target: 'u1', created_at: now }] };
  const badges = { u1: ['founder', 'verified_artist', 'verified_producer', 'verified_musician', 'official_creator'].map(b => ({ badge: b, issued_at: '2026-12-25T00:00:00Z' })), u3: [{ badge: 'rising_star', issued_at: '2026-12-20T00:00:00Z' }] };
  let session = null; const subs = []; const calls = []; const files = {};
  const emit = ev => subs.forEach(f => f(ev, session));
  const prof = (p, me) => ({ ...p, is_self: p.id === me, visible: p.id === me || p.visibility === 'public' || db.follows.some(f => f.follower === me && f.followee === p.id),
    follow_policy: p.id === 'u3' ? 'approval' : 'everyone', show_projects: true, show_followers: true, show_activity: true,
    followers: db.follows.filter(f => f.followee === p.id).length + (p.id === 'u1' ? 0 : 2), following: db.follows.filter(f => f.follower === p.id).length,
    published: db.profile_projects.filter(t => t.user_id === p.id).length, i_follow: db.follows.some(f => f.follower === me && f.followee === p.id),
    requested: !!window.__requested?.[p.id], follows_me: false, can_invite: p.id !== me, blocked_by_me: false, badges: badges[p.id] || [] });
  const RPC = {
    get_profile: a => { const p = db.profiles.find(x => x.username === a.p_username); return p ? prof(p, session?.user?.id) : null; },
    my_privileges: () => ({ owner: session?.user?.id === 'u1', admin: session?.user?.id === 'u1', role: session?.user?.id === 'u1' ? 'owner' : null }),
    sync_owner_privileges: () => session?.user?.id === 'u1',
    badges_of: a => (a.p_ids || []).flatMap(id => (badges[id] || []).map(b => ({ user_id: id, ...b }))),
    verified_users: a => (a.p_ids || []).filter(id => id === 'u1').map(id => ({ id })), am_i_app_admin: () => session?.user?.id === 'u1',
    profile_activity: () => [{ kind: 'posted_track', title: 'Liwanag', ref: 't1', at: now }, { kind: 'badge', title: 'Founder / Owner', ref: 'founder', at: now }, { kind: 'joined', title: null, ref: null, at: '2026-12-01T00:00:00Z' }],
    profile_projects: () => [{ id: 'p1', name: 'Demo session', updated_at: now, owner: 'u1', owner_username: 'jomarjohn00', kind: 'own' }],
    discover_profiles: a => db.profiles.filter(p => !a.p_filter || (a.p_filter === 'singers' && p.musician_roles.includes('singer')) || (a.p_filter === 'rising_star' && p.id === 'u3') || (a.p_filter === 'verified' && p.verified) || (a.p_filter === 'beatmakers' && p.musician_roles.includes('beatmaker')))
      .filter(p => !a.q || (p.username + ' ' + p.display_name + ' ' + (p.artist_name || '') + ' ' + p.genres.join(' ')).toLowerCase().includes(a.q.toLowerCase()))
      .map(p => ({ id: p.id, username: p.username, display_name: p.display_name, artist_name: p.artist_name, avatar_url: null, cover_url: null, accent_color: p.accent_color, musician_roles: p.musician_roles, genres: p.genres, verified: !!p.verified, i_follow: false, followers: 3, featured: p.id === 'u1' ? 'Liwanag' : null })),
    request_follow: a => { if (a.p_target === 'u3') { (window.__requested ||= {}).u3 = true; return 'requested'; } db.follows.push({ follower: session.user.id, followee: a.p_target }); return 'following'; },
    my_follow_requests: () => db.follow_requests.map(r => ({ id: r.requester, username: 'fan_one', display_name: 'Fan One', avatar_url: null, created_at: r.created_at })),
    respond_follow_request: a => { db.follow_requests = db.follow_requests.filter(r => r.requester !== a.p_requester); if (a.p_accept) db.follows.push({ follower: a.p_requester, followee: 'u1' }); return null; },
    badge_info: a => { const b = (badges[a.p_user] || []).find(x => x.badge === a.p_badge); return b ? { badge: a.p_badge, name: { founder: 'Founder / Owner', rising_star: 'Rising Star' }[a.p_badge] || a.p_badge, category: a.p_badge === 'founder' ? 'authority' : 'verified', issued_at: b.issued_at, status: 'active', issuer: 'LumaLab', description: 'test' } : null; },
    verification_queue: () => db.verification_requests.map(v => ({ ...v, username: 'jomarjohn00', display_name: 'Jomar', avatar_url: null })),
    review_verification: a => { const v = db.verification_requests.find(x => x.id === a.p_id); v.status = a.p_status; return { id: v.id, status: v.status }; },
    grant_badge: a => { (badges[a.p_user] ||= []).push({ badge: a.p_badge, issued_at: now }); return null; },
    revoke_badge: a => { badges[a.p_user] = (badges[a.p_user] || []).filter(b => b.badge !== a.p_badge); return null; },
    username_available: a => a.p_username !== 'ana_sings', list_follows: () => [], my_invitations: () => [], my_shared_projects: () => [], project_role: () => 'owner',
  };
  class Q { constructor(t) { this.t = t; this.f = []; this.op = 'select'; this.one = false; }
    select(c, o) { if (o?.head) this.head = true; return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; } limit() { return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; } is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    update(patch) { this.op = 'update'; this.patch = patch; return this; } maybeSingle() { this.one = 'maybe'; return this; } single() { this.one = 'single'; return this; }
    insert(row) { this.op = 'insert'; this.row = row; return this; } upsert(row) { this.op = 'upsert'; this.row = row; return this; } delete() { this.op = 'delete'; return this; }
    then(res, rej) { try { res(this.run()); } catch (e) { rej(e); } }
    run() { const T = db[this.t] ||= [];
      if (this.op === 'insert') { const r = { id: crypto.randomUUID(), created_at: new Date().toISOString(), status: 'pending', ...this.row }; T.push(r); return { data: [r], error: null }; }
      if (this.op === 'upsert') { const key = this.t === 'profile_settings' ? 'user_id' : 'id'; const i = this.row[key] ? T.findIndex(x => x[key] === this.row[key]) : -1; const r = { id: this.row.id || crypto.randomUUID(), created_at: new Date().toISOString(), ...this.row }; if (i >= 0) T[i] = { ...T[i], ...r }; else T.push(r); return { data: r, error: null }; }
      let rows = T.filter(r => this.f.every(f => f(r)));
      if (this.op === 'update') { rows.forEach(r => Object.assign(r, this.patch)); return { data: this.one ? rows[0] || null : rows, error: null }; }
      if (this.head) return { data: null, count: rows.length, error: null };
      if (this.op === 'delete') { db[this.t] = T.filter(r => !rows.includes(r)); return { data: null, error: null }; }
      if (this.one) return { data: rows[0] || null, error: null };
      return { data: rows, error: null }; } }
  window.LUMALAB_TEST_CLOUD = {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: cb => { subs.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
      signUp: async (a) => { calls.push(['signUp', a]); return { data: { user: { email: a.email }, session: null }, error: null }; },
      signInWithPassword: async ({ email }) => { session = { access_token: 't', user: { id: email.startsWith('ana') ? 'u3' : 'u1', email, email_confirmed_at: '2026-01-01' } }; emit('SIGNED_IN'); return { data: { session }, error: null }; },
      signOut: async () => { session = null; emit('SIGNED_OUT'); return { error: null }; },
      updateUser: async () => ({ data: {}, error: null }), resend: async () => ({ data: {}, error: null }), resetPasswordForEmail: async () => ({ data: {}, error: null }),
    },
    from: t => new Q(t),
    rpc: async (fn, a) => { calls.push([fn, a]); const r = RPC[fn]; return { data: r ? r(a || {}) : null, error: null }; },
    channel: undefined,
    storage: { from: b => ({ upload: async (path, blob) => { files[b + '/' + path] = blob; return { data: {}, error: null }; }, list: async () => ({ data: [], error: null }), getPublicUrl: path => ({ data: { publicUrl: 'https://example.invalid/' + b + '/' + path } }) }) },
    _db: db, _calls: calls, _files: files, _badges: badges,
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
    png = '/tmp/lumalab-v168.png'; open(png, 'wb').write(PNG)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page(viewport={'width': 412, 'height': 900})
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.add_init_script(FAKE)
        U = f'http://127.0.0.1:{PORT}/'
        calls = lambda fn: page.evaluate(f"window.LUMALAB_TEST_CLOUD._calls.filter(c => c[0] === '{fn}').map(c => c[1])")
        # ---- sign-up asks "What do you do in music?"
        await page.goto(U + '#account'); await page.wait_for_selector('.auth')
        await page.click('[data-mode=up]'); await page.wait_for_selector('[data-roles] [data-role=singer]')
        ok('what do you do in music?' in (await page.inner_text('.auth')).lower(), 'sign-up shows "What do you do in music?"')
        ok(await page.locator('[data-roles] [data-role]').count() == 25, 'all 25 roles offered, grouped')
        for r in ('rapper', 'drummer', 'beatmaker'): await page.click(f'[data-roles] [data-role={r}]')
        await page.click('[data-roles] [data-role=drummer]')  # toggle off again
        await page.fill('[name=username]', 'newbie'); await page.fill('[name=email]', 'n@b.co'); await page.fill('[name=password]', 'secret123'); await page.click('.auth button.primary'); await page.wait_for_timeout(500)
        su = await calls('signUp'); ok(su and su[0]['options']['data']['musician_roles'] == ['rapper', 'beatmaker'], f"selected roles sent with sign-up ({su[0]['options']['data'] if su else None})")
        # ---- owner signs in; the database (not the app) applies owner privileges
        await page.click('[data-mode=in]'); await page.wait_for_selector('[autocomplete=current-password]'); await page.fill('[name=email]', 'jomarjohn00@gmail.com'); await page.fill('[name=password]', 'x'); await page.click('.auth button.primary')
        await page.wait_for_selector('[data-artist-edit]'); await page.wait_for_timeout(400)
        ok(len(await calls('sync_owner_privileges')) >= 1, 'after sign-in the app asks the database to apply owner privileges')
        ok(await page.locator('.sheet-head:has-text("What do you do in music")').count() == 0, 'no role question when roles exist')
        # ---- owner profile
        await page.goto(U + '#/u/jomarjohn00'); await page.wait_for_selector('.ap-head .ap-name')
        head = await page.inner_text('.ap-head')
        ok('Jomar John Andres' in head and '@jomarjohn00' in head, 'display name + @username')
        for t in ('Singer', 'Music Producer', 'Beatmaker'): ok(t in head, f'role tag {t}')
        ok('Independent artist, singer, and music producer' in head and 'Joined' in head, 'bio + joined date')
        ok('Followers' in head and 'Following' in head and 'Published' in head, 'followers / following / published counts')
        names = await page.eval_on_selector_all('.ap-head h1 [data-badge-info]', 'e => e.map(x => x.dataset.badgeInfo)')
        ok(names == ['founder', 'verified_artist', 'verified_producer', 'verified_musician', 'official_creator'], f'owner badges beside the name {names}')
        for sel in ('[data-edit]', '[data-privacy]', '[data-share]', '[data-copy]', '[data-more]'): ok(await page.locator('.ap-head ' + sel).count() == 1, f'owner button {sel}')
        ok(await page.locator('.ap-head [data-report]').count() == 0 and await page.locator('.ap-head [data-pfollow]').count() == 0, 'no follow/report on your own profile')
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); await page.screenshot(path=f'{SHOTS}/v168-profile-phone.png', full_page=True)
        await page.click('.ap-head [data-badge-info=founder]'); await page.wait_for_selector('.bdg-info dd.ok')
        info = await page.inner_text('.bdg-info')
        ok(all(x in info for x in ('Founder / Owner', 'Platform authority', 'Issued by', 'LumaLab', 'Date issued', 'Active')), 'badge information panel: name, category, issuer, date, status')
        await page.click('.sheet-close'); await page.wait_for_timeout(250)
        # tabs
        for tab, want in (('overview', 'Liwanag'), ('music', 'First single'), ('projects', 'Demo session'), ('portfolio', 'Album X'), ('about', 'Music genres')):
            await page.click(f'.ap-tabs [data-tab={tab}]'); await page.wait_for_function(f"document.querySelector('[data-panel]').innerText.includes({want!r})", timeout=4000); ok(True, f'{tab} tab shows its content')
        await page.click('.ap-tabs [data-tab=overview]'); await page.wait_for_selector('.activity li'); ok('Published a song' in await page.inner_text('[data-panel]'), 'recent activity')
        # 1.6.9: the profile "Publish a song" audio-file upload is gone; only Studio renders can be published
        n_before = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profile_projects.length")
        await page.click('.ap-tabs [data-tab=music]'); await page.wait_for_selector('[data-add=track]')
        ok('Publish music' in await page.inner_text('[data-add=track]'), 'Music tab offers "Publish music" (from the Studio)')
        await page.click('[data-add=track]'); await page.wait_for_selector('.sheet'); await page.wait_for_timeout(400)
        sheet_txt = await page.inner_text('.sheet')
        ok(await page.locator('[data-pick-audio]').count() == 0 and await page.locator('[data-astate]').count() == 0, 'no audio-file picker on the profile')
        ok(await page.locator('.sheet input[type=file]').evaluate_all("els => els.filter(e => /audio|mp3|wav/i.test(e.accept || '')).length") == 0, 'no audio file input in the publish sheet')
        ok('Publish a song' not in sheet_txt, 'no "Publish a song" upload sheet')
        await page.click('.sheet-close'); await page.wait_for_timeout(250)
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profile_projects.length") == n_before and not any(k.startswith('tracks/') for k in await page.evaluate("Object.keys(window.LUMALAB_TEST_CLOUD._files)")), 'nothing uploaded or published from the profile')
        # ---- edit profile: crop, links, roles, accent
        await page.click('.ap-head [data-edit]'); await page.wait_for_selector('.edit-prof')
        async with page.expect_file_chooser() as fc: await page.click('.edit-prof [data-pick=cover]')
        await (await fc.value).set_files(png); await page.wait_for_selector('.crop canvas')
        ok('1500×500' in await page.inner_text('.crop'), 'cover crop preview at 1500×500')
        await page.fill('.crop [data-z]', '2'); await page.dispatch_event('.crop [data-z]', 'input'); await page.click('.crop [data-ok]')
        await page.wait_for_selector('.edit-prof [data-cover] img'); ok(any(k.startswith('avatars/u1/cover-') for k in await page.evaluate("Object.keys(window.LUMALAB_TEST_CLOUD._files)")), 'cropped cover uploaded')
        await page.fill('.edit-prof [name=artist_name]', 'Jomar'); await page.fill('.edit-prof [name=genres]', 'OPM, Hip-hop, opm')
        await page.click('.edit-prof [data-role=guitarist]'); await page.click('.edit-prof [data-acc="#9b5cf6"]')
        await page.fill('.edit-prof [name=soc_instagram]', 'http://insecure.example'); await page.click('.edit-prof button.primary'); await page.wait_for_timeout(300)
        ok('https' in await page.inner_text('#toast') and await page.locator('.edit-prof').count() == 1, 'non-https social link refused (sheet stays open)')
        await page.fill('.edit-prof [name=soc_instagram]', 'instagram.com/jomar'); await page.click('.edit-prof button.primary'); await page.wait_for_timeout(500)
        me = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profiles.find(p => p.id === 'u1')")
        ok(me['artist_name'] == 'Jomar' and me['genres'] == ['OPM', 'Hip-hop'] and 'guitarist' in me['musician_roles'] and me['accent_color'] == '#9b5cf6', 'profile fields saved and cleaned')
        ok(me['social_links'] == {'instagram': 'https://instagram.com/jomar'} and me['cover_url'].startswith('https://example.invalid/avatars/u1/cover-'), 'https link + cover saved')
        # ---- privacy: private account
        await page.click('.ap-head [data-privacy]'); await page.wait_for_selector('.sheet [data-blocked]')
        await page.click('.sheet .switch-row:has([name=private])'); await page.click('.sheet button.primary:has-text("Save")'); await page.wait_for_timeout(400)
        st = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profile_settings.at(-1)"); me = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.profiles.find(p => p.id === 'u1')")
        ok(st['follow_policy'] == 'approval' and me['visibility'] == 'followers', 'private account = followers-only profile + follow approval')
        # follow requests
        await page.click('.ap-head [data-more]'); await page.click('.popmenu button:has-text("Follow requests")'); await page.wait_for_selector('.sheet [data-acc]')
        await page.click('.sheet [data-acc]'); await page.wait_for_timeout(300); ok((await calls('respond_follow_request'))[-1] == {'p_requester': 'u4', 'p_accept': True}, 'accept a follow request')
        await page.click('.sheet-close'); await page.wait_for_timeout(250)
        # verification application
        await page.click('.ap-head [data-more]'); await page.click('.popmenu button:has-text("Apply for verification")'); await page.wait_for_selector('.sheet [name=reason]')
        await page.fill('.sheet [name=reason]', 'I release original music every month'); await page.click('.sheet button.primary:has-text("Send")'); await page.wait_for_timeout(300)
        ok(await page.evaluate("window.LUMALAB_TEST_CLOUD._db.verification_requests.length") == 0, 'application without an original-music link is refused')
        await page.fill('.sheet [name=music_links]', 'open.spotify.com/artist/jomar'); await page.click('.sheet button.primary:has-text("Send")'); await page.wait_for_timeout(400)
        v = await page.evaluate("window.LUMALAB_TEST_CLOUD._db.verification_requests[0]")
        ok(v and v['category'] == 'artist' and v['music_links'] == ['https://open.spotify.com/artist/jomar'], 'verification application sent')
        # admin review (privileges come from my_privileges(), i.e. the server)
        await page.click('.ap-head [data-more]'); await page.click('.popmenu button:has-text("verification requests")'); await page.wait_for_selector('.sheet [data-rv=approved]')
        await page.wait_for_timeout(350); await page.click('.sheet [data-rv=approved]'); await page.wait_for_selector('.sheet [data-ok]'); await page.wait_for_timeout(350); await page.click('.sheet [data-ok]'); await page.wait_for_timeout(400)
        ok((await calls('review_verification'))[-1]['p_status'] == 'approved', 'owner/admin approves an application')
        await page.click('.sheet-close'); await page.wait_for_timeout(250)
        # ---- someone else's (private, approval) profile
        await page.goto(U + '#/u/ana_sings'); await page.wait_for_selector('.ap-head .ap-name')
        ok(await page.locator('.ap-locked').count() == 1, 'private account: content hidden until approved')
        ok('Request to follow' in await page.inner_text('.ap-head [data-pfollow]'), 'Request to follow button')
        await page.click('.ap-head [data-pfollow]'); await page.wait_for_function("document.querySelector('.ap-head [data-pfollow]')?.innerText.includes('Requested')")
        ok(True, 'follow request sent → Requested')
        await page.click('.ap-head [data-report]'); await page.wait_for_selector('.sheet [name=reason]'); ok('Report @ana_sings' in await page.inner_text('.sheet-head'), 'Report user'); await page.click('.sheet-close'); await page.wait_for_timeout(250)
        await page.click('.ap-head [data-more]'); await page.click('.popmenu button:has-text("manage badges")'); await page.wait_for_selector('.bdg-admin')
        ok(await page.is_disabled('.bdg-admin [data-b=founder]'), 'Founder badge can never be granted from the app')
        await page.click('.bdg-admin .bdg-opt:has([data-b=verified_vocalist])'); await page.wait_for_timeout(400)
        ok((await calls('grant_badge'))[-1] == {'p_user': 'u3', 'p_badge': 'verified_vocalist', 'p_note': None}, 'admin issues a badge through grant_badge()')
        await page.click('.sheet-close'); await page.wait_for_timeout(250)
        # ---- Discover Artists
        await page.goto(U + '#people'); await page.wait_for_selector('.disc-card')
        ok(await page.locator('.disc-filters [data-filter]').count() == 11, 'Discover filters')
        await page.click('.disc-filters [data-filter=rising_star]'); await page.wait_for_function("document.querySelectorAll('.disc-card').length === 1")
        ok('ana_sings' in await page.inner_text('.disc-grid') and (await calls('discover_profiles'))[-1]['p_filter'] == 'rising_star', 'Rising Stars filter')
        await page.click('.disc-filters [data-filter=""]'); await page.fill('[data-q]', 'r&b'); await page.wait_for_function("document.querySelectorAll('.disc-card').length === 1 && document.querySelector('.disc-grid').innerText.includes('ana_sings')")
        ok(True, 'search by genre'); ok(await page.locator('.disc-card .bdg').count() >= 1, 'badges on Discover cards')
        # ---- layouts: phone, tablet, desktop
        for w, h, name in ((360, 780, 'phone'), (820, 1180, 'tablet'), (1366, 900, 'desktop')):
            await page.set_viewport_size({'width': w, 'height': h})
            for hsh, sel in (('#/u/jomarjohn00', '.ap-head .ap-name'), ('#people', '.disc-card')):
                await page.goto(U + hsh); await page.wait_for_selector(sel); await page.wait_for_timeout(250)
                over = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
                ok(over <= 1, f'{name} {w}px {hsh}: no horizontal overflow ({over})')
                if SHOTS: await page.screenshot(path=f"{SHOTS}/v168-{name}-{'profile' if 'u/' in hsh else 'discover'}.png")
        await b.close()
    if errors: print('PAGE ERRORS:\n' + '\n'.join(errors)); sys.exit(1)
    print('V168 OK')
asyncio.run(main())
