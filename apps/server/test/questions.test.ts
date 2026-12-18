// SPDX-License-Identifier: AGPL-3.0-or-later
// ADR-027 on the server: the presenter manages pages with session + CSRF only; the audience asks and votes with a
// signed ticket and no cookie; a whole room behind one IP works; dead pages answer one generic 404; changes reach
// `/ws/q` with the right view per role; expired pages are destroyed.
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  createToken,
  freePort,
  type Harness,
  listen,
  makeHarness,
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

async function setup(env: Record<string, string> = {}) {
  h = await makeHarness(env);
  const cookie = await setupOwner(h);
  const res = await h.api("POST", "/api/v1/questions", { cookie, body: { title: "Keynote" } });
  expect(res.status).toBe(201);
  const { qa } = await res.json();
  return { h, cookie, qa };
}

async function join(hh: Harness, code: string) {
  const res = await hh.api("POST", "/api/v1/q/join", { body: { code } });
  expect(res.status).toBe(200);
  const body = await res.json();
  const auth = { Authorization: `Participant ${body.ticket}` };
  return { ...body, auth };
}

let n = 0;
const nonce = () => `nonce-${String(++n).padStart(12, "0")}`;

const ask = (hh: Harness, who: any, text: string, name?: string, id = nonce()) =>
  hh.api("POST", `/api/v1/q/${who.sessionId}/questions`, {
    headers: who.auth,
    body: { text, nonce: id, ...(name === undefined ? {} : { name }) },
  });

