// 1.7.3 badge applications + offers: what a user can apply for, the form each badge needs and the checks the
// database makes (supabase/migrations/20261229120000_v173_badges_bugs.sql) — mirrored here so the form says what's
// wrong before sending. Pure (unit-tested).
export const APPLY_BADGES = [
  { key: 'verified', name: 'Verified', simple: false, needsLinks: true, ask: 'Why should you be verified?', hint: 'Who you are as an artist, what you release and where people find you.' },
  { key: 'beta_tester', name: 'Beta Tester', simple: true, needsLinks: false, ask: 'Why do you want to test new LumaLab features?', hint: 'One or two sentences is enough.' },
  { key: 'community_contributor', name: 'Community', simple: false, needsLinks: false, ask: 'How do you help the LumaLab community?', hint: 'Tutorials, feedback, helping other creators, organising collabs …' },
  { key: 'platform_authority', name: 'Platform Authority', simple: false, needsLinks: true, ask: 'Why should you be recognised as a platform authority?', hint: 'Your experience, audience and the work you are known for.' },
];
export const SPECIALTIES = [['producer', 'Producer'], ['singer', 'Singer'], ['rapper', 'Rapper'], ['engineer', 'Mixing / mastering engineer'], ['songwriter', 'Songwriter'], ['beatmaker', 'Beatmaker'], ['musician', 'Musician'], ['dj', 'DJ'], ['other', 'Other']];
export const applyBadge = k => APPLY_BADGES.find(b => b.key === k) || null;
/** links typed one per line / comma separated → clean http(s) list (max 6) */
export const parseLinks = s => [...new Set(String(s || '').split(/[\s,]+/).map(x => x.trim()).filter(Boolean).map(x => (/^https?:\/\//i.test(x) ? x : `https://${x}`)))].filter(x => /^https?:\/\/[^\s<>"]+\.[^\s<>"]+/.test(x)).slice(0, 6);
/** the first problem with an application, or '' */
export function applicationError(a) {
  const b = applyBadge(a.badge); if (!b) return 'Pick a badge';
  const reason = String(a.reason || '').trim();
  if (b.simple) { if (reason.length < 3) return 'Write a short reason'; if (reason.length > 300) return 'Keep it under 300 characters'; }
  else if (reason.length < 10) return 'Tell us a little more (at least 10 characters)';
  if (reason.length > 1000) return 'Keep the reason under 1000 characters';
  if (b.needsLinks) {
    if (!SPECIALTIES.some(([k]) => k === a.specialty)) return 'Pick your specialty';
    if (!(a.portfolio_links || []).length) return 'Add at least one portfolio link';
  }
  if (a.specialty === 'other' && !String(a.specialty_text || '').trim()) return 'Tell us your specialty';
  return '';
}
/** a notification body "key:Name" / "accepted:key" / "approved:key" split into parts */
export const splitBody = body => { const i = String(body || '').indexOf(':'); return i < 0 ? [String(body || ''), ''] : [body.slice(0, i), body.slice(i + 1)]; };
