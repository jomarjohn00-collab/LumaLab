// LumaLab 1.7.6 unit tests: cloud save snapshot + conditional writes, cloud delete cleanup, FLAC cloud audio,
// invitation answers, play-generation counter, version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

/* ---------- a small in-memory stand-in for supabase-js (only what cloud.js uses) ---------- */
function fakeSupabase() {
  const db = { projects: [], notifications: [], project_shares: [] }, files = {}, calls = [];
  let session = { user: { id: 'u1', email: 'me@x.io' } }, clock = 1000;
  const hooks = { beforeUpdate: null, onUpload: null, rpc: {} };
  const iso = () => new Date(Date.UTC(2026, 11, 28, 0, 0, 0, 0) + (clock += 1000)).toISOString();
  class Q {
    constructor(t) { this.t = t; this.f = []; this.op = 'select'; }
    select() { this.sel = true; return this; } eq(k, v) { this.f.push(r => r[k] === v); return this; } order() { return this; }
    or(expr) { const parts = expr.split(',').map(x => /^(\w+)\.eq\.(.*)$/.exec(x)).map(m => [m[1], m[2].replace(/^"|"$/g, '')]); this.or_ = expr; this.f.push(r => parts.some(([k, v]) => r[k] === v)); return this; }
    maybeSingle() { this.one = 'maybe'; return this; } single() { this.one = 'single'; return this; }
    insert(row) { this.op = 'insert'; this.row = row; return this; } update(p) { this.op = 'update'; this.patch = p; return this; } delete() { this.op = 'delete'; return this; }
    then(res, rej) { Promise.resolve().then(async () => { calls.push([this.t, this.op, this.or_]); res(await this.run()); }).catch(rej); }
    async run() {
      const T = db[this.t];
      if (this.op === 'insert') { if (T.some(x => x.id === this.row.id)) return { data: null, error: { message: 'duplicate key value violates unique constraint', code: '23505' } }; const r = { ...structuredClone(this.row), updated_at: iso() }; T.push(r); return { data: [{ updated_at: r.updated_at }], error: null }; }
      if (this.op === 'update' && hooks.beforeUpdate) { const h = hooks.beforeUpdate; hooks.beforeUpdate = null; await h(); }
      const rows = T.filter(r => this.f.every(f => f(r)));
      if (this.op === 'update') { for (const r of rows) Object.assign(r, structuredClone(this.patch), { updated_at: iso() }); return { data: rows.map(r => ({ updated_at: r.updated_at })), error: null }; }
      if (this.op === 'delete') { db[this.t] = T.filter(r => !rows.includes(r)); return { data: null, error: null }; }
      if (this.one) return { data: rows[0] ? structuredClone(rows[0]) : null, error: rows[0] || this.one === 'maybe' ? null : { message: 'not found' } };
      return { data: structuredClone(rows), error: null };
    }
  }
  return {
    db, files, calls, hooks, bump: (id, data) => { const r = db.projects.find(x => x.id === id); Object.assign(r, data || {}, { updated_at: iso() }); },
    auth: { getSession: async () => ({ data: { session } }), onAuthStateChange: () => ({}) },
    from: t => new Q(t),
    rpc: async (fn, a) => { calls.push(['rpc', fn, a]); const h = hooks.rpc[fn]; return h ? h(a) : { data: null, error: { message: `Could not find the function public.${fn}`, code: 'PGRST202' } }; },
    storage: { from: b => ({
      list: async (prefix, o = {}) => { const pre = `${b}/${prefix}/`; const names = [...new Set(Object.keys(files).filter(k => k.startsWith(pre)).map(k => k.slice(pre.length).split('/')[0]))].sort(); return { data: names.slice(o.offset || 0, (o.offset || 0) + (o.limit || 100)).map(name => ({ name })), error: null }; },
      upload: async (path, blob) => { files[`${b}/${path}`] = blob; await hooks.onUpload?.(path); return { data: {}, error: null }; },
      download: async path => (files[`${b}/${path}`] ? { data: files[`${b}/${path}`], error: null } : { data: null, error: { message: 'Object not found' } }),
      remove: async paths => { for (const p of paths) delete files[`${b}/${p}`]; return { data: paths, error: null }; },
    }) },
  };
}
const fake = fakeSupabase();
globalThis.window = { LUMALAB_TEST_CLOUD: fake, LUMALAB_CONFIG: {} };
const cloud = await import('../src/js/cloud.js');
const { store } = await import('../src/js/store/db.js');
const audio = new Map();
store.getAudio = async id => audio.get(id) || null; store.putAudio = async r => { audio.set(r.id, r); }; store.saveProject = async p => p;
const rec = (id, n = 4800, ch = 1, amp = 0.5) => ({ id, name: id, sampleRate: 48000, length: n, channels: Array.from({ length: ch }, (_, c) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = amp * Math.sin(i / (7 + c)); return a.buffer; }) });
const proj = (id, clips) => ({ id, name: 'Song ' + id, bpm: 100, tracks: [{ id: 't1', name: 'Vox', type: 'audio' }], clips: clips.map((a, i) => ({ id: 'c' + i, kind: 'audio', trackId: 't1', audioId: a, start: i, duration: 0.1 })) });

