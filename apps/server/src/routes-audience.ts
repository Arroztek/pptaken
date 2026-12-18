// SPDX-License-Identifier: AGPL-3.0-or-later
// The audience side of questions (ADR-027): `GET /q/:code` (the page) and `/api/v1/q/*`. No account and no cookies:
// a signed per-page participant ticket in `Authorization`. These routes have their own limits, sized for a whole room
// behind one IP, and never use the panel's per-IP API limit.
//
// - A failed lookup (unknown, ended, expired, switch off) is always the same 404, byte for byte per language.
// - No IP is stored with a question; `/q/<code>` is redacted in logs (app.ts).
import { checkCsrf } from "@pptaken/auth-local";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Services } from "./context.js";
import { apiError, ownOrigin, publicOrigin } from "./http.js";
import {
  audienceQuestion,
  newParticipantId,
  type Participant,
  participantTicket,
  publishQuestion,
  verifyParticipant,
} from "./questions.js";
import { escapeHtml, playerPagePolicy } from "./routes-content.js";
import { jsonBody, qaError } from "./routes-questions.js";
import { langOf } from "./routes-share.js";

export const QA_MAX_BODY_BYTES = 4 * 1024;
const NONCE_TTL_MS = 10 * 60_000;
const MAX_NONCES = 5000;

const joinBody = z
  .object({ code: z.string().max(12), ticket: z.string().max(600).optional() })
  .strict();
