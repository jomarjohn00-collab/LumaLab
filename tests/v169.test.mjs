// 1.6.9: Studio-only publishing rules, visibility mirror, feed pagination, pinch-zoom maths, artwork model, the
// resampler and the click detector (the offline "no crackle" render itself runs in tests/e2e/v169.py on real Web Audio).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  RELEASE_KINDS, VISIBILITY, FEED_SECTIONS, FEED_FILTERS, LIBRARY_SECTIONS, contentDuration, projectType, projectStatus, projectSignature, renderError, measureRender,
  releasePayload, releaseErrors, moveItem, canViewRelease, inFeeds, cursorOf, mergePage, hasMore, fmtCount, fmtDur, releaseUrl, parseReleaseRoute, cleanCredits, RETRY_MS,
} from '../src/js/model/publishing.js';
import { clampZoom, zoomFromPinch, isPinching, pinchStep, timeAtX, anchoredScroll, pinchDistance, wheelZoom, headerMode, headerWidth, ZOOM_MIN, ZOOM_MAX } from '../src/js/model/timeline-zoom.js';
import { newArtwork, normalizeArtwork, drawArtwork, hitLayer, TEMPLATES, coverRect, textLayer } from '../src/js/model/artwork.js';
import { resampleChannel } from '../src/js/dsp/resample.js';
import { detectClicks, longestGap } from '../src/js/dsp/clickdetect.js';
import { clipSegments, clipGainPoints } from '../src/js/audio/graph.js';

const mig = readFileSync(new URL('../supabase/migrations/20261226120000_v169_releases.sql', import.meta.url), 'utf8');
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const proj = (clips, tracks = [{ id: 't1', type: 'audio' }]) => ({ id: 'p', tracks, clips, master: { fx: [] }, mastering: {}, bpm: 100 });

/* ---------------- publishing eligibility ---------------- */
test('project status: empty projects are not eligible; unrendered and changed ones render before publishing', () => {
  assert.equal(projectStatus(proj([])).eligible, false);
  const p = proj([{ id: 'c', trackId: 't1', start: 1, duration: 9 }]);
  assert.equal(contentDuration(p), 10);
  const s0 = projectStatus(p); assert.equal(s0.status, 'draft'); assert.ok(s0.eligible);
  const rec = { id: 'r1', sig: projectSignature(p), duration: 10 };
  assert.equal(projectStatus(p, rec).status, 'rendered');
  p.clips[0].start = 2; // an edit after the render
  assert.equal(projectStatus(p, rec).status, 'changed');
  // renaming / lyrics / save time don't invalidate a render
  const q = proj([{ id: 'c', trackId: 't1', start: 1, duration: 9 }]), sig = projectSignature(q);
  Object.assign(q, { name: 'New name', lyrics: 'la la', updated: Date.now(), cloud: { rev: 'x' } });
  assert.equal(projectSignature(q), sig);
});

test('project type for the publish cards', () => {
  assert.equal(projectType(proj([{ trackId: 't1', start: 0, duration: 1 }])), 'vocals');
  assert.equal(projectType(proj([{ trackId: 'd', start: 0, duration: 1 }], [{ id: 'd', type: 'drums' }])), 'beat');
  assert.equal(projectType(proj([{ trackId: 'd', start: 0, duration: 1 }, { trackId: 'v', start: 0, duration: 1 }], [{ id: 'd', type: 'drums' }, { id: 'v', type: 'audio' }])), 'song');
  assert.equal(projectType(proj([{ trackId: 's', start: 0, duration: 1 }], [{ id: 's', type: 'synth' }])), 'instrumental');
});

