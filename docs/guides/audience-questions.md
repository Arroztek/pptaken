# Questions from the audience

Your audience asks questions from their phones, with no account and no app, and votes for the ones they want
answered. You see them live, choose which one to answer and, if you like, show it on the big screen. The decisions
behind it are in [ADR-027](../adr/0027-audience-questions.md); the exact API is in the
[questions spec](../spec/questions.md).

## 1. Open the questions

There are three ways, and they all lead to the same page:

- **From the player**: press **Q**. The join code appears over your slides. Press **Q** again to hide it. If the
  presentation has no questions page yet, PPTaken opens one.
- **From the presentation's page** in the panel: the line **Questions from the audience** has **Open questions**
  (or **Go to questions** when one is already open).
- **On its own**, for a talk you give with another tool: **Tools › Questions** in the sidebar, then **Open a
  questions page**. The page **/questions/<id>/screen** is the room view to put on the projector.

A presentation has at most one open questions page, and an instance at most 20.

## 2. What the audience does

They scan the QR code or open the short address shown with it (`/q/<code>`, four letters and numbers). They write a
question (3 to 280 characters), add a name if they want (empty means "Anonymous") and send it. Everyone sees the list
update live, sorted by **Most voted** or **Newest**, and votes with one tap (tap again to take the vote back). A
question that says the same as an earlier one becomes a vote for it.

Nothing is installed and nobody signs in. Their phone keeps a random label for this page only, so it can show which
questions are theirs and which ones it already voted for. Nothing else is stored about them.

## 3. What you do

From the questions page in the panel, or from the drawer in the presenter window (the **Questions** button, above the
remote button):

- **Show on screen** puts one question, with its author and votes, over the slides. **Hide from screen** removes it.
  **Show the code on screen** puts the join card back.
- **Mark as answered** moves it to the bottom of everyone's list.
- **Hide** removes a question from the audience (and the screen); **Restore** brings it back.
- **Review before publishing**: new questions wait for your **Approve**. Questions with a link always wait, even with
  this off, because links are the usual spam.
- **Accept new questions** off pauses asking; people can still read and vote.
- **New code** gives the page a new address if the old one leaked. People already in keep their place.
- **Download as spreadsheet** saves a CSV of every question, name and vote count.

## 4. Ending and deleting

**End and delete** removes every question and vote at once, and the audience's pages say the questions are closed.
If you forget, the page deletes itself:

- two hours after the last activity (a question, a vote, something you did, or a presenter window or room screen
  still open), or
- twelve hours after you opened it, whichever comes first.

Deleting is real: the rows are overwritten in the database file. Download the CSV first if you want to keep them.

## 5. Good to know

- The questions page address is a short code, so it is not secret: anyone who sees it can ask. Use **Review before
  publishing** for open rooms, and **New code** if it spread.
- Claude and other connected apps **cannot** read or change questions; they are for you and your audience.
- Audience pages are hidden from search engines, never sent to other sites and weigh well under 60 KB.
- Questions are kept in your PPTaken only. Nothing goes to a third party.

## For whoever runs PPTaken

- `PPTAKEN_QUESTIONS=on|off` (default `on`). Off: no pages can be opened and `/q/…` answers "not found".
- Audience pages are `/q/<code>`; they use `/api/v1/q/*` and a WebSocket at `/ws/q` on the same address. A reverse
  proxy must forward WebSocket upgrades for `/ws/q` as it does for `/ws`; without it phones fall back to refreshing
  every five seconds, and the room screen does not update.
- Logs show `/q/<code>` instead of the code. The audit log records opening and ending a page with counts only, never
  text, names or codes.
- Limits, sized for a room that shares one network address: 3 questions and 30 votes per minute per person; 60 questions
  and 300 joins per minute per network address; 400 live connections per address (1500 in total, apart from the
  remote control's 20 per address). Wrong codes: 100 in 10 minutes per address, 600 for the whole instance, then
  pages answer "wait a few minutes". At most 500 questions per page.
- Upgrading adds migration `0009_questions`. Nothing needs configuring.
