
## How votes work

## API

Read endpoints are open to any origin and cached at the edge for 30 seconds.

| Endpoint | Returns |
|---|---|
| `GET /ratings/questions` | `{ data: [{ key, label, prompt, weight, choices: [{ key, label, score }] }] }` |
| `GET /ratings` | `{ data: { "<core_id>": { n, tally: { "<question>": { "<choice>": count } } } } }` |
| `GET /ratings/scores` | `{ data: { "<core_id>": { n, score, questions: { rating: { "1": count, …, "5": count, total } } } } }`; `score` is 1–5 |
| `GET /ratings/mine` | this address's answers, `{ data: { "<core_id>|<question>": "<choice>" } }` (page origins only) |
| `POST /ratings` | `{ core_id, question: "rating", choice: "1"…"5" }`; `choice: ""` withdraws (page origins only) |
| `GET /usage/cores` | `{ data: { "<core_id>": { players, share } } }`: active players whose latest core for the platform is this one; `share` is 0–1 within the platform. Cached 10 minutes |
| `GET /usage/games` | `{ data: { "<platform_id>": [{ game, players }] } }`: up to 20 per platform, only games with 3+ players. Cached 10 minutes |
| `GET /usage/plays?page=1` | `{ data: [{ platform_id, core_id, core_version, game, played_on }], page, pages, total, next, as_of }`: every stored play (the newest per player and platform), 1000 per page, with no player id. `played_on` is a UTC date or null, and `game` is `""` unless 3+ players have it. `next` is the next page number or null. All pages come from one snapshot, rebuilt every 10 minutes; `as_of` names it, so a change between pages means the list was rebuilt mid-way |
| `POST /usage` | body: the Pocket's `recent.bin`, unmodified (`application/octet-stream`); optional `?played_at=2026-12-08T20:00:00Z` (ISO 8601 with a zone, defaults to now) is when the newest play happened; every stored play is dated with it, except one unchanged since an earlier report, which keeps its first time. Returns `{ ok, ignored: [core_id…] }` for cores not in the inventory. One report an hour; updaters only (requests with an `Origin` are refused) |
| `DELETE /usage` | forgets this address's usage data |

`core_id` is the inventory's `identifier` (for example `agg23.SNES`)

### `recent.bin`

The Pocket's recently played list: up to 12 records of 340 bytes, newest first, with no timestamps. Each record is four zero-padded UTF-8 strings:

| Offset | Size | Field |
|---|---|---|
| 0 | 16 | platform folder (`gba`) |
| 16 | 32 | core author (`mincer_ray`) |
| 48 | 32 | core name (`GBA`) |
| 80 | 260 | game path (`/Assets/gba/common/…/Game (USA).gba`) |

`core_id` is `author.name`. Only the first record per platform is kept, the game is stored as the file's base name, each play's `played_at` is approximate (the file has no times), and a player counts as active while their newest play is under 90 days old.
