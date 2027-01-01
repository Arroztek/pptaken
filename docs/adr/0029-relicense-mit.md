# ADR-029 · License: MIT for the whole repository

**Status:** accepted. Replaces [ADR-012](0012-license.md).

**Context.** ADR-012 put the application under AGPL-3.0-or-later and the format and client packages under Apache-2.0,
and planned a contributor license agreement to keep the option of a hosted service with private code.

**Decision.** From 0.3.1 every first-party file in this repository is under the **MIT License**. There is no
contributor license agreement: contributions are accepted under the MIT License.

**Why.** The founder wants PPTaken to be as free to use as possible: anyone can run it, change it and build on it,
including in closed and commercial products.

**Consequences.**

- Anyone can offer PPTaken, modified or not, as a closed product or service, without sharing changes.
- Versions up to 0.3.0 stay available under the licences they were published with. MIT releases cannot be withdrawn.
- The name and logo are still not licensed (see `TRADEMARKS.md`).
- Third-party components keep their own licences, listed in `THIRD-PARTY-NOTICES.md` of the npm package.
