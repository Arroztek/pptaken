// SPDX-License-Identifier: Apache-2.0
// The reorder motion of the question lists: what moves, and a pressed pointer holding the update. A small fake
// window and rows stand in for the DOM (the package has no DOM library); the real thing runs in
// apps/server/browser/questions-e2e.mjs.
import { describe, expect, it, vi } from "vitest";
import { createReorderMotion, planMoves, QA_LIFT_MAX, type RowBox } from "../src/qa-motion.js";

const box = (id: string, top: number, votes = "0"): RowBox => ({ id, top, height: 50, votes });

describe("planMoves", () => {
  it("ignores the first render, added rows and a shift of the whole list", () => {
    expect(planMoves([], [box("a", 0), box("b", 60)])).toBeNull();
    expect(planMoves([box("a", 0)], [box("a", 0), box("b", 60)])).toBeNull();
    expect(planMoves([box("a", 0), box("b", 60)], [box("a", 40), box("b", 100)])).toBeNull();
    expect(planMoves([box("a", 0), box("b", 60)], [box("b", 0)])).toBeNull();
  });

  it("slides the rising row up and the passed row down, and marks the vote", () => {
    const moves = planMoves(
      [box("a", 0, "0"), box("b", 60, "0")],
      [box("b", 0, "1"), box("a", 60, "0")],
    );
    expect(moves).toEqual([
      { id: "b", dy: 60, rose: true, bumped: true },
      { id: "a", dy: -60, rose: false, bumped: false },
    ]);
  });

  it("is a reorder even when a new row comes in at the same time", () => {
    const moves = planMoves(
      [box("a", 0), box("b", 60)],
      [box("n", 0), box("b", 60, "1"), box("a", 120)],
    );
    expect(moves?.map((m) => m.id)).toEqual(["b", "a"]);
  });
});