describe("presenter API", () => {
  it("refuses tokens, missing CSRF and foreign origins", async () => {
    const { h, cookie } = await setup();
    const { secret } = await createToken(h, cookie);
    const bearer = { Authorization: `Bearer ${secret}` };
    expect((await h.api("GET", "/api/v1/questions", { headers: bearer })).status).toBe(401);
    for (const headers of [{ "X-PPTaken-CSRF": "" }, { Origin: "https://evil.example" }]) {
      const res = await h.api("POST", "/api/v1/questions", { cookie, headers, body: {} });
      expect(res.status).toBe(403);
    }
  });

  it("moderates, answers 304 while nothing changed, exports safely and destroys", async () => {
    const { h, cookie, qa } = await setup();
    const who = await join(h, qa.code);
    const asked = await (await ask(h, who, "=HYPERLINK(1) why?", "Ana")).json();
    const path = `/api/v1/questions/${qa.id}`;
    const first = await h.api("GET", path, { cookie });
    const etag = first.headers.get("etag") as string;
    expect((await first.json()).questions).toHaveLength(1);
    const again = await h.api("GET", path, { cookie, headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);
    const hidden = await h.api("PATCH", `${path}/items/${asked.question.id}`, {
      cookie,
      body: { status: "hidden" },
    });
    expect((await hidden.json()).question.status).toBe("hidden");
    const csv = await (await h.api("GET", `${path}/export.csv`, { cookie })).text();
    expect(csv).toContain(`"'=HYPERLINK(1) why?","Ana"`);
    expect((await h.api("DELETE", path, { cookie })).status).toBe(204);
    expect((await h.api("GET", path, { cookie })).status).toBe(404);
    expect((await h.api("GET", `/api/v1/q/${who.sessionId}`, { headers: who.auth })).status).toBe(
      404,
    );
    const audit = h.logs.join("\n");
    expect(audit).not.toContain("HYPERLINK");
    expect(audit).not.toContain(qa.code === "" ? "x" : `/q/${qa.code}`);
  });
});

describe("audience API", () => {
  it("serves a room behind one IP while limiting each person", async () => {
    const { h, qa } = await setup();
    for (let i = 0; i < 15; i++) {
      const who = await join(h, qa.code);
      expect((await ask(h, who, `Question number ${i}`)).status).toBe(200);
    }
    const eager = await join(h, qa.code);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await ask(h, eager, `Mine ${i} again`)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("counts one vote per person and ignores a retried question", async () => {
    const { h, qa } = await setup();
    const ana = await join(h, qa.code);
    const bo = await join(h, qa.code);
    const id = nonce();
    const first = await (await ask(h, ana, "Is it open source?", undefined, id)).json();
    const retry = await (await ask(h, ana, "Is it open source?", undefined, id)).json();
    expect(retry).toEqual(first);
    const vote = `/api/v1/q/${bo.sessionId}/questions/${first.question.id}/vote`;
    for (let i = 0; i < 2; i++) await h.api("PUT", vote, { headers: bo.auth });
    const snapshot = await (
      await h.api("GET", `/api/v1/q/${bo.sessionId}`, { headers: bo.auth })
    ).json();
    expect(snapshot.questions).toMatchObject([{ votes: 1, name: null, mine: false }]);
    expect(snapshot.voted).toEqual([first.question.id]);
    expect(await (await h.api("DELETE", vote, { headers: bo.auth })).json()).toEqual({
      votes: 0,
      voted: false,
    });
  });

  it("refuses a ticket of another page, forged tickets and cross-site writes", async () => {
    const { h, cookie, qa } = await setup();
    const other = (await (await h.api("POST", "/api/v1/questions", { cookie, body: {} })).json())
      .qa;
    const who = await join(h, qa.code);
    for (const [path, headers] of [
      [`/api/v1/q/${other.id}`, who.auth],
      [`/api/v1/q/${qa.id}`, { Authorization: `${who.auth.Authorization}x` }],
      [`/api/v1/q/${qa.id}`, {}],
    ] as const) {
      expect((await h.api("GET", path, { headers })).status).toBe(404);
    }
    const csrf = await h.api("POST", `/api/v1/q/${qa.id}/questions`, {
      headers: { ...who.auth, Origin: "https://evil.example" },
      body: { text: "Hello there", nonce: nonce() },
    });
    expect(csrf.status).toBe(403);
  });

  it("answers one generic page for dead codes, pauses guessing and honours the switch", async () => {
    const { h, qa } = await setup();
    const open = await h.server.app.request(`${ORIGIN}/q/${qa.code.toUpperCase()}`);
    expect(open.status).toBe(200);
    expect(await open.text()).toContain(`data-code="${qa.code}"`);
    const dead = async (code: string) => {
      const r = await h.server.app.request(`${ORIGIN}/q/${code}`);
      return { status: r.status, body: await r.text() };
    };
    const one = await dead("zzzz");
    expect(one.status).toBe(404);
    expect(await dead("not-a-code")).toEqual(one);
    for (let i = 0; i < 105; i++) await dead("zzzz");
    expect((await dead(qa.code)).status).toBe(429);
  });

  it("is off with PPTAKEN_QUESTIONS=off", async () => {
    h = await makeHarness({ PPTAKEN_QUESTIONS: "off" });
    const cookie = await setupOwner(h);
    expect((await h.api("POST", "/api/v1/questions", { cookie, body: {} })).status).toBe(403);
    expect((await h.server.app.request(`${ORIGIN}/q/abcd`)).status).toBe(404);
  });
});

describe("questions someone may not see", () => {
  it("answers a repeat with a held stand-in and leaves the original untouched", async () => {
    const { h, cookie, qa } = await setup();
    const ana = await join(h, qa.code);
    const bo = await join(h, qa.code);
    const first = await (await ask(h, ana, "Why the rename?", "Ana")).json();
    const path = `/api/v1/questions/${qa.id}`;
    await h.api("PATCH", `${path}/items/${first.question.id}`, {
      cookie,
      body: { status: "hidden" },
    });
    for (const who of [ana, bo]) {
      const again = await (await ask(h, who, "why the rename")).json();
      expect(again).toMatchObject({ duplicate: false, question: { held: true, votes: 0 } });
      expect(Object.keys(again.question).sort()).toEqual(Object.keys(first.question).sort());
    }
    const { questions } = await (await h.api("GET", path, { cookie })).json();
    expect(questions).toMatchObject([{ status: "hidden", name: "Ana", text: "Why the rename?" }]);
  });
});

describe("expiry", () => {
  it("destroys an idle page after two hours", async () => {
    const { h, cookie, qa } = await setup();
    h.clock.t += 2 * 60 * 60 * 1000 + 1;
    expect((await h.server.app.request(`${ORIGIN}/q/${qa.code}`)).status).toBe(404);
    const { sweepQuestions } = await import("../src/questions.js");
    await sweepQuestions(h.server.services);
    expect(
      await h.server.services.storage.kysely.selectFrom("qa_session").selectAll().execute(),
    ).toEqual([]);
    // The panel session is older than the sweep but still valid.
    expect((await (await h.api("GET", "/api/v1/questions", { cookie })).json()).sessions).toEqual(
      [],
    );
  });
});

describe("/ws/q", () => {
  async function socket(port: number, origin: string, role: string, credential: string) {
    const frames: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/q`, { origin });
    let closed = 0;
    ws.on("message", (data) => frames.push(JSON.parse(data.toString())));
    ws.on("close", (code) => {
      closed = code;
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ v: 1, type: "auth", role, credential }));
    const until = async (test: () => boolean) => {
      for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(test()).toBe(true);
    };
    const of = (type: string) => frames.filter((f) => f.type === type);
    await until(() => of("welcome").length === 1);
    return { ws, frames, of, until, closed: () => closed };
  }

  it("pushes questions, batched votes and the screen, then ends", async () => {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    h = await makeHarness({ PPTAKEN_PUBLIC_URL: origin });
    const hh = h;
    const listening = await listen(hh.server, port);
    const detach = hh.server.attach(listening.node as import("node:http").Server);
    stop = async () => {
      detach();
      await listening.close();
    };
    const req = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method,
        headers: {
          Origin: origin,
          "X-PPTaken-CSRF": "1",
          "Content-Type": "application/json",
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const setupRes = await req(
      "POST",
      "/api/v1/setup",
      {},
      {
        installCode: hh.server.installCode,
        password: "violet otter climbs 7 dunes",
      },
    );
    const cookie = (setupRes.headers.get("set-cookie") ?? "").split(";")[0] as string;
    const { qa } = await (await req("POST", "/api/v1/questions", { cookie }, {})).json();
    const path = `/api/v1/questions/${qa.id}`;
    const ticketOf = async (role: string) =>
      (await (await req("POST", `${path}/ticket`, { cookie }, { role })).json()).ticket;
    const who = await (await req("POST", "/api/v1/q/join", {}, { code: qa.code })).json();
    const auth = { Authorization: `Participant ${who.ticket}` };

    const audience = await socket(port, origin, "audience", who.ticket);
    const host = await socket(port, origin, "host", await ticketOf("host"));
    const screen = await socket(port, origin, "screen", await ticketOf("screen"));

    const base = `/api/v1/q/${qa.id}/questions`;
    const link = await (
      await req("POST", base, auth, { text: "see spam.example.com", nonce: nonce() })
    ).json();
    const real = await (
      await req("POST", base, auth, { text: "What is next?", nonce: nonce() })
    ).json();
    await req("PUT", `${base}/${real.question.id}/vote`, auth);
    await audience.until(() => audience.of("votes").length === 1);
    expect(audience.of("q").map((f) => f.q.held)).toEqual([true, false]);
    expect(host.of("q").map((f) => f.q.status)).toEqual(["held", "visible"]);

    await req("PATCH", `${path}/items/${link.question.id}`, { cookie }, { status: "hidden" });
    await audience.until(() => audience.of("q-remove").length === 1);
    await req(
      "PUT",
      `${path}/screen`,
      { cookie },
      {
        show: "question",
        questionId: real.question.id,
      },
    );
    await screen.until(() => screen.of("screen").some((f) => f.question?.text === "What is next?"));
    expect(screen.of("q")).toEqual([]);
    const second = await (await req("POST", "/api/v1/q/join", {}, { code: qa.code })).json();
    await req("PUT", `${base}/${real.question.id}/vote`, {
      Authorization: `Participant ${second.ticket}`,
    });
    await screen.until(() => screen.of("screen").some((f) => f.question?.votes === 2));
    const seqs = audience.frames.filter((f) => f.seq !== undefined).map((f) => f.seq);
    expect(seqs.slice(1)).toEqual(seqs.slice(1).map((_, i) => (seqs[1] as number) + i));

    await req("DELETE", path, { cookie });
    await audience.until(() => audience.closed() === 4004);
    await screen.until(() => screen.of("ended").length === 1);
  });
});
