// SPDX-License-Identifier: AGPL-3.0-or-later
// In-memory reference implementation of the core's `QaStore` port (ADR-027). Returns copies.
import type { QaSessionPatch, QaSessionRecord, QaStore, QuestionRecord } from "@pptaken/core";
import { expiresAtOf } from "@pptaken/core";

export class MemoryQaStore implements QaStore {
  private sessions: QaSessionRecord[] = [];
  private questions: QuestionRecord[] = [];
  private votes: { workspaceId: string; questionId: string; participant: string }[] = [];

  private session(ws: string, id: string): QaSessionRecord | undefined {
    return this.sessions.find((s) => s.workspaceId === ws && s.id === id);
  }

  private question(ws: string, sessionId: string, id: string): QuestionRecord | undefined {
    return this.questions.find(
      (q) => q.workspaceId === ws && q.sessionId === sessionId && q.id === id,
    );
  }

  private bump(ws: string, id: string): void {
    const s = this.session(ws, id);
    if (s) s.version += 1;
  }

  async insertSession(session: QaSessionRecord) {
    if (this.sessions.some((s) => s.code === session.code)) return false;
    this.sessions.push({ ...session });
    return true;
  }

  async getSession(ws: string, id: string) {
    const s = this.session(ws, id);
    return s ? { ...s } : null;
  }

  async getSessionByCode(code: string) {
    const s = this.sessions.find((x) => x.code === code);
    return s ? { ...s } : null;
  }

  async listSessions(ws: string) {
    return this.sessions
      .filter((s) => s.workspaceId === ws)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .map((s) => ({ ...s }));
  }

  async patchSession(ws: string, id: string, patch: QaSessionPatch) {
    const s = this.session(ws, id);
    if (!s) return null;
    if (patch.code !== undefined && this.sessions.some((o) => o !== s && o.code === patch.code)) {
      return false;
    }
    Object.assign(s, patch);
    s.version += 1;
    return { ...s };
  }

  async touch(ws: string, id: string, at: number) {
    const s = this.session(ws, id);
    if (s) s.lastActivityAt = at;
  }

  async deleteSession(ws: string, id: string) {
    if (!this.session(ws, id)) return null;
    const ids = new Set(
      this.questions.filter((q) => q.workspaceId === ws && q.sessionId === id).map((q) => q.id),
    );
    const votes = this.votes.filter((v) => ids.has(v.questionId)).length;
    this.votes = this.votes.filter((v) => !ids.has(v.questionId));
    this.questions = this.questions.filter((q) => !ids.has(q.id));
    this.sessions = this.sessions.filter((s) => !(s.workspaceId === ws && s.id === id));
    return { questions: ids.size, votes };
  }

  async listExpired(now: number) {
    return this.sessions.filter((s) => now >= expiresAtOf(s)).map((s) => ({ ...s }));
  }

  async insertQuestion(question: QuestionRecord, max: number) {
    const inSession = this.questions.filter(
      (q) => q.workspaceId === question.workspaceId && q.sessionId === question.sessionId,
    );
    const existing = inSession.find((q) => q.textKey === question.textKey);
    if (existing) return { kind: "duplicate" as const, existing: { ...existing } };
    if (inSession.length >= max) return { kind: "limit" as const };
    this.questions.push({ ...question });
    this.bump(question.workspaceId, question.sessionId);
    return { kind: "ok" as const };
  }

  async getQuestion(ws: string, sessionId: string, id: string) {
    const q = this.question(ws, sessionId, id);
    return q ? { ...q } : null;
  }

  async listQuestions(ws: string, sessionId: string) {
    return this.questions
      .filter((q) => q.workspaceId === ws && q.sessionId === sessionId)
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
      .map((q) => ({ ...q }));
  }

  async updateQuestion(
    ws: string,
    sessionId: string,
    id: string,
    patch: { status?: QuestionRecord["status"]; answeredAt?: number | null },
  ) {
    const q = this.question(ws, sessionId, id);
    if (!q) return null;
    Object.assign(q, patch);
    this.bump(ws, sessionId);
    return { ...q };
  }

  async addVote(ws: string, sessionId: string, questionId: string, participant: string) {
    const q = this.question(ws, sessionId, questionId);
    if (!q) return null;
    const has = this.votes.some(
      (v) => v.questionId === questionId && v.participant === participant,
    );
    if (!has) {
      this.votes.push({ workspaceId: ws, questionId, participant });
      q.votes += 1;
      this.bump(ws, sessionId);
    }
    return { changed: !has, votes: q.votes };
  }

  async removeVote(ws: string, sessionId: string, questionId: string, participant: string) {
    const q = this.question(ws, sessionId, questionId);
    if (!q) return null;
    const before = this.votes.length;
    this.votes = this.votes.filter(
      (v) => !(v.questionId === questionId && v.participant === participant),
    );
    const changed = this.votes.length < before;
    if (changed) {
      q.votes -= 1;
      this.bump(ws, sessionId);
    }
    return { changed, votes: q.votes };
  }

  async votedBy(ws: string, sessionId: string, participant: string) {
    return this.votes
      .filter(
        (v) =>
          v.participant === participant && this.question(ws, sessionId, v.questionId) !== undefined,
      )
      .map((v) => v.questionId);
  }
}
