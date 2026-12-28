// 1.6.8 artist profiles: catalogues and pure helpers shared by the UI and unit tests. They mirror
// supabase/migrations/20261225120000_v168_profiles.sql — the database is the authority (it validates every field,
// decides who holds which badge and who the owner is); these only make the UI quick and honest.

/* ---------------- "What do you do in music?" (self-selected, not verification) ---------------- */
export const ROLE_GROUPS = [
  ['vocalists', 'Vocalists', [['singer', 'Singer'], ['lead_vocalist', 'Lead Vocalist'], ['backup_vocalist', 'Backup Vocalist'], ['rapper', 'Rapper'], ['songwriter', 'Songwriter'], ['vocal_producer', 'Vocal Producer']]],
  ['instrumentalists', 'Instrumentalists', [['guitarist', 'Guitarist'], ['bassist', 'Bassist'], ['drummer', 'Drummer'], ['pianist', 'Pianist'], ['keyboardist', 'Keyboardist'], ['violinist', 'Violinist'], ['percussionist', 'Percussionist']]],
  ['production', 'Production', [['music_producer', 'Music Producer'], ['beatmaker', 'Beatmaker'], ['mixing_engineer', 'Mixing Engineer'], ['mastering_engineer', 'Mastering Engineer'], ['audio_engineer', 'Audio Engineer'], ['sound_designer', 'Sound Designer'], ['dj', 'DJ'], ['composer', 'Composer']]],
  ['other', 'Other', [['independent_artist', 'Independent Artist'], ['beginner_artist', 'Beginner Artist'], ['music_enthusiast', 'Music Enthusiast'], ['music_creator', 'Music Creator']]],
];
export const ROLE_LABELS = Object.fromEntries(ROLE_GROUPS.flatMap(([, , rs]) => rs));
export const MAX_ROLES = 12;
/** keep known roles only, in order, without duplicates, at most 12 */
export const cleanRoles = list => [...new Set((list || []).filter(r => r in ROLE_LABELS))].slice(0, MAX_ROLES);
export const roleLabel = k => ROLE_LABELS[k] || k;

/* ---------------- official badges ---------------- */
export const BADGE_CATEGORIES = { authority: 'Platform authority', verified: 'Verified identity', community: 'Community recognition', specialty: 'Music specialty' };
// key: [name, category, colour, shape]  (shape draws the icon: crown, shield, star, check, note …)
export const BADGES = {
  founder: ['Founder / Owner', 'authority', '#f5b301', 'crown'],
  admin: ['Administrator', 'authority', '#e5342b', 'shield'],
  moderator: ['Moderator', 'authority', '#9b5cf6', 'shield'],
  staff: ['Official Staff', 'authority', '#22c55e', 'shield'],
  verified: ['Verified', 'verified', '#1d9bf0', 'check'], // 1.7.3
  verified_artist: ['Verified Artist', 'verified', '#2f8cff', 'check'],
  verified_producer: ['Verified Producer', 'verified', '#a259ff', 'check'],
  verified_musician: ['Verified Musician', 'verified', '#1fbf6a', 'check'],
  verified_vocalist: ['Verified Vocalist', 'verified', '#14c8d8', 'check'],
  verified_songwriter: ['Verified Songwriter', 'verified', '#e8b10e', 'check'],
  verified_engineer: ['Verified Audio Engineer', 'verified', '#b8c0cc', 'check'],
  official_creator: ['Official LumaLab Creator', 'verified', '#ff3b47', 'logo'],
  platform_authority: ['Platform Authority', 'verified', '#f59e0b', 'star'], // 1.7.3
  og_creator: ['OG Creator', 'community', '#ff8a3d', 'star'],
  elite_creator: ['Elite Creator', 'community', '#c084fc', 'diamond'],
  top_creator: ['Top Creator', 'community', '#f43f5e', 'trophy'],
  rising_star: ['Rising Star', 'community', '#facc15', 'rocket'],
  legend: ['Legend', 'community', '#fbbf24', 'laurel'],
  beta_tester: ['Beta Tester', 'community', '#38bdf8', 'flask'],
  featured_artist: ['Featured Artist', 'community', '#fb7185', 'spot'],
  community_contributor: ['Community Contributor', 'community', '#34d399', 'heart'],
  spec_singer: ['Singer', 'specialty', '#f472b6', 'mic'],
  spec_drummer: ['Drummer', 'specialty', '#fb923c', 'drum'],
  spec_guitarist: ['Guitarist', 'specialty', '#f59e0b', 'guitar'],
  spec_pianist: ['Pianist', 'specialty', '#a3a3a3', 'keys'],
  spec_beatmaker: ['Beatmaker', 'specialty', '#ef4444', 'pads'],
  spec_rapper: ['Rapper', 'specialty', '#8b5cf6', 'mic'],
  spec_dj: ['DJ', 'specialty', '#06b6d4', 'disc'],
  spec_composer: ['Composer', 'specialty', '#10b981', 'note'],
};
export const badgeName = k => BADGES[k]?.[0] || k;
export const badgeCategory = k => BADGES[k]?.[1] || 'community';
export const badgeColor = k => BADGES[k]?.[2] || '#888888';
const ORDER = Object.keys(BADGES);
/** badges in display order: authority first, then verified, community, specialty; unknown keys dropped */
export const sortBadges = list => (list || []).map(b => (typeof b === 'string' ? { badge: b } : b)).filter(b => BADGES[b.badge])
  .sort((a, b) => ORDER.indexOf(a.badge) - ORDER.indexOf(b.badge));