test('upload works on a snapshot: a clip added during the upload is not saved without its audio', async () => {
  audio.set('a1', rec('a1')); audio.set('a2', rec('a2'));
  const p = proj('p1', ['a1']);
  fake.hooks.onUpload = () => { fake.hooks.onUpload = null; p.clips.push({ id: 'late', kind: 'audio', trackId: 't1', audioId: 'a2', start: 5, duration: 1 }); };
  await cloud.projects.upload(p);
  const row = fake.db.projects.find(r => r.id === 'p1');
  assert.deepEqual(row.data.clips.map(c => c.audioId), ['a1'], 'the saved project is the state the audio was collected for');
  assert.equal(row.data.cloud, undefined, 'no device-local cloud metadata in the cloud copy');
  assert.ok(fake.files['audio/u1/p1/a1.flac'], 'audio uploaded as FLAC');
  assert.equal(p.cloud.rev, row.updated_at, 'the local copy remembers the server version');
  assert.equal(p.clips.length, 2, 'the live project keeps the new clip (it goes up with the next save)');
  await cloud.projects.upload(p);
  assert.ok(fake.files['audio/u1/p1/a2.flac'], 'next save uploads its audio');
});

test('conditional write: a save that lands between the check and the write is a conflict, not a silent overwrite', async () => {
  const p = proj('p2', []); await cloud.projects.upload(p);
  fake.hooks.beforeUpdate = async () => fake.bump('p2', { name: 'their edit' }); // someone else saves while we upload
  await assert.rejects(cloud.projects.upload(p), e => e.code === 'conflict');
  assert.equal(fake.db.projects.find(r => r.id === 'p2').name, 'their edit', 'their save is kept');
  await assert.rejects(cloud.projects.upload(p), e => e.code === 'conflict', 'and the next try still warns');
  await cloud.projects.upload(p, null, { force: true });
  assert.equal(fake.db.projects.find(r => r.id === 'p2').name, p.name, 'overwrite only when the user chose it');
});

test('a first save racing another first save of the same id is a conflict too', async () => {
  const p = proj('p3', []);
  fake.db.projects.push({ id: 'p3', owner: 'u1', name: 'other device', data: {}, updated_at: '2026-12-28T00:00:00.000Z' });
  await assert.rejects(cloud.projects.upload(p), e => e.code === 'conflict');
});

test('delete from cloud removes the project audio folder; orphan cleanup removes unused files only', async () => {
  audio.set('b1', rec('b1')); const p = proj('p4', ['b1']); await cloud.projects.upload(p);
  assert.ok(fake.files['audio/u1/p4/b1.flac']);
  const r = await cloud.projects.remove('p4');
  assert.equal(r.removed, 1); assert.ok(!Object.keys(fake.files).some(k => k.startsWith('audio/u1/p4/')), 'folder emptied');
  fake.files['audio/u1/p1/stale.bin'] = new Blob([new Uint8Array(4)]); fake.files['audio/u1/gone/x.flac'] = new Blob([new Uint8Array(4)]);
  const n = await cloud.projects.cleanupOrphans();
  assert.equal(n, 2); assert.ok(fake.files['audio/u1/p1/a1.flac'] && fake.files['audio/u1/p1/a2.flac'], 'audio in use is kept');
});

test('cloud audio: FLAC when lossless, raw container otherwise; STREAMINFO parsed', async () => {
  const e1 = await cloud.encodeAudioForCloud(rec('x', 9000, 2));
  assert.equal(e1.ext, 'flac'); const info = cloud.flacInfo(e1.bytes.buffer.slice(e1.bytes.byteOffset, e1.bytes.byteOffset + e1.bytes.byteLength));
  assert.deepEqual(info, { sampleRate: 48000, channels: 2, bitsPerSample: 24, samples: 9000 });
  assert.ok(e1.bytes.byteLength < 9000 * 2 * 4, 'smaller than raw float32');
  const hot = rec('h', 100, 1, 1.5); assert.equal(cloud.canFlac(hot), false, 'float overs stay exact in the raw container');
  assert.equal((await cloud.encodeAudioForCloud(hot)).ext, 'bin');
  assert.equal(cloud.canFlac(rec('m', 100, 3)), false, 'more than 2 channels → raw');
  const back = cloud.unpackAudio(cloud.packAudio(hot)); assert.equal(back.length, 100);
  assert.equal(cloud.flacInfo(new Uint8Array(50).buffer), null);
});

test('frozen-track audio is uploaded too, and a missing frozen render does not break a download', async () => {
  audio.set('f1', rec('f1')); const p = proj('p5', []); p.tracks[0].frozen = { audioId: 'f1' };
  await cloud.projects.upload(p); assert.ok(fake.files['audio/u1/p5/f1.flac']);
  audio.clear(); delete fake.files['audio/u1/p5/f1.flac'];
  fake.hooks.rpc.project_role = () => ({ data: 'owner', error: null });
  const d = await cloud.projects.download('p5'); assert.equal(d.tracks[0].frozen, null, 'plays live instead of silently');
});

