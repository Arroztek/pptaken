// SPDX-License-Identifier: AGPL-3.0-or-later
// Contract suite of the `QuizStore` port, run through the core's quiz use cases (ADR-028). Every adapter (in memory,
// SQLite, a future Postgres) must pass it.
import {
  createQuizzes,
  isDomainError,
  ownerPrincipal,
  playerViews,
  QUIZ_IDLE_MS,
  QUIZ_LEAD_MS,
  type QuizStore,
  roomView,
} from "@pptaken/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTestIdGenerator, ManualClock, seededRandom } from "../memory.js";

export interface QuizStoreHarness {
  store: QuizStore;
  cleanup?: () => Promise<void> | void;
}

const owner = ownerPrincipal();
const QUESTIONS = [
  { text: "One?", options: ["a", "b"], correct: 0, seconds: 10 },
  { text: "Two?", options: ["a", "b"], correct: 1, seconds: 10 },
];

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (e) {
    return isDomainError(e) ? e.code : String(e);
  }
}

export function runQuizStoreContract(
  name: string,
  factory: () => QuizStoreHarness | Promise<QuizStoreHarness>,
): void {
  describe(`QuizStore contract: ${name}`, () => {
    let harness: QuizStoreHarness | undefined;
    afterEach(async () => {
      await harness?.cleanup?.();
      harness = undefined;
    });

    async function setup() {
      harness = await factory();
      const clock = new ManualClock();
      const quizzes = createQuizzes({
        store: harness.store,
        clock,
        ids: createTestIdGenerator(),
        random: seededRandom(1),
      });
      const quiz = await quizzes.create(owner, { title: "Contract" });
      await quizzes.update(owner, quiz.id, { questions: QUESTIONS });
      const current = () => quizzes.get(owner, quiz.id);
      const next = async () => quizzes.next(owner, quiz.id, (await current()).step);
      const data = async () => {
        const d = await quizzes.data(quiz.id);
        if (d === null) throw new Error("gone");
        return d;
      };
      return { clock, quizzes, quiz, current, next, data, store: harness.store };
    }

    it("plays a game: one answer each, server score, ranking and reset", async () => {
      const { clock, quizzes, quiz, next, data, current } = await setup();
      await quizzes.join(quiz.id, "p1", "Ana");
      await quizzes.join(quiz.id, "p2", "Bo");
      expect(await codeOf(quizzes.join(quiz.id, "p3", "ANÁ"))).toBe("REVISION_CONFLICT");
      expect((await quizzes.join(quiz.id, "p1", "Other")).name).toBe("Ana");

      let q = await next();
      clock.advance(QUIZ_LEAD_MS);
      await quizzes.answer(quiz.id, "p1", { step: q.step, choice: 0 });
      await quizzes.answer(quiz.id, "p1", { step: q.step, choice: 1 });
      expect(await quizzes.settle(quiz.id)).toBeNull();
      await quizzes.answer(quiz.id, "p2", { step: q.step, choice: 1 });
      expect((await quizzes.settle(quiz.id))?.phase).toBe("reveal");
      expect(await codeOf(quizzes.answer(quiz.id, "p2", { step: q.step, choice: 0 }))).toBe(
        "REVISION_CONFLICT",
      );
      let d = await data();
      expect(roomView(d.session, d.players, d.answers).distribution).toEqual([1, 1]);
      expect(playerViews(d.session, d.players, d.answers).get("p1")).toMatchObject({
        score: 1000,
        rank: 1,
      });

      await next();
      q = await next();
      clock.advance(QUIZ_LEAD_MS);
      await quizzes.answer(quiz.id, "p2", { step: q.step, choice: 1 });
      await quizzes.kick(owner, quiz.id, "p1");
      expect((await quizzes.settle(quiz.id))?.phase).toBe("reveal");
      expect((await next()).phase).toBe("podium");
      d = await data();
      expect(roomView(d.session, d.players, d.answers).standings).toMatchObject([
        { name: "Bo", rank: 1, score: 1000 },
      ]);

      await quizzes.reset(owner, quiz.id);
      expect((await current()).phase).toBe("lobby");
      expect((await data()).answers).toEqual([]);
    });

    it("applies a command once and destroys what is abandoned", async () => {
      const { clock, quizzes, quiz, current, store } = await setup();
      const before = await current();
      await quizzes.next(owner, quiz.id, before.step);
      expect((await quizzes.next(owner, quiz.id, before.step)).index).toBe(0);
      await quizzes.join(quiz.id, "p1", "Ana");
      clock.advance(QUIZ_IDLE_MS);
      expect(await quizzes.open(quiz.id)).toBeNull();
      expect((await quizzes.sweep()).map((s) => s.id)).toEqual([quiz.id]);
      expect(await store.listPlayers(before.workspaceId, quiz.id)).toEqual([]);
    });
  });
}
