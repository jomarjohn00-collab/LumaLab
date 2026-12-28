// 1.7.4 project details (New Project sheet): name, description, genres, cover — pure helpers, unit-tested in Node.
export const PROJECT_GENRES = ['Rock', 'Pop', 'Hip Hop', 'R&B & Soul', 'Electronic', 'Jazz', 'Folk', 'Latin', 'Classical', 'Funk', 'Blues', 'Metal',
  'Country', 'Reggae', 'Christian & Gospel', 'K-Pop', 'OPM', 'Progressive Rock', 'Afro', 'House', 'Dance & EDM', 'Trap', 'Punk', 'Lo-fi', 'Dancehall',
  'Baile Funk', 'Desi-Trap', 'Other'];
export const MAX_GENRES = 3;
export const NAME_MAX = 80;
export const DESC_MAX = 250;
/** generated names ("Session Dec 28", "Untitled project") count as not named yet */
export const isDefaultName = n => !n || /^(untitled( project)?|session \w{3} \d{1,2}|new project)$/i.test(String(n).trim());
/** a project whose details were never confirmed gets the New Project sheet on its first manual save */
export const needsDetails = p => !!p && !p.details;

export function cleanGenres(list) {
  const out = [];
  for (const g of list || []) if (PROJECT_GENRES.includes(g) && !out.includes(g)) out.push(g);
  return out.slice(0, MAX_GENRES);
}
/** @returns {string} '' when valid, else the message to show */
export function detailsError(d) {
  const name = String(d?.name ?? '').trim();
  if (!name) return 'Give your project a name.';
  if (name.length > NAME_MAX) return `Names can be at most ${NAME_MAX} characters.`;
  if (String(d?.description ?? '').length > DESC_MAX) return `The description can be at most ${DESC_MAX} characters.`;
  if ((d?.genres || []).length > MAX_GENRES) return `Pick up to ${MAX_GENRES} genres.`;
  if (d?.cover && !/^data:image\/(jpeg|png|webp);base64,/.test(d.cover)) return 'The cover must be a JPG, PNG or WebP image.';
  if (d?.cover && d.cover.length > 400000) return 'The cover image is too large.';
  return '';
}
/** write the confirmed details onto a project (mutates and returns it) */
export function applyDetails(p, d) {
  p.name = String(d.name).trim().slice(0, NAME_MAX);
  p.description = String(d.description || '').trim().slice(0, DESC_MAX);
  p.genres = cleanGenres(d.genres);
  if (d.cover !== undefined) p.cover = d.cover || null;
  p.details = { at: Date.now() };
  return p;
}