const askBody = z
  .object({
    text: z.string().max(4000),
    name: z.string().max(400).optional(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
  })
  .strict();

const GONE = {
  en: {
    title: "Questions are not open",
    text: "This questions page is not open anymore. Ask the presenter for the new code.",
  },
  es: {
    title: "Las preguntas no están abiertas",
    text: "Esta página de preguntas ya no está abierta. Pide el código nuevo a quien presenta.",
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
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/_rt/audience.css"></head>
${body}</html>`;
}

const messagePage = (lang: "en" | "es", m: { title: string; text: string }) =>
  page(
    lang,
    m.title,
    `<body><main class="qa-message"><h1>${escapeHtml(m.title)}</h1><p>${escapeHtml(m.text)}</p></main></body>`,
  );

export function audienceRoutes(s: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  /** Answers already given, so a double tap or a retry does not ask twice. */
  const nonces = new Map<string, { at: number; body: unknown }>();

  const limited = (c: Context, ms: number) =>
    apiError(c, "RATE_LIMITED", "Too many requests", { retryAfterSec: Math.ceil(ms / 1000) });
  const gone = (c: Context) => apiError(c, "NOT_FOUND", "This questions page has ended");

  /** `null` when lookups from this IP (or instance-wide) are paused because of failed guesses. */
  async function byCode(c: Context<AppEnv>, code: string) {
    const ip = c.get("ip");
    if (!s.limits.qaFailuresPerIp.peek(ip).ok || !s.limits.qaFailures.peek("all").ok) return null;
    const session = s.config.questions ? await s.qa.byCode(code) : null;
    if (session === null) {
      s.limits.qaFailuresPerIp.take(ip);
      s.limits.qaFailures.take("all");
    }
    return { session };
  }

  app.get("/q/:code", async (c) => {
    const ip = c.get("ip");
    const lang = langOf(c.req.header("accept-language"));
    const headers = {
      "Content-Security-Policy": playerPagePolicy(c, s),
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      Vary: "Accept-Language",
    };
    const found = s.limits.qaPagesPerIp.take(ip).ok ? await byCode(c, c.req.param("code")) : null;
    if (found === null) return c.html(messagePage(lang, BUSY[lang]), 429, headers);
    if (found.session === null) return c.html(messagePage(lang, GONE[lang]), 404, headers);
    return c.html(
      page(
        lang,
        found.session.title || (lang === "es" ? "Preguntas" : "Questions"),
        `<body><main id="app" data-code="${escapeHtml(found.session.code)}"></main><script type="module" src="/_rt/audience-page.js"></script></body>`,
      ),
      200,
      headers,
    );
  });

  // Same-origin JSON only; the ticket is a header, so there is no ambient authority to forge.
  app.use("/api/v1/q/*", async (c, next) => {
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

  app.post("/api/v1/q/join", async (c) => {
    const rl = s.limits.qaJoinPerIp.take(c.get("ip"));
    if (!rl.ok) return limited(c, rl.retryAfterMs);
    const input = await jsonBody(c, joinBody);
    if (input instanceof Response) return input;
    const found = await byCode(c, input.code);
    if (found === null) return limited(c, 60_000);
    const { session } = found;
    if (session === null) return gone(c);
    const known = input.ticket === undefined ? null : verifyParticipant(s, input.ticket);
    const id = known?.sessionId === session.id ? known.participantId : newParticipantId();
    return c.json({
      sessionId: session.id,
      ticket: participantTicket(s, session, id),
      title: session.title,
      accepting: session.accepting,
    });
  });

  /** The participant named by the ticket, only for the page in the path. */
  function participant(c: Context<AppEnv>): Participant | null {
    const header = c.req.header("authorization") ?? "";
    if (!header.startsWith("Participant ") || !s.config.questions) return null;
    const who = verifyParticipant(s, header.slice("Participant ".length));
    return who?.sessionId === c.req.param("sid") ? who : null;
  }

  app.get("/api/v1/q/:sid", async (c) => {
    const who = participant(c);
    if (who === null) return gone(c);
    const ip = s.limits.qaReadPerIp.take(c.get("ip"));
    const own = s.limits.qaReadPerParticipant.take(who.participantId);
    if (!ip.ok || !own.ok) return limited(c, Math.max(ip.retryAfterMs, own.retryAfterMs));
    try {
      // Read `seq` first: a change that lands meanwhile shows up as a later frame, never as a silent miss.
      const seq = s.qaHub.seq(who.sessionId);
      const snapshot = await s.qa.snapshot(who.sessionId, who.participantId);
      return c.json({
        version: snapshot.session.version,
        seq,
        accepting: snapshot.session.accepting,
        questions: snapshot.questions.map((q) => ({
          ...q,
          createdAt: new Date(q.createdAt).toISOString(),
        })),
        voted: snapshot.voted,
      });
    } catch (error) {
      return qaError(c, error);
    }
  });

  app.post("/api/v1/q/:sid/questions", async (c) => {
    const who = participant(c);
    if (who === null) return gone(c);
    const input = await jsonBody(c, askBody);
    if (input instanceof Response) return input;
    const key = `${who.participantId}:${input.nonce}`;
    const seen = nonces.get(key);
    if (seen && s.clock.now() - seen.at < NONCE_TTL_MS) return c.json(seen.body as object);
    for (const [limiter, id] of [
      [s.limits.qaAskPerParticipant, who.participantId],
      [s.limits.qaAskPerIp, c.get("ip")],
      [s.limits.qaAskPerSession, who.sessionId],
    ] as const) {
      const rl = limiter.take(id);
      if (!rl.ok) return limited(c, rl.retryAfterMs);
    }
    try {
      const result = await s.qa.ask(who.sessionId, who.participantId, input);
      if (result.duplicate) {
        s.qaHub.votes(who.sessionId, result.question.id, result.question.votes);
      } else if (!result.concealed) {
        publishQuestion(s, result.question);
      }
      const body = {
        // Never null here: the core only returns questions this person may see (or a held stand-in).
        question: audienceQuestion(result.question, who.participantId),
        duplicate: result.duplicate,
      };
      if (nonces.size >= MAX_NONCES) nonces.delete(nonces.keys().next().value as string);
      nonces.set(key, { at: s.clock.now(), body });
      return c.json(body);
    } catch (error) {
      return qaError(c, error);
    }
  });

  const vote = async (c: Context<AppEnv>, on: boolean): Promise<Response> => {
    const who = participant(c);
    if (who === null) return gone(c);
    for (const [limiter, id] of [
      [s.limits.qaVotePerParticipant, who.participantId],
      [s.limits.qaVotePerIp, c.get("ip")],
      [s.limits.qaVotePerSession, who.sessionId],
    ] as const) {
      const rl = limiter.take(id);
      if (!rl.ok) return limited(c, rl.retryAfterMs);
    }
    const questionId = c.req.param("qid") ?? "";
    try {
      const result = await s.qa.vote(who.sessionId, who.participantId, questionId, on);
      if (result.changed) s.qaHub.votes(who.sessionId, questionId, result.votes);
      return c.json({ votes: result.votes, voted: on });
    } catch (error) {
      return qaError(c, error);
    }
  };
  app.put("/api/v1/q/:sid/questions/:qid/vote", (c) => vote(c, true));
  app.delete("/api/v1/q/:sid/questions/:qid/vote", (c) => vote(c, false));

  app.all("/api/v1/q/*", (c) => apiError(c, "NOT_FOUND", "No such API route"));

  return app;
}
