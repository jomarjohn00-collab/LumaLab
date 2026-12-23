// v1.5.0: MP4/video audio import (demuxer, ADTS, file rules), usernames, permissions, invites, routes, schema checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractMp4Audio, probeMp4, parseASC, adtsHeader, MediaError } from '../src/js/dsp/mp4demux.js';
import { MEDIA_ACCEPT, classifyMedia, validateMedia, memoryLimits, checkDuration, formatBytes, formatDuration, importErrorText, baseName, pcmBytes } from '../src/js/model/media.js';
import { usernameError, normalizeUsername, isValidUsername, can, canEditTrack, inviteAllowed, profileVisible, pushRecent, cloudConflict, storedSessionUsable, parseRoute, messageCounter, clampMessage, INVITE_MESSAGE_MAX, relTime } from '../src/js/model/social-rules.js';
import { createProject, createTrack, duplicateTrack, setTrackAuthor } from '../src/js/model/project.js';

/* ---------- a tiny ISO-BMFF writer so the demuxer is tested without ffmpeg ---------- */
const be32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = n => [(n >> 8) & 255, n & 255];
const str = s => [...s].map(c => c.charCodeAt(0));
const box = (type, ...parts) => { const body = parts.flat(); return [...be32(body.length + 8), ...str(type), ...body]; };
const full = (type, v, ...parts) => box(type, [v, 0, 0, 0], ...parts);
function mp4({ audio = true, video = true, frames = [], asc = [0x12, 0x10], moovFirst = false }) {
  const ftyp = box('ftyp', str('isom'), be32(0), str('isomiso2mp41'));
  const payload = frames.flat();
  const vidTrak = box('trak', box('mdia', full('mdhd', 0, be32(0), be32(0), be32(1000), be32(3000), [0, 0, 0, 0]), full('hdlr', 0, be32(0), str('vide'), be32(0), be32(0), be32(0), [0]), box('minf', box('stbl'))));
  const audTrak = mdatOffset => {
    const esds = full('esds', 0, [0x03, 25, 0, 1, 0], [0x04, 17, 0x40, 0x15, 0, 0, 0], be32(0), be32(0), [0x05, asc.length, ...asc], [0x06, 1, 2]);
    const mp4a = box('mp4a', [0, 0, 0, 0, 0, 0], be16(1), [0, 0, 0, 0, 0, 0, 0, 0], be16(2), be16(16), be16(0), be16(0), be32(44100 << 16), esds);
    const stbl = box('stbl', full('stsd', 0, be32(1), mp4a), full('stsz', 0, be32(0), be32(frames.length), ...frames.map(f => be32(f.length))),
      full('stsc', 0, be32(1), be32(1), be32(2), be32(1)), full('stco', 0, be32(Math.ceil(frames.length / 2)), ...Array.from({ length: Math.ceil(frames.length / 2) }, (_, i) => be32(mdatOffset + frames.slice(0, i * 2).flat().length))));
    return box('trak', box('mdia', full('mdhd', 0, be32(0), be32(0), be32(44100), be32(frames.length * 1024), [0, 0, 0, 0]), full('hdlr', 0, be32(0), str('soun'), be32(0), be32(0), be32(0), [0]), box('minf', stbl)));
  };
  const moovFor = off => box('moov', full('mvhd', 0, new Array(96).fill(0)), ...(video ? [vidTrak] : []), ...(audio ? [audTrak(off)] : []));
  if (moovFirst) { const len = moovFor(0).length; return Uint8Array.from([...ftyp, ...moovFor(ftyp.length + len + 8), ...box('mdat', payload)]); }
  return Uint8Array.from([...ftyp, ...box('mdat', payload), ...moovFor(ftyp.length + 8)]);
}
const reader = b => ({ size: b.length, read: async (o, n) => b.subarray(o, Math.min(b.length, o + n)) });

test('MP4 demuxer: AAC track -> ADTS frames, only the audio bytes are read (moov at the end and at the start)', async () => {
  const frames = [[1, 2, 3], [4, 5, 6, 7], [8], [9, 10]];
  for (const moovFirst of [false, true]) {
    const file = mp4({ frames, moovFirst }); let readBytes = 0;
    const r = { size: file.length, read: async (o, n) => { readBytes += n; return file.subarray(o, o + n); } };
    const x = await extractMp4Audio(r);
    assert.equal(x.codec, 'aac'); assert.equal(x.mime, 'audio/aac'); assert.equal(x.sampleRate, 44100); assert.equal(x.channels, 2); assert.equal(x.hasVideo, true);
    assert.equal(x.bytes.length, frames.flat().length + frames.length * 7);
    // walk the ADTS stream
    let o = 0, k = 0;
    while (o < x.bytes.length) { assert.equal(x.bytes[o], 0xff); assert.equal(x.bytes[o + 1] & 0xf6, 0xf0); const len = ((x.bytes[o + 3] & 3) << 11) | (x.bytes[o + 4] << 3) | (x.bytes[o + 5] >> 5); assert.deepEqual([...x.bytes.subarray(o + 7, o + len)], frames[k]); o += len; k++; }
    assert.equal(k, frames.length);
    assert.ok(x.duration > 0.09 && x.duration < 0.1);
  }
});

