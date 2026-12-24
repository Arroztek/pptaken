// SPDX-License-Identifier: AGPL-3.0-or-later
// One `/ws/quiz` connection (ADR-028). The upgrade checks (Host, Origin, content host, connection caps) happen in
// realtime.ts. The first frame authenticates; after that the client only pings. No IP is logged here.
import { randomUUID } from "node:crypto";
import {
  AUTH_TIMEOUT_MS,
  CLOSE,
  decodeFrame,
  PING_INTERVAL_MS,
  parseQuizClientFrame,
  type QuizMember,
  type QuizRole,
} from "@pptaken/realtime";
import type { WebSocket } from "ws";
import type { Services } from "./context.js";
import { verifyQuizParticipant, verifyQuizSocketTicket } from "./quiz.js";

const IDLE_MS = PING_INTERVAL_MS * 3 + 5000;
const MAX_INVALID = 5;

export function onQuizConnection(
  s: Services,
  ws: WebSocket,
  release: () => void,
  origin: string,
): void {
  const id = randomUUID();
  let joined = false;
  let authing = false;
  let invalid = 0;
  const close = (code: number, reason: string): void => {
    try {
      ws.close(code, reason);
    } catch {
      ws.terminate();
    }
  };
  const send = (value: object): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(value));
  };
  const authTimer = setTimeout(() => {
    if (!joined) close(CLOSE.authTimeout, "auth timeout");
  }, AUTH_TIMEOUT_MS);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const touch = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ws.terminate(), IDLE_MS);
  };
  touch();

  const authenticate = async (role: QuizRole, credential: string): Promise<void> => {
    const who = role === "audience" ? verifyQuizParticipant(s, credential) : null;
    const quizId =
      role === "audience" ? (who?.quizId ?? null) : verifyQuizSocketTicket(s, role, credential);
    const quiz = quizId === null ? null : await s.quizzes.open(quizId);
    if (ws.readyState !== ws.OPEN) return;
    if (quiz === null) {
      // For a player an unknown quiz means it ended: the browser stops reconnecting and forgets its ticket.
      close(CLOSE.ended, "ended");
      return;
    }
    joined = true;
    const member: QuizMember = {
      id,
      role,
      participant: who?.participantId ?? "",
      sink: {
        send: (text) => {
          if (ws.readyState === ws.OPEN) ws.send(text);
        },
        close,
        buffered: () => ws.bufferedAmount,
      },
    };
    s.quizRunner.attach(member, origin);
    s.quizHub.join(quiz.id, member);
    send({ v: 1, type: "welcome" });
    s.quizRunner.schedule(quiz);
    // The first state goes through the same throttle: a whole room reconnecting costs one pass.
    s.quizRunner.publishSoon(quiz.id, role === "audience");
  };

  ws.on("message", (data, isBinary) => {
    touch();
    const frame = isBinary ? null : parseQuizClientFrame(decodeFrame(data.toString("utf8")));
    if (frame === null) {
      invalid += 1;
      if (invalid > MAX_INVALID) close(CLOSE.policy, "invalid frames");
      return;
    }
    if (frame.type === "ping") {
      if (joined) send({ v: 1, type: "pong" });
      return;
    }
    if (joined || authing) return;
    authing = true;
    clearTimeout(authTimer);
    authenticate(frame.role, frame.credential).catch((error: unknown) => {
      s.logger.error("quiz socket auth failed", { error: String(error) });
      close(CLOSE.unauthorized, "unauthorized");
    });
  });
  ws.on("error", () => {
    // A close event follows.
  });
  ws.on("close", () => {
    clearTimeout(authTimer);
    clearTimeout(idleTimer);
    s.quizHub.leave(id);
    release();
  });
}
