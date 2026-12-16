// SPDX-License-Identifier: AGPL-3.0-or-later
// Known MCP client providers (ADR-0018 addendum). The authorization server itself is provider-neutral: every
// client uses the same standard flow (RFC 9728 metadata, DCR or CIMD, PKCE S256, public client, `resource`).
// This table only adds two things on top of that:
//   1. a trusted label on the consent screen when the redirect URI is exactly one a provider publishes, and
//   2. the ONLY private-use URI schemes (today `cursor://`) a client may register (RFC 8252 §7.1).
//      Any other custom scheme stays refused: a scheme not listed here can be claimed by any local app.
//
// To add a provider (Gemini, …): add one entry below. Nothing else in the OAuth flow changes; the consent screen
// badge and the redirect checks follow from this table. Verify its published redirect URIs against its current documentation.

export interface RedirectRule {
  /** URL protocol including the colon, e.g. `https:` or `cursor:`. */
  protocol: string;
  /** Exact lower-case host (for private-use schemes, the authority after `scheme://`). */
  host: string;
  /** Exact path, or … */
  path?: string;
  /** … a path prefix that must end with `/` (the rest must be a non-empty, query-free tail). */
  pathPrefix?: string;
}

export interface ClientProvider {
  /** Stable id, shared with the web registry (`connectors.ts`). */
  id: string;
  /** Name shown on the consent badge. */
  label: string;
  redirects: readonly RedirectRule[];
}

export const CLIENT_PROVIDERS: readonly ClientProvider[] = [
  {
    id: "claude",
    label: "Claude",
    redirects: [
      { protocol: "https:", host: "claude.ai", path: "/api/mcp/auth_callback" },
      { protocol: "https:", host: "claude.com", path: "/api/mcp/auth_callback" },
    ],
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    redirects: [
      { protocol: "https:", host: "chatgpt.com", path: "/connector_platform_oauth_redirect" },
      { protocol: "https:", host: "chatgpt.com", pathPrefix: "/connector/oauth/" },
      { protocol: "https:", host: "platform.openai.com", path: "/apps-manage/oauth" },
    ],
  },
  {
    id: "cursor",
    label: "Cursor",
    redirects: [{ protocol: "cursor:", host: "anysphere.cursor-retrieval", pathPrefix: "/oauth/" }],
  },
  {
    id: "vscode",
    label: "Visual Studio Code",
    redirects: [
      { protocol: "https:", host: "vscode.dev", path: "/redirect" },
      { protocol: "https:", host: "insiders.vscode.dev", path: "/redirect" },
    ],
  },
];

/** Private-use (non-http) protocols accepted at registration: exactly those some provider lists. */
const PRIVATE_PROTOCOLS: ReadonlySet<string> = new Set(
  CLIENT_PROVIDERS.flatMap((p) => p.redirects.map((r) => r.protocol)).filter(
    (proto) => proto !== "https:" && proto !== "http:",
  ),
);

function ruleMatches(rule: RedirectRule, url: URL): boolean {
  if (url.protocol !== rule.protocol || url.hostname.toLowerCase() !== rule.host) return false;
  if (url.port !== "" || url.search !== "" || url.hash !== "") return false;
  if (rule.path !== undefined) return url.pathname === rule.path;
  if (rule.pathPrefix !== undefined) {
    return url.pathname.startsWith(rule.pathPrefix) && url.pathname.length > rule.pathPrefix.length;
  }
  return false;
}

/** The provider that publishes exactly this redirect URI, or `null` (unknown client, loopback, any other web URL). */
export function providerOfRedirect(uri: string): ClientProvider | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  for (const provider of CLIENT_PROVIDERS) {
    if (provider.redirects.some((rule) => ruleMatches(rule, url))) return provider;
  }
  return null;
}

/** Whether a non-http(s) protocol (with colon) is a private-use scheme some listed provider uses. */
export function isAllowedPrivateScheme(protocol: string): boolean {
  return PRIVATE_PROTOCOLS.has(protocol);
}
