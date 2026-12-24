// SPDX-License-Identifier: AGPL-3.0-or-later
// SQLite adapter of the core's `QuizStore` port (ADR-028), on the tables of migrations 0010 and 0011.
import type { QuizPlayerRecord, QuizSessionRecord, QuizStore } from "@pptaken/core";
import { type Kysely, type Selectable, sql } from "kysely";
import type { Database, QuizPlayerTable, QuizSessionTable } from "./repositories.js";
import type { SqliteStorage } from "./storage.js";

const toSession = (r: Selectable<QuizSessionTable>): QuizSessionRecord => ({
  workspaceId: r.workspace_id,
  id: r.id,
  code: r.code,
  title: r.title,
  questions: JSON.parse(r.questions) as QuizSessionRecord["questions"],
  showOnPhones: r.show_on_phones === 1,
  phase: r.phase as QuizSessionRecord["phase"],
  index: r.question_index,
  step: r.step,
  opensAt: r.opens_at,
  closesAt: r.closes_at,
  createdAt: r.created_at,
  lastActivityAt: r.last_activity_at,
  idleMs: r.idle_ms,
  hardExpiresAt: r.hard_expires_at,
  version: r.version,
});

const toPlayer = (r: Selectable<QuizPlayerTable>): QuizPlayerRecord => ({
  workspaceId: r.workspace_id,
  sessionId: r.session_id,
  id: r.id,
  name: r.name,
  nameKey: r.name_key,
  joinedAt: r.joined_at,
});

const isUnique = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE";

