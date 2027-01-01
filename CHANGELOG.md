# Changelog

All notable changes to PPTaken are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0.0, minor releases may contain breaking
changes; they are always listed under "Changed" or "Removed". See [`docs/releasing.md`](docs/releasing.md).

## [Unreleased]

## [0.3.2] - 2027-01-01

### Fixed

- The `LICENSE` files carried a paragraph that belongs to the website ("covers the source code of this website only").
  They now hold the plain MIT text. The `0.3.1` npm package still contains that paragraph.

## [0.3.1] - 2027-01-01

### Changed

- **PPTaken is now released under the MIT License.** It replaces AGPL-3.0-or-later for the application and
  Apache-2.0 for the deck format, player and remote-control packages. Versions up to 0.3.0 keep the licences they
  were published with.

## [0.3.0] - 2026-12-30

### Changed

- **Docker Compose now stores files in a private local [Garage](https://garagehq.deuxfleurs.fr/) by default** and
  builds that second service from `docker/garage/`, so deploy from a checkout of the repository (Docker Compose 2.24.4
  or newer). Before upgrading a Compose instance, run `pptaken backup` and leave room for a second copy of the files:
  the first start copies and verifies them, and keeps the originals. To stay on local files set
  `PPTAKEN_STORAGE_DRIVER=filesystem`. `npx pptaken` and the image run on its own still use local files.
  See [`docs/guides/images-and-storage.md`](docs/guides/images-and-storage.md).

### Fixed

- ChatGPT web can sign in with OAuth, and connection status is shown per agent.
- The documentation links printed by `npx pptaken` point to `https://docs.pptaken.app`.

### Added

- Images attached in chat or embedded in a deck (`data:` URIs, including Claude artifacts) are checked, optimized and
  stored with the presentation.
- External S3-compatible storage, verified migration between providers (`pptaken migrate-blobs`) and backups that
  include remote files.
- Phone remote: one-handed controls for either hand, a two-button clicker mode and a preview of the next slide beside
  your notes.
- Guided connection steps for each AI agent.
- Live quiz (ADR-028, `docs/spec/quiz.md`). The presenter writes multiple-choice questions under **Tools › Quiz**;
  people scan a QR code or open `/play/<code>`, pick a nickname and answer from their phones. The room screen shows the
  countdown, the answers, the ranking and a podium. Nothing is kept: ending the quiz deletes it, and so do 30 minutes
  without activity.
- Quiz phones show only the answer buttons and are not sent the text; **Show the questions on phones** turns it on per
  quiz (migration `0011_quiz_phones`, `show_on_phones` over MCP).
- MCP tools `save_quiz` and `get_quiz` (scope `quiz:draft`): an agent can write a live quiz; only the owner runs it.
- `PPTAKEN_QUIZ=on|off` (default `on`) and migration `0010_quiz`.

## [0.2.1] - 2026-12-19

### Changed

- The npm package homepage now points to `https://pptaken.app`.

## [0.2.0] - 2026-12-18

### Fixed

- Restoring a presentation from the trash with its links now checks the active-link limits (50 per presentation,
  500 per instance). If they would be exceeded, nothing is restored and you can restore without the links.

### Added

- Audience questions (ADR-027, `docs/spec/questions.md`). The presenter opens a questions page, for a presentation
  or on its own (**Tools › Questions**); people scan a QR code or open `/q/<code>` and ask and vote with no account,
  with an optional name, live on every screen. The presenter moderates (hide, mark answered, show on screen, review
  before publishing) from the panel or the presenter window, and **Q** in the player shows the join code. Ending the
  page deletes every question and vote; so do two hours without activity.
- `PPTAKEN_QUESTIONS=on|off` (default `on`) and migration `0009_questions`.
- Public links (ADR-026, `docs/guides/sharing.md`). **Share** on a presentation's page makes a link that opens
  without an account: "Anyone with the link can watch" (the simple version, no notes, no printing or download) or
  "For the person who will present" (the presenter window with notes; interactive parts after the presenter
  password). Optional end date, private name and "Freeze this version"; Copy and a QR code; a list with last opened,
  Stop sharing (immediate, including documents and images already handed out), extend, and Stop all. A quiet
  "Shared" mark in the list. Link pages are `/s/<secret>`: 128-bit secrets stored as a keyed hash plus an encrypted
  copy (so the owner can copy a link again), one generic "not available" page for every failure, `no-referrer`,
  `noindex`, `no-store`, rate limits, and the secret redacted from logs.
- `PPTAKEN_PUBLIC_LINKS=on|off` (default `on`) and **Settings › Sharing › Allow links that open without an account**.
- Migration `0008_share_links`.
- Two loaders instead of the plain "Loading…" text (`docs/guides/ux-audit-2026-11.md`, section 10). The panel's
  `Loader` (`@pptaken/ui`): "the cue", a lamp, a signal down a dotted wire and a slide that lights up, in three sizes
  (`page` for boot and route changes, `section` for lists, the deck page, the trash, connected apps and other
  sections, `inline` inside busy buttons in place of the spinner). The presentation loader (`@pptaken/player`
  `loaderHtml` / `LOADER_CSS`): "the follow spot finds the screen", server-rendered on the player, presenter and
  public-link pages until the deck is ready, gone on any error. Both are pure CSS on inline SVG, appear only after
  180 ms, hold still under reduced motion and speak a localized "Loading" in a polite live region.

### Changed

- `PPTAKEN_SCRIPTS` now defaults to `owner`: interactive decks work out of the box and still run only after the owner approves them. Set `PPTAKEN_SCRIPTS=off` to disable them. `npx pptaken` follows the same default (`--scripts off` to disable).
- `PPTAKEN_TRUST_PROXY` is automatic when unset or empty: on if `PPTAKEN_PUBLIC_URL` starts with `https://` (a proxy is assumed to terminate TLS), off otherwise; an explicit `true`/`false` always wins. Set `false` if the port can be reached without going through the proxy. `docker/compose.yaml` passes it empty by default. Quick starts and deploy guides no longer ask you to set either variable.
- Moving a presentation to the trash turns its public links off; restoring asks before turning them back on (Undo
  right after a deletion restores them). Delete confirmations say how many links are affected.
- `POST /api/v1/presenter/unlock` now requires the grant of a presenter link of that deck, and the unlock token is
  bound to that link.
- `get_presentation_links` reports `public_links: { active_count }` instead of an empty `share_links` list. Agents
  still cannot create, list or stop links.
- Revision retention keeps revisions that a public link is frozen on.

## [0.1.0] - 2026-11-19

First release: the player, the MCP server, the owner panel, the phone remote, offline presenting, export and
import (including PowerPoint), interactive decks, the published Docker image and `npx pptaken`.

### Added

- Published Docker image `ghcr.io/arroztek/pptaken` for `linux/amd64` and `linux/arm64`, built by the release
  workflow on native runners. `docker/compose.yaml` pulls it instead of building from source.
- `docker/compose.build.yaml` override to build the image from a checkout.
- `docker/smoke-test.sh`, the container smoke test used by CI and the release workflow.
- `npx pptaken`: the npm package `pptaken` runs PPTaken locally without Docker (Node.js 22+, Windows, macOS, Linux;
  no compiler needed). One bundled package with `better-sqlite3` as its only dependency; safe local defaults
  (listens on 127.0.0.1, per-user data folder), a friendly start-up block with the install code and the Claude
  connection notes, `--port`/`--host`/`--data-dir`/`--public-url`/`--scripts`/`--admin-password-file`/`--open`/
  `--log-level`/`--json-logs`, the `backup` and `reset-password` commands, documented exit codes, and a clean stop on
  Ctrl+C. See `docs/guides/npx.md` and ADR-025.
- The release workflow tests the npm tarball as an installed copy and is set up to publish later versions with npm
  trusted publishing and provenance (0.1.0 itself was published by hand, without provenance); `npm-package.yml` runs the same installed-copy test on Linux, Windows and macOS with Node.js 22 and 24.

### Changed

- The final image keeps only the musl `better-sqlite3` binaries, and its healthcheck follows `PPTAKEN_PORT`.
- The server's start-up is reusable (`apps/server/src/start.ts`); a busy port now ends with a one-line error instead
  of an uncaught exception. Runtime file locations live in one module (`runtime-paths.ts`).
- `scripts/bump-version.mjs` also sets the version of `packages/pptaken`.

[Unreleased]: https://github.com/Arroztek/pptaken/compare/v0.3.2...HEAD
[0.3.2]: https://github.com/Arroztek/pptaken/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/Arroztek/pptaken/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Arroztek/pptaken/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/Arroztek/pptaken/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Arroztek/pptaken/compare/v0.1.0...v0.2.0
