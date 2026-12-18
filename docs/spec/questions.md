# Audience questions: HTTP and real time (version 1)

Design: [ADR-027](../adr/0027-audience-questions.md). JSON, `Cache-Control: no-store`. Every state change needs
`X-PPTaken-CSRF: 1` and a same-origin `Origin`.

## Shapes

```ts
QaSessionView = { id, code, joinUrl, deckId: string | null, deckTitle: string | null, title,
  accepting: boolean, review: boolean, screen: { show: "none" | "code" | "question", questionId: string | null },
  createdAt, expiresAt, counts: { questions: number, held: number } }
HostQuestion     = { id, text, name: string | null, votes, status: "visible" | "held" | "hidden", answered: boolean, createdAt }
AudienceQuestion = { id, text, name: string | null, votes, answered: boolean, mine: boolean, held: boolean, createdAt }
ScreenState      = { show: "none" | "code" | "question", code, joinUrl, question: { text, name, votes } | null }
```

Times are ISO 8601 strings.

## Presenter (owner session)

| Method and path | Purpose |
|---|---|
| `GET /api/v1/questions[?deck=<id>]` | `{ sessions: QaSessionView[] }` |
| `POST /api/v1/questions` `{ deckId?, title? }` | The deck's open session (200) or a new one (201): `{ qa }` |
| `GET /api/v1/questions/:id` | `{ qa, version, questions: HostQuestion[] }`; `ETag`, `If-None-Match` gives 304 |
| `PATCH /api/v1/questions/:id` `{ accepting?, review?, title? }` | Pause, review, rename |
| `POST /api/v1/questions/:id/code` | New code: `{ qa }` |
| `PUT /api/v1/questions/:id/screen` `{ show, questionId? }` | What the room sees |
| `PATCH /api/v1/questions/:id/items/:qid` `{ status?: "visible" \| "hidden", answered? }` | Moderate |
| `POST /api/v1/questions/:id/ticket` `{ role: "host" \| "screen" }` | `{ ticket }`, 60 s |
| `GET /api/v1/questions/:id/export.csv` | Download |
| `DELETE /api/v1/questions/:id` | Destroy (204) |

## Audience (no account)

`GET /q/:code` is the page. A failed lookup is always the same 404.

| Method and path | Purpose |
|---|---|
| `POST /api/v1/q/join` `{ code, ticket? }` | `{ sessionId, ticket, title, accepting }` |
| `GET /api/v1/q/:sessionId` | `{ version, seq, accepting, questions: AudienceQuestion[], voted: string[] }` |
| `POST /api/v1/q/:sessionId/questions` `{ text, name?, nonce }` | `{ question, duplicate }` |
| `PUT` / `DELETE /api/v1/q/:sessionId/questions/:qid/vote` | `{ votes, voted }` |

The last three send `Authorization: Participant <ticket>`. A bad ticket or an ended session is `404`.

## Real time: `/ws/q`

First frame: `{ "v": 1, "type": "auth", "role": "audience" | "host" | "screen", "credential": "<ticket>" }`. Client frames: `auth`,
`ping`. At most 1 KB inbound.

| Server frame | Roles |
|---|---|
| `welcome { seq, boot }`, `pong`, `ended` | all |
| `q { seq, q }` (insert or replace), `q-remove { seq, id }` | audience (audience view), host (host view) |
| `votes { seq, counts: [[id, n]] }` (at most every 500 ms) | audience, host |
| `room { seq, accepting, review }` | audience, host |
| `screen { show, code, joinUrl, question }` | screen, host |

A client that sees a gap in `seq`, or a new `boot`, fetches a fresh snapshot.

## Limits

Per person (participant id): 3 questions and 30 votes a minute, 30 snapshot reads a minute. Per network address: 60
questions, 1200 votes, 6000 snapshot reads and 300 joins or page loads a minute (a room shares one address), 400
sockets. Per page: 120 questions and 3000 votes a minute, 500 questions in total, 20 open pages per instance. Wrong
codes: 100 in 10 minutes per address and 600 for the instance, then `429` with `Retry-After`. Audience bodies are at
most 4 KB. Audience routes never use the panel's 300 requests a minute limit.
