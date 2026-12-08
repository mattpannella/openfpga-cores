# openFPGA Core Ratings

Community 1–5 star ratings for Analogue Pocket openFPGA cores. Every core comes from the [openFPGA Library inventory](https://openfpga-library.github.io/analogue-pocket/); the votes come from players, no account needed.

- **Page:** `docs/`, static, published by GitHub Pages.
- **Vote service:** `worker/`, a Cloudflare Worker over a D1 (SQLite) database on the free plan.
- **Core list:** `docs/cores.json`, rebuilt daily by `scripts/build-cores.js` from the inventory API plus GitHub repository facts.

## How votes work

A voter is the salted SHA-256 of their network address, or of its /64 prefix for IPv6 (one connection usually owns the whole block); the address itself is never stored. Each voter has one answer per core and question, re-voting replaces it, and voting the same answer again withdraws it. A voter gets 45 writes an hour.

Questions and their choices live in the database (`worker/migrations/`) and drive the page, validation and scoring. To change them, write a migration. Never delete a question or choice with votes: set `is_active = 0` to retire it.

### Score

Players answer one question, `rating`, with a choice from `1` to `5`. A core's score is the average rating, rounded to one decimal, and `null` until it has a rating. `n` is the number of ratings. `docs/lib/score.js` is the single implementation, used by the page and the worker.

The earlier questions (`maintenance`, `recommend`, `ai_generated`) are retired by `0003_star_rating.sql`; their votes stay in the database but are not counted.

## API

Read endpoints are open to any origin and cached at the edge for 30 seconds.

| Endpoint | Returns |
|---|---|
| `GET /questions` | `{ data: [{ key, label, prompt, weight, choices: [{ key, label, score }] }] }` |
| `GET /votes` | `{ data: { "<core_id>": { n, tally: { "<question>": { "<choice>": count } } } } }` |
| `GET /scores` | `{ data: { "<core_id>": { n, score, questions: { rating: { "1": count, …, "5": count, total } } } } }`; `score` is 1–5 |
| `GET /mine` | this address's answers, `{ data: { "<core_id>|<question>": "<choice>" } }` (page origins only) |
| `POST /vote` | `{ core_id, question: "rating", choice: "1"…"5" }`; `choice: ""` withdraws (page origins only) |

`core_id` is the inventory's `identifier` (for example `agg23.SNES`), case-sensitive. The core list with GitHub facts is at `https://mattpannella.github.io/openfpga-cores/cores.json`.

## Development

```
npm test                                   # node --test, no dependencies
GITHUB_TOKEN=... node scripts/build-cores.js   # rebuild docs/cores.json (~215 GitHub calls)
npm run serve                              # serve docs/ on :8000; ES modules won't load from file://
```

### Worker

```
cd worker
npx wrangler login
npx wrangler d1 create openfpga-cores                  # paste database_id into wrangler.toml
npx wrangler d1 migrations apply openfpga-cores --remote
npx wrangler secret put SALT                            # any long random text
npx wrangler deploy
```

Then set `VOTES` in `docs/app.js` to the worker's URL.

### Local backend

By default a locally served page votes against the live worker, which allows the localhost origins through the `EXTRA_ORIGINS` var in `wrangler.toml` (remove it once Pages is live). To run the worker and a local D1 on `http://localhost:8787` instead, open the page as `http://localhost:8000/?votes=local`. `worker/.dev.vars` (loaded only by `wrangler dev`) supplies a dev `SALT` and the same origins.

```
cd worker
npx wrangler d1 migrations apply openfpga-cores --local
npx wrangler dev
```

In local dev every request has the same (empty) client address, so all votes come from one voter.

### Pages

Settings → Pages → Source: **GitHub Actions**. Settings → Actions → General → Workflow permissions: **Read and write**, so the daily job can commit `cores.json`. `.github/workflows/pages.yml` refreshes the core list on a schedule and deploys `docs/`.

## License

MIT. Core data and artwork belong to the openFPGA Library and the core authors.
