// SPDX-License-Identifier: Apache-2.0
// Reorder motion for the question lists (ADR-027). When a question gets votes and overtakes others, it jumps to its
// new place in the DOM at once (the DOM order is always the true order); this module then plays a FLIP animation so
// the eye can follow it: the row that rises slides over the ones it passes, lifted for a moment (shadow, a little
// larger, above the others), and they slide down under it. The vote count of a row that moved and changed flashes,
// so the room sees which question received the vote.
//
// - Measures once per animation frame, however many updates arrive in it, and plays on the next frame.
// - A new reorder in the middle of an animation starts from where the rows are drawn now.
// - Only reorders move: the first render, rows that are added or removed, and other layout shifts do not.
// - Many rows moving at once (a whole room voting): no lift, only the slide; rows that stay off screen do not move.
// - `prefers-reduced-motion: reduce`: no movement, only an instant, short outline on the count.
// - While a pointer is pressed on a button of the list, the caller holds its update (`hold`) and runs it right after
//   the pointer is released (after the click), so a row never moves away under a finger in the middle of a tap.
// - No dependencies; only the Web Animations API and element.style (allowed by the strict style-src of the views).

/** How long a row slides. */
export const QA_MOVE_MS = 360;
/** Above this many moving rows, no lift: only the slide. */
export const QA_LIFT_MAX = 12;
/** A pressed pointer never holds updates longer than this. */
const HOLD_MAX_MS = 2000;
const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
const LIFT_SHADOW = "0 14px 28px -10px rgba(0,0,0,.38)";

/** One row as measured: its id, its top edge (px, viewport), its height and its vote count. */
export interface RowBox {
  id: string;
  top: number;
  height: number;
  votes: string | null;
}

/** One row to animate: how far it moved (px, positive = it went up) and whether it passed others. */
export interface RowMove {
  id: string;
  dy: number;
  /** It now comes before rows it came after: it rose in the order. */
  rose: boolean;
  /** Its vote count changed. */
  bumped: boolean;
}

/**
 * What to animate between two measures, or null when the order of the rows present in both did not change (rows
 * added or removed, or the list shifted as a whole, are not a reorder and do not move).
 */
export function planMoves(before: readonly RowBox[], after: readonly RowBox[]): RowMove[] | null {
  const was = new Map(before.map((b, i) => [b.id, { box: b, index: i }]));
  const common = after.filter((a) => was.has(a.id));
  const kept = new Set(common.map((c) => c.id));
  const beforeOrder = before.filter((b) => kept.has(b.id)).map((b) => b.id);
  if (common.every((c, i) => c.id === beforeOrder[i])) return null;
  const rankBefore = new Map(beforeOrder.map((id, i) => [id, i]));
  const moves: RowMove[] = [];
  common.forEach((now, rank) => {
    const old = was.get(now.id);
    if (!old) return;
    const dy = old.box.top - now.top;
    const bumped = old.box.votes !== now.votes;
    const rose = rank < (rankBefore.get(now.id) ?? rank);
    if (Math.abs(dy) < 1 && !bumped) return;
    moves.push({ id: now.id, dy: Math.abs(dy) < 1 ? 0 : dy, rose, bumped });
  });
  return moves;
}

export interface ReorderMotionOptions {
  doc: Document;
  /** The element that holds the rows (it may change between renders, as in a Svelte page). */
  list: () => Element | null;
  /** Selector of a row; each row carries `data-id` and `data-votes`. */
  row: string;
  /** Selector, inside a row, of the vote count to flash. Default: the row. */
  mark?: string;
  /** The flash colour: a colour, or a custom property name (`--accent`) read from the row. */
  color?: string;
}

export interface ReorderMotion {
  /**
   * Call right before the list's DOM changes. `animate: false` makes the change instant (switching the sort, say).
   * Measures once per frame and plays on the next one.
   */
  before(animate?: boolean): void;
  /** While a pointer is pressed on a button of the list: keeps `run` (the latest wins) for the release, returns true. */
  hold(run: () => void): boolean;
  stop(): void;
}

interface Measured extends RowBox {
  el: HTMLElement;
}

