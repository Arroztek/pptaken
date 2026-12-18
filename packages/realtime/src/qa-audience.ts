// SPDX-License-Identifier: Apache-2.0
// The audience page's logic (ADR-027): join with the code, keep the question list live, ask and vote. It draws
// nothing: every change calls `render` with the whole state (qa-audience-view.ts draws it). No DOM here.

import { createSocketClient, type SocketClient, type SocketClientOptions } from "./client.js";
import { apiJson, HttpError } from "./dom.js";
import {
  decodeQaFrame,
  parseQaServerFrame,
  type QaAudienceQuestion,
  type QaServerFrame,
} from "./qa-protocol.js";
import { sortQaQuestions } from "./qa-sort.js";

export const QA_POLL_MS = 5000;

export type AudienceNotice =
  | "sent"
  | "held"
  | "duplicate"
  | "rate"
  | "paused"
  | "full"
  | "invalid"
  | "error";

export interface AudienceState {
  /** `gone`: the code never worked or the page ended. `busy`: too many tries, wait. */
  phase: "loading" | "ready" | "gone" | "busy";
  title: string;
  accepting: boolean;
  /** Already sorted by `sort`. */
  questions: QaAudienceQuestion[];
  voted: ReadonlySet<string>;
  sort: "top" | "new";
  /** New questions by others not yet shown while sorted by recency. */
  newCount: number;
  connection: "live" | "polling";
  notice: AudienceNotice | null;
  sending: boolean;
  /** The name typed last time on this phone (empty: anonymous). */
  name: string;
}

export interface AudienceActions {
  /** Resolves `true` when the text box can be cleared. */
  ask(text: string, name: string): Promise<boolean>;
  vote(id: string, on: boolean): Promise<void>;
  setSort(sort: "top" | "new"): void;
  showNew(): void;
}

export interface AudienceOptions {
  code: string;
  render(state: AudienceState, actions: AudienceActions): void;
  fetch?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Absolute `ws(s):` URL of `/ws/q`. */
  wsUrl?: string;
  WebSocketImpl?: SocketClientOptions<QaServerFrame>["WebSocketImpl"];
  win?: SocketClientOptions<QaServerFrame>["win"];
  random?: () => number;
}

interface Stored {
  ticket?: string;
  name?: string;
}

