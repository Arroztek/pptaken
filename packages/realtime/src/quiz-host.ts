// SPDX-License-Identifier: Apache-2.0
// The presenter's side of the live quiz (ADR-028), shared by the quiz page (role `host`) and the room screen (role
// `screen`): the quiz kept live, its clock, and the owner's actions. It draws nothing. The owner's session cookie
// authorizes every request.
//
// - Phase changes always name the step they were made for, so a double click or two open windows never skip one.
// - Without the socket the quiz still runs: every few seconds the page reads it over HTTP, room included. The answer
//   to a command has only the quiz, so `room` is then rebuilt from it until the next read.

import { createSocketClient, type SocketClient, type SocketClientOptions } from "./client.js";
import { apiJson, HttpError } from "./dom.js";
import {
  decodeQuizFrame,
  parseQuizServerFrame,
  type QuizPhaseName,
  type QuizRoomState,
  type QuizServerFrame,
} from "./quiz-protocol.js";
import { clockOffset, newerRoomState, type QuizTiming, quizTiming } from "./quiz-text.js";

const POLL_MS = 3000;
/** A second press this soon after a phase change is a double click, not a decision. */
export const QUIZ_NEXT_GUARD_MS = 600;

export interface QuizQuestionInput {
  text: string;
  options: string[];
  /** Index into `options`. */
  correct: number;
  seconds: number;
}

export interface QuizInfo {
  id: string;
  code: string;
  joinUrl: string;
  title: string;
  /** With the right answers: never draw them while a question is open. */
  questions: QuizQuestionInput[];
  /** Players' phones also get the text, not only the buttons. */
  showOnPhones: boolean;
  phase: QuizPhaseName;
  step: number;
  index: number;
  playerCount: number;
  /** ISO 8601. */
  createdAt: string;
  expiresAt: string;
}

export interface QuizHostState {
  /** `error`: it could not be read (offline, or quizzes are off). `ended`: it was ended or expired. */
  phase: "loading" | "ready" | "ended" | "error";
  quiz: QuizInfo | null;
  room: QuizRoomState | null;
  /** Set while a question is open. */
  timing: QuizTiming | null;
  connection: "live" | "polling";
  /** The last action did not work. */
  failed: boolean;
  /** A phase change is on its way. */
  moving: boolean;
}

export interface QuizHostActions {
  /** The presenter's one button: start, close the question, show the scores, next question, podium. */
  next(): Promise<void>;
  /** Back to the lobby: same people, no points. */
  reset(): Promise<void>;
  /** Replaces the whole list. Resolves `false` when it was not saved. */
  save(patch: {
    title?: string;
    questions?: QuizQuestionInput[];
    showOnPhones?: boolean;
  }): Promise<boolean>;
  remove(playerId: string): Promise<void>;
  end(): Promise<void>;
}

export interface QuizHostOptions {
  quizId: string;
  role: "host" | "screen";
  render(state: QuizHostState, actions: QuizHostActions): void;
  fetch?: typeof fetch;
  wsUrl?: string;
  WebSocketImpl?: SocketClientOptions<QuizServerFrame>["WebSocketImpl"];
  win?: SocketClientOptions<QuizServerFrame>["win"];
  /** Device clock. */
  now?: () => number;
}

/** The room as far as the quiz itself tells: enough to run it without the socket. */
export function roomFromQuiz(quiz: QuizInfo, previous: QuizRoomState | null): QuizRoomState {
  if (previous !== null && previous.step === quiz.step) {
    return {
      ...previous,
      title: quiz.title,
      total: quiz.questions.length,
      playerCount: quiz.playerCount,
    };
  }
  const q =
    quiz.phase === "lobby" || quiz.phase === "podium" ? undefined : quiz.questions[quiz.index];
  return {
    title: quiz.title,
    phase: quiz.phase,
    step: quiz.step,
    index: quiz.index,
    total: quiz.questions.length,
    opensAt: null,
    closesAt: null,
    playerCount: quiz.playerCount,
    code: quiz.code,
    joinUrl: quiz.joinUrl,
    names: [],
    answered: 0,
    question: q
      ? {
          text: q.text,
          options: q.options,
          seconds: q.seconds,
          correct: quiz.phase === "question" ? null : q.correct,
        }
      : null,
    distribution: null,
    standings: [],
    ...(previous?.roster ? { roster: previous.roster } : {}),
  };
}

