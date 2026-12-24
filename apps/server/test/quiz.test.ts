// SPDX-License-Identifier: AGPL-3.0-or-later
// ADR-028 on the server: the presenter runs the quiz with session + CSRF only; players join with a signed ticket and
// no cookie; the correct answer is not sent while a question is open; the server keeps the clock and the score; an
// abandoned quiz is destroyed after 30 minutes.
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { sweepQuizzes } from "../src/quiz.js";
import {
  createToken,
  freePort,
  type Harness,
  listen,
  makeHarness,
  mcpClient,
  ORIGIN,
  setupOwner,
} from "./helpers.js";

let h: Harness | undefined;
let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  await h?.cleanup();
  h = undefined;
});

const QUESTIONS = [
  { text: "2 + 2?", options: ["3", "4"], correct: 1, seconds: 20 },
  { text: "Sky?", options: ["Blue", "Green", "Red"], correct: 0, seconds: 10 },
];

async function setup(env: Record<string, string> = {}) {
  const hh = await makeHarness(env);
  h = hh;
  const cookie = await setupOwner(hh);
  const res = await hh.api("POST", "/api/v1/quizzes", { cookie, body: { title: "Finale" } });
  expect(res.status).toBe(201);
  const { quiz } = await res.json();
  const path = `/api/v1/quizzes/${quiz.id}`;
  const saved = await hh.api("PATCH", path, { cookie, body: { questions: QUESTIONS } });
  expect(saved.status).toBe(200);
  const next = async () => {
    const current = (await (await hh.api("GET", path, { cookie })).json()).quiz;
    const moved = await hh.api("POST", `${path}/next`, { cookie, body: { step: current.step } });
    expect(moved.status).toBe(200);
    return (await moved.json()).quiz;
  };
  return { h: hh, cookie, quiz, path, next };
}

async function join(hh: Harness, code: string, name?: string) {
  const res = await hh.api("POST", "/api/v1/play/join", { body: { code } });
  expect(res.status).toBe(200);
  const body = await res.json();
  const auth = { Authorization: `Participant ${body.ticket}` };
  const base = `/api/v1/play/${body.quizId}`;
  const named =
    name === undefined
      ? undefined
      : await hh.api("POST", `${base}/player`, { headers: auth, body: { name } });
  if (named) expect(named.status).toBe(200);
  return {
    ...body,
    auth,
    base,
    state: async () => (await (await hh.api("GET", base, { headers: auth })).json()).state,
    answer: async (step: number, choice: number) =>
      hh.api("POST", `${base}/answer`, { headers: auth, body: { step, choice } }),
  };
}

describe("presenter API", () => {
  it("refuses tokens, missing CSRF and foreign origins", async () => {
    const { h, cookie } = await setup();
    const { secret } = await createToken(h, cookie);
    const bearer = { Authorization: `Bearer ${secret}` };
    expect((await h.api("GET", "/api/v1/quizzes", { headers: bearer })).status).toBe(401);
    for (const headers of [{ "X-PPTaken-CSRF": "" }, { Origin: "https://evil.example" }]) {
      const res = await h.api("POST", "/api/v1/quizzes", { cookie, headers, body: {} });
      expect(res.status).toBe(403);
    }
  });

  it("validates questions, ignores a repeated click and locks editing while running", async () => {
    const { h, cookie, path, next } = await setup();
    const bad = await h.api("PATCH", path, {
      cookie,
      body: { questions: [{ text: "?", options: ["only"], correct: 0, seconds: 20 }] },
    });
    expect(bad.status).toBe(400);
    const started = await next();
    expect(started).toMatchObject({ phase: "question", index: 0 });
    const repeat = await h.api("POST", `${path}/next`, {
      cookie,
      body: { step: started.step - 1 },
    });
    expect((await repeat.json()).quiz).toMatchObject({ phase: "question", step: started.step });
    const edit = await h.api("PATCH", path, { cookie, body: { questions: [] } });
    expect(edit.status).toBe(409);
  });
});

