// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's side of audience questions (ADR-027, docs/spec/questions.md): owner session + CSRF.
// Mounted at `/` before the panel API router, whose catch-all would otherwise answer these paths.
import { checkCsrf } from "@pptaken/auth-local";
import { DEFAULT_WORKSPACE_ID, isDomainError, ownerPrincipal } from "@pptaken/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Services } from "./context.js";
import { apiError, ownOrigin, publicOrigin } from "./http.js";
import {
  hostQuestion,
  publishQuestion,
  publishScreen,
  sessionView,
  socketTicket,
} from "./questions.js";
import { ownerSession } from "./session.js";

const startBody = z
  .object({ deckId: z.string().max(40).optional(), title: z.string().max(200).optional() })
  .strict();
const updateBody = z
  .object({
    accepting: z.boolean().optional(),
    review: z.boolean().optional(),
    title: z.string().max(200).optional(),
  })
  .strict();
const screenBody = z
  .object({ show: z.enum(["none", "code", "question"]), questionId: z.string().max(40).optional() })
  .strict();
const moderateBody = z
  .object({ status: z.enum(["visible", "hidden"]).optional(), answered: z.boolean().optional() })
  .strict();
const ticketBody = z.object({ role: z.enum(["host", "screen"]) }).strict();

/** Spreadsheet programs run cells that start like a formula. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** `LIMIT_EXCEEDED` and paused are 409 with their own code; the rest follow the panel API. */
export function qaError(c: Context, error: unknown): Response {
  if (!isDomainError(error)) throw error;
  if (error.code === "NOT_FOUND") return apiError(c, "NOT_FOUND", error.message);
  if (error.code === "VALIDATION_ERROR") return apiError(c, "VALIDATION_ERROR", error.message);
  if (error.code === "LIMIT_EXCEEDED") return apiError(c, "LIMIT_EXCEEDED", error.message);
  if (error.code === "REVISION_CONFLICT") return apiError(c, "PAUSED", error.message);
  if (error.code === "FORBIDDEN_ACTOR") return apiError(c, "FORBIDDEN", error.message);
  throw error;
}

