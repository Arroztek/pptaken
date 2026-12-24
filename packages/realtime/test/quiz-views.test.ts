// SPDX-License-Identifier: Apache-2.0
// The player's page stays small (60 KB gzip for its JS and CSS), themed, and never writes markup.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BROWSER_FILES, QUIZ_CSS } from "../dist/index.js";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const read = (file: string) => readFileSync(join(dist, file), "utf8");

function closure(entries: string[]): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of read(file).matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+)";/gms)) {
      visit(m[1] as string);
    }
  };
  entries.forEach(visit);
  return [...seen];
}

describe("quiz player page", () => {
  const files = closure(["quiz-audience.js", "quiz-audience-view.js", "quiz-i18n.js"]);

  it("loads under 60 KB gzip, only with files the server hands out", () => {
    expect(files).toContain("quiz-text.js");
    for (const file of files) expect(BROWSER_FILES, file).toContain(file);
    const js = files.reduce((n, f) => n + gzipSync(read(f)).length, 0);
    expect(js + gzipSync(QUIZ_CSS).length).toBeLessThan(60 * 1024);
  });

  it("styles the server's message page, follows the theme and reduced motion, and wraps long words", () => {
    for (const part of [
      ".qz-message",
      "prefers-color-scheme:dark",
      "prefers-reduced-motion",
      "overflow-wrap:anywhere",
      "hyphens:manual",
    ]) {
      expect(QUIZ_CSS).toContain(part);
    }
  });

  it("never sets markup, and draws names and questions through softBreaks", () => {
    for (const file of files.filter((f) => f.startsWith("quiz-"))) {
      expect(read(file), file).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
      );
    }
    expect(read("quiz-audience-view.js")).toContain("softBreaks(");
  });
});