/** A fake window and document with rows that record their animations. */
function fakeDom(reduced = false) {
  const frames: FrameRequestCallback[] = [];
  const win = Object.assign(new EventTarget(), {
    innerHeight: 800,
    setTimeout: (f: () => void, ms?: number) => setTimeout(f, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    requestAnimationFrame: (f: FrameRequestCallback) => frames.push(f),
    cancelAnimationFrame: () => undefined,
    matchMedia: () => ({ matches: reduced }),
    getComputedStyle: () => ({
      boxShadow: "none",
      position: "static",
      getPropertyValue: () => "#FFB224",
    }),
  });
  const doc = Object.assign(new EventTarget(), { defaultView: win }) as unknown as Document;
  interface FakeRow {
    dataset: Record<string, string>;
    style: Record<string, string>;
    top: number;
    animations: Keyframe[][];
    getBoundingClientRect(): { top: number; height: number };
    animate(frames: Keyframe[]): Animation;
    querySelector(): null;
  }
  const row = (id: string, top: number, votes = 0): FakeRow => ({
    dataset: { id, votes: String(votes) },
    style: { position: "", zIndex: "" },
    top,
    animations: [],
    getBoundingClientRect() {
      return { top: this.top, height: 50 };
    },
    animate(keyframes: Keyframe[]) {
      this.animations.push(keyframes);
      return Object.assign(new EventTarget(), { cancel: vi.fn() }) as unknown as Animation;
    },
    querySelector: () => null,
  });
  let rows: FakeRow[] = [];
  const button = { closest: () => button };
  const outside = { closest: () => outside };
  const list = {
    contains: (n: unknown) => n === button,
    querySelectorAll: () => rows,
  };
  const press = (target: unknown, type = "pointerdown") => {
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: target });
    (type === "pointerdown" ? doc : (win as EventTarget)).dispatchEvent(event);
  };
  const flush = () => {
    for (const f of frames.splice(0)) f(0);
  };
  return {
    doc,
    list,
    button,
    outside,
    press,
    flush,
    row,
    setRows: (next: FakeRow[]) => (rows = next),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("createReorderMotion", () => {
  it("slides a reorder once per frame, lifts the rising row and flashes its count", () => {
    const dom = fakeDom();
    const motion = createReorderMotion({ doc: dom.doc, list: () => dom.list as never, row: "li" });
    const a = dom.row("a", 0);
    const b = dom.row("b", 60);
    dom.setRows([a, b]);
    motion.before();
    motion.before(); // a second update in the same frame measures nothing new
    b.top = 0;
    b.dataset.votes = "1";
    a.top = 60;
    dom.setRows([b, a]);
    dom.flush();
    // b: the flash and the lifted slide; a: the plain slide down.
    expect(b.animations).toHaveLength(2);
    expect(JSON.stringify(b.animations[1])).toContain("translateY(60px)");
    expect(JSON.stringify(b.animations[1])).toContain("scale(1.025)");
    expect(b.style.zIndex).toBe("3");
    expect(a.animations).toEqual([
      [{ transform: "translateY(-60px)" }, { transform: "translateY(0)" }],
    ]);
    motion.stop();
    expect(b.style.zIndex).toBe("");
  });

  it("does not move anything when the sort was switched, or on the first render", () => {
    const dom = fakeDom();
    const motion = createReorderMotion({ doc: dom.doc, list: () => dom.list as never, row: "li" });
    motion.before();
    const a = dom.row("a", 0);
    const b = dom.row("b", 60);
    dom.setRows([a, b]);
    dom.flush();
    motion.before(false);
    a.top = 60;
    b.top = 0;
    dom.setRows([b, a]);
    dom.flush();
    expect(a.animations).toEqual([]);
    expect(b.animations).toEqual([]);
  });

  it("does not lift rows when many move at once", () => {
    const dom = fakeDom();
    const motion = createReorderMotion({ doc: dom.doc, list: () => dom.list as never, row: "li" });
    const rows = Array.from({ length: QA_LIFT_MAX + 4 }, (_, i) => dom.row(`r${i}`, i * 60));
    dom.setRows(rows);
    motion.before();
    const reversed = [...rows].reverse();
    reversed.forEach((r, i) => (r.top = i * 60));
    dom.setRows(reversed);
    dom.flush();
    const moved = rows.filter((r) => r.animations.length > 0);
    expect(moved.length).toBeGreaterThan(QA_LIFT_MAX);
    expect(JSON.stringify(moved.map((r) => r.animations))).not.toContain("scale");
  });

  it("only flashes, without movement, when reduced motion is asked", () => {
    const dom = fakeDom(true);
    const motion = createReorderMotion({ doc: dom.doc, list: () => dom.list as never, row: "li" });
    const a = dom.row("a", 0);
    const b = dom.row("b", 60);
    dom.setRows([a, b]);
    motion.before();
    b.top = 0;
    b.dataset.votes = "1";
    a.top = 60;
    dom.setRows([b, a]);
    dom.flush();
    expect(a.animations).toEqual([]);
    expect(b.animations).toHaveLength(1);
    expect(JSON.stringify(b.animations[0])).not.toContain("transform");
  });

  it("holds an update while a pointer is pressed on a button of the list, then runs the latest", async () => {
    const dom = fakeDom();
    const motion = createReorderMotion({ doc: dom.doc, list: () => dom.list as never, row: "li" });
    const run = vi.fn();
    expect(motion.hold(run)).toBe(false);

    dom.press(dom.outside);
    expect(motion.hold(run)).toBe(false);

    dom.press(dom.button);
    const first = vi.fn();
    expect(motion.hold(first)).toBe(true);
    expect(motion.hold(run)).toBe(true);
    await tick();
    expect(run).not.toHaveBeenCalled();

    dom.press(null, "pointerup");
    expect(run).not.toHaveBeenCalled(); // after the click, not before
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(motion.hold(run)).toBe(false);
    motion.stop();
  });
});
