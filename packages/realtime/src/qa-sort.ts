// SPDX-License-Identifier: Apache-2.0
// The order of the question list, the same as `sortQuestions` in the core (answered last; votes or recency).

export function sortQaQuestions<T extends { votes: number; answered: boolean; createdAt: string }>(
  list: readonly T[],
  order: "top" | "new",
): T[] {
  const age = (a: T, b: T) => a.createdAt.localeCompare(b.createdAt);
  return [...list].sort(
    (a, b) =>
      Number(a.answered) - Number(b.answered) ||
      (order === "top" ? b.votes - a.votes || age(a, b) : age(b, a)),
  );
}