export async function jsonBody<T extends z.ZodType>(
  c: Context,
  schema: T,
): Promise<z.infer<T> | Response> {
  let raw: unknown;
  try {
    const text = await c.req.text();
    raw = text === "" ? {} : JSON.parse(text);
  } catch {
    return apiError(c, "VALIDATION_ERROR", "The request body is not valid JSON");
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : apiError(c, "VALIDATION_ERROR", "Invalid request body");
}

export function questionRoutes(s: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const owner = ownerPrincipal(DEFAULT_WORKSPACE_ID);
  const base = "/api/v1/questions";

  async function guard(
    c: Context<AppEnv>,
    next: () => Promise<void>,
  ): Promise<Response | undefined> {
    const rl = s.limits.apiPerIp.take(c.get("ip"));
    if (!rl.ok) {
      return apiError(c, "RATE_LIMITED", "Too many requests", {
        retryAfterSec: Math.ceil(rl.retryAfterMs / 1000),
      });
    }
    const csrf = checkCsrf({
      method: c.req.method,
      header: (n) => c.req.header(n),
      allowedOrigins: [publicOrigin(c, s.config), ownOrigin(c, s.config)],
    });
    if (!csrf.ok) return apiError(c, "FORBIDDEN", "Cross-site request refused");
    if ((await ownerSession(c, s)) === null) {
      return apiError(c, "UNAUTHENTICATED", "Sign in first");
    }
    if (!s.config.questions) {
      return apiError(c, "FORBIDDEN", "Audience questions are turned off on this server");
    }
    c.header("Cache-Control", "no-store");
    await next();
    return undefined;
  }
  app.use(base, guard);
  app.use(`${base}/*`, guard);

  const call = (c: Context<AppEnv>) => ({ ip: c.get("ip"), requestId: c.get("requestId") });
  const origin = (c: Context<AppEnv>) => publicOrigin(c, s.config);
  const run = async (c: Context<AppEnv>, work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (error) {
      return qaError(c, error);
    }
  };

  app.get(base, (c) =>
    run(c, async () => {
      const sessions = await s.qa.list(owner, c.req.query("deck"));
      const views = [];
      for (const session of sessions) views.push(await sessionView(s, session, origin(c)));
      return c.json({ sessions: views });
    }),
  );

  app.post(base, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, startBody);
      if (input instanceof Response) return input;
      if (input.deckId !== undefined) {
        const deck = await s.storage.decks.get(DEFAULT_WORKSPACE_ID, input.deckId);
        if (deck === null || deck.deletedAt !== null) {
          return apiError(c, "NOT_FOUND", "Presentation not found");
        }
      }
      const { session, created } = await s.qa.start(owner, input, call(c));
      return c.json({ qa: await sessionView(s, session, origin(c)) }, created ? 201 : 200);
    }),
  );

  app.get(`${base}/:id`, (c) =>
    run(c, async () => {
      const session = await s.qa.get(owner, c.req.param("id"));
      const etag = `"${session.version}"`;
      c.header("ETag", etag);
      if (c.req.header("if-none-match") === etag) return c.body(null, 304);
      const questions = await s.qa.questions(owner, session.id);
      return c.json({
        qa: await sessionView(s, session, origin(c)),
        version: session.version,
        questions: questions.map(hostQuestion),
      });
    }),
  );

  app.patch(`${base}/:id`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, updateBody);
      if (input instanceof Response) return input;
      const session = await s.qa.update(owner, c.req.param("id"), input);
      s.qaHub.state(session.id, session.accepting, session.review);
      return c.json({ qa: await sessionView(s, session, origin(c)) });
    }),
  );

  app.post(`${base}/:id/code`, (c) =>
    run(c, async () => {
      const session = await s.qa.rotateCode(owner, c.req.param("id"));
      await publishScreen(s, session, origin(c));
      return c.json({ qa: await sessionView(s, session, origin(c)) });
    }),
  );

  app.put(`${base}/:id/screen`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, screenBody);
      if (input instanceof Response) return input;
      const session = await s.qa.setScreen(owner, c.req.param("id"), input);
      await publishScreen(s, session, origin(c));
      return c.json({ qa: await sessionView(s, session, origin(c)) });
    }),
  );

  app.patch(`${base}/:id/items/:qid`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, moderateBody);
      if (input instanceof Response) return input;
      const result = await s.qa.moderate(owner, c.req.param("id"), c.req.param("qid"), input);
      publishQuestion(s, result.question);
      await publishScreen(s, result.session, origin(c));
      return c.json({ question: hostQuestion(result.question) });
    }),
  );

  app.post(`${base}/:id/ticket`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, ticketBody);
      if (input instanceof Response) return input;
      const session = await s.qa.get(owner, c.req.param("id"));
      return c.json({ ticket: socketTicket(s, input.role, session.id) });
    }),
  );

  app.get(`${base}/:id/export.csv`, (c) =>
    run(c, async () => {
      const questions = await s.qa.questions(owner, c.req.param("id"));
      const rows = questions.map((q) =>
        [
          csvCell(q.text),
          csvCell(q.name ?? ""),
          String(q.votes),
          q.status,
          q.answeredAt === null ? "no" : "yes",
          new Date(q.createdAt).toISOString(),
        ].join(","),
      );
      const csv = `\ufeffquestion,name,votes,status,answered,asked_at\r\n${rows.join("\r\n")}\r\n`;
      return c.body(csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="questions.csv"',
      });
    }),
  );

  app.delete(`${base}/:id`, (c) =>
    run(c, async () => {
      const id = c.req.param("id");
      await s.qa.end(owner, id, call(c));
      s.qaHub.end(id);
      return c.body(null, 204);
    }),
  );

  return app;
}