test('invitation answers: 1.7.6 status, fallback to the 1.5 function, and a stale card is cleared', async () => {
  fake.hooks.rpc.respond_invite = a => ({ data: a.p_accept ? 'accepted' : 'declined', error: null });
  assert.equal(await cloud.respondToInvite('s1', true), 'accepted');
  fake.hooks.rpc.respond_invite = () => ({ data: 'already_answered', error: null });
  assert.equal(await cloud.respondToInvite('s1', false), 'already_answered');
  delete fake.hooks.rpc.respond_invite; // database without the 1.7.6 migration
  fake.db.notifications.push({ id: 'n1', user_id: 'u1', share_id: 's2', type: 'invite' });
  fake.hooks.rpc.respond_to_invite = () => ({ data: null, error: { message: 'You already answered this invitation', code: '22023' } });
  assert.equal(await cloud.respondToInvite('s2', true), 'already_answered');
  assert.equal(fake.db.notifications.length, 0, 'the app removed the stale invite notification itself');
  fake.hooks.rpc.respond_to_invite = () => ({ data: null, error: null });
  assert.equal(await cloud.respondToInvite('s3', false), 'declined');
});

test('e-mail invitations list only invitations TO me (not my own outgoing ones)', async () => {
  fake.db.project_shares.push({ id: 'i1', project_id: 'px', role: 'editor', status: 'pending', invitee_email: 'me@x.io' }, { id: 'i2', project_id: 'mine', role: 'editor', status: 'pending', invitee_email: 'friend@x.io', owner: 'u1' });
  fake.hooks.rpc.invite_project_name = () => ({ data: 'Duet', error: null });
  const rows = await cloud.shares.mine();
  assert.deepEqual(rows.map(r => r.id), ['i1']);
});

test('supabase-js is bundled (no CDN), PKCE everywhere, Google opens the system browser', () => {
  const c = read('src/js/cloud.js');
  assert.ok(!/cdn\.jsdelivr|esm\.sh|unpkg/.test(c), 'no runtime CDN import');
  assert.match(c, /import\('\.\.\/vendor\/supabase\.js'\)/); assert.match(c, /flowType: 'pkce'/);
  assert.match(read('src/vendor/supabase.js'), /supabase-js 2\.45\.4/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.dependencies['@capacitor/browser'], '@capacitor/browser installed for Google sign-in on Android');
  assert.ok(pkg.devDependencies['@supabase/supabase-js'], 'live-rls-audit dependency');
});

/* ---------- engine: play generation ---------- */
const { Engine } = await import('../src/js/audio/engine.js');
function fakeEngine() {
  const e = new Engine(); let prepares = 0, scheduled = 0;
  e.ctx = { currentTime: 0, state: 'running', resume: async () => { } };
  e.project = { tracks: [], clips: [], loop: null };
  e.graph = { sync() { }, trackLatency: () => 0, maxLatency: () => 0 };
  e._applyPre = () => { }; e._startMetro = () => { }; e._stopMetro = () => { }; e._startLoopWatch = () => { }; e._stopLoopWatch = () => { };
  let release; e.prepare = () => { prepares++; return new Promise(r => { release = r; }); };
  const realSchedule = e.play.bind(e);
  return { e, release: () => release?.(), get prepares() { return prepares; }, scheduled: () => scheduled, play: realSchedule };
}
test('double tap / Stop / seek while play() is still loading never starts two playbacks', async () => {
  const f = fakeEngine(), e = f.e;
  const p1 = e.play(0); assert.ok(e.busy && !e.playing, 'starting');
  const p2 = e.play(0); // second tap before the first finished loading
  await new Promise(r => setTimeout(r, 0)); f.release(); await p2; await p1;
  assert.equal(e.playing, true); assert.equal(e._gen, 2, 'one generation per play');
  e.stop(); assert.ok(!e.playing && !e.busy);
  // Stop pressed while loading wins
  const p3 = e.play(0); await new Promise(r => setTimeout(r, 0)); e.stop(); f.release(); await p3;
  assert.equal(e.playing, false, 'stop during prepare is honoured');
  // seek while loading moves the start instead of stacking another play
  const p4 = e.play(0); await new Promise(r => setTimeout(r, 0)); e.seek(12.5); f.release(); await p4;
  assert.ok(e.playing && e.from === 12.5, `starts from the seek position (${e.from})`);
  // toggle(): a tap while starting stops
  e.stop(); const p5 = e.toggle(0); assert.equal(e.toggle(), null); await new Promise(r => setTimeout(r, 0)); f.release(); await p5; assert.equal(e.playing, false);
});
test('loop swap and resync disconnect the old fade gains', () => {
  const src = read('src/js/audio/engine.js');
  assert.match(src, /s\.disconnect\(\); s\.fadeGain\?\.disconnect\(\); \} catch \{ \/\* \*\/ \} \}\n\s*this\.sources = this\.nextLoop\.sources/);
  assert.match(src, /_resync\(\)[\s\S]*?s\.onended = \(\) => \{ try \{ s\.disconnect\(\); s\.fadeGain\?\.disconnect\(\);/);
});
