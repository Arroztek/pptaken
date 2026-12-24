// SPDX-License-Identifier: Apache-2.0
// What a player's phone shows at `/play/<code>` (ADR-028, docs/brand/preview/quiz.html). quiz-audience.ts owns the
// state and calls the function returned by `createQuizAudienceView` on every change; this file only draws.
//
// - One screen at a time. A screen is built when the moment changes (nickname, waiting, get ready, answers, result,
//   place, final place) and updated in place while it lasts, so a tap or the focus never lands on a new node.
// - Every option carries a letter, a shape and a colour. Right and wrong carry an icon and words.
// - Each new screen is announced once in a live region; the countdown is not read out.
// - Light and dark follow the system. System fonts only. Names and questions are untrusted: textContent, softBreaks.

import { h } from "./dom.js";
import { softBreaks } from "./qa-text.js";
import type { QuizAudienceActions, QuizAudienceState, QuizNotice } from "./quiz-audience.js";
import type { QuizLabels } from "./quiz-i18n.js";
import { countUp } from "./quiz-motion.js";
import type { QuizPlayerState } from "./quiz-protocol.js";
import {
  fillQuizText as fill,
  formatQuizNumber,
  QUIZ_SHAPE_PATHS,
  quizLetter,
  quizOrdinal,
  quizShape,
  quizVerdict,
} from "./quiz-text.js";

const NAME_MAX = 20;

