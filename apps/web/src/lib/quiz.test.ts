// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  completeQuestions,
  draftOf,
  gapOf,
  isBlank,
  moveItem,
  newDraft,
  pastedOptions,
} from "./quiz";

const draft = (patch: Partial<ReturnType<typeof newDraft>>) => ({ ...newDraft(), ...patch });

describe("quiz drafts", () => {
  it("says what is missing, field by field", () => {
    expect(isBlank(newDraft())).toBe(true);
    expect(gapOf(newDraft())).toBe("text");
    expect(gapOf(draft({ text: "Q", options: ["a", " ", "", ""] }))).toBe("options");
    expect(gapOf(draft({ text: "Q", options: ["a", "b", "", ""] }))).toBe("correct");
    // Marked, but that row is empty.
    expect(gapOf(draft({ text: "Q", options: ["a", "b", "", ""], correct: 2 }))).toBe("correct");
    expect(gapOf(draft({ text: "Q", options: ["a", "b", "", ""], correct: 1 }))).toBeNull();
  });

  it("drops empty rows and keeps the right answer on its text", () => {
    const list = [
      draft({ text: " Q ", options: ["", "a", "", " b "], correct: 3, seconds: 30 }),
      draft({ text: "unfinished" }),
      newDraft(),
    ];
    expect(completeQuestions(list)).toEqual([
      { text: "Q", options: ["a", "b"], correct: 1, seconds: 30 },
    ]);
  });

  it("round-trips a saved question", () => {
    const q = { text: "Q", options: ["a", "b", "c"], correct: 2, seconds: 60 };
    expect(draftOf(q).options).toHaveLength(4);
    expect(completeQuestions([draftOf(q)])).toEqual([q]);
  });
});

describe("editor helpers", () => {
  it("moves an item and ignores moves out of the list", () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
  });

  it("splits a pasted list into options, without its marks", () => {
    expect(pastedOptions("Paris")).toBeNull();
    expect(pastedOptions("A) Paris\r\nB) Lima\n\n- 3.5 km\n4. Rome")).toEqual([
      "Paris",
      "Lima",
      "3.5 km",
      "Rome",
    ]);
  });
});