describe("a whole game", () => {
  it("keeps the answer secret, scores on the server and ends on the podium", async () => {
    const { h, quiz, next } = await setup();
    const ana = await join(h, quiz.code, "Ana");
    const bo = await join(h, quiz.code, "Bo");

    const first = await next();
    // "Get ready": no answers yet.
    expect((await ana.answer(first.step, 1)).status).toBe(409);
    expect(JSON.stringify(await ana.state())).not.toContain("correct");
    h.clock.t += 4000 + 1000;
    expect((await ana.answer(first.step, 1)).status).toBe(200);
    // A second tap keeps the first answer.
    expect((await ana.answer(first.step, 0)).status).toBe(200);
    expect(await ana.state()).toMatchObject({ phase: "question", choice: 1, result: null });
    h.clock.t += 9000;
    // The last missing answer closes the question.
    expect((await bo.answer(first.step, 0)).status).toBe(200);
    expect(await ana.state()).toMatchObject({
      phase: "reveal",
      result: { correct: true, correctChoice: 1, points: 975 },
      score: 975,
      rank: 1,
    });
    expect(await bo.state()).toMatchObject({ result: { correct: false, points: 0 }, rank: 2 });

    expect((await next()).phase).toBe("scores");
    const second = await next();
    expect(second).toMatchObject({ phase: "question", index: 1 });
    // Time up closes it, for phones that only poll too.
    h.clock.t += 4000 + 10_000 + 1000;
    expect(await bo.state()).toMatchObject({ phase: "reveal", result: { points: 0 } });
    expect((await next()).phase).toBe("podium");
    expect(await ana.state()).toMatchObject({ phase: "podium", score: 975, rank: 1 });
  });

  it("refuses a taken nickname and tickets of another quiz", async () => {
    const { h, cookie, quiz } = await setup();
    const ana = await join(h, quiz.code, "José");
    const other = await join(h, quiz.code);
    const taken = await h.api("POST", `${other.base}/player`, {
      headers: other.auth,
      body: { name: "  jose " },
    });
    expect(taken.status).toBe(409);
    expect((await taken.json()).error.code).toBe("NAME_TAKEN");
    const second = (await (await h.api("POST", "/api/v1/quizzes", { cookie, body: {} })).json())
      .quiz;
    expect((await h.api("GET", `/api/v1/play/${second.id}`, { headers: ana.auth })).status).toBe(
      404,
    );
  });

  it("removes a player", async () => {
    const { h, cookie, quiz, path } = await setup();
    const ana = await join(h, quiz.code, "Ana");
    const socketTicket = await h.api("POST", `${path}/ticket`, { cookie, body: { role: "host" } });
    expect(socketTicket.status).toBe(200);
    const [player] = await h.server.services.storage.kysely
      .selectFrom("quiz_player")
      .select("id")
      .execute();
    const res = await h.api("DELETE", `${path}/players/${player?.id}`, { cookie });
    expect(res.status).toBe(204);
    expect(await ana.state()).toBeNull();
    const read = await (await h.api("GET", path, { cookie })).json();
    expect(read.room).toMatchObject({ phase: "lobby", playerCount: 0, roster: [] });
  });
});

describe("socket", () => {
  it("pushes the room to the screen and each player their own state", async () => {
    const port = await freePort();
    const { h, cookie, quiz, path, next } = await setup();
    const listening = await listen(h.server, port);
    const detach = h.server.attach(listening.node as import("node:http").Server);
    stop = async () => {
      detach();
      await listening.close();
    };
    const ana = await join(h, quiz.code, "Ana");
    const screen = await (
      await h.api("POST", `${path}/ticket`, { cookie, body: { role: "screen" } })
    ).json();
    const open = async (role: string, credential: string) => {
      const frames: any[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/quiz`, {
        origin: `http://127.0.0.1:${port}`,
      });
      ws.on("message", (data) => frames.push(JSON.parse(data.toString())));
      await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
      ws.send(JSON.stringify({ v: 1, type: "auth", role, credential }));
      const until = async (test: (f: any) => boolean) => {
        for (let i = 0; i < 200; i++) {
          const found = frames.find(test);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error(`no frame: ${JSON.stringify(frames)}`);
      };
      return { ws, frames, until };
    };
    const room = await open("screen", screen.ticket);
    const phone = await open("audience", ana.ticket);
    const lobby = await room.until((f) => f.type === "room");
    expect(lobby.state).toMatchObject({ phase: "lobby", names: ["Ana"], code: quiz.code });
    expect(lobby.state.roster).toBeUndefined();
    await next();
    const asked = await room.until((f) => f.state?.phase === "question");
    expect(asked.state.question.correct).toBeNull();
    const mine = await phone.until((f) => f.state?.phase === "question");
    expect(mine.state).toMatchObject({ name: "Ana", result: null });
    await h.api("DELETE", path, { cookie });
    await phone.until((f) => f.type === "ended");
    room.ws.close();
    phone.ws.close();
  });
});

