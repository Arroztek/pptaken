// SPDX-License-Identifier: Apache-2.0
// Frames and view shapes of the live quiz on `/ws/quiz` (ADR-028, docs/spec/quiz.md). Shared by the server and the
// browser modules. Every `state` frame replaces the previous one, so there is nothing to resynchronise. Client
// frames keep the 1 KB cap of `/ws`.

export const QUIZ_ROLES = ["audience", "host", "screen"] as const;
export type QuizRole = (typeof QUIZ_ROLES)[number];
export const QUIZ_MAX_SERVER_FRAME = 32 * 1024;

export type QuizPhaseName = "lobby" | "question" | "reveal" | "scores" | "podium";

export interface QuizStandingView {
  rank: number;
  previousRank: number | null;
  name: string;
  score: number;
  gained: number;
}

interface QuizStateBase {
  title: string;
  phase: QuizPhaseName;
  /** Sent back with `next` and with an answer. */
  step: number;
  /** Current question, from 0; -1 in the lobby. */
  index: number;
  total: number;
  /** Server epoch milliseconds, set while a question is open. Before `opensAt` it is "get ready". */
  opensAt: number | null;
  closesAt: number | null;
  playerCount: number;
}

/** Presenter and room screen. */
export interface QuizRoomState extends QuizStateBase {
  code: string;
  joinUrl: string;
  /** Lobby only: the latest names, newest last. */
  names: string[];
  answered: number;
  question: { text: string; options: string[]; seconds: number; correct: number | null } | null;
  distribution: number[] | null;
  /** Scores: the top 5. Podium: the top 10. */
  standings: QuizStandingView[];
  /** Presenter only: who can be removed. */
  roster?: { id: string; name: string }[];
  /** Host only: grows whenever the quiz changes, so the page reads its questions again. */
  version?: number;
}

/** One player's phone. */
export interface QuizPlayerState extends QuizStateBase {
  name: string;
  question: { text: string; options: string[]; seconds: number } | null;
  choice: number | null;
  result: { correct: boolean; correctChoice: number; points: number } | null;
  score: number;
  rank: number;
}

export type QuizServerFrame =
  | { v: 1; type: "welcome" }
  | { v: 1; type: "pong" }
  | { v: 1; type: "ended" }
  | { v: 1; type: "removed" }
  /** `now` is the server clock, to run the countdown without trusting the device clock. */
  | { v: 1; type: "room"; now: number; state: QuizRoomState }
  | { v: 1; type: "player"; now: number; state: QuizPlayerState };

export type QuizClientFrame =
  | { v: 1; type: "auth"; role: QuizRole; credential: string }
  | { v: 1; type: "ping" };

const TYPES: ReadonlySet<string> = new Set([
  "welcome",
  "pong",
  "ended",
  "removed",
  "room",
  "player",
]);

/** The server is ours and same-origin: the browser only checks size, version and a known type. */
export function parseQuizServerFrame(data: unknown): QuizServerFrame | null {
  if (typeof data !== "object" || data === null) return null;
  const f = data as { v?: unknown; type?: unknown };
  return f.v === 1 && typeof f.type === "string" && TYPES.has(f.type)
    ? (data as QuizServerFrame)
    : null;
}

export function decodeQuizFrame(text: string): unknown {
  if (text.length > QUIZ_MAX_SERVER_FRAME) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseQuizClientFrame(data: unknown): QuizClientFrame | null {
  if (typeof data !== "object" || data === null) return null;
  const f = data as Record<string, unknown>;
  if (f.v !== 1) return null;
  const keys = Object.keys(f).length;
  if (f.type === "ping" && keys === 2) return { v: 1, type: "ping" };
  if (
    f.type === "auth" &&
    keys === 4 &&
    (QUIZ_ROLES as readonly unknown[]).includes(f.role) &&
    typeof f.credential === "string" &&
    f.credential.length <= 600
  ) {
    return { v: 1, type: "auth", role: f.role as QuizRole, credential: f.credential };
  }
  return null;
}
