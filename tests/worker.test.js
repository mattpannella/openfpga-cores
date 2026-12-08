import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker, { HOURLY_LIMIT, voterAddress, GAME_LENGTH, MIN_GAME_PLAYERS, TOP_GAMES } from '../worker/vote.js';

const MIGRATIONS = new URL('../worker/migrations/', import.meta.url);
const ORIGIN = 'https://mattpannella.github.io';
const BASE = 'https://votes.example';

function d1(db) {
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: () => db.prepare(sql).get(...args) ?? null,
    all: () => ({ results: db.prepare(sql).all(...args) }),
    run: () => ({ meta: db.prepare(sql).run(...args) }),
  });
  return { prepare: (sql) => statement(sql), batch: async (list) => list.map((s) => s.all()) };
}

function fresh() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).sort()) db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  return { env: { DB: d1(db), SALT: 'test' }, db };
}

const coresJson = { data: [
  { identifier: 'agg23.SNES', version: '0.4.4', platform_id: 'snes' },
  { identifier: 'other.SNES', version: '2.0', platform_id: 'snes' },
  { identifier: 'agg23.GB', version: '1.1', platform_id: 'gb' },
  { identifier: 'with space.Core', version: '1', platform_id: 'misc' },
] };
const fetchImpl = async () => new Response(JSON.stringify(coresJson), { status: 200 });
let clock = Date.parse('2026-10-29T12:00:00Z');
const deps = { fetchImpl, now: () => clock };
const ctx = { waitUntil() {} };

const call = (env, path, { method = 'GET', body, origin = ORIGIN, ip = '1.2.3.4' } = {}) => {
  const headers = { 'CF-Connecting-IP': ip, ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  return worker.fetch(new Request(BASE + path, { method, headers, body: body && JSON.stringify(body) }), env, ctx, deps);
};
const post = (env, body, opts) => call(env, '/vote', { method: 'POST', body, ...opts });
const data = async (response) => (await response.json()).data;

let env;
before(() => { ({ env } = fresh()); });

test('/questions lists only the star rating, 1 to 5', async () => {
  const response = await call(env, '/questions');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const questions = await data(response);
  assert.deepEqual(questions.map((q) => q.key), ['rating']);
  assert.deepEqual(questions[0].choices.map((c) => [c.key, c.score]), [['1', 1], ['2', 2], ['3', 3], ['4', 4], ['5', 5]]);
});

test('POST /vote refuses other origins and bad input', async () => {
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { origin: '' })).status, 403);
  assert.equal((await post(env, { core_id: 'nobody.Nothing', question: 'rating', choice: '5' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'accuracy', choice: '5' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '6' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' })).status, 400);  // retired question
  const response = await call(env, '/vote', { method: 'POST', body: undefined });
  assert.equal(response.status, 400);
  assert.equal((await call(env, '/votes')).status, 200);
  assert.deepEqual(await data(await call(env, '/votes')), {});
});

test('a rating is stored once per voter and core; re-rating replaces, "" withdraws', async () => {
  const ok = await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '5' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(ok.headers.get('Vary'), 'Origin');
  await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '3' });
  await post(env, { core_id: 'with space.Core', question: 'rating', choice: '4' }, { ip: '5.6.7.8' });
  assert.deepEqual(await data(await call(env, '/votes')), {
    'agg23.SNES': { n: 1, tally: { rating: { 3: 1 } } },
    'with space.Core': { n: 1, tally: { rating: { 4: 1 } } },
  });
  assert.deepEqual(await data(await call(env, '/mine')), { 'agg23.SNES|rating': '3' });
  assert.equal((await call(env, '/mine', { origin: 'https://evil.example' })).status, 403);
  assert.equal(env.DB.prepare("SELECT core_version AS v FROM votes WHERE core_id = 'agg23.SNES' LIMIT 1").first().v, '0.4.4');

  await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '' });
  assert.equal((await data(await call(env, '/votes')))['agg23.SNES'], undefined);
});

test('/scores serves the average rating', async () => {
  for (const [ip, stars] of [['9.9.9.1', '5'], ['9.9.9.2', '4'], ['9.9.9.3', '4']]) {
    await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: stars }, { ip });
  }
  const scores = await data(await call(env, '/scores'));
  assert.equal(scores['agg23.SNES'].n, 3);
  assert.equal(scores['agg23.SNES'].score, 4.3);
  assert.deepEqual(scores['agg23.SNES'].questions.rating, { 1: 0, 2: 0, 3: 0, 4: 2, 5: 1, total: 3 });
  assert.equal(scores['with space.Core'].score, 4);
});