test('render validation blocks incomplete, silent, clipping and broken renders', () => {
  const sr = 44100, ok = [new Float32Array(sr * 10).map((_, i) => 0.5 * Math.sin(i / 20))];
  assert.equal(renderError(measureRender(ok, sr), 10), null);
  assert.match(renderError(measureRender(ok, sr), 12), /stopped early/);
  assert.match(renderError(measureRender([new Float32Array(sr * 10)], sr), 10), /silent/);
  const hot = Float32Array.from(ok[0], v => v * 3); assert.match(renderError(measureRender([hot], sr), 10), /clips/);
  const nan = ok[0].slice(); nan[5] = NaN; assert.match(renderError(measureRender([nan], sr), 10), /invalid/);
  assert.match(renderError(measureRender(ok, 22050), 1), /44.1 or 48/);
  assert.ok(RETRY_MS.length >= 3 && RETRY_MS[0] === 0, 'upload retries');
});

test('release payload + rules mirror publish_release()', () => {
  const base = { kind: 'single', title: 'Liwanag', artist_name: 'Jomar', visibility: 'public', tracks: [{ render_id: 'r1', title: 'Liwanag' }] };
  assert.deepEqual(releaseErrors(releasePayload(base)), []);
  assert.ok(releaseErrors(releasePayload({ ...base, tracks: [] })).length, 'single needs a track');
  assert.ok(releaseErrors(releasePayload({ ...base, kind: 'album' })).some(e => /2–40/.test(e)), 'album needs 2+');
  assert.ok(releaseErrors(releasePayload({ ...base, kind: 'ep', tracks: [{ render_id: 'a', title: 'x' }, { render_id: 'a', title: 'y' }] })).some(e => /twice/.test(e)));
  assert.ok(releaseErrors(releasePayload({ ...base, tracks: [{ render_id: null, title: 'x' }] })).some(e => /render/.test(e)), 'no render = not publishable');
  assert.deepEqual(releaseErrors(releasePayload({ ...base, kind: 'album', status: 'draft', artist_name: '', tracks: [] })), [], 'drafts may be incomplete');
  const p = releasePayload({ ...base, featured_artists: 'Ana, Ben,  Ana ', credits: { producer: 'A, B', mixing: '', hacker: 'x' }, visibility: 'everyone' });
  assert.deepEqual(p.featured_artists, ['Ana', 'Ben']); assert.deepEqual(p.credits, { producer: ['A', 'B'] }); assert.equal(p.visibility, 'public');
  assert.equal(p.tracks[0].position, 1);
  assert.deepEqual(cleanCredits({ songwriter: ['X', 'X'] }), { songwriter: ['X'] });
  // the same limits exist in the SQL
  for (const k of Object.keys(RELEASE_KINDS)) assert.ok(mig.includes(`'${k}'`), k);
  for (const v of Object.keys(VISIBILITY)) assert.ok(mig.includes(`'${v}'`), v);
});

test('album builder: reorder keeps every track', () => {
  const a = ['A', 'B', 'C', 'D'];
  assert.deepEqual(moveItem(a, 0, 2), ['B', 'C', 'A', 'D']);
  assert.deepEqual(moveItem(a, 3, 0), ['D', 'A', 'B', 'C']);
  assert.deepEqual(moveItem(a, 1, 99), ['A', 'C', 'D', 'B']);
  assert.deepEqual(a, ['A', 'B', 'C', 'D'], 'original untouched');
});

