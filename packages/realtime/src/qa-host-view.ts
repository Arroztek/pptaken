// SPDX-License-Identifier: Apache-2.0
// The moderation drawer of the presenter window (ADR-027). qa-host.ts owns the state and calls the function returned
// by `createHostView` on every change; this file only draws.
//
// - A button (bottom right, stacked above the remote-control button) with a count: questions to review, else the
//   ones not answered yet. It opens a drawer on the right: the join link and code, what the room screen shows, the
//   two switches, the list (to review first, hidden last) with its actions, the download and "End and delete" (asked
//   inline, once).
// - The drawer is redrawn only when something it shows changed; focus and the list's scroll position are kept.
//   Keys pressed inside it never reach the slides. Escape closes it.
// - Dark presenter theme. Styles go in one constructable stylesheet (CSSOM), never in markup.
// - Audience text is drawn through `softBreaks` (a very long word breaks instead of widening the drawer). A reorder
//   slides into place (qa-motion.ts); a redraw waits while a pointer is pressed on one of the drawer's buttons.

import { h } from "./dom.js";
import type { HostActions, HostState } from "./qa-host.js";
import type { QaLabels } from "./qa-i18n.js";
import { createReorderMotion } from "./qa-motion.js";
import type { QaHostQuestion } from "./qa-protocol.js";
import { softBreaks } from "./qa-text.js";

export interface HostViewOptions {
  doc: Document;
  /** Where the button and the drawer go (the presenter window's body). */
  mount: HTMLElement;
  labels: QaLabels;
}

