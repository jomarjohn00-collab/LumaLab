// 1.6.9 Studio-only publishing: pure rules shared by the publish wizard, the Library, the Home feed and the unit tests.
// The DATABASE is the authority (supabase/migrations/20261226120000_v169_releases.sql): it decides who may publish a
// project, whether a render is complete and who may see a release. These helpers mirror those rules so the UI can explain
// them before a request is made — they never replace the server checks.
//
// LumaLab is a closed creation → publishing loop: only audio rendered by the Studio from a Studio project can become a
// release. Importing audio or video INTO a Studio project (to sing over, remix or master) stays a creation tool; there is
// no "upload an MP3/WAV as a song" path anywhere.

export const RELEASE_KINDS = {
  single: { label: 'Single', min: 1, max: 1, blurb: 'One song from one Studio project' },
  ep: { label: 'EP', min: 2, max: 8, blurb: '2–8 tracks, each from a Studio project' },
  album: { label: 'Album', min: 2, max: 40, blurb: '2–40 tracks, each from a Studio project' },
};
export const VISIBILITY = {
  public: { label: 'Public', blurb: 'Everyone — appears on Home, Discover and your profile' },
  followers: { label: 'Followers only', blurb: 'Only people who follow you' },
  private: { label: 'Private', blurb: 'Only you' },
  unlisted: { label: 'Unlisted', blurb: 'Anyone with the link — never on Home or Discover' },
};
export const CONTENT_TYPES = { song: 'Song', beat: 'Beat', vocals: 'Vocals', instrumental: 'Instrumental' };
export const GENRES = ['Pop', 'OPM', 'Hip-hop', 'Rap', 'R&B', 'Soul', 'Rock', 'Alternative', 'Indie', 'Acoustic', 'Ballad', 'K-pop', 'EDM', 'House', 'Lo-fi', 'Trap', 'Drill', 'Reggae', 'Reggaeton', 'Jazz', 'Blues', 'Country', 'Gospel', 'Classical', 'Cinematic', 'Folk', 'Metal', 'Funk', 'Afrobeats', 'Other'];
export const MOODS = ['Chill', 'Happy', 'Sad', 'Romantic', 'Hype', 'Dark', 'Dreamy', 'Angry', 'Calm', 'Uplifting', 'Nostalgic', 'Party'];
export const LANGUAGES = ['English', 'Filipino', 'Taglish', 'Cebuano', 'Ilocano', 'Spanish', 'Korean', 'Japanese', 'Instrumental (no lyrics)', 'Other'];
export const CREDIT_ROLES = [['producer', 'Producer'], ['songwriter', 'Songwriter'], ['mixing', 'Mixing'], ['mastering', 'Mastering']];
export const LIMITS = { title: 120, artist: 80, caption: 500, description: 2000, credit: 80, credits: 10, featured: 10, comment: 1000 };

export const FEED_SECTIONS = [
  ['for_you', 'For You'], ['new_releases', 'New Releases'], ['trending', 'Trending Music'], ['latest_albums', 'Latest Albums'],
  ['new_artists', 'New Artists'], ['featured_artists', 'Featured Artists'], ['recommended_producers', 'Recommended Producers'],
  ['recently_published', 'Recently Published'], ['popular_beats', 'Popular Beats'], ['community', 'Community Posts'],
];
export const ARTIST_SECTIONS = new Set(['new_artists', 'featured_artists', 'recommended_producers']);
export const FEED_FILTERS = [['all', 'All Music'], ['singles', 'Singles'], ['albums', 'Albums'], ['eps', 'EPs'], ['beats', 'Beats'], ['vocals', 'Vocals'], ['instrumentals', 'Instrumentals'], ['artists', 'Artists'], ['producers', 'Producers']];
export const LIBRARY_SECTIONS = [['mine', 'My Studio Projects'], ['singles', 'Published Singles'], ['albums', 'My Albums'], ['eps', 'My EPs'], ['drafts', 'Draft Releases'], ['shared', 'Collaborations'], ['liked', 'Liked Music']];

/* ------------------------------------------------------------------ projects ------------------------------------------------------------------ */

/** end of the last clip (seconds) — what a Studio render must cover */
export function contentDuration(p) {
  let end = 0;
  for (const c of p?.clips || []) end = Math.max(end, (+c.start || 0) + (+c.duration || 0));
  return end;
}

/** "Project type" for a card: vocal recording, beat, instrumental, or a full song */
export function projectType(p) {
  const kinds = new Set((p?.tracks || []).filter(t => (p.clips || []).some(c => c.trackId === t.id)).map(t => t.type));
  const hasAudio = kinds.has('audio'), hasInst = kinds.has('drums') || kinds.has('synth') || kinds.has('bass');
  if (hasAudio && hasInst) return 'song';
  if (kinds.has('drums') && !hasAudio) return 'beat';
  if (hasInst) return 'instrumental';
  if (hasAudio) return 'vocals';
  return 'empty';
}
export const PROJECT_TYPE_LABEL = { song: 'Song', beat: 'Beat', instrumental: 'Instrumental', vocals: 'Vocal recording', empty: 'Empty' };

