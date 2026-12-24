// SPDX-License-Identifier: AGPL-3.0-or-later
// Server side of the live quiz (ADR-028): tickets, the shapes sent to browsers, the question clock and what is
// pushed to whoever is connected. The rules live in core/quiz.ts; the routes in routes-quiz.ts and routes-play.ts.
import { signToken, verifyToken } from "@pptaken/auth-local";
import {
  DEFAULT_WORKSPACE_ID,
  ownerPrincipal,
  playerViews,
  QUIZ_GRACE_MS,
  type QuizData,
  type QuizSessionRecord,
  quizExpiresAt,
  roomView,
} from "@pptaken/core";
import type { QuizMember, QuizPlayerState, QuizRoomState } from "@pptaken/realtime";
import type { Services } from "./context.js";

export const QUIZ_SOCKET_TICKET_TTL_MS = 60_000;
/** Joins and answers arrive in bursts: the room is updated at most this often. */
const FLUSH_MS = 300;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const PARTICIPANT = /^[A-Za-z0-9_-]{22}$/;
const owner = ownerPrincipal(DEFAULT_WORKSPACE_ID);

export interface QuizParticipant {
  quizId: string;
  participantId: string;
}

export function quizTicket(s: Services, quiz: QuizSessionRecord, id: string): string {
  return signToken(s.audienceKey, {
    purpose: "quiz",
    subject: `${quiz.id}.${id}`,
    exp: quiz.hardExpiresAt,
  });
}

/** Reads the subject of a signed token without trusting it; the signature is checked against that subject. */
function subjectOf(ticket: string): string | null {
  const payload = ticket.split(".")[0] ?? "";
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(payload)) return null;
  return Buffer.from(payload, "base64url").toString("utf8").split("|")[2] ?? null;
}

export function verifyQuizParticipant(s: Services, ticket: string): QuizParticipant | null {
  const [quizId, participantId] = subjectOf(ticket)?.split(".") ?? [];
  if (!quizId || !participantId || !ULID.test(quizId) || !PARTICIPANT.test(participantId)) {
    return null;
  }
  const ok = verifyToken(s.audienceKey, ticket, {
    purpose: "quiz",
    subject: `${quizId}.${participantId}`,
    now: s.clock.now(),
  });
  return ok ? { quizId, participantId } : null;
}

export function quizSocketTicket(s: Services, role: "host" | "screen", quizId: string): string {
  return signToken(s.liveKey, {
    purpose: `quiz-${role}`,
    subject: quizId,
    exp: s.clock.now() + QUIZ_SOCKET_TICKET_TTL_MS,
  });
}

export function verifyQuizSocketTicket(
  s: Services,
  role: "host" | "screen",
  ticket: string,
): string | null {
  const quizId = subjectOf(ticket);
  if (quizId === null || !ULID.test(quizId)) return null;
  const expected = { purpose: `quiz-${role}`, subject: quizId, now: s.clock.now() };
  return verifyToken(s.liveKey, ticket, expected) ? quizId : null;
}

export const playUrl = (origin: string, code: string) => `${origin}/play/${code}`;

/** The presenter's own view of a quiz, correct answers included. */
export async function quizView(s: Services, quiz: QuizSessionRecord, origin: string) {
  const data = await s.quizzes.data(quiz.id);
  return {
    id: quiz.id,
    code: quiz.code,
    joinUrl: playUrl(origin, quiz.code),
    title: quiz.title,
    questions: quiz.questions,
    showOnPhones: quiz.showOnPhones,
    phase: quiz.phase,
    step: quiz.step,
    index: quiz.index,
    playerCount: data?.players.length ?? 0,
    createdAt: new Date(quiz.createdAt).toISOString(),
    expiresAt: new Date(quizExpiresAt(quiz)).toISOString(),
  };
}

export function roomState(data: QuizData, role: "host" | "screen", origin: string): QuizRoomState {
  const { session, players, answers } = data;
  return {
    ...roomView(session, players, answers),
    code: session.code,
    joinUrl: playUrl(origin, session.code),
    ...(role === "host"
      ? { version: session.version, roster: players.map((p) => ({ id: p.id, name: p.name })) }
      : {}),
  };
}

