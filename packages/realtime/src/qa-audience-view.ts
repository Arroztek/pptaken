// SPDX-License-Identifier: Apache-2.0
// The audience page's view (ADR-027): what a phone shows at `/q/<code>`. qa-audience.ts owns the state and calls the
// function returned by `createAudienceView` on every change; this file only draws.
//
// - The skeleton (header, list, ask box) is built once. Each render updates it in place and keys the question rows
//   by id, so typing, focus, IME composition and the scroll position survive every update. The text box is never
//   written by a render; it is only cleared after a question was accepted (and only if it still holds that text).
// - Phone first, one thumb: the vote button sits at the right of each row, at least 56 px; the ask box sticks to the
//   bottom of the screen. Light and dark follow the system. Text is set with textContent only.
// - Audience text is drawn through `softBreaks`, so a very long word breaks (with a hyphen) instead of stretching
//   the page. A reorder slides into place (qa-motion.ts), and waits while a finger is pressed on a vote button.

import { h } from "./dom.js";
import type { AudienceActions, AudienceNotice, AudienceState } from "./qa-audience.js";
import type { QaLabels } from "./qa-i18n.js";
import { createReorderMotion } from "./qa-motion.js";
import type { QaAudienceQuestion } from "./qa-protocol.js";
import { softBreaks } from "./qa-text.js";

/** Characters of a question (code points, like the server). */
export const QA_TEXT_MIN = 3;
export const QA_TEXT_MAX = 280;
const QA_NAME_MAX = 40;
/** The counter shows up when this few characters are left. */
const COUNTER_FROM = 60;
/** How long a success notice stays. */
const NOTICE_MS = 6000;

