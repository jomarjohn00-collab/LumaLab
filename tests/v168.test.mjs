// 1.6.8 artist profiles: pure rules + parity between the JS catalogues and the Supabase migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ROLE_GROUPS, ROLE_LABELS, cleanRoles, BADGES, sortBadges, canGrant, badgeName, VERIFY_CATEGORIES, VERIFY_BADGE, verificationError,
  normalizeLink, isHttpsUrl, cleanSocial, splitList, fmtCount, imageFileError, audioFileError, cropRect, followState, isHexColor, DISCOVER_FILTERS, PROFILE_TABS,
} from '../src/js/model/profile-rules.js';

const mig = readFileSync(new URL('../supabase/migrations/20261225120000_v168_profiles.sql', import.meta.url), 'utf8');
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

test('every musician role from the brief exists, grouped, and matches the database catalogue', () => {
  const want = ['Singer', 'Lead Vocalist', 'Backup Vocalist', 'Rapper', 'Songwriter', 'Vocal Producer', 'Guitarist', 'Bassist', 'Drummer', 'Pianist', 'Keyboardist', 'Violinist', 'Percussionist',
    'Music Producer', 'Beatmaker', 'Mixing Engineer', 'Mastering Engineer', 'Audio Engineer', 'Sound Designer', 'DJ', 'Composer', 'Independent Artist', 'Beginner Artist', 'Music Enthusiast', 'Music Creator'];
  assert.deepEqual(Object.values(ROLE_LABELS).sort(), want.sort());
  assert.deepEqual(ROLE_GROUPS.map(g => g[0]), ['vocalists', 'instrumentalists', 'production', 'other']);
  for (const [k, l] of Object.entries(ROLE_LABELS)) assert.ok(mig.includes(`('${k}', '${l}'`), `role ${k} in SQL`);
});

test('every badge from the brief exists with a distinct colour+shape and matches the database catalogue', () => {
  assert.equal(Object.keys(BADGES).length, 4 + 9 + 8 + 8); // 1.7.3: + Verified, Platform Authority (v173 migration)
  const mig173 = readFileSync(new URL('../supabase/migrations/20261229120000_v173_badges_bugs.sql', import.meta.url), 'utf8');
  for (const [k, [name, cat, color]] of Object.entries(BADGES)) assert.ok((mig + mig173).includes(`('${k}', '${name}', '${cat}', '${color}'`), `badge ${k} in SQL`);
  const sig = Object.entries(BADGES).map(([, [n, c, col, g]]) => `${c}|${col}|${g}`);
  assert.equal(new Set(sig).size, sig.length, 'no two badges look the same');
  assert.equal(badgeName('founder'), 'Founder / Owner');
});

test('roles: unknown dropped, duplicates removed, capped at 12', () => {
  assert.deepEqual(cleanRoles(['singer', 'hacker', 'singer', 'dj']), ['singer', 'dj']);
  assert.equal(cleanRoles(Object.keys(ROLE_LABELS)).length, 12);
});

test('badge order and who may grant what (mirrors grant_badge)', () => {
  assert.deepEqual(sortBadges(['spec_dj', 'verified_artist', 'founder', 'nope']).map(b => b.badge), ['founder', 'verified_artist', 'spec_dj']);
  assert.equal(canGrant('founder', { owner: true, admin: true }), false, 'founder never grantable');
  assert.equal(canGrant('moderator', { admin: true }), false, 'admins cannot appoint staff');
  assert.equal(canGrant('moderator', { owner: true }), true);
  assert.equal(canGrant('verified_artist', { admin: true }), true);
  assert.equal(canGrant('verified_artist', { role: 'moderator' }), false, 'moderators cannot verify');
  assert.equal(canGrant('rising_star', {}), false);
});