test('votes on retired questions are hidden from tallies', async () => {
  const { env: e, db } = fresh();
  db.exec("INSERT INTO votes (voter, core_id, question_id, choice_id, created_at, updated_at) VALUES ('old', 'agg23.SNES', 2, 4, 0, 0)");
  assert.deepEqual(await data(await call(e, '/votes')), {});
});

test('rate limit: HOURLY_LIMIT writes per voter per hour', async () => {
  const { env: limited } = fresh();
  const ip = '7.7.7.7';
  for (let i = 0; i < HOURLY_LIMIT; i++) {
    const r = await post(limited, { core_id: 'agg23.SNES', question: 'rating', choice: i % 2 ? '5' : '1' }, { ip });
    assert.equal(r.status, 200, `write ${i + 1}`);
  }
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip })).status, 429);
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip: '8.8.8.8' })).status, 200);
  clock += 3600 * 1000 + 1000;
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip })).status, 200);
});

test('a retired choice is refused and left out of tallies', async () => {
  const { env: e, db } = fresh();
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '1' });
  db.exec("UPDATE question_choices SET is_active = 0 WHERE question_id = 4 AND key = '1'");
  assert.equal((await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '1' }, { ip: '2.2.2.2' })).status, 400);
  assert.deepEqual((await data(await call(e, '/questions')))[0].choices.map((c) => c.key), ['2', '3', '4', '5']);
  assert.deepEqual(await data(await call(e, '/votes')), { 'agg23.SNES': { n: 1, tally: {} } });
});

test('EXTRA_ORIGINS adds development origins without touching the production list', async () => {
  const { env: dev } = fresh();
  dev.EXTRA_ORIGINS = 'http://localhost:8000, http://127.0.0.1:8000';
  const local = await post(dev, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { origin: 'http://localhost:8000' });
  assert.equal(local.status, 200);
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8000');
  assert.equal((await post(dev, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { origin: 'http://localhost:9999' })).status, 403);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { origin: 'http://localhost:8000' })).status, 403);
});

test('edge cache ignores query strings and is purged by a write', async () => {
  const store = new Map();
  globalThis.caches = { default: {
    match: async (req) => store.get(req.url)?.clone() ?? undefined,
    put: async (req, res) => { store.set(req.url, res); },
    delete: async (req) => store.delete(req.url),
  } };
  try {
    const { env: e } = fresh();
    await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' });
    const first = await data(await call(e, '/votes'));
    assert.equal(first['agg23.SNES'].n, 1);
    assert.deepEqual([...store.keys()], [`${BASE}/votes`]);
    await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip: '3.3.3.3' });   // purges
    assert.equal(store.size, 0);
    assert.equal((await data(await call(e, '/votes?nocache=1')))['agg23.SNES'].n, 2);
    e.DB.prepare("DELETE FROM votes").run();
    assert.equal((await data(await call(e, '/votes?other=2')))['agg23.SNES'].n, 2, 'query string must hit the cached copy');
  } finally {
    delete globalThis.caches;
  }
});

test('an IPv6 /64 is one voter; IPv4 addresses stay whole', async () => {
  assert.equal(voterAddress('2001:0db8:0001:0002:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(voterAddress('2001:db8:1:2:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
  assert.equal(voterAddress('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(voterAddress('::1'), '0:0:0:0::/64');
  assert.equal(voterAddress('1.2.3.4'), '1.2.3.4');
  assert.equal(voterAddress('::ffff:1.2.3.4'), '::ffff:1.2.3.4');
  const { env: e } = fresh();
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip: '2001:db8:1:2::a' });
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '1' }, { ip: '2001:db8:1:2::b' });   // same /64: replaces
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '4' }, { ip: '2001:db8:1:3::a' });   // next /64: new voter
  assert.deepEqual((await data(await call(e, '/votes')))['agg23.SNES'], { n: 2, tally: { rating: { 1: 1, 4: 1 } } });
});

test('a null or non-object body is a 400, not a crash', async () => {
  for (const raw of ['null', '5', '"x"']) {
    const r = await worker.fetch(new Request(BASE + '/vote', { method: 'POST', headers: { Origin: ORIGIN, 'CF-Connecting-IP': '1.1.1.1' }, body: raw }), env, ctx, deps);
    assert.equal(r.status, 400, raw);
  }
});