/** The players' stylesheet (served as /_rt/quiz.css). Also styles the server's `<main class="qz-message">` page. */
export const QUIZ_CSS = `
:root{color-scheme:light dark;--bg:#FAF7F2;--surface:#FFF;--surface-2:#F3EEE6;--border:#E4DED3;--edge:#767C8C;--text:#16181D;--muted:#565C6B;--accent:#FFB224;--accent-dip:#D98F0B;--on-accent:#16181D;--focus:#5746AF;--ok:#1E7A52;--bad:#C4343A;--warn:#AA500A;--qz-a:#B8325F;--qz-b:#0B6F78;--qz-c:#5746AF;--qz-d:#2B5CC0;--on-qz:#FFF}
@media (prefers-color-scheme:dark){:root{--bg:#0F1115;--surface:#181B22;--surface-2:#20242D;--border:#2A2F3A;--edge:#8B8FA0;--text:#F2EFE9;--muted:#A3A9B8;--focus:#A99BFF;--ok:#3DD68C;--bad:#FF6B70;--warn:#FF9F43;--qz-a:#FF85A8;--qz-b:#45C8D2;--qz-c:#A99BFF;--qz-d:#7EA6FF;--on-qz:#16181D}}
[hidden]{display:none!important}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;background:var(--bg);color:var(--text);font:16px/1.45 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-tap-highlight-color:transparent}
button,input{font:inherit;color:inherit}
h1,h2,p,ul{margin:0;padding:0}
:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
[tabindex="-1"]:focus{outline:none}
.qz-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.qz-message{max-width:32rem;margin:0 auto;padding:22vh 24px 48px;text-align:center}
.qz-message h1{margin:0 0 12px;font-size:1.5rem;line-height:1.25;font-weight:800;letter-spacing:-.02em;text-wrap:balance}
.qz-message p{color:var(--muted);text-wrap:pretty}
.qz-message .qz-button{margin-top:24px}
.qz{display:flex;flex-direction:column;gap:16px;max-width:35rem;min-height:100vh;min-height:100dvh;margin:0 auto;padding:calc(12px + env(safe-area-inset-top)) 16px calc(16px + env(safe-area-inset-bottom))}
.qz-top{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px}
.qz-eyebrow{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.8125rem;font-weight:700;letter-spacing:.04em;color:var(--muted);font-variant-numeric:tabular-nums}
.qz-timer{flex:none;min-width:2.2ch;font-size:1.75rem;font-weight:800;line-height:1;letter-spacing:-.02em;text-align:right;font-variant-numeric:tabular-nums}
.qz-timer[data-low="true"]{color:var(--warn)}
.qz-bar{height:6px;border-radius:6px;background:var(--surface-2);overflow:hidden}
.qz-bar i{display:block;height:100%;border-radius:inherit;background:var(--text);transform-origin:left}
.qz-conn{font-size:.875rem;color:var(--warn)}
.qz-stage{flex:1;display:flex;flex-direction:column;gap:16px;min-width:0}
.qz-stage[data-center="true"]{justify-content:center;text-align:center;padding-bottom:8vh}
.qz-title{font-size:1.875rem;line-height:1.12;font-weight:800;letter-spacing:-.025em;text-wrap:balance}
.qz-q{font-size:1.5rem;line-height:1.18;font-weight:800;letter-spacing:-.02em;text-wrap:balance}
.qz-q[data-long="true"]{font-size:1.1875rem}
.qz-title,.qz-q,.qz-opt__text,.qz-foot b{overflow-wrap:anywhere;hyphens:manual;-webkit-hyphens:manual}
.qz-text{color:var(--muted);text-wrap:pretty}
.qz-form{display:grid;gap:12px;text-align:left}
.qz-form label{font-weight:700}
.qz-form input{width:100%;min-height:60px;padding:0 18px;border:2px solid var(--edge);border-radius:16px;background:var(--surface);font-size:1.25rem;font-weight:600}
.qz-form input[aria-invalid="true"]{border-color:var(--bad)}
.qz-hint{font-size:.875rem;color:var(--muted)}
.qz-button{min-height:60px;padding:0 28px;border:0;border-radius:999px;background:var(--accent);color:var(--on-accent);font-size:1.125rem;font-weight:800;box-shadow:inset 0 -3px 0 var(--accent-dip);cursor:pointer;touch-action:manipulation}
.qz-button[aria-disabled="true"]{opacity:.6;cursor:default}
.qz-notice{display:grid;gap:2px;padding:12px 16px;border-radius:14px;background:var(--surface-2);text-align:left}
.qz-notice b{font-weight:700}
.qz-notice span{color:var(--muted);font-size:.9375rem}
.qz-notice[data-tone="bad"] b{color:var(--bad)}
.qz-count{display:grid;place-items:center;width:7.5rem;height:7.5rem;margin:8px auto 0;border-radius:50%;background:var(--accent);color:var(--on-accent);font-size:4rem;font-weight:800;line-height:1;font-variant-numeric:tabular-nums}
.qz-opts{flex:1;display:grid;grid-auto-rows:minmax(72px,1fr);gap:12px;max-height:34rem;list-style:none}
.qz-opt{--q:var(--qz-a);display:grid;grid-template-columns:56px minmax(0,1fr) auto;align-items:center;gap:14px;width:100%;height:100%;padding:8px 16px 8px 10px;border:2px solid var(--q);border-radius:20px;background:color-mix(in srgb,var(--q) 9%,var(--surface));color:var(--text);text-align:left;font-size:1.125rem;font-weight:650;line-height:1.25}
button.qz-opt{cursor:pointer;touch-action:manipulation}
.qz-opt[data-i="1"]{--q:var(--qz-b)}.qz-opt[data-i="2"]{--q:var(--qz-c)}.qz-opt[data-i="3"]{--q:var(--qz-d)}
.qz-key{position:relative;display:grid;place-items:center;width:56px;height:56px;color:var(--q)}
.qz-key svg{position:absolute;inset:0;width:100%;height:100%}
.qz-key b{position:relative;color:var(--on-qz);font-size:1.125rem;font-weight:800;line-height:1}
.qz-key[data-shape="triangle"] b{top:7px}
.qz-mark{display:inline-flex;align-items:center;gap:6px;font-size:.875rem;font-weight:700}
.qz-mark svg{flex:none;width:22px;height:22px}
.qz-opts[data-locked="true"] .qz-opt{cursor:default}
.qz-opts[data-locked="true"] .qz-opt:not([data-chosen="true"]):not([data-correct="true"]){opacity:.45}
.qz-opt[data-chosen="true"]{background:color-mix(in srgb,var(--q) 22%,var(--surface));box-shadow:0 0 0 2px var(--q)}
.qz-opts[data-closed="true"]{flex:none;grid-auto-rows:auto}
.qz-opts[data-closed="true"] .qz-opt{min-height:64px;grid-template-columns:44px minmax(0,1fr) auto;border-color:var(--border);background:var(--surface);box-shadow:none;font-size:1rem}
.qz-opts[data-closed="true"] .qz-key{width:44px;height:44px}
.qz-opts[data-closed="true"] .qz-opt[data-correct="true"]{border-color:var(--ok)}
.qz-opts[data-closed="true"] .qz-opt[data-correct="true"] .qz-mark{color:var(--ok)}
.qz-opts[data-closed="true"] .qz-opt[data-chosen="true"][data-correct="false"]{border-color:var(--bad)}
.qz-opts[data-closed="true"] .qz-opt[data-chosen="true"][data-correct="false"] .qz-mark{color:var(--bad)}
.qz-result{display:grid;justify-items:center;gap:4px;padding:28px 20px;border-radius:24px;background:var(--surface);border:2px solid var(--border);text-align:center}
.qz-result[data-verdict="right"],.qz-result[data-verdict="fast"]{border-color:var(--ok)}
.qz-result__icon{width:44px;height:44px;color:var(--muted)}
.qz-result[data-verdict="right"] .qz-result__icon,.qz-result[data-verdict="fast"] .qz-result__icon{color:var(--ok)}
.qz-result[data-verdict="wrong"] .qz-result__icon{color:var(--bad)}
.qz-points{font-size:3.25rem;font-weight:800;line-height:1.05;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.qz-place{font-size:6.5rem;font-weight:800;line-height:1;letter-spacing:-.05em;font-variant-numeric:tabular-nums}
.qz-block{display:grid;place-items:center;width:min(56vw,14rem);margin:8px auto 0;padding:28px 0 36px;border-radius:24px 24px 0 0;border-bottom:4px solid var(--edge);background:var(--surface-2);font-size:4.5rem;font-weight:800;line-height:1;letter-spacing:-.04em}
.qz-block[data-place="1"]{background:var(--accent);color:var(--on-accent)}
.qz-move{font-weight:700}
.qz-foot{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding-top:12px;border-top:1px solid var(--border);font-size:.9375rem;color:var(--muted)}
.qz-foot b{color:var(--text);font-variant-numeric:tabular-nums}
.qz-opts[data-keys="true"]{grid-template-columns:1fr 1fr;grid-auto-rows:minmax(128px,1fr)}
.qz-opts[data-keys="true"] .qz-opt{grid-template-columns:minmax(0,1fr);grid-template-rows:1fr auto;justify-items:center;align-items:center;gap:4px;padding:12px 8px;text-align:center}
.qz-opts[data-keys="true"] .qz-key{width:min(24vw,104px);height:min(24vw,104px)}
.qz-opts[data-keys="true"] .qz-key b{font-size:1.75rem}
.qz-opts[data-keys="true"] li:last-child:nth-child(odd){grid-column:1/-1}
.qz-opts[data-keys="true"][data-closed="true"]{grid-auto-rows:auto}
.qz-opts[data-keys="true"][data-closed="true"] .qz-opt{grid-template-columns:minmax(0,1fr);min-height:104px}
.qz-opts[data-keys="true"][data-closed="true"] .qz-key{width:56px;height:56px}
.qz-opts[data-keys="true"][data-closed="true"] .qz-key b{font-size:1.125rem}
@media (prefers-reduced-motion:no-preference){
.qz-stage>*{animation:qz-in .2s cubic-bezier(.2,0,0,1) both}
.qz-bar i{animation:qz-drain linear both}
.qz-count{animation:qz-beat 1s cubic-bezier(.2,0,0,1) infinite}
.qz-button,.qz-opt{transition:transform .12s,opacity .2s,background-color .12s}
.qz-button:active,button.qz-opt:not([aria-disabled="true"]):active{transform:scale(.98)}
}
@media (prefers-reduced-motion:reduce){.qz-bar{visibility:hidden}}
@keyframes qz-in{from{opacity:0;transform:translateY(8px)}}
@keyframes qz-drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@keyframes qz-beat{0%{opacity:.35;transform:scale(.92)}20%,100%{opacity:1;transform:none}}
@media (max-height:560px){.qz{gap:10px}.qz-q{font-size:1.125rem}.qz-opts{grid-template-columns:1fr 1fr;grid-auto-rows:minmax(60px,1fr);gap:8px}.qz-count{width:5rem;height:5rem;font-size:2.75rem}}
`;