test('owner is decided by the database by confirmed e-mail — never by username in the app', () => {
  assert.match(mig, /lower\(email\) = 'jomarjohn00@gmail\.com' and email_confirmed_at is not null/);
  const app = ['ui/artist.js', 'social.js', 'ui/social.js', 'ui/account.js', 'model/profile-rules.js'].map(f => readFileSync(new URL('../src/js/' + f, import.meta.url), 'utf8')).join('\n');
  assert.ok(!/jomarjohn00@|['"`@]jomarjohn00['"`]/i.test(app.replace(/jomarjohn00-collab\.github\.io/g, '')), 'no owner e-mail/username hard-coded in the client');
  assert.ok(!/localStorage[^\n]*(owner|admin|founder)/i.test(app), 'no privileges from local storage');
  assert.ok(schema.includes(mig.trim()), 'schema.sql includes the 1.6.8 migration');
});

test('verification applications', () => {
  assert.deepEqual(VERIFY_CATEGORIES.map(c => c[1]), ['Artist', 'Producer', 'Musician', 'Vocalist', 'Songwriter', 'Audio Engineer']);
  for (const [k] of VERIFY_CATEGORIES) assert.ok(BADGES[VERIFY_BADGE[k]], k);
  const ok = { category: 'artist', artist_name: 'Ana', music_links: ['https://x.io/a'], portfolio_links: [], reason: 'I release music weekly' };
  assert.equal(verificationError(ok), '');
  assert.match(verificationError({ ...ok, music_links: [] }), /original music/);
  assert.match(verificationError({ ...ok, music_links: ['http://x.io'] }), /https/);
  assert.match(verificationError({ ...ok, reason: 'pls' }), /10 characters/);
  assert.match(verificationError({ ...ok, category: 'wizard' }), /category/);
});

test('links: https only', () => {
  assert.equal(normalizeLink('instagram.com/ana'), 'https://instagram.com/ana');
  assert.equal(normalizeLink('http://x.io'), '');
  assert.equal(normalizeLink('javascript:alert(1)'), '');
  assert.equal(isHttpsUrl('https://open.spotify.com/artist/1'), true);
  assert.deepEqual(cleanSocial({ instagram: 'instagram.com/a', x: 'javascript:1', 'Bad Key': 'https://a.io' }), { instagram: 'https://instagram.com/a' });
});

test('lists, counts, colours', () => {
  assert.deepEqual(splitList('OPM, R&B, opm,  , Hip-hop'), ['OPM', 'R&B', 'Hip-hop']);
  assert.equal(fmtCount(999), '999'); assert.equal(fmtCount(1500), '1.5K'); assert.equal(fmtCount(25000), '25K'); assert.equal(fmtCount(2.5e6), '2.5M');
  assert.ok(isHexColor('#e5342b')); assert.ok(!isHexColor('red'));
});

test('image and audio validation', () => {
  assert.equal(imageFileError({ type: 'image/png', size: 1e6 }), '');
  assert.match(imageFileError({ type: 'image/gif', size: 1e3 }), /JPG, PNG or WebP/);
  assert.match(imageFileError({ type: 'image/jpeg', size: 11 * 1024 * 1024 }), /10 MB/);
  assert.equal(audioFileError({ type: '', name: 'song.mp3', size: 5e6 }), '');
  assert.match(audioFileError({ type: 'video/mp4', name: 'x.mp4', size: 1 }), /MP3/);
  assert.match(audioFileError({ type: 'audio/mpeg', name: 'x.mp3', size: 30 * 1024 * 1024 }), /25 MB/);
});

test('crop rectangle keeps the aspect and stays inside the image', () => {
  const r = cropRect(4000, 3000, 3, 1, 0, 0); assert.equal(r.sw, 4000); assert.ok(Math.abs(r.sw / r.sh - 3) < 0.01); assert.equal(r.sx, 0);
  const sq = cropRect(4000, 3000, 1, 2, 1, -1); assert.equal(sq.sw, 1500); assert.equal(sq.sx + sq.sw, 4000); assert.equal(sq.sy, 0);
  for (const [z, x, y] of [[1, 9, 9], [5, -9, 9], [3, .3, -.7]]) { const c = cropRect(1200, 1800, 1, z, x, y); assert.ok(c.sx >= 0 && c.sy >= 0 && c.sx + c.sw <= 1200 && c.sy + c.sh <= 1800); }
});

test('follow button states', () => {
  assert.equal(followState({ is_self: true }), 'self');
  assert.equal(followState({ i_follow: true }), 'following');
  assert.equal(followState({ requested: true, follow_policy: 'approval' }), 'requested');
  assert.equal(followState({ follow_policy: 'approval' }), 'request');
  assert.equal(followState({ follow_policy: 'nobody' }), 'closed');
  assert.equal(followState({ follow_policy: 'everyone' }), 'follow');
});

test('discover filters and profile tabs from the brief', () => {
  assert.deepEqual(DISCOVER_FILTERS.slice(1).map(f => f[1]), ['Singers', 'Rappers', 'Guitarists', 'Drummers', 'Pianists', 'Producers', 'Beatmakers', 'DJs', 'Verified Artists', 'Rising Stars']);
  for (const [k] of DISCOVER_FILTERS.slice(1)) assert.ok(mig.includes(`'${k}'`), `filter ${k} handled in SQL`);
  assert.deepEqual(PROFILE_TABS.map(t => t[1]), ['Overview', 'Music', 'Projects', 'Portfolio', 'About']);
});
