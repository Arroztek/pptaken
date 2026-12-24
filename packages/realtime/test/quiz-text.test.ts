// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { QUIZ_LABELS } from "../dist/quiz-i18n.js";
import { countUp, QUIZ_FINAL_DELAY_MS, QUIZ_PODIUM_CUES } from "../dist/quiz-motion.js";
import {
  clockOffset,
  fillQuizText,
  newerPlayerState,
  quizBoardBefore,
  quizMovement,
  quizNextAction,
  quizOrdinal,
  quizPodium,
  quizShares,
  quizTiming,
  quizVerdict,
} from "../dist/quiz-text.js";

const open = { phase: "question", opensAt: 10_000, closesAt: 30_000 };
const standing = (
  name: string,
  rank: number,
  previousRank: number | null,
  score = 0,
  gained = 0,
) => ({
  name,
  rank,
  previousRank,
  score,
  gained,
});

describe("quiz clock", () => {
  it("counts down to the opening, then to the close, then stops", () => {
    expect(quizTiming(open, 6000)).toMatchObject({ moment: "ready", seconds: 4, nextIn: 1000 });
    expect(quizTiming(open, 9999)).toMatchObject({ moment: "ready", seconds: 1, nextIn: 1 });
    expect(quizTiming(open, 10_000)).toMatchObject({ moment: "open", seconds: 20, leftMs: 20_000 });
    expect(quizTiming(open, 29_500)).toMatchObject({ moment: "open", seconds: 1, nextIn: 500 });
    expect(quizTiming(open, 30_000)).toMatchObject({ moment: "over", seconds: 0, nextIn: null });
    expect(quizTiming({ ...open, phase: "reveal" }, 12_000)).toBeNull();
    expect(quizTiming({ ...open, opensAt: null }, 12_000)).toMatchObject({
      moment: "open",
      nextIn: null,
    });
  });

  it("keeps the least delayed clock sample and starts over after a jump", () => {
    expect(clockOffset(null, 1000, 900)).toBe(100);
    expect(clockOffset(100, 2000, 1950)).toBe(100);
    expect(clockOffset(100, 2000, 1880)).toBe(120);
    expect(clockOffset(100, 90_000, 1000)).toBe(89_000);
  });
});

describe("quiz results", () => {
  it("never goes back to an older step nor forgets a sent answer", () => {
    const at = (step: number, choice: number | null) => ({ step, choice }) as never;
    expect(newerPlayerState(at(3, null), at(2, 1))).toEqual({ step: 3, choice: null });
    expect(newerPlayerState(at(3, 2), at(3, null))).toEqual({ step: 3, choice: 2 });
    expect(newerPlayerState(at(3, 2), at(4, null))).toEqual({ step: 4, choice: null });
  });

  it("tells the verdict", () => {
    const result = (correct: boolean, points: number) => ({ correct, correctChoice: 0, points });
    expect(quizVerdict({ choice: null, result: null })).toBeNull();
    expect(quizVerdict({ choice: null, result: result(false, 0) })).toBe("none");
    expect(quizVerdict({ choice: 1, result: result(false, 0) })).toBe("wrong");
    expect(quizVerdict({ choice: 0, result: result(true, 640) })).toBe("right");
    expect(quizVerdict({ choice: 0, result: result(true, 960) })).toBe("fast");
  });

  it("shares, ordinals and movement", () => {
    expect(quizShares([1, 2, 0])).toEqual([33, 67, 0]);
    expect(quizShares([0, 0])).toEqual([0, 0]);
    expect([1, 2, 3, 4, 11, 12, 13, 21, 112].map((n) => quizOrdinal(n, "en"))).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "112th",
    ]);
    expect(quizOrdinal(4, "es-PE")).toBe("4.º");
    expect(quizMovement({ rank: 1, previousRank: 3 })).toBe(2);
    expect(quizMovement({ rank: 1, previousRank: null })).toBeNull();
  });

  it("rebuilds the board as it was, and orders the podium 2-1-3", () => {
    const now = [
      standing("Ana", 1, 3, 1900, 1000),
      standing("Bea", 2, 1, 1000),
      standing("Ciro", 3, 2, 950),
    ];
    expect(quizBoardBefore(now).map((s) => [s.name, s.score])).toEqual([
      ["Bea", 1000],
      ["Ciro", 950],
      ["Ana", 900],
    ]);
    expect(quizPodium(now.slice(0, 2)).map((p) => [p.place, p.player?.name ?? null])).toEqual([
      [2, "Bea"],
      [1, "Ana"],
      [3, null],
    ]);
  });

  it("names what the main button does", () => {
    const at = (phase: string, index = 0) => quizNextAction({ phase, index, total: 2 } as never);
    expect([
      at("lobby", -1),
      at("question"),
      at("reveal"),
      at("scores"),
      at("reveal", 1),
      at("podium", 1),
    ]).toEqual(["start", "close", "scores", "question", "podium", "none"]);
  });
});

describe("quiz texts and motion", () => {
  it("both languages have the same texts with the same gaps, and no punctuation after a name", () => {
    const gaps = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    const { en, es } = QUIZ_LABELS as unknown as Record<string, Record<string, string>>;
    expect(Object.keys(es ?? {}).sort()).toEqual(Object.keys(en ?? {}).sort());
    for (const [key, text] of Object.entries(en ?? {})) {
      expect(gaps(es?.[key] ?? ""), key).toEqual(gaps(text));
      for (const t of [text, es?.[key] ?? ""]) expect(t, key).not.toMatch(/\{name\}\./);
    }
    expect(fillQuizText("{n} of {total} {x}", { n: 1, total: 3 })).toBe("1 of 3 {x}");
  });

  it("the podium goes third, second, first, light, and phones wait for the end", () => {
    const { third, second, first, light, rest } = QUIZ_PODIUM_CUES;
    expect([third, second, first, light, rest]).toEqual(
      [third, second, first, light, rest].sort((a, b) => a - b),
    );
    expect(QUIZ_FINAL_DELAY_MS).toBeGreaterThan(light);
  });

  it("counts up to the exact number, or shows it at once with reduced motion", () => {
    let now = 0;
    const frames: (() => void)[] = [];
    const win = (still: boolean) =>
      ({
        performance: { now: () => now },
        matchMedia: () => ({ matches: still }),
        requestAnimationFrame: (f: () => void) => frames.push(f),
        cancelAnimationFrame: vi.fn(),
      }) as never;
    const seen: number[] = [];
    countUp(win(false), 0, 970, 700, (n) => seen.push(n));
    for (now = 100; frames.length > 0; now += 100) frames.shift()?.();
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(970);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    const once: number[] = [];
    countUp(win(true), 0, 970, 700, (n) => once.push(n));
    expect(once).toEqual([970]);
  });
});
