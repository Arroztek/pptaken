// SPDX-License-Identifier: AGPL-3.0-or-later
// Live quiz (ADR-028, docs/spec/quiz.md).
//
// - A quiz is a temporary room owned by the instance owner: its questions, players and answers live only there.
// - An agent with `quiz:draft` may write its title and questions; only the owner runs it.
// - Phones show only the answer buttons, and are not sent the text, unless the quiz has `showOnPhones`.
// - It moves lobby → question → reveal → scores → … → podium. Only the owner moves it; a question also closes by
//   itself when its time is up or everybody answered.
// - The server holds the clock, the score and the correct answer. No view carries the answer while a question is open.
// - It is destroyed (rows deleted) when the owner ends it, after 30 min without activity, or 12 h after creation.
//
// Zero I/O: storage is the `QuizStore` port, randomness and time are injected.

import { DomainError, validationError } from "./errors.js";
import type { AuditLog, Clock, IdGenerator } from "./ports.js";
import {
  type CallContext,
  DEFAULT_WORKSPACE_ID,
  type Principal,
  requireOwner,
  requireScope,
} from "./principal.js";
import { cleanName, cleanTitle, newCode, QA_CODE_PATTERN } from "./qa.js";
import { isUlid, type RandomSource } from "./ulid.js";

export const QUIZ_IDLE_MS = 30 * 60 * 1000;
export const QUIZ_HARD_TTL_MS = 12 * 60 * 60 * 1000;
export const QUIZ_MAX_SESSIONS = 10;
export const QUIZ_MAX_QUESTIONS = 30;
export const QUIZ_MAX_PLAYERS = 300;
export const QUIZ_TEXT_MAX = 200;
export const QUIZ_OPTION_MAX = 80;
export const QUIZ_OPTIONS_MIN = 2;
export const QUIZ_OPTIONS_MAX = 4;
export const QUIZ_NICKNAME_MAX = 20;
export const QUIZ_SECONDS = [10, 20, 30, 60] as const;
/** "Get ready": the question is on screen, answers are not open yet. */
export const QUIZ_LEAD_MS = 4000;
/** An answer sent on time may arrive a little late. */
export const QUIZ_GRACE_MS = 750;
export const QUIZ_MAX_POINTS = 1000;
/** How many names a room view carries while people join. */
export const QUIZ_NAMES_SHOWN = 100;

export type QuizPhase = "lobby" | "question" | "reveal" | "scores" | "podium";

export interface QuizQuestion {
  text: string;
  options: string[];
  /** Index into `options`. */
  correct: number;
  seconds: number;
}

export interface QuizSessionRecord {
  workspaceId: string;
  /** ULID. */
  id: string;
  code: string;
  title: string;
  questions: QuizQuestion[];
  /** Players' phones also get the question and the answers. Off: the buttons only, to read on the room screen. */
  showOnPhones: boolean;
  phase: QuizPhase;
  /** Current question; -1 in the lobby. */
  index: number;
  /** Increases on every phase change: a command or an answer names the step it was made for. */
  step: number;
  /** While a question is open: when answers start and stop counting. */
  opensAt: number | null;
  closesAt: number | null;
  createdAt: number;
  lastActivityAt: number;
  idleMs: number;
  hardExpiresAt: number;
  /** Increases on every change of the session row. */
  version: number;
}

export interface QuizPlayerRecord {
  workspaceId: string;
  sessionId: string;
  /** Random per-quiz participant id. */
  id: string;
  name: string;
  /** Normalised name, unique per quiz. */
  nameKey: string;
  joinedAt: number;
}

export interface QuizAnswerRecord {
  workspaceId: string;
  sessionId: string;
  question: number;
  participant: string;
  choice: number;
  /** Time taken, from the moment answers opened. */
  ms: number;
  points: number;
}

export type QuizSessionPatch = Partial<
  Pick<
    QuizSessionRecord,
    "title" | "questions" | "showOnPhones" | "phase" | "index" | "step" | "opensAt" | "closesAt"
  >
>;

