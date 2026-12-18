# ADR-027 · Audience questions

**Status:** accepted and implemented (2026-12-16). Updates the Q&A design in [architecture §8.2](../foundation/02-architecture.md) and,
for v1, replaces the generic module runtime of [ADR-015](0015-compiled-audience-modules.md): that contract is extracted
when the quiz gives it a second real user. Related: [ADR-026](0026-public-links.md),
[realtime protocol](../spec/realtime.md).

## Requirements (founder)

- No account. The name is optional; empty means anonymous. People upvote questions, live.
- Available with a presentation presented in PPTaken, and also on its own (slides shown with another tool).
- The presenter turns it on, pauses it and ends it. Ending destroys the data. A forgotten page is destroyed after
  2 hours without activity.
- QR plus a short link to type. The projector shows nothing the presenter did not choose.

## Decision

1. **One engine, optional deck link.** `qa_session` is its own object, not part of the live (remote control) session.
   It is created the first time the presenter opens it, never just by presenting.
2. **Lifetime.** Activity: a question, a vote, a presenter action, or a connected presenter or screen. Audience visits do
   not count. 2 h idle or 12 h after creation, whichever comes first. Destroy is a real delete (`secure_delete`); the
   only copy is a CSV the presenter may download before ending (formula cells escaped). No 90-day retention.
3. **Storage.** SQLite (migration `0009`), so a redeploy mid-talk loses nothing. Votes: primary key
   `(question, participant)` plus a counter updated in the same transaction.
4. **Code.** `core/qa.ts` (port `QaStore`, pure helpers, one view per role), an SQLite adapter and a memory adapter under
   one contract suite. Protocol, hub and the framework-free browser modules live in `packages/realtime`, which is
   already built and served to browsers (no new package).
5. **Transport.** Writes over HTTP; changes pushed on a new `/ws/q` with its own caps (400 per IP, 1500 total). Vote
   counts are batched every 500 ms; clients resync from a snapshot on a sequence gap or a server restart.
6. **One room behind one IP.** The control is per participant (3 questions/min, 30 votes/min); per-IP limits are sized
   for a room. Audience routes do not use the `/api` per-IP limit (300/min), and `/ws` keeps its 20 sockets per IP.
7. **Identity.** A signed per-session ticket (`audience-identity` key), no cookies. IPs are never stored.
8. **Short code.** 4 characters without look-alikes (`/q/abcd`), generic 404, failure caps, rotatable.
9. **Moderation.** Published to phones at once (optional review mode); questions with links are held. Hide, mark
   answered, show on screen.
10. **Agents.** No MCP access in v1: audience text is untrusted input and a prompt-injection channel.
11. **Navigation.** Sidebar group "Tools" / "Herramientas", entry "Questions" / "Preguntas".

## Not in v1

Questions on guest presenter links, moderation from the paired phone, word-list filter, replies, editing own question,
quiz, MCP tools.

## Consequences

(+) Works with or without PPTaken slides; survives restarts. (−) First anonymous write surface: a determined bot can
create participants and inflate votes, bounded by per-IP and per-session caps. Votes are a signal, not an election.
