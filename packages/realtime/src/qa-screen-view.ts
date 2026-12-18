// SPDX-License-Identifier: Apache-2.0
// What the room sees (ADR-027): an overlay on the projector, on top of the slides (player page) or on the panel's
// screen page (`/questions/<id>/screen`, for people presenting with another tool). qa-screen.ts owns the state and
// calls the function returned by `createScreenView`; `null` removes the overlay.
//
// - "code": a join card docked on the right (big QR, short link, code), so most of the slide stays visible.
// - "question": one question in a band at the bottom, with its author and votes, plus a small QR to keep joining.
// - Sized in viewport units to be read from the back of a room. Never focusable, never clickable
//   (pointer-events: none), so the clicker and the keyboard keep driving the slides.
// - Styles are set through the CSSOM (element.style), which the panel's strict style-src allows.
// - Audience text is drawn through `softBreaks`: a very long word breaks with a hyphen instead of leaving the band.

import { h } from "./dom.js";
import { qrSvg } from "./panel.js";
import type { QaLabels } from "./qa-i18n.js";
import type { QaScreenState } from "./qa-protocol.js";
import { softBreaks } from "./qa-text.js";

export interface ScreenViewOptions {
  doc: Document;
  /** Where the overlay goes (the player's body, or a page element). It is fixed to the viewport. */
  mount: HTMLElement;
  labels: QaLabels;
  /** QR encoder: the module matrix of `text`, quiet zone included. */
  qr: (text: string) => boolean[][];
}

const FONT = "Inter,system-ui,-apple-system,'Segoe UI',sans-serif";
const MONO = "'JetBrains Mono',ui-monospace,'Cascadia Code',Menlo,Consolas,monospace";
const INK = "#16181D";
const PAPER = "#F2EFE9";
const MUTED = "#A3A9B8";
const ACCENT = "#FFB224";

const ROOT_CSS =
  "position:fixed;inset:0;z-index:15;pointer-events:none;user-select:none;overflow:hidden;" +
  `font-family:${FONT};color:${PAPER};-webkit-font-smoothing:antialiased`;
const CARD_CSS =
  "position:absolute;right:3vmin;top:50%;transform:translateY(-50%);box-sizing:border-box;" +
  `width:min(44vmin,46vw);max-height:94vh;padding:3vmin;border-radius:2vmin;background:${INK};` +
  "box-shadow:0 2vmin 6vmin rgba(0,0,0,.55);display:flex;flex-direction:column;align-items:center;gap:1.6vmin;text-align:center";
const BAND_CSS =
  "position:absolute;left:3vmin;right:3vmin;bottom:3vmin;box-sizing:border-box;display:flex;align-items:center;gap:4vmin;" +
  "padding:3.2vmin 4vmin;border-radius:2vmin;background:rgba(22,24,29,.95);box-shadow:0 2vmin 6vmin rgba(0,0,0,.55)";

/** Long words break (with a hyphen where softBreaks put one) and never widen their box. */
const WRAP_CSS =
  "min-width:0;overflow-wrap:anywhere;word-break:normal;hyphens:manual;-webkit-hyphens:manual";

