// SPDX-License-Identifier: AGPL-3.0-or-later
// One `/ws/q` connection (ADR-027). The upgrade checks (Host, Origin, content host, connection caps) happen in
// realtime.ts. The first frame authenticates; after that the client only pings. No IP is logged here.
import { randomUUID } from "node:crypto";
import { DEFAULT_WORKSPACE_ID, ownerPrincipal } from "@pptaken/core";
import {
  AUTH_TIMEOUT_MS,
  CLOSE,
  decodeFrame,
  PING_INTERVAL_MS,
  parseQaClientFrame,
  type QaRole,
} from "@pptaken/realtime";
import type { WebSocket } from "ws";
import type { Services } from "./context.js";
import { QA_BOOT, screenState, verifyParticipant, verifySocketTicket } from "./questions.js";

const IDLE_MS = PING_INTERVAL_MS * 3 + 5000;
const MAX_INVALID = 5;

export function onQuestionsConnection(
  s: Services,
  ws: WebSocket,
  release: () => void,
  origin: string,
): void {
  const id = randomUUID();
  const owner = ownerPrincipal(DEFAULT_WORKSPACE_ID);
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

  const authenticate = async (role: QaRole, credential: string): Promise<void> => {
    const who = role === "audience" ? verifyParticipant(s, credential) : null;
    const sessionId =
      role === "audience" ? (who?.sessionId ?? null) : verifySocketTicket(s, role, credential);
    const session = sessionId === null ? null : await s.qa.open(sessionId);
    if (ws.readyState !== ws.OPEN) return;
    if (session === null) {
      // For the audience an unknown page means it ended: the browser stops reconnecting and forgets its ticket.
      close(CLOSE.ended, "ended");
      return;
    }
    joined = true;
    s.qaHub.join(session.id, {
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
    });
    send({ v: 1, type: "welcome", seq: s.qaHub.seq(session.id), boot: QA_BOOT });
    if (role !== "audience") {
      await s.qa.presence(session.id);
      const current = await s.qa.get(owner, session.id);
      const state = await screenState(
        s,
        await s.qa.get(owner, session.id),
        s.config.publicUrl ?? origin,
      );
      s.qaHub.remember(session.id, state, current.screenQuestion);
      send({ v: 1, type: "screen", ...state });
    }
  };

  ws.on("message", (data, isBinary) => {
    touch();
    const frame = isBinary ? null : parseQaClientFrame(decodeFrame(data.toString("utf8")));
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
      s.logger.error("questions socket auth failed", { error: String(error) });
      close(CLOSE.unauthorized, "unauthorized");
    });
  });
  ws.on("error", () => {
    // A close event follows.
  });
  ws.on("close", () => {
    clearTimeout(authTimer);
    clearTimeout(idleTimer);
    s.qaHub.leave(id);
    release();
  });
}