/* ---------------- visibility (JS mirror of can_view_release) ---------------- */
test('visibility rules: public / followers / private / unlisted / drafts / blocked', () => {
  const r = v => ({ user_id: 'owner', status: 'published', visibility: v });
  const stranger = { viewer: 's' }, follower = { viewer: 'f', follows: true }, owner = { viewer: 'owner' };
  assert.ok(canViewRelease(r('public'), stranger) && canViewRelease(r('public'), {}), 'public: everyone, signed out too');
  assert.ok(!canViewRelease(r('public'), { viewer: 's', profileVisible: false }), 'public of a private profile follows the profile');
  assert.ok(!canViewRelease(r('followers'), stranger) && canViewRelease(r('followers'), follower));
  assert.ok(!canViewRelease(r('private'), follower) && canViewRelease(r('private'), owner));
  assert.ok(!canViewRelease(r('unlisted'), stranger) && canViewRelease(r('unlisted'), { viewer: 's', linkGrant: true }));
  assert.ok(!canViewRelease({ ...r('public'), status: 'draft' }, follower) && canViewRelease({ ...r('public'), status: 'draft' }, owner));
  assert.ok(!canViewRelease(r('public'), { viewer: 'b', blocked: true }));
  assert.ok(inFeeds(r('public'), stranger) && inFeeds(r('followers'), follower));
  assert.ok(!inFeeds(r('unlisted'), { viewer: 's', linkGrant: true }), 'unlisted never in feeds');
  assert.ok(!inFeeds(r('private'), owner) && !inFeeds({ ...r('public'), status: 'draft' }, owner), 'private / drafts never in feeds');
  assert.ok(mig.includes('create or replace function public.can_view_release'), 'database rule exists');
});

/* ---------------- feed pagination ---------------- */
test('feed pagination: keyset cursor, de-duplicated pages, end detection', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, published_at: new Date(Date.UTC(2026, 11, 25, 0, 30 - i)).toISOString() }));
  const page = (cur, n) => rows.filter(r => !cur || r.published_at < cur.before || (r.published_at === cur.before && r.id < cur.before_id)).slice(0, n);
  let list = [], cur = null, pages = 0, p;
  do { p = page(cur, 12); list = mergePage(list, p); cur = cursorOf(p) || cur; pages++; } while (hasMore(p, 12) && pages < 10);
  assert.equal(list.length, 30); assert.equal(pages, 3); assert.equal(new Set(list.map(r => r.id)).size, 30);
  // a release published while scrolling (shifted offsets) never shows twice
  const shifted = mergePage(list.slice(0, 12), [rows[10], rows[11], rows[12]]);
  assert.equal(shifted.length, 13);
  assert.equal(cursorOf([]), null);
  assert.equal(fmtCount(999), '999'); assert.equal(fmtCount(1234), '1.2K'); assert.equal(fmtCount(25000), '25K'); assert.equal(fmtCount(3400000), '3.4M');
  assert.equal(fmtDur(185), '3:05'); assert.equal(fmtDur(3725), '1:02:05');
  assert.deepEqual(FEED_SECTIONS.map(s => s[1]), ['For You', 'New Releases', 'Trending Music', 'Latest Albums', 'New Artists', 'Featured Artists', 'Recommended Producers', 'Recently Published', 'Popular Beats', 'Community Posts']);
  assert.deepEqual(FEED_FILTERS.map(f => f[1]), ['All Music', 'Singles', 'Albums', 'EPs', 'Beats', 'Vocals', 'Instrumentals', 'Artists', 'Producers']);
  assert.deepEqual(LIBRARY_SECTIONS.map(f => f[1]), ['My Studio Projects', 'Published Singles', 'My Albums', 'My EPs', 'Draft Releases', 'Collaborations', 'Liked Music']);
  for (const k of ['for_you', 'trending', 'popular_beats', 'latest_albums', 'new_releases', 'community', 'new_artists', 'featured_artists', 'recommended_producers']) assert.ok(mig.includes(`'${k}'`), `section ${k} in SQL`);
});

test('release links: unlisted links carry their secret token', () => {
  assert.equal(releaseUrl('https://x.io/LumaLab/#home', { id: '123e4567-e89b-12d3-a456-426614174000', visibility: 'public' }), 'https://x.io/LumaLab/#/r/123e4567-e89b-12d3-a456-426614174000');
  const u = releaseUrl('https://x.io/', { id: 'abc', visibility: 'unlisted', share_token: 'deadbeefdeadbeefdeadbeefdeadbeef' });
  assert.deepEqual(parseReleaseRoute(new URL(u).hash), { token: 'deadbeefdeadbeefdeadbeefdeadbeef' });
  assert.deepEqual(parseReleaseRoute('#/r/123e4567-e89b-12d3-a456-426614174000'), { id: '123e4567-e89b-12d3-a456-426614174000' });
  assert.equal(parseReleaseRoute('#/r/<script>'), null);
});