const CSS = `
.pqh-drawer[hidden],.pqh-badge[hidden]{display:none!important}
.pqh-toggle{position:fixed;right:16px;bottom:64px;z-index:5;display:inline-flex;align-items:center;gap:8px;font:14px/1.2 Inter,system-ui,sans-serif;padding:8px 14px;border-radius:6px;border:1px solid #3A3F4B;background:#22252D;color:#F2EFE9;cursor:pointer}
.pqh-toggle:hover{background:#2A2F3A}
.pqh-badge{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#3A3F4B;color:#F2EFE9;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.pqh-badge[data-tone="review"]{background:#FF9F43;color:#16181D}
.pqh-drawer{position:fixed;top:0;right:0;bottom:0;z-index:19;box-sizing:border-box;display:flex;flex-direction:column;width:min(420px,100vw);background:#16181D;color:#F2EFE9;border-left:1px solid #2A2F3A;box-shadow:-16px 0 40px -12px rgba(0,0,0,.7);font:14px/1.45 Inter,system-ui,sans-serif}
.pqh-drawer *{box-sizing:border-box}
.pqh-head{display:flex;align-items:center;gap:8px;padding:12px 12px 12px 16px;border-bottom:1px solid #2A2F3A}
.pqh-head h2{flex:1;min-width:0;margin:0;font-size:16px;font-weight:700}
.pqh-body{flex:1;min-width:0;overflow:auto;overflow-x:hidden;padding:12px 16px 24px;overscroll-behavior:contain}
.pqh-head h2,.pqh-text,.pqh-meta{overflow-wrap:anywhere;word-break:normal;hyphens:manual;-webkit-hyphens:manual}
.pqh-drawer button,.pqh-drawer a.pqh-btn{font:inherit;min-height:32px;padding:5px 12px;border-radius:6px;border:1px solid #3A3F4B;background:#22252D;color:#F2EFE9;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
.pqh-drawer button:hover,.pqh-drawer a.pqh-btn:hover{background:#2A2F3A}
.pqh-drawer button[data-tone="primary"]{background:#FFB224;border-color:#FFB224;color:#16181D;font-weight:600}
.pqh-drawer button[data-tone="danger"]{border-color:#FF6B70;color:#FF6B70}
.pqh-drawer button[data-tone="danger-solid"]{background:#FF6B70;border-color:#FF6B70;color:#16181D;font-weight:600}
.pqh-drawer button[data-tone="quiet"]{background:none;border-color:transparent;color:#A3A9B8;padding-left:8px;padding-right:8px}
.pqh-drawer button[data-tone="quiet"]:hover{color:#F2EFE9;background:#22252D}
.pqh-close{min-width:36px;justify-content:center;font-size:18px!important;line-height:1}
.pqh-toggle:focus-visible,.pqh-drawer :focus-visible{outline:2px solid #A99BFF;outline-offset:2px}
.pqh-muted{color:#A3A9B8}
.pqh-small{font-size:13px}
.pqh-p{margin:0 0 8px}
.pqh-alert{margin:0 0 12px;padding:8px 12px;border-radius:6px;background:#3A1C1A;color:#FFB4B6}
.pqh-card{margin:0 0 16px;padding:12px;border:1px solid #2A2F3A;border-radius:8px;background:#181B22}
.pqh-code{margin:2px 0 8px;font:700 32px/1.1 'JetBrains Mono',ui-monospace,monospace;letter-spacing:.12em}
.pqh-url{margin:0;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:13px;overflow-wrap:anywhere}
.pqh-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.pqh-switch{display:flex;align-items:center;gap:10px;min-height:36px;cursor:pointer}
.pqh-switch input{width:18px;height:18px;margin:0;accent-color:#A99BFF}
.pqh-h3{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:20px 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#A3A9B8}
.pqh-seg{display:inline-flex;gap:2px;padding:2px;border:1px solid #2A2F3A;border-radius:999px}
.pqh-seg button{min-height:28px!important;padding:2px 10px!important;border:0!important;border-radius:999px!important;background:none!important;color:#A3A9B8!important;font-size:12px!important;text-transform:none;letter-spacing:0}
.pqh-seg button[aria-pressed="true"]{background:#2A2F3A!important;color:#F2EFE9!important}
.pqh-list{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:0;padding:0;list-style:none}
.pqh-item{min-width:0;padding:10px 12px;border:1px solid #2A2F3A;border-radius:8px;background:#181B22}
.pqh-item[data-status="held"]{border-color:#AA500A}
.pqh-item[data-status="hidden"]{opacity:.7}
.pqh-item[data-answered="true"] .pqh-text{color:#A3A9B8}
.pqh-item[data-screen="true"]{border-color:#FFB224;box-shadow:inset 3px 0 0 #FFB224}
.pqh-text{margin:0;font-size:15px;white-space:pre-wrap}
.pqh-meta{display:flex;flex-wrap:wrap;gap:4px 8px;margin:4px 0 0;font-size:12px;color:#A3A9B8}
.pqh-meta>span{min-width:0}
.pqh-tag{padding:0 6px;border-radius:999px;background:#2A2F3A;color:#F2EFE9}
.pqh-tag[data-kind="screen"]{background:#FFB224;color:#16181D;font-weight:600}
.pqh-tag[data-kind="answered"]{color:#3DD68C}
.pqh-votes{font-weight:700;color:#F2EFE9;font-variant-numeric:tabular-nums}
.pqh-confirm{margin-top:8px;padding:10px 12px;border:1px solid #FF6B70;border-radius:8px;background:#20242D}
.pqh-foot{margin-top:24px;padding-top:12px;border-top:1px solid #2A2F3A}
@media (prefers-reduced-motion:no-preference){.pqh-drawer{animation:pqh-in .2s cubic-bezier(.2,0,0,1)}@keyframes pqh-in{from{transform:translateX(24px);opacity:0}}}
`;

