// SPDX-License-Identifier: AGPL-3.0-or-later
// Contract suite of the `QaStore` port, run through the core's audience-questions use cases (ADR-027). Every adapter
// (in memory, SQLite, a future Postgres) must pass it.
import {
  createQuestions,
  DEFAULT_WORKSPACE_ID,
  isDomainError,
  ownerPrincipal,
  type Principal,
  QA_CODE_PATTERN,
  QA_HARD_TTL_MS,
  QA_IDLE_MS,
  QA_MAX_SESSIONS,
  type QaStore,
} from "@pptaken/core";
import { afterEach, describe, expect, it } from "vitest";
import { createTestIdGenerator, ManualClock, seededRandom } from "../memory.js";

export interface QaStoreHarness {
  store: QaStore;
  cleanup?: () => Promise<void> | void;
}

const DECK = "01JD0000000000000000000DEC";
const owner = ownerPrincipal();
const agent: Principal = {
  actor: "agent",
  workspaceId: DEFAULT_WORKSPACE_ID,
  scopes: new Set(["decks:read", "decks:write"]),
};

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (e) {
    return isDomainError(e) ? e.code : String(e);
  }
}

export function runQaStoreContract(
  name: string,
  factory: () => QaStoreHarness | Promise<QaStoreHarness>,
): void {
  describe(`QaStore contract: ${name}`, () => {
    let harness: QaStoreHarness | undefined;
    afterEach(async () => {
      await harness?.cleanup?.();
      harness = undefined;
    });

    async function setup() {
      harness = await factory();
      const clock = new ManualClock(Date.UTC(2026, 11, 16, 9));
      const qa = createQuestions({
        store: harness.store,
        clock,
        ids: createTestIdGenerator(clock, 3),
        random: seededRandom(5),
      });
      const { session } = await qa.start(owner, { deckId: DECK });
      return { qa, clock, session };
    }

    it("creates one page per deck and only for the owner", async () => {
      const { qa, session } = await setup();
      expect(session.code).toMatch(QA_CODE_PATTERN);
      expect((await qa.start(owner, { deckId: DECK })).session.id).toBe(session.id);
      expect((await qa.byCode(session.code.toUpperCase()))?.id).toBe(session.id);
      expect(await codeOf(qa.start(agent, {}))).toBe("FORBIDDEN_ACTOR");
      expect(await codeOf(qa.end(agent, session.id))).toBe("FORBIDDEN_ACTOR");
    });

    it("limits the open pages", async () => {
      const { qa } = await setup();
      for (let i = 1; i < QA_MAX_SESSIONS; i++) await qa.start(owner, {});
      expect(await codeOf(qa.start(owner, {}))).toBe("LIMIT_EXCEEDED");
    });

    it("counts one vote per person, and takes it back", async () => {
      const { qa, session } = await setup();
      const { question } = await qa.ask(session.id, "ana", { text: "Why Hono?", name: "  " });
      expect(question.name).toBeNull();
      expect((await qa.vote(session.id, "bo", question.id, true)).votes).toBe(1);
      expect((await qa.vote(session.id, "bo", question.id, true)).changed).toBe(false);
      await Promise.all(["c", "d", "e", "f"].map((p) => qa.vote(session.id, p, question.id, true)));
      expect((await qa.snapshot(session.id, "bo")).voted).toEqual([question.id]);
      expect((await qa.vote(session.id, "bo", question.id, false)).votes).toBe(4);
      expect((await qa.questions(owner, session.id))[0]?.votes).toBe(4);
    });

    it("turns a repeated question into a vote", async () => {
      const { qa, session } = await setup();
      const first = await qa.ask(session.id, "ana", { text: "Is it free?", name: "Ana" });
      const again = await qa.ask(session.id, "bo", { text: "is it FREE" });
      expect(again.duplicate).toBe(true);
      expect(again.question).toMatchObject({ id: first.question.id, votes: 1, name: "Ana" });
    });

    it("never shows held or hidden questions to others", async () => {
      const { qa, session } = await setup();
      const held = await qa.ask(session.id, "ana", { text: "See https://spam.example now" });
      expect(held.question.status).toBe("held");
      expect((await qa.snapshot(session.id, "bo")).questions).toEqual([]);
      expect((await qa.snapshot(session.id, "ana")).questions[0]).toMatchObject({ held: true });
      expect(await codeOf(qa.vote(session.id, "bo", held.question.id, true))).toBe("NOT_FOUND");
      expect(
        await codeOf(
          qa.setScreen(owner, session.id, { show: "question", questionId: held.question.id }),
        ),
      ).toBe("VALIDATION_ERROR");

      await qa.moderate(owner, session.id, held.question.id, { status: "visible" });
      await qa.setScreen(owner, session.id, { show: "question", questionId: held.question.id });
      const hidden = await qa.moderate(owner, session.id, held.question.id, { status: "hidden" });
      expect(hidden.session.screen).toBe("none");
      expect((await qa.snapshot(session.id, "ana")).questions).toEqual([]);
    });

    it("holds everything in review mode and refuses questions while paused", async () => {
      const { qa, session } = await setup();
      await qa.update(owner, session.id, { review: true });
      expect((await qa.ask(session.id, "ana", { text: "Hello?" })).question.status).toBe("held");
      await qa.update(owner, session.id, { accepting: false });
      expect(await codeOf(qa.ask(session.id, "ana", { text: "Another one" }))).toBe(
        "REVISION_CONFLICT",
      );
    });

    it("changes the version with every change", async () => {
      const { qa, session } = await setup();
      const version = async () => (await qa.get(owner, session.id)).version;
      const start = await version();
      const { question } = await qa.ask(session.id, "ana", { text: "One?" });
      const asked = await version();
      await qa.vote(session.id, "bo", question.id, true);
      const voted = await version();
      expect([asked > start, voted > asked]).toEqual([true, true]);
    });

    it("expires after two idle hours, and never lives past twelve", async () => {
      const { qa, clock, session } = await setup();
      clock.advance(QA_IDLE_MS - 1000);
      await qa.ask(session.id, "ana", { text: "Still here?" });
      clock.advance(QA_IDLE_MS - 1000);
      expect(await qa.byCode(session.code)).not.toBeNull();
      clock.advance(2000);
      expect(await qa.byCode(session.code)).toBeNull();
      expect((await qa.sweep()).map((s) => s.id)).toEqual([session.id]);
      expect(await codeOf(qa.get(owner, session.id))).toBe("NOT_FOUND");

      const second = (await qa.start(owner, {})).session;
      for (let elapsed = 0; elapsed < QA_HARD_TTL_MS; elapsed += QA_IDLE_MS / 2) {
        await qa.presence(second.id);
        clock.advance(QA_IDLE_MS / 2);
      }
      expect(await qa.byCode(second.code)).toBeNull();
    });

    it("destroys everything when ended", async () => {
      const { qa, session } = await setup();
      const { question } = await qa.ask(session.id, "ana", { text: "Gone soon?" });
      await qa.vote(session.id, "bo", question.id, true);
      await qa.end(owner, session.id);
      expect(await qa.byCode(session.code)).toBeNull();
      expect(await harness?.store.listQuestions(DEFAULT_WORKSPACE_ID, session.id)).toEqual([]);
      expect(await harness?.store.votedBy(DEFAULT_WORKSPACE_ID, session.id, "bo")).toEqual([]);
    });

    it("moves to a new code on request", async () => {
      const { qa, session } = await setup();
      const next = await qa.rotateCode(owner, session.id);
      expect(next.code).not.toBe(session.code);
      expect(await qa.byCode(session.code)).toBeNull();
      expect((await qa.byCode(next.code))?.id).toBe(session.id);
    });
  });
}
