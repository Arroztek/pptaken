// SPDX-License-Identifier: AGPL-3.0-or-later
// In-memory reference implementation of the core's `QuizStore` port (ADR-028). Returns copies.
import type {
  QuizAnswerRecord,
  QuizPlayerRecord,
  QuizSessionPatch,
  QuizSessionRecord,
  QuizStore,
} from "@pptaken/core";
import { quizExpiresAt } from "@pptaken/core";

export class MemoryQuizStore implements QuizStore {
  private sessions: QuizSessionRecord[] = [];
  private players: QuizPlayerRecord[] = [];
  private answers: QuizAnswerRecord[] = [];

  private session(ws: string, id: string): QuizSessionRecord | undefined {
    return this.sessions.find((s) => s.workspaceId === ws && s.id === id);
  }

  private of<T extends { workspaceId: string; sessionId: string }>(
    list: T[],
    ws: string,
    sessionId: string,
  ): T[] {
    return list.filter((x) => x.workspaceId === ws && x.sessionId === sessionId);
  }

  async insertSession(session: QuizSessionRecord) {
    if (this.sessions.some((s) => s.code === session.code)) return false;
    this.sessions.push(structuredClone(session));
    return true;
  }

  async getSession(ws: string, id: string) {
    const s = this.session(ws, id);
    return s ? structuredClone(s) : null;
  }

  async getSessionByCode(code: string) {
    const s = this.sessions.find((x) => x.code === code);
    return s ? structuredClone(s) : null;
  }

  async listSessions(ws: string) {
    return this.sessions
      .filter((s) => s.workspaceId === ws)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .map((s) => structuredClone(s));
  }

  async patchSession(ws: string, id: string, patch: QuizSessionPatch, expectedStep?: number) {
    const s = this.session(ws, id);
    if (!s || (expectedStep !== undefined && s.step !== expectedStep)) return null;
    Object.assign(s, structuredClone(patch));
    s.version += 1;
    return structuredClone(s);
  }

  async touch(ws: string, id: string, at: number) {
    const s = this.session(ws, id);
    if (s) s.lastActivityAt = at;
  }

  async deleteSession(ws: string, id: string) {
    if (!this.session(ws, id)) return null;
    const counts = {
      players: this.of(this.players, ws, id).length,
      answers: this.of(this.answers, ws, id).length,
    };
    const other = (x: { workspaceId: string; sessionId: string }) =>
      !(x.workspaceId === ws && x.sessionId === id);
    this.players = this.players.filter(other);
    this.answers = this.answers.filter(other);
    this.sessions = this.sessions.filter((s) => !(s.workspaceId === ws && s.id === id));
    return counts;
  }

  async listExpired(now: number) {
    return this.sessions.filter((s) => now >= quizExpiresAt(s)).map((s) => structuredClone(s));
  }

  async addPlayer(player: QuizPlayerRecord, max: number) {
    const inQuiz = this.of(this.players, player.workspaceId, player.sessionId);
    const joined = inQuiz.find((p) => p.id === player.id);
    if (joined) return { kind: "joined" as const, player: { ...joined } };
    if (inQuiz.some((p) => p.nameKey === player.nameKey)) return { kind: "taken" as const };
    if (inQuiz.length >= max) return { kind: "full" as const };
    this.players.push({ ...player });
    return { kind: "ok" as const };
  }

  async removePlayer(ws: string, sessionId: string, id: string) {
    if (!this.of(this.players, ws, sessionId).some((p) => p.id === id)) return false;
    this.players = this.players.filter((p) => !(p.sessionId === sessionId && p.id === id));
    this.answers = this.answers.filter((a) => !(a.sessionId === sessionId && a.participant === id));
    return true;
  }

  async listPlayers(ws: string, sessionId: string) {
    return this.of(this.players, ws, sessionId)
      .sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1))
      .map((p) => ({ ...p }));
  }

  async addAnswer(answer: QuizAnswerRecord, step: number) {
    const s = this.session(answer.workspaceId, answer.sessionId);
    if (!s || s.step !== step || s.phase !== "question" || s.index !== answer.question) {
      return "closed" as const;
    }
    const repeated = this.of(this.answers, answer.workspaceId, answer.sessionId).some(
      (a) => a.question === answer.question && a.participant === answer.participant,
    );
    if (repeated) return "duplicate" as const;
    this.answers.push({ ...answer });
    return "ok" as const;
  }

  async listAnswers(ws: string, sessionId: string) {
    return this.of(this.answers, ws, sessionId).map((a) => ({ ...a }));
  }

  async clearAnswers(ws: string, sessionId: string) {
    this.answers = this.answers.filter((a) => !(a.workspaceId === ws && a.sessionId === sessionId));
  }
}
