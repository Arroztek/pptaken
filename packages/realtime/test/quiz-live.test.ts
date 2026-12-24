// SPDX-License-Identifier: Apache-2.0
// The phone's and the presenter's quiz logic, with a scripted server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "../dist/client.js";
import { type QuizAudienceState, startQuizAudience } from "../dist/quiz-audience.js";
import {
  type QuizHostState,
  type QuizInfo,
  roomFromQuiz,
  startQuizHost,
} from "../dist/quiz-host.js";
import { QUIZ_FINAL_DELAY_MS } from "../dist/quiz-motion.js";
import type { QuizPlayerState, QuizRoomState } from "../dist/quiz-protocol.js";

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: unknown[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
  open() {
    this.readyState = 1;
    this.onopen?.({});
    this.receive({ v: 1, type: "welcome" });
  }
  receive(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  drop(code = 1006, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const win = {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
  clearTimeout: (id: number) => clearTimeout(id),
} as never;

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; body: unknown; auth: string | null };

/** `routes` maps "METHOD path" to a reply, or to a function that makes it. */
function server(routes: Record<string, Reply | ((call: Call) => Reply)>) {
  const calls: Call[] = [];
  const impl = (async (path: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("Authorization"),
    };
    calls.push(call);
    const route = routes[`${call.method} ${path}`];
    const reply = typeof route === "function" ? route(call) : route;
    if (!reply) throw new TypeError("network");
    const body = reply.status === 204 ? null : JSON.stringify(reply.body ?? {});
    return new Response(body, {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, impl, routes };
}
const error = (status: number, code: string): Reply => ({
  status,
  body: { error: { code, message: "x" } },
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const socket = () => FakeSocket.all.at(-1) as FakeSocket;

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => vi.useRealTimers());

const player = (patch: Partial<QuizPlayerState> = {}): QuizPlayerState => ({
  title: "Ocean",
  phase: "lobby",
  step: 1,
  index: -1,
  total: 2,
  opensAt: null,
  closesAt: null,
  playerCount: 3,
  name: "Luna",
  question: null,
  choice: null,
  result: null,
  score: 0,
  rank: 1,
  ...patch,
});
const asked = (patch: Partial<QuizPlayerState> = {}) =>
  player({
    phase: "question",
    step: 2,
    index: 0,
    opensAt: Date.now() - 1000,
    closesAt: Date.now() + 19_000,
    question: { text: "?", options: ["a", "b"], seconds: 20 },
    ...patch,
  });

describe("quiz phone", () => {
  function start(over: Parameters<typeof server>[0] = {}, saved: string | null = null) {
    const store = new Map<string, string>(saved ? [["pptaken:quiz:g5n8", saved]] : []);
    let current: QuizPlayerState | null = saved ? player() : null;
    const srv = server({
      "POST /api/v1/play/join": {
        status: 200,
        body: { quizId: "q1", ticket: "tk", title: "Ocean", name: saved ? "Luna" : null },
      },
      "POST /api/v1/play/q1/player": () => {
        current = player();
        return { status: 201, body: {} };
      },
      "GET /api/v1/play/q1": () => ({ status: 200, body: { now: Date.now(), state: current } }),
      "POST /api/v1/play/q1/answer": { status: 200, body: {} },
      ...over,
    });
    const states: QuizAudienceState[] = [];
    const app = startQuizAudience({
      code: "g5n8",
      render: (s) => states.push(s),
      fetch: srv.impl,
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
      wsUrl: "ws://x/ws/quiz",
      WebSocketImpl: FakeSocket,
      win,
    });
    const last = () => states.at(-1) as QuizAudienceState;
    const push = (state: QuizPlayerState) =>
      socket().receive({ v: 1, type: "player", now: Date.now(), state });
    return { app, srv, store, last, push };
  }

  it("asks for a nickname, then plays; a reload comes back as the same player", async () => {
    const a = start();
    await settle();
    expect(a.last()).toMatchObject({ phase: "name", title: "Ocean" });
    expect(a.store.get("pptaken:quiz:g5n8")).toBe("tk");
    await a.app.actions.join("  ");
    expect(a.last().notice).toBe("invalid");
    await a.app.actions.join("Luna");
    expect(a.last()).toMatchObject({ phase: "playing", joining: false });

    const b = start({}, "tk");
    await settle();
    expect(b.srv.calls[0]?.body).toEqual({ code: "g5n8", ticket: "tk" });
    expect(b.last()).toMatchObject({ phase: "playing", player: { name: "Luna" } });
  });

  it("says when the nickname is taken", async () => {
    const { app, last } = start({ "POST /api/v1/play/q1/player": error(409, "NAME_TAKEN") });
    await settle();
    await app.actions.join("Luna");
    expect(last()).toMatchObject({ phase: "name", notice: "taken", joining: false });
  });

  it("answers once, not before the question opens, and only for the step on screen", async () => {
    const { app, srv, last, push } = start({}, "tk");
    await settle();
    socket().open();
    push(asked({ opensAt: Date.now() + 2000, closesAt: Date.now() + 22_000 }));
    expect(last().timing).toMatchObject({ moment: "ready", seconds: 2 });
    await app.actions.answer(1);
    const answers = () => srv.calls.filter((c) => c.path.endsWith("/answer"));
    expect(answers()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2100);
    expect(last().timing?.moment).toBe("open");
    const both = [app.actions.answer(1), app.actions.answer(0)];
    expect(last().sending).toBe(1);
    await Promise.all(both);
    expect(answers().map((c) => [c.body, c.auth])).toEqual([
      [{ step: 2, choice: 1 }, "Participant tk"],
    ]);
    expect(last()).toMatchObject({ sending: null, player: { choice: 1 } });
    await app.actions.answer(0);
    expect(answers()).toHaveLength(1);
  });

  it("says when the answer arrived late", async () => {
    const { app, last, push } = start(
      { "POST /api/v1/play/q1/answer": error(409, "PAUSED") },
      "tk",
    );
    await settle();
    socket().open();
    push(asked());
    await app.actions.answer(0);
    expect(last()).toMatchObject({ sending: null, notice: "late" });
  });

  it("tells the movement between rankings and holds the final place back during the podium", async () => {
    const { last, push } = start({}, "tk");
    await settle();
    socket().open();
    push(player({ phase: "scores", step: 4, index: 0, rank: 3 }));
    expect(last().movement).toBeNull();
    push(player({ phase: "scores", step: 7, index: 1, rank: 1 }));
    expect(last().movement).toBe(2);
    push(player({ phase: "podium", step: 10, index: 1, rank: 1 }));
    expect(last().suspense).toBe(true);
    await vi.advanceTimersByTimeAsync(QUIZ_FINAL_DELAY_MS + 10);
    expect(last().suspense).toBe(false);
  });

  it("keeps going over HTTP while the socket is down", async () => {
    const { srv, last } = start({}, "tk");
    await settle();
    socket().open();
    expect(last().connection).toBe("live");
    socket().drop();
    expect(last().connection).toBe("polling");
    srv.routes["GET /api/v1/play/q1"] = { status: 200, body: { now: Date.now(), state: asked() } };
    await vi.advanceTimersByTimeAsync(2600);
    expect(last().player?.phase).toBe("question");
  });

  it("removed can come back with another name; ended forgets the ticket", async () => {
    const { app, store, last } = start({}, "tk");
    await settle();
    socket().open();
    socket().receive({ v: 1, type: "removed" });
    expect(last()).toMatchObject({ phase: "removed", player: null });
    app.actions.again();
    expect(last().phase).toBe("name");
    await app.actions.join("Sol");
    await settle();
    socket().open();
    socket().receive({ v: 1, type: "ended" });
    expect(last().phase).toBe("gone");
    expect(store.size).toBe(0);
  });
});

const info = (patch: Partial<QuizInfo> = {}): QuizInfo => ({
  id: "q1",
  code: "g5n8",
  joinUrl: "http://x/play/g5n8",
  title: "Ocean",
  questions: [{ text: "?", options: ["a", "b"], correct: 1, seconds: 20 }],
  phase: "lobby",
  step: 1,
  index: -1,
  playerCount: 2,
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:30:00.000Z",
  showOnPhones: false,
  ...patch,
});

describe("quiz presenter", () => {
  function start(over: Parameters<typeof server>[0] = {}) {
    const srv = server({
      "GET /api/v1/quizzes/q1": { status: 200, body: { quiz: info() } },
      "POST /api/v1/quizzes/q1/ticket": { status: 200, body: { ticket: "host" } },
      "POST /api/v1/quizzes/q1/next": {
        status: 200,
        body: { quiz: info({ phase: "question", step: 2, index: 0 }) },
      },
      "DELETE /api/v1/quizzes/q1": { status: 204 },
      ...over,
    });
    const states: QuizHostState[] = [];
    const app = startQuizHost({
      quizId: "q1",
      role: "host",
      render: (s) => states.push(s),
      fetch: srv.impl,
      wsUrl: "ws://x/ws/quiz",
      WebSocketImpl: FakeSocket,
      win,
    });
    const last = () => states.at(-1) as QuizHostState;
    const push = (patch: Partial<QuizRoomState>) =>
      socket().receive({
        v: 1,
        type: "room",
        now: Date.now(),
        state: { ...roomFromQuiz(info(), null), ...patch },
      });
    const nexts = () => srv.calls.filter((c) => c.path.endsWith("/next")).map((c) => c.body);
    return { app, srv, last, push, nexts };
  }

  it("does not carry the right answer in the room while a question is open", () => {
    expect(
      roomFromQuiz(info({ phase: "question", step: 2, index: 0 }), null).question?.correct,
    ).toBeNull();
    expect(roomFromQuiz(info({ phase: "reveal", step: 3, index: 0 }), null).question?.correct).toBe(
      1,
    );
  });

  it("a double press moves one step, and nothing closes a question before it opens", async () => {
    const { app, last, push, nexts } = start();
    await settle();
    socket().open();
    expect(socket().sent).toEqual([{ v: 1, type: "auth", role: "host", credential: "host" }]);
    push({});
    await Promise.all([app.actions.next(), app.actions.next()]);
    expect(nexts()).toEqual([{ step: 1 }]);
    push({
      phase: "question",
      step: 2,
      index: 0,
      opensAt: Date.now() + 4000,
      closesAt: Date.now() + 24_000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(last().timing).toMatchObject({ moment: "ready", seconds: 3 });
    await app.actions.next();
    expect(nexts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3100);
    await app.actions.next();
    expect(nexts()).toEqual([{ step: 1 }, { step: 2 }]);
  });

  it("runs without the socket", async () => {
    const { app, last } = start();
    await settle();
    await app.actions.next();
    expect(last()).toMatchObject({
      connection: "polling",
      moving: false,
      room: { phase: "question", step: 2 },
    });
  });

  it("reports a change that was not saved, and clears it on the next one", async () => {
    const { app, srv, last } = start({ "PATCH /api/v1/quizzes/q1": error(500, "INTERNAL") });
    await settle();
    expect(await app.actions.save({ title: "New" })).toBe(false);
    expect(last().failed).toBe(true);
    srv.routes["PATCH /api/v1/quizzes/q1"] = {
      status: 200,
      body: { quiz: info({ title: "New" }) },
    };
    expect(await app.actions.save({ title: "New" })).toBe(true);
    expect(last()).toMatchObject({ failed: false, quiz: { title: "New" } });
  });

  it("ends, or finds out that it was ended", async () => {
    const a = start();
    await settle();
    await a.app.actions.end();
    expect(a.last()).toMatchObject({ phase: "ended", quiz: null, room: null });
    const b = start({ "GET /api/v1/quizzes/q1": error(404, "NOT_FOUND") });
    await settle();
    expect(b.last().phase).toBe("ended");
    const c = start();
    await settle();
    socket().open();
    socket().drop(4004, "ended");
    expect(c.last().phase).toBe("ended");
  });
});
