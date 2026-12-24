# Quiz

Ask your audience multiple-choice questions, live. They answer from their phones, with no account and no app, and the
screen shows who is ahead and, at the end, the podium. The decisions behind it are in
[ADR-028](../adr/0028-live-quiz.md); the exact API is in the [quiz spec](../spec/quiz.md).

## 1. Write it

**Tools › Quiz** in the sidebar, then create a quiz. Add your questions, two to four answers each, mark the right one
and choose how long people have.

Or ask your agent. With PPTaken connected over MCP (Claude, ChatGPT), say for example "make a 10-question quiz about
this talk in PPTaken". It creates the quiz and gives you its link; open it, check the answers and start it yourself. An
agent cannot start or run a quiz. Ask for it when you are about to play: like any quiz, it is deleted after 30 minutes
without activity.

### What phones show

By default a phone is only a keypad: one button per answer, with its letter and shape. Everybody reads the question on
the room screen. The text is not sent to the phones, so someone who is not there cannot read it or ask an assistant.

If people cannot see a screen, turn on **Show the questions on phones** on the quiz page before you start (or ask your
agent for a quiz with the questions on phones). Then anyone who joins, from anywhere, can read and copy them.

## 2. Let people in

Open the room screen and put it on the projector. People scan the QR code or type the short address
(`/play/<code>`), and choose a nickname. You can remove anyone from the list.

## 3. Play

One button moves the game on: start, close the question, show the scores, next question, podium. A question also closes
by itself when the time is up or everybody answered. Faster right answers score more.

## 4. Close it

End the quiz when you are done. Everything is deleted: questions, nicknames and scores. If you forget, it is deleted
after 30 minutes without activity (12 hours at most). Because nothing is saved, write your questions shortly before you
use them.

## Turning it off

`PPTAKEN_QUIZ=on|off` (default `on`).