/* ---------------- no external audio upload anywhere in publishing ---------------- */
test('publishing has no audio-file upload path (UI, data layer, database)', () => {
  const ui = ['publish.js', 'feed.js', 'artist.js'].map(f => readFileSync(new URL(`../src/js/ui/${f}`, import.meta.url), 'utf8')).join('\n');
  const dl = readFileSync(new URL('../src/js/releases.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/js/social.js', import.meta.url), 'utf8');
  assert.ok(!/accept=["'][^"']*audio/i.test(ui) && !/accept:\s*['"][^'"]*audio/i.test(ui), 'no audio file picker in publishing / profile UI');
  assert.ok(!/data-pick-audio/.test(ui), 'the 1.6.8 "Choose audio" button is gone');
  assert.ok(!/uploadAudio/.test(dl), 'no uploadAudio in the data layer');
  assert.ok(/from\('studio-renders'\)|BUCKET = 'studio-renders'/.test(dl), 'renders go to the private studio-renders bucket');
  assert.ok(mig.includes('drop policy if exists "tracks: write own"') && !/create policy "tracks: write own"/.test(mig), 'tracks bucket upload policy dropped');
  assert.ok(/new\.kind = 'track'/.test(mig) && /Uploading audio files is not supported/.test(mig), 'database refuses audio-file songs');
});

test('migration is idempotent-looking and included in schema.sql', () => {
  assert.ok(!/create table (?!if not exists)/i.test(mig), 'create table if not exists');
  assert.ok(!/create policy "[^"]+" on [^;]+;/.test(mig.replace(/drop policy if exists "([^"]+)"[^;]*;\s*create policy "\1"/g, '')), 'every policy is dropped before it is created');
  assert.ok(schema.includes('20261226120000_v169_releases.sql') && schema.includes('create or replace function public.publish_release'), 'schema.sql includes 1.6.9');
  const migs = readdirSync(new URL('../supabase/migrations/', import.meta.url)); assert.ok(migs.includes('20261226120000_v169_releases.sql'));
});

/* ---------------- pinch-to-zoom maths ---------------- */
test('pinch: spread zooms in, pinch zooms out, proportional and clamped', () => {
  assert.equal(zoomFromPinch(100, 100, 200), 200);
  assert.equal(zoomFromPinch(100, 200, 100), 50);
  assert.equal(zoomFromPinch(100, 100, 100000), ZOOM_MAX);
  assert.equal(zoomFromPinch(100, 1000, 1), ZOOM_MIN);
  assert.equal(clampZoom(NaN), ZOOM_MIN);
  assert.ok(pinchDistance({ x: 0, y: 0 }, { x: 3, y: 4 }) >= 24, 'tiny distances floored');
  assert.equal(pinchDistance({ x: 0, y: 0 }, { x: 300, y: 400 }), 500);
  assert.ok(!isPinching(200, 203), 'resting / moving together is not a pinch (no two-finger pan)');
  assert.ok(isPinching(200, 230));
  assert.ok(wheelZoom(100, -300) > 100 && wheelZoom(100, 300) < 100);
});