/** who may grant a badge — mirrors grant_badge(): founder nobody, authority the owner, the rest admins + owner */
export function canGrant(badge, priv = {}) {
  if (!BADGES[badge] || badge === 'founder') return false;
  if (badgeCategory(badge) === 'authority') return !!priv.owner;
  return !!(priv.owner || priv.admin);
}

/* ---------------- verification ---------------- */
export const VERIFY_CATEGORIES = [['artist', 'Artist'], ['producer', 'Producer'], ['musician', 'Musician'], ['vocalist', 'Vocalist'], ['songwriter', 'Songwriter'], ['audio_engineer', 'Audio Engineer']];
export const VERIFY_BADGE = { artist: 'verified_artist', producer: 'verified_producer', musician: 'verified_musician', vocalist: 'verified_vocalist', songwriter: 'verified_songwriter', audio_engineer: 'verified_engineer' };
export const VERIFY_STATUS = { pending: 'Pending', under_review: 'Under review', approved: 'Approved', rejected: 'Rejected' };
/** returns '' when the application can be sent, else what to fix */
export function verificationError(a = {}) {
  if (!VERIFY_BADGE[a.category]) return 'Choose a category';
  if (!String(a.artist_name || '').trim()) return 'Add your artist name';
  if (String(a.artist_name).trim().length > 60) return 'Artist name: at most 60 characters';
  const links = [...(a.portfolio_links || []), ...(a.music_links || [])];
  if (!(a.music_links || []).length) return 'Add at least one link to your original music';
  if ((a.music_links || []).length > 8 || (a.portfolio_links || []).length > 8) return 'Up to 8 links of each kind';
  if (links.some(l => !isHttpsUrl(l))) return 'Links must start with https://';
  const r = String(a.reason || '').trim();
  if (r.length < 10) return 'Tell us why (at least 10 characters)';
  if (r.length > 1000) return 'Reason: at most 1000 characters';
  if (String(a.bio || '').length > 1000) return 'Biography: at most 1000 characters';
  return '';
}

