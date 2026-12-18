// SPDX-License-Identifier: Apache-2.0
// The presenter's moderation logic (ADR-027), shared by the presenter window and the panel page: one questions
// page, kept live. It draws nothing (qa-host-view.ts does). The owner's session cookie authorizes every request.

import { createSocketClient, type SocketClient, type SocketClientOptions } from "./client.js";
import { apiJson, HttpError } from "./dom.js";
import {
  decodeQaFrame,
  parseQaServerFrame,
  type QaHostQuestion,
  type QaServerFrame,
} from "./qa-protocol.js";
import { sortQaQuestions } from "./qa-sort.js";

export interface QaSessionView {
  id: string;
  code: string;
  joinUrl: string;
  deckId: string | null;
  deckTitle: string | null;
  title: string;
  accepting: boolean;
  review: boolean;
  screen: { show: "none" | "code" | "question"; questionId: string | null };
  createdAt: string;
  expiresAt: string;
  counts: { questions: number; held: number };
}

export interface HostState {
  /** `closed`: no page yet (offer to open one). `ended`: it was ended or expired. */
  phase: "loading" | "closed" | "ready" | "ended";
  qa: QaSessionView | null;
  /** Held first, then by `sort`; hidden ones last. */
  questions: QaHostQuestion[];
  sort: "top" | "new";
  connection: "live" | "polling";
  /** The last action failed. */
  failed: boolean;
}

export interface HostActions {
  open(): Promise<void>;
  setSort(sort: "top" | "new"): void;
  setStatus(id: string, status: "visible" | "hidden"): Promise<void>;
  setAnswered(id: string, answered: boolean): Promise<void>;
  setScreen(show: "none" | "code" | "question", questionId?: string): Promise<void>;
  update(patch: { accepting?: boolean; review?: boolean }): Promise<void>;
  newCode(): Promise<void>;
  end(): Promise<void>;
  /** Address of the CSV download. */
  exportUrl(): string;
}

export interface HostOptions {
  /** An existing page, or the deck whose page to find (and create with `open()`). */
  sessionId?: string;
  deckId?: string;
  render(state: HostState, actions: HostActions): void;
  fetch?: typeof fetch;
  wsUrl?: string;
  WebSocketImpl?: SocketClientOptions<QaServerFrame>["WebSocketImpl"];
  win?: SocketClientOptions<QaServerFrame>["win"];
}

const POLL_MS = 5000;

