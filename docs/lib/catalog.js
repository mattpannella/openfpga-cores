// SPDX-License-Identifier: MIT
export const STALE_DAYS = 730;
export const CATEGORIES = ['Arcade', 'Arcade Multi', 'Computer', 'Console', 'Handheld', 'Others'];

export const author = (core) => core.repository?.owner || '';
export const platformName = (core) => core.platform?.name || core.platform_id || '';
export const category = (core) => core.platform?.category || 'Others';

export function activity(core, now = Date.now()) {
  const released = core.release_date ? Date.parse(core.release_date) : NaN;
  const days = Number.isFinite(released) ? Math.floor((now - released) / 86400000) : null;
  const archived = Boolean(core.github?.archived);
  return { days_since_release: days, archived, stale: archived || (days != null && days > STALE_DAYS) };
}

export function facets(cores) {
  const uniq = (list) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return {
    categories: uniq(cores.map(category)),
    platforms: uniq(cores.map(platformName)),
    authors: uniq(cores.map(author)),
  };
}

const haystack = (core) => [
  core.identifier, platformName(core), core.platform?.manufacturer, author(core),
  core.repository?.name, core.github?.description, category(core),
].filter(Boolean).join(' ').toLowerCase();

export function filterCores(cores, scores = {}, f = {}) {
  const words = String(f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const categories = f.categories?.length ? new Set(f.categories) : null;
  return cores.filter((core) => {
    const s = scores[core.identifier];
    if (words.length) { const text = haystack(core); if (!words.every((w) => text.includes(w))) return false; }
    if (categories && !categories.has(category(core))) return false;
    if (f.platform && platformName(core) !== f.platform) return false;
    if (f.author && author(core) !== f.author) return false;
    if (f.voted && !(s?.n > 0)) return false;
    if (f.archived && !core.github?.archived) return false;
    return true;
  });
}

const collate = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });

// Missing values sort last in either direction.
export function sortCores(cores, scores = {}, key = 'platform', dir = 'asc', popularity = {}) {
  const sign = dir === 'asc' ? 1 : -1;
  const num = (v) => (v == null ? null : Number(v));
  const by = {
    score: (c) => num(scores[c.identifier]?.score),
    votes: (c) => scores[c.identifier]?.n || 0,
    players: (c) => popularity[c.identifier]?.players || 0,
    release: (c) => (c.release_date ? Date.parse(c.release_date) : null),
    platform: (c) => platformName(c),
    author: (c) => author(c),
    name: (c) => c.identifier,
  }[key] || ((c) => c.identifier);
  const cmp = (x, y, s) => (x == null || y == null ? (x == null) - (y == null) : s * (typeof x === 'number' ? x - y : collate(x, y)));
  // Within a platform, best rated first whichever way the platforms run.
  const rating = (c) => num(scores[c.identifier]?.score);
  return cores.slice().sort((a, b) => cmp(by(a), by(b), sign)
    || (key === 'platform' ? cmp(rating(a), rating(b), -1) : 0)
    || collate(a.identifier, b.identifier));
}
