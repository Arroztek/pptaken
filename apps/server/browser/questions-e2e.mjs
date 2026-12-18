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

    step = "a very long word breaks instead of widening the page";
    const long = `Is ${"x".repeat(40)} a word?`;
    await bo.locator("textarea").fill(long);
    await bo.locator("textarea").press("Enter");
    // The drawn text carries soft hyphens; the text itself is intact. Nothing scrolls sideways.
    const drawnIntact = ([selector, text]) =>
      [...document.querySelectorAll(selector)].some(
        (el) =>
          el.textContent.includes("\u00ad") && el.textContent.replaceAll("\u00ad", "") === text,
      );
    const noSideScroll = () => document.documentElement.scrollWidth <= window.innerWidth;
    for (const page of [ana, bo]) {
      await page.waitForFunction(drawnIntact, [".qa-text", long]);
      if (!(await page.evaluate(noSideScroll))) throw new Error("audience page scrolls sideways");
    }
    await presenter.waitForFunction(drawnIntact, [".pqh-text", long]);
    const drawerFits = await presenter.evaluate(() => {
      const body = document.querySelector(".pqh-body");
      return body.scrollWidth <= body.clientWidth;
    });
    if (!drawerFits) throw new Error("presenter drawer scrolls sideways");

    step = "a reorder waits for a pressed pointer, then slides";
    const order = (page) =>
      page.evaluate(() =>
        [...document.querySelectorAll(".qa-item .qa-text")].map((el) =>
          el.textContent.replaceAll("\u00ad", ""),
        ),
      );
    // ana votes the long question too: 1 vote each, the older first.
    await ana.locator(".qa-item", { hasText: "a word?" }).locator(".qa-vote").click();
    await bo
      .locator(".qa-item", { hasText: "a word?" })
      .locator(".qa-vote", { hasText: "1" })
      .waitFor();
    const firstButton = ana.locator(".qa-item").first().locator(".qa-vote");
    const box = await firstButton.boundingBox();
    await ana.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await ana.mouse.down();
    // bo's vote makes the long question overtake: ana holds it while her pointer is down.
    await bo.locator(".qa-item", { hasText: "a word?" }).locator(".qa-vote").click();
    await bo.waitForFunction(
      (text) =>
        document.querySelector(".qa-item .qa-text")?.textContent.replaceAll("\u00ad", "") === text,
      long,
    );
    await ana.waitForTimeout(600);
    if ((await order(ana))[0] !== "Will the slides be shared?")
      throw new Error("the list moved under a pressed pointer");
    // Released away from the button (no click): the reorder applies and slides.
    await ana.mouse.move(5, 5);
    await ana.mouse.up();
    // Mid-slide: the risen row is drawn with a running animation (the DOM order is already the true one).
    const animations = await ana.evaluate(async (text) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const first = () => document.querySelector(".qa-item");
      for (let i = 0; i < 300; i++) {
        if (first()?.querySelector(".qa-text").textContent.replaceAll("\u00ad", "") === text) break;
        await frame();
      }
      await frame();
      return first().getAnimations({ subtree: false }).length;
    }, long);
    if (animations === 0) throw new Error("the reorder did not animate");
    if ((await order(ana))[1] !== "Will the slides be shared?") throw new Error("wrong order");
    // The vote was not cast by the release.
    if (
      !(await ana
        .locator(".qa-item", { hasText: "Will the slides" })
        .locator(".qa-vote", { hasText: "1" })
        .count())
    )
      throw new Error("the release voted");

    step = "the room screen shows the long question inside the band";
    await drawer
      .locator(".pqh-item", { hasText: "a word?" })
      .getByRole("button", { name: "Show on screen" })
      .click();
    await player.waitForFunction(drawnIntact, ['[data-pptaken-qa-screen="question"] p', long]);
    const bandFits = await player.evaluate(() => {
      const band = document.querySelector('[data-pptaken-qa-screen="question"] > div');
      const r = band.getBoundingClientRect();
      return (
        r.left >= 0 && r.right <= window.innerWidth && band.scrollWidth <= band.clientWidth + 1
      );
    });
    if (!bandFits) throw new Error("the question band overflows");

    step = "panel page ends everything";
    const panel = await owner.newPage();
    await panel.goto(`${app}/questions/${qa.id}`);
    await panel.getByText("Will the slides be shared?").waitFor();
    await panel.waitForFunction(drawnIntact, [".qa-q__text", long]);
    if (!(await panel.evaluate(noSideScroll))) throw new Error("panel page scrolls sideways");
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