describe("expiry and the switch", () => {
  it("destroys an abandoned quiz after 30 minutes", async () => {
    const { h, quiz } = await setup();
    h.clock.t += 29 * 60 * 1000;
    expect((await h.server.app.request(`${ORIGIN}/play/${quiz.code}`)).status).toBe(200);
    h.clock.t += 60 * 1000 + 1;
    expect((await h.server.app.request(`${ORIGIN}/play/${quiz.code}`)).status).toBe(404);
    await sweepQuizzes(h.server.services);
    const rows = await h.server.services.storage.kysely
      .selectFrom("quiz_session")
      .selectAll()
      .execute();
    expect(rows).toEqual([]);
  });

  it("is off with PPTAKEN_QUIZ=off", async () => {
    h = await makeHarness({ PPTAKEN_QUIZ: "off" });
    const cookie = await setupOwner(h);
    expect((await h.api("POST", "/api/v1/quizzes", { cookie, body: {} })).status).toBe(403);
    expect((await h.server.app.request(`${ORIGIN}/play/abcd`)).status).toBe(404);
  });
});

describe("agents (MCP)", () => {
  const agent = async (env: Record<string, string> = {}) => {
    const hh = await makeHarness(env);
    h = hh;
    const cookie = await setupOwner(hh);
    const { secret } = await createToken(hh, cookie);
    const server = await listen(hh.server);
    stop = server.close;
    return { h: hh, cookie, secret, ...(await mcpClient(server.base, secret)) };
  };

  it("writes a quiz that the owner finds in the panel, and cannot run it", async () => {
    const { h, cookie, call, secret } = await agent();
    const made = await call("save_quiz", { title: "From my agent", questions: QUESTIONS });
    const quiz = made.body;
    const path = `/api/v1/quizzes/${quiz.quiz_id}`;
    const seen = await (await h.api("GET", path, { cookie })).json();
    expect(seen.quiz.questions).toEqual(QUESTIONS);
    expect(quiz.url.endsWith(`/quiz/${quiz.quiz_id}`)).toBe(true);
    const run = await h.api("POST", `${path}/next`, {
      headers: { Authorization: `Bearer ${secret}` },
      body: { step: 0 },
    });
    expect(run.status).toBe(401);
  });

  it("offers no quiz tools while quizzes are off", async () => {
    const { client } = await agent({ PPTAKEN_QUIZ: "off" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).filter((n) => n.includes("quiz"))).toEqual([]);
  });
});

describe("what a phone is sent", () => {
  it("gets no text unless the presenter asks for it, and only in the lobby", async () => {
    const { h, cookie, quiz, path, next } = await setup();
    expect(quiz.showOnPhones).toBe(false);
    const ana = await join(h, quiz.code, "Ana");
    await next();
    for (let i = 0; i < 2; i++) {
      // The open question, then its reveal.
      const state = await ana.state();
      expect(state.question).toMatchObject({ text: "", options: ["", ""] });
      expect(JSON.stringify(state)).not.toContain("2 + 2");
      const busy = await h.api("PATCH", path, { cookie, body: { showOnPhones: true } });
      expect(busy.status).toBe(409);
      await next();
    }
    await h.api("POST", `${path}/reset`, { cookie });
    const on = await h.api("PATCH", path, { cookie, body: { showOnPhones: true } });
    expect((await on.json()).quiz.showOnPhones).toBe(true);
    await next();
    expect((await ana.state()).question).toMatchObject({ text: "2 + 2?", options: ["3", "4"] });
  });
});
