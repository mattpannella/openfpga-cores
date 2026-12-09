// SPDX-License-Identifier: MIT
import { scoreAll } from '../docs/lib/score.js';

export const INVENTORY_URL = 'https://openfpga-library.github.io/analogue-pocket/api/v2/cores.json';
export const ALLOWED_ORIGINS = ['https://mattpannella.github.io', 'https://openfpga-library.github.io'];
export const HOURLY_LIMIT = 45;
const READ_CACHE = 30, QUESTIONS_CACHE = 300, POPULARITY_CACHE = 600;
export const GAME_LENGTH = 120, ACTIVE_DAYS = 90;
export const MIN_GAME_PLAYERS = 3, TOP_GAMES = 20, PLAYS_PAGE = 1000;
const CORES_TTL = 600000, CORES_RETRY = 30000;

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const fail = (error, status, headers) => json({ error }, status, headers);

function corsFor(request, env, write) {
  const origin = request.headers.get('Origin') || '';
  const base = { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
  if (!write) return { ...base, 'Access-Control-Allow-Origin': '*' };
  const allowed = [...ALLOWED_ORIGINS, ...String(env.EXTRA_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
  if (!allowed.includes(origin)) return null;
  return { ...base, 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}

// One voter per IPv6 /64: a single connection is usually handed the whole block.
export function voterAddress(address) {
  if (!address.includes(':') || address.includes('.')) return address;   // IPv4, or IPv4-mapped IPv6
  const [head, tail] = address.toLowerCase().split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// null without a SALT: an unsalted hash of an address is reversible.
async function voterOf(request, env) {
  if (!env.SALT) return null;
  const address = voterAddress(request.headers.get('CF-Connecting-IP') || '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.SALT}|${address}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let cores = { at: 0, byId: null };
async function knownCores(fetchImpl, now, wanted = '') {
  const unknown = cores.byId && wanted && !cores.byId.has(wanted);
  if (now - cores.at < (unknown ? CORES_RETRY : cores.byId ? CORES_TTL : CORES_RETRY)) return cores.byId;
  try {
    const response = await fetchImpl(INVENTORY_URL, { headers: { 'User-Agent': 'openfpga-cores-votes' } });
    if (response.ok) {
      const { data } = await response.json();
      cores.byId = new Map(data.map((c) => [c.identifier, { version: String(c.version || ''), platform_id: String(c.platform_id || '') }]));
    }
  } catch (e) { /* keep the last list */ }
  cores.at = now;
  return cores.byId;
}

async function questions(env) {
  const { results } = await env.DB.prepare(
    `SELECT q.key AS question, q.label AS question_label, q.prompt, q.weight,
            c.key AS choice, c.label AS choice_label, c.score
     FROM questions q JOIN question_choices c ON c.question_id = q.id
     WHERE q.is_active = 1 AND c.is_active = 1
     ORDER BY q.sort_order, q.id, c.sort_order, c.id`).all();
  const out = new Map();
  for (const r of results) {
    if (!out.has(r.question)) out.set(r.question, { key: r.question, label: r.question_label, prompt: r.prompt, weight: r.weight, choices: [] });
    out.get(r.question).choices.push({ key: r.choice, label: r.choice_label, score: r.score });
  }
  return [...out.values()];
}

async function votes(env) {
  const [tally, voters] = await env.DB.batch([
    env.DB.prepare(
      `SELECT v.core_id, q.key AS question, c.key AS choice, COUNT(*) AS n
       FROM votes v JOIN questions q ON q.id = v.question_id JOIN question_choices c ON c.id = v.choice_id
       WHERE q.is_active = 1 AND c.is_active = 1
       GROUP BY v.core_id, q.key, c.key`),
    env.DB.prepare(
      `SELECT v.core_id, COUNT(DISTINCT v.voter) AS n
       FROM votes v JOIN questions q ON q.id = v.question_id
       WHERE q.is_active = 1
       GROUP BY v.core_id`),
  ]);
  const out = {};
  for (const r of voters.results) out[r.core_id] = { n: r.n, tally: {} };
  for (const r of tally.results) {
    const entry = (out[r.core_id] ||= { n: 0, tally: {} });
    (entry.tally[r.question] ||= {})[r.choice] = r.n;
  }
  return out;
}

async function mine(env, voter) {
  const { results } = await env.DB.prepare(
    `SELECT v.core_id, q.key AS question, c.key AS choice
     FROM votes v JOIN questions q ON q.id = v.question_id JOIN question_choices c ON c.id = v.choice_id
     WHERE v.voter = ? AND q.is_active = 1 AND c.is_active = 1`).bind(voter).all();
  return Object.fromEntries(results.map((r) => [`${r.core_id}|${r.question}`, r.choice]));
}

async function vote(request, env, voter, fetchImpl, now) {
  let body;
  try { body = await request.json(); } catch (e) { return 'bad request'; }
  if (!body || typeof body !== 'object') return 'bad request';
  const coreId = String(body.core_id || ''), question = String(body.question || ''), choice = String(body.choice ?? '');
  if (!coreId || !question) return 'core_id and question are required';

  const q = await env.DB.prepare('SELECT id FROM questions WHERE key = ? AND is_active = 1').bind(question).first();
  if (!q) return 'unknown question';
  let c = null;
  if (choice) {
    c = await env.DB.prepare('SELECT id FROM question_choices WHERE question_id = ? AND key = ? AND is_active = 1')
      .bind(q.id, choice).first();
    if (!c) return 'unknown choice';
  }

  const known = await knownCores(fetchImpl, now, coreId);
  if (!known) return { error: 'The core list is unavailable; try again shortly.', status: 503 };
  if (!known.has(coreId)) return 'unknown core';
  const { version } = known.get(coreId);

  const seconds = Math.floor(now / 1000), hourAgo = seconds - 3600;
  // One statement, so parallel votes can't all pass the check.
  const event = await env.DB.prepare(
    `INSERT INTO vote_events (voter, created_at)
     SELECT ?, ? WHERE (SELECT COUNT(*) FROM vote_events WHERE voter = ? AND created_at > ?) < ?`)
    .bind(voter, seconds, voter, hourAgo, HOURLY_LIMIT).run();
  if (!event.meta.changes) return { error: 'Too many votes in an hour; try again later.', status: 429 };

  const write = c
    ? env.DB.prepare(
      `INSERT INTO votes (voter, core_id, question_id, choice_id, core_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (voter, core_id, question_id)
       DO UPDATE SET choice_id = excluded.choice_id, core_version = excluded.core_version, updated_at = excluded.updated_at`)
      .bind(voter, coreId, q.id, c.id, version, seconds, seconds)
    : env.DB.prepare('DELETE FROM votes WHERE voter = ? AND core_id = ? AND question_id = ?').bind(voter, coreId, q.id);
  await env.DB.batch([
    write,
    env.DB.prepare('DELETE FROM vote_events WHERE created_at <= ?').bind(hourAgo),   // everyone's, so one-time voters don't linger
  ]);
  return null;
}

// The Pocket's recent.bin: fixed 340-byte records, newest first, no timestamps.
// Each is four NUL-padded strings: platform folder, core author, core name, game path.
export const RECORD_SIZE = 340, MAX_RECORDS = 32;
const FIELDS = [['platform', 0, 16], ['author', 16, 32], ['name', 48, 32], ['path', 80, 260]];
const utf8 = new TextDecoder('utf-8', { fatal: true });

// Records in file order, empty slots skipped; a string for anything malformed.
export function parseRecent(bytes) {
  if (!bytes.length || bytes.length % RECORD_SIZE) return `the file must be whole ${RECORD_SIZE}-byte records`;
  if (bytes.length > RECORD_SIZE * MAX_RECORDS) return `at most ${MAX_RECORDS} records`;
  const records = [];
  for (let at = 0; at < bytes.length; at += RECORD_SIZE) {
    const record = {};
    for (const [key, offset, size] of FIELDS) {
      const field = bytes.subarray(at + offset, at + offset + size);
      const end = field.indexOf(0) < 0 ? size : field.indexOf(0);
      if (field.subarray(end).some((b) => b)) return 'unexpected bytes after a string';
      try { record[key] = utf8.decode(field.subarray(0, end)); } catch (e) { return 'a string is not UTF-8'; }
    }
    if (!record.author && !record.name && !record.path) continue;   // unused slot
    if (!record.author || !record.name) return 'a record has no core';
    records.push({ core_id: `${record.author}.${record.name}`, game: record.path });
  }
  return records.length ? records : 'the file lists no games';
}

const clip = (text, n) => [...text].slice(0, n).join('');   // code points, so a character is never split
const gameName = (g) => clip(g.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim(), GAME_LENGTH);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// Body: recent.bin as is. ?played_at=<ISO 8601 with zone> dates the newest play; defaults to now.
async function report(request, url, env, reporter, fetchImpl, now) {
  const seconds = Math.floor(now / 1000);
  let playedAt = seconds;
  const stamp = url.searchParams.get('played_at');
  if (stamp != null) {
    const at = ISO_TIME.test(stamp) ? Math.floor(Date.parse(stamp) / 1000) : NaN;
    if (!Number.isFinite(at)) return 'played_at must be an ISO 8601 time with a zone, like 2026-12-08T20:00:00Z';
    playedAt = Math.min(at, seconds);   // a fast clock can't date plays in the future
  }
  if (Number(request.headers.get('Content-Length')) > RECORD_SIZE * MAX_RECORDS) return `at most ${MAX_RECORDS} records`;
  const records = parseRecent(new Uint8Array(await request.arrayBuffer()));
  if (typeof records === 'string') return records;

  const known = await knownCores(fetchImpl, now);
  if (!known) return { error: 'The core list is unavailable; try again shortly.', status: 503 };
  // Newest first, so the first record per platform is the one kept.
  const byPlatform = new Map(), ignored = [];
  for (const [i, r] of records.entries()) {
    const core = known.get(r.core_id);
    if (!core?.platform_id) { if (!ignored.includes(r.core_id)) ignored.push(r.core_id); continue; }   // sideloaded or renamed cores
    if (byPlatform.has(core.platform_id)) continue;
    byPlatform.set(core.platform_id, { ...core, core_id: r.core_id, game: gameName(r.game), newest: i === 0 ? 1 : 0 });   // an unknown first record dates nothing
  }
  if (!byPlatform.size) return 'none of these cores are in the inventory';

  // One batch, which D1 runs as a transaction: the claim, then writes that only happen if the claim is this request's.
  // The claim is one statement, so parallel reports can't both pass. Its time carries a random fraction of a second,
  // so a refused request can't mistake another request's claim from the same second for its own.
  const token = seconds + Math.random();
  const claim = env.DB.prepare(
    `INSERT INTO reporters (reporter, reported_at, created_at) VALUES (?, ?, ?)
     ON CONFLICT (reporter) DO UPDATE SET reported_at = excluded.reported_at WHERE reporters.reported_at <= ?`)
    .bind(reporter, token, seconds, seconds - 3600);
  // Every row is dated with the report's time. The file has no times of its own, so an older record that is
  // unchanged since an earlier report keeps the time it was first seen; the newest record always takes the new time.
  // Unchanged rows are skipped to save writes.
  const writes = [...byPlatform.values()].map((p) => env.DB.prepare(
    `INSERT INTO plays (reporter, platform_id, core_id, core_version, game, played_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM reporters WHERE reporter = ?1 AND reported_at = ?9)
     ON CONFLICT (reporter, platform_id) DO UPDATE SET core_id = excluded.core_id, core_version = excluded.core_version, game = excluded.game,
       played_at = CASE WHEN ?8 OR plays.core_id IS NOT excluded.core_id OR plays.game IS NOT excluded.game
                        OR plays.played_at IS NULL THEN excluded.played_at ELSE plays.played_at END,
       updated_at = excluded.updated_at
     WHERE plays.core_id IS NOT excluded.core_id OR plays.core_version IS NOT excluded.core_version OR plays.game IS NOT excluded.game
        OR plays.played_at IS NULL OR (?8 AND plays.played_at IS NOT excluded.played_at)`)
    .bind(reporter, p.platform_id, p.core_id, p.version, p.game, playedAt, seconds, p.newest, token));
  const [claimed] = await env.DB.batch([claim, ...writes]);
  if (!claimed.meta.changes) return { error: 'One report an hour; try again later.', status: 429 };
  return { ignored };
}

// Reporters whose newest play is within ACTIVE_DAYS.
const ACTIVE = `SELECT reporter FROM plays GROUP BY reporter HAVING MAX(played_at) > ?`;

// Active players whose latest core for the platform is this one, and their share.
async function popularity(env, now) {
  const { results } = await env.DB.prepare(
    `SELECT p.platform_id, p.core_id, COUNT(*) AS players
     FROM plays p WHERE p.reporter IN (${ACTIVE})
     GROUP BY p.platform_id, p.core_id`).bind(Math.floor(now / 1000) - ACTIVE_DAYS * 86400).all();
  const totals = {};
  for (const r of results) totals[r.platform_id] = (totals[r.platform_id] || 0) + r.players;
  // Per core, summed over platforms in case the inventory moved a core between platforms;
  // platform_id is the one with the most players; a tie goes to the first by name, so the answer is stable.
  const byCore = {};
  for (const r of results) {
    const c = (byCore[r.core_id] ||= { players: 0, of: 0, platform_id: r.platform_id, top: 0 });
    c.players += r.players; c.of += totals[r.platform_id];
    if (r.players > c.top || (r.players === c.top && r.platform_id < c.platform_id)) Object.assign(c, { platform_id: r.platform_id, top: r.players });
  }
  return Object.fromEntries(Object.entries(byCore).map(([id, c]) =>
    [id, { platform_id: c.platform_id, players: c.players, share: Math.round((1000 * c.players) / c.of) / 1000 }]));
}

// Top games per platform; a game with fewer than MIN_GAME_PLAYERS players stays private.
async function games(env, now) {
  const { results } = await env.DB.prepare(
    `SELECT p.platform_id, p.game, COUNT(*) AS players
     FROM plays p
     WHERE p.reporter IN (${ACTIVE}) AND p.game != ''
     GROUP BY p.platform_id, p.game`).bind(Math.floor(now / 1000) - ACTIVE_DAYS * 86400).all();
  // Merge case and extension variants under the commonest spelling.
  const merged = new Map();
  for (const r of results) {
    const name = r.game.replace(/\.[A-Za-z0-9]{1,5}$/, '');
    const key = `${r.platform_id}|${name.toLowerCase()}`;
    const m = merged.get(key) || merged.set(key, { platform_id: r.platform_id, game: name, players: 0, best: 0 }).get(key);
    m.players += r.players;   // one game per reporter and platform, so players are distinct
    if (r.players > m.best) Object.assign(m, { game: name, best: r.players });
  }
  const out = {};
  for (const m of merged.values()) if (m.players >= MIN_GAME_PLAYERS) (out[m.platform_id] ||= []).push({ game: m.game, players: m.players });
  for (const list of Object.values(out)) list.sort((a, b) => b.players - a.players || a.game.localeCompare(b.game)).splice(TOP_GAMES);
  return out;
}

// Code-unit order, field by field, over every field returned: rows that tie are identical.
const byFields = (...keys) => (a, b) => {
  for (const k of keys) { const x = a[k] ?? '', y = b[k] ?? ''; if (x !== y) return x < y ? -1 : 1; }
  return 0;
};

// Every stored play, unlinkable: no reporter, the day only, and a game only once MIN_GAME_PLAYERS players have it.
// Sorted by content, never by row order, which would put one reporter's plays next to each other.
async function plays(env) {
  const { results } = await env.DB.prepare(
    `SELECT reporter, platform_id, core_id, core_version, game, played_at FROM plays`).all();
  const gameKey = (r) => `${r.platform_id}|${r.game.replace(/\.[A-Za-z0-9]{1,5}$/, '').toLowerCase()}`;
  const players = new Map();
  for (const r of results) if (r.game) (players.get(gameKey(r)) || players.set(gameKey(r), new Set()).get(gameKey(r))).add(r.reporter);
  return results.map((r) => ({
    platform_id: r.platform_id, core_id: r.core_id, core_version: r.core_version,
    game: r.game && players.get(gameKey(r)).size >= MIN_GAME_PLAYERS ? r.game : '',
    played_on: r.played_at == null ? null : new Date(r.played_at * 1000).toISOString().slice(0, 10),
  })).sort(byFields('platform_id', 'core_id', 'played_on', 'game', 'core_version'));
}

// Paths from before /ratings and /usage; remove once nothing calls them.
const OLD_PATHS = {
  '/questions': '/ratings/questions', '/votes': '/ratings', '/vote': '/ratings', '/scores': '/ratings/scores', '/mine': '/ratings/mine',
  '/popularity': '/usage/cores', '/games': '/usage/games', '/plays': '/usage',
};

// Origin + path only, so a query string can't bypass the cache.
const cacheKey = (url) => new Request(new URL(url).origin + new URL(url).pathname);

// Cache API does nothing on workers.dev, so cache in memory too; concurrent misses share one query.
const memory = new WeakMap();   // env.DB -> Map(url -> { until, data })
const remembered = (env) => memory.get(env.DB) || memory.set(env.DB, new Map()).get(env.DB);

// Memory cache entry for this instance; concurrent misses share one promise, and a failure is not kept.
function remember(env, key, seconds, now, produce) {
  const mem = remembered(env);
  let entry = mem.get(key);
  if (!entry || entry.until <= now) {
    entry = { until: now + seconds * 1000, data: produce() };
    mem.set(key, entry);
    entry.data.catch(() => { if (mem.get(key) === entry) mem.delete(key); });
  }
  return entry.data;
}

// `key` is the full URL to cache under; callers decide which query parameters, if any, belong in it.
// The response body is { data }, or what `body` makes of the result.
async function cached(ctx, env, key, seconds, produce, cors, now, body = (data) => ({ data })) {
  const cache = globalThis.caches?.default;
  const request = new Request(key);
  const hit = cache && await cache.match(request);
  if (hit) return hit;
  const result = await remember(env, key, seconds, now, produce);
  const response = json(body(result), 200, { ...cors, 'Cache-Control': `public, max-age=${seconds}` });
  if (cache) ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

export default {
  // deps are injected by tests; Cloudflare passes three arguments.
  async fetch(request, env, ctx, deps = {}) {
    const fetchImpl = deps.fetchImpl || fetch, now = deps.now ? deps.now() : Date.now();
    const url = new URL(request.url), given = url.pathname.replace(/\/+$/, '') || '/';
    const path = OLD_PATHS[given] || given, canonical = new URL(path, url).toString();   // aliases share one cache entry
    const read = corsFor(request, env, false);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsFor(request, env, true) || read });
    }
    if (request.method === 'GET') {
      if (path === '/ratings/questions') return cached(ctx, env, canonical, QUESTIONS_CACHE, () => questions(env), read, now);
      if (path === '/ratings') return cached(ctx, env, canonical, READ_CACHE, () => votes(env), read, now);
      if (path === '/ratings/scores') return cached(ctx, env, canonical, READ_CACHE, async () => scoreAll(await questions(env), await votes(env)), read, now);
      if (path === '/usage/games') return cached(ctx, env, canonical, POPULARITY_CACHE, () => games(env, now), read, now);
      if (path === '/usage/plays') {
        const given = url.searchParams.get('page') ?? '1';
        if (!/^[1-9]\d{0,5}$/.test(given)) return fail('page must be a whole number from 1', 400, read);
        const page = Number(given);
        // Every page is cut from one cached snapshot of the sorted list, so pages agree with each other.
        return cached(ctx, env, `${canonical}?page=${page}`, POPULARITY_CACHE, async () => {
          const { rows: all, as_of } = await remember(env, `${canonical}#all`, POPULARITY_CACHE, now,
            async () => ({ rows: await plays(env), as_of: new Date(now).toISOString() }));
          const pages = Math.max(1, Math.ceil(all.length / PLAYS_PAGE));
          // as_of names the snapshot: if it differs between pages, the list changed while a client was paging.
          return { data: all.slice((page - 1) * PLAYS_PAGE, page * PLAYS_PAGE), page, pages, total: all.length, next: page < pages ? page + 1 : null, as_of };
        }, read, now, (result) => result);
      }
      if (path === '/usage/cores') return cached(ctx, env, canonical, POPULARITY_CACHE, () => popularity(env, now), read, now);
      if (path === '/ratings/mine') {
        const cors = corsFor(request, env, true);
        if (!cors) return fail('origin not allowed', 403, read);
        const voter = await voterOf(request, env);
        if (!voter) return fail('voting is not configured', 503, cors);
        return json({ data: await mine(env, voter) }, 200, { ...cors, 'Cache-Control': 'no-store' });
      }
    }
    if (request.method === 'POST' && path === '/ratings') {
      const cors = corsFor(request, env, true);
      if (!cors) return fail('origin not allowed', 403, read);
      const voter = await voterOf(request, env);
      if (!voter) return fail('voting is not configured', 503, cors);
      const problem = await vote(request, env, voter, fetchImpl, now);
      if (problem) return typeof problem === 'string' ? fail(problem, 400, cors) : fail(problem.error, problem.status, cors);
      const cache = globalThis.caches?.default;
      for (const p of ['/ratings', '/ratings/scores']) {
        const key = cacheKey(new URL(p, url));
        remembered(env).delete(key.url);   // this instance only
        if (cache) await cache.delete(key);
      }
      return json({ ok: true }, 200, { ...cors, 'Cache-Control': 'no-store' });
    }
    if (path === '/usage' && (request.method === 'POST' || request.method === 'DELETE')) {
      const noStore = { 'Cache-Control': 'no-store' };
      if (request.headers.get('Origin')) return fail('play reports come from updaters, not browsers', 403, noStore);
      const reporter = await voterOf(request, env);
      if (!reporter) return fail('reporting is not configured', 503, noStore);
      if (request.method === 'DELETE') {
        // The reporters row stays: it holds only the last report time, which the hourly limit needs.
        await env.DB.prepare('DELETE FROM plays WHERE reporter = ?').bind(reporter).run();
        return json({ ok: true }, 200, noStore);
      }
      const result = await report(request, url, env, reporter, fetchImpl, now);
      if (typeof result === 'string') return fail(result, 400, noStore);
      if (result.error) return fail(result.error, result.status, noStore);
      return json({ ok: true, ignored: result.ignored }, 200, noStore);
    }
    return fail('not found', 404, read);
  },
};