export function startAudience(options: AudienceOptions): {
  stop(): void;
  actions: AudienceActions;
} {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const win = options.win ?? (globalThis as unknown as NonNullable<AudienceOptions["win"]>);
  const storage = options.storage;
  const key = `pptaken:q:${options.code}`;

  const read = (): Stored => {
    try {
      return JSON.parse(storage?.getItem(key) ?? "{}") as Stored;
    } catch {
      return {};
    }
  };
  const write = (patch: Stored): void => {
    try {
      storage?.setItem(key, JSON.stringify({ ...read(), ...patch }));
    } catch {
      // Private mode or full storage: the page still works.
    }
  };

  const byId = new Map<string, QaAudienceQuestion>();
  const voted = new Set<string>();
  /** Questions that arrived while sorted by recency and are not shown yet. */
  const waiting = new Set<string>();
  let state: Omit<AudienceState, "questions" | "voted" | "newCount"> = {
    phase: "loading",
    title: "",
    accepting: true,
    sort: "top",
    connection: "polling",
    notice: null,
    sending: false,
    name: read().name ?? "",
  };
  let sessionId = "";
  let ticket = "";
  let seq = 0;
  let boot = "";
  let loading = false;
  let queued: QaServerFrame[] = [];
  let socket: SocketClient | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const emit = (): void => {
    if (stopped) return;
    const shown = [...byId.values()].filter((q) => !waiting.has(q.id));
    options.render(
      {
        ...state,
        questions: sortQaQuestions(shown, state.sort),
        voted,
        newCount: waiting.size,
      },
      actions,
    );
  };
  const set = (patch: Partial<typeof state>): void => {
    state = { ...state, ...patch };
    emit();
  };

  const auth = () => ({ Authorization: `Participant ${ticket}` });

  const finish = (phase: "gone" | "busy"): void => {
    win.clearTimeout(pollTimer);
    socket?.stop();
    socket = null;
    if (phase === "gone") {
      try {
        storage?.removeItem(key);
      } catch {
        // ignore
      }
    }
    set({ phase });
    stopped = true;
  };

  const upsert = (q: QaAudienceQuestion): void => {
    if (!byId.has(q.id) && !q.mine && state.sort === "new" && state.phase === "ready") {
      waiting.add(q.id);
    }
    byId.set(q.id, q);
  };

  const apply = (frame: QaServerFrame): void => {
    if (frame.type === "q") upsert(frame.q as QaAudienceQuestion);
    else if (frame.type === "q-remove") {
      byId.delete(frame.id);
      waiting.delete(frame.id);
    } else if (frame.type === "votes") {
      for (const [id, votes] of frame.counts) {
        const q = byId.get(id);
        if (q) byId.set(id, { ...q, votes });
      }
    } else if (frame.type === "room") state = { ...state, accepting: frame.accepting };
  };

  const snapshot = async (): Promise<void> => {
    if (loading || stopped) return;
    loading = true;
    try {
      const data = await apiJson<{
        seq: number;
        accepting: boolean;
        questions: QaAudienceQuestion[];
        voted: string[];
      }>(fetchImpl, "GET", `/api/v1/q/${sessionId}`, undefined, auth());
      const known = new Set(data.questions.map((q) => q.id));
      for (const id of [...byId.keys()]) if (!known.has(id)) byId.delete(id);
      for (const id of [...waiting]) if (!known.has(id)) waiting.delete(id);
      for (const q of data.questions) upsert(q);
      voted.clear();
      for (const id of data.voted) voted.add(id);
      seq = data.seq;
      // Frames that arrived meanwhile and are newer than the snapshot still apply.
      for (const frame of queued) {
        if ("seq" in frame && frame.seq > seq) {
          apply(frame);
          seq = frame.seq;
        }
      }
      set({ phase: "ready", accepting: data.accepting });
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) finish("gone");
    } finally {
      loading = false;
      queued = [];
    }
  };

  const poll = (): void => {
    win.clearTimeout(pollTimer);
    if (stopped) return;
    pollTimer = win.setTimeout(() => {
      if (state.connection === "polling") void snapshot();
      poll();
    }, QA_POLL_MS);
  };

  const onFrame = (frame: QaServerFrame): void => {
    if (frame.type === "welcome") {
      const fresh = frame.boot !== boot || frame.seq !== seq;
      boot = frame.boot;
      set({ connection: "live" });
      if (fresh) void snapshot();
      return;
    }
    if (frame.type === "ended") return finish("gone");
    if (!("seq" in frame)) return;
    if (loading) {
      queued.push(frame);
      return;
    }
    if (frame.seq !== seq + 1) {
      void snapshot();
      return;
    }
    seq = frame.seq;
    apply(frame);
    emit();
  };

  const connect = (): void => {
    const url =
      options.wsUrl ?? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/q`;
    socket = createSocketClient<QaServerFrame>({
      url,
      role: "audience",
      credential: async () => ticket,
      parse: parseQaServerFrame,
      decode: decodeQaFrame,
      onFrame,
      terminalCodes: [4004],
      onStatus: (status, reason) => {
        if (status === "closed" && reason === "ended") finish("gone");
        else if (status !== "open") set({ connection: "polling" });
      },
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      ...(options.win ? { win: options.win } : {}),
      ...(options.random ? { random: options.random } : {}),
    });
  };

  const join = async (): Promise<void> => {
    try {
      const saved = read().ticket;
      const data = await apiJson<{
        sessionId: string;
        ticket: string;
        title: string;
        accepting: boolean;
      }>(fetchImpl, "POST", "/api/v1/q/join", {
        code: options.code,
        ...(saved ? { ticket: saved } : {}),
      });
      sessionId = data.sessionId;
      ticket = data.ticket;
      write({ ticket });
      state = { ...state, title: data.title, accepting: data.accepting };
      await snapshot();
      if (stopped) return;
      connect();
      poll();
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return finish("gone");
      if (error instanceof HttpError && error.status === 429) set({ phase: "busy" });
      // Offline or busy: try again.
      if (!stopped) pollTimer = win.setTimeout(() => void join(), QA_POLL_MS * 2);
    }
  };

  const noticeOf = (error: unknown): AudienceNotice => {
    if (!(error instanceof HttpError)) return "error";
    if (error.status === 429) return "rate";
    if (error.code === "PAUSED") return "paused";
    if (error.code === "LIMIT_EXCEEDED") return "full";
    if (error.code === "VALIDATION_ERROR") return "invalid";
    return "error";
  };

  /** A retry of the same text reuses its nonce, so a lost response does not ask twice. */
  let pending: { text: string; nonce: string } | null = null;
  const newNonce = (): string => {
    const random = options.random ?? Math.random;
    return Array.from({ length: 24 }, () => Math.floor(random() * 36).toString(36)).join("");
  };

  const actions: AudienceActions = {
    async ask(text, name) {
      if (state.sending || stopped) return false;
      if (pending?.text !== text) pending = { text, nonce: newNonce() };
      write({ name });
      set({ sending: true, notice: null, name });
      try {
        const data = await apiJson<{ question: QaAudienceQuestion; duplicate: boolean }>(
          fetchImpl,
          "POST",
          `/api/v1/q/${sessionId}/questions`,
          { text, nonce: pending.nonce, ...(name.trim() === "" ? {} : { name }) },
          auth(),
        );
        pending = null;
        const q = data.question;
        if (data.duplicate) voted.add(q.id);
        if (data.duplicate || !byId.has(q.id)) {
          byId.set(q.id, { ...q, mine: byId.get(q.id)?.mine ?? !data.duplicate });
        }
        set({
          sending: false,
          notice: data.duplicate ? "duplicate" : q.held ? "held" : "sent",
        });
        return true;
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) finish("gone");
        set({ sending: false, notice: noticeOf(error) });
        return false;
      }
    },

    async vote(id, on) {
      if (stopped || voted.has(id) === on) return;
      // Shown at once; taken back if the server refuses.
      const apply1 = (value: boolean): void => {
        if (value) voted.add(id);
        else voted.delete(id);
        const q = byId.get(id);
        if (q) byId.set(id, { ...q, votes: Math.max(0, q.votes + (value ? 1 : -1)) });
      };
      apply1(on);
      set({ notice: null });
      try {
        const data = await apiJson<{ votes: number }>(
          fetchImpl,
          on ? "PUT" : "DELETE",
          `/api/v1/q/${sessionId}/questions/${id}/vote`,
          undefined,
          auth(),
        );
        const q = byId.get(id);
        if (q) byId.set(id, { ...q, votes: data.votes });
        emit();
      } catch (error) {
        apply1(!on);
        set({ notice: noticeOf(error) });
      }
    },

    setSort(sort) {
      waiting.clear();
      set({ sort });
    },

    showNew() {
      waiting.clear();
      emit();
    },
  };

  emit();
  void join();

  return {
    actions,
    stop() {
      stopped = true;
      win.clearTimeout(pollTimer);
      socket?.stop();
    },
  };
}
