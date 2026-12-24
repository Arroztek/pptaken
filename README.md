# PPTaken

> **Your agent designs. You present.**

PPTaken is an open-source, self-hosted presentation **player**. An AI agent (such as Claude) creates
decks through [MCP](https://modelcontextprotocol.io); you present them from a URL, using your phone as
a clicker.

PPTaken does not try to be a slide designer. It is the stagehand behind the curtain.

> **Status: early, usable, pre-1.0.** The player, the MCP server, the owner panel, phone remote, offline
> presenting, export/import, PowerPoint import, interactive decks and public links (watch or present without an
> account) work today, with Docker or `npx pptaken`. Audience Q&A, quizzes and the hosted cloud are not built yet. Documentation:
> https://docs.pptaken.app. Roadmap:
> [`docs/foundation/07-roadmap-and-backlog.md`](docs/foundation/07-roadmap-and-backlog.md).

## What works today

- [Image attachments, local Garage, external S3 and migration](docs/guides/images-and-storage.md).
- Self-hosted with Docker Compose, SQLite and local Garage; works behind Dokploy, Coolify or Traefik.
- Or on your own computer with one command, no Docker: `npx pptaken`.
- MCP server so ChatGPT web and Claude (Desktop, web, Code) can create, update and list presentations, move them to the trash, and write live quizzes;
  sign-in with an access key or with OAuth.
- Sandboxed player with speaker notes, clock, overview, print and offline presenting.
- Phone remote (QR pairing with approval, laser pointer) that works on a local network.
- Export to a single HTML file or a `.pkn` archive; import of `.pkn` and PowerPoint (`.pptx`).
- Interactive decks (JavaScript) that only run after you allow them, plus fonts and libraries saved from the web.
- Public links: a read-only link anyone can watch, and a presenter link for presenting from another computer, with
  expiry, freezing a version and one-click turn-off (no account needed to open them).
- Audience questions: people scan a QR code, ask (with an optional name) and vote from their phones, live and with no
  account; you moderate, show one on the big screen, and it all deletes itself. Guide:
  [`docs/guides/audience-questions.md`](docs/guides/audience-questions.md).
- Live quiz: multiple-choice questions answered from phones, with a ranking and a podium on the big screen; nothing
  is kept. Guide: [`docs/guides/quiz.md`](docs/guides/quiz.md).

## Coming next

- Background service, auto-update and a tunnel helper for the `npx` version.

A hosted cloud service is planned for people who do not want to self-host. The open-source core stays
open: see [`docs/foundation/06-open-source-guide.md`](docs/foundation/06-open-source-guide.md).

## Try it on your computer with npx

Needs [Node.js](https://nodejs.org) 22 or newer (Windows, macOS or Linux; nothing is compiled):

```bash
npx pptaken
```

It prints the address (http://localhost:8080), a one-time install code and where your data is kept; `Ctrl+C` stops
it. Claude Code on the same computer can connect right away. ChatGPT web, Claude Desktop and claude.ai connect from the
cloud, so they need PPTaken on a public `https://` address (a server, a reverse proxy, or a tunnel you run yourself),
started with `--public-url`; `http://localhost` is not enough. Options (`--port`, `--data-dir`, `--host`, `--public-url`,
`--scripts off`, `backup`, `reset-password`, ...) and limits: [`docs/guides/npx.md`](docs/guides/npx.md).
Update with `npx pptaken@latest`.

## Connect ChatGPT on the web

Use an instance with a public HTTPS address and OAuth enabled, and a ChatGPT workspace that allows custom apps.

1. Open `/welcome` in PPTaken, select **ChatGPT** and copy the address ending in `/mcp`.
2. In ChatGPT, enable **Developer mode** under **Settings → Apps → Advanced settings**.
3. In **Apps**, create an app named **PPTaken**, paste the server URL and choose **OAuth**.
   Leave the client ID and secret blank. Sign in to PPTaken and allow access.
4. Select PPTaken in a new chat and ask: “List my presentations in PPTaken.”

## Install with Docker

The image is published at `ghcr.io/arroztek/pptaken` for `linux/amd64` and `linux/arm64` (VPS, Raspberry Pi,
Apple Silicon). Nothing is built on your machine:

```bash
git clone https://github.com/Arroztek/pptaken.git && cd pptaken
docker compose -f docker/compose.yaml -f docker/compose.standalone.yaml up -d
docker compose -f docker/compose.yaml logs pptaken   # prints the install code
```

Then open http://localhost:8080. Pin a release with `PPTAKEN_VERSION=0.1.0`. Update with
`docker compose -f docker/compose.yaml pull && docker compose -f docker/compose.yaml up -d`, and add
`-f docker/compose.standalone.yaml` to both commands when you started with it. Build from source by adding
`-f docker/compose.build.yaml` and `--build`. Behind Dokploy or Coolify use `docker/compose.yaml` alone. Details,
HTTPS and OAuth notes: [`docker/README.md`](docker/README.md). Releases: [`docs/releasing.md`](docs/releasing.md).

## Development

Requirements: Node.js 22+ and [pnpm](https://pnpm.io) 10.

```bash
pnpm install
pnpm check       # lint + typecheck + tests + build
pnpm --filter @pptaken/server dev
```

## Repository layout

| Path               | Purpose                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `apps/server`      | HTTP server composition (Hono)                                             |
| `apps/web`         | Owner panel (Svelte)                                                       |
| `packages/schema`  | Deck format (Apache-2.0)                                                   |
| `packages/player`  | Player engine (Apache-2.0)                                                 |
| `packages/ui`      | Design tokens, fonts and components                                        |
| `packages/pptaken` | The npm package `pptaken` (`npx pptaken`): one bundle of all of the above  |
| `docs/foundation`  | Foundational design documents                                              |
| `docs/adr`         | Architecture decision records                                              |

Every package under `packages/` is private and internal except `packages/pptaken`, the only one published to npm
([ADR-025](docs/adr/0025-npx-distribution.md)).

## License

The application is licensed under **AGPL-3.0-or-later** (see [`LICENSE`](LICENSE)). The deck format and
player engine packages are **Apache-2.0** (each carries its own `LICENSE`).
