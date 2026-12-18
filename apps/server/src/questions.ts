// SPDX-License-Identifier: AGPL-3.0-or-later
// Server side of audience questions (ADR-027): tickets, the shapes sent to browsers, and what is published to the
// hub after each change. The rules live in core/qa.ts; the routes in routes-questions.ts and routes-audience.ts.
import { randomBytes, randomUUID } from "node:crypto";
import { signToken, verifyToken } from "@pptaken/auth-local";
import {
  audienceView,
  DEFAULT_WORKSPACE_ID,
  expiresAtOf,
  hostView,
  ownerPrincipal,
  type QaSessionRecord,
  type QuestionRecord,
} from "@pptaken/core";
import type { QaAudienceQuestion, QaHostQuestion, QaScreenState } from "@pptaken/realtime";
import type { Services } from "./context.js";

export const QA_SOCKET_TICKET_TTL_MS = 60_000;
/** Changes at every start: clients that see a new one fetch a snapshot. */
export const QA_BOOT = randomUUID();
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const PARTICIPANT = /^[A-Za-z0-9_-]{22}$/;
const iso = (ms: number) => new Date(ms).toISOString();
const owner = ownerPrincipal(DEFAULT_WORKSPACE_ID);

export interface Participant {
  sessionId: string;
  participantId: string;
}

export function newParticipantId(): string {
  return randomBytes(16).toString("base64url");
}

export function participantTicket(s: Services, session: QaSessionRecord, id: string): string {
  return signToken(s.audienceKey, {
    purpose: "qa",
    subject: `${session.id}.${id}`,
    exp: session.hardExpiresAt,
  });
}

/** Reads the subject of a signed token without trusting it; the signature is checked against that subject. */
function subjectOf(ticket: string): string | null {
  const payload = ticket.split(".")[0] ?? "";
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(payload)) return null;
  return Buffer.from(payload, "base64url").toString("utf8").split("|")[2] ?? null;
}

export function verifyParticipant(s: Services, ticket: string): Participant | null {
  const subject = subjectOf(ticket);
  const [sessionId, participantId] = subject?.split(".") ?? [];
  if (!sessionId || !participantId || !ULID.test(sessionId) || !PARTICIPANT.test(participantId)) {
    return null;
  }
  const ok = verifyToken(s.audienceKey, ticket, {
    purpose: "qa",
    subject: `${sessionId}.${participantId}`,
    now: s.clock.now(),
  });
  return ok ? { sessionId, participantId } : null;
}

export function socketTicket(s: Services, role: "host" | "screen", sessionId: string): string {
  return signToken(s.liveKey, {
    purpose: `qa-${role}`,
    subject: sessionId,
    exp: s.clock.now() + QA_SOCKET_TICKET_TTL_MS,
  });
}

export function verifySocketTicket(
  s: Services,
  role: "host" | "screen",
  ticket: string,
): string | null {
  const sessionId = subjectOf(ticket);
  if (sessionId === null || !ULID.test(sessionId)) return null;
  const expected = { purpose: `qa-${role}`, subject: sessionId, now: s.clock.now() };
  return verifyToken(s.liveKey, ticket, expected) ? sessionId : null;
}

export const hostQuestion = (q: QuestionRecord): QaHostQuestion => ({
  ...hostView(q),
  createdAt: iso(q.createdAt),
});

export function audienceQuestion(
  q: QuestionRecord,
  participant: string,
): QaAudienceQuestion | null {
  const view = audienceView(q, participant);
  return view === null ? null : { ...view, createdAt: iso(view.createdAt) };
}

export const joinUrl = (origin: string, code: string) => `${origin}/q/${code}`;

export async function sessionView(s: Services, session: QaSessionRecord, origin: string) {
  const deck =
    session.deckId === null
      ? null
      : await s.storage.decks.get(DEFAULT_WORKSPACE_ID, session.deckId);
  const questions = await s.qa.questions(owner, session.id);
  return {
    id: session.id,
    code: session.code,
    joinUrl: joinUrl(origin, session.code),
    deckId: session.deckId,
    deckTitle: deck === null || deck.deletedAt !== null ? null : deck.title,
    title: session.title,
    accepting: session.accepting,
    review: session.review,
    screen: { show: session.screen, questionId: session.screenQuestion },
    createdAt: iso(session.createdAt),
    expiresAt: iso(expiresAtOf(session)),
    counts: {
      questions: questions.length,
      held: questions.filter((q) => q.status === "held").length,
    },
  };
}

export async function screenState(
  s: Services,
  session: QaSessionRecord,
  origin: string,
): Promise<QaScreenState> {
  let question: QaScreenState["question"] = null;
  if (session.screen === "question" && session.screenQuestion !== null) {
    const found = (await s.qa.questions(owner, session.id)).find(
      (q) => q.id === session.screenQuestion && q.status === "visible",
    );
    if (found) question = { text: found.text, name: found.name, votes: found.votes };
  }
  return {
    show: session.screen === "question" && question === null ? "none" : session.screen,
    code: session.code,
    joinUrl: joinUrl(origin, session.code),
    question,
  };
}

export const publishQuestion = (s: Services, q: QuestionRecord): void =>
  s.qaHub.question(q.sessionId, hostQuestion(q), q.author);

export async function publishScreen(
  s: Services,
  session: QaSessionRecord,
  origin: string,
): Promise<void> {
  s.qaHub.screen(session.id, await screenState(s, session, origin), session.screenQuestion);
}

/** Every minute: keep attended pages alive, then destroy the expired ones and tell whoever is connected. */
export async function sweepQuestions(s: Services): Promise<void> {
  for (const id of s.qaHub.sessions()) if (s.qaHub.attended(id)) await s.qa.presence(id);
  for (const gone of await s.qa.sweep()) s.qaHub.end(gone.id);
}