export function startQuizHost(options: QuizHostOptions): {
  stop(): void;
  actions: QuizHostActions;
} {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const win = options.win ?? (globalThis as unknown as NonNullable<QuizHostOptions["win"]>);
  const localNow = options.now ?? Date.now;
  const base = `/api/v1/quizzes/${encodeURIComponent(options.quizId)}`;

  let state: Omit<QuizHostState, "timing"> = {
    phase: "loading",
    quiz: null,
    room: null,
    connection: "polling",
    failed: false,
    moving: false,
  };
  let offset: number | null = null;
  let movedAt = Number.NEGATIVE_INFINITY;
  let version: number | undefined;
  let socket: SocketClient | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let tickTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const emit = (): void => {
    if (stopped) return;
    const timing = state.room ? quizTiming(state.room, localNow() + (offset ?? 0)) : null;
    win.clearTimeout(tickTimer);
    if (timing?.nextIn != null) tickTimer = win.setTimeout(emit, Math.max(20, timing.nextIn));
    options.render({ ...state, timing }, actions);
  };
  const set = (patch: Partial<typeof state>): void => {
    state = { ...state, ...patch };
    emit();
  };

  const disconnect = (): void => {
    win.clearTimeout(pollTimer);
    win.clearTimeout(tickTimer);
    socket?.stop();
    socket = null;
  };
  const ended = (): void => {
    if (stopped || state.phase === "ended") return;
    disconnect();
    set({ phase: "ended", quiz: null, room: null, moving: false });
  };
  const isGone = (error: unknown) => error instanceof HttpError && error.status === 404;

  const takeRoom = (next: QuizRoomState): QuizRoomState => {
    const room = newerRoomState(state.room, next);
    if (state.room !== null && room.step !== state.room.step) movedAt = localNow();
    return room;
  };
  const takeQuiz = (quiz: QuizInfo): void => {
    // With the socket open, the room comes from its frames.
    const room =
      state.connection === "live" && state.room !== null
        ? state.room
        : takeRoom(roomFromQuiz(quiz, state.room));
    set({ phase: "ready", quiz, room });
  };

  const load = async (): Promise<void> => {
    try {
      const data = await apiJson<{ quiz: QuizInfo; now?: number; room?: QuizRoomState | null }>(
        fetchImpl,
        "GET",
        base,
      );
      if (stopped) return;
      if (data.room && state.connection === "polling") {
        offset = clockOffset(offset, data.now ?? localNow(), localNow());
        set({ phase: "ready", quiz: data.quiz, room: takeRoom(data.room) });
      } else takeQuiz(data.quiz);
    } catch (error) {
      if (isGone(error)) ended();
      else if (state.phase === "loading") set({ phase: "error" });
    }
  };

  const poll = (): void => {
    win.clearTimeout(pollTimer);
    pollTimer = win.setTimeout(() => {
      if (state.connection === "polling") void load();
      poll();
    }, POLL_MS);
  };

  const connect = (): void => {
    const url =
      options.wsUrl ??
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/quiz`;
    socket = createSocketClient<QuizServerFrame>({
      url,
      role: options.role,
      credential: async () => {
        try {
          const data = await apiJson<{ ticket: string }>(fetchImpl, "POST", `${base}/ticket`, {
            role: options.role,
          });
          return data.ticket;
        } catch (error) {
          if (isGone(error)) return null;
          throw error;
        }
      },
      parse: parseQuizServerFrame,
      decode: (data) => (typeof data === "string" ? decodeQuizFrame(data) : null),
      onFrame: (frame) => {
        if (frame.type === "ended") return ended();
        if (frame.type !== "room") return;
        offset = clockOffset(offset, frame.now, localNow());
        set({ room: takeRoom(frame.state) });
        // A frame carries no questions: when the quiz itself changed (another window, an agent), read it again.
        if (frame.state.version !== undefined && frame.state.version !== version) {
          version = frame.state.version;
          void load();
        }
      },
      terminalCodes: [4004],
      onStatus: (status, reason) => {
        if (status === "closed") {
          if (reason !== "stopped") ended();
        } else set({ connection: status === "open" ? "live" : "polling" });
      },
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      ...(options.win ? { win: options.win } : {}),
    });
  };

  /** Runs one change and takes the quiz it returns; `false` when it failed. */
  const act = async (method: string, path: string, body?: unknown): Promise<boolean> => {
    if (state.failed) set({ failed: false });
    try {
      const data = await apiJson<{ quiz: QuizInfo } | undefined>(
        fetchImpl,
        method,
        `${base}${path}`,
        body,
      );
      if (stopped) return true;
      if (data) takeQuiz(data.quiz);
      else if (state.connection === "polling") await load();
      return true;
    } catch (error) {
      if (stopped) return false;
      if (isGone(error)) await load();
      if (!stopped && state.phase !== "ended") set({ failed: true });
      return false;
    }
  };

  const actions: QuizHostActions = {
    async next() {
      const { room } = state;
      if (!room || state.moving || localNow() - movedAt < QUIZ_NEXT_GUARD_MS) return;
      // Nobody can answer yet: closing now would only waste the question.
      if (quizTiming(room, localNow() + (offset ?? 0))?.moment === "ready") return;
      set({ moving: true });
      await act("POST", "/next", { step: room.step });
      set({ moving: false });
    },
    async reset() {
      if (state.moving) return;
      set({ moving: true });
      await act("POST", "/reset");
      set({ moving: false });
    },
    save: (patch) => act("PATCH", "", patch),
    async remove(playerId) {
      await act("DELETE", `/players/${encodeURIComponent(playerId)}`);
    },
    async end() {
      try {
        await apiJson(fetchImpl, "DELETE", base);
      } catch (error) {
        if (!isGone(error)) return set({ failed: true });
      }
      ended();
    },
  };

  emit();
  void load().then(() => {
    if (stopped || state.phase === "ended") return;
    connect();
    poll();
  });

  return {
    actions,
    stop() {
      stopped = true;
      disconnect();
    },
  };
}