export function playerState(data: QuizData, participantId: string): QuizPlayerState | null {
  return playerViews(data.session, data.players, data.answers).get(participantId) ?? null;
}

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  players: boolean;
}

/** Pushes states to the sockets of each quiz and closes questions when their time is up. */
export class QuizRunner {
  private readonly clocks = new Map<string, { step: number; timer: NodeJS.Timeout }>();
  private readonly pending = new Map<string, Pending>();
  /** Origin each presenter or screen socket connected from, for the join link. */
  private readonly origins = new WeakMap<QuizMember, string>();
  private closed = false;

  constructor(private readonly services: () => Services) {}

  attach(member: QuizMember, origin: string): void {
    this.origins.set(member, origin);
  }

  private fail(error: unknown): void {
    this.services().logger.warn("quiz update failed", { error: String(error) });
  }

  /** Sends the current state to everyone connected (or only to the presenter and the screen). */
  async publish(quizId: string, players = true): Promise<void> {
    const s = this.services();
    const members = s.quizHub.members(quizId);
    if (members.length === 0 || this.closed) return;
    const data = await s.quizzes.data(quizId);
    if (data === null) return;
    const now = s.clock.now();
    const views = players ? playerViews(data.session, data.players, data.answers) : null;
    for (const m of members) {
      if (m.role === "audience") {
        const state = views?.get(m.participant);
        if (state) s.quizHub.send(m, JSON.stringify({ v: 1, type: "player", now, state }));
      } else {
        const origin = s.config.publicUrl ?? this.origins.get(m) ?? "";
        const state = roomState(data, m.role, origin);
        s.quizHub.send(m, JSON.stringify({ v: 1, type: "room", now, state }));
      }
    }
  }

  publishSoon(quizId: string, players: boolean): void {
    const waiting = this.pending.get(quizId);
    if (waiting) {
      waiting.players ||= players;
      return;
    }
    const entry: Pending = {
      players,
      timer: setTimeout(() => {
        this.pending.delete(quizId);
        this.publish(quizId, entry.players).catch((error: unknown) => this.fail(error));
      }, FLUSH_MS),
    };
    entry.timer.unref();
    this.pending.set(quizId, entry);
  }

  /** Arms the clock of an open question; safe to call again, and after a restart. */
  schedule(quiz: QuizSessionRecord): void {
    const armed = this.clocks.get(quiz.id);
    if (armed?.step === quiz.step) return;
    this.cancel(quiz.id);
    if (quiz.phase !== "question" || quiz.closesAt === null || this.closed) return;
    const wait = Math.max(0, quiz.closesAt + QUIZ_GRACE_MS - this.services().clock.now()) + 10;
    const timer = setTimeout(() => {
      this.clocks.delete(quiz.id);
      this.settle(quiz.id).catch((error: unknown) => this.fail(error));
    }, wait);
    timer.unref();
    this.clocks.set(quiz.id, { step: quiz.step, timer });
  }

  /** Closes the question if it is due; returns whether it did. */
  async settle(quizId: string): Promise<boolean> {
    const closed = await this.services().quizzes.settle(quizId);
    if (closed === null) return false;
    this.cancel(quizId);
    await this.publish(quizId);
    return true;
  }

  cancel(quizId: string): void {
    clearTimeout(this.clocks.get(quizId)?.timer);
    this.clocks.delete(quizId);
  }

  /** The quiz was destroyed. */
  end(quizId: string): void {
    this.cancel(quizId);
    clearTimeout(this.pending.get(quizId)?.timer);
    this.pending.delete(quizId);
    this.services().quizHub.end(quizId);
  }

  close(): void {
    this.closed = true;
    for (const { timer } of this.clocks.values()) clearTimeout(timer);
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.clocks.clear();
    this.pending.clear();
  }
}

/** At start-up and every minute: destroy expired quizzes and re-arm the clock of open questions. */
export async function sweepQuizzes(s: Services): Promise<void> {
  for (const gone of await s.quizzes.sweep()) s.quizRunner.end(gone.id);
  for (const quiz of await s.quizzes.list(owner)) {
    if (quiz.phase !== "question") continue;
    if (!(await s.quizRunner.settle(quiz.id))) s.quizRunner.schedule(quiz);
  }
}