const shortUrl = (url: string): string => url.replace(/^https?:\/\//, "");

/** The short link with line breaks allowed only after a slash, so the code never splits. */
function urlNodes(doc: Document, url: string): (Node | string)[] {
  return shortUrl(url)
    .split(/(?<=\/)/)
    .flatMap((part, i) => (i === 0 ? [part] : [doc.createElement("wbr"), part]));
}

export function createScreenView(
  options: ScreenViewOptions,
): (state: QaScreenState | null) => void {
  const { doc, mount, labels: t } = options;
  const win = doc.defaultView;
  const still = win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
  let root: HTMLDivElement | null = null;
  let shown = "";

  const styled = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    css: string,
    ...children: (Node | string | null)[]
  ): HTMLElementTagNameMap[K] => {
    const el = h(doc, tag, {}, ...children);
    el.style.cssText = css;
    return el;
  };

  const qrBox = (url: string, size: string): HTMLElement | null => {
    let matrix: boolean[][];
    try {
      matrix = options.qr(url);
    } catch {
      return null;
    }
    const svg = qrSvg(doc, matrix, t.scan);
    svg.style.cssText = "display:block;width:100%;height:100%;border-radius:0";
    return styled(
      "div",
      `box-sizing:border-box;width:${size};height:${size};flex:none;padding:0;background:#fff;border-radius:1.2vmin;overflow:hidden`,
      svg,
    );
  };

  const codeCard = (state: QaScreenState): HTMLElement =>
    styled(
      "div",
      CARD_CSS,
      styled(
        "p",
        "margin:0;font-size:3.4vmin;font-weight:700;line-height:1.2;text-wrap:balance",
        t.scan,
      ),
      qrBox(state.joinUrl, "min(36vmin,38vw)"),
      styled(
        "p",
        // Breaks after a slash first; anywhere only if one part alone is wider than the card.
        `margin:0;max-width:100%;font:600 2.8vmin/1.25 ${MONO};color:${PAPER};overflow-wrap:anywhere;word-break:normal`,
        ...urlNodes(doc, state.joinUrl),
      ),
      styled(
        "p",
        `margin:0;font:800 8vmin/1 ${MONO};letter-spacing:.14em;margin-right:-.14em;color:${ACCENT}`,
        state.code.toUpperCase(),
      ),
    );

  const questionBand = (state: QaScreenState): HTMLElement | null => {
    const q = state.question;
    if (!q) return null;
    const chars = [...q.text].length;
    const size = chars > 200 ? 4 : chars > 120 ? 4.8 : 5.6;
    const votes = q.votes === 1 ? t.oneVote : t.votes.replace("{count}", String(q.votes));
    const text = styled(
      "p",
      `margin:0;font-size:${size}vmin;line-height:1.25;font-weight:650;${WRAP_CSS};text-wrap:pretty;` +
        "display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden",
      softBreaks(q.text),
    );
    const meta = styled(
      "p",
      `margin:1.6vmin 0 0;display:flex;flex-wrap:wrap;align-items:baseline;gap:1vmin 3vmin;font-size:2.8vmin;color:${MUTED};${WRAP_CSS}`,
      styled(
        "span",
        WRAP_CSS,
        q.name ? t.askedBy.replace("{name}", softBreaks(q.name)) : t.anonymous,
      ),
      styled(
        "span",
        `color:${ACCENT};font-weight:800;font-variant-numeric:tabular-nums`,
        `▲ ${votes}`,
      ),
    );
    const join = styled(
      "div",
      "flex:none;display:flex;flex-direction:column;align-items:center;gap:1vmin",
      qrBox(state.joinUrl, "16vmin"),
      styled(
        "span",
        `font:700 3vmin/1 ${MONO};letter-spacing:.12em;color:${ACCENT}`,
        state.code.toUpperCase(),
      ),
    );
    return styled("div", BAND_CSS, styled("div", "flex:1;min-width:0", text, meta), join);
  };

  const remove = (): void => {
    const old = root;
    root = null;
    if (!old) return;
    if (still) {
      old.remove();
      return;
    }
    old.style.opacity = "0";
    win?.setTimeout(() => old.remove(), 200);
  };

  return (state) => {
    // Only what is drawn: the same state may arrive from the socket and from a request, with other extra fields.
    const key =
      state === null || state.show === "none"
        ? ""
        : JSON.stringify([state.show, state.code, state.joinUrl, state.question]);
    if (key === shown) return;
    shown = key;
    remove();
    if (state === null || key === "") return;
    const content = state.show === "question" ? questionBand(state) : codeCard(state);
    if (!content) return;
    const next = h(
      doc,
      "div",
      { "data-pptaken-qa-screen": state.show, "aria-live": "polite" },
      content,
    );
    next.style.cssText = ROOT_CSS + (still ? "" : ";opacity:0;transition:opacity .2s ease-out");
    mount.append(next);
    root = next;
    if (!still)
      win?.requestAnimationFrame(() => win.requestAnimationFrame(() => (next.style.opacity = "1")));
  };
}
