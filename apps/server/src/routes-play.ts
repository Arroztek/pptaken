// SPDX-License-Identifier: AGPL-3.0-or-later
// The player's side of the live quiz (ADR-028): `GET /play/:code` (the page) and `/api/v1/play/*`. No account and
// no cookies: a signed per-quiz participant ticket in `Authorization`. Same rules as the audience questions routes:
// own limits sized for a room behind one IP, one generic 404 for any failed lookup, no IP stored.
import { checkCsrf } from "@pptaken/auth-local";
import { isDomainError } from "@pptaken/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Services } from "./context.js";
import { apiError, ownOrigin, publicOrigin } from "./http.js";
import { newParticipantId } from "./questions.js";
import { playerState, type QuizParticipant, quizTicket, verifyQuizParticipant } from "./quiz.js";
import { escapeHtml, playerPagePolicy } from "./routes-content.js";
import { jsonBody, qaError } from "./routes-questions.js";
import { langOf } from "./routes-share.js";

const joinBody = z
  .object({ code: z.string().max(12), ticket: z.string().max(600).optional() })
  .strict();
const nameBody = z.object({ name: z.string().max(200) }).strict();
const answerBody = z
  .object({ step: z.number().int().min(0), choice: z.number().int().min(0).max(3) })
  .strict();

const GONE = {
  en: {
    title: "This quiz is not open",
    text: "The quiz is over or the code changed. Ask the presenter for the new code.",
  },
  es: {
    title: "Este quiz no está abierto",
    text: "El quiz terminó o el código cambió. Pide el código nuevo a quien presenta.",
  },
};
const BUSY = {
  en: {
    title: "Please wait a moment",
    text: "Too many tries from this network. Wait a few minutes.",
  },
  es: {
    title: "Espera un momento",
    text: "Demasiados intentos desde esta red. Espera unos minutos.",
  },
};

