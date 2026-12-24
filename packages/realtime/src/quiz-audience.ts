// SPDX-License-Identifier: Apache-2.0
// The player's side of the live quiz (ADR-028): join with the code, choose a nickname, follow the presenter and
// answer. It draws nothing: every change calls `render` with the whole state (quiz-audience-view.ts draws it).
//
// - The identity is the participant ticket, kept in localStorage per code: a reload or a dropped connection comes
//   back as the same player.
// - The server's clock runs the countdown. While the socket is down the page asks for the state every few seconds.

import { createSocketClient, type SocketClient, type SocketClientOptions } from "./client.js";
import { apiJson, HttpError } from "./dom.js";
import { QUIZ_FINAL_DELAY_MS } from "./quiz-motion.js";
import {
  decodeQuizFrame,
  parseQuizServerFrame,
  type QuizPlayerState,
  type QuizServerFrame,
} from "./quiz-protocol.js";
import { clockOffset, newerPlayerState, type QuizTiming, quizTiming } from "./quiz-text.js";

export const QUIZ_POLL_MS = 2500;
const RETRY_MS = 5000;

export type QuizNotice = "taken" | "invalid" | "full" | "rate" | "late" | "error";

export interface QuizAudienceState {
  /** `name`: choose a nickname. `gone`: the quiz ended. `busy`: too many tries, wait. */
  phase: "loading" | "name" | "playing" | "gone" | "busy" | "removed";
  title: string;
  /** Set while playing. */
  player: QuizPlayerState | null;
  /** Set while a question is open. */
  timing: QuizTiming | null;
  /** The choice on its way to the server. */
  sending: number | null;
  joining: boolean;
  /** The podium is being shown in the room: the phone waits before telling its place. */
  suspense: boolean;
  /** Places won (positive) or lost since the previous ranking this phone saw. */
  movement: number | null;
  connection: "live" | "polling";
  notice: QuizNotice | null;
}

export interface QuizAudienceActions {
  join(name: string): Promise<void>;
  answer(choice: number): Promise<void>;
  /** After being removed: back to the nickname. */
  again(): void;
}

export interface QuizAudienceOptions {
  code: string;
  render(state: QuizAudienceState, actions: QuizAudienceActions): void;
  fetch?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Absolute `ws(s):` URL of `/ws/quiz`. */
  wsUrl?: string;
  WebSocketImpl?: SocketClientOptions<QuizServerFrame>["WebSocketImpl"];
  win?: SocketClientOptions<QuizServerFrame>["win"];
  /** Device clock. */
  now?: () => number;
}