/** The quiz store on an open {@link SqliteStorage} (same connection and database file). */
export function createSqliteQuizStore(storage: SqliteStorage): QuizStore {
  const db: Kysely<Database> = storage.kysely;

  const sessionRow = (q: Kysely<Database>, ws: string, id: string) =>
    q
      .selectFrom("quiz_session")
      .selectAll()
      .where("workspace_id", "=", ws)
      .where("id", "=", id)
      .executeTakeFirst();

  const playersOf = (q: Kysely<Database>, ws: string, sessionId: string) =>
    q.selectFrom("quiz_player").where("workspace_id", "=", ws).where("session_id", "=", sessionId);

  return {
    async insertSession(s) {
      try {
        await db
          .insertInto("quiz_session")
          .values({
            workspace_id: s.workspaceId,
            id: s.id,
            code: s.code,
            title: s.title,
            questions: JSON.stringify(s.questions),
            show_on_phones: s.showOnPhones ? 1 : 0,
            phase: s.phase,
            question_index: s.index,
            step: s.step,
            opens_at: s.opensAt,
            closes_at: s.closesAt,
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
        .selectFrom("quiz_session")
        .selectAll()
        .where("code", "=", code)
        .executeTakeFirst();
      return row ? toSession(row) : null;
    },

    async listSessions(ws) {
      const rows = await db
        .selectFrom("quiz_session")
        .selectAll()
        .where("workspace_id", "=", ws)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .execute();
      return rows.map(toSession);
    },

    async patchSession(ws, id, patch, expectedStep) {
      let update = db
        .updateTable("quiz_session")
        .set({
          version: sql<number>`version + 1`,
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.questions === undefined ? {} : { questions: JSON.stringify(patch.questions) }),
          ...(patch.showOnPhones === undefined
            ? {}
            : { show_on_phones: patch.showOnPhones ? 1 : 0 }),
          ...(patch.phase === undefined ? {} : { phase: patch.phase }),
          ...(patch.index === undefined ? {} : { question_index: patch.index }),
          ...(patch.step === undefined ? {} : { step: patch.step }),
          ...(patch.opensAt === undefined ? {} : { opens_at: patch.opensAt }),
          ...(patch.closesAt === undefined ? {} : { closes_at: patch.closesAt }),
        })
        .where("workspace_id", "=", ws)
        .where("id", "=", id);
      if (expectedStep !== undefined) update = update.where("step", "=", expectedStep);
      const row = await update.returningAll().executeTakeFirst();
      return row ? toSession(row) : null;
    },

    async touch(ws, id, at) {
      await db
        .updateTable("quiz_session")
        .set({ last_activity_at: at })
        .where("workspace_id", "=", ws)
        .where("id", "=", id)
        .execute();
    },

    deleteSession(ws, id) {
      return storage.withTransaction(async (tx) => {
        if (!(await sessionRow(tx, ws, id))) return null;
        const counts = await sql<{ players: number; answers: number }>`
          SELECT
            (SELECT COUNT(*) FROM quiz_player WHERE workspace_id = ${ws} AND session_id = ${id}) AS players,
            (SELECT COUNT(*) FROM quiz_answer WHERE workspace_id = ${ws} AND session_id = ${id}) AS answers
        `.execute(tx);
        await tx
          .deleteFrom("quiz_session")
          .where("workspace_id", "=", ws)
          .where("id", "=", id)
          .execute();
        const row = counts.rows[0];
        return { players: row?.players ?? 0, answers: row?.answers ?? 0 };
      });
    },

    async listExpired(now) {
      const rows = await db
        .selectFrom("quiz_session")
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

    addPlayer(p, max) {
      return storage.withTransaction(async (tx) => {
        const scope = () => playersOf(tx, p.workspaceId, p.sessionId);
        const joined = await scope().selectAll().where("id", "=", p.id).executeTakeFirst();
        if (joined) return { kind: "joined" as const, player: toPlayer(joined) };
        const taken = await scope()
          .select("id")
          .where("name_key", "=", p.nameKey)
          .executeTakeFirst();
        if (taken) return { kind: "taken" as const };
        const { count } = await scope()
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .executeTakeFirstOrThrow();
        if (count >= max) return { kind: "full" as const };
        await tx
          .insertInto("quiz_player")
          .values({
            workspace_id: p.workspaceId,
            session_id: p.sessionId,
            id: p.id,
            name: p.name,
            name_key: p.nameKey,
            joined_at: p.joinedAt,
          })
          .execute();
        return { kind: "ok" as const };
      });
    },

    async removePlayer(ws, sessionId, id) {
      const result = await db
        .deleteFrom("quiz_player")
        .where("workspace_id", "=", ws)
        .where("session_id", "=", sessionId)
        .where("id", "=", id)
        .executeTakeFirst();
      return Number(result.numDeletedRows) > 0;
    },

    async listPlayers(ws, sessionId) {
      const rows = await playersOf(db, ws, sessionId)
        .selectAll()
        .orderBy("joined_at")
        .orderBy("id")
        .execute();
      return rows.map(toPlayer);
    },

    addAnswer(a, step) {
      return storage.withTransaction(async (tx) => {
        const session = await sessionRow(tx, a.workspaceId, a.sessionId);
        if (
          !session ||
          session.step !== step ||
          session.phase !== "question" ||
          session.question_index !== a.question
        ) {
          return "closed" as const;
        }
        const result = await tx
          .insertInto("quiz_answer")
          .values({
            workspace_id: a.workspaceId,
            session_id: a.sessionId,
            question_index: a.question,
            participant: a.participant,
            choice: a.choice,
            ms: a.ms,
            points: a.points,
          })
          .onConflict((oc) => oc.doNothing())
          .executeTakeFirst();
        return Number(result.numInsertedOrUpdatedRows ?? 0n) > 0
          ? ("ok" as const)
          : ("duplicate" as const);
      });
    },

    async listAnswers(ws, sessionId) {
      const rows = await db
        .selectFrom("quiz_answer")
        .selectAll()
        .where("workspace_id", "=", ws)
        .where("session_id", "=", sessionId)
        .execute();
      return rows.map((r) => ({
        workspaceId: r.workspace_id,
        sessionId: r.session_id,
        question: r.question_index,
        participant: r.participant,
        choice: r.choice,
        ms: r.ms,
        points: r.points,
      }));
    },

    async clearAnswers(ws, sessionId) {
      await db
        .deleteFrom("quiz_answer")
        .where("workspace_id", "=", ws)
        .where("session_id", "=", sessionId)
        .execute();
    },
  };
}
