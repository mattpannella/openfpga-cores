// SPDX-License-Identifier: MIT
import { scoreAll } from '../docs/lib/score.js';

export const CORES_URL = 'https://mattpannella.github.io/openfpga-cores/cores.json';
const INVENTORY_URL = 'https://openfpga-library.github.io/analogue-pocket/api/v2/cores.json';   // fallback
export const ALLOWED_ORIGINS = ['https://mattpannella.github.io', 'https://openfpga-library.github.io'];
export const HOURLY_LIMIT = 45;
const READ_CACHE = 30, QUESTIONS_CACHE = 300, POPULARITY_CACHE = 600;
export const MAX_PLAYS = 200, GAME_LENGTH = 120, ACTIVE_DAYS = 90;
export const MIN_GAME_PLAYERS = 3, TOP_GAMES = 20;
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
  for (const source of [CORES_URL, INVENTORY_URL]) {
    try {
      const response = await fetchImpl(source, { headers: { 'User-Agent': 'openfpga-cores-votes' } });
      if (!response.ok) continue;
      const { data } = await response.json();
      cores.byId = new Map(data.map((c) => [c.identifier, { version: String(c.version || ''), platform_id: String(c.platform_id || '') }]));
      break;
    } catch (e) { /* try the next source, else keep the last list */ }
  }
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

// Body: { plays: [{ core_id, game?, played_at? }] }; latest played_at per platform wins.
const gameName = (g) => g.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, GAME_LENGTH);

async function report(request, env, reporter, fetchImpl, now) {
  let body;
  try { body = await request.json(); } catch (e) { return 'bad request'; }
  const list = body && typeof body === 'object' ? body.plays : null;
  if (!Array.isArray(list) || !list.length) return 'plays must be a non-empty list';
  if (list.length > MAX_PLAYS) return `at most ${MAX_PLAYS} plays`;

  const known = await knownCores(fetchImpl, now);
  if (!known) return { error: 'The core list is unavailable; try again shortly.', status: 503 };
  const seconds = Math.floor(now / 1000), byPlatform = new Map(), ignored = [];
  for (const p of list) {
    if (!p || typeof p !== 'object' || typeof p.core_id !== 'string') return 'each play needs a core_id';
    if (p.game != null && typeof p.game !== 'string') return 'game must be a string';
    const core = known.get(p.core_id);
    if (!core?.platform_id) { ignored.push(p.core_id); continue; }   // sideloaded or renamed cores
    const at = typeof p.played_at === 'string' ? Math.floor(Date.parse(p.played_at) / 1000) : NaN;
    const play = { ...core, core_id: p.core_id, game: gameName(p.game || ''), played_at: Number.isFinite(at) && at <= seconds + 60 ? at : null };
    const kept = byPlatform.get(core.platform_id);
    if (!kept || (play.played_at ?? -Infinity) >= (kept.played_at ?? -Infinity)) byPlatform.set(core.platform_id, play);
  }
  if (!byPlatform.size) return 'none of these cores are in the inventory';

  // One statement, so parallel reports can't both pass.
  const claim = await env.DB.prepare(
    `INSERT INTO reporters (reporter, reported_at, created_at) VALUES (?, ?, ?)
     ON CONFLICT (reporter) DO UPDATE SET reported_at = excluded.reported_at WHERE reporters.reported_at <= ?`)
    .bind(reporter, seconds, seconds, seconds - 3600).run();
  if (!claim.meta.changes) return { error: 'One report an hour; try again later.', status: 429 };

  // Skip unchanged rows to save writes.
  await env.DB.batch([...byPlatform.values()].map((p) => env.DB.prepare(
    `INSERT INTO plays (reporter, platform_id, core_id, core_version, game, played_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (reporter, platform_id) DO UPDATE SET core_id = excluded.core_id, core_version = excluded.core_version,
       game = excluded.game, played_at = excluded.played_at, updated_at = excluded.updated_at
     WHERE plays.core_id IS NOT excluded.core_id OR plays.core_version IS NOT excluded.core_version
        OR plays.game IS NOT excluded.game OR plays.played_at IS NOT excluded.played_at`)
    .bind(reporter, p.platform_id, p.core_id, p.version, p.game, p.played_at, seconds)));
  return { ignored };
}

// Active players whose latest core for the platform is this one, and their share.
async function popularity(env, now) {
  const { results } = await env.DB.prepare(
    `SELECT p.platform_id, p.core_id, COUNT(*) AS players
     FROM plays p JOIN reporters r ON r.reporter = p.reporter
     WHERE r.reported_at > ?
     GROUP BY p.platform_id, p.core_id`).bind(Math.floor(now / 1000) - ACTIVE_DAYS * 86400).all();
  const totals = {};
  for (const r of results) totals[r.platform_id] = (totals[r.platform_id] || 0) + r.players;
  return Object.fromEntries(results.map((r) => [r.core_id, { players: r.players, share: Math.round((1000 * r.players) / totals[r.platform_id]) / 1000 }]));
}