/** content signature of a project (what a render depends on — not its name, lyrics, folder or save time) */
export function projectSignature(p) {
  const { tracks, clips, master, mastering, bpm, beatsPerBar, beatUnit, key, scale } = p || {};
  const str = JSON.stringify({ tracks, clips, master, mastering, bpm, beatsPerBar, beatUnit, key, scale });
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0') + ':' + str.length.toString(36);
}

/**
 * Completion status of a Studio project for publishing.
 *  render: this device's record of the last render the server accepted for the project ({id, sig, duration}) or null.
 * status: 'empty' (nothing recorded), 'draft' (has audio, never rendered), 'changed' (edited since the render),
 *         'rendered' (the accepted render matches the project as it is now) — and `eligible` for the publish list.
 * A project that is not rendered yet is still selectable: the wizard renders it through the Studio pipeline (and the
 * server validates that render) before anything can be published.
 */
export function projectStatus(p, render = null) {
  const dur = contentDuration(p);
  if (!dur || !(p.clips || []).length) return { status: 'empty', label: 'Nothing recorded yet', eligible: false, duration: 0 };
  if (render?.id && render.sig === projectSignature(p)) return { status: 'rendered', label: 'Rendered · ready to publish', eligible: true, duration: render.duration || dur };
  if (render?.id) return { status: 'changed', label: 'Edited since the last render · renders again', eligible: true, duration: dur };
  return { status: 'draft', label: 'Not rendered yet · renders when you publish', eligible: true, duration: dur };
}

/* ------------------------------------------------------------------ renders ------------------------------------------------------------------ */

/**
 * Validate a finished Studio render before it is uploaded (the server checks the stored file again). `stats` comes from
 * measureRender(): {duration, sampleRate, channels, peak, rms, nonFinite}. Returns an error string or null.
 */
export function renderError(stats, expectedDuration) {
  if (!stats) return 'The render did not finish.';
  if (stats.nonFinite > 0) return 'The render contains invalid samples (NaN/Inf). Try again.';
  if (![44100, 48000].includes(stats.sampleRate)) return 'Renders are made at 44.1 or 48 kHz.';
  if (!(stats.duration >= 1)) return 'The render is shorter than one second.';
  if (stats.duration > 3600) return 'Songs can be up to 60 minutes long.';
  if (expectedDuration && stats.duration + 0.5 < expectedDuration) return 'The render stopped early — it is shorter than the project.';
  if (!(stats.peak > 1e-4) || !(stats.rms > 1e-5)) return 'The render is silent — check mutes, solos and track volumes.';
  if (stats.peak > 1.0001) return 'The render clips above 0 dBFS.';
  return null;
}

/** sample-level stats of rendered channels (Float32Array[]) — cheap single pass */
export function measureRender(chans, sampleRate) {
  let peak = 0, sum = 0, n = 0, nonFinite = 0;
  for (const d of chans) for (let i = 0; i < d.length; i++) { const v = d[i]; if (!Number.isFinite(v)) { nonFinite++; continue; } const a = v < 0 ? -v : v; if (a > peak) peak = a; sum += v * v; n++; }
  return { duration: chans[0] ? chans[0].length / sampleRate : 0, sampleRate, channels: chans.length, peak, rms: n ? Math.sqrt(sum / n) : 0, nonFinite };
}

/** upload retry schedule (ms) — attempt k waits RETRY_MS[k]; after the last one the user gets a Retry button */
export const RETRY_MS = [0, 1500, 4000, 9000];

/* ------------------------------------------------------------------ releases ------------------------------------------------------------------ */

export const cleanList = (v, max = LIMITS.credits, len = LIMITS.credit) =>
  [...new Set(String(Array.isArray(v) ? v.join(',') : v || '').split(/[,\n;]/).map(s => s.trim().replace(/\s+/g, ' ').slice(0, len)).filter(Boolean))].slice(0, max);

export function cleanCredits(c = {}) {
  const out = {};
  for (const [k] of CREDIT_ROLES) { const l = cleanList(c[k]); if (l.length) out[k] = l; }
  return out;
}

/** a release draft as the wizard holds it → the payload publish_release() takes */
export function releasePayload(d) {
  return {
    id: d.id || null, kind: d.kind, title: String(d.title || '').trim().slice(0, LIMITS.title), artist_name: String(d.artist_name || '').trim().slice(0, LIMITS.artist),
    featured_artists: cleanList(d.featured_artists, LIMITS.featured), caption: String(d.caption || '').trim().slice(0, LIMITS.caption) || null,
    description: String(d.description || '').trim().slice(0, LIMITS.description) || null, genre: d.genre || null, mood: d.mood || null, language: d.language || null,
    content_type: CONTENT_TYPES[d.content_type] ? d.content_type : 'song', credits: cleanCredits(d.credits), artwork_url: d.artwork_url || null,
    visibility: VISIBILITY[d.visibility] ? d.visibility : 'public', status: d.status === 'draft' ? 'draft' : 'published', release_date: d.release_date || null,
    tracks: (d.tracks || []).map((t, i) => ({ render_id: t.render_id, title: String(t.title || '').trim().slice(0, LIMITS.title), position: i + 1, credits: cleanCredits(t.credits) })),
  };
}

