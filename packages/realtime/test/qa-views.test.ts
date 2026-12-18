// SPDX-License-Identifier: Apache-2.0
// The audience page stays small (60 KB gzip for its JS and CSS) and the question views never write markup.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { AUDIENCE_CSS } from "../dist/index.js";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

/** Every module the entry pulls in through relative static imports. */
function closure(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(join(dist, file), "utf8");
    for (const m of source.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+)";/gms)) {
      visit(m[1] as string);
    }
  };
  visit(entry);
  return [...seen];
}

describe("audience page", () => {
  it("loads under 60 KB gzip (JS and CSS)", () => {
    const files = [
      ...new Set([
        ...closure("qa-audience.js"),
        ...closure("qa-audience-view.js"),
        ...closure("qa-i18n.js"),
      ]),
    ];
    expect(files).toContain("qa-audience-view.js");
    expect(files).toContain("qa-text.js");
    expect(files).toContain("qa-motion.js");
    const js = files.reduce((n, f) => n + gzipSync(readFileSync(join(dist, f))).length, 0);
    const css = gzipSync(AUDIENCE_CSS).length;
    expect(js + css).toBeLessThan(60 * 1024);
  });

  it("styles the server's message page and follows the system theme", () => {
    expect(AUDIENCE_CSS).toContain(".qa-message");
    expect(AUDIENCE_CSS).toContain("prefers-color-scheme:dark");
    expect(AUDIENCE_CSS).toContain("prefers-reduced-motion");
  });

  it("views draw audience text through softBreaks and keep long words inside their boxes", () => {
    for (const file of ["qa-audience-view.js", "qa-host-view.js", "qa-screen-view.js"]) {
      const source = readFileSync(join(dist, file), "utf8");
      expect(source, file).toMatch(/softBreaks\(q\.text\)/);
      expect(source, file).toMatch(/softBreaks\(q\.name\)/);
      expect(source, file).toContain("overflow-wrap:anywhere");
      expect(source, file).toContain("hyphens:manual");
    }
    expect(AUDIENCE_CSS).toContain("grid-template-columns:minmax(0,1fr)");
  });

  it("views never set markup", () => {
    for (const file of [
      "qa-audience-view.js",
      "qa-host-view.js",
      "qa-screen-view.js",
      "qa-motion.js",
      "qa-text.js",
    ]) {
      const source = readFileSync(join(dist, file), "utf8");
      expect(source, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });
});
