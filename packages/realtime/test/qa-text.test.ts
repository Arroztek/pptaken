// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { QA_WORD_CHUNK, softBreaks } from "../src/qa-text.js";

const SHY = "\u00ad";

describe("softBreaks", () => {
  it("leaves normal text alone", () => {
    expect(softBreaks("Will the slides be shared?")).toBe("Will the slides be shared?");
    expect(softBreaks("presentation")).toBe("presentation");
  });

  it("breaks a long word into chunks and keeps every letter", () => {
    const word = "a".repeat(40);
    const out = softBreaks(`hi ${word} there`);
    expect(out.replaceAll(SHY, "")).toBe(`hi ${word} there`);
    for (const part of out.split(" ")[1]?.split(SHY) ?? []) {
      expect(part.length).toBeGreaterThanOrEqual(3);
      expect(part.length).toBeLessThanOrEqual(QA_WORD_CHUNK + 2);
    }
  });

  it("does not split emoji or accents in two", () => {
    const word = "😀".repeat(30);
    const out = softBreaks(word);
    expect(out.replaceAll(SHY, "")).toBe(word);
    for (const part of out.split(SHY)) expect(Array.from(part).every((c) => c === "😀")).toBe(true);
  });

  it("adds nothing to a word of up to chunk + 2 letters", () => {
    const word = "b".repeat(QA_WORD_CHUNK + 2);
    expect(softBreaks(word)).toBe(word);
    expect(softBreaks("b".repeat(QA_WORD_CHUNK + 3))).toContain(SHY);
  });
});