export function createReorderMotion(options: ReorderMotionOptions): ReorderMotion {
  const { doc } = options;
  const win = doc.defaultView;
  /** Positions taken this frame, before the first change. */
  let first: Map<string, Measured> | null = null;
  let quiet = false;
  let frame = 0;
  /** Running slides and the clean-up of each (restores the row's own style). */
  const running = new Map<Animation, () => void>();
  let pressed = false;
  let pending: (() => void) | null = null;
  let holdTimer: number | undefined;

  const measure = (): Measured[] => {
    const list = options.list();
    if (!list) return [];
    const out: Measured[] = [];
    for (const el of list.querySelectorAll<HTMLElement>(options.row)) {
      const id = el.dataset.id;
      if (!id) continue;
      const r = el.getBoundingClientRect();
      out.push({ id, top: r.top, height: r.height, votes: el.dataset.votes ?? null, el });
    }
    return out;
  };

  const stillMotion = (): boolean =>
    win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  const colorOf = (el: Element): string => {
    const c = options.color ?? "#FFB224";
    if (!c.startsWith("--") || !win) return c;
    return win.getComputedStyle(el).getPropertyValue(c).trim() || "#FFB224";
  };

  function flash(row: HTMLElement, still: boolean): void {
    const target = (options.mark ? row.querySelector<HTMLElement>(options.mark) : null) ?? row;
    if (typeof target.animate !== "function") return;
    const ring = {
      outlineStyle: "solid",
      outlineWidth: "2px",
      outlineOffset: "2px",
      outlineColor: colorOf(row),
    };
    if (still) {
      // Instant on, instant off: no movement.
      target.animate([ring, ring], { duration: 700 });
      return;
    }
    target.animate(
      [
        { ...ring, outlineColor: "transparent", transform: "scale(1)" },
        { ...ring, transform: "scale(1.18)", offset: 0.3 },
        { ...ring, transform: "scale(1)", offset: 0.6 },
        { ...ring, outlineColor: "transparent", transform: "scale(1)" },
      ],
      { duration: 900, easing: "ease-out" },
    );
  }

  function slide(el: HTMLElement, dy: number, lift: boolean): void {
    if (typeof el.animate !== "function" || !win) return;
    let frames: Keyframe[];
    let restore = (): void => {};
    if (lift) {
      const base = win.getComputedStyle(el).boxShadow;
      const own = base && base !== "none" ? base : "";
      const raised = own ? `${own}, ${LIFT_SHADOW}` : LIFT_SHADOW;
      const rest = own || "none";
      frames = [
        { transform: `translateY(${dy}px) scale(1)`, boxShadow: rest },
        { transform: `translateY(${dy * 0.5}px) scale(1.025)`, boxShadow: raised, offset: 0.45 },
        { transform: "translateY(0) scale(1)", boxShadow: rest },
      ];
      // Above the rows it passes (later rows paint over earlier ones otherwise).
      const { position, zIndex } = el.style;
      if (win.getComputedStyle(el).position === "static") el.style.position = "relative";
      el.style.zIndex = "3";
      restore = () => {
        el.style.position = position;
        el.style.zIndex = zIndex;
      };
    } else {
      frames = [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }];
    }
    const animation = el.animate(frames, { duration: QA_MOVE_MS, easing: EASE_OUT });
    let done = false;
    const end = (): void => {
      if (done) return;
      done = true;
      running.delete(animation);
      restore();
    };
    running.set(animation, end);
    animation.addEventListener("finish", end);
    animation.addEventListener("cancel", end);
  }

  function play(): void {
    frame = 0;
    const was = first;
    const skip = quiet;
    first = null;
    quiet = false;
    if (!was || skip || !win) return;
    const now = measure();
    const moves = planMoves([...was.values()], now);
    if (!moves || moves.length === 0) return;
    const byId = new Map(now.map((m) => [m.id, m]));
    const still = stillMotion();
    const sliding = moves.filter((m) => m.dy !== 0);
    const lift = sliding.length <= QA_LIFT_MAX;
    const height = win.innerHeight;
    for (const m of moves) {
      const row = byId.get(m.id);
      const old = was.get(m.id);
      if (!row || !old) continue;
      if (m.bumped && m.dy !== 0) flash(row.el, still);
      if (still || m.dy === 0) continue;
      // Off screen before and after: nobody sees it move.
      const above = (top: number) => top + row.height < 0;
      const below = (top: number) => top > height;
      if ((above(old.top) && above(row.top)) || (below(old.top) && below(row.top))) continue;
      slide(row.el, m.dy, lift && m.rose && m.dy > 0);
    }
  }

  const release = (): void => {
    pressed = false;
    if (win) win.clearTimeout(holdTimer);
    const run = pending;
    pending = null;
    run?.();
  };

  const onDown = (event: Event): void => {
    const target = event.target as Element | null;
    const control = target?.closest?.("button, a[href], input, select, label");
    const list = options.list();
    if (!control || !list || !list.contains(control)) return;
    pressed = true;
    if (!win) return;
    win.clearTimeout(holdTimer);
    holdTimer = win.setTimeout(release, HOLD_MAX_MS);
  };
  // After the release, once the click has run.
  const onUp = (): void => {
    if (pressed && win) win.setTimeout(release, 0);
  };
  doc.addEventListener("pointerdown", onDown, true);
  win?.addEventListener("pointerup", onUp, true);
  win?.addEventListener("pointercancel", onUp, true);

  return {
    before(animate = true) {
      if (!animate) quiet = true;
      if (first || !win || typeof win.requestAnimationFrame !== "function") return;
      // Where the rows are drawn now (mid-animation included), then stop what is running.
      first = new Map(measure().map((m) => [m.id, m]));
      for (const [animation, end] of [...running]) {
        animation.cancel();
        end();
      }
      frame = win.requestAnimationFrame(play);
    },
    hold(run) {
      if (!pressed) return false;
      pending = run;
      return true;
    },
    stop() {
      doc.removeEventListener("pointerdown", onDown, true);
      win?.removeEventListener("pointerup", onUp, true);
      win?.removeEventListener("pointercancel", onUp, true);
      if (win) {
        win.cancelAnimationFrame(frame);
        win.clearTimeout(holdTimer);
      }
      for (const [animation, end] of [...running]) {
        animation.cancel();
        end();
      }
      first = null;
      pending = null;
      pressed = false;
    },
  };
}