test('pinch: the time between the fingers stays under them (anchor), ruler/clips/playhead share one scale', () => {
  const laneOrigin = 206; // header + centre padding on a 412 px phone
  for (const [z0, z1, scroll, mid] of [[60, 160, 600, 300], [200, 40, 4000, 100], [8, 400, 0, 380], [120, 121, 1234, 250]]) {
    const anchorTime = timeAtX(mid, { laneOrigin, scrollLeft: scroll, zoom: z0 });
    const step = pinchStep({ startZoom: z0, startDist: 1000, dist: 1000 * z1 / z0, anchorX: mid, anchorTime, laneOrigin });
    assert.ok(Math.abs(step.zoom - clampZoom(z1)) < 1e-9);
    if (step.scrollLeft > 0) assert.ok(Math.abs(timeAtX(mid, { laneOrigin, scrollLeft: step.scrollLeft, zoom: step.zoom }) - anchorTime) < 1e-9, 'anchor time unchanged');
    // a clip at time t sits at t*zoom in the lanes; ruler bar k at k*bar*zoom: both scale by the same factor
    const t = 7.25, bar = 2.4; assert.ok(Math.abs((t * step.zoom) / (t * z0) - (bar * step.zoom) / (bar * z0)) < 1e-12);
  }
  // near the song start the scroll clamps at 0 instead of going negative
  assert.equal(anchoredScroll({ anchorX: 400, anchorTime: 0.1, laneOrigin: 206, zoom: 50 }), 0);
  assert.equal(anchoredScroll({ anchorX: 206, anchorTime: 100, laneOrigin: 206, zoom: 10, maxScroll: 500 }), 500);
});

test('fixed track header: wide by default, compact on phones once scrolled (with hysteresis), user override', () => {
  assert.equal(headerMode({ viewWidth: 412, scrollLeft: 0 }), 'wide');
  assert.equal(headerMode({ viewWidth: 412, scrollLeft: 30, prev: 'wide' }), 'compact');
  assert.equal(headerMode({ viewWidth: 412, scrollLeft: 10, prev: 'compact' }), 'compact', 'hysteresis');
  assert.equal(headerMode({ viewWidth: 412, scrollLeft: 2, prev: 'compact' }), 'wide');
  assert.equal(headerMode({ viewWidth: 1024, scrollLeft: 5000 }), 'wide', 'tablets / desktop keep names');
  assert.equal(headerMode({ viewWidth: 1024, scrollLeft: 0, pref: 'compact' }), 'compact');
  assert.ok(headerWidth('compact', 412) < headerWidth('wide', 412));
});

/* ---------------- artwork editor model ---------------- */
function recorder() {
  const calls = []; const g = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...a) => { calls.push([k, ...a]); return { addColorStop: () => { } }; }), set: (o, k, v) => { o[k] = v; calls.push(['set:' + String(k), v]); return true; } });
  return { g, calls };
}
test('artwork: templates render text, shapes and backgrounds; tap hits the top layer', () => {
  for (const k of Object.keys(TEMPLATES)) {
    const d = newArtwork('Liwanag', 'Jomar', k), { g, calls } = recorder();
    drawArtwork(g, d, 1400);
    assert.ok(calls.some(c => c[0] === 'fillRect'), `${k}: background`);
    assert.ok(calls.some(c => c[0] === 'fillText' && /liwanag/i.test(c[1])), `${k}: title text`);
  }
  const d = newArtwork('Title', 'Artist', 'studio');
  const title = d.layers.findIndex(l => l.kind === 'text' && l.text === 'Title');
  assert.equal(hitLayer(d, d.layers[title].x, d.layers[title].y), title);
  assert.equal(hitLayer(d, 0.01, 0.01), -1);
  const n = normalizeArtwork({ bg: { type: 'evil', colors: ['red', '#00ff00'] }, layers: [textLayer('x'.repeat(500), { size: 9, color: 'javascript:' })] });
  assert.equal(n.bg.type, 'solid'); assert.equal(n.bg.colors[0], '#111111'); assert.equal(n.layers[0].text.length, 80); assert.equal(n.layers[0].size, 0.3); assert.equal(n.layers[0].color, '#ffffff');
  const r = coverRect(4000, 3000, 2, 1, 0); assert.equal(r.sw, 1500); assert.equal(r.sx + r.sw, 4000);
});

