// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's side of the live quiz (ADR-028, docs/spec/quiz.md): owner session + CSRF. No MCP access.
// Mounted at `/` before the panel API router, whose catch-all would otherwise answer these paths.
import { checkCsrf } from "@pptaken/auth-local";
import { DEFAULT_WORKSPACE_ID, ownerPrincipal } from "@pptaken/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Services } from "./context.js";
import { apiError, ownOrigin, publicOrigin } from "./http.js";
import { quizSocketTicket, quizView, roomState } from "./quiz.js";
import { jsonBody, qaError } from "./routes-questions.js";
import { ownerSession } from "./session.js";

const createBody = z.object({ title: z.string().max(200).optional() }).strict();
const updateBody = z
  .object({
    title: z.string().max(200).optional(),
    questions: z.array(z.unknown()).optional(),
    showOnPhones: z.boolean().optional(),
  })
  .strict();
const nextBody = z.object({ step: z.number().int().min(0) }).strict();
const ticketBody = z.object({ role: z.enum(["host", "screen"]) }).strict();

export function quizRoutes(s: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const owner = ownerPrincipal(DEFAULT_WORKSPACE_ID);
  const base = "/api/v1/quizzes";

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
    if (!s.config.quiz) {
      return apiError(c, "FORBIDDEN", "Quizzes are turned off on this server");
    }
    c.header("Cache-Control", "no-store");
    await next();
    return undefined;
  }
  app.use(base, guard);
  app.use(`${base}/*`, guard);

  const call = (c: Context<AppEnv>) => ({ ip: c.get("ip"), requestId: c.get("requestId") });
  const view = (c: Context<AppEnv>, quiz: Parameters<typeof quizView>[1]) =>
    quizView(s, quiz, publicOrigin(c, s.config));
  const run = async (c: Context<AppEnv>, work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (error) {
      return qaError(c, error);
    }
  };

  app.get(base, (c) =>
    run(c, async () => {
      const quizzes = [];
      for (const quiz of await s.quizzes.list(owner)) quizzes.push(await view(c, quiz));
      return c.json({ quizzes });
    }),
  );

  app.post(base, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, createBody);
      if (input instanceof Response) return input;
      const quiz = await s.quizzes.create(owner, input, call(c));
      return c.json({ quiz: await view(c, quiz) }, 201);
    }),
  );

  app.get(`${base}/:id`, (c) =>
    run(c, async () => {
      const quiz = await s.quizzes.get(owner, c.req.param("id"));
      // The room too, so the presenter can run the quiz when WebSockets are blocked.
      const data = await s.quizzes.data(quiz.id);
      const room = data === null ? null : roomState(data, "host", publicOrigin(c, s.config));
      return c.json({ quiz: await view(c, quiz), now: s.clock.now(), room });
    }),
  );

  app.patch(`${base}/:id`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, updateBody);
      if (input instanceof Response) return input;
      const quiz = await s.quizzes.update(owner, c.req.param("id"), input);
      await s.quizRunner.publish(quiz.id);
      return c.json({ quiz: await view(c, quiz) });
    }),
  );

  app.post(`${base}/:id/next`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, nextBody);
      if (input instanceof Response) return input;
      const quiz = await s.quizzes.next(owner, c.req.param("id"), input.step);
      s.quizRunner.schedule(quiz);
      await s.quizRunner.publish(quiz.id);
      return c.json({ quiz: await view(c, quiz) });
    }),
  );

  app.post(`${base}/:id/reset`, (c) =>
    run(c, async () => {
      const quiz = await s.quizzes.reset(owner, c.req.param("id"));
      s.quizRunner.cancel(quiz.id);
      await s.quizRunner.publish(quiz.id);
      return c.json({ quiz: await view(c, quiz) });
    }),
  );

  app.delete(`${base}/:id/players/:pid`, (c) =>
    run(c, async () => {
      const id = c.req.param("id");
      const player = c.req.param("pid");
      await s.quizzes.kick(owner, id, player);
      for (const m of s.quizHub.members(id)) {
        if (m.role === "audience" && m.participant === player) {
          s.quizHub.send(m, JSON.stringify({ v: 1, type: "removed" }));
        }
      }
      // The one still missing may have been the last answer the question was waiting for.
      if (!(await s.quizRunner.settle(id))) await s.quizRunner.publish(id);
      return c.body(null, 204);
    }),
  );

  app.post(`${base}/:id/ticket`, (c) =>
    run(c, async () => {
      const input = await jsonBody(c, ticketBody);
      if (input instanceof Response) return input;
      const quiz = await s.quizzes.get(owner, c.req.param("id"));
      return c.json({ ticket: quizSocketTicket(s, input.role, quiz.id) });
    }),
  );

  app.delete(`${base}/:id`, (c) =>
    run(c, async () => {
      const id = c.req.param("id");
      await s.quizzes.end(owner, id, call(c));
      s.quizRunner.end(id);
      return c.body(null, 204);
    }),
  );

  return app;
}