export function startHost(options: HostOptions): { stop(): void; actions: HostActions } {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const win = options.win ?? (globalThis as unknown as NonNullable<HostOptions["win"]>);
  const base = "/api/v1/questions";
  const byId = new Map<string, QaHostQuestion>();
  let phase: HostState["phase"] = "loading";
  let qa: QaSessionView | null = null;
  let sort: "top" | "new" = "top";
  let connection: "live" | "polling" = "polling";
  let failed = false;
  let socket: SocketClient | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const ordered = (): QaHostQuestion[] => {
    const all = [...byId.values()];
    const of = (status: QaHostQuestion["status"]) =>
      sortQaQuestions(
        all.filter((q) => q.status === status),
        sort,
      );
    return [...of("held"), ...of("visible"), ...of("hidden")];
  };

  const emit = (): void => {
    if (stopped) return;
    options.render({ phase, qa, questions: ordered(), sort, connection, failed }, actions);
  };

  const disconnect = (): void => {
    win.clearTimeout(pollTimer);
    socket?.stop();
    socket = null;
  };

  const ended = (): void => {
    disconnect();
    byId.clear();
    qa = null;
    phase = "ended";
    emit();
  };

  const load = async (): Promise<void> => {
    if (!qa || stopped) return;
    const id = qa.id;
    try {
      const data = await apiJson<{ qa: QaSessionView; questions: QaHostQuestion[] }>(
        fetchImpl,
        "GET",
        `${base}/${id}`,
      );
      if (qa?.id !== id) return;
      qa = data.qa;
      byId.clear();
      for (const q of data.questions) byId.set(q.id, q);
      phase = "ready";
      emit();
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) ended();
    }
  };

  const poll = (): void => {
    win.clearTimeout(pollTimer);
    if (stopped || !qa) return;
    pollTimer = win.setTimeout(() => {
      if (connection === "polling") void load();
      poll();
    }, POLL_MS);
  };

  let seq = 0;
  const onFrame = (frame: QaServerFrame): void => {
    if (frame.type === "welcome") {
      seq = frame.seq;
      connection = "live";
      void load();
      return;
    }
    if (frame.type === "ended") return ended();
    if (frame.type === "screen") {
      if (qa) qa = { ...qa, code: frame.code, joinUrl: frame.joinUrl };
      emit();
      return;
    }
    if (!("seq" in frame)) return;
    if (frame.seq !== seq + 1) void load();
    seq = frame.seq;
    if (frame.type === "q") byId.set(frame.q.id, frame.q as QaHostQuestion);
    else if (frame.type === "q-remove") byId.delete(frame.id);
    else if (frame.type === "votes") {
      for (const [id, votes] of frame.counts) {
        const q = byId.get(id);
        if (q) byId.set(id, { ...q, votes });
      }
    } else if (frame.type === "room" && qa) {
      qa = { ...qa, accepting: frame.accepting, review: frame.review };
    }
    emit();
  };

  const attach = (session: QaSessionView): void => {
    disconnect();
    qa = session;
    const url =
      options.wsUrl ?? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/q`;
    socket = createSocketClient<QaServerFrame>({
      url,
      role: "host",
      credential: async () => {
        try {
          const data = await apiJson<{ ticket: string }>(
            fetchImpl,
            "POST",
            `${base}/${session.id}/ticket`,
            { role: "host" },
          );
          return data.ticket;
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return null;
          throw error;
        }
      },
      parse: parseQaServerFrame,
      decode: decodeQaFrame,
      onFrame,
      terminalCodes: [4004],
      onStatus: (status, reason) => {
        if (status === "closed" && reason !== "stopped") ended();
        else if (status !== "open") connection = "polling";
      },
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      ...(options.win ? { win: options.win } : {}),
    });
    void load();
    poll();
  };

  /** Runs one change; the screen state and counters come back with the reload. */
  const act = async (method: string, path: string, body?: unknown): Promise<void> => {
    if (!qa) return;
    failed = false;
    try {
      await apiJson(fetchImpl, method, `${base}/${qa.id}${path}`, body);
      await load();
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) await load();
      failed = true;
      emit();
    }
  };

  const actions: HostActions = {
    async open() {
      failed = false;
      try {
        const data = await apiJson<{ qa: QaSessionView }>(fetchImpl, "POST", base, {
          ...(options.deckId ? { deckId: options.deckId } : {}),
        });
        attach(data.qa);
      } catch {
        failed = true;
        emit();
      }
    },
    setSort(next) {
      sort = next;
      emit();
    },
    setStatus: (id, status) => act("PATCH", `/items/${id}`, { status }),
    setAnswered: (id, answered) => act("PATCH", `/items/${id}`, { answered }),
    setScreen: (show, questionId) =>
      act("PUT", "/screen", { show, ...(questionId ? { questionId } : {}) }),
    update: (patch) => act("PATCH", "", patch),
    newCode: () => act("POST", "/code"),
    async end() {
      if (!qa) return;
      try {
        await apiJson(fetchImpl, "DELETE", `${base}/${qa.id}`);
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 404)) {
          failed = true;
          emit();
          return;
        }
      }
      ended();
    },
    exportUrl: () => (qa ? `${base}/${qa.id}/export.csv` : ""),
  };

  const find = async (): Promise<void> => {
    try {
      if (options.sessionId) {
        const data = await apiJson<{ qa: QaSessionView }>(
          fetchImpl,
          "GET",
          `${base}/${options.sessionId}`,
        );
        attach(data.qa);
        return;
      }
      const data = await apiJson<{ sessions: QaSessionView[] }>(
        fetchImpl,
        "GET",
        `${base}?deck=${encodeURIComponent(options.deckId ?? "")}`,
      );
      const found = data.sessions[0];
      if (found) attach(found);
      else {
        phase = "closed";
        emit();
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return ended();
      phase = "closed";
      failed = true;
      emit();
    }
  };

  emit();
  void find();

  return {
    actions,
    stop() {
      stopped = true;
      disconnect();
    },
  };
}
