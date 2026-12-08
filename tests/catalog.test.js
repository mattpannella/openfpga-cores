import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, facets, filterCores, sortCores } from '../docs/lib/catalog.js';
import { scoreCore } from '../docs/lib/score.js';
import { QUESTIONS } from './fixtures.js';

const NOW = Date.parse('2026-10-29T00:00:00Z');
const core = (identifier, extra = {}) => ({
  identifier, repository: { platform: 'github', owner: identifier.split('.')[0], name: 'repo' },
  platform_id: 'snes', platform: { category: 'Console', name: 'SNES', manufacturer: 'Nintendo', year: 1990 },
  version: '1.0', release_date: '2026-10-01', github: { description: 'A core', stars: 1, archived: false, pushed_at: null, open_issues: 0, license: null },
  ...extra,
});

const CORES = [
  core('agg23.SNES'),
  core('jotego.jt1942', { platform: { category: 'Arcade', name: '1942', manufacturer: 'Capcom', year: 1984 }, release_date: '2023-01-01' }),
  core('old.Thing', { github: { archived: true, stars: 0 }, release_date: null, platform: undefined, platform_id: 'oldthing' }),
  core('new.Thing', { release_date: '2026-10-20' }),
];
const SCORES = {
  'agg23.SNES': scoreCore(QUESTIONS, { rating: { 5: 3 } }, 3),
  'jotego.jt1942': scoreCore(QUESTIONS, { rating: { 4: 1 } }, 1),
  'old.Thing': scoreCore(QUESTIONS, { rating: { 1: 2 } }, 2),
};

test('activity: days since release, archived, stale', () => {
  assert.deepEqual(activity(CORES[0], NOW), { days_since_release: 28, archived: false, stale: false });
  assert.equal(activity(CORES[1], NOW).stale, true);
  assert.deepEqual(activity(CORES[2], NOW), { days_since_release: null, archived: true, stale: true });
});

test('facets are distinct and sorted', () => {
  const f = facets(CORES);
  assert.deepEqual(f.categories, ['Arcade', 'Console', 'Others']);
  assert.deepEqual(f.platforms, ['1942', 'oldthing', 'SNES']);
  assert.deepEqual(f.authors, ['agg23', 'jotego', 'new', 'old']);
});

test('filters by words, category, platform, author and flags', () => {
  const ids = (f) => filterCores(CORES, SCORES, f).map((c) => c.identifier);
  assert.deepEqual(ids({ q: 'snes' }), ['agg23.SNES', 'new.Thing']);
  assert.deepEqual(ids({ q: 'capcom 1942' }), ['jotego.jt1942']);
  assert.deepEqual(ids({ categories: ['Arcade', 'Others'] }), ['jotego.jt1942', 'old.Thing']);
  assert.deepEqual(ids({ platform: '1942' }), ['jotego.jt1942']);
  assert.deepEqual(ids({ author: 'new' }), ['new.Thing']);
  assert.deepEqual(ids({ voted: true }), ['agg23.SNES', 'jotego.jt1942', 'old.Thing']);
  assert.deepEqual(ids({ archived: true }), ['old.Thing']);
  assert.deepEqual(ids({}), CORES.map((c) => c.identifier));
});

test('sorts with missing values last in either direction', () => {
  const ids = (key, dir) => sortCores(CORES, SCORES, key, dir).map((c) => c.identifier);
  assert.deepEqual(ids('score', 'desc'), ['agg23.SNES', 'jotego.jt1942', 'old.Thing', 'new.Thing']);
  assert.deepEqual(ids('score', 'asc'), ['old.Thing', 'jotego.jt1942', 'agg23.SNES', 'new.Thing']);
  assert.deepEqual(ids('votes', 'desc'), ['agg23.SNES', 'old.Thing', 'jotego.jt1942', 'new.Thing']);
  assert.deepEqual(ids('release', 'desc'), ['new.Thing', 'agg23.SNES', 'jotego.jt1942', 'old.Thing']);
  assert.deepEqual(ids('release', 'asc'), ['jotego.jt1942', 'agg23.SNES', 'new.Thing', 'old.Thing']);
  assert.deepEqual(ids('author', 'asc'), ['agg23.SNES', 'jotego.jt1942', 'new.Thing', 'old.Thing']);
  assert.deepEqual(ids('name', 'desc'), ['old.Thing', 'new.Thing', 'jotego.jt1942', 'agg23.SNES']);
});

test('players sort uses popularity, cores without reports last', () => {
  const popularity = { 'old.Thing': { players: 9, share: 1 }, 'agg23.SNES': { players: 3, share: 0.5 } };
  const ids = sortCores(CORES, SCORES, 'players', 'desc', popularity).map((c) => c.identifier);
  assert.deepEqual(ids.slice(0, 2), ['old.Thing', 'agg23.SNES']);
});

test('platform sort ranks by rating within each platform, unrated last', () => {
  const scores = { ...SCORES, 'agg23.SNES': scoreCore(QUESTIONS, { rating: { 2: 1 } }, 1), 'new.Thing': scoreCore(QUESTIONS, { rating: { 4: 1 } }, 1) };
  const ids = (dir) => sortCores(CORES, scores, 'platform', dir).map((c) => c.identifier);
  assert.deepEqual(ids('asc'), ['jotego.jt1942', 'old.Thing', 'new.Thing', 'agg23.SNES']);
  assert.deepEqual(ids('desc'), ['new.Thing', 'agg23.SNES', 'old.Thing', 'jotego.jt1942']);
  const unrated = sortCores(CORES, { ...SCORES, 'agg23.SNES': undefined }, 'platform', 'asc').map((c) => c.identifier);
  assert.deepEqual(unrated.slice(2), ['agg23.SNES', 'new.Thing']);   // both unrated: by core id
});
