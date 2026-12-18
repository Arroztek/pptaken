// SPDX-License-Identifier: AGPL-3.0-or-later
// Audience questions (ADR-027): listing and opening pages. A single page is kept live by `startHost`
// (@pptaken/realtime/qa-host), which the presenter window uses too.
import type { QaSessionView } from "@pptaken/realtime/qa-host";

export type { QaSessionView };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "X-PPTaken-CSRF": "1",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`questions ${res.status}`);
  return (await res.json()) as T;
}

/** Open pages; with `deckId`, only that presentation's. */
export const listQuestions = async (deckId?: string): Promise<QaSessionView[]> =>
  (
    await request<{ sessions: QaSessionView[] }>(
      "GET",
      `/api/v1/questions${deckId ? `?deck=${encodeURIComponent(deckId)}` : ""}`,
    )
  ).sessions;

type QrModule = {
  encodeQR(text: string, output: "raw", options: { ecc: string; border: number }): boolean[][];
};
const QR_MODULE = "/_rt/qr.js";
let qrModule: Promise<QrModule> | null = null;

/** The server's QR encoder (/_rt/qr.js, loaded once at runtime): text to module matrix, quiet zone included. */
export function loadQr(): Promise<(text: string) => boolean[][]> {
  qrModule ??= import(/* @vite-ignore */ QR_MODULE) as Promise<QrModule>;
  qrModule.catch(() => {
    qrModule = null;
  });
  return qrModule.then(
    (m) => (text: string) => m.encodeQR(text, "raw", { ecc: "medium", border: 4 }),
  );
}

/** One SVG path for a QR matrix (drawn node by node, no markup strings). */
export function qrPath(matrix: boolean[][]): { size: number; d: string } {
  let d = "";
  matrix.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    });
  });
  return { size: matrix.length, d };
}

/** The join address without its scheme, to read aloud or type. */
export const shortUrl = (url: string): string => url.replace(/^https?:\/\//, "");

/** Opens a page (or returns the open one of that presentation). */
export const openQuestions = async (input: {
  deckId?: string;
  title?: string;
}): Promise<QaSessionView> =>
  (await request<{ qa: QaSessionView }>("POST", "/api/v1/questions", input)).qa;
