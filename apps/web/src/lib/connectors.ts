// SPDX-License-Identifier: AGPL-3.0-or-later
// AI apps the Connect screen can guide. One entry per app; the screen renders whatever is listed here. To add an
// app (Gemini, …): add an entry, its step texts in i18n/en.ts and i18n/es.ts, and, if it signs in from a redirect
// address of its own, a matching entry in packages/auth-local/src/oauth-providers.ts (consent-screen badge).

import type { IconName } from "@pptaken/ui";
import type { Key } from "./translate";

export interface Connector {
  /** Same id as the server-side provider (`oauth-providers.ts`) when there is one. */
  id: string;
  /** Product name: shown as is in every language. */
  name: string;
  icon: IconName;
  /** The app connects from the vendor's cloud, so this PPTaken needs a public https address. */
  needsPublicAddress: boolean;
  /** Texts of the "Add it to …" step, one paragraph each. */
  steps: readonly Key[];
  /** Optional configuration the person pastes into the app, built from the MCP address. */
  config?: (mcpUrl: string) => string;
}

export const CONNECTORS: readonly Connector[] = [
  {
    id: "claude",
    name: "Claude",
    icon: "desktop",
    needsPublicAddress: true,
    steps: ["connect.step2Desktop", "connect.step2Web", "connect.step2Name"],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    icon: "globe",
    needsPublicAddress: true,
    steps: ["connect.step2ChatgptMode", "connect.step2ChatgptCreate"],
  },
  {
    id: "cursor",
    name: "Cursor",
    icon: "terminal-window",
    needsPublicAddress: false,
    steps: ["connect.step2CursorOpen", "connect.step2CursorPaste"],
    config: (mcpUrl) => JSON.stringify({ mcpServers: { pptaken: { url: mcpUrl } } }, null, 2),
  },
];

export const DEFAULT_CONNECTOR = "claude";

export function connectorById(id: string): Connector {
  return CONNECTORS.find((c) => c.id === id) ?? (CONNECTORS[0] as Connector);
}