/** Storage port of quizzes. */
export interface QuizStore {
  /** Returns false when the code is taken. */
  insertSession(session: QuizSessionRecord): Promise<boolean>;
  getSession(workspaceId: string, id: string): Promise<QuizSessionRecord | null>;
  getSessionByCode(code: string): Promise<QuizSessionRecord | null>;
  /** Every quiz of the workspace, newest first. */
  listSessions(workspaceId: string): Promise<QuizSessionRecord[]>;
  /**
   * Applies `patch` and bumps `version`. With `expectedStep`, only while the quiz is still at that step.
   * `null` when the quiz does not exist or the step moved.
   */
  patchSession(
    workspaceId: string,
    id: string,
    patch: QuizSessionPatch,
    expectedStep?: number,
  ): Promise<QuizSessionRecord | null>;
  touch(workspaceId: string, id: string, at: number): Promise<void>;
  /** Deletes the quiz with its players and answers; returns how many there were, or `null`. */
  deleteSession(
    workspaceId: string,
    id: string,
  ): Promise<{ players: number; answers: number } | null>;
  /** Quizzes of every workspace that are idle or past their hard expiry at `now`. */
  listExpired(now: number): Promise<QuizSessionRecord[]>;

  /** One atomic step: already joined, name taken, limit, insert. */
  addPlayer(
    player: QuizPlayerRecord,
    max: number,
  ): Promise<
    { kind: "ok" } | { kind: "joined"; player: QuizPlayerRecord } | { kind: "taken" | "full" }
  >;
  /** Removes the player and their answers. */
  removePlayer(workspaceId: string, sessionId: string, id: string): Promise<boolean>;
  /** In join order. */
  listPlayers(workspaceId: string, sessionId: string): Promise<QuizPlayerRecord[]>;
  /**
   * One atomic step: the quiz is still at `step` with that question open, and this is the player's first answer to it.
   */
  addAnswer(answer: QuizAnswerRecord, step: number): Promise<"ok" | "duplicate" | "closed">;
  listAnswers(workspaceId: string, sessionId: string): Promise<QuizAnswerRecord[]>;
  clearAnswers(workspaceId: string, sessionId: string): Promise<void>;
}

export interface QuizStanding {
  rank: number;
  /** Rank before the last question; `null` when there was none. */
  previousRank: number | null;
  name: string;
  score: number;
  /** Points of the last closed question. */
  gained: number;
}

/** What the presenter's live controls and the room screen show. */
export interface QuizRoomView {
  title: string;
  phase: QuizPhase;
  step: number;
  index: number;
  total: number;
  opensAt: number | null;
  closesAt: number | null;
  playerCount: number;
  /** Lobby only: the latest names, newest last. */
  names: string[];
  /** How many answered the current question. */
  answered: number;
  question: {
    text: string;
    options: string[];
    seconds: number;
    /** `null` until the question is closed. */
    correct: number | null;
  } | null;
  /** Answers per option, once the question is closed. */
  distribution: number[] | null;
  /** Scores: the top 5. Podium: the top 10. Otherwise empty. */
  standings: QuizStanding[];
}

/** What one player's phone shows. */
export interface QuizPlayerView {
  title: string;
  phase: QuizPhase;
  step: number;
  index: number;
  total: number;
  opensAt: number | null;
  closesAt: number | null;
  playerCount: number;
  name: string;
  /** Without `showOnPhones`, `text` and every option are empty: their number is all a phone needs. */
  question: { text: string; options: string[]; seconds: number } | null;
  /** The choice already sent for the current question. */
  choice: number | null;
  /** Once the question is closed. `correct` is false for no answer. */
  result: { correct: boolean; correctChoice: number; points: number } | null;
  /** From closed questions only. */
  score: number;
  rank: number;
}

/** Questions whose answers count: the current one only once it is closed. */
export function closedCount(s: Pick<QuizSessionRecord, "phase" | "index">): number {
  return s.phase === "question" ? s.index : s.index + 1;
}

export function pointsFor(correct: boolean, ms: number, seconds: number): number {
  if (!correct) return 0;
  const part = Math.min(Math.max(ms / (seconds * 1000), 0), 1);
  return Math.round(QUIZ_MAX_POINTS * (1 - part / 2));
}