test('without a SALT, voting fails closed', async () => {
  const { env: e } = fresh();
  delete e.SALT;
  assert.equal((await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' })).status, 503);
  assert.equal((await call(e, '/mine')).status, 503);
  assert.equal(e.DB.prepare('SELECT COUNT(*) AS n FROM votes').first().n, 0);
});

test('parallel votes cannot get past the hourly limit', async () => {
  const { env: e } = fresh();
  // Real D1 answers over the network; yield on every query so parallel requests interleave.
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const db = e.DB, slow = (st) => ({
    bind: (...a) => slow(st.bind(...a)),
    first: async () => (await tick(), st.first()), all: async () => (await tick(), st.all()), run: async () => (await tick(), st.run()),
  });
  e.DB = { prepare: (sql) => slow(db.prepare(sql)), batch: async (list) => { await tick(); return Promise.all(list.map((st) => st.all())); } };
  const results = await Promise.all(Array.from({ length: HOURLY_LIMIT + 15 }, (_, i) =>
    post(e, { core_id: 'agg23.SNES', question: 'rating', choice: String((i % 5) + 1) }, { ip: '6.6.6.6' })));
  assert.equal(results.filter((r) => r.status === 200).length, HOURLY_LIMIT);
  assert.equal(results.filter((r) => r.status === 429).length, 15);
});

test("old vote_events are cleared for every voter, not just the one voting", async () => {
  const { env: e, db } = fresh();
  db.exec(`INSERT INTO vote_events (voter, created_at) VALUES ('gone', ${Math.floor(clock / 1000) - 7200})`);
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip: '4.4.4.4' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM vote_events WHERE voter = 'gone'").get().n, 0);
});

test('core list: falls back to the inventory, refuses votes when neither loads', async () => {
  // A fresh module copy, so the core list cache starts empty.
  const { default: fresh_worker } = await import('../worker/vote.js?core-list');
  const { env: e } = fresh();
  const send = (fetchImpl, ip) => fresh_worker.fetch(new Request(BASE + '/vote', {
    method: 'POST', headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' },
    body: JSON.stringify({ core_id: 'agg23.SNES', question: 'rating', choice: '5' }),
  }), e, ctx, { fetchImpl, now: () => clock });
  const down = async () => new Response('', { status: 404 });
  assert.equal((await send(down, '1.0.0.1')).status, 503);
  const seen = [];
  const inventoryOnly = async (url) => { seen.push(url); return url.includes('openfpga-library') ? new Response(JSON.stringify(coresJson)) : new Response('', { status: 404 }); };
  clock += 31000;   // past the retry window
  assert.equal((await send(inventoryOnly, '1.0.0.2')).status, 200);
  assert.equal(seen.length, 2);
});

test('reads are kept in memory for 30 seconds, and a vote refreshes them', async () => {
  const { env: e, db } = fresh();
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '5' }, { ip: '1.0.0.9' });
  assert.equal((await data(await call(e, '/votes')))['agg23.SNES'].n, 1);
  db.exec("INSERT INTO votes (voter, core_id, question_id, choice_id, created_at, updated_at) SELECT 'x', 'agg23.SNES', 4, id, 0, 0 FROM question_choices WHERE question_id = 4 AND key = '3'");
  assert.equal((await data(await call(e, '/votes')))['agg23.SNES'].n, 1, 'served from memory');
  clock += 31000;
  assert.equal((await data(await call(e, '/votes')))['agg23.SNES'].n, 2, 'expired');
  db.exec("DELETE FROM votes WHERE voter = 'x'");
  await post(e, { core_id: 'agg23.SNES', question: 'rating', choice: '4' }, { ip: '1.0.0.8' });
  assert.equal((await data(await call(e, '/votes')))['agg23.SNES'].n, 2, 'a vote clears it');
});

const plays = (env, list, opts = {}) => call(env, '/plays', { method: 'POST', body: { plays: list }, origin: '', ...opts });
const forget = (env, opts = {}) => call(env, '/plays', { method: 'DELETE', origin: '', ...opts });
const rows = (db) => db.prepare('SELECT platform_id, core_id, core_version, game, played_at FROM plays ORDER BY platform_id').all();

test('POST /plays keeps the latest core and game per platform, taking the platform from the core list', async () => {
  const { env: e, db } = fresh();
  const r = await plays(e, [
    { core_id: 'agg23.SNES', game: 'C:\\Users\\alice\\roms\\Super Metroid.sfc', played_at: '2026-10-28T10:00:00Z' },
    { core_id: 'other.SNES', game: 'F-Zero.sfc', played_at: '2026-10-29T09:00:00Z' },   // same platform, later: wins
    { core_id: 'agg23.GB', game: '/home/bob/Tetris\u0007.gb', played_at: '2030-01-01T00:00:00Z' },   // future: dropped
    { core_id: 'sideloaded.Thing' },
  ]);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, ignored: ['sideloaded.Thing'] });
  assert.deepEqual(rows(db).map((x) => ({ ...x })), [
    { platform_id: 'gb', core_id: 'agg23.GB', core_version: '1.1', game: 'Tetris.gb', played_at: null },
    { platform_id: 'snes', core_id: 'other.SNES', core_version: '2.0', game: 'F-Zero.sfc', played_at: Date.parse('2026-10-29T09:00:00Z') / 1000 },
  ]);

  assert.equal((await plays(e, [{ core_id: 'agg23.SNES' }])).status, 429, 'one report an hour');
  clock += 3601 * 1000;
  assert.equal((await plays(e, [{ core_id: 'agg23.SNES', game: 'x'.repeat(500) }])).status, 200);
  const snes = rows(db).find((x) => x.platform_id === 'snes');
  assert.equal(snes.core_id, 'agg23.SNES');
  assert.equal(snes.game.length, GAME_LENGTH);
  assert.equal(rows(db).find((x) => x.platform_id === 'gb').core_id, 'agg23.GB', 'platforms left out are kept');
});