export interface QuizAudienceViewOptions {
  doc: Document;
  mount: HTMLElement;
  labels: QuizLabels;
  /** Number format and ordinals. */
  locale: string;
}

const SVG = "http://www.w3.org/2000/svg";
const CHECK = "M10 25l9 9 19-20";
const CROSS = "M13 13l22 22M35 13 13 35";
const DASH = "M12 24h24";

interface Screen {
  nodes: Node[];
  /** Centres the content (waiting, get ready, places). */
  center?: boolean;
  /** Read out once when the screen appears. */
  say: string;
  update?(state: QuizAudienceState): void;
  dispose?(): void;
}

export function createQuizAudienceView(
  options: QuizAudienceViewOptions,
): (state: QuizAudienceState, actions: QuizAudienceActions) => void {
  const { doc, mount, labels: t, locale } = options;
  const win = doc.defaultView as Window;
  const num = (n: number) => formatQuizNumber(n, locale);
  let actions: QuizAudienceActions | null = null;
  let shown = "";
  let screen: Screen | null = null;
  let wasLive = false;

  const svg = (path: string, filled: boolean, cls?: string): SVGSVGElement => {
    const el = doc.createElementNS(SVG, "svg");
    el.setAttribute("viewBox", "0 0 48 48");
    el.setAttribute("aria-hidden", "true");
    if (cls) el.setAttribute("class", cls);
    const p = doc.createElementNS(SVG, "path");
    p.setAttribute("d", path);
    p.setAttribute("fill", filled ? "currentColor" : "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", filled ? "4" : "5");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    el.append(p);
    return el;
  };

  // Skeleton, built once.
  const message = h(doc, "div", { class: "qz-message" });
  const eyebrow = h(doc, "p", { class: "qz-eyebrow" });
  const timer = h(doc, "span", { class: "qz-timer", role: "timer" });
  const top = h(doc, "header", { class: "qz-top" }, eyebrow, timer);
  const drain = h(doc, "i");
  const bar = h(doc, "div", { class: "qz-bar", "aria-hidden": "true" }, drain);
  const conn = h(doc, "p", { class: "qz-conn", role: "status" });
  const stage = h(doc, "section", { class: "qz-stage", tabindex: "-1" });
  const who = h(doc, "b");
  const total = h(doc, "b");
  const foot = h(
    doc,
    "footer",
    { class: "qz-foot" },
    h(doc, "span", {}, `${t.playingAs} `, who),
    h(doc, "span", {}, total, ` ${t.points}`),
  );
  const app = h(doc, "div", { class: "qz" }, top, bar, conn, stage, foot);
  const live = h(doc, "p", { class: "qz-sr", role: "status", "aria-live": "polite" });
  mount.replaceChildren(message, app, live);

  const noticeText = (n: QuizNotice): string =>
    ({
      taken: t.nameTaken,
      invalid: t.nameInvalid,
      full: t.full,
      rate: t.rate,
      late: t.lateTitle,
      error: t.error,
    })[n];

  const notice = (title: string, text = "", bad = false): HTMLElement =>
    h(
      doc,
      "div",
      { class: "qz-notice", "data-tone": bad ? "bad" : undefined },
      h(doc, "b", {}, title),
      text ? h(doc, "span", {}, text) : null,
    );

  const question = (text: string): HTMLElement =>
    h(
      doc,
      "h1",
      { class: "qz-q", id: "qz-q", "data-long": [...text].length > 90 ? "true" : undefined },
      softBreaks(text),
    );

  /** The quiz sends no text to phones (ADR-028): they are a keypad for the room screen. */
  const keysOnly = (p: QuizPlayerState) => p.question?.text === "";

  const optionParts = (text: string, i: number): Node[] => {
    const shape = quizShape(i);
    const spoken = fill(t.option, { letter: quizLetter(i), shape: t[shape] });
    // Without a text after it, the name of the button must not end in the colon that introduces one.
    const name = text === "" ? spoken.replace(/[:\s]+$/, "") : spoken;
    return [
      h(
        doc,
        "span",
        { class: "qz-key", "data-shape": shape, "aria-hidden": "true" },
        svg(QUIZ_SHAPE_PATHS[shape], true),
        h(doc, "b", {}, quizLetter(i)),
      ),
      h(
        doc,
        "span",
        { class: "qz-opt__text" },
        h(doc, "span", { class: "qz-sr" }, name),
        softBreaks(text),
      ),
    ];
  };

  function nameScreen(state: QuizAudienceState): Screen {
    const input = h(doc, "input", {
      id: "qz-name",
      name: "nickname",
      type: "text",
      maxlength: String(NAME_MAX),
      autocomplete: "nickname",
      autocapitalize: "words",
      spellcheck: "false",
      enterkeyhint: "go",
      "aria-describedby": "qz-name-hint qz-name-error",
    });
    const error = h(doc, "p", { class: "qz-hint", id: "qz-name-error", role: "alert" });
    error.style.color = "var(--bad)";
    const button = h(doc, "button", { type: "submit", class: "qz-button" }, t.join);
    const form = h(
      doc,
      "form",
      { class: "qz-form", novalidate: true },
      h(doc, "label", { for: "qz-name" }, t.nameLabel),
      input,
      error,
      button,
      h(doc, "p", { class: "qz-hint", id: "qz-name-hint" }, t.nameHint),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      keepAwake();
      void actions?.join(input.value.trim());
    });
    const title = state.title.trim() || t.quiz;
    return {
      nodes: [h(doc, "h1", { class: "qz-title" }, softBreaks(title)), form],
      say: "",
      update(next) {
        const text = next.notice === null ? "" : noticeText(next.notice);
        if (error.textContent !== text) error.textContent = text;
        input.setAttribute("aria-invalid", String(text !== ""));
        button.setAttribute("aria-disabled", String(next.joining));
        button.textContent = next.joining ? t.joining : t.join;
        if (text !== "" && doc.activeElement === button) input.focus();
      },
    };
  }

  function lobbyScreen(p: QuizPlayerState): Screen {
    const title = fill(t.inTitle, { name: p.name });
    const count = h(doc, "p", { class: "qz-text" });
    return {
      center: true,
      nodes: [
        h(doc, "h1", { class: "qz-title" }, softBreaks(title)),
        h(doc, "p", { class: "qz-text" }, t.inText),
        count,
      ],
      say: `${title} ${t.inText}`,
      update(next) {
        const n = next.player?.playerCount ?? 0;
        count.textContent = n > 1 ? fill(t.inOthers, { count: num(n) }) : t.inAlone;
      },
    };
  }

  function readyScreen(p: QuizPlayerState): Screen {
    const count = h(doc, "p", { class: "qz-count", "aria-hidden": "true" });
    const asked = keysOnly(p) ? t.lookUp : (p.question?.text ?? "");
    return {
      center: true,
      nodes: [h(doc, "p", { class: "qz-text" }, t.ready), question(asked), count],
      say: `${t.ready}. ${asked}`,
      update(next) {
        const seconds = Math.min(3, next.timing?.seconds ?? 0);
        count.textContent = seconds > 0 ? String(seconds) : "";
      },
    };
  }

  function answerScreen(p: QuizPlayerState): Screen {
    const q = p.question;
    const keys = keysOnly(p);
    const list = h(doc, "ul", {
      class: "qz-opts",
      "aria-labelledby": "qz-q",
      "data-keys": keys ? "true" : undefined,
    });
    const buttons = (q?.options ?? []).map((text, i) => {
      const mark = h(doc, "span", { class: "qz-mark" });
      const button = h(
        doc,
        "button",
        { type: "button", class: "qz-opt", "data-i": String(i), "aria-pressed": "false" },
        ...optionParts(text, i),
        mark,
      );
      button.addEventListener("click", () => {
        if (button.getAttribute("aria-disabled") !== "true") void actions?.answer(i);
      });
      list.append(h(doc, "li", {}, button));
      return { button, mark };
    });
    const status = h(doc, "div", { role: "status" });
    let said = "";
    return {
      nodes: [
        keys ? h(doc, "h1", { class: "qz-sr", id: "qz-q" }, t.lookUp) : question(q?.text ?? ""),
        list,
        status,
      ],
      say: "",
      update(next) {
        const choice = next.player?.choice ?? null;
        const picked = choice ?? next.sending;
        const over = next.timing?.moment === "over" || next.notice === "late";
        const locked = picked !== null || over;
        list.dataset.locked = String(locked);
        buttons.forEach(({ button, mark }, i) => {
          const chosen = picked === i;
          button.dataset.chosen = String(chosen);
          button.setAttribute("aria-pressed", String(chosen));
          button.setAttribute("aria-disabled", String(locked));
          const text = !chosen ? "" : choice === null ? t.sending : t.yourAnswer;
          if (mark.textContent !== text) mark.textContent = text;
        });
        const kind =
          choice !== null
            ? "sent"
            : next.notice !== null
              ? next.notice
              : over && next.sending === null
                ? "over"
                : "";
        if (kind === said) return;
        said = kind;
        status.replaceChildren(
          ...(kind === ""
            ? []
            : kind === "sent"
              ? [notice(t.sentTitle, t.sentText)]
              : kind === "over"
                ? [notice(t.overTitle, t.overText)]
                : [notice(noticeText(kind as QuizNotice), "", true)]),
        );
      },
    };
  }

  function resultScreen(p: QuizPlayerState): Screen {
    const verdict = quizVerdict(p) ?? "none";
    const text = {
      fast: t.verdictFast,
      right: t.verdictRight,
      wrong: t.verdictWrong,
      none: t.verdictNone,
    }[verdict];
    const good = verdict === "fast" || verdict === "right";
    const points = p.result?.points ?? 0;
    const value = h(doc, "p", { class: "qz-points", "aria-hidden": "true" }, `+${num(points)}`);
    const list = h(doc, "ul", {
      class: "qz-opts",
      "aria-labelledby": "qz-q",
      "data-locked": "true",
      "data-closed": "true",
      "data-keys": keysOnly(p) ? "true" : undefined,
    });
    (p.question?.options ?? []).forEach((option, i) => {
      const correct = p.result?.correctChoice === i;
      const chosen = p.choice === i;
      const mark = h(doc, "span", { class: "qz-mark" });
      if (correct) mark.append(svg(CHECK, false), t.correct);
      else if (chosen) mark.append(svg(CROSS, false), t.yourAnswer);
      list.append(
        h(
          doc,
          "li",
          {},
          h(
            doc,
            "div",
            {
              class: "qz-opt",
              "data-i": String(i),
              "data-correct": String(correct),
              "data-chosen": String(chosen),
            },
            ...optionParts(option, i),
            mark,
          ),
        ),
      );
    });
    const spoken = fill(t.plusPoints, { points: num(points) });
    const stopCount = good
      ? countUp(win, 0, points, 600, (n) => (value.textContent = `+${num(n)}`))
      : undefined;
    return {
      nodes: [
        h(
          doc,
          "div",
          { class: "qz-result", "data-verdict": verdict },
          svg(good ? CHECK : verdict === "wrong" ? CROSS : DASH, false, "qz-result__icon"),
          h(doc, "h1", { class: "qz-q" }, text),
          good ? value : null,
        ),
        keysOnly(p)
          ? h(doc, "p", { class: "qz-sr", id: "qz-q" }, t.correct)
          : h(doc, "p", { class: "qz-text", id: "qz-q" }, softBreaks(p.question?.text ?? "")),
        list,
      ],
      say: `${text}${good ? ` ${spoken}.` : ""}`,
      ...(stopCount ? { dispose: stopCount } : {}),
    };
  }

  function placeScreen(p: QuizPlayerState, movement: number | null): Screen {
    const place = quizOrdinal(p.rank, locale);
    const of = fill(t.placeOf, { total: num(p.playerCount) });
    const n = Math.abs(movement ?? 0);
    const move =
      movement === null
        ? ""
        : movement === 0
          ? t.same
          : movement > 0
            ? n === 1
              ? t.up1
              : fill(t.up, { n })
            : n === 1
              ? t.down1
              : fill(t.down, { n });
    const arrow = movement === null || movement === 0 ? "" : movement > 0 ? "▲ " : "▼ ";
    return {
      center: true,
      nodes: [
        h(
          doc,
          "h1",
          {},
          h(doc, "span", { class: "qz-text" }, t.placeEyebrow),
          h(doc, "br"),
          h(doc, "span", { class: "qz-place" }, place),
          h(doc, "br"),
          h(doc, "span", { class: "qz-text" }, of),
        ),
        ...(move
          ? [
              h(
                doc,
                "p",
                { class: "qz-move" },
                h(doc, "span", { "aria-hidden": "true" }, arrow),
                move,
              ),
            ]
          : []),
      ],
      say: `${t.placeEyebrow} ${place} ${of}. ${move}`,
    };
  }

  function finalScreen(p: QuizPlayerState, suspense: boolean): Screen {
    if (suspense) {
      return {
        center: true,
        nodes: [
          h(doc, "h1", { class: "qz-title" }, t.finalWait),
          h(doc, "p", { class: "qz-text" }, t.finalWaitText),
        ],
        say: `${t.finalWait}. ${t.finalWaitText}`,
      };
    }
    // The podium is for people who scored: with few players everybody would otherwise stand on it.
    const podium = p.rank <= 3 && p.score > 0;
    const title = fill(podium ? (p.rank === 1 ? t.finalFirst : t.finalPodium) : t.finalRest, {
      name: p.name,
    });
    const place = quizOrdinal(p.rank, locale);
    const of = fill(t.placeOf, { total: num(p.playerCount) });
    return {
      center: true,
      nodes: [
        h(doc, "h1", { class: "qz-title" }, softBreaks(title)),
        h(doc, "p", { class: "qz-text" }, t.finalEyebrow),
        h(
          doc,
          "p",
          podium ? { class: "qz-block", "data-place": String(p.rank) } : { class: "qz-place" },
          podium ? String(p.rank) : place,
        ),
        h(doc, "p", { class: "qz-text" }, of),
        h(doc, "p", { class: "qz-hint" }, t.notSaved),
      ],
      say: `${title} ${t.finalEyebrow}: ${place} ${of}`,
    };
  }

  /** What is on the phone now: a new value builds a new screen. */
  function screenOf(state: QuizAudienceState): { key: string; build(): Screen } {
    const p = state.player;
    if (state.phase === "name") return { key: "name", build: () => nameScreen(state) };
    if (!p) {
      return {
        key: "loading",
        build: () => ({
          center: true,
          nodes: [h(doc, "p", { class: "qz-text" }, t.loading)],
          say: "",
        }),
      };
    }
    const key = `${p.phase}:${p.step}`;
    switch (p.phase) {
      case "lobby":
        return { key, build: () => lobbyScreen(p) };
      case "question":
        return state.timing?.moment === "ready"
          ? { key: `${key}:ready`, build: () => readyScreen(p) }
          : { key: `${key}:open`, build: () => answerScreen(p) };
      case "reveal":
        return { key, build: () => resultScreen(p) };
      case "scores":
        return { key, build: () => placeScreen(p, state.movement) };
      default:
        return {
          key: `${key}:${state.suspense}`,
          build: () => finalScreen(p, state.suspense),
        };
    }
  }

  // The screen of the phone stays on between questions, where the browser can do it (https only).
  let wantsAwake = false;
  let lock: { released: boolean } | null = null;
  function keepAwake(): void {
    wantsAwake = true;
    if (lock && !lock.released) return;
    const wake = (
      win.navigator as { wakeLock?: { request(type: "screen"): Promise<{ released: boolean }> } }
    ).wakeLock;
    wake?.request("screen").then(
      (l) => {
        lock = l;
      },
      () => undefined,
    );
  }
  doc.addEventListener("visibilitychange", () => {
    if (wantsAwake && doc.visibilityState === "visible") keepAwake();
  });

  function paintMessage(state: QuizAudienceState): boolean {
    const texts =
      state.phase === "gone"
        ? [t.goneTitle, t.goneText]
        : state.phase === "busy"
          ? [t.busyTitle, t.busyText]
          : state.phase === "removed"
            ? [t.removedTitle, t.removedText]
            : null;
    message.hidden = texts === null;
    app.hidden = texts !== null;
    if (texts === null) return false;
    if (shown === state.phase) return true;
    shown = state.phase;
    screen?.dispose?.();
    screen = null;
    wantsAwake = false;
    const [title = "", text = ""] = texts;
    message.replaceChildren(h(doc, "h1", {}, title), h(doc, "p", {}, text));
    if (state.phase === "removed") {
      const again = h(doc, "button", { type: "button", class: "qz-button" }, t.joinAgain);
      again.addEventListener("click", () => actions?.again());
      message.append(again);
    }
    live.textContent = `${title}. ${text}`;
    return true;
  }

  return (state, nextActions) => {
    actions = nextActions;
    if (paintMessage(state)) return;
    const p = state.player;

    const title = state.title.trim();
    if (state.phase !== "loading") doc.title = title || t.quiz;
    const asking = p !== null && p.index >= 0 && p.phase !== "podium" && p.phase !== "lobby";
    eyebrow.textContent = asking
      ? fill(t.questionOf, { n: p.index + 1, total: p.total })
      : state.phase === "name" || title === ""
        ? t.quiz
        : title;

    const open = state.timing?.moment === "open" && state.timing.totalMs > 0;
    timer.hidden = !open;
    bar.hidden = !open;
    if (open && state.timing) {
      const { seconds } = state.timing;
      timer.textContent = String(seconds);
      timer.dataset.low = String(seconds <= 5);
      timer.setAttribute("aria-label", fill(t.secondsLeft, { n: seconds }));
    }

    if (state.connection === "live") wasLive = true;
    conn.hidden = !(state.phase === "playing" && wasLive && state.connection === "polling");
    conn.textContent = conn.hidden ? "" : t.reconnecting;

    foot.hidden = p === null;
    if (p) {
      who.textContent = softBreaks(p.name);
      total.textContent = num(p.score);
    }

    const next = screenOf(state);
    if (next.key !== shown) {
      shown = next.key;
      const hadFocus = stage.contains(doc.activeElement) || message.contains(doc.activeElement);
      screen?.dispose?.();
      screen = next.build();
      stage.dataset.center = String(screen.center === true);
      stage.replaceChildren(...screen.nodes);
      if (hadFocus) stage.focus({ preventScroll: true });
      win.scrollTo(0, 0);
      live.textContent = screen.say;
      if (open && state.timing) {
        // The bar runs by itself from where the question is now (it was hidden, so the animation starts here).
        const { totalMs, leftMs } = state.timing;
        drain.style.animationDuration = `${totalMs}ms`;
        drain.style.animationDelay = `${leftMs - totalMs}ms`;
      }
      if (p) keepAwake();
    }
    screen?.update?.(state);
  };
}
