// SPDX-License-Identifier: Apache-2.0
// Pure view logic of the live quiz (ADR-028), shared by the phone page, the room screen and the presenter's page:
// how an answer option is drawn (letter, shape), the countdown, scores, rank movement and the podium order. No DOM.

import type { QuizPlayerState, QuizRoomState, QuizStandingView } from "./quiz-protocol.js";

/** An option is told apart by its letter, its shape and its colour (`--qz-a`…`--qz-d`), in that order of trust. */
export const QUIZ_LETTERS = ["A", "B", "C", "D"] as const;
export const QUIZ_SHAPES = ["triangle", "diamond", "circle", "square"] as const;
export type QuizShape = (typeof QUIZ_SHAPES)[number];

/** Drawn in a 48 × 48 box, filled and stroked (4, round joins) with the option's colour. */
export const QUIZ_SHAPE_PATHS: Readonly<Record<QuizShape, string>> = {
  triangle: "M24 6 45 42H3Z",
  diamond: "M24 3 45 24 24 45 3 24Z",
  circle: "M24 3a21 21 0 1 1 0 42a21 21 0 1 1 0-42Z",
  square: "M6 6H42V42H6Z",
};

export const quizLetter = (i: number): string => QUIZ_LETTERS[i] ?? "";
export const quizShape = (i: number): QuizShape => QUIZ_SHAPES[i] ?? "square";

/** `ready`: the question is up, answers are not open. `over`: the time ran out, the server has not closed it yet. */
export type QuizMoment = "ready" | "open" | "over";

export interface QuizTiming {
  moment: QuizMoment;
  /** Whole seconds to show, counting down to 1. 0 when over, or when the times are unknown. */
  seconds: number;
  /** Milliseconds until something above changes; `null` when nothing will. */
  nextIn: number | null;
  /** Answer time: left and in total (0 when unknown). */
  leftMs: number;
  totalMs: number;
}

type Clocked = { phase: string; opensAt: number | null; closesAt: number | null };

/** Where an open question is at the server time `now`; `null` in any other phase. */
export function quizTiming(state: Clocked, now: number): QuizTiming | null {
  if (state.phase !== "question") return null;
  const { opensAt, closesAt } = state;
  if (opensAt === null || closesAt === null) {
    return { moment: "open", seconds: 0, nextIn: null, leftMs: 0, totalMs: 0 };
  }
  const totalMs = closesAt - opensAt;
  const count = (left: number) => {
    const seconds = Math.ceil(left / 1000);
    return { seconds, nextIn: left - (seconds - 1) * 1000 };
  };
  if (now < opensAt) {
    return { moment: "ready", ...count(opensAt - now), leftMs: totalMs, totalMs };
  }
  if (now < closesAt) {
    return { moment: "open", ...count(closesAt - now), leftMs: closesAt - now, totalMs };
  }
  return { moment: "over", seconds: 0, nextIn: null, leftMs: 0, totalMs };
}

/**
 * Server clock minus device clock. A frame is always a little late, so the largest sample is the best one; a big
 * jump means that one of the clocks was changed, and starts over.
 */
export function clockOffset(previous: number | null, serverNow: number, localNow: number): number {
  const sample = serverNow - localNow;
  return previous === null || Math.abs(sample - previous) > 2000
    ? sample
    : Math.max(previous, sample);
}

/** The newest of two states: a slow response never undoes a newer frame, nor an answer already sent. */
export function newerPlayerState(
  previous: QuizPlayerState | null,
  next: QuizPlayerState,
): QuizPlayerState {
  if (previous === null || next.step > previous.step) return next;
  if (next.step < previous.step) return previous;
  return next.choice === null && previous.choice !== null
    ? { ...next, choice: previous.choice }
    : next;
}

export function newerRoomState(previous: QuizRoomState | null, next: QuizRoomState): QuizRoomState {
  return previous !== null && next.step < previous.step ? previous : next;
}

/** An answer in the first fifth of the time earns this much. */
export const QUIZ_FAST_POINTS = 900;
export type QuizVerdict = "fast" | "right" | "wrong" | "none";

export function quizVerdict(state: Pick<QuizPlayerState, "choice" | "result">): QuizVerdict | null {
  if (state.result === null) return null;
  if (state.choice === null) return "none";
  if (!state.result.correct) return "wrong";
  return state.result.points >= QUIZ_FAST_POINTS ? "fast" : "right";
}

/** Whole percentages of the answers given; all 0 when nobody answered. */
export function quizShares(distribution: readonly number[]): number[] {
  const all = distribution.reduce((n, d) => n + d, 0);
  return distribution.map((d) => (all === 0 ? 0 : Math.round((d / all) * 100)));
}

export const formatQuizNumber = (n: number, locale: string): string =>
  new Intl.NumberFormat(locale).format(n);

/** "4th" / "4.º". */
export function quizOrdinal(n: number, locale: string): string {
  if (locale.toLowerCase().startsWith("es")) return `${n}.º`;
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** Places won (positive) or lost with the last question; `null` when there was no ranking before it. */
export const quizMovement = (s: Pick<QuizStandingView, "rank" | "previousRank">): number | null =>
  s.previousRank === null ? null : s.previousRank - s.rank;

/** The board as it was before the last question: the same people, with the score and the order they had. */
export function quizBoardBefore(standings: readonly QuizStandingView[]): QuizStandingView[] {
  const place = (s: QuizStandingView) => s.previousRank ?? s.rank;
  return standings
    .map((s) => ({ ...s, score: s.score - s.gained }))
    .sort((a, b) => place(a) - place(b));
}

/** The podium from left to right: second, first, third. `null` where nobody stands. */
export function quizPodium(
  standings: readonly QuizStandingView[],
): { place: 1 | 2 | 3; player: QuizStandingView | null }[] {
  return ([2, 1, 3] as const).map((place) => ({ place, player: standings[place - 1] ?? null }));
}

export type QuizStepAction = "start" | "close" | "scores" | "podium" | "question" | "none";

/** What `next` does from here: the label of the presenter's one main button. */
export function quizNextAction(
  state: Pick<QuizRoomState, "phase" | "index" | "total">,
): QuizStepAction {
  switch (state.phase) {
    case "lobby":
      return "start";
    case "question":
      return "close";
    case "reveal":
      return state.index >= state.total - 1 ? "podium" : "scores";
    case "scores":
      return "question";
    default:
      return "none";
  }
}

export const fillQuizText = (text: string, vars: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