test('POST /plays refuses browsers and bad input', async () => {
  const { env: e } = fresh();
  assert.equal((await plays(e, [{ core_id: 'agg23.SNES' }], { origin: 'https://evil.example' })).status, 403);
  assert.equal((await plays(e, [{ core_id: 'agg23.SNES' }], { origin: ORIGIN })).status, 403);
  assert.equal((await plays(e, [])).status, 400);
  assert.equal((await plays(e, [{ game: 'x' }])).status, 400);
  assert.equal((await plays(e, [{ core_id: 'agg23.SNES', game: 5 }])).status, 400);
  assert.equal((await plays(e, [{ core_id: 'nobody.Nothing' }])).status, 400);
  assert.equal((await plays(e, Array(201).fill({ core_id: 'agg23.SNES' }))).status, 400);
  assert.equal((await call(e, '/plays', { method: 'POST', body: { other: 1 }, origin: '' })).status, 400);
  delete e.SALT;
  assert.equal((await plays(e, [{ core_id: 'agg23.SNES' }])).status, 503);
});

test('DELETE /plays forgets this reporter only', async () => {
  const { env: e, db } = fresh();
  await plays(e, [{ core_id: 'agg23.SNES' }], { ip: '10.0.0.1' });
  await plays(e, [{ core_id: 'agg23.GB' }], { ip: '10.0.0.2' });
  assert.equal((await forget(e, { origin: 'https://evil.example', ip: '10.0.0.1' })).status, 403);
  assert.equal((await forget(e, { ip: '10.0.0.1' })).status, 200);
  assert.deepEqual(rows(db).map((x) => x.core_id), ['agg23.GB']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reporters').get().n, 1);
});

test('/popularity counts active players per core and their share of the platform', async () => {
  const { env: e, db } = fresh();
  await plays(e, [{ core_id: 'agg23.SNES' }, { core_id: 'agg23.GB' }], { ip: '10.0.1.1' });
  await plays(e, [{ core_id: 'agg23.SNES' }], { ip: '10.0.1.2' });
  await plays(e, [{ core_id: 'other.SNES' }], { ip: '10.0.1.3' });
  await plays(e, [{ core_id: 'other.SNES' }], { ip: '10.0.1.4' });
  db.exec(`UPDATE reporters SET reported_at = ${Math.floor(clock / 1000) - 91 * 86400} WHERE rowid = (SELECT MAX(rowid) FROM reporters)`);   // gone quiet
  const response = await call(e, '/popularity');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await data(response), {
    'agg23.SNES': { players: 2, share: 0.667 },
    'other.SNES': { players: 1, share: 0.333 },
    'agg23.GB': { players: 1, share: 1 },
  });
});

test('/games lists the most played games per platform and hides rare ones', async () => {
  const { env: e, db } = fresh();
  const snes = ['Super Metroid.sfc', 'super metroid.smc', 'Super Metroid.sfc', 'F-Zero.sfc', 'F-Zero.sfc', 'F-Zero.sfc', 'F-Zero.sfc', 'My Homebrew.sfc'];
  for (const [i, game] of snes.entries()) await plays(e, [{ core_id: 'agg23.SNES', game }], { ip: `10.0.2.${i}` });
  await plays(e, [{ core_id: 'agg23.GB', game: 'Tetris.gb' }], { ip: '10.0.2.50' });
  await plays(e, [{ core_id: 'agg23.SNES', game: 'Super Metroid.sfc' }], { ip: '10.0.2.60' });
  db.exec(`UPDATE reporters SET reported_at = 0 WHERE rowid = (SELECT MAX(rowid) FROM reporters)`);   // inactive: not counted
  assert.deepEqual(await data(await call(e, '/games')), {
    snes: [{ game: 'F-Zero', players: 4 }, { game: 'Super Metroid', players: 3 }],
  });
  assert.equal(MIN_GAME_PLAYERS, 3);
  assert.equal(TOP_GAMES, 20);
});

test('unknown paths and preflight', async () => {
  assert.equal((await call(env, '/nope')).status, 404);
  const preflight = await call(env, '/vote', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
});
