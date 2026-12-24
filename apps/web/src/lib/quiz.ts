// SPDX-License-Identifier: AGPL-3.0-or-later
// Live quizzes (ADR-028): listing and opening them, and the question editor's pure logic. One quiz is kept live by
// `startQuizHost` (@pptaken/realtime/quiz-host).
import type { QuizInfo, QuizQuestionInput } from "@pptaken/realtime/quiz-host";

export type { QuizInfo, QuizQuestionInput };

export const QUIZ_MAX_QUESTIONS = 30;
export const QUIZ_TEXT_MAX = 200;
export const QUIZ_OPTION_MAX = 80;
export const QUIZ_SECONDS = [10, 20, 30, 60] as const;
const OPTION_ROWS = 4;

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
  if (!res.ok) throw new Error(`quizzes ${res.status}`);
  return (await res.json()) as T;
}

export const listQuizzes = async (): Promise<QuizInfo[]> =>
  (await request<{ quizzes: QuizInfo[] }>("GET", "/api/v1/quizzes")).quizzes;

export const createQuiz = async (title: string): Promise<QuizInfo> =>
  (await request<{ quiz: QuizInfo }>("POST", "/api/v1/quizzes", title ? { title } : {})).quiz;

// ------------------------------------------------------------- the editor

/** A question while it is being written: always four rows, and the empty ones are left out when it is saved. */
export interface QuizDraft {
  key: number;
  text: string;
  options: string[];
  /** Row of the right answer; `null` until one is marked. */
  correct: number | null;
  seconds: number;
}

let nextKey = 1;

export function newDraft(seconds = 20): QuizDraft {
  return {
    key: nextKey++,
    text: "",
    options: Array.from({ length: OPTION_ROWS }, () => ""),
    correct: null,
    seconds,
  };
}

export function draftOf(q: QuizQuestionInput): QuizDraft {
  const draft = newDraft(q.seconds);
  return {
    ...draft,
    text: q.text,
    options: draft.options.map((_, i) => q.options[i] ?? ""),
    correct: q.correct,
  };
}

/** What a draft still needs before it can be used, in the order the fields appear. */
export type DraftGap = "text" | "options" | "correct";

export const isBlank = (d: QuizDraft): boolean =>
  d.text.trim() === "" && d.options.every((o) => o.trim() === "");

export function gapOf(d: QuizDraft): DraftGap | null {
  if (d.text.trim() === "") return "text";
  if (d.options.filter((o) => o.trim() !== "").length < 2) return "options";
  if (d.correct === null || (d.options[d.correct] ?? "").trim() === "") return "correct";
  return null;
}

/** The questions that are complete, ready to be saved: empty rows dropped, the right answer still pointing at its text. */
export function completeQuestions(drafts: readonly QuizDraft[]): QuizQuestionInput[] {
  return drafts.flatMap((d) => {
    if (gapOf(d) !== null) return [];
    const rows = d.options.map((o, i) => ({ text: o.trim(), i })).filter((r) => r.text !== "");
    return [
      {
        text: d.text.trim(),
        options: rows.map((r) => r.text),
        correct: rows.findIndex((r) => r.i === d.correct),
        seconds: d.seconds,
      },
    ];
  });
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Several pasted lines are several options: "A) Paris", "- Paris" and "1. Paris" lose their mark. `null`: one line. */
export function pastedOptions(text: string): string[] | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) =>
      l
        .trim()
        .replace(/^(?:[-*•]|[A-Da-d1-9][).])\s+/, "")
        .slice(0, QUIZ_OPTION_MAX),
    )
    .filter((l) => l !== "");
  return lines.length > 1 ? lines : null;
}
