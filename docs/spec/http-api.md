# Panel HTTP API (v1, phase F2)

The contract between `apps/server` (implements it) and `apps/web` (consumes it). JSON over HTTP, all routes under
`/api/v1`. Phase F2 covers first-run setup, owner sign-in, API tokens, agent-connection status and a read-only
presentation list. Later phases add more routes; do not rely on routes that are not listed here.

## Conventions

- **Content type:** requests and responses are `application/json; charset=utf-8`.
- **Errors:** non-2xx responses carry `{ "error": { "code": string, "message": string, "hint"?: string } }`.
  Codes: `VALIDATION_ERROR` (400), `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404),
  `SETUP_REQUIRED` (409, no owner yet), `ALREADY_SETUP` (409), `RATE_LIMITED` (429, with `Retry-After`),
  `INTERNAL` (500). Messages are human-readable English; the web app translates by `code`.
- **Session:** an `HttpOnly`, `SameSite=Lax`, `Path=/` cookie named `__Host-pptaken_session` when the request is HTTPS
  and `pptaken_session` over plain HTTP (the `__Host-` prefix requires `Secure`). Opaque random identifier, only its
  hash is stored. Sliding 30-day expiry.
- **CSRF:** every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) must send the header
  `X-PPTaken-CSRF: 1` **and** a matching `Origin` (or `Referer`) header; otherwise `403 FORBIDDEN`.
- **Timestamps** are ISO-8601 strings in UTC. **Ids** are strings.
- **No secrets in responses** except the one-time token value returned by `POST /tokens`.

## Setup and session

### `GET /api/v1/setup/status` (public)
```json
{
  "installed": false,
  "publicUrl": "http://localhost:8080",
  "https": false,
  "version": "0.1.0"
}
```
`installed` becomes `true` once the owner exists. `publicUrl` comes from `PPTAKEN_PUBLIC_URL` or the request.
`https` is true when `publicUrl` is HTTPS (the web app uses it to adapt the claude.ai instructions).

### `POST /api/v1/setup` (public, only while `installed` is false)
Body `{ "installCode": "7K2M-9QXD", "password": "..." }`. The install code is printed in the server logs at first
start; it is single-use. Password: at least 12 characters, not in a common-passwords list. On success: `201`, sets the
session cookie, returns `{ "owner": { "id": string } }`. Errors: `VALIDATION_ERROR` (weak password, with `hint`),
`FORBIDDEN` (wrong code, counted by the rate limiter), `ALREADY_SETUP`, `RATE_LIMITED`.

### `POST /api/v1/auth/login` (public)
Body `{ "password": "..." }`. `200` and the session cookie, or `UNAUTHENTICATED` / `SETUP_REQUIRED` /
`RATE_LIMITED` (5 attempts per minute per IP, increasing delay).

### `POST /api/v1/auth/logout`
`204`. Invalidates the current session.

### `GET /api/v1/auth/me`
`200 { "owner": { "id": string }, "csrf": "1" }` when signed in; `401 UNAUTHENTICATED` otherwise;
`409 SETUP_REQUIRED` when nobody has set the instance up yet.

## API tokens (owner session required)

### `POST /api/v1/tokens`
Body `{ "name": "Claude Code", "scopes"?: string[], "expiresInDays"?: number }`. Default scopes:
`["decks:read", "decks:write", "quiz:draft"]`; `share:write`, `live:control` and `admin` are not assignable in F2.
Response `201`:
```json
{
  "token": { "id": "01J...", "name": "Claude Code", "scopes": ["decks:read","decks:write","quiz:draft"],
             "createdAt": "...", "expiresAt": null },
  "secret": "ppt_..."
}
```
`secret` is shown **once**; only its SHA-256 is stored. Format `ppt_` + 43 base64url characters.

### `GET /api/v1/tokens`
`200 { "tokens": [{ "id", "name", "scopes", "createdAt", "expiresAt", "lastUsedAt", "revokedAt" }] }` (never the secret).

### `DELETE /api/v1/tokens/:id`
`204`; revokes immediately. `NOT_FOUND` if unknown.

## Agent connection (owner session required)

### `GET /api/v1/connect/status`
Optional `?provider=chatgpt|claude|cursor` limits activity to that provider’s active grants (or a used Claude Code key for Claude). Without the filter this reports the latest MCP activity across clients.

```json
{
  "mcpUrl": "http://localhost:8080/mcp",
  "agentConnected": false,
  "lastCallAt": null,
  "lastTool": null,
  "clientName": null
}
```
`agentConnected` is true once any MCP call authenticated with an API token has been served (the "Waiting for your
agent's first call…" state in the welcome page). `lastCallAt`/`lastTool`/`clientName` describe the most recent call.
The web app polls this endpoint every 2 seconds while the welcome page is open.

## Presentations (owner session required, read-only in F2)

### `GET /api/v1/decks?cursor=&q=`
`200 { "decks": [{ "id", "title", "lang", "slideCount", "revision", "updatedAt", "createdBy", "scripts" }], "nextCursor": string|null }`.
Trashed decks are excluded. `createdBy` is `"owner"` or `"agent"`. `scripts` (ADR-021) is the trust state of the
current revision's author scripts: `"none"`, `"pending"` or `"approved"` (the list badges). `scriptErrors`
(ADR-023): distinct script errors reported for the current code (the amber "script errors" badge). `sharedLinks`
(ADR-026): how many public links of the deck are active (the quiet "Shared" chip).

### `GET /api/v1/decks/:id`
`200` with the same summary plus `{ "urls": { "present": string, "manage": string } }` (`manage` is the
presentation's page in the panel, `/decks/<id>`), and, for ingest-time vendoring (ADR-022), `vendorFetch: "on" |
"off"` (the operator switch `PPTAKEN_VENDOR_FETCH`) and `vendored`: the provenance list of the current revision
(`[{ kind, url, status: "vendored" | "failed", finalUrl?, redirects?, sha256?, bytes?, mediaType?, fetchedAt,
error?, via? }]`, see the deck format). The panel shows it as "Vendored resources"; URLs are displayed as text and
never followed.

### Interactive scripts (ADR-020)

Owner session only (cookie; API and OAuth tokens never reach these routes), CSRF header on POST.

- `GET /api/v1/decks/:id/scripts` → `200 { presentationId, revision, enabled, state: "none" | "pending" |
  "approved", digest, approvedDigest, approvedAt, slides, libs, chars, capability: { contentOrigin: "same-origin" |
  "same-site" | "separate-site", separateSiteContent, freezeWarning } }`. The approval screen (next phase) shows the
  scripts and, when `freezeWarning` is true, that a runaway script can freeze the presenter tab in Firefox and
  Safari. Since ADR-021 the same response also carries what the approval screen shows: `sources: [{ slideId, index,
  source, sha256, bytes }]` (every script verbatim, its SHA-256 and UTF-8 size), `warnings: [{ code, message, path,
  name }]` (what the static fallback removes, at most 50) and `presenterPassword: { set }`. Since ADR-022:
  `deckScript` (boolean), `deckSource: { source, sha256, bytes } | null` (the deck-level script) and, per library,
  `finalUrl` (after redirects) and `bytes`. Since ADR-023: `checks: [{ code, message, path, slideId }]`, the
  static check of the current scripts (`SCRIPT_SYNTAX_ERROR`, `SCRIPT_UNDECLARED_ROOT`,
  `SCRIPT_UNDECLARED_SLIDE_API`, `SCRIPT_BLOCKED_API`, `SCRIPT_MARKUP`, `SCRIPT_CHECK_SKIPPED`; at most 50). The
  approve dialog asks for a second confirmation when a `SCRIPT_SYNTAX_ERROR` is listed.
- `POST /api/v1/decks/:id/scripts/approve` `{ "digest": "<64 hex>" }` → `200` (same shape). `409` when the scripts
  changed since the digest was read; `400` when the instance switch is off or the deck has no scripts. Audited.
- `POST /api/v1/decks/:id/scripts/revoke` → `200`. Audited.
- Since ADR-024 (trust lineage), the status (`GET …/scripts`, approve, revoke) also carries `approvalMode: "owner" |
  "auto" | null`, `ownerApproved` (the owner clicked for exactly the current code), `newLibs` (libraries of the current
  code never approved for this deck: they always need a click) and `previousRevision` (for `auto`). `GET …/scripts`
  adds `previous: { revision, sources, deckSource, libs } | null` (the code an automatic approval replaced, for
  "Review changes") and `autoApproveUpdates` (the owner setting). Agent writes that continue an approved lineage are
  approved by the server itself (audited `presentation.scripts_auto_approve`); no route lets a caller ask for it.
  Guest contexts (`X-PPTaken-View`/`X-PPTaken-Unlock`, `POST /presenter/unlock`) only run code with `ownerApproved`.

### Owner settings (ADR-024)

Owner session only, CSRF header on PUT.

- `GET /api/v1/settings` → `200 { "autoApproveUpdates": boolean, "scripts": "owner" | "off", "publicLinks":
  boolean, "publicLinksInstance": "on" | "off" }`. Defaults `true`.
- `PUT /api/v1/settings` `{ "autoApproveUpdates"?: boolean, "publicLinks"?: boolean }` (strict) → `200` (same
  shape). Audited (`settings.auto_approve_updates`, `settings.public_links`). `autoApproveUpdates` off: every change of
  a deck's interactive code waits for the owner again. `publicLinks` off (ADR-026): every `/s/` link answers the
  generic "not available" page until it is on again (links are kept); `publicLinksInstance` is the operator's
  `PPTAKEN_PUBLIC_LINKS`, which wins when it is `off`.

### Trash (owner session required)

CSRF header on DELETE and POST; every step is audited by the core (`presentation.trash`, `presentation.restore`,
`presentation.purge`). API and OAuth tokens never reach these routes (agents trash through the MCP tool, ADR-014).

- `DELETE /api/v1/decks/:id` → `200 { "id", "trashed": true, "restorableUntil": iso, "linksTurnedOff": n }`. Moves a
  live presentation to the trash and turns its public links off in the same transaction (ADR-026); `404` when it is
  not live.
- `GET /api/v1/decks?trash=1&cursor=` → `200 { "decks": [{ "id", "title", "lang", "slideCount", "revision",
  "updatedAt", "deletedAt", "restorableUntil", "linksOff" }], "nextCursor" }`, newest first. The retention is 30
  days. `linksOff`: public links the trash turned off (and not expired), which restoring can turn back on.
- `POST /api/v1/decks/:id/restore` `{ "restoreLinks"?: boolean }` (strict; an empty body is fine) → `200` (the deck
  summary, as in the list). `404` when it is not in the trash. Its links stay off unless `restoreLinks` is `true`:
  then only the links the trash turned off come back (audited `linksRestored`). If they would exceed the active-link
  limits, `409 LIMIT_EXCEEDED` and nothing is restored.
- `DELETE /api/v1/trash/:id` → `204`. Permanent deletion of a presentation **in the trash** (its revisions, unused
  assets and blobs, approvals, script errors and public links); `400` for a live presentation, `404` when unknown.
  The panel asks first, naming the presentation and saying it cannot be undone.

### Public links (ADR-026)

Management: owner session only (cookie; API and OAuth tokens never reach these routes; the core refuses any actor but
the owner), CSRF header on POST, PATCH and DELETE. Audited by link id (`share_link.create`, `.update`, `.revoke`,
`.revoke_all`), never the secret or the label.

`Link = { "id", "kind": "view" | "presenter", "label", "url": "<public origin>/s/<secret>" | null, "state": "active"
| "expired", "createdAt", "expiresAt": iso | null, "pinnedRevision": n | null, "lastOpenedAt": iso | null,
"openCount" }`. `url` is `null` when the sealed secret cannot be opened (the instance secret changed): stop that link
and make a new one. No IPs or user agents are ever recorded.

- `GET /api/v1/decks/:id/links` → `200 { "links": [Link], "sharing": { "enabled", "instance": "on" | "off", "owner":
  "on" | "off", "presenterPassword": boolean, "scripts": "owner" | "off" } }` with `Cache-Control: no-store`. Links
  that are not turned off, newest first (expired ones included, so the owner can extend them).
- `POST /api/v1/decks/:id/links` `{ "kind", "label"?: string ≤ 80 (cleaned), "expires"?: null | "1d" | "7d" | "30d"
  | "<ISO date-time within a year>", "pinRevision"?: boolean }` (strict) → `201 { "link": Link }`. `403` when public
  links are off (the hint says where to turn them on); `409` over 50 active links per deck or 500 per instance; `400`
  for bad input.
- `PATCH /api/v1/decks/:id/links/:linkId` `{ "label"?, "expires"?, "pinned"?: boolean }` → `200 { "link": Link }`.
  `pinned: true` freezes the link on the current revision, `false` makes it follow the latest again; a new expiry can
  bring an expired link back (counted against the limits).
- `DELETE /api/v1/decks/:id/links/:linkId` → `204`: the link stops at once (grants, documents and images included).
- `DELETE /api/v1/decks/:id/links` → `200 { "revoked": n }`: every link of the deck.

Guest side (no session; the link grant in `X-PPTaken-View`; CSRF header and app origin on POST):

- `GET /s/:secret` → the guest player page (see "Presenting"); `GET /s/:secret/presenter` → the presenter window of a
  presenter link. Every failure is the same `404` page (byte for byte for the same `Accept-Language`); `429` page
  with `Retry-After` when limited (300 pages per minute per IP; 20 failed lookups per 10 minutes per IP and 300
  instance-wide). Headers: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow, noarchive`,
  `Referrer-Policy: no-referrer`, the player CSP with `frame-ancestors 'none'`. No cookie is set. GET has no stored
  effect.
