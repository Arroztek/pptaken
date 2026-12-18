// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure helpers of audience questions (ADR-027). The use cases run under the `QaStore` contract in @pptaken/testing.
import { describe, expect, it } from "vitest";
import {
  cleanName,
  cleanQuestionText,
  looksLikeLink,
  newCode,
  QA_CODE_PATTERN,
  sortQuestions,
  textKeyOf,
} from "../src/index.js";

describe("question text", () => {
  it("strips control, bidi and stacked combining characters", () => {
    expect(cleanQuestionText("  Why\n\u202eHono?  ")).toBe("Why Hono?");
    expect([...cleanQuestionText(`Zalgo${"\u0300".repeat(40)}!`)].length).toBeLessThan(12);
  });

  it("keeps emoji joined with a zero-width joiner", () => {
    const family = "\u{1F469}\u200d\u{1F4BB}";
    expect(cleanQuestionText(`Hi ${family}`)).toBe(`Hi ${family}`);
  });

  it("refuses text that is too short, too long or not text", () => {
    for (const bad of ["a", "x".repeat(281), "   ", 42, undefined, "x".repeat(5000)]) {
      expect(() => cleanQuestionText(bad)).toThrow();
    }
    expect(cleanQuestionText("\u{1F600}".repeat(280))).toHaveLength(560);
  });

  it("treats an empty name as anonymous and cuts long ones", () => {
    expect(cleanName("  \u200b ")).toBeNull();
    expect(cleanName(undefined)).toBeNull();
    expect(cleanName("n".repeat(90))).toHaveLength(40);
  });

  it("finds repeats and links", () => {
    expect(textKeyOf("Is it FREE?!")).toBe(textKeyOf("is it free"));
    expect(looksLikeLink("see evil.xyz now")).toBe(true);
    expect(looksLikeLink("we ship v1.2 today. me too")).toBe(false);
  });
});

describe("codes and order", () => {
  it("builds codes without look-alike characters", () => {
    let n = 0;
    const random = () => new Uint8Array([(n = (n + 37) % 256)]);
    for (let i = 0; i < 200; i++) expect(newCode(random)).toMatch(QA_CODE_PATTERN);
  });

  it("puts answered questions last and breaks ties by age", () => {
    const q = (votes: number, createdAt: number, answered = false) => ({
      votes,
      createdAt,
      answered,
    });
    const list = [q(1, 3), q(5, 1, true), q(1, 2), q(2, 4)];
    expect(sortQuestions(list, "top").map((x) => x.createdAt)).toEqual([4, 2, 3, 1]);
    expect(sortQuestions(list, "new").map((x) => x.createdAt)).toEqual([4, 3, 2, 1]);
  });
});
