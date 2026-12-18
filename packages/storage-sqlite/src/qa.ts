// SPDX-License-Identifier: AGPL-3.0-or-later
// SQLite adapter of the core's `QaStore` port (ADR-027), on the tables of migration 0009_questions. Every change to
// a page or its questions bumps `qa_session.version` in the same transaction; a vote and its counter move together.
import type { QaSessionRecord, QaStore, QuestionRecord } from "@pptaken/core";
import { type Kysely, type Selectable, sql } from "kysely";
import type { Database, QaQuestionTable, QaSessionTable } from "./repositories.js";
import type { SqliteStorage } from "./storage.js";

const toSession = (r: Selectable<QaSessionTable>): QaSessionRecord => ({
  workspaceId: r.workspace_id,
  id: r.id,
  code: r.code,
  deckId: r.deck_id,
  title: r.title,
  accepting: r.accepting === 1,
  review: r.review === 1,
  screen: r.screen as QaSessionRecord["screen"],
  screenQuestion: r.screen_question,
  createdAt: r.created_at,
  lastActivityAt: r.last_activity_at,
  idleMs: r.idle_ms,
  hardExpiresAt: r.hard_expires_at,
  version: r.version,
});

const toQuestion = (r: Selectable<QaQuestionTable>): QuestionRecord => ({
  workspaceId: r.workspace_id,
  id: r.id,
  sessionId: r.session_id,
  author: r.author,
  name: r.name,
  text: r.text,
  textKey: r.text_key,
  status: r.status as QuestionRecord["status"],
  answeredAt: r.answered_at,
  votes: r.votes,
  createdAt: r.created_at,
});

const isUnique = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE";