test('MP4 demuxer: a video without an audio track is reported as no-audio (not "unsupported")', async () => {
  await assert.rejects(extractMp4Audio(reader(mp4({ audio: false, frames: [[1]] }))), e => e instanceof MediaError && e.code === 'no-audio' && /no audio track/.test(e.message));
  const info = await probeMp4(reader(mp4({ audio: false, frames: [[1]] }))); assert.equal(info.hasVideo, true); assert.equal(info.audioTracks, 0);
});

test('MP4 demuxer: rejects non-MP4 bytes, truncated files and aborts on request', async () => {
  await assert.rejects(extractMp4Audio(reader(Uint8Array.from(str('RIFF....WAVEfmt ')))), e => e.code === 'not-mp4');
  const file = mp4({ frames: [[1, 2], [3, 4]] });
  await assert.rejects(extractMp4Audio(reader(file.subarray(0, 40))), e => ['no-index', 'not-mp4', 'truncated'].includes(e.code));
  const ac = new AbortController(); ac.abort();
  await assert.rejects(extractMp4Audio(reader(file), { signal: ac.signal }), e => e.code === 'aborted');
});

test('AAC config + ADTS header', () => {
  assert.deepEqual(parseASC(Uint8Array.of(0x12, 0x10)), { aot: 2, sfi: 4, rate: 44100, channels: 2 });
  assert.deepEqual(parseASC(Uint8Array.of(0x11, 0x88)), { aot: 2, sfi: 3, rate: 48000, channels: 1 });
  const h = adtsHeader(100, { aot: 2, sfi: 4, channels: 2 });
  assert.deepEqual([...h.subarray(0, 3)], [0xff, 0xf1, 0x50]);
  assert.equal(((h[3] & 3) << 11) | (h[4] << 3) | (h[5] >> 5), 107);
  assert.throws(() => adtsHeader(9000, { aot: 2, sfi: 4, channels: 2 }));
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
test('MP4/MOV made by ffmpeg: AAC and MP3 audio extract and decode (ffmpeg)', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lumalab-mp4-'));
  const mk = (name, args) => { execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, join(dir, name)]); return readFileSync(join(dir, name)); };
  const v = ['-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10'], a = r => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${r}`];
  const cases = [
    ['v.mp4', [...v, ...a(44100), '-t', '2', '-c:v', 'mpeg4', '-c:a', 'aac'], 'aac', 44100],
    ['v.mov', [...v, ...a(48000), '-t', '2', '-ac', '2', '-c:v', 'mpeg4', '-c:a', 'aac'], 'aac', 48000],
    ['fast.m4v', [...v, ...a(48000), '-t', '2', '-c:v', 'mpeg4', '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4'], 'aac', 48000],
    ['mp3.mp4', [...a(44100), '-t', '2', '-c:a', 'libmp3lame'], 'mp3', 44100],
  ];
  for (const [name, args, codec, rate] of cases) {
    let buf; try { buf = mk(name, args); } catch { continue; } // encoder missing in this ffmpeg build
    const x = await extractMp4Audio(reader(new Uint8Array(buf)));
    assert.equal(x.codec, codec, name); assert.equal(x.sampleRate, rate, name); assert.ok(Math.abs(x.duration - 2) < 0.1, name);
    const out = join(dir, name + (codec === 'aac' ? '.aac' : '.mp3')); writeFileSync(out, x.bytes);
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate', '-of', 'csv=p=0', out]).toString().trim();
    assert.equal(probe, `${codec},${rate}`, name);
    execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-']); // decodes cleanly
  }
  const silent = mk('silent.mp4', [...v, '-t', '1', '-c:v', 'mpeg4']);
  await assert.rejects(extractMp4Audio(reader(new Uint8Array(silent))), e => e.code === 'no-audio');
});

test('media rules: picker accepts audio AND video; classification; limits; messages', () => {
  assert.ok(MEDIA_ACCEPT.startsWith('audio/*,video/*'), 'Android picker shows Audio and Videos');
  for (const t of ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', '.mp4', '.mov', '.m4v', '.wav', '.mp3']) assert.ok(MEDIA_ACCEPT.split(',').includes(t), t);
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes(`accept="${MEDIA_ACCEPT}"`), 'index.html hidden importer uses the same accept list');
  assert.deepEqual(classifyMedia({ name: 'Lyrics Video.MP4', type: 'video/mp4' }), { kind: 'video', ext: 'mp4', mp4: true });
  assert.equal(classifyMedia({ name: 'clip.mov', type: '' }).kind, 'video');
  assert.equal(classifyMedia({ name: 'take.m4a', type: 'audio/mp4' }).kind, 'audio');
  assert.equal(classifyMedia({ name: 'take.m4a', type: 'audio/mp4' }).mp4, true);
  assert.equal(classifyMedia({ name: 'doc.pdf', type: 'application/pdf' }).kind, null);
  assert.equal(validateMedia({ name: 'a.mp4', type: 'video/mp4', size: 0 }).ok, false);
  assert.equal(validateMedia({ name: 'a.pdf', type: 'application/pdf', size: 10 }).ok, false);
  assert.equal(validateMedia({ name: 'huge.mp4', type: 'video/mp4', size: 3 * 2 ** 30 }).ok, false);
  assert.equal(validateMedia({ name: 'big.mp4', type: 'video/mp4', size: 150 * 2 ** 20 }).ok, true, '100+ MB videos are allowed');
  assert.ok(memoryLimits(2).wholeFileBytes < 150 * 2 ** 20, 'low-memory phones never read a 150 MB video whole');
  assert.ok(memoryLimits(2).maxMinutes < memoryLimits(8).maxMinutes);
  assert.equal(checkDuration(60, memoryLimits(2)), ''); assert.match(checkDuration(3600, memoryLimits(2)), /up to 15 minutes/);
  assert.equal(formatBytes(1536), '1.5 KB'); assert.equal(formatBytes(150 * 2 ** 20), '150 MB'); assert.equal(formatDuration(192.4), '3:12'); assert.equal(formatDuration(3725), '1:02:05');
  assert.match(importErrorText('x.mp4', { code: 'no-audio' }, 'video'), /no audio track/);
  assert.match(importErrorText('x.mp4', new Error('x'), 'video'), /audio codec isn't supported/);
  assert.equal(baseName('My Song (lyrics).mp4'), 'My Song (lyrics)');
  assert.equal(pcmBytes(60, 48000, 2), 60 * 48000 * 2 * 4);
});

test('usernames: 3–20, a–z 0–9 _ ., normalised, reserved names refused', () => {
  assert.equal(normalizeUsername('  @Jaru.Beats '), 'jaru.beats');
  for (const ok of ['jaru', 'jaru_beats', 'j.r.b', 'abc', 'a1234567890123456789']) assert.equal(usernameError(ok), '', ok);
  for (const bad of ['', 'ab', 'a'.repeat(21), 'has space', 'émile', 'dash-name', '.dot', 'under_', 'a..b', 'admin', 'LumaLab']) assert.ok(usernameError(bad), bad);
  assert.equal(isValidUsername('@JARU'), true);
});

test('permissions: owner / editor / contributor / viewer', () => {
  assert.ok(can('owner', 'invite') && can('owner', 'delete') && !can('owner', 'leave'));
  assert.ok(can('editor', 'save') && can('editor', 'editAll') && !can('editor', 'invite') && can('editor', 'leave'));
  assert.ok(can('contributor', 'save') && can('contributor', 'addTrack') && !can('contributor', 'editAll') && !can('contributor', 'editMaster'));
  assert.ok(can('viewer', 'read') && can('viewer', 'chat') && !can('viewer', 'save') && !can('viewer', 'addTrack'));
  assert.equal(can('stranger', 'read'), false);
  assert.ok(canEditTrack('contributor', 'u1', { createdBy: 'u1' }));
  assert.ok(!canEditTrack('contributor', 'u1', { createdBy: 'u2' }));
  assert.ok(!canEditTrack('contributor', 'u1', {}));
  assert.ok(canEditTrack('editor', 'u1', { createdBy: 'u2' }));
  assert.ok(!canEditTrack('viewer', 'u1', { createdBy: 'u1' }));
});

test('tracks remember their author only while signed in (contributor limits)', () => {
  const p = createProject('x');
  const a = createTrack(p, 'audio'); assert.equal(a.createdBy, undefined);
  setTrackAuthor('u1'); const b = createTrack(p, 'audio'); assert.equal(b.createdBy, 'u1');
  setTrackAuthor('u2'); const d = duplicateTrack(p, b.id); assert.equal(d.createdBy, 'u2', 'a duplicate belongs to whoever made it');
  setTrackAuthor(null); const e = duplicateTrack(p, b.id); assert.equal(e.createdBy, undefined);
});

test('invite policy, profile visibility, message limit, recent searches', () => {
  assert.ok(inviteAllowed({ policy: 'everyone' }));
  assert.ok(!inviteAllowed({ policy: 'nobody' }));
  assert.ok(!inviteAllowed({ policy: 'following', targetFollowsInviter: false }) && inviteAllowed({ policy: 'following', targetFollowsInviter: true }));
  assert.ok(!inviteAllowed({ policy: 'everyone', blocked: true }));
  assert.ok(profileVisible({ visibility: 'public' }) && !profileVisible({ visibility: 'private' }) && profileVisible({ visibility: 'private', isSelf: true }));
  assert.ok(!profileVisible({ visibility: 'followers' }) && profileVisible({ visibility: 'followers', viewerFollows: true }));
  assert.ok(!profileVisible({ visibility: 'public', blocked: true }));
  assert.equal(INVITE_MESSAGE_MAX, 250); assert.equal(clampMessage('x'.repeat(300)).length, 250); assert.equal(messageCounter('hey'), '3/250');
  assert.deepEqual(pushRecent(['b', 'A'], 'a'), ['a', 'b']);
  assert.equal(pushRecent(Array.from({ length: 10 }, (_, i) => 'q' + i), 'new').length, 8);
  assert.equal(relTime(Date.now() - 5000), 'now'); assert.equal(relTime(Date.now() - 3 * 3600e3), '3h');
});

test('cloud conflict detection (never silently overwrite a newer cloud copy)', () => {
  const t = '2026-12-23T10:00:00.000Z';
  assert.equal(cloudConflict(t, null), false, 'nothing in the cloud');
  assert.equal(cloudConflict(t, '2026-12-23T10:00:00+00:00'), false, 'same revision, different formatting');
  assert.equal(cloudConflict(t, '2026-12-23T10:05:00+00:00'), true, 'someone saved after us');
  assert.equal(cloudConflict(null, t), true, 'never synced here but a cloud copy exists');
  assert.equal(cloudConflict(Date.parse(t), '2026-12-23T10:00:00.500Z'), false, '1.3 syncedAt within a second');
  assert.equal(cloudConflict(Date.parse(t), '2026-12-23T10:01:00Z'), true, '1.3 syncedAt, newer cloud copy');
});

test('saved Google/e-mail session restores without asking again; routes', () => {
  const now = 1_800_000_000;
  assert.ok(storedSessionUsable(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: now - 100 }), now), 'expired access token but refreshable');
  assert.ok(storedSessionUsable({ access_token: 'a', expires_at: now + 600 }, now));
  assert.ok(!storedSessionUsable({ access_token: 'a', expires_at: now - 1 }, now));
  assert.ok(!storedSessionUsable('not json', now)); assert.ok(!storedSessionUsable(null, now));
  assert.ok(storedSessionUsable({ currentSession: { access_token: 'a', refresh_token: 'r' } }, now));
  assert.deepEqual(parseRoute('#/u/Jaru.Beats'), { view: 'profile', username: 'jaru.beats' });
  assert.deepEqual(parseRoute('#/join/abcDEF123_-xyz'), { view: 'join', token: 'abcDEF123_-xyz' });
  assert.deepEqual(parseRoute('#studio'), { view: 'studio' });
  assert.deepEqual(parseRoute(''), { view: 'home' });
});

test('Supabase SQL: migration is additive, enables RLS on every new table, and schema.sql includes it', () => {
  const mig = readFileSync(new URL('../supabase/migrations/20261223120000_v150_social.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.ok(schema.includes(mig.trim()), 'schema.sql ends with the 1.5 migration');
  for (const t of ['follows', 'blocks', 'reports', 'project_collaborators', 'project_invite_links', 'notifications', 'project_messages'])
    assert.match(mig, new RegExp(`alter table public\\.${t} enable row level security`), t);
  assert.doesNotMatch(mig, /drop table|drop column|truncate /i, 'no destructive statements');
  assert.match(mig, /create unique index if not exists profiles_username_lower_key on public\.profiles \(lower\(username\)\)/);
  assert.match(mig, /alter publication supabase_realtime add table public\.notifications/);
  assert.match(mig, /function public\.respond_to_invite\(p_share uuid, p_accept boolean\)/, '1.3 clients keep working');
  assert.doesNotMatch(mig, /create policy[^;]*on public\.project_collaborators for insert/i, 'membership only via accept / link RPCs');
});

test('UI identity: no BandLab references, no glass blur', () => {
  const css = readFileSync(new URL('../src/css/app.css', import.meta.url), 'utf8');
  const idx = css.indexOf('LumaLab 1.5 identity —'); assert.ok(idx > 0);
  const tail = css.slice(idx);
  assert.match(tail, /--bg: #000000; --bg-2: #090909; --card: #111111;[^;]*; --border: #252525/);
  assert.doesNotMatch(css, /blur\(/, 'no glass blur anywhere');
  for (const f of ['../README.md', '../src/js/ui/studio.js', '../src/js/ui/views.js', '../src/css/app.css'])
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /bandlab/i, f);
});