/* ---------------- links, colours, lists ---------------- */
export const isHttpsUrl = s => { try { const u = new URL(String(s).trim()); return u.protocol === 'https:' && !!u.hostname && !/[\s<>"]/.test(String(s).trim()) && String(s).trim().length <= 300; } catch { return false; } };
/** what the user typed -> https link or '' ("instagram.com/me" becomes "https://instagram.com/me"; http and other schemes are refused) */
export function normalizeLink(s) {
  let v = String(s ?? '').trim(); if (!v) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https:\/\//i.test(v)) return '';
  if (!/^https:\/\//i.test(v)) v = 'https://' + v.replace(/^\/+/, '');
  return isHttpsUrl(v) ? v : '';
}
export const SOCIAL_PLATFORMS = [['website', 'Website'], ['instagram', 'Instagram'], ['youtube', 'YouTube'], ['tiktok', 'TikTok'], ['spotify', 'Spotify'], ['soundcloud', 'SoundCloud'], ['bandlab', 'BandLab'], ['facebook', 'Facebook'], ['x', 'X'], ['applemusic', 'Apple Music']];
/** {platform: url} with only valid https links (max 12) */
export function cleanSocial(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) { const u = normalizeLink(v); if (u && /^[a-z0-9_]{2,20}$/.test(k) && Object.keys(out).length < 12) out[k] = u; }
  return out;
}
export const ACCENTS = ['#e5342b', '#ff5a5f', '#f5b301', '#22c55e', '#14c8d8', '#2f8cff', '#9b5cf6', '#f472b6', '#ffffff'];
export const isHexColor = s => /^#[0-9a-fA-F]{6}$/.test(String(s || ''));
/** comma/newline list -> trimmed unique items, capped */
export function splitList(s, max = 10, len = 30) {
  const seen = new Set(), out = [];
  for (const raw of String(s || '').split(/[,\n]/)) { const v = raw.trim(); if (!v || v.length > len || seen.has(v.toLowerCase())) continue; seen.add(v.toLowerCase()); out.push(v); if (out.length >= max) break; }
  return out;
}
export const fmtCount = n => { n = +n || 0; return n < 1000 ? String(n) : n < 1e6 ? (n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'K' : (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'; };

/* ---------------- images & audio ---------------- */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024; // source file; the cropped upload is re-encoded well under the 2 MB bucket limit
export const AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/webm', 'audio/flac'];
export const AUDIO_MAX_BYTES = 25 * 1024 * 1024;
export function imageFileError(f) {
  if (!f) return 'No file chosen';
  // 1.7.0: some Android galleries / file providers hand over a picture without a MIME type — use its extension then
  const t = f.type || ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[String(f.name || '').split('.').pop().toLowerCase()] || '');
  if (!IMAGE_TYPES.includes(t)) return 'Use a JPG, PNG or WebP image';
  if (f.size > IMAGE_MAX_BYTES) return 'Pick an image under 10 MB';
  return '';
}
export function audioFileError(f) {
  if (!f) return 'No file chosen';
  const t = f.type || ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac' }[String(f.name || '').split('.').pop().toLowerCase()] || '');
  if (!AUDIO_TYPES.includes(t)) return 'Use an MP3, M4A, WAV, OGG or FLAC file';
  if (f.size > AUDIO_MAX_BYTES) return 'Pick an audio file under 25 MB';
  return '';
}
/** crop presets: output size in pixels */
export const CROPS = { avatar: { w: 512, h: 512, round: true }, cover: { w: 1500, h: 500 }, artwork: { w: 800, h: 800 }, preset: { w: 320, h: 320 } };
/**
 * Source rectangle for a crop. The frame has the output's aspect; zoom >= 1 scales the image beyond "cover";
 * (x, y) in -1..1 pans from one edge to the other. Always inside the image.
 */
export function cropRect(imgW, imgH, aspect, zoom = 1, x = 0, y = 0) {
  zoom = Math.max(1, Math.min(5, +zoom || 1));
  let w = imgW, h = imgW / aspect; if (h > imgH) { h = imgH; w = imgH * aspect; }
  w /= zoom; h /= zoom;
  const cx = (imgW - w) / 2, cy = (imgH - h) / 2;
  const sx = cx + Math.max(-1, Math.min(1, +x || 0)) * cx, sy = cy + Math.max(-1, Math.min(1, +y || 0)) * cy;
  return { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(w), sh: Math.round(h) };
}

/* ---------------- profile tabs, privacy, discover ---------------- */
export const PROFILE_TABS = [['overview', 'Overview'], ['music', 'Music'], ['projects', 'Projects'], ['portfolio', 'Portfolio'], ['about', 'About']];
export const ITEM_KINDS = { track: 'Song', release: 'Release', credit: 'Production credit', composition: 'Original composition', production: 'Production project', beat_collection: 'Beat collection', collaboration: 'Collaboration', link: 'Link' };
export const TAB_KINDS = { music: ['track'], projects: ['production', 'beat_collection', 'collaboration'], portfolio: ['release', 'credit', 'composition', 'link'] };
export const FOLLOW_POLICIES = [['everyone', 'Anyone can follow me'], ['approval', 'I approve each follower'], ['nobody', 'No new followers']];
/** the follow button for a profile */
export function followState(p = {}) {
  if (p.is_self) return 'self';
  if (p.blocked_by_me) return 'blocked';
  if (p.i_follow) return 'following';
  if (p.requested) return 'requested';
  if (p.follow_policy === 'nobody') return 'closed';
  return p.follow_policy === 'approval' ? 'request' : 'follow';
}
export const FOLLOW_LABEL = { follow: 'Follow', request: 'Request to follow', requested: 'Requested', following: 'Following', closed: 'Not accepting followers', self: '', blocked: '' };
export const DISCOVER_FILTERS = [['', 'All'], ['singers', 'Singers'], ['rappers', 'Rappers'], ['guitarists', 'Guitarists'], ['drummers', 'Drummers'], ['pianists', 'Pianists'], ['producers', 'Producers'], ['beatmakers', 'Beatmakers'], ['djs', 'DJs'], ['verified', 'Verified Artists'], ['rising_star', 'Rising Stars']];
export const ACTIVITY_LABEL = { posted_track: 'Published a song', posted_release: 'Added a release', posted_credit: 'Added a production credit', posted_composition: 'Added an original composition', posted_production: 'Added a production project', posted_beat_collection: 'Added a beat collection', posted_collaboration: 'Added a collaboration', posted_link: 'Added a portfolio link', project: 'Updated a public project', badge: 'Received a badge', joined: 'Joined LumaLab' };