export interface Ranked extends QuizStanding {
  id: string;
}

/** By score; on a tie, the faster correct answers, then who joined first. */
export function standings(
  players: readonly QuizPlayerRecord[],
  answers: readonly QuizAnswerRecord[],
  closed: number,
): Ranked[] {
  const totals = (upTo: number) => {
    const by = new Map<string, { score: number; ms: number }>();
    for (const a of answers) {
      if (a.question >= upTo || a.points === 0) continue;
      const t = by.get(a.participant) ?? { score: 0, ms: 0 };
      t.score += a.points;
      t.ms += a.ms;
      by.set(a.participant, t);
    }
    return players
      .map((p) => ({ p, ...(by.get(p.id) ?? { score: 0, ms: 0 }) }))
      .sort((a, b) => b.score - a.score || a.ms - b.ms || a.p.joinedAt - b.p.joinedAt);
  };
  const before = new Map(closed > 1 ? totals(closed - 1).map((t, i) => [t.p.id, i + 1]) : []);
  const last = new Map(
    answers.filter((a) => a.question === closed - 1).map((a) => [a.participant, a.points]),
  );
  return totals(closed).map((t, i) => ({
    id: t.p.id,
    rank: i + 1,
    previousRank: before.get(t.p.id) ?? null,
    name: t.p.name,
    score: t.score,
    gained: last.get(t.p.id) ?? 0,
  }));
}

export function roomView(
  s: QuizSessionRecord,
  players: readonly QuizPlayerRecord[],
  answers: readonly QuizAnswerRecord[],
): QuizRoomView {
  const q = s.phase === "lobby" || s.phase === "podium" ? undefined : s.questions[s.index];
  const closed = s.phase !== "question";
  const current = answers.filter((a) => a.question === s.index);
  const top = s.phase === "scores" ? 5 : s.phase === "podium" ? 10 : 0;
  return {
    title: s.title,
    phase: s.phase,
    step: s.step,
    index: s.index,
    total: s.questions.length,
    opensAt: s.opensAt,
    closesAt: s.closesAt,
    playerCount: players.length,
    names: s.phase === "lobby" ? players.slice(-QUIZ_NAMES_SHOWN).map((p) => p.name) : [],
    answered: q ? current.length : 0,
    question: q
      ? { text: q.text, options: q.options, seconds: q.seconds, correct: closed ? q.correct : null }
      : null,
    distribution:
      q && closed ? q.options.map((_, i) => current.filter((a) => a.choice === i).length) : null,
    standings:
      top === 0
        ? []
        : standings(players, answers, closedCount(s))
            .slice(0, top)
            .map(({ id: _id, ...rest }) => rest),
  };
}

/** One view per player, computing the ranking once. Players who are not in the quiz are absent. */
export function playerViews(
  s: QuizSessionRecord,
  players: readonly QuizPlayerRecord[],
  answers: readonly QuizAnswerRecord[],
): Map<string, QuizPlayerView> {
  const q = s.phase === "lobby" || s.phase === "podium" ? undefined : s.questions[s.index];
  const closed = s.phase !== "question";
  const mine = new Map(
    answers.filter((a) => a.question === s.index).map((a) => [a.participant, a]),
  );
  return new Map(
    standings(players, answers, closedCount(s)).map((r) => {
      const answer = mine.get(r.id);
      const view: QuizPlayerView = {
        title: s.title,
        phase: s.phase,
        step: s.step,
        index: s.index,
        total: s.questions.length,
        opensAt: s.opensAt,
        closesAt: s.closesAt,
        playerCount: players.length,
        name: r.name,
        question: q
          ? {
              text: s.showOnPhones ? q.text : "",
              options: s.showOnPhones ? q.options : q.options.map(() => ""),
              seconds: q.seconds,
            }
          : null,
        choice: q ? (answer?.choice ?? null) : null,
        result:
          q && closed
            ? {
                correct: answer?.choice === q.correct,
                correctChoice: q.correct,
                points: answer?.points ?? 0,
              }
            : null,
        score: r.score,
        rank: r.rank,
      };
      return [r.id, view];
    }),
  );
}

