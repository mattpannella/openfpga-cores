
## How votes work

## API

Read endpoints are open to any origin and cached at the edge for 30 seconds.

| Endpoint | Returns |
|---|---|
| `GET /questions` | `{ data: [{ key, label, prompt, weight, choices: [{ key, label, score }] }] }` |
| `GET /votes` | `{ data: { "<core_id>": { n, tally: { "<question>": { "<choice>": count } } } } }` |
| `GET /scores` | `{ data: { "<core_id>": { n, score, questions: { rating: { "1": count, …, "5": count, total } } } } }`; `score` is 1–5 |
| `GET /mine` | this address's answers, `{ data: { "<core_id>|<question>": "<choice>" } }` (page origins only) |
| `POST /vote` | `{ core_id, question: "rating", choice: "1"…"5" }`; `choice: ""` withdraws (page origins only) |

`core_id` is the inventory's `identifier` (for example `agg23.SNES`)
