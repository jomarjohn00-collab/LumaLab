// 1.7.9 Library layout (pure, unit-tested): the underline tabs, the shortcut grid under Projects and "23h ago" times.
/** underline tabs: Projects · Singles · Albums · EPs · Collaborations */
export const LIB_TOP = [['mine', 'Projects'], ['singles', 'Singles'], ['albums', 'Albums'], ['eps', 'EPs'], ['shared', 'Collaborations']];
/** the shortcut buttons under Projects: [tab, icon, label] */
export const LIB_GRID = [['mine', 'user', 'My Projects'], ['shared', 'users', 'Collaborations'], ['liked', 'heart', 'Liked Music'], ['recent', 'history', 'Recent'], ['invites', 'bell', 'Invitations'], ['drafts', 'edit', 'Drafts'], ['archived', 'archive', 'Archived']];
/** "just now" · "5m ago" · "23h ago" · "3d ago" · a short date */
export function libAgo(ms, now = Date.now()) {
  const d = Math.max(0, now - (ms || 0)) / 1000;
  if (d < 60) return 'just now'; if (d < 3600) return `${Math.floor(d / 60)}m ago`; if (d < 86400) return `${Math.floor(d / 3600)}h ago`; if (d < 7 * 86400) return `${Math.floor(d / 86400)}d ago`;
  try { return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); } catch { return ''; }
}