function page(lang: "en" | "es", title: string, body: string): string {
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/_rt/quiz.css"></head>
${body}</html>`;
}

const messagePage = (lang: "en" | "es", m: { title: string; text: string }) =>
  page(
    lang,
    m.title,
    `<body><main class="qz-message"><h1>${escapeHtml(m.title)}</h1><p>${escapeHtml(m.text)}</p></main></body>`,
  );

export function playRoutes(s: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const limited = (c: Context, ms: number) =>
    apiError(c, "RATE_LIMITED", "Too many requests", { retryAfterSec: Math.ceil(ms / 1000) });
  const gone = (c: Context) => apiError(c, "NOT_FOUND", "This quiz has ended");
  const failed = (c: Context, error: unknown) =>
    isDomainError(error) && error.code === "REVISION_CONFLICT"
      ? apiError(c, error.message.includes("nickname") ? "NAME_TAKEN" : "PAUSED", error.message)
      : qaError(c, error);

  /** `null` when lookups from this IP (or instance-wide) are paused because of failed guesses. */
  async function byCode(c: Context<AppEnv>, code: string) {
    const ip = c.get("ip");
    if (!s.limits.qaFailuresPerIp.peek(ip).ok || !s.limits.qaFailures.peek("all").ok) return null;
    const quiz = s.config.quiz ? await s.quizzes.byCode(code) : null;
    if (quiz === null) {
      s.limits.qaFailuresPerIp.take(ip);
      s.limits.qaFailures.take("all");
    }
    return { quiz };
  }

  app.get("/play/:code", async (c) => {
    const lang = langOf(c.req.header("accept-language"));
    const headers = {
      "Content-Security-Policy": playerPagePolicy(c, s),
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      Vary: "Accept-Language",
    };
    const allowed = s.limits.playPagesPerIp.take(c.get("ip")).ok;
    const found = allowed ? await byCode(c, c.req.param("code")) : null;
    if (found === null) return c.html(messagePage(lang, BUSY[lang]), 429, headers);
    if (found.quiz === null) return c.html(messagePage(lang, GONE[lang]), 404, headers);
    return c.html(
      page(
        lang,
        found.quiz.title || "Quiz",
        `<body><main id="app" data-code="${escapeHtml(found.quiz.code)}"></main><script type="module" src="/_rt/quiz-page.js"></script></body>`,
      ),
      200,
      headers,
    );
  });

  // Same-origin JSON only; the ticket is a header, so there is no ambient authority to forge.
  app.use("/api/v1/play/*", async (c, next) => {
    const csrf = checkCsrf({
      method: c.req.method,
      header: (n) => c.req.header(n),
      allowedOrigins: [publicOrigin(c, s.config), ownOrigin(c, s.config)],
    });
    if (!csrf.ok) return apiError(c, "FORBIDDEN", "Cross-site request refused");
    c.header("Cache-Control", "no-store");
    await next();
    return undefined;
  });

  app.post("/api/v1/play/join", async (c) => {
    const rl = s.limits.playJoinPerIp.take(c.get("ip"));
    if (!rl.ok) return limited(c, rl.retryAfterMs);
    const input = await jsonBody(c, joinBody);
    if (input instanceof Response) return input;
    const found = await byCode(c, input.code);
    if (found === null) return limited(c, 60_000);
    const { quiz } = found;
    if (quiz === null) return gone(c);
    const known = input.ticket === undefined ? null : verifyQuizParticipant(s, input.ticket);
    const id = known?.quizId === quiz.id ? known.participantId : newParticipantId();
    const data = await s.quizzes.data(quiz.id);
    return c.json({
      quizId: quiz.id,
      ticket: quizTicket(s, quiz, id),
      title: quiz.title,
      name: data?.players.find((p) => p.id === id)?.name ?? null,
    });
  });

  /** The participant named by the ticket, only for the quiz in the path. */
  function participant(c: Context<AppEnv>): QuizParticipant | null {
    const header = c.req.header("authorization") ?? "";
    if (!header.startsWith("Participant ") || !s.config.quiz) return null;
    const who = verifyQuizParticipant(s, header.slice("Participant ".length));
    return who?.quizId === c.req.param("qid") ? who : null;
  }

  app.get("/api/v1/play/:qid", async (c) => {
    const who = participant(c);
    if (who === null) return gone(c);
    const ip = s.limits.playReadPerIp.take(c.get("ip"));
    const own = s.limits.playReadPerParticipant.take(who.participantId);
    if (!ip.ok || !own.ok) return limited(c, Math.max(ip.retryAfterMs, own.retryAfterMs));
    // Phones that poll (no WebSocket) must see the question close on time.
    await s.quizRunner.settle(who.quizId);
    const data = await s.quizzes.data(who.quizId);
    if (data === null) return gone(c);
    return c.json({ now: s.clock.now(), state: playerState(data, who.participantId) });
  });

  app.post("/api/v1/play/:qid/player", async (c) => {
    const who = participant(c);
    if (who === null) return gone(c);
    for (const [limiter, id] of [
      [s.limits.playNamePerParticipant, who.participantId],
      [s.limits.playJoinPerIp, c.get("ip")],
    ] as const) {
      const rl = limiter.take(id);
      if (!rl.ok) return limited(c, rl.retryAfterMs);
    }
    const input = await jsonBody(c, nameBody);
    if (input instanceof Response) return input;
    try {
      const player = await s.quizzes.join(who.quizId, who.participantId, input.name);
      s.quizRunner.publishSoon(who.quizId, true);
      return c.json({ name: player.name });
    } catch (error) {
      return failed(c, error);
    }
  });

  app.post("/api/v1/play/:qid/answer", async (c) => {
    const who = participant(c);
    if (who === null) return gone(c);
    for (const [limiter, id] of [
      [s.limits.playAnswerPerParticipant, who.participantId],
      [s.limits.playAnswerPerIp, c.get("ip")],
    ] as const) {
      const rl = limiter.take(id);
      if (!rl.ok) return limited(c, rl.retryAfterMs);
    }
    const input = await jsonBody(c, answerBody);
    if (input instanceof Response) return input;
    try {
      await s.quizzes.answer(who.quizId, who.participantId, input);
      if (!(await s.quizRunner.settle(who.quizId))) {
        s.quizRunner.publishSoon(who.quizId, false);
        // This player sees their answer registered without waiting for the question to close.
        const data = await s.quizzes.data(who.quizId);
        const state = data === null ? null : playerState(data, who.participantId);
        if (state !== null) {
          const frame = JSON.stringify({ v: 1, type: "player", now: s.clock.now(), state });
          for (const m of s.quizHub.members(who.quizId)) {
            if (m.role === "audience" && m.participant === who.participantId) {
              s.quizHub.send(m, frame);
            }
          }
        }
      }
      return c.json({ ok: true });
    } catch (error) {
      return failed(c, error);
    }
  });

  app.all("/api/v1/play/*", (c) => apiError(c, "NOT_FOUND", "No such API route"));

  return app;
}