const length = (value: string) => [...value].length;

function cleanField(value: unknown, max: number, path: string): string {
  // `cleanTitle` normalises a line but also truncates; a longer input must fail instead.
  const raw = typeof value === "string" && value.length <= max * 4 ? value : "";
  const text = cleanQuizLine(raw);
  if (length(text) < 1 || length(text) > max) {
    throw validationError(`This field has 1 to ${max} characters`, { path });
  }
  return text;
}

// The same controls and invisible or direction-changing characters that questions remove (qa.ts).
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE =
  /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;

function cleanQuizLine(value: string): string {
  return value
    .normalize("NFC")
    .replace(CONTROLS, " ")
    .replace(INVISIBLE, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanQuizQuestions(value: unknown): QuizQuestion[] {
  if (!Array.isArray(value) || value.length > QUIZ_MAX_QUESTIONS) {
    throw validationError(`A quiz has at most ${QUIZ_MAX_QUESTIONS} questions`, {
      path: "questions",
    });
  }
  return value.map((raw: unknown, i) => {
    const q = (raw ?? {}) as Partial<Record<keyof QuizQuestion, unknown>>;
    const path = `questions.${i}`;
    if (
      !Array.isArray(q.options) ||
      q.options.length < QUIZ_OPTIONS_MIN ||
      q.options.length > QUIZ_OPTIONS_MAX
    ) {
      throw validationError(`A question has ${QUIZ_OPTIONS_MIN} to ${QUIZ_OPTIONS_MAX} options`, {
        path: `${path}.options`,
      });
    }
    const correct = q.correct;
    if (typeof correct !== "number" || !Number.isInteger(correct) || !(correct in q.options)) {
      throw validationError("Mark the correct option", { path: `${path}.correct` });
    }
    if (!QUIZ_SECONDS.includes(q.seconds as (typeof QUIZ_SECONDS)[number])) {
      throw validationError(`Seconds is one of ${QUIZ_SECONDS.join(", ")}`, {
        path: `${path}.seconds`,
      });
    }
    return {
      text: cleanField(q.text, QUIZ_TEXT_MAX, `${path}.text`),
      options: q.options.map((o, j) => cleanField(o, QUIZ_OPTION_MAX, `${path}.options.${j}`)),
      correct,
      seconds: q.seconds as number,
    };
  });
}

/** Nicknames are compared without case, accents or punctuation, so look-alikes cannot coexist. */
export function nicknameKey(name: string): string {
  const key = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, "");
  return key === "" ? name : key;
}

export function quizExpiresAt(s: QuizSessionRecord): number {
  return Math.min(s.lastActivityAt + s.idleMs, s.hardExpiresAt);
}

export interface QuizDeps {
  store: QuizStore;
  clock: Clock;
  ids: IdGenerator;
  random: RandomSource;
  audit?: AuditLog;
  idleMs?: number;
}

export interface QuizData {
  session: QuizSessionRecord;
  players: QuizPlayerRecord[];
  answers: QuizAnswerRecord[];
}

export interface Quizzes {
  /** Owner or an agent with `quiz:draft`, like `list`, `get` and `update`. Everything else is the owner's. */
  create(
    p: Principal,
    input: { title?: unknown; questions?: unknown; showOnPhones?: unknown },
    call?: CallContext,
  ): Promise<QuizSessionRecord>;
  list(p: Principal): Promise<QuizSessionRecord[]>;
  get(p: Principal, id: string): Promise<QuizSessionRecord>;
  /** Title any time; questions and `showOnPhones` only in the lobby. */
  update(
    p: Principal,
    id: string,
    patch: { title?: unknown; questions?: unknown; showOnPhones?: unknown },
    call?: CallContext,
  ): Promise<QuizSessionRecord>;
  /** Moves to the next phase. `step` is the one the presenter saw: a repeated click changes nothing. */
  next(p: Principal, id: string, step: number): Promise<QuizSessionRecord>;
  /** Back to the lobby with the same players and no points. */
  reset(p: Principal, id: string): Promise<QuizSessionRecord>;
  kick(p: Principal, id: string, participant: string): Promise<void>;
  end(p: Principal, id: string, call?: CallContext): Promise<void>;

  /** No principal: an open quiz by its code, or `null`. */
  byCode(code: unknown): Promise<QuizSessionRecord | null>;
  /** No principal: an open quiz by id, or `null`. */
  open(id: unknown): Promise<QuizSessionRecord | null>;
  join(id: string, participant: string, name: unknown): Promise<QuizPlayerRecord>;
  answer(
    id: string,
    participant: string,
    input: { step: unknown; choice: unknown },
  ): Promise<QuizSessionRecord>;
  /** Closes the open question when its time is up or everybody answered; returns the quiz if it did. */
  settle(id: string): Promise<QuizSessionRecord | null>;
  /** Everything the views are built from, or `null` when the quiz is gone. */
  data(id: string): Promise<QuizData | null>;
  /** Destroys expired quizzes; returns them so the server can tell whoever is connected. */
  sweep(): Promise<QuizSessionRecord[]>;
}

const notFound = () =>
  new DomainError("NOT_FOUND", "This quiz is not open anymore", {
    hint: "Create a new quiz to get a new code.",
  });

const conflict = (message: string, hint: string) =>
  new DomainError("REVISION_CONFLICT", message, { hint });

export function createQuizzes(deps: QuizDeps): Quizzes {
  const { store, clock, ids, random } = deps;
  const idleMs = deps.idleMs ?? QUIZ_IDLE_MS;

  const audit = async (
    s: QuizSessionRecord,
    actor: Principal["actor"],
    action: string,
    call: CallContext | undefined,
    detail: Record<string, unknown> | null,
    tokenId?: string,
  ): Promise<void> => {
    if (!deps.audit) return;
    try {
      // Counts only: never questions, names or the code.
      await deps.audit.append({
        workspaceId: s.workspaceId,
        id: ids.ulid(),
        at: clock.now(),
        actor,
        tokenId: tokenId ?? null,
        action,
        target: `quiz:${s.id}`,
        ip: actor === "owner" ? (call?.ip ?? null) : null,
        result: "ok",
        detail,
      });
    } catch {
      // Auditing must not break the talk.
    }
  };

  const isGone = (s: QuizSessionRecord) => clock.now() >= quizExpiresAt(s);
  const touch = (s: QuizSessionRecord) => store.touch(s.workspaceId, s.id, clock.now());

  const destroy = async (
    s: QuizSessionRecord,
    actor: Principal["actor"],
    action: string,
    call?: CallContext,
  ): Promise<boolean> => {
    const counts = await store.deleteSession(s.workspaceId, s.id);
    if (counts === null) return false;
    await audit(s, actor, action, call, counts);
    return true;
  };

  const ownerSession = async (p: Principal, id: string): Promise<QuizSessionRecord> => {
    requireOwner(p, "run a quiz");
    return findSession(p, id);
  };

  const findSession = async (p: Principal, id: string): Promise<QuizSessionRecord> => {
    const s = isUlid(id) ? await store.getSession(p.workspaceId, id) : null;
    if (s === null || isGone(s)) throw notFound();
    return s;
  };

  const openSession = async (id: unknown): Promise<QuizSessionRecord | null> => {
    if (typeof id !== "string" || !isUlid(id)) return null;
    // Audience calls carry only the quiz id; v1 has one workspace (`default`).
    const s = await store.getSession(DEFAULT_WORKSPACE_ID, id);
    return s === null || isGone(s) ? null : s;
  };

  const required = async (id: string): Promise<QuizSessionRecord> => {
    const s = await openSession(id);
    if (s === null) throw notFound();
    return s;
  };

  const live = async (workspaceId: string): Promise<QuizSessionRecord[]> =>
    (await store.listSessions(workspaceId)).filter((s) => !isGone(s));

  /** The next phase of `s`, applied only if nobody else moved it first. */
  const move = (s: QuizSessionRecord, patch: QuizSessionPatch): Promise<QuizSessionRecord | null> =>
    store.patchSession(s.workspaceId, s.id, { ...patch, step: s.step + 1 }, s.step);

  const openQuestion = (s: QuizSessionRecord, index: number) => {
    const opensAt = clock.now() + QUIZ_LEAD_MS;
    const seconds = s.questions[index]?.seconds ?? QUIZ_SECONDS[1];
    return move(s, { phase: "question", index, opensAt, closesAt: opensAt + seconds * 1000 });
  };

  const closeQuestion = (s: QuizSessionRecord) =>
    move(s, { phase: "reveal", opensAt: null, closesAt: null });

  return {
    async create(p, input, call) {
      requireScope(p, "quiz:draft");
      // Checked before anything is stored: a bad question must not leave an empty quiz behind.
      const questions = input.questions === undefined ? [] : cleanQuizQuestions(input.questions);
      if ((await live(p.workspaceId)).length >= QUIZ_MAX_SESSIONS) {
        throw new DomainError("LIMIT_EXCEEDED", `At most ${QUIZ_MAX_SESSIONS} open quizzes`, {
          hint: "End one of the open quizzes first.",
          details: { limit: QUIZ_MAX_SESSIONS },
        });
      }
      const now = clock.now();
      const session: QuizSessionRecord = {
        workspaceId: p.workspaceId,
        id: ids.ulid(),
        code: newCode(random),
        title: cleanTitle(input.title),
        questions,
        showOnPhones: input.showOnPhones === true,
        phase: "lobby",
        index: -1,
        step: 0,
        opensAt: null,
        closesAt: null,
        createdAt: now,
        lastActivityAt: now,
        idleMs,
        hardExpiresAt: now + QUIZ_HARD_TTL_MS,
        version: 1,
      };
      let attempts = 0;
      while (!(await store.insertSession(session))) {
        if (++attempts > 20) throw new DomainError("INTERNAL", "No free code", { hint: "Retry." });
        session.code = newCode(random);
      }
      await audit(session, p.actor, "quiz.create", call, null, p.tokenId);
      return session;
    },

    async list(p) {
      requireScope(p, "quiz:draft");
      return live(p.workspaceId);
    },

    async get(p, id) {
      requireScope(p, "quiz:draft");
      return findSession(p, id);
    },

    async update(p, id, patch, call) {
      requireScope(p, "quiz:draft");
      const s = await findSession(p, id);
      const next: QuizSessionPatch = {};
      if (typeof patch.title === "string") next.title = cleanTitle(patch.title);
      if (patch.questions !== undefined) {
        if (s.phase !== "lobby") {
          throw conflict("The quiz is running", "Go back to the lobby to edit its questions.");
        }
        next.questions = cleanQuizQuestions(patch.questions);
      }
      if (typeof patch.showOnPhones === "boolean") {
        if (s.phase !== "lobby") {
          throw conflict("The quiz is running", "Go back to the lobby to change what phones show.");
        }
        next.showOnPhones = patch.showOnPhones;
      }
      const updated = await store.patchSession(s.workspaceId, s.id, next, s.step);
      if (updated === null) throw conflict("The quiz moved on", "Reload and try again.");
      await touch(updated);
      if (p.actor === "agent") {
        const detail = { questions: updated.questions.length };
        await audit(updated, p.actor, "quiz.update", call, detail, p.tokenId);
      }
      return updated;
    },

    async next(p, id, step) {
      const s = await ownerSession(p, id);
      await touch(s);
      if (s.step !== step) return s;
      let moved: QuizSessionRecord | null;
      if (s.phase === "lobby") {
        if (s.questions.length === 0) {
          throw validationError("Add a question first", { path: "questions" });
        }
        moved = await openQuestion(s, 0);
      } else if (s.phase === "question") {
        moved = await closeQuestion(s);
      } else if (s.phase === "reveal") {
        const last = s.index >= s.questions.length - 1;
        moved = await move(s, { phase: last ? "podium" : "scores" });
      } else if (s.phase === "scores") {
        moved = await openQuestion(s, s.index + 1);
      } else {
        moved = s;
      }
      return moved ?? (await ownerSession(p, id));
    },

    async reset(p, id) {
      const s = await ownerSession(p, id);
      const moved = await move(s, { phase: "lobby", index: -1, opensAt: null, closesAt: null });
      if (moved === null) throw conflict("The quiz moved on", "Reload and try again.");
      await store.clearAnswers(s.workspaceId, s.id);
      await touch(moved);
      return moved;
    },

    async kick(p, id, participant) {
      const s = await ownerSession(p, id);
      if (!(await store.removePlayer(s.workspaceId, s.id, participant))) throw notFound();
      await touch(s);
    },

    async end(p, id, call) {
      const s = await ownerSession(p, id);
      if (!(await destroy(s, "owner", "quiz.end", call))) throw notFound();
    },

    async byCode(code) {
      if (typeof code !== "string") return null;
      const normal = code.toLowerCase();
      if (!QA_CODE_PATTERN.test(normal)) return null;
      const s = await store.getSessionByCode(normal);
      return s === null || isGone(s) ? null : s;
    },

    open: openSession,

    async join(id, participant, name) {
      const s = await required(id);
      const clean = [...(cleanName(name) ?? "")].slice(0, QUIZ_NICKNAME_MAX).join("").trim();
      if (clean === "") throw validationError("Choose a nickname", { path: "name" });
      const player: QuizPlayerRecord = {
        workspaceId: s.workspaceId,
        sessionId: s.id,
        id: participant,
        name: clean,
        nameKey: nicknameKey(clean),
        joinedAt: clock.now(),
      };
      const result = await store.addPlayer(player, QUIZ_MAX_PLAYERS);
      if (result.kind === "taken") {
        throw conflict("That nickname is taken", "Choose another nickname.");
      }
      if (result.kind === "full") {
        throw new DomainError("LIMIT_EXCEEDED", "This quiz is full", {
          hint: "Watch the room screen.",
          details: { limit: QUIZ_MAX_PLAYERS },
        });
      }
      await touch(s);
      return result.kind === "joined" ? result.player : player;
    },

    async answer(id, participant, input) {
      const s = await required(id);
      const q = s.questions[s.index];
      const closed = () => conflict("This question is closed", "Wait for the next question.");
      if (s.phase !== "question" || !q || input.step !== s.step) throw closed();
      const { choice } = input;
      if (typeof choice !== "number" || !Number.isInteger(choice) || !(choice in q.options)) {
        throw validationError("Choose one of the options", { path: "choice" });
      }
      const now = clock.now();
      const opensAt = s.opensAt ?? now;
      if (now < opensAt || now > (s.closesAt ?? now) + QUIZ_GRACE_MS) throw closed();
      const player = (await store.listPlayers(s.workspaceId, s.id)).find(
        (p) => p.id === participant,
      );
      if (!player) throw notFound();
      const ms = Math.min(now - opensAt, q.seconds * 1000);
      const result = await store.addAnswer(
        {
          workspaceId: s.workspaceId,
          sessionId: s.id,
          question: s.index,
          participant,
          choice,
          ms,
          points: pointsFor(choice === q.correct, ms, q.seconds),
        },
        s.step,
      );
      // A repeated tap keeps the first answer and is not an error.
      if (result === "closed") throw closed();
      await touch(s);
      return s;
    },

    async settle(id) {
      const s = await openSession(id);
      if (s === null || s.phase !== "question") return null;
      let due = clock.now() > (s.closesAt ?? 0) + QUIZ_GRACE_MS;
      if (!due) {
        const players = await store.listPlayers(s.workspaceId, s.id);
        const answers = await store.listAnswers(s.workspaceId, s.id);
        const done = new Set(
          answers.filter((a) => a.question === s.index).map((a) => a.participant),
        );
        due = players.length > 0 && players.every((p) => done.has(p.id));
      }
      return due ? closeQuestion(s) : null;
    },

    async data(id) {
      const session = await openSession(id);
      if (session === null) return null;
      const players = await store.listPlayers(session.workspaceId, session.id);
      const answers = await store.listAnswers(session.workspaceId, session.id);
      return { session, players, answers };
    },

    async sweep() {
      const gone: QuizSessionRecord[] = [];
      for (const s of await store.listExpired(clock.now())) {
        if (await destroy(s, "system", "quiz.expire")) gone.push(s);
      }
      return gone;
    },
  };
}
