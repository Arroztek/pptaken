// SPDX-License-Identifier: AGPL-3.0-or-later
// Live quiz end to end (ADR-028) against the REAL server (built dist and built panel), a temp data dir and a random
// port: the owner's room screen runs the game, two fresh phone contexts with no cookies join and answer, up to the
// podium, and ending the quiz closes the phones. With SHOTS=<dir> it saves a picture of each step.
// Usage: pnpm build && node apps/server/browser/quiz-e2e.mjs [chromium firefox webkit]
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, devices, firefox, webkit } from "@playwright/test";
import { createServer } from "../dist/app.js";
import { loadConfig } from "../dist/config.js";

const freePort = () =>
  new Promise((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const port = await freePort();
const app = `http://localhost:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "pptaken-quiz-"));
const pptaken = await createServer(
  loadConfig({ PPTAKEN_DATA_DIR: dataDir, PPTAKEN_PUBLIC_URL: app, PPTAKEN_LOG_LEVEL: "warn" }),
  { logSink: () => {} },
);
const http = serve({ fetch: pptaken.fetch, port, hostname: "::" });
pptaken.attach(http);

const base = { Origin: app, "X-PPTaken-CSRF": "1", "Content-Type": "application/json" };
const setup = await fetch(`${app}/api/v1/setup`, {
  method: "POST",
  headers: base,
  body: JSON.stringify({
    installCode: pptaken.installCode,
    password: "violet otter climbs 7 dunes",
  }),
});
if (setup.status !== 201) throw new Error(`setup: ${setup.status}`);
const [name, value] = setup.headers.get("set-cookie").split(";")[0].split(/=(.*)/);
const api = async (method, path, body) => {
  const res = await fetch(`${app}${path}`, {
    method,
    headers: { ...base, Cookie: `${name}=${value}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
  return res.status === 204 ? undefined : res.json();
};

const shots = process.env.SHOTS;
let failed = false;
const wanted = process.argv.slice(2);
for (const [engine, type] of Object.entries({ chromium, firefox, webkit })) {
  if (wanted.length > 0 ? !wanted.includes(engine) : false) continue;
  const errors = [];
  let step = "launch";
  let browser;
  try {
    browser = await type.launch();
    const watch = (page) => {
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => {
        // Refusals after the quiz is destroyed are expected.
        if (m.type() === "error" && !/status of (401|404|409)/.test(m.text()))
          errors.push(m.text());
      });
    };
    const shot = async (page, label) => {
      if (shots) await page.screenshot({ path: join(shots, `${engine}-${label}.png`) });
    };

    const { quiz } = await api("POST", "/api/v1/quizzes", { title: "Final round" });
    const path = `/api/v1/quizzes/${quiz.id}`;
    await api("PATCH", path, {
      questions: [
        {
          text: "Which planet is closest to the Sun?",
          options: ["Venus", "Mercury", "Mars", "Earth"],
          correct: 1,
          seconds: 20,
        },
      ],
    });

    step = "screen";
    const owner = await browser.newContext({
      viewport: { width: 1440, height: 810 },
      locale: "en-US",
    });
    await owner.addCookies([{ name, value, url: app }]);
    const screen = await owner.newPage();
    watch(screen);
    await screen.goto(`${app}/quiz/${quiz.id}/screen`);

    step = "join";
    const phones = [];
    for (const nick of ["Ana", "Bo"]) {
      const context = await browser.newContext({
        ...devices["iPhone 13"],
        defaultBrowserType: undefined,
        ...(engine === "firefox" ? { isMobile: undefined } : {}),
        locale: "en-US",
      });
      const phone = await context.newPage();
      watch(phone);
      await phone.goto(`${app}/play/${quiz.code}`);
      await phone.locator("input").first().fill(nick);
      await phone.locator("input").first().press("Enter");
      await screen.getByText(nick, { exact: true }).waitFor();
      phones.push(phone);
    }
    await shot(screen, "1-lobby");
    await shot(phones[0], "2-phone-waiting");

    step = "question";
    const next = async () => {
      const current = (await api("GET", path)).quiz;
      await api("POST", `${path}/next`, { step: current.step });
    };
    await next();
    // By default a phone is a keypad: letters and shapes, never the question or the answers.
    const option = (page, letter) => page.getByRole("button", { name: new RegExp(`^${letter},`) });
    const noText = async (page, moment) => {
      const body = await page.locator("body").innerText();
      if (/planet|Mercury|Venus/i.test(body)) errors.push(`${moment}: the phone shows the text`);
    };
    await option(phones[0], "B").and(phones[0].locator(":enabled")).waitFor();
    await noText(phones[0], "question");
    await shot(screen, "3-question");
    await shot(phones[0], "4-phone-question");
    await option(phones[0], "B").click();
    await option(phones[1], "C").click();

    step = "reveal";
    await screen.waitForTimeout(1500);
    await shot(screen, "5-reveal");
    await noText(phones[0], "reveal");
    await shot(phones[0], "6-phone-right");

    step = "podium";
    await next();
    await screen.waitForTimeout(9000);
    await shot(screen, "7-podium");
    await shot(phones[0], "8-phone-final");

    step = "text on phones";
    await api("POST", `${path}/reset`);
    await api("PATCH", path, { showOnPhones: true });
    await next();
    await option(phones[0], "B").and(phones[0].locator(":enabled")).waitFor();
    await phones[0].getByText("Mercury").waitFor();
    await shot(phones[0], "8b-phone-with-text");

    step = "end";
    await api("DELETE", path);
    await phones[0].waitForTimeout(1000);
    await shot(phones[0], "9-phone-ended");
  } catch (error) {
    errors.push(`${step}: ${error.message}`);
  }
  await browser?.close();
  if (errors.length > 0) failed = true;
  console.log(
    `${engine}: ${errors.length === 0 ? "ok" : `FAILED\n  ${errors.slice(0, 6).join("\n  ")}`}`,
  );
}

await new Promise((resolve) => http.close(resolve));
await pptaken.close();
rmSync(dataDir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
