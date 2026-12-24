# ADR-028 · Live quiz

**Status:** accepted and implemented (2026-12-24); amended the same day so agents can write a quiz. Updates the quiz design in
[architecture §8.3](../foundation/02-architecture.md). Related: [ADR-027](0027-audience-questions.md),
[quiz spec](../spec/quiz.md).

## Requirements (founder)

- A synchronous multiple-choice quiz with a podium. It is called "Quiz".
- A temporary room on the owner's instance, opened when they want to ask. People join with a QR code, with no account.
- It ends when the owner closes it. An abandoned one is destroyed after 30 minutes. Nothing is kept.

## Decision

1. **Its own object, not a saved document.** The questions are written inside the room and destroyed with it. There is
   no quiz library and no draft-and-approve flow. This replaces the `draft → approved` design.
1. **Agents may write it, only the owner runs it** (founder, amendment). The MCP tools `save_quiz` and `get_quiz` use the
   existing `quiz:draft` scope and replace the planned `save_quiz_draft`. An agent creates a quiz and changes its title
   and questions while it is in the lobby. It cannot start, move, reset or end it, remove players, or see the players or
   the join code. There is no approval step: the owner reads the questions before pressing Start. The lifetime is the
   same, so an agent's quiz is also gone after 30 idle minutes.
2. **Server-held game.** Phases `lobby → question → reveal → scores → … → podium`. The server holds the clock, the
   score and the correct answer; no view carries the answer while a question is open. Each phase change increases
   `step`; commands and answers name the step they were made for, so a double click or a late tap changes nothing.
3. **Scoring.** A correct answer is worth 1000 points falling linearly to 500 at the time limit. Ties: faster correct
   answers, then who joined first. A question closes when its time is up or everybody answered.
4. **Lifetime.** Activity is a join, an answer or a presenter action. An open tab alone does not count. 30 minutes idle
   or 12 h after creation.
5. **Storage.** SQLite (migration `0010`), so a redeploy in the middle of a game loses nothing; the clock of an open
   question is re-armed at start-up. Delete is real (`secure_delete`).
6. **Transport.** Writes over HTTP; state pushed on `/ws/quiz`. Every frame is a whole state, so there is nothing to
   resynchronise. Both audience sockets share the room-sized connection caps.
7. **Identity.** The same signed participant ticket as questions, per quiz. A nickname is required and unique in the
   quiz (compared without case or accents). The presenter can remove a player.
8. **Phones are a keypad** (founder, amendment). By default a phone shows only the answer buttons, and the server does
   not send it the question or the answers, at any phase: someone who is not in the room cannot read them or paste them
   into an assistant. The presenter can turn on **Show the questions on phones** per quiz, in the lobby
   (`showOnPhones`, migration `0011`). Hiding the text only in the page would not have protected anything.
9. **Short link.** `/play/abcd`, with the same alphabet and failed-guess limits as `/q/`.
10. **No module runtime yet.** ADR-027 deferred the generic contract of [ADR-015](0015-compiled-audience-modules.md)
   until a second user existed. Writing the second one showed little shared state beyond tickets, codes and sockets, so
   both stay plain modules.

## Not in v1

Saving or importing quizzes, images in questions, several correct answers, teams,
a shortcut inside the player, result export.

## Consequences

(+) No setup and nothing to clean up. (−) A quiz cannot be prepared days ahead: it has to be written shortly before
use. If that hurts, the next step is saving the question list as a file or as an owner-only draft.