- `POST /api/v1/share/:deckId/opened` → `204`: counts one opening (called once by the page; guest calls are limited to 1200 per minute per link).
  `404` for a grant that does not work now.
- `GET /api/v1/share/:deckId/presenter` → `200` the presenter data (as `GET /api/v1/decks/:id/presenter`, for the
  link's revision, with notes and `interactive`), presenter links only; a view link's grant gets the same `404` as a
  dead link.

### Script errors (ADR-023)

Owner session only (cookie; API and OAuth tokens never reach these routes); CSRF header and an allowed `Origin` on
POST and DELETE; when the browser sends `Sec-Fetch-Site`, anything but `same-origin` is refused (`403`).

- `POST /api/v1/decks/:id/script-errors` `{ "digest": "<64 hex>", "errors": [{ kind, slideId, name?, message?,
  stack?, count? }] }` (at most 50 entries, body at most 32 KB → `413`; strict keys → `400`) → `200 { accepted,
  dropped, ignored? }`. Sent by the owner's player page. `kind`: `setup | handler | rejection | script-load |
  watchdog`; `slideId`: a slide of the current revision or `deck`; `count` 1..10000 (occurrences since the
  last report). The report is **ignored** (`ignored: "digest_mismatch" | "not_approved"`, nothing stored) unless
  `digest` is the current revision's digest and the approved one. Each entry is validated alone (invalid ones are
  dropped), at most 20 are used per request, text is cleaned again (≤ 60 / 300 / 400 characters, no control or bidi
  characters, URLs redacted). Stored per deck + digest + fingerprint with first/last seen and count; at most 30
  distinct errors per digest; when the code changes only the current digest and the most recent previous one are
  kept. `429` with `Retry-After` over 30 reports per minute per IP or per deck.
- `GET /api/v1/decks/:id/script-errors` → `200 { presentationId, revision, digest, state, status: "none" |
  "no_errors" | "errors" | "previous_only", approvedAt, current: [Error], previous: [Error], previousDigest }`,
  `Error = { kind, slideId, slideTitle, slideIndex, name, message, stack, count, firstSeen, lastSeen, hint }`, most
  recently seen first; `hint` is `declare-root | slide-api | selector-missed | network-disabled | blocked-api |
  syntax | frozen | null`. Every text field is untrusted: clients show it as text only.
- `DELETE /api/v1/decks/:id/script-errors` → `204` (all digests). Audited (`presentation.script_errors_clear`).

`GET /api/v1/decks/:id/content-url` adds `digest` (the scripts digest the document was signed for) when the owner's
session gets the scripted document; the page reports errors against it. `GET /api/v1/decks/:id/presenter` adds
`scripts: "pending" | "off"` when the deck has scripts that will not run (not approved, or the instance switch is
off): the presenter view says so and what to do.

### Presenter password (ADR-021)

Owner session + CSRF for management; the unlock needs no session.

- `GET /api/v1/presenter/password` → `200 { "set": boolean }` (never the hash).
- `POST /api/v1/presenter/password` `{ "password" }` → `200 { "set": true, "change": "set" | "changed" }`. `400`
  when it does not meet the password policy or equals the owner password. Stored as a scrypt hash. Audited
  (`presenter_password.set` / `.change`). A new owner password equal to it is refused (`POST /auth/password`,
  `pptaken reset-password`).
- `DELETE /api/v1/presenter/password` → `204` (idempotent; audited `presenter_password.remove` when one existed).
  Every unlock token ends. `pptaken reset-password --clear-presenter-password` does the same from the CLI.
- `POST /api/v1/presenter/unlock` `{ "deckId", "password" }` (no session; CSRF header and app origin required; since
  ADR-026 the page's presenter-link grant in `X-PPTaken-View`) → `200 { "token", "deckId", "expiresAt" }` with
  `Cache-Control: no-store`. Every failure is `401 { code: "UNAUTHENTICATED", message: "Unlock failed" }`: no
  presenter password set, wrong password (the owner password included), unknown deck, scripts not approved (with a
  click) or changed, instance switch off, no grant, a view link's grant or a dead link. `429` with `Retry-After` when
  limited: 5 attempts per minute per IP with an increasing delay after 3 failures, 30 failures per 10 minutes
  instance-wide, 10 failures per 10 minutes per deck. Audited (`presenter.unlock`, ok or denied, with the link id).
  The token (HMAC, purpose `unlock`, at most 8 hours) is bound to the deck, its approved digest, the presenter
  password epoch and the presenter link (`test` for the test-only guest page); it is not an API credential.

Every GET route of the app origin is side-effect free (a scripted frame on the app origin can navigate itself to
them, with the session cookie in WebKit); `apps/server/test/scripts.test.ts` enumerates them against a reviewed list.
Public link pages (`GET /s/*`) are on it too: they read and sign; the opening counter is the page's own POST.

## Presenting (owner session required)

- `GET /p/:deckId` serves the trusted player page for a presentation (shell that embeds the content iframe).
  `?safe=1` forces the static version of a scripted deck.
- `GET /c/:deckId/:revision` serves the isolated content document with the CSP headers from `@pptaken/player`,
  authorized by a short-lived signed content token in the query string. The shell page obtains the URL (with its
  token) from `GET /api/v1/decks/:id/content-url[?safe=1]` → `200 { "url": string, "scripts": "none" | "off" |
  "pending" | "safe" | "running", "expect"?: { "slides": string[], "width": number, "height": number } }`.
  `scripts: "running"` (interactive mode, ADR-020) only when the instance switch is on (`PPTAKEN_SCRIPTS=owner`), the
  deck has scripts, their current digest is the approved one and `safe` was not asked; the URL then carries an
  `sdoc` token bound to that digest, and `expect` is what the shell must find in `ready`. Otherwise the token is a
  `doc` token and `/c/…` serves the static version (scripts and libraries removed, HTML re-sanitized with the safe
  profile). The content route re-checks the switch and the approval on every request: a revocation applies at once.
- Without an owner session (ADR-021, ADR-026) the `content-url` request must carry a guest grant for that deck in
  `X-PPTaken-View` (otherwise `401`): a public link's grant (purpose `link`, subject `<deck>:<link id>:<kind>`, 8
  hours, re-checked against the link on every use) or, only on a server with test routes, the test page's deck-only
  `view` grant. A **view** link always gets the static version with `scripts: "none"`. A **presenter** link gets the
  static version with `scripts: "locked"` when the code of its revision is the one the owner approved with a click;
  with a valid unlock token in `X-PPTaken-Unlock` (bound to that link) it gets `scripts: "running"` under the same
  rules as the owner. When an unlock token was sent and no longer works (edited deck, revocation, expiry, password
  changed or removed, another link) the answer adds `"unlockRejected": true`. Both credentials travel in headers,
  never in cookies or URLs. A frozen link's URL points at its revision. Public links get **link-bound** tokens:
  `ldoc` / `lsdoc` (subject with the link id appended) and, inside the document, `lasset` image URLs; `/c/…` checks
  that the link still works and still shows that revision on every request, so turning a link off stops them at once.
- `GET /s/:secret` serves the guest player page for a public link (`data-viewer="guest"`, `data-kind`); a presenter
  link's page opens its presenter window at `/s/:secret/presenter`. See "Public links" above.
- Test-only: `GET /__test/guest/:deckId` (registered only with `createServer(..., { testRoutes: true })`, never by
  `main.ts`) serves the guest player page with an 8-hour view grant.
- The player page CSP's `frame-src` is exactly the content origin when `PPTAKEN_CONTENT_URL` is set, `'self'`
  otherwise.

### Covers (the panel's grid view)

The Presentations page can show each deck's first slide as a thumbnail. Slide content is untrusted, so the panel never
renders it itself: it frames a **cover document** (cover mode, `docs/spec/player.md`) on the content origin.

- `GET /api/v1/decks/covers?ids=<id>,<id>,...` (1 to 24 ULIDs, owner session only; an API token, an OAuth token or a
  view grant gets `401`; a bad or too long list gets `400`) answers `200 { "covers": [ { "id", "revision", "url",
  "width", "height", "expiresAt" } ] }` with `Cache-Control: no-store`. One entry per deck that exists, is not in the
  trash and has a slide, in the order asked; the others are simply absent (the panel then shows its fallback cover).
  `url` is `<content origin>/c/<id>/<revision>/cover?ct=<token>` for the CURRENT revision; `width` x `height` is the
  deck's canvas (1920x1080 or 1440x1080); `expiresAt` is 30 minutes ahead. It only signs: no state changes (it is on
  the reviewed list of `scripts.test.ts`).
- `GET /c/:deckId/:revision/cover?ct=<token>` serves the cover document. The token has its own purpose (`cover`,
  subject `<deck>:<revision>`): it opens this cover and nothing else (not the full document, not another deck or
  revision), and a document token does not open a cover. A missing, forged, wrong or expired token answers `403` and an
  unknown deck or revision `404`, both with an empty body (an inert HTML document with `default-src 'none'; sandbox;
  frame-ancestors <app origin>`), never text that a thumbnail would scale up.
- The document is **always the static version** (scripts and libraries removed, HTML re-sanitized with the safe
  profile), whatever the deck's script state or the instance switch: a cover never needs an approval and never runs
  code. Only the first slide is built, without its speaker notes.
- Headers: the content-document set of `contentHeaders` (`nosniff`, `Referrer-Policy: no-referrer`, a
  `Permissions-Policy` that turns everything off, `X-DNS-Prefetch-Control: off`, `Cache-Control: no-store`) and a CSP
  with `sandbox` (no `allow-*` flag: no scripts, no same origin, no popups, no top navigation), `script-src 'none'`,
  `default-src 'none'`, `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`, `base-uri 'none'`, images and
  fonts only from the signed asset path and the bundled fonts, and `frame-ancestors` = the public origin (plus the
  request's own origin only when there is no separate content origin): no other site can frame it.
- Panel CSP: the panel's pages already allow `frame-src 'self'` plus the content origin when `PPTAKEN_CONTENT_URL` is
  set; covers loosen nothing (`apps/server/test/cover.test.ts` pins the header for both layouts).

## Static files and pages

`apps/server` serves the built web app. Routes handled by the web app (client-side): `/` (redirects to `/welcome`
before setup, to the presentation list after), `/welcome` (setup wizard and "Connect your agent"), `/login`,
`/decks`, `/decks/:id` (a presentation and its approval screen), `/tokens` ("Access & connections": agent tokens and connected applications), `/security` (password
change), `/questions`, `/questions/:id` and `/questions/:id/screen` (audience questions) and `/connect/<id>` (OAuth consent,
ADR-0018). Unknown non-API paths fall back to the web app's `index.html`.

## Audience questions (ADR-027)

Owner routes under `/api/v1/questions` (owner session + CSRF, never an API token), the public page `GET /q/:code` and
the anonymous routes under `/api/v1/q/*` (a signed participant ticket in `Authorization: Participant <ticket>`, no
cookies) are specified in [`questions.md`](questions.md), with the `/ws/q` socket. `PPTAKEN_QUESTIONS=off` turns them
all off. The audience routes have their own rate limits and a 4 KB body limit.

## MCP endpoint

`POST /mcp` — Streamable HTTP, stateless, `Authorization: Bearer ppt_...` (API token) or `Bearer ppto_...` (OAuth
access token, when OAuth is on; see below). Defined in
[`docs/foundation/02-architecture.md`](../foundation/02-architecture.md) §5; not part of the panel API.

Without a valid token: `401` with
`WWW-Authenticate: Bearer realm="pptaken", resource_metadata="<public URL>/.well-known/oauth-protected-resource/mcp", scope="decks:read decks:write quiz:draft"`;
`, error="invalid_token"` is appended only when a token was presented. `/mcp` grants no CORS and refuses
cross-origin browser requests.

<!-- BEGIN presenter view (F3) -->
## Presenter view (owner session required, F3)

### `GET /api/v1/decks/:id/presenter`
The data of the presenter view for the deck's current revision. Owner session only (`401 UNAUTHENTICATED`
without it, `409 SETUP_REQUIRED` before setup, `404 NOT_FOUND` for an unknown or deleted deck), rate limited like
the rest of the API (`429`), `Cache-Control: no-store`. It never exists on the content origin.

```json
{
  "title": "string",
  "revision": 3,
  "aspectRatio": "16:9",
  "targetMinutes": 20,
  "slides": [
    {
      "id": "intro",
      "title": "string",
      "section": "string",
      "durationHintSec": 60,
      "notesHtml": "<p>Say <strong>hello</strong></p>"
    }
  ]
}
```

- `targetMinutes`, `section` and `durationHintSec` are present only when the deck sets them.
- `notesHtml` is the slide's Markdown notes rendered by `renderNotes` (`@pptaken/player`): allowlisted tags only
  (`p br strong em code pre ul ol li h3 h4 blockquote`), no attributes except a numeric `ol start`, no styles, no
  URLs; links, images and raw HTML appear as text. Empty string when the slide has no notes.
- No slide HTML or CSS. The number of steps per slide is not included (the server does not run the document); the
  presenter view takes it from the player's `ready` message.
- Together with the owner-only, opt-in export (see the export section), this is the only route that returns speaker notes (threat T7): they are stripped from `/c/*`, and the public link
  and remote must never get them.

### `GET /p/:deckId/presenter`
The trusted presenter page (owner session; `302 /login` without it, `404` for an unknown deck), with the same
strict app CSP as `/p/:deckId`. It loads `/_player/presenter-page.js`, which fetches the route above and
`/api/v1/decks/:id/content-url`, and mounts `createPresenter`. The main player opens it with the key `s`; both
windows stay in sync over a same-origin `BroadcastChannel` (no server round trip).

Supporting static files (app origin, no session needed, no data): `/_player/presenter.js` and the other player
modules, `/_player/presenter.css` (Inter and JetBrains Mono `@font-face` rules) and
`/_player/fonts/{inter|jetbrains-mono}/<file>.woff2`.

## Offline presenting (F3)

### `GET /api/v1/decks/:id/offline`
The offline deck document of the current revision, for the player's service worker (layer 2): `200 { id,
revision, html }`, `Cache-Control: no-store`, owner session only (same errors and rate limit as the presenter data).
`html` is built by `buildOfflineDocument`: speaker notes removed, images and every bundled font inlined as `data:`
URIs, the no-network CSP as its first `<meta>`. It is JSON on the app origin and is only ever mounted by the shell
in the sandboxed iframe through `srcdoc` (docs/spec/player.md, "Offline presenting").

### `GET /p/sw.js`
The service worker (no session, no data): `text/javascript`, `Cache-Control: no-cache`, `nosniff`,
`Content-Security-Policy: default-src 'none'; connect-src 'self'; frame-ancestors 'none'`. Scope `/p/`.

The player and presenter pages (`/p/:deckId`, `/p/:deckId/presenter`) send the app CSP plus
`'sha256-<runtime>'` in `script-src` and `data:` in `font-src`, needed by the offline (srcdoc) document.
<!-- END presenter view (F3) -->

<!-- BEGIN export and import (F3) -->
## Export and import (owner session required, phase F3)

Human-only actions (security §3.3): they need the panel session cookie; API and OAuth tokens get
`401 UNAUTHENTICATED` here, and the core refuses any non-owner principal (`FORBIDDEN_ACTOR`). Not MCP tools.
Every export and import is written to the audit log (`presentation.export`, `presentation.import`,
`presentation.import_pptx`). These routes
are served before the generic `/api` body limit and apply their own (see `POST /decks/import`); the rate limit per
IP of the rest of the panel API also applies.

### `GET /api/v1/decks/:id/export?format=html|pptaken&notes=0|1&revision=`
A file download.

- `format` (required): `html` = one self-contained page that opens from disk (`file://`) without a server or a
  network (`@pptaken/export` `exportHtml`); `pptaken` = the portable archive described below.
- `notes`: `0` or `1`. Default: **`0` for `html`** (the file is meant to be shared; threat T7) and **`1` for
  `pptaken`** (the owner's own backup or transfer). In the HTML file, notes live only in the outer page (shown with
  the `n` key), never in the sandboxed deck frame.
- `revision`: optional older revision (positive integer); default the current one.
- `200` headers: `Content-Type: text/html; charset=utf-8` or `application/zip`;
  `Content-Disposition: attachment; filename="<ascii-slug>.<ext>"; filename*=UTF-8''<percent-encoded title>.<ext>`
  (RFC 6266/8187; the ASCII name is `[a-z0-9-]` only, the Unicode one has no quotes, separators or controls);
  `Cache-Control: no-store`; `X-Content-Type-Options: nosniff`;
  `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'` (a download is never rendered as
  an app document); `X-PPTaken-Revision` (the exported revision) and `X-PPTaken-Notes` (`0`/`1`).
- Errors: `VALIDATION_ERROR` (bad `format`, `notes` or `revision`), `NOT_FOUND` (unknown, other workspace, trashed,
  or the revision is not kept), `UNAUTHENTICATED`, `SETUP_REQUIRED`, `RATE_LIMITED`.
- The web app uses a plain `<a href download>` to this URL (same origin, the cookie goes along).

Interactive mode (ADR-020): exports are the static version in this phase. When the deck has scripts or libraries
they are omitted (the HTML is re-sanitized with the safe profile) and the response carries
`X-PPTaken-Scripts: omitted`.

### `POST /api/v1/decks/import`
Creates a **new** presentation (revision 1) from a `.pkn` archive; it never overwrites one.

- Body: the raw archive bytes with `Content-Type: application/zip` (no multipart: the simplest robust option, and a
  cross-site form cannot send this type without a CORS preflight). CSRF rules as for every `POST`.
- Size limit `PPTAKEN_MAX_IMPORT_MB` (default 100 MB), enforced from `Content-Length` before reading and while
  reading → `413 VALIDATION_ERROR`. Rate limit: 10 imports per 10 minutes per IP → `429 RATE_LIMITED` with
  `Retry-After`.
- `201`:
  ```json
  {
    "deck": { "id": "01J...", "title": "...", "lang": "en", "slideCount": 20, "revision": 1,
              "updatedAt": "...", "createdBy": "owner" },
    "assetCount": 2,
    "warnings": [{ "code": "UNUSED_ASSET", "message": "...", "path"?: "slides[3].html", "slideId"?: "intro" }]
  }
  ```
  Warning codes: the sanitizer's (`REMOVED_ELEMENT`, `REMOVED_CSS_RULE`…), `UNKNOWN_ASSET_REF` (a reference without
  a file in the archive; it will not display) and `UNUSED_ASSET` (a file no slide references; not imported).
- Errors: `VALIDATION_ERROR` with a precise English message for anything wrong with the archive (not a ZIP, unsafe
  or unexpected entry names, symbolic links, duplicates, encryption, ZIP64, compression ratio or size limits, CRC or
  SHA-256 mismatch, missing or invalid `manifest.json`/`deck.json`, an unsupported `formatVersion`), with the deck
  (schema), or with an asset (type detected from the content, declared type, pixel and size limits; the core's
  `UNSUPPORTED_MEDIA` and `LIMIT_EXCEEDED` are reported as `VALIDATION_ERROR` with their hint);
  `FORBIDDEN` (CSRF), `UNAUTHENTICATED`, `SETUP_REQUIRED`, `RATE_LIMITED`. No new error code was added.

### The `.pkn` archive (format version 1)

Interactive mode (ADR-020): a manifest may list `"requires": ["scripts"]` (written when `deck.json` has scripts
or libraries); a reader refuses any requirement it does not know. Importing an archive with scripts keeps them and
the new presentation starts in `pending` (an approval never travels with a file). PowerPoint imports never keep
scripts.
A ZIP (stored or deflated entries, UTF-8 names) with exactly:

- `manifest.json`: `{ "format": "pptaken.archive", "formatVersion": 1, "exportedAt": ISO-8601, "generator":
  "pptaken <version>", "deck": { "title", "lang" }, "notes": boolean, "assets": [{ "sha256", "mediaType", "bytes",
  "width"?, "height"? }] }`. Readers ignore unknown keys; a higher `formatVersion` is refused with a clear message.
- `deck.json`: the `pptaken.deck` envelope as stored (sanitized), without notes when exported with `notes=0`.
- `assets/<sha256>`: the raw bytes of each referenced asset, named by their SHA-256; only assets the deck references.
- Optionally an `assets/` directory entry. Anything else makes the archive invalid.

Imports never trust the archive: the deck is validated with `parseDeck`, sanitized again and validated again; every
asset is re-checked like `add_asset` (content signature, declared type, SHA-256, limits); all rows are written in one
transaction.

### `POST /api/v1/decks/import-pptx`
Creates a **new** presentation (revision 1) from a PowerPoint file ([pptx-import.md](pptx-import.md),
[ADR-0019](../adr/0019-powerpoint-import.md)). Same guards as `POST /decks/import`: owner session, CSRF,
`PPTAKEN_MAX_IMPORT_MB` (→ `413`), and the same import rate limit (10 per 10 minutes per IP, shared with `.pkn`
imports). At most 2 conversions run at once per server; a third gets `429 RATE_LIMITED` (`Retry-After: 10`).

- Body: the raw file bytes with `Content-Type` one of
  `application/vnd.openxmlformats-officedocument.presentationml.presentation` (`.pptx`),
  `…presentationml.slideshow` (`.ppsx`), `…presentationml.template` (`.potx`),
  `application/vnd.ms-powerpoint.presentation.macroEnabled.12` (`.pptm`; macros are never read) or
  `application/octet-stream`. No multipart, for the same reason as the archive import.
- The file is converted in a worker thread with a heap limit and a hard timeout; the result goes through the same
  path as an archive import (`parseDeck`, sanitizer, asset checks, deck limits, one transaction). Audited as
  `presentation.import_pptx` (`detail.source = "pptx"`, slide, asset and warning counts).
- `201`: the body of `POST /decks/import`; warnings may also carry `name` (the affected feature):
  ```json
  { "code": "PPTX_FEATURE_DROPPED", "message": "Slide 4: charts are not imported; an empty box marks where they were",
    "path": "slides[3]", "slideId": "slide-4", "name": "chart" }
  ```
  Converter codes (listed first): `PPTX_FEATURE_DROPPED`, `PPTX_FEATURE_SIMPLIFIED`, `PPTX_IMAGE_DROPPED`,
  `PPTX_FONT_REPLACED`, `PPTX_CANVAS_ADJUSTED`, `PPTX_CONTENT_TRUNCATED`; then the core's (sanitizer codes,
  `UNKNOWN_ASSET_REF`, `UNUSED_ASSET`).
- Errors, all `VALIDATION_ERROR` with an English message and a `hint`: not a presentation (or another Office
  document), a PowerPoint 97-2003 `.ppt` file (hint: save it as `.pptx`), a password-protected file, a damaged or
  unsafe package (ZIP checks of the archive import, a `<!DOCTYPE`/`<!ENTITY` in any XML part, malformed XML or
  UTF-8), more than 200 slides, too large or too slow to convert. Plus `FORBIDDEN` (CSRF), `UNAUTHENTICATED`,
  `SETUP_REQUIRED`, `RATE_LIMITED`.
<!-- END export and import (F3) -->

<!-- BEGIN remote control (F4) -->
## Remote control (F4)

Design: [ADR-017](../adr/0017-remote-control.md); socket protocol: [realtime.md](realtime.md). All routes are
rate limited per IP like the rest of the API, answer `Cache-Control: no-store`, and every `POST`/`DELETE` needs the
CSRF header and a same-origin `Origin` (the phone sends both too).

### Owner routes (session required)

| Route | Body / query | Response |
|---|---|---|
| `GET /api/v1/live?deck=<id>` | | `200 { live: { id, deckId, revision, expiresAt, devices } \| null }`: the deck's active live session (`devices`: paired, not revoked) |
| `POST /api/v1/live` | `{ deckId }` | `201` (new) or `200` (reused) `{ live: {…}, screenTicket, publicUrl }`. Starts or reuses the deck's live session (12 h), records the current revision, and issues a **screen ticket** (60 s) for the socket's first frame. `publicUrl` is `PPTAKEN_PUBLIC_URL` or `null` |
| `GET /api/v1/live/lan` | | `200 { addresses: ["http://192.168.1.20:8080", …] }`: this machine's IPv4 LAN addresses with the request's port, for the QR when the page is on `localhost` |
| `POST /api/v1/live/:id/pairing` | `{}` | `201 { secret, expiresAt, path: "/r" }`: a one-time 128-bit secret (22 base64url characters), valid 2 minutes, stored only as SHA-256; older unredeemed codes stop working. The page shows `<origin>/r#<secret>` as a QR |
| `GET /api/v1/live/:id/devices` | | `200 { devices: [{ id, label, code, status, online }] }` |
| `POST /api/v1/live/:id/devices/:deviceId/approve` | `{}` | `204`; `404` unless the device is pending |
| `DELETE /api/v1/live/:id/devices/:deviceId` | | `204`: deny a pending device or remove an approved one (its socket closes with 4003) |
| `POST /api/v1/live/:id/kick` | `{}` | `200 { revoked: n }`: every device credential of the session is revoked and its sockets close |
| `DELETE /api/v1/live/:id` | | `204`: ends the session; every credential stops working |

`404 NOT_FOUND` for an unknown, ended or expired session.

### Phone routes (no session)

#### `POST /api/v1/remote/pair`
Body `{ "secret": "<22 characters>" }`. Redeems the code once and creates a **pending** device:
`201 { credential, deviceId, liveId, code, label, expiresAt }`. `credential` (43 base64url characters, 256 bits) is
shown once and stored only as SHA-256; `code` is the two digits the laptop shows in its approval prompt; `label` is
derived from the User-Agent. Errors: `401 UNAUTHENTICATED` (unknown, used or expired code: indistinguishable),
`403 FORBIDDEN` (two remotes already paired, or CSRF), `429 RATE_LIMITED` (10 per minute per IP, and at most 50
failures per 10 minutes instance-wide).

#### `GET /api/v1/remote/deck`
Header `Authorization: Device <credential>` (never in the URL). For an **approved** device only: `200` with the
presenter data of the session's revision (the same shape as `GET /api/v1/decks/:id/presenter`: `title`, `revision`,
`aspectRatio`, `targetMinutes?`, `slides[{ id, title, section?, durationHintSec?, notesHtml }]`) plus `liveId` and
`contentUrl` (a signed 5-minute URL of the content document, for the slide previews). `401` for an unknown,
revoked or expired credential, `403` while the device is pending. With the owner-only presenter API and export, this
is the only route that returns speaker notes (threat T7).

### Pages and files

- `GET /r`: the phone page (no session, `noindex`, the player page's CSP). The pairing secret travels in the URL
  fragment, which browsers never send; the page strips it at once.
- `GET /_rt/<module>.js`: the browser modules of `@pptaken/realtime` (`client`, `dom`, `i18n`, `limits`, `panel`,
  `phone`, `protocol`, `screen`), `phone-page.js`, `phone.css`, and `qr.js` (the pinned QR encoder). No data.
- `GET /ws`: the WebSocket endpoint ([realtime.md](realtime.md)).
<!-- END remote control (F4) -->
<!-- BEGIN oauth (ADR-0018) -->
## OAuth authorization server (ADR-0018)

Design and rationale: [ADR-018](../adr/0018-oauth-authorization-server.md). **Enabled only when
`PPTAKEN_PUBLIC_URL` is https** (or http on `localhost`, `*.localhost`, `127.0.0.1`, `[::1]` for development);
the issuer is that value exactly. When disabled, only the resource metadata exists (without
`authorization_servers`) and every `/oauth/*` path is `404`. None of these routes exist on the content origin.
OAuth responses use the RFC 6749 error shape `{ "error": "...", "error_description": "..." }`, not the panel shape.
Every OAuth response carries `Cache-Control: no-store` (the metadata documents: `public, max-age=300`).

CORS: `Access-Control-Allow-Origin: *` (no credentials) and `Cross-Origin-Resource-Policy: cross-origin` only on
the two metadata documents, `/oauth/token` and `/oauth/register` (with `OPTIONS` preflight answering `204`).

### `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`
RFC 9728: `{ resource: "<iss>/mcp", authorization_servers: ["<iss>"], bearer_methods_supported: ["header"],
scopes_supported: ["decks:read","decks:write","quiz:draft"], resource_name: "PPTaken", resource_documentation }`
(`authorization_servers` only when OAuth is on; no `offline_access` here).

### `GET /.well-known/oauth-authorization-server`
RFC 8414: `issuer`, `authorization_endpoint` (`<iss>/oauth/authorize`), `token_endpoint`, `registration_endpoint`,
`revocation_endpoint`, `response_types_supported: ["code"]`,
`grant_types_supported: ["authorization_code","refresh_token"]`, `token_endpoint_auth_methods_supported: ["none"]`,
`revocation_endpoint_auth_methods_supported: ["none"]`, `code_challenge_methods_supported: ["S256"]`,
`scopes_supported: ["decks:read","decks:write","quiz:draft","offline_access"]`,
`client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`.
There is no `/.well-known/openid-configuration`.

### `POST /oauth/register` (RFC 7591)
JSON body, at most 4 KB. `redirect_uris` (1–5, each ≤ 255 characters: https without fragment or userinfo, or http
to a loopback host; no custom schemes), optional `client_name` (≤ 200), `grant_types` (`authorization_code` and
optionally `refresh_token`), `response_types` (`["code"]`). `201` with `client_id` (`pptc_…`),
`client_id_issued_at`, the accepted metadata and `token_endpoint_auth_method: "none"` (whatever was asked; never a
secret). Errors: `400 invalid_redirect_uri | invalid_client_metadata`, `413`, `429 temporarily_unavailable`
(10 per hour per IP, `Retry-After`), `503 temporarily_unavailable` (about 100 registered clients still without a
grant).

### `GET /oauth/authorize`
Parameters: `response_type=code`, `client_id` (a `pptc_…` id or a CIMD https URL), `redirect_uri`,
`code_challenge` + `code_challenge_method=S256` (required; `plain` refused), optional `scope`, `state`
(≤ 1024), `resource`. A parameter given twice is refused. An unknown or invalid client, an unfetchable or invalid
CIMD document, or a redirect URI that does not match a registered one exactly (loopback: any port) gives a
`400` HTML error page and **never** a redirect. Other errors redirect to the client with `error`
(`invalid_request`, `unsupported_response_type`, `invalid_scope`, `invalid_target`), `state` and `iss`. A valid
request answers `302` to `<iss>/connect/<id>`, the panel's consent page (pending for 10 minutes).

### `POST /oauth/token`
`application/x-www-form-urlencoded` only. `grant_type=authorization_code` with `code`, `redirect_uri` (identical
to the authorization request), `code_verifier`, `client_id`, optional `resource`; or `grant_type=refresh_token`
with `refresh_token`, `client_id`, optional `scope` (cannot widen) and `resource`. `200`:
`{ access_token: "ppto_…", token_type: "Bearer", expires_in: 3600, refresh_token: "pptr_…", scope }` where
`scope` is what the owner granted. Errors (`400`): `invalid_request`, `invalid_client`, `invalid_grant` (unknown,
expired, used or foreign code; PKCE failure; redirect mismatch; unknown, expired, rotated or foreign refresh token),
`invalid_scope`, `invalid_target`, `unsupported_grant_type`; `429` per IP. Reusing a code revokes its grant;
reusing a rotated refresh token revokes its grant except for the immediate predecessor within 60 seconds.

### `POST /oauth/revoke` (RFC 7009)
Form `token` (and optional `client_id`, `token_type_hint`). Always `200`. A refresh token revokes its whole grant;
an access token only itself.

### Consent and connected applications (owner session required, panel API)

| Route | Body | Response |
|---|---|---|
| `GET /api/v1/oauth/requests/:id` | | `200 { id, client: { id, kind: "cimd"|"dcr", name, idHost }, redirectUri, redirectHost, redirectKind: "claude"|"loopback"|"web", scopes, expiresAt }`; `404` when unknown, expired or answered. `name` is sanitized (no control or bidi characters, ≤ 60) |
| `POST /api/v1/oauth/requests/:id` | `{ decision: "approve"|"deny", scopes?: string[] }` | `200 { redirectUrl }` (with `code`, `state`, `iss`, or `error=access_denied`); `400` when every scope was unticked; `404` as above. CSRF rules apply |
| `GET /api/v1/oauth/apps` | | `200 { apps: [{ id, clientId, clientKind, clientName, redirectHost, scopes, createdAt, lastUsedAt, expiresAt }] }`: usable grants, newest first |
| `DELETE /api/v1/oauth/apps/:id` | | `204`: revokes the grant and every token under it; `404` if unknown |

`ppto_` access tokens are never accepted by the panel API (`401`).

### `POST /api/v1/auth/password` (owner session)
Body `{ currentPassword, newPassword, disconnectApps?: boolean }`. `200 { disconnectedApps: n }` and a fresh session
cookie; every other session is signed out; with `disconnectApps` every OAuth grant is revoked. `401` for a wrong
current password (rate limited like sign-in), `400` for a weak new one. The CLI `pptaken reset-password` always
disconnects every application.
<!-- END oauth (ADR-0018) -->

## Live quiz

The presenter routes (`/api/v1/quizzes`), the player routes (`/play/:code`, `/api/v1/play/*`) and the `/ws/quiz` socket
are specified in [`quiz.md`](quiz.md). `PPTAKEN_QUIZ=off` turns them off.