/** The questions store on an open {@link SqliteStorage} (same connection and database file). */
export function createSqliteQaStore(storage: SqliteStorage): QaStore {
  const db: Kysely<Database> = storage.kysely;

  const sessionRow = (q: Kysely<Database>, ws: string, id: string) =>
    q
      .selectFrom("qa_session")
      .selectAll()
      .where("workspace_id", "=", ws)
      .where("id", "=", id)
      .executeTakeFirst();

  const questionRow = (q: Kysely<Database>, ws: string, sessionId: string, id: string) =>
    q
      .selectFrom("qa_question")
      .selectAll()
      .where("workspace_id", "=", ws)
      .where("session_id", "=", sessionId)
      .where("id", "=", id)
      .executeTakeFirst();

  const bump = (tx: Kysely<Database>, ws: string, id: string) =>
    tx
      .updateTable("qa_session")
      .set({ version: sql<number>`version + 1` })
      .where("workspace_id", "=", ws)
      .where("id", "=", id)
      .execute();

  const changeVote = (
    ws: string,
    sessionId: string,
    questionId: string,
    apply: (tx: Kysely<Database>) => Promise<number>,
  ) =>
    storage.withTransaction(async (tx) => {
      if (!(await questionRow(tx, ws, sessionId, questionId))) return null;
      const delta = await apply(tx);
      if (delta !== 0) {
        await tx
          .updateTable("qa_question")
          .set({ votes: sql<number>`votes + ${delta}` })
          .where("workspace_id", "=", ws)
          .where("id", "=", questionId)
          .execute();
        await bump(tx, ws, sessionId);
      }
      const row = await questionRow(tx, ws, sessionId, questionId);
      return { changed: delta !== 0, votes: row?.votes ?? 0 };
    });

  return {
    async insertSession(s) {
      try {
        await db
          .insertInto("qa_session")
          .values({
            workspace_id: s.workspaceId,
            id: s.id,
            code: s.code,
            deck_id: s.deckId,
            title: s.title,
            accepting: s.accepting ? 1 : 0,
            review: s.review ? 1 : 0,
            screen: s.screen,
            screen_question: s.screenQuestion,
            created_at: s.createdAt,
            last_activity_at: s.lastActivityAt,
            idle_ms: s.idleMs,
            hard_expires_at: s.hardExpiresAt,
            version: s.version,
          })
          .execute();
        return true;
      } catch (error) {
        if (isUnique(error)) return false;
        throw error;
      }
    },

    async getSession(ws, id) {
      const row = await sessionRow(db, ws, id);
      return row ? toSession(row) : null;
    },

    async getSessionByCode(code) {
      const row = await db
        .selectFrom("qa_session")
        .selectAll()
        .where("code", "=", code)
        .executeTakeFirst();
      return row ? toSession(row) : null;
    },

    async listSessions(ws) {
      const rows = await db
        .selectFrom("qa_session")
        .selectAll()
        .where("workspace_id", "=", ws)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .execute();
      return rows.map(toSession);
    },

    async patchSession(ws, id, patch) {
      try {
        const row = await db
          .updateTable("qa_session")
          .set({
            version: sql<number>`version + 1`,
            ...(patch.accepting === undefined ? {} : { accepting: patch.accepting ? 1 : 0 }),
            ...(patch.review === undefined ? {} : { review: patch.review ? 1 : 0 }),
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.screen === undefined ? {} : { screen: patch.screen }),
            ...(patch.screenQuestion === undefined
              ? {}
              : { screen_question: patch.screenQuestion }),
            ...(patch.code === undefined ? {} : { code: patch.code }),
          })
          .where("workspace_id", "=", ws)
          .where("id", "=", id)
          .returningAll()
          .executeTakeFirst();
        return row ? toSession(row) : null;
      } catch (error) {
        if (isUnique(error)) return false;
        throw error;
      }
    },

    async touch(ws, id, at) {
      await db
        .updateTable("qa_session")
        .set({ last_activity_at: at })
        .where("workspace_id", "=", ws)
        .where("id", "=", id)
        .execute();
    },

    deleteSession(ws, id) {
      return storage.withTransaction(async (tx) => {
        if (!(await sessionRow(tx, ws, id))) return null;
        const counts = await sql<{ questions: number; votes: number }>`
          SELECT
            (SELECT COUNT(*) FROM qa_question WHERE workspace_id = ${ws} AND session_id = ${id}) AS questions,
            (SELECT COUNT(*) FROM qa_vote v JOIN qa_question q
               ON q.workspace_id = v.workspace_id AND q.id = v.question_id
             WHERE q.workspace_id = ${ws} AND q.session_id = ${id}) AS votes
        `.execute(tx);
        await tx
          .deleteFrom("qa_session")
          .where("workspace_id", "=", ws)
          .where("id", "=", id)
          .execute();
        const row = counts.rows[0];
        return { questions: row?.questions ?? 0, votes: row?.votes ?? 0 };
      });
    },

    async listExpired(now) {
      const rows = await db
        .selectFrom("qa_session")
        .selectAll()
        .where((eb) =>
          eb.or([
            eb("hard_expires_at", "<=", now),
            eb(sql<number>`last_activity_at + idle_ms`, "<=", now),
          ]),
        )
        .execute();
      return rows.map(toSession);
    },

    insertQuestion(q, max) {
      return storage.withTransaction(async (tx) => {
        const existing = await tx
          .selectFrom("qa_question")
          .selectAll()
          .where("workspace_id", "=", q.workspaceId)
          .where("session_id", "=", q.sessionId)
          .where("text_key", "=", q.textKey)
          .executeTakeFirst();
        if (existing) return { kind: "duplicate" as const, existing: toQuestion(existing) };
        const { count } = await tx
          .selectFrom("qa_question")
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .where("workspace_id", "=", q.workspaceId)
          .where("session_id", "=", q.sessionId)
          .executeTakeFirstOrThrow();
        if (count >= max) return { kind: "limit" as const };
        await tx
          .insertInto("qa_question")
          .values({
            workspace_id: q.workspaceId,
            id: q.id,
            session_id: q.sessionId,
            author: q.author,
            name: q.name,
            text: q.text,
            text_key: q.textKey,
            status: q.status,
            answered_at: q.answeredAt,
            votes: q.votes,
            created_at: q.createdAt,
          })
          .execute();
        await bump(tx, q.workspaceId, q.sessionId);
        return { kind: "ok" as const };
      });
    },

    async getQuestion(ws, sessionId, id) {
      const row = await questionRow(db, ws, sessionId, id);
      return row ? toQuestion(row) : null;
    },

    async listQuestions(ws, sessionId) {
      const rows = await db
        .selectFrom("qa_question")
        .selectAll()
        .where("workspace_id", "=", ws)
        .where("session_id", "=", sessionId)
        .orderBy("created_at")
        .orderBy("id")
        .execute();
      return rows.map(toQuestion);
    },

    updateQuestion(ws, sessionId, id, patch) {
      return storage.withTransaction(async (tx) => {
        if (!(await questionRow(tx, ws, sessionId, id))) return null;
        if (patch.status !== undefined || patch.answeredAt !== undefined) {
          await tx
            .updateTable("qa_question")
            .set({
              ...(patch.status === undefined ? {} : { status: patch.status }),
              ...(patch.answeredAt === undefined ? {} : { answered_at: patch.answeredAt }),
            })
            .where("workspace_id", "=", ws)
            .where("id", "=", id)
            .execute();
          await bump(tx, ws, sessionId);
        }
        const row = await questionRow(tx, ws, sessionId, id);
        return row ? toQuestion(row) : null;
      });
    },

    addVote(ws, sessionId, questionId, participant, at) {
      return changeVote(ws, sessionId, questionId, async (tx) => {
        const result = await tx
          .insertInto("qa_vote")
          .values({ workspace_id: ws, question_id: questionId, participant, created_at: at })
          .onConflict((oc) => oc.doNothing())
          .executeTakeFirst();
        return Number(result.numInsertedOrUpdatedRows ?? 0n);
      });
    },

    removeVote(ws, sessionId, questionId, participant) {
      return changeVote(ws, sessionId, questionId, async (tx) => {
        const result = await tx
          .deleteFrom("qa_vote")
          .where("workspace_id", "=", ws)
          .where("question_id", "=", questionId)
          .where("participant", "=", participant)
          .executeTakeFirst();
        return -Number(result.numDeletedRows);
      });
    },

    async votedBy(ws, sessionId, participant) {
      const rows = await db
        .selectFrom("qa_vote as v")
        .innerJoin("qa_question as q", (join) =>
          join.onRef("q.id", "=", "v.question_id").onRef("q.workspace_id", "=", "v.workspace_id"),
        )
        .select("v.question_id")
        .where("v.workspace_id", "=", ws)
        .where("q.session_id", "=", sessionId)
        .where("v.participant", "=", participant)
        .execute();
      return rows.map((r) => r.question_id);
    },
  };
}