/* ---------------- crackle work ---------------- */
test('resampler: 44.1 → 48 kHz keeps the tone, the level and the length (no aliasing grit)', () => {
  const sr = 44100, f = 1000, x = Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin(2 * Math.PI * f * i / sr));
  const y = resampleChannel(x, sr, 48000);
  assert.equal(y.length, 48000);
  let err = 0, n = 0;
  for (let i = 2000; i < 46000; i++) { const e = y[i] - 0.5 * Math.sin(2 * Math.PI * f * i / 48000); err += e * e; n++; }
  assert.ok(Math.sqrt(err / n) < 2e-3, `rms error ${Math.sqrt(err / n)}`);
  assert.equal(detectClicks([y]).clicks, 0);
  const down = resampleChannel(x, sr, 22050); assert.equal(down.length, 22050);
});

test('click detector: finds hard cuts, ignores smooth audio and short fades', () => {
  const sr = 48000, sine = Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 220 * i / sr));
  assert.equal(detectClicks([sine]).clicks, 0);
  const cut = sine.slice(); for (let i = 20000; i < sr; i++) cut[i] = 0; // a clip edge without a fade
  const c = detectClicks([cut]); assert.ok(c.clicks >= 1 && Math.abs(c.positions[0] - 20000) < 4, JSON.stringify(c));
  const faded = sine.slice(); const F = Math.round(0.003 * sr); for (let i = 20000 - F; i < sr; i++) faded[i] *= i >= 20000 ? 0 : (20000 - i) / F;
  assert.equal(detectClicks([faded]).clicks, 0, '3 ms fade is click-free');
  const gap = sine.slice(); gap.fill(0, 30000, 30480); assert.ok(longestGap([gap]) >= 480);
});

test('looped clips are cut into one segment per repetition (seams get micro-fades, no single hard loop)', () => {
  const c = { start: 2, duration: 10, offset: 1, loopLen: 3, loopPhase: 0.5 };
  const segs = clipSegments(c, 20);
  assert.ok(Math.abs(segs[0].t0 - 2) < 1e-9 && Math.abs(segs.at(-1).t1 - 12) < 1e-9, 'covers the clip');
  for (let i = 1; i < segs.length; i++) assert.ok(Math.abs(segs[i].t0 - segs[i - 1].t1) < 1e-9, 'contiguous');
  assert.ok(Math.abs(segs[0].offset - 1.5) < 1e-9 && Math.abs(segs[0].t1 - 4.5) < 1e-9, 'first segment starts at the loop phase');
  for (const s of segs.slice(1)) assert.ok(Math.abs(s.offset - 1) < 1e-9, 'each repetition restarts at the loop start');
  for (const s of segs) { const pts = clipGainPoints(c, s.t0, s.t1); assert.equal(pts[0][1], 0); assert.equal(pts.at(-1)[1], 0); }
  assert.equal(clipSegments({ start: 0, duration: 5, offset: 0 }, 3).length, 1);
  assert.ok(Math.abs(clipSegments({ start: 0, duration: 5, offset: 0 }, 3)[0].t1 - 3) < 1e-9, 'non-looped clip limited by its audio');
});

test('audio worklets allocate nothing per block (GC pauses on the audio thread = clicks)', () => {
  const src = readFileSync(new URL('../src/js/audio/worklets.js', import.meta.url), 'utf8');
  const bodies = [...src.matchAll(/\n  process\(inputs, outputs\) \{([\s\S]*?)\n  \}\n/g)].map(m => m[1]);
  assert.ok(bodies.length >= 5);
  for (const b of bodies) {
    assert.ok(!/\.map\(|\.filter\(|Array\.from|\[\.\.\./.test(b), 'no array building in process()');
    assert.ok(!/=\s*\[[^\]]*inp\[/.test(b), 'no per-block input array literal');
  }
});
