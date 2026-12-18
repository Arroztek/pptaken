// SPDX-License-Identifier: Apache-2.0
// Frames and view shapes of audience questions on `/ws/q` (ADR-027, docs/spec/questions.md). Shared by the server
// and the browser modules. Server frames are bounded at 8 KB; client frames keep the 1 KB cap of `/ws`.

export const QA_ROLES = ["audience", "host", "screen"] as const;
export type QaRole = (typeof QA_ROLES)[number];
export const QA_MAX_SERVER_FRAME = 8 * 1024;

export interface QaAudienceQuestion {
  id: string;
  text: string;
  name: string | null;
  votes: number;
  answered: boolean;
  mine: boolean;
  held: boolean;
  /** ISO 8601. */
  createdAt: string;
}

export interface QaHostQuestion {
  id: string;
  text: string;
  name: string | null;
  votes: number;
  status: "visible" | "held" | "hidden";
  answered: boolean;
  createdAt: string;
}

export interface QaScreenState {
  show: "none" | "code" | "question";
  code: string;
  joinUrl: string;
  question: { text: string; name: string | null; votes: number } | null;
}

export type QaServerFrame =
  | { v: 1; type: "welcome"; seq: number; boot: string }
  | { v: 1; type: "pong" }
  | { v: 1; type: "ended" }
  | { v: 1; type: "q"; seq: number; q: QaAudienceQuestion | QaHostQuestion }
  | { v: 1; type: "q-remove"; seq: number; id: string }
  | { v: 1; type: "votes"; seq: number; counts: [string, number][] }
  | { v: 1; type: "room"; seq: number; accepting: boolean; review: boolean }
  | ({ v: 1; type: "screen" } & QaScreenState);

const TYPES: ReadonlySet<string> = new Set([
  "welcome",
  "pong",
  "ended",
  "q",
  "q-remove",
  "votes",
  "room",
  "screen",
]);

/** The server is ours and same-origin: the browser only checks size, version and a known type. */
export function parseQaServerFrame(data: unknown): QaServerFrame | null {
  if (typeof data !== "object" || data === null) return null;
  const { v, type } = data as { v?: unknown; type?: unknown };
  return v === 1 && typeof type === "string" && TYPES.has(type) ? (data as QaServerFrame) : null;
}

export function decodeQaFrame(text: unknown): unknown {
  if (typeof text !== "string" || text.length > QA_MAX_SERVER_FRAME) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export type QaClientFrame =
  | { v: 1; type: "auth"; role: QaRole; credential: string }
  | { v: 1; type: "ping" };

/** Strict: exact keys, bounded credential. */
export function parseQaClientFrame(data: unknown): QaClientFrame | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  const keys = Object.keys(m).sort().join(",");
  if (m.v !== 1) return null;
  if (m.type === "ping") return keys === "type,v" ? { v: 1, type: "ping" } : null;
  if (m.type !== "auth" || keys !== "credential,role,type,v") return null;
  const role = QA_ROLES.find((r) => r === m.role);
  const { credential } = m;
  if (role === undefined || typeof credential !== "string") return null;
  if (!/^[A-Za-z0-9._-]{1,600}$/.test(credential)) return null;
  return { v: 1, type: "auth", role, credential };
}