export function startQuizAudience(options: QuizAudienceOptions): {
  stop(): void;
  actions: QuizAudienceActions;
} {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const win = options.win ?? (globalThis as unknown as NonNullable<QuizAudienceOptions["win"]>);
  const localNow = options.now ?? Date.now;
  const { storage } = options;
  const key = `pptaken:quiz:${options.code}`;

  const savedTicket = (): string | null => {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  let state: Omit<QuizAudienceState, "timing"> = {
    phase: "loading",
    title: "",
    player: null,
    sending: null,
    joining: false,
    suspense: false,
    movement: null,
    connection: "polling",
    notice: null,
  };
  let quizId = "";
  let ticket = "";
  let offset: number | null = null;
  /** Rank in the last ranking this phone showed. */
  let lastRank: number | null = null;
  let socket: SocketClient | null = null;
  let tickTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let finalTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const emit = (): void => {
    if (stopped) return;
    const timing = state.player ? quizTiming(state.player, localNow() + (offset ?? 0)) : null;
    win.clearTimeout(tickTimer);
    if (timing?.nextIn != null) tickTimer = win.setTimeout(emit, Math.max(20, timing.nextIn));
    options.render({ ...state, timing }, actions);
  };
  const set = (patch: Partial<typeof state>): void => {
    state = { ...state, ...patch };
    emit();
  };

  const auth = () => ({ Authorization: `Participant ${ticket}` });
  const isGone = (error: unknown) => error instanceof HttpError && error.status === 404;

  const disconnect = (): void => {
    win.clearTimeout(pollTimer);
    win.clearTimeout(finalTimer);
    socket?.stop();
    socket = null;
  };

  const finish = (): void => {
    if (stopped) return;
    disconnect();
    try {
      storage?.removeItem(key);
    } catch {
      // ignore
    }
    set({ phase: "gone", player: null });
    win.clearTimeout(tickTimer);
    stopped = true;
  };

  const removed = (): void => {
    disconnect();
    lastRank = null;
    set({ phase: "removed", player: null, sending: null, suspense: false, connection: "polling" });
  };

  const receive = (now: number, next: QuizPlayerState): void => {
    offset = clockOffset(offset, now, localNow());
    const previous = state.player;
    const player = newerPlayerState(previous, next);
    const patch: Partial<typeof state> = { phase: "playing", player, title: player.title };
    if (previous === null || player.step !== previous.step) {
      patch.sending = null;
      patch.notice = null;
      patch.movement = null;
      patch.suspense = false;
      win.clearTimeout(finalTimer);
      if (player.phase === "lobby") lastRank = null;
      if (player.phase === "scores") {
        patch.movement = lastRank === null ? null : lastRank - player.rank;
        lastRank = player.rank;
      }
      // Only when it happens in front of this phone: a page opened later shows the place at once.
      if (player.phase === "podium" && previous !== null) {
        patch.suspense = true;
        finalTimer = win.setTimeout(() => set({ suspense: false }), QUIZ_FINAL_DELAY_MS);
      }
    }
    set(patch);
  };

  /** Reads the state once. Resolves `false` when it could not. */
  const refresh = async (): Promise<boolean> => {
    try {
      const data = await apiJson<{ now: number; state: QuizPlayerState | null }>(
        fetchImpl,
        "GET",
        `/api/v1/play/${quizId}`,
        undefined,
        auth(),
      );
      if (stopped) return false;
      if (data.state !== null) receive(data.now, data.state);
      else if (state.phase === "playing") removed();
      return true;
    } catch (error) {
      if (isGone(error)) finish();
      return false;
    }
  };

  const poll = (): void => {
    win.clearTimeout(pollTimer);
    pollTimer = win.setTimeout(() => {
      if (state.connection === "polling") void refresh();
      poll();
    }, QUIZ_POLL_MS);
  };

  const connect = (): void => {
    disconnect();
    const url =
      options.wsUrl ??
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/quiz`;
    socket = createSocketClient<QuizServerFrame>({
      url,
      role: "audience",
      credential: async () => ticket,
      parse: parseQuizServerFrame,
      decode: (data) => (typeof data === "string" ? decodeQuizFrame(data) : null),
      onFrame: (frame) => {
        if (frame.type === "player") receive(frame.now, frame.state);
        else if (frame.type === "removed") removed();
        else if (frame.type === "ended") finish();
      },
      terminalCodes: [4004],
      onStatus: (status, reason) => {
        if (status === "closed" && reason === "ended") finish();
        else if (status !== "closed") set({ connection: status === "open" ? "live" : "polling" });
      },
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      ...(options.win ? { win: options.win } : {}),
    });
    poll();
  };

  const start = async (): Promise<void> => {
    try {
      const saved = savedTicket();
      const data = await apiJson<{
        quizId: string;
        ticket: string;
        title: string;
        name: string | null;
      }>(fetchImpl, "POST", "/api/v1/play/join", {
        code: options.code,
        ...(saved ? { ticket: saved } : {}),
      });
      if (stopped) return;
      quizId = data.quizId;
      ticket = data.ticket;
      try {
        storage?.setItem(key, ticket);
      } catch {
        // Private mode or full storage: the page still works until it is reloaded.
      }
      if (data.name === null) return set({ phase: "name", title: data.title });
      state = { ...state, title: data.title };
      await refresh();
      if (!stopped) connect();
    } catch (error) {
      if (isGone(error)) return finish();
      if (error instanceof HttpError && error.status === 429) set({ phase: "busy" });
      if (!stopped) pollTimer = win.setTimeout(() => void start(), RETRY_MS);
    }
  };

  const noticeOf = (error: unknown): QuizNotice => {
    if (!(error instanceof HttpError)) return "error";
    if (error.status === 429) return "rate";
    if (error.code === "NAME_TAKEN") return "taken";
    if (error.code === "LIMIT_EXCEEDED") return "full";
    if (error.code === "VALIDATION_ERROR") return "invalid";
    return "error";
  };

  const actions: QuizAudienceActions = {
    async join(name) {
      if (state.phase !== "name" || state.joining) return;
      if (name.trim() === "") return set({ notice: "invalid" });
      set({ joining: true, notice: null });
      try {
        await apiJson(fetchImpl, "POST", `/api/v1/play/${quizId}/player`, { name }, auth());
        const seen = await refresh();
        if (stopped) return;
        set({ joining: false });
        // Even if that read failed: the nickname is registered, and the socket brings the state.
        if (!seen) set({ phase: "loading" });
        connect();
      } catch (error) {
        if (isGone(error)) return finish();
        set({ joining: false, notice: noticeOf(error) });
      }
    },

    async answer(choice) {
      const { player } = state;
      if (!player || player.phase !== "question" || player.choice !== null) return;
      if (state.sending !== null) return;
      if (quizTiming(player, localNow() + (offset ?? 0))?.moment === "ready") return;
      const { step } = player;
      const here = () => !stopped && state.player?.step === step;
      set({ sending: choice, notice: null });
      try {
        await apiJson(fetchImpl, "POST", `/api/v1/play/${quizId}/answer`, { step, choice }, auth());
        if (here() && state.player) {
          set({
            sending: null,
            player: { ...state.player, choice: state.player.choice ?? choice },
          });
        }
      } catch (error) {
        if (here()) {
          const late = error instanceof HttpError && error.code === "PAUSED";
          set({ sending: null, notice: late ? "late" : noticeOf(error) });
        }
        // 404 is either "the quiz ended" or "you were removed": the state tells which.
        if (error instanceof HttpError && !stopped) await refresh();
      }
    },

    again() {
      if (state.phase === "removed") set({ phase: "name", notice: null });
    },
  };

  emit();
  void start();

  return {
    actions,
    stop() {
      stopped = true;
      win.clearTimeout(tickTimer);
      disconnect();
    },
  };
}
