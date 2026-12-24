# Live quiz · API

Decisions in [ADR-028](../adr/0028-live-quiz.md). `PPTAKEN_QUIZ=off` turns it off: the owner API answers 403 and
`/play/…` answers 404.

## Limits

| What | Limit |
| --- | --- |
| Open quizzes per instance | 10 |
| Questions per quiz | 30, each 1–200 characters |
| Options per question | 2–4, each 1–80 characters |
| Seconds per question | 10, 20, 30 or 60, after 4 s of "get ready" |
| Players per quiz | 300 |
| Nickname | 1–20 characters, unique |
| Lifetime | 30 min idle, 12 h at most |

## Presenter (owner session + CSRF; API tokens are refused)

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /api/v1/quizzes` | | `{ quizzes }` |
| `POST /api/v1/quizzes` | `{ title? }` | `201 { quiz }` |
| `GET /api/v1/quizzes/:id` | | `{ quiz }` |
| `PATCH /api/v1/quizzes/:id` | `{ title?, questions?, showOnPhones? }` | `{ quiz }`; questions and `showOnPhones` only in the lobby |
| `POST /api/v1/quizzes/:id/next` | `{ step }` | `{ quiz }`; a stale `step` changes nothing |
| `POST /api/v1/quizzes/:id/reset` | | `{ quiz }`; lobby, same players, no points |
| `DELETE /api/v1/quizzes/:id/players/:playerId` | | `204` |
| `POST /api/v1/quizzes/:id/ticket` | `{ role: "host" \| "screen" }` | `{ ticket }` for the socket, 60 s |
| `DELETE /api/v1/quizzes/:id` | | `204`; destroys it |

`quiz` is `{ id, code, joinUrl, title, questions, showOnPhones, phase, step, index, playerCount, createdAt, expiresAt }`; a question
is `{ text, options, correct, seconds }`.

## Agents (MCP, scope `quiz:draft`)

Offered only while quizzes are on. An agent writes the quiz; running it stays with the owner.

| Tool | Input | Result |
| --- | --- | --- |
| `save_quiz` | `{ quiz_id?, title?, questions?, show_on_phones? }` | Without `quiz_id` creates (questions required); with it changes the title and/or replaces every question, only in the lobby. Invalid questions store nothing |
| `get_quiz` | `{ quiz_id? }` | Without `quiz_id`, `{ quizzes }`; with it, the quiz and its `questions` |

A quiz is `{ quiz_id, title, question_count, phase, show_on_phones, expires_at, url }`; `url` is the owner's page `/quiz/<id>`. Players
and the join code are never returned.

## Players (no account, no cookies)

`GET /play/:code` is the page. The calls after `join` send `Authorization: Participant <ticket>`.

| Method and path | Body | Answer |
| --- | --- | --- |
| `POST /api/v1/play/join` | `{ code, ticket? }` | `{ quizId, ticket, title, name }` |
| `POST /api/v1/play/:quizId/player` | `{ name }` | `{ name }`; `409 NAME_TAKEN`, `409 LIMIT_EXCEEDED` |
| `GET /api/v1/play/:quizId` | | `{ now, state }`; `state` is `null` without a nickname |
| `POST /api/v1/play/:quizId/answer` | `{ step, choice }` | `{ ok: true }`; `409 PAUSED` when closed |

A player's `state.question` carries empty strings for `text` and every option (their number stays) unless the quiz has
`showOnPhones`, which is off by default. The room screen always gets the text.

Unknown, ended and expired quizzes are all the same `404`. A repeated answer keeps the first one.

## Socket `/ws/quiz`

The first frame is `{ v: 1, type: "auth", role, credential }` (`audience` uses the participant ticket, `host` and
`screen` an owner ticket); then only `ping`. The server sends `welcome`, `pong`, `room` (presenter and screen),
`player` (one phone), `removed` and `ended` (close 4004). `room` and `player` carry `now` (server clock) and the whole
`state`; the shapes are in `packages/realtime/src/quiz-protocol.ts`. A presenter's `room` carries `version`, which grows
when the quiz changes, so the page reads the questions again after an agent or another window wrote them.