/** client-side check of a release (same rules as publish_release in SQL); returns a list of problems */
export function releaseErrors(d, { forDraft = d.status === 'draft' } = {}) {
  const e = [], k = RELEASE_KINDS[d.kind];
  if (!k) e.push('Choose Single, EP or Album.');
  if (!String(d.title || '').trim()) e.push('Add a title.');
  if (String(d.title || '').length > LIMITS.title) e.push(`The title is longer than ${LIMITS.title} characters.`);
  if (!forDraft && !String(d.artist_name || '').trim()) e.push('Add the artist name.');
  if (String(d.caption || '').length > LIMITS.caption) e.push(`The caption is longer than ${LIMITS.caption} characters.`);
  if (String(d.description || '').length > LIMITS.description) e.push(`The description is longer than ${LIMITS.description} characters.`);
  const n = (d.tracks || []).length;
  if (k && !forDraft && (n < k.min || n > k.max)) e.push(k.min === k.max ? `A ${k.label.toLowerCase()} has exactly ${k.min} track.` : `An ${k.label === 'EP' ? 'EP' : 'album'} has ${k.min}–${k.max} tracks.`);
  if (k && forDraft && n > k.max) e.push(`Too many tracks for a ${k.label}.`);
  (d.tracks || []).forEach((t, i) => { if (!t.render_id) e.push(`Track ${i + 1} has no finished Studio render.`); if (!String(t.title || '').trim()) e.push(`Track ${i + 1} needs a title.`); });
  const ids = (d.tracks || []).map(t => t.render_id).filter(Boolean);
  if (new Set(ids).size !== ids.length) e.push('The same render is in the tracklist twice.');
  if (!VISIBILITY[d.visibility || 'public']) e.push('Choose who can see it.');
  return e;
}

/** reorder helper for the album builder (returns a new array) */
export function moveItem(list, from, to) {
  const a = list.slice(); if (from < 0 || from >= a.length) return a;
  const [x] = a.splice(from, 1); a.splice(Math.max(0, Math.min(a.length, to)), 0, x); return a;
}

/** total length of a tracklist */
export const tracklistDuration = tracks => (tracks || []).reduce((s, t) => s + (+t.duration_s || +t.duration || 0), 0);

/* ------------------------------------------------------------------ visibility (mirror of can_view_release) ------------------------------------------------------------------ */

/**
 * Who may see a release — the JS mirror of public.can_view_release (the database enforces it with RLS):
 *  drafts → owner only; private → owner only; followers → owner + followers; unlisted → owner + people who opened
 *  the link; public → everyone who may see the artist's profile; blocked people never see each other's releases.
 * ctx: {viewer, follows: boolean, blocked: boolean, profileVisible: boolean, linkGrant: boolean}
 */
export function canViewRelease(rel, ctx = {}) {
  if (ctx.viewer && rel.user_id === ctx.viewer) return true;
  if (rel.status !== 'published') return false;
  if (ctx.blocked) return false;
  switch (rel.visibility) {
    case 'public': return ctx.profileVisible !== false;
    case 'followers': return !!ctx.viewer && !!ctx.follows;
    case 'unlisted': return !!ctx.linkGrant;
    default: return false;
  }
}
/** may it appear in Home / Discover feeds? (unlisted and private never do, drafts never do) */
export const inFeeds = (rel, ctx = {}) => rel.status === 'published' && (rel.visibility === 'public' || rel.visibility === 'followers') && canViewRelease(rel, ctx);

/* ------------------------------------------------------------------ feed paging ------------------------------------------------------------------ */

/** keyset cursor for chronological sections: (published_at, id) of the last row */
export const cursorOf = rows => (rows?.length ? { before: rows[rows.length - 1].published_at, before_id: rows[rows.length - 1].id } : null);

/** append a page, dropping rows already shown (a release published while scrolling must not appear twice) */
export function mergePage(list, page, key = 'id') {
  const seen = new Set(list.map(r => r[key])), out = list.slice();
  for (const r of page || []) if (!seen.has(r[key])) { seen.add(r[key]); out.push(r); }
  return out;
}
/** is there probably another page? (a short page means the end) */
export const hasMore = (page, limit) => (page?.length || 0) >= limit;

/** compact counts: 999, 1.2K, 3.4M */
export const fmtCount = n => { n = +n || 0; return n < 1000 ? String(n) : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '')}K` : `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`; };
export const fmtDur = s => { s = Math.max(0, Math.round(+s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };

/** share link of a release (unlisted ones carry their secret token) */
export const releaseUrl = (base, r) => `${String(base).replace(/#.*$/, '')}#/r/${r.visibility === 'unlisted' && r.share_token ? 't/' + r.share_token : r.id}`;
export const parseReleaseRoute = hash => { const m = /^#\/r\/(t\/)?([A-Za-z0-9-]{8,64})$/.exec(hash || ''); return m ? (m[1] ? { token: m[2] } : { id: m[2] }) : null; };

/** filters that show artists instead of music */
export const isArtistFilter = f => f === 'artists' || f === 'producers';
