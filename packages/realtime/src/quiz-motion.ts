// SPDX-License-Identifier: Apache-2.0
// Timing of the quiz's staged moments (ADR-028, docs/brand: "the only celebration in the product"). The room screen
// and the phones share it, so no phone tells the result before the podium does.

/** The podium, in milliseconds from the moment it appears: 3rd, 2nd, 1st, the light on the winner, everybody else. */
export const QUIZ_PODIUM_CUES = {
  third: 700,
  second: 2300,
  first: 4300,
  light: 5000,
  rest: 6200,
} as const;

/** When a phone may show its own final place. */
export const QUIZ_FINAL_DELAY_MS = QUIZ_PODIUM_CUES.rest;

/** The scores first show the previous order, then the rows move. */
export const QUIZ_SCORES_HOLD_MS = 900;
export const QUIZ_SCORES_MOVE_MS = 700;

type MotionWindow = Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame"> & {
  matchMedia?: Window["matchMedia"];
  performance: Pick<Performance, "now">;
};

export const prefersStill = (win: Pick<MotionWindow, "matchMedia">): boolean =>
  win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Runs `show` with whole numbers from `from` to `to`, slowing down at the end; returns a function that stops it. */
export function countUp(
  win: MotionWindow,
  from: number,
  to: number,
  ms: number,
  show: (value: number) => void,
): () => void {
  if (from === to || ms <= 0 || prefersStill(win)) {
    show(to);
    return () => undefined;
  }
  const start = win.performance.now();
  let frame = 0;
  const step = (): void => {
    const part = Math.min(1, (win.performance.now() - start) / ms);
    show(Math.round(from + (to - from) * (1 - (1 - part) ** 3)));
    if (part < 1) frame = win.requestAnimationFrame(step);
  };
  step();
  return () => win.cancelAnimationFrame(frame);
}
