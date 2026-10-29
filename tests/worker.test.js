import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker, { HOURLY_LIMIT } from '../worker/vote.js';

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

const coresJson = { data: [{ identifier: 'agg23.SNES', version: '0.4.4' }, { identifier: 'with space.Core', version: '1' }] };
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

test('/questions lists the seeded questions and choices in order', async () => {
  const response = await call(env, '/questions');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const questions = await data(response);
  assert.deepEqual(questions.map((q) => q.key), ['maintenance', 'recommend', 'ai_generated']);
  assert.deepEqual(questions[0].choices.map((c) => [c.key, c.score]), [['active', 1], ['occasional', 0.5], ['abandoned', 0]]);
  assert.equal(questions[2].choices[0].score, null);
  assert.equal(questions[1].weight, 0.6);
});

test('POST /vote refuses other origins and bad input', async () => {
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { origin: '' })).status, 403);
  assert.equal((await post(env, { core_id: 'nobody.Nothing', question: 'recommend', choice: 'yes' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'accuracy', choice: '5' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'maybe' })).status, 400);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'maintenance', choice: 'yes' })).status, 400);  // choice of another question
  const response = await call(env, '/vote', { method: 'POST', body: undefined });
  assert.equal(response.status, 400);
  assert.equal((await call(env, '/votes')).status, 200);
  assert.deepEqual(await data(await call(env, '/votes')), {});
});

test('a vote is stored once per voter, core and question; re-voting replaces, "" withdraws', async () => {
  const ok = await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(ok.headers.get('Vary'), 'Origin');
  await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'no' });
  await post(env, { core_id: 'agg23.SNES', question: 'maintenance', choice: 'active' });
  await post(env, { core_id: 'with space.Core', question: 'ai_generated', choice: 'yes' }, { ip: '5.6.7.8' });
  assert.deepEqual(await data(await call(env, '/votes')), {
    'agg23.SNES': { n: 1, tally: { recommend: { no: 1 }, maintenance: { active: 1 } } },
    'with space.Core': { n: 1, tally: { ai_generated: { yes: 1 } } },
  });
  assert.deepEqual(await data(await call(env, '/mine')), { 'agg23.SNES|recommend': 'no', 'agg23.SNES|maintenance': 'active' });
  assert.equal((await call(env, '/mine', { origin: 'https://evil.example' })).status, 403);
  assert.equal(env.DB.prepare("SELECT core_version AS v FROM votes WHERE core_id = 'agg23.SNES' LIMIT 1").first().v, '0.4.4');

  await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: '' });
  assert.deepEqual((await data(await call(env, '/votes')))['agg23.SNES'].tally, { maintenance: { active: 1 } });
});

test('/scores applies the shared formula', async () => {
  for (const ip of ['9.9.9.1', '9.9.9.2', '9.9.9.3']) {
    await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { ip });
    await post(env, { core_id: 'agg23.SNES', question: 'maintenance', choice: 'active' }, { ip });
  }
  const scores = await data(await call(env, '/scores'));
  assert.equal(scores['agg23.SNES'].n, 4);
  assert.equal(scores['agg23.SNES'].score, 78);   // 4 voters: 3 active+yes, 1 active only -> raw 100, shrunk
  assert.deepEqual(scores['agg23.SNES'].questions.recommend, { yes: 3, no: 0, total: 3 });
  assert.equal(scores['with space.Core'].score, null);
});

test('rate limit: HOURLY_LIMIT writes per voter per hour', async () => {
  const { env: limited } = fresh();
  const ip = '7.7.7.7';
  for (let i = 0; i < HOURLY_LIMIT; i++) {
    const r = await post(limited, { core_id: 'agg23.SNES', question: 'recommend', choice: i % 2 ? 'yes' : 'no' }, { ip });
    assert.equal(r.status, 200, `write ${i + 1}`);
  }
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { ip })).status, 429);
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { ip: '8.8.8.8' })).status, 200);
  clock += 3600 * 1000 + 1000;
  assert.equal((await post(limited, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { ip })).status, 200);
});

test('a retired choice is refused and left out of tallies', async () => {
  const { env: e, db } = fresh();
  await post(e, { core_id: 'agg23.SNES', question: 'maintenance', choice: 'occasional' });
  db.exec("UPDATE question_choices SET is_active = 0 WHERE key = 'occasional'");
  assert.equal((await post(e, { core_id: 'agg23.SNES', question: 'maintenance', choice: 'occasional' }, { ip: '2.2.2.2' })).status, 400);
  assert.deepEqual((await data(await call(e, '/questions')))[0].choices.map((c) => c.key), ['active', 'abandoned']);
  assert.deepEqual(await data(await call(e, '/votes')), { 'agg23.SNES': { n: 1, tally: {} } });
});

test('EXTRA_ORIGINS adds development origins without touching the production list', async () => {
  const { env: dev } = fresh();
  dev.EXTRA_ORIGINS = 'http://localhost:8000, http://127.0.0.1:8000';
  const local = await post(dev, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { origin: 'http://localhost:8000' });
  assert.equal(local.status, 200);
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8000');
  assert.equal((await post(dev, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { origin: 'http://localhost:9999' })).status, 403);
  assert.equal((await post(env, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { origin: 'http://localhost:8000' })).status, 403);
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
    await post(e, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' });
    const first = await data(await call(e, '/votes'));
    assert.equal(first['agg23.SNES'].n, 1);
    assert.deepEqual([...store.keys()], [`${BASE}/votes`]);
    await post(e, { core_id: 'agg23.SNES', question: 'recommend', choice: 'yes' }, { ip: '3.3.3.3' });   // purges
    assert.equal(store.size, 0);
    assert.equal((await data(await call(e, '/votes?nocache=1')))['agg23.SNES'].n, 2);
    e.DB.prepare("DELETE FROM votes").run();
    assert.equal((await data(await call(e, '/votes?other=2')))['agg23.SNES'].n, 2, 'query string must hit the cached copy');
  } finally {
    delete globalThis.caches;
  }
});

test('unknown paths and preflight', async () => {
  assert.equal((await call(env, '/nope')).status, 404);
  const preflight = await call(env, '/vote', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
});
