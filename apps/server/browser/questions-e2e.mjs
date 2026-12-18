// SPDX-License-Identifier: AGPL-3.0-or-later
// Audience questions end to end (ADR-027), in Chromium, Firefox and WebKit, against the REAL server (built dist and
// built panel), a temp data dir and a random port. The owner shows the player, presses Q, and moderates from the
// presenter window; two fresh phone contexts with no cookies ask and vote; the panel page ends everything.
// Usage: pnpm build && node apps/server/browser/questions-e2e.mjs [chromium firefox webkit]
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
const dataDir = mkdtempSync(join(tmpdir(), "pptaken-questions-"));
const pptaken = await createServer(
  loadConfig({
    PPTAKEN_DATA_DIR: dataDir,
    PPTAKEN_PUBLIC_URL: app,
    PPTAKEN_LOG_LEVEL: "warn",
  }),
  { logSink: () => {} },
);
const http = serve({ fetch: pptaken.fetch, port, hostname: "::" });
pptaken.attach(http);

const setup = await fetch(`${app}/api/v1/setup`, {
  method: "POST",
  headers: { Origin: app, "X-PPTaken-CSRF": "1", "Content-Type": "application/json" },
  body: JSON.stringify({
    installCode: pptaken.installCode,
    password: "violet otter climbs 7 dunes",
  }),
});
if (setup.status !== 201) throw new Error(`setup: ${setup.status}`);
const [name, value] = setup.headers.get("set-cookie").split(";")[0].split(/=(.*)/);

const agent = {
  actor: "agent",
  workspaceId: "default",
  scopes: new Set(["decks:read", "decks:write"]),
  tokenId: "e2e",
};

let failed = false;
const wanted = process.argv.slice(2);
for (const [engine, type] of Object.entries({ chromium, firefox, webkit })) {
  if (wanted.length > 0 && !wanted.includes(engine)) continue;
  const errors = [];
  let step = "launch";
  let browser;
  try {
    browser = await type.launch();
    const watch = (page) => {
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => {
        if (m.type() !== "error") return;
        // Our own expected refusals once the page is deleted.
        if (/status of (401|404)/.test(m.text())) return;
        errors.push(m.text());
      });
    };
    const deck = await pptaken.services.core.createPresentation(agent, {
      title: `Questions ${engine}`,
      slides: [{ id: "intro", html: "<h1>Intro slide</h1>" }],
    });
    const id = deck.presentationId;

    const owner = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: "en-US",
    });
    await owner.addCookies([{ name, value, url: app }]);
    owner.on("page", watch);
    const player = await owner.newPage();
    step = "player";
    await player.goto(`${app}/p/${id}`);
    await player.locator('body[data-state="ready"]').waitFor();
    await player.waitForTimeout(500);
    step = "Q shows the join code";
    await player
      .locator("#stage")
      .focus()
      .catch(() => {});
    await player.keyboard.press("q");
    await player.locator('[data-pptaken-qa-screen="code"]').waitFor();
    const [qa] = (await (await owner.request.get(`${app}/api/v1/questions?deck=${id}`)).json())
      .sessions;

    step = "presenter window";
    const presenter = await owner.newPage();
    await presenter.goto(`${app}/p/${id}/presenter`);
    await presenter.locator("[data-pptaken-qa-button]").click();
    const drawer = presenter.locator("[data-pptaken-qa-drawer]");
    await drawer.waitFor();

    step = "phone asks";
    const phoneOptions =
      engine === "firefox" ? { viewport: { width: 390, height: 844 } } : devices["iPhone 13"];
    const open = async () => {
      const context = await browser.newContext({ ...phoneOptions, locale: "en-US" });
      context.on("page", watch);
      const page = await context.newPage();
      await page.goto(`${app}/q/${qa.code}`);
      await page.locator("textarea").waitFor();
      return page;
    };
    const ana = await open();
    const bo = await open();
    await ana.locator("textarea").fill("Will the slides be shared?");
    await ana.locator("textarea").press("Enter");
    await ana.getByText("Will the slides be shared?").first().waitFor();

    step = "live to the other phone and the presenter";
    await bo.getByText("Will the slides be shared?").waitFor();
    await drawer.getByText("Will the slides be shared?").waitFor();

    step = "vote";
    await bo.locator(".qa-vote").first().click();
    await ana.locator(".qa-vote", { hasText: "1" }).waitFor();

    step = "show on screen";
    await drawer.getByRole("button", { name: "Show on screen" }).click();
    await player.locator('[data-pptaken-qa-screen="question"]').waitFor();
    await player.getByText("Will the slides be shared?").waitFor();

    step = "panel page ends everything";
    const panel = await owner.newPage();
    await panel.goto(`${app}/questions/${qa.id}`);
    await panel.getByText("Will the slides be shared?").waitFor();
    await panel.getByRole("button", { name: "End and delete" }).first().click();
    await panel.getByRole("dialog").getByRole("button", { name: "End and delete" }).click();
    await ana.getByText("Questions are not open").waitFor();
    await player.locator("[data-pptaken-qa-screen]").waitFor({ state: "detached" });
    step = "done";
    if (errors.length > 0) throw new Error(`console errors:\n${errors.join("\n")}`);
    console.log(`${engine}: ok`);
  } catch (error) {
    failed = true;
    console.log(`${engine}: FAILED at "${step}": ${String(error.message).slice(0, 600)}`);
    for (const e of errors) console.log(`  console: ${e.slice(0, 300)}`);
  } finally {
    await browser?.close();
  }
}

http.closeAllConnections?.();
await new Promise((resolve) => http.close(resolve));
await pptaken.close();
rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
process.exit(failed ? 1 : 0);