/** Adds the drawer's rules once per document: a constructable sheet, or a style element where that is missing. */
function adoptCss(doc: Document): void {
  const marker = "data-pptaken-qa-host-css";
  if (doc.documentElement.hasAttribute(marker)) return;
  doc.documentElement.setAttribute(marker, "");
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  try {
    if (win && typeof win.CSSStyleSheet === "function" && "adoptedStyleSheets" in doc) {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(CSS);
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // fall through
  }
  const style = doc.createElement("style");
  style.textContent = CSS;
  doc.head.append(style);
}

const fill = (text: string, vars: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

const shortUrl = (url: string): string => url.replace(/^https?:\/\//, "");

async function copyText(doc: Document, text: string): Promise<void> {
  try {
    await doc.defaultView?.navigator.clipboard.writeText(text);
    return;
  } catch {
    // http:// on a LAN: no async clipboard.
  }
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  doc.body.append(area);
  area.select();
  doc.execCommand("copy");
  area.remove();
}

export function createHostView(
  options: HostViewOptions,
): (state: HostState, actions: HostActions) => void {
  const { doc, mount, labels: t } = options;
  const win = doc.defaultView;
  adoptCss(doc);

  let state: HostState | null = null;
  let actions: HostActions | null = null;
  let open = false;
  let confirmEnd = false;
  let copied = false;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let painted = "";
  /** The drawer was just opened: its rows appear in place. */
  let fresh = true;
  let paintedSort: HostState["sort"] | null = null;

  const badge = h(doc, "span", { class: "pqh-badge", "aria-hidden": "true" });
  badge.hidden = true;
  const toggle = h(
    doc,
    "button",
    {
      type: "button",
      class: "pqh-toggle",
      "aria-expanded": "false",
      "aria-controls": "pptaken-qa-drawer",
      "data-pptaken-qa-button": "",
    },
    t.questions,
    badge,
  );
  const close = h(
    doc,
    "button",
    {
      type: "button",
      class: "pqh-close",
      "data-tone": "quiet",
      "aria-label": t.close,
      title: t.close,
    },
    "×",
  );
  const title = h(doc, "h2", { id: "pptaken-qa-title" }, t.questions);
  const body = h(doc, "div", { class: "pqh-body" });
  const live = h(doc, "p", { class: "pqh-sr", role: "status", "aria-live": "polite" });
  live.style.cssText =
    "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);margin:0";
  const drawer = h(
    doc,
    "section",
    {
      id: "pptaken-qa-drawer",
      class: "pqh-drawer",
      role: "dialog",
      "aria-modal": "false",
      "aria-labelledby": "pptaken-qa-title",
      "data-pptaken-qa-drawer": "",
    },
    h(doc, "div", { class: "pqh-head" }, title, close),
    body,
    live,
  );
  drawer.hidden = true;
  mount.append(toggle, drawer);
  const motion = createReorderMotion({
    doc,
    list: () => body,
    row: ".pqh-item",
    mark: ".pqh-votes",
    color: "#FFB224",
  });

  const setOpen = (next: boolean): void => {
    open = next;
    drawer.hidden = !next;
    toggle.setAttribute("aria-expanded", String(next));
    if (next) {
      painted = "";
      fresh = true;
      paint();
      close.focus({ preventScroll: true });
    } else {
      confirmEnd = false;
      toggle.focus({ preventScroll: true });
    }
  };
  toggle.addEventListener("click", () => setOpen(!open));
  close.addEventListener("click", () => setOpen(false));
  // Keys pressed in the drawer belong to it: arrows, Space and Enter must not move the slides.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    drawer.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type !== "keydown" || (event as KeyboardEvent).key !== "Escape") return;
      event.preventDefault();
      if (confirmEnd) {
        confirmEnd = false;
        paint();
        body.querySelector<HTMLElement>('[data-k="end"]')?.focus();
      } else setOpen(false);
    });
  }

  const button = (
    key: string,
    label: string,
    run: () => void,
    tone?: "primary" | "danger" | "danger-solid" | "quiet",
    attrs: Record<string, string> = {},
  ): HTMLButtonElement => {
    const b = h(
      doc,
      "button",
      { type: "button", "data-k": key, ...(tone ? { "data-tone": tone } : {}), ...attrs },
      label,
    );
    b.addEventListener("click", run);
    return b;
  };

  function badgeOf(s: HostState): { count: number; review: boolean } {
    const held = s.questions.filter((q) => q.status === "held").length;
    if (held > 0) return { count: held, review: true };
    return {
      count: s.questions.filter((q) => q.status === "visible" && !q.answered).length,
      review: false,
    };
  }

  function paintToggle(s: HostState): void {
    const { count, review } = badgeOf(s);
    badge.hidden = count === 0;
    badge.textContent = String(count);
    badge.dataset.tone = review ? "review" : "normal";
    const extra = count === 0 ? "" : fill(review ? t.toReviewCount : t.unansweredCount, { count });
    toggle.setAttribute("aria-label", extra ? `${t.questions}, ${extra}` : t.questions);
  }

  function questionItem(q: QaHostQuestion, s: HostState, a: HostActions): HTMLLIElement {
    const onScreen = s.qa?.screen.show === "question" && s.qa.screen.questionId === q.id;
    const meta = h(
      doc,
      "p",
      { class: "pqh-meta" },
      h(
        doc,
        "span",
        { class: "pqh-votes" },
        q.votes === 1 ? t.oneVote : fill(t.votes, { count: q.votes }),
      ),
      h(doc, "span", {}, q.name === null ? t.anonymous : softBreaks(q.name)),
      q.answered ? h(doc, "span", { class: "pqh-tag", "data-kind": "answered" }, t.answered) : null,
      onScreen ? h(doc, "span", { class: "pqh-tag", "data-kind": "screen" }, t.onScreen) : null,
    );
    const row = h(doc, "div", { class: "pqh-row" });
    const k = (name: string) => `${name}:${q.id}`;
    if (q.status === "held") {
      row.append(
        button(k("approve"), t.approve, () => void a.setStatus(q.id, "visible"), "primary"),
        button(k("hide"), t.hide, () => void a.setStatus(q.id, "hidden"), "quiet"),
      );
    } else if (q.status === "visible") {
      row.append(
        onScreen
          ? button(k("screen"), t.hideScreen, () => void a.setScreen("none"), "primary")
          : button(k("screen"), t.showQuestion, () => void a.setScreen("question", q.id)),
        button(
          k("answered"),
          q.answered ? t.markUnanswered : t.markAnswered,
          () => void a.setAnswered(q.id, !q.answered),
        ),
        button(k("hide"), t.hide, () => void a.setStatus(q.id, "hidden"), "quiet"),
      );
    } else {
      row.append(button(k("restore"), t.restore, () => void a.setStatus(q.id, "visible")));
    }
    return h(
      doc,
      "li",
      {
        class: "pqh-item",
        "data-id": q.id,
        "data-votes": String(q.votes),
        "data-status": q.status,
        "data-answered": String(q.answered),
        "data-screen": String(onScreen),
      },
      h(doc, "p", { class: "pqh-text" }, softBreaks(q.text)),
      meta,
      row,
    );
  }

  function section(
    label: string,
    list: QaHostQuestion[],
    s: HostState,
    a: HostActions,
    extra?: Node,
  ): Node[] {
    if (list.length === 0) return [];
    const heading = h(
      doc,
      "h3",
      { class: "pqh-h3" },
      h(doc, "span", {}, `${label} · ${list.length}`),
      extra ?? null,
    );
    const ul = h(doc, "ul", { class: "pqh-list" });
    for (const q of list) ul.append(questionItem(q, s, a));
    return [heading, ul];
  }

  function content(s: HostState, a: HostActions): Node[] {
    const out: Node[] = [];
    if (s.failed) out.push(h(doc, "p", { class: "pqh-alert", role: "alert" }, t.failed));
    if (s.phase === "loading") {
      out.push(h(doc, "p", { class: "pqh-muted" }, t.loading));
      return out;
    }
    if (s.phase === "closed" || s.phase === "ended" || !s.qa) {
      out.push(
        h(doc, "p", { class: "pqh-p" }, s.phase === "ended" ? t.endedText : t.noneOpen),
        h(
          doc,
          "div",
          { class: "pqh-row" },
          button("open", t.open, () => void a.open(), "primary"),
        ),
      );
      return out;
    }
    const qa = s.qa;

    // Join: the link, the code, and what the room screen shows.
    const screen = qa.screen.show;
    const join = h(
      doc,
      "div",
      { class: "pqh-card" },
      h(doc, "p", { class: "pqh-url" }, fill(t.join, { url: shortUrl(qa.joinUrl) })),
      h(
        doc,
        "p",
        { class: "pqh-code", "aria-label": qa.code.toUpperCase().split("").join(" ") },
        qa.code.toUpperCase(),
      ),
      h(
        doc,
        "div",
        { class: "pqh-row" },
        button("copy", copied ? t.copied : t.copyLink, () => {
          void copyText(doc, qa.joinUrl).then(() => {
            copied = true;
            live.textContent = t.copied;
            if (win) {
              win.clearTimeout(copyTimer);
              copyTimer = win.setTimeout(() => {
                copied = false;
                live.textContent = "";
                paint();
              }, 2000);
            }
            paint();
          });
        }),
        screen === "none"
          ? button("screen", t.showCode, () => void a.setScreen("code"), "primary")
          : button("screen", t.hideScreen, () => void a.setScreen("none"), "primary"),
      ),
    );
    out.push(join);

    // The two switches.
    const sw = (
      key: string,
      label: string,
      checked: boolean,
      run: (on: boolean) => void,
    ): HTMLLabelElement => {
      const input = h(doc, "input", { type: "checkbox", role: "switch", "data-k": key });
      input.checked = checked;
      input.addEventListener("change", () => run(input.checked));
      return h(doc, "label", { class: "pqh-switch" }, input, h(doc, "span", {}, label));
    };
    out.push(
      h(
        doc,
        "div",
        { class: "pqh-card" },
        sw("accepting", t.accepting, qa.accepting, (on) => void a.update({ accepting: on })),
        sw("review", t.review, qa.review, (on) => void a.update({ review: on })),
      ),
    );

    // The list: to review, then the published ones (sortable), then hidden.
    const held = s.questions.filter((q) => q.status === "held");
    const visible = s.questions.filter((q) => q.status === "visible");
    const hidden = s.questions.filter((q) => q.status === "hidden");
    const seg = h(
      doc,
      "span",
      { class: "pqh-seg", role: "group", "aria-label": t.questions },
      button("sort-top", t.sortTop, () => a.setSort("top"), undefined, {
        "aria-pressed": String(s.sort === "top"),
      }),
      button("sort-new", t.sortNew, () => a.setSort("new"), undefined, {
        "aria-pressed": String(s.sort === "new"),
      }),
    );
    if (s.questions.length === 0) {
      out.push(h(doc, "p", { class: "pqh-muted" }, t.noQuestions));
    } else {
      out.push(
        ...section(t.toReview, held, s, a),
        ...(visible.length > 0
          ? section(t.questions, visible, s, a, seg)
          : [h(doc, "h3", { class: "pqh-h3" }, h(doc, "span", {}, t.questions), seg)]),
        ...section(t.hidden, hidden, s, a),
      );
    }

    // Keep a copy, a new code, end.
    const foot = h(doc, "div", { class: "pqh-foot" });
    const download = h(
      doc,
      "a",
      { class: "pqh-btn", href: a.exportUrl(), download: "", "data-k": "download" },
      t.download,
    );
    foot.append(
      h(
        doc,
        "div",
        { class: "pqh-row" },
        download,
        button("new-code", t.newCode, () => void a.newCode()),
        button(
          "end",
          t.end,
          () => {
            confirmEnd = true;
            paint();
            body.querySelector<HTMLElement>('[data-k="end-cancel"]')?.focus();
          },
          "danger",
          { "aria-expanded": String(confirmEnd) },
        ),
      ),
    );
    if (confirmEnd) {
      foot.append(
        h(
          doc,
          "div",
          { class: "pqh-confirm", role: "group", "aria-label": t.end },
          h(doc, "p", { class: "pqh-p" }, t.endConfirm),
          h(
            doc,
            "div",
            { class: "pqh-row" },
            button("end-cancel", t.cancel, () => {
              confirmEnd = false;
              paint();
              body.querySelector<HTMLElement>('[data-k="end"]')?.focus();
            }),
            button(
              "end-confirm",
              t.end,
              () => {
                confirmEnd = false;
                void a.end();
              },
              "danger-solid",
            ),
          ),
        ),
      );
    }
    foot.append(h(doc, "p", { class: "pqh-muted pqh-small" }, t.expires));
    out.push(foot);
    return out;
  }

  function paint(): void {
    if (!state || !actions) return;
    paintToggle(state);
    const heading = softBreaks(state.qa?.title || state.qa?.deckTitle || t.questions);
    if (title.textContent !== heading) title.textContent = heading;
    if (!open) return;
    const signature = JSON.stringify([state, confirmEnd, copied]);
    if (signature === painted) return;
    painted = signature;
    // A reorder slides, except right after opening and when the sort was switched.
    motion.before(!fresh && state.sort === paintedSort);
    fresh = false;
    paintedSort = state.sort;
    // Keep focus on "the same" control and the scroll position across the redraw.
    const active = doc.activeElement;
    const key =
      active instanceof HTMLElement && body.contains(active) ? (active.dataset.k ?? null) : null;
    const scroll = body.scrollTop;
    body.replaceChildren(...content(state, actions));
    body.scrollTop = scroll;
    if (key !== null) {
      // The same control, else another control of the same question, else the close button.
      const id = key.includes(":") ? key.slice(key.indexOf(":")) : null;
      const all = [...body.querySelectorAll<HTMLElement>("[data-k]")];
      const target =
        all.find((el) => el.dataset.k === key) ??
        (id === null ? undefined : all.find((el) => el.dataset.k?.endsWith(id))) ??
        close;
      target.focus({ preventScroll: true });
    }
  }

  const commit = (next: HostState, nextActions: HostActions): void => {
    state = next;
    actions = nextActions;
    if (next.phase !== "ready") confirmEnd = false;
    paint();
  };
  // Changes from elsewhere wait while a pointer is pressed on a button of the drawer (the drawer's own redraws, after
  // a click, do not).
  return (next, nextActions) => {
    if (!motion.hold(() => commit(next, nextActions))) commit(next, nextActions);
  };
}