/** The audience stylesheet (served as /_rt/audience.css). Also styles the server's `<main class="qa-message">` page. */
export const AUDIENCE_CSS = `
:root{color-scheme:light dark;--bg:#FAF7F2;--surface:#FFF;--surface-2:#F3EEE6;--border:#E4DED3;--text:#16181D;--muted:#565C6B;--accent:#FFB224;--on-accent:#16181D;--link:#5746AF;--focus:#5746AF;--ok:#1E7A52;--warn:#AA500A;--shadow:0 -8px 24px -12px rgba(22,24,29,.18)}
@media (prefers-color-scheme:dark){:root{--bg:#0F1115;--surface:#181B22;--surface-2:#20242D;--border:#2A2F3A;--text:#F2EFE9;--muted:#A3A9B8;--link:#A99BFF;--focus:#A99BFF;--ok:#3DD68C;--warn:#FF9F43;--shadow:0 -8px 24px -12px rgba(0,0,0,.7)}}
[hidden]{display:none!important}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;background:var(--bg);color:var(--text);font:16px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-tap-highlight-color:transparent}
button,input,textarea{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.qa-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.qa-message{max-width:32rem;margin:0 auto;padding:22vh 24px 48px;text-align:center}
.qa-message h1{margin:0 0 12px;font-size:1.5rem;line-height:1.25;font-weight:700;letter-spacing:-.01em;text-wrap:balance}
.qa-message p{margin:0;color:var(--muted);text-wrap:pretty}
.qa{display:flex;flex-direction:column;max-width:40rem;min-height:100vh;min-height:100dvh;margin:0 auto}
.qa-head{padding:20px 16px 8px;padding-top:calc(20px + env(safe-area-inset-top))}
.qa-eyebrow{margin:0 0 2px;font-size:.75rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.qa-head,.qa-main,.qa-body,.qa-title,.qa-text,.qa-meta{min-width:0}
.qa-title,.qa-text,.qa-meta{overflow-wrap:anywhere;word-break:normal;hyphens:manual;-webkit-hyphens:manual}
.qa-title{margin:0;font-size:1.375rem;line-height:1.25;font-weight:700;letter-spacing:-.01em;text-wrap:balance}
.qa-conn{margin:6px 0 0;font-size:.8125rem;color:var(--muted)}
.qa-banner{margin:8px 16px 0;padding:10px 14px;border-radius:10px;background:var(--surface-2);font-size:.9375rem}
.qa-tools{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px;background:var(--bg)}
.qa-seg{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--border);border-radius:999px;background:var(--surface)}
.qa-seg button{min-height:40px;padding:0 14px;border:0;border-radius:999px;background:none;color:var(--muted);font-size:.875rem;font-weight:600;cursor:pointer;touch-action:manipulation}
.qa-seg button[aria-pressed="true"]{background:var(--surface-2);color:var(--text)}
.qa-new{min-height:40px;padding:0 14px;border:0;border-radius:999px;background:var(--accent);color:var(--on-accent);font-size:.875rem;font-weight:700;cursor:pointer;touch-action:manipulation}
.qa-main{flex:1;padding:0 12px 16px}
.qa-loading,.qa-empty{margin:32px 8px;text-align:center;color:var(--muted)}
.qa-list{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:0;padding:0;list-style:none}
.qa-item{display:flex;align-items:flex-start;gap:12px;padding:14px 12px 14px 16px;border:1px solid var(--border);border-radius:14px;background:var(--surface)}
.qa-item[data-mine="true"]{border-color:color-mix(in srgb,var(--accent) 55%,var(--border))}
.qa-item[data-answered="true"]{background:var(--surface-2)}
.qa-item[data-answered="true"] .qa-text{color:var(--muted)}
.qa-body{flex:1;min-width:0}
.qa-text{margin:0;font-size:1.0625rem;line-height:1.4;white-space:pre-wrap}
.qa-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:6px 0 0;font-size:.8125rem;color:var(--muted)}
.qa-tag{display:inline-flex;align-items:center;min-height:22px;padding:0 8px;border-radius:999px;background:var(--surface-2);color:var(--text);font-size:.75rem;font-weight:600}
.qa-tag[data-kind="answered"]{color:var(--ok)}
.qa-tag[data-kind="held"]{color:var(--warn)}
.qa-vote{flex:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:56px;min-height:56px;padding:6px 8px;border:1px solid var(--border);border-radius:12px;background:var(--surface);color:var(--text);cursor:pointer;touch-action:manipulation;font-variant-numeric:tabular-nums}
.qa-vote::before{content:"";width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-bottom:9px solid currentColor}
.qa-vote span{font-size:1rem;font-weight:700;line-height:1}
.qa-vote[aria-pressed="true"]{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.qa-vote:disabled{opacity:.45;cursor:default}
.qa-ask{position:sticky;bottom:0;z-index:3;display:grid;gap:8px;padding:12px 12px calc(12px + env(safe-area-inset-bottom));border-top:1px solid var(--border);background:var(--surface);box-shadow:var(--shadow)}
.qa-notice{margin:0;padding:8px 12px;border-radius:10px;background:var(--surface-2);font-size:.875rem}
.qa-notice[data-tone="ok"]{color:var(--ok)}
.qa-notice[data-tone="warn"]{color:var(--warn)}
.qa-notice:empty{display:none}
.qa-field{position:relative}
.qa-ask textarea,.qa-ask input{display:block;width:100%;border:1px solid var(--border);border-radius:12px;background:var(--bg);font-size:1rem}
.qa-ask textarea{min-height:52px;max-height:30vh;padding:12px 14px;line-height:1.4;resize:none;field-sizing:content}
.qa-ask input{min-height:48px;padding:0 14px}
.qa-ask textarea::placeholder,.qa-ask input::placeholder{color:var(--muted);opacity:1}
.qa-count{position:absolute;right:10px;bottom:6px;font-size:.75rem;color:var(--muted);font-variant-numeric:tabular-nums;pointer-events:none}
.qa-count[data-over="true"]{color:var(--warn);font-weight:700}
.qa-row{display:flex;gap:8px}
.qa-row input{flex:1;min-width:0}
.qa-send{flex:none;min-width:96px;min-height:48px;padding:0 18px;border:0;border-radius:12px;background:var(--accent);color:var(--on-accent);font-weight:700;cursor:pointer;touch-action:manipulation}
.qa-send[aria-disabled="true"]{opacity:.55;cursor:default}
@media (prefers-reduced-motion:no-preference){.qa-vote,.qa-seg button,.qa-send{transition:background-color .12s,color .12s,border-color .12s,transform .12s}.qa-vote:active,.qa-send:active{transform:scale(.96)}}
@media (min-width:40rem){.qa-head{padding-left:20px;padding-right:20px}.qa-main{padding-left:16px;padding-right:16px}.qa-ask{border:1px solid var(--border);border-bottom:0;border-radius:16px 16px 0 0}}
`;

export interface AudienceViewOptions {
  doc: Document;
  mount: HTMLElement;
  labels: QaLabels;
}

