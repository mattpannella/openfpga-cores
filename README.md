# openFPGA cores API

Base URL: `https://openfpga-cores.mattpannella.workers.dev`

The full spec is in [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1). Open it in [Swagger Editor](https://editor.swagger.io), Redoc or Postman to browse and try the endpoints.

`core_id` is the openFPGA inventory's `identifier` (`agg23.SNES`), and `platform_id` is its platform (`snes`). GET endpoints are open to any origin and cached, so data can be a few minutes old. Errors are `{ "error": "<message>" }`. Ratings and reports are tied to the caller's IP address, stored only as a salted hash.

## Ratings

| Endpoint | Description | Cache |
|---|---|---|
| `GET /ratings/questions` | the rating question and its 1–5 choices | 5 min |
| `GET /ratings` | star counts per core | 30 s |
| `GET /ratings/scores` | average rating and counts per core | 30 s |
| `GET /ratings/mine` | the caller's own ratings (website only) | none |
| `POST /ratings` | rate, re-rate or withdraw (`choice: ""`): `{ core_id, question: "rating", choice: "1"…"5" }`. Website only, up to 45 changes an hour | |

## Usage

| Endpoint | Description | Cache |
|---|---|---|
| `POST /usage` | report usage: send `recent.bin` as the body, with optional `?played_at=<ISO 8601 time with zone>` (defaults to now). Updaters only, once an hour | |
| `DELETE /usage` | delete the caller's plays | |
| `GET /usage/cores` | active players per core, with its `platform_id` and its share of that platform (active = played in the last 90 days) | 10 min |
| `GET /usage/games` | top 20 games per platform; a game appears only once 3 players have it | 10 min |
| `GET /usage/plays?page=1` | every stored play, with no player id, 1000 per page | 10 min |

Reporting from an updater:

```
curl -X POST "https://openfpga-cores.mattpannella.workers.dev/usage?played_at=2026-12-08T20:00:00Z" \
  -H "Content-Type: application/octet-stream" --data-binary @recent.bin
```

## `recent.bin`

The Pocket's recently played list, sent unmodified as the report body. It holds up to 12 records of 340 bytes, newest first, with **no timestamps**. Each record is four zero-padded UTF-8 strings:

| Offset | Size | Field |
|---|---|---|
| 0 | 16 | platform folder (`gba`) |
| 16 | 32 | core author (`mincer_ray`) |
| 48 | 32 | core name (`GBA`) |
| 80 | 260 | game path (`/Assets/gba/common/…/Game (USA).gba`) |

`core_id` is `author.name`. Send the file's modified time as `played_at`. It dates the newest record; dates for the other records are approximate.
