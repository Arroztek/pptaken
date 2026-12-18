#!/usr/bin/env node
// Load check for audience questions (ADR-027): a room of phones behind one IP asks and votes while every socket
// receives the updates. Run it against a throwaway server, never a real one (it creates and deletes a page):
//   node scripts/load-questions.mjs http://localhost:8080 "<owner password>" [people=300]
// Needs Node 22+ (global WebSocket). The per-network limits allow 300 joins a minute, so wait between runs.
const [base = "http://localhost:8080", password, count = "300"] = process.argv.slice(2);
if (!password) {
  console.error('usage: node scripts/load-questions.mjs <url> "<owner password>" [people]');
  process.exit(1);
}
const people = Number(count);
const origin = new URL(base).origin;

async function call(method, path, { body, headers = {} } = {}) {
  const started = performance.now();
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      Origin: origin,
      "X-PPTaken-CSRF": "1",
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    ms: performance.now() - started,
    body: text.startsWith("{") ? JSON.parse(text) : {},
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
}

const times = [];
const statuses = new Map();
const note = (r) => {
  times.push(r.ms);
  statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  return r;
};

const login = await call("POST", "/api/v1/auth/login", { body: { password } });
if (!login.cookie) throw new Error(`sign-in failed: ${login.status}`);
const owner = { Cookie: login.cookie };
const made = await call("POST", "/api/v1/questions", {
  headers: owner,
  body: { title: "Load check" },
});
const qa = made.body.qa;
if (!qa) throw new Error(`could not open a page: ${made.status}`);

let frames = 0;
const sockets = [];
const room = await Promise.all(
  Array.from({ length: people }, async () => {
    const joined = note(await call("POST", "/api/v1/q/join", { body: { code: qa.code } }));
    const { ticket, sessionId } = joined.body;
    if (!ticket) return null;
    const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/ws/q`, { headers: { origin } });
    await new Promise((resolve) => {
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ v: 1, type: "auth", role: "audience", credential: ticket }));
        resolve();
      });
      ws.addEventListener("error", () => resolve());
    });
    ws.addEventListener("message", () => {
      frames += 1;
    });
    sockets.push(ws);
    return { sessionId, auth: { Authorization: `Participant ${ticket}` } };
  }),
);
const present = room.filter(Boolean);

const asked = [];
for (const [i, who] of present.slice(0, 40).entries()) {
  const r = note(
    await call("POST", `/api/v1/q/${who.sessionId}/questions`, {
      headers: who.auth,
      body: { text: `Load question number ${i}`, nonce: `load-${String(i).padStart(16, "0")}` },
    }),
  );
  if (r.body.question) asked.push(r.body.question.id);
}

await Promise.all(
  present.flatMap((who) =>
    asked.slice(0, 3).map(async (id) => {
      note(
        await call("PUT", `/api/v1/q/${who.sessionId}/questions/${id}/vote`, { headers: who.auth }),
      );
    }),
  ),
);
await new Promise((resolve) => setTimeout(resolve, 2000));

times.sort((a, b) => a - b);
const at = (p) => Math.round(times[Math.floor((times.length - 1) * p)] ?? 0);
console.log(`people connected: ${sockets.length}/${people}`);
console.log(`requests: ${times.length}  p50 ${at(0.5)} ms  p95 ${at(0.95)} ms  max ${at(1)} ms`);
console.log(`statuses: ${[...statuses].map(([s, n]) => `${s}×${n}`).join("  ")}`);
console.log(`frames received by the room: ${frames}`);

for (const ws of sockets) ws.close();
await call("DELETE", `/api/v1/questions/${qa.id}`, { headers: owner });