interface Row {
  li: HTMLLIElement;
  text: HTMLParagraphElement;
  meta: HTMLParagraphElement;
  vote: HTMLButtonElement;
  count: HTMLSpanElement;
  /** What the row shows now, to skip unchanged updates. */
  key: string;
}

const fill = (text: string, count: number): string => text.replace("{count}", String(count));
const lengthOf = (text: string): number => [...text].length;

export function createAudienceView(
  options: AudienceViewOptions,
): (state: AudienceState, actions: AudienceActions) => void {
  const { doc, mount, labels: t } = options;
  const win = doc.defaultView;
  let actions: AudienceActions | null = null;
  let current: AudienceState | null = null;
  let wasLive = false;
  let lastNotice: AudienceNotice | null = null;
  /** A notice found by the page itself (too short or too long), shown until the next change. */
  let localNotice: AudienceNotice | null = null;
  let noticeHidden = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let nameFilled = false;
  const rows = new Map<string, Row>();
  let paintedSort: AudienceState["sort"] | null = null;

  // Skeleton, built once.
  const message = h(doc, "div", { class: "qa-message" });
  const messageTitle = h(doc, "h1", {});
  const messageText = h(doc, "p", {});
  message.append(messageTitle, messageText);
  message.hidden = true;

  const app = h(doc, "div", { class: "qa" });
  const eyebrow = h(doc, "p", { class: "qa-eyebrow" }, t.questions);
  const title = h(doc, "h1", { class: "qa-title" }, t.questions);
  const conn = h(doc, "p", { class: "qa-conn", role: "status" });
  conn.hidden = true;
  const head = h(doc, "header", { class: "qa-head" }, eyebrow, title, conn);
  const paused = h(doc, "p", { class: "qa-banner", role: "status" });
  paused.hidden = true;

  const sortTop = h(doc, "button", { type: "button", "aria-pressed": "true" }, t.sortTop);
  const sortNew = h(doc, "button", { type: "button", "aria-pressed": "false" }, t.sortNew);
  const seg = h(
    doc,
    "div",
    { class: "qa-seg", role: "group", "aria-label": t.questions },
    sortTop,
    sortNew,
  );
  const showNew = h(doc, "button", { type: "button", class: "qa-new" });
  showNew.hidden = true;
  const tools = h(doc, "div", { class: "qa-tools" }, seg, showNew);
  tools.hidden = true;

  const loading = h(doc, "p", { class: "qa-loading", role: "status" }, t.loading);
  const empty = h(doc, "p", { class: "qa-empty" }, t.empty);
  empty.hidden = true;
  const listTitle = h(doc, "h2", { class: "qa-sr", id: "qa-list-title" }, t.questions);
  const list = h(doc, "ol", { class: "qa-list", "aria-labelledby": "qa-list-title" });
  const main = h(doc, "section", { class: "qa-main" }, listTitle, loading, empty, list);

  const notice = h(doc, "p", { class: "qa-notice", role: "status", "aria-live": "polite" });
  const area = h(doc, "textarea", {
    id: "qa-text",
    name: "question",
    rows: "2",
    placeholder: t.askPlaceholder,
    autocomplete: "off",
    enterkeyhint: "send",
    "aria-describedby": "qa-count",
  });
  const count = h(doc, "span", { class: "qa-count", id: "qa-count", "aria-hidden": "true" });
  count.hidden = true;
  const field = h(
    doc,
    "div",
    { class: "qa-field" },
    h(doc, "label", { class: "qa-sr", for: "qa-text" }, t.askPlaceholder),
    area,
    count,
  );
  const name = h(doc, "input", {
    id: "qa-name",
    name: "name",
    type: "text",
    maxlength: String(QA_NAME_MAX),
    placeholder: t.namePlaceholder,
    autocomplete: "nickname",
    enterkeyhint: "send",
  });
  const send = h(doc, "button", { type: "submit", class: "qa-send" }, t.send);
  const form = h(
    doc,
    "form",
    { class: "qa-ask", novalidate: true, "aria-label": t.askPlaceholder },
    notice,
    field,
    h(
      doc,
      "div",
      { class: "qa-row" },
      h(doc, "label", { class: "qa-sr", for: "qa-name" }, t.namePlaceholder),
      name,
      send,
    ),
  );
  form.hidden = true;

  app.append(head, paused, tools, main, form);
  mount.replaceChildren(message, app);
  const motion = createReorderMotion({
    doc,
    list: () => list,
    row: ".qa-item",
    mark: ".qa-vote",
    color: "--accent",
  });

  // Events.
  const updateCounter = (): void => {
    const n = lengthOf(area.value.trim());
    const left = QA_TEXT_MAX - n;
    count.hidden = left > COUNTER_FROM;
    count.textContent = String(left);
    count.dataset.over = String(left < 0);
  };

  area.addEventListener("input", () => {
    updateCounter();
    if (localNotice !== null) {
      localNotice = null;
      paintNotice();
    }
  });
  area.addEventListener("keydown", (event) => {
    // Enter sends; Shift+Enter is a new line. Never while an IME is composing (keyCode 229 on older browsers).
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229)
      return;
    event.preventDefault();
    form.requestSubmit();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!actions || current?.sending || current?.phase !== "ready") return;
    const text = area.value.trim();
    const n = lengthOf(text);
    if (n < QA_TEXT_MIN || n > QA_TEXT_MAX) {
      localNotice = "invalid";
      paintNotice();
      area.focus();
      return;
    }
    void actions.ask(text, name.value.trim()).then((ok) => {
      if (ok && area.value.trim() === text) {
        area.value = "";
        updateCounter();
      }
    });
  });
  sortTop.addEventListener("click", () => actions?.setSort("top"));
  sortNew.addEventListener("click", () => actions?.setSort("new"));
  showNew.addEventListener("click", () => {
    actions?.showNew();
    list.firstElementChild?.scrollIntoView({ block: "nearest" });
  });
  list.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest?.("button.qa-vote");
    if (!(button instanceof HTMLButtonElement) || button.disabled || !actions || !current) return;
    const id = button.dataset.id ?? "";
    void actions.vote(id, !current.voted.has(id));
  });

  function noticeText(n: AudienceNotice): string {
    switch (n) {
      case "sent":
        return t.noticeSent;
      case "held":
        return t.noticeHeld;
      case "duplicate":
        return t.noticeDuplicate;
      case "rate":
        return t.noticeRate;
      case "paused":
        return t.noticePaused;
      case "full":
        return t.noticeFull;
      case "invalid":
        return t.noticeInvalid;
      default:
        return t.noticeError;
    }
  }

  function paintNotice(): void {
    const n = localNotice ?? (noticeHidden ? null : (current?.notice ?? null));
    const text = n === null ? "" : noticeText(n);
    if (notice.textContent !== text) notice.textContent = text;
    notice.dataset.tone = n === "sent" || n === "held" || n === "duplicate" ? "ok" : "warn";
  }

  function rowKey(q: QaAudienceQuestion, voted: boolean): string {
    return JSON.stringify([q.text, q.name, q.votes, q.answered, q.mine, q.held, voted]);
  }

  function createRow(q: QaAudienceQuestion): Row {
    const text = h(doc, "p", { class: "qa-text" });
    const meta = h(doc, "p", { class: "qa-meta" });
    const countEl = h(doc, "span", { "aria-hidden": "true" });
    const vote = h(doc, "button", { type: "button", class: "qa-vote", "data-id": q.id }, countEl);
    const li = h(
      doc,
      "li",
      { class: "qa-item", "data-id": q.id },
      h(doc, "div", { class: "qa-body" }, text, meta),
      vote,
    );
    return { li, text, meta, vote, count: countEl, key: "" };
  }

  function paintRow(row: Row, q: QaAudienceQuestion, voted: boolean): void {
    const key = rowKey(q, voted);
    if (row.key === key) return;
    row.key = key;
    row.text.textContent = softBreaks(q.text);
    const tags: Node[] = [doc.createTextNode(q.name === null ? t.anonymous : softBreaks(q.name))];
    const tag = (kind: string, label: string) =>
      h(doc, "span", { class: "qa-tag", "data-kind": kind }, label);
    if (q.mine) tags.push(tag("mine", t.mine));
    if (q.held) tags.push(tag("held", t.held));
    if (q.answered) tags.push(tag("answered", t.answered));
    row.meta.replaceChildren(...tags);
    row.li.dataset.mine = String(q.mine);
    row.li.dataset.answered = String(q.answered);
    row.li.dataset.votes = String(q.votes);
    row.count.textContent = String(q.votes);
    const votes = q.votes === 1 ? t.oneVote : fill(t.votes, q.votes);
    row.vote.setAttribute("aria-label", `${t.vote}, ${votes}`);
    row.vote.setAttribute("aria-pressed", String(voted));
    row.vote.title = voted ? t.unvote : t.vote;
    // A question waiting for review is only visible to its author: nobody can vote on it yet.
    row.vote.disabled = q.held;
  }

  function paintList(state: AudienceState): void {
    const focused = doc.activeElement;
    const keepFocus = focused instanceof HTMLElement && list.contains(focused) ? focused : null;
    const seen = new Set<string>();
    let cursor: ChildNode | null = list.firstChild;
    for (const q of state.questions) {
      seen.add(q.id);
      let row = rows.get(q.id);
      if (!row) {
        row = createRow(q);
        rows.set(q.id, row);
      }
      paintRow(row, q, state.voted.has(q.id));
      // Move only rows that are out of place.
      if (row.li === cursor) cursor = cursor.nextSibling;
      else list.insertBefore(row.li, cursor);
    }
    for (const [id, row] of rows) {
      if (seen.has(id)) continue;
      row.li.remove();
      rows.delete(id);
    }
    // A moved row can drop focus in some browsers: put it back without scrolling.
    if (keepFocus && keepFocus.isConnected && doc.activeElement !== keepFocus) {
      keepFocus.focus({ preventScroll: true });
    }
  }

  /** Draws the list of the latest state, with the reorder motion (instant when the sort was switched). */
  function paintQuestions(): void {
    const state = current;
    if (!state || state.phase !== "ready") return;
    motion.before(state.sort === paintedSort);
    paintedSort = state.sort;
    paintList(state);
    empty.hidden = state.questions.length > 0;
  }

  return (state, nextActions) => {
    actions = nextActions;
    current = state;

    if (state.phase === "gone" || state.phase === "busy") {
      messageTitle.textContent = state.phase === "gone" ? t.goneTitle : t.busyTitle;
      messageText.textContent = state.phase === "gone" ? t.goneText : t.busyText;
      if (state.phase === "gone") doc.title = t.goneTitle;
      message.hidden = false;
      app.hidden = true;
      return;
    }
    message.hidden = true;
    app.hidden = false;

    const ready = state.phase === "ready";
    const heading = state.title.trim() || t.questions;
    const drawn = softBreaks(heading);
    if (title.textContent !== drawn) title.textContent = drawn;
    eyebrow.hidden = heading === t.questions;
    if (ready && doc.title !== heading) doc.title = heading;

    if (state.connection === "live") wasLive = true;
    conn.hidden = !(ready && wasLive && state.connection === "polling");
    if (!conn.hidden && conn.textContent !== t.reconnecting) conn.textContent = t.reconnecting;

    paused.hidden = !ready || state.accepting;
    if (!paused.hidden && paused.textContent !== t.paused) paused.textContent = t.paused;

    loading.hidden = ready;
    tools.hidden = !ready || state.questions.length + state.newCount === 0;
    form.hidden = !ready;
    sortTop.setAttribute("aria-pressed", String(state.sort === "top"));
    sortNew.setAttribute("aria-pressed", String(state.sort === "new"));
    showNew.hidden = state.newCount === 0;
    if (state.newCount > 0) showNew.textContent = fill(t.newQuestions, state.newCount);

    // A finger pressed on a vote button: the list waits for the release, so nothing moves under it.
    if (!ready) empty.hidden = true;
    else if (!motion.hold(paintQuestions)) paintQuestions();

    // The name typed last time comes back once; afterwards the field belongs to the person.
    if (!nameFilled && ready) {
      nameFilled = true;
      if (name.value === "" && doc.activeElement !== name) name.value = state.name;
    }

    send.setAttribute("aria-disabled", String(state.sending || !state.accepting));
    send.textContent = state.sending ? t.sending : t.send;

    if (state.notice !== lastNotice) {
      lastNotice = state.notice;
      localNotice = null;
      noticeHidden = false;
      if (win) win.clearTimeout(noticeTimer);
      if (
        win &&
        (state.notice === "sent" || state.notice === "held" || state.notice === "duplicate")
      ) {
        noticeTimer = win.setTimeout(() => {
          noticeHidden = true;
          paintNotice();
        }, NOTICE_MS);
      }
    }
    paintNotice();
  };
}