// Top games per platform; a game with fewer than MIN_GAME_PLAYERS players stays private.
async function games(env, now) {
  const { results } = await env.DB.prepare(
    `SELECT p.platform_id, p.game, COUNT(*) AS players
     FROM plays p JOIN reporters r ON r.reporter = p.reporter
     WHERE r.reported_at > ? AND p.game != ''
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

// Origin + path only, so a query string can't bypass the cache.
const cacheKey = (url) => new Request(new URL(url).origin + new URL(url).pathname);

// Cache API does nothing on workers.dev, so cache in memory too; concurrent misses share one query.
const memory = new WeakMap();   // env.DB -> Map(url -> { until, data })
const remembered = (env) => memory.get(env.DB) || memory.set(env.DB, new Map()).get(env.DB);

async function cached(ctx, env, url, seconds, produce, cors, now) {
  const cache = globalThis.caches?.default;
  const key = cacheKey(url);
  const hit = cache && await cache.match(key);
  if (hit) return hit;
  const mem = remembered(env);
  let entry = mem.get(key.url);
  if (!entry || entry.until <= now) {
    entry = { until: now + seconds * 1000, data: produce() };
    mem.set(key.url, entry);
    entry.data.catch(() => { if (mem.get(key.url) === entry) mem.delete(key.url); });
  }
  const response = json({ data: await entry.data }, 200, { ...cors, 'Cache-Control': `public, max-age=${seconds}` });
  if (cache) ctx.waitUntil(cache.put(key, response.clone()));
  return response;
}

export default {
  // deps are injected by tests; Cloudflare passes three arguments.
  async fetch(request, env, ctx, deps = {}) {
    const fetchImpl = deps.fetchImpl || fetch, now = deps.now ? deps.now() : Date.now();
    const url = new URL(request.url), path = url.pathname.replace(/\/+$/, '') || '/';
    const read = corsFor(request, env, false);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsFor(request, env, true) || read });
    }
    if (request.method === 'GET') {
      if (path === '/questions') return cached(ctx, env, url.toString(), QUESTIONS_CACHE, () => questions(env), read, now);
      if (path === '/votes') return cached(ctx, env, url.toString(), READ_CACHE, () => votes(env), read, now);
      if (path === '/scores') return cached(ctx, env, url.toString(), READ_CACHE, async () => scoreAll(await questions(env), await votes(env)), read, now);
      if (path === '/games') return cached(ctx, env, url.toString(), POPULARITY_CACHE, () => games(env, now), read, now);
      if (path === '/popularity') return cached(ctx, env, url.toString(), POPULARITY_CACHE, () => popularity(env, now), read, now);
      if (path === '/mine') {
        const cors = corsFor(request, env, true);
        if (!cors) return fail('origin not allowed', 403, read);
        const voter = await voterOf(request, env);
        if (!voter) return fail('voting is not configured', 503, cors);
        return json({ data: await mine(env, voter) }, 200, { ...cors, 'Cache-Control': 'no-store' });
      }
    }
    if (request.method === 'POST' && path === '/vote') {
      const cors = corsFor(request, env, true);
      if (!cors) return fail('origin not allowed', 403, read);
      const voter = await voterOf(request, env);
      if (!voter) return fail('voting is not configured', 503, cors);
      const problem = await vote(request, env, voter, fetchImpl, now);
      if (problem) return typeof problem === 'string' ? fail(problem, 400, cors) : fail(problem.error, problem.status, cors);
      const cache = globalThis.caches?.default;
      for (const p of ['/votes', '/scores']) {
        const key = cacheKey(new URL(p, url));
        remembered(env).delete(key.url);   // this instance only
        if (cache) await cache.delete(key);
      }
      return json({ ok: true }, 200, { ...cors, 'Cache-Control': 'no-store' });
    }
    if (path === '/plays' && (request.method === 'POST' || request.method === 'DELETE')) {
      const noStore = { 'Cache-Control': 'no-store' };
      if (request.headers.get('Origin')) return fail('play reports come from updaters, not browsers', 403, noStore);
      const reporter = await voterOf(request, env);
      if (!reporter) return fail('reporting is not configured', 503, noStore);
      if (request.method === 'DELETE') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM plays WHERE reporter = ?').bind(reporter),
          env.DB.prepare('DELETE FROM reporters WHERE reporter = ?').bind(reporter),
        ]);
        return json({ ok: true }, 200, noStore);
      }
      const result = await report(request, env, reporter, fetchImpl, now);
      if (typeof result === 'string') return fail(result, 400, noStore);
      if (result.error) return fail(result.error, result.status, noStore);
      return json({ ok: true, ignored: result.ignored }, 200, noStore);
    }
    return fail('not found', 404, read);
  },
};
