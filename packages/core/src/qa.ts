// SPDX-License-Identifier: AGPL-3.0-or-later
// Audience questions (ADR-027, docs/spec/questions.md).
//
// - A questions page is its own object with an optional link to a deck. Only the owner creates, moderates and ends it.
// - Anonymous people ask and upvote. They are identified by a random per-page participant id the server has verified
//   (a signed ticket); nothing else about them is stored.
// - It is destroyed (rows deleted) when the owner ends it, after 2 h without activity, or 12 h after creation.
//
// Zero I/O: storage is the `QaStore` port, randomness and time are injected.

import { DomainError, validationError } from "./errors.js";
import type { AuditLog, Clock, IdGenerator } from "./ports.js";
import {
  type CallContext,
  DEFAULT_WORKSPACE_ID,
  type Principal,
  requireOwner,
} from "./principal.js";
import { isUlid, type RandomSource } from "./ulid.js";

export const QA_IDLE_MS = 2 * 60 * 60 * 1000;
export const QA_HARD_TTL_MS = 12 * 60 * 60 * 1000;
export const QA_MAX_SESSIONS = 20;
export const QA_MAX_QUESTIONS = 500;
export const QA_QUESTION_MIN = 3;
export const QA_QUESTION_MAX = 280;
export const QA_NAME_MAX = 40;
export const QA_TITLE_MAX = 80;
/** No 0/o, 1/l/i: the code is read from a projector and typed on a phone. */
export const QA_CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const QA_CODE_PATTERN = /^[23456789abcdefghjkmnpqrstuvwxyz]{4}$/;
/** Activity is written at most this often, so a burst of votes does not hammer the database. */
const TOUCH_EVERY_MS = 60_000;

export type QuestionStatus = "visible" | "held" | "hidden";
export type ScreenShow = "none" | "code" | "question";

export interface QaSessionRecord {
  workspaceId: string;
  /** ULID. */
  id: string;
  code: string;
  deckId: string | null;
  title: string;
  accepting: boolean;
  /** Hold every new question until the presenter approves it. */
  review: boolean;
  screen: ScreenShow;
  screenQuestion: string | null;
  createdAt: number;
  lastActivityAt: number;
  idleMs: number;
  hardExpiresAt: number;
  /** Increases on every change of the page or its questions. */
  version: number;
}

export interface QuestionRecord {
  workspaceId: string;
  id: string;
  sessionId: string;
  /** Random per-page participant id. */
  author: string;
  name: string | null;
  text: string;
  /** Normalised text, unique per page (duplicates become a vote). */
  textKey: string;
  status: QuestionStatus;
  answeredAt: number | null;
  votes: number;
  createdAt: number;
}

export type QaSessionPatch = Partial<
  Pick<QaSessionRecord, "accepting" | "review" | "title" | "screen" | "screenQuestion" | "code">
>;

export interface VoteResult {
  changed: boolean;
  votes: number;
}

/** Storage port of questions pages. Every change to a page or its questions increases `version`. */
export interface QaStore {
  /** Returns false when the code is taken. */
  insertSession(session: QaSessionRecord): Promise<boolean>;
  getSession(workspaceId: string, id: string): Promise<QaSessionRecord | null>;
  getSessionByCode(code: string): Promise<QaSessionRecord | null>;
  /** Every page of the workspace, newest first (expired ones included; the use cases filter them). */
  listSessions(workspaceId: string): Promise<QaSessionRecord[]>;
  /** `null` when the page does not exist. Returns `false` instead when `patch.code` is taken. */
  patchSession(
    workspaceId: string,
    id: string,
    patch: QaSessionPatch,
  ): Promise<QaSessionRecord | false | null>;
  touch(workspaceId: string, id: string, at: number): Promise<void>;
  /** Deletes the page with its questions and votes; returns how many there were, or `null`. */
  deleteSession(
    workspaceId: string,
    id: string,
  ): Promise<{ questions: number; votes: number } | null>;
  /** Pages of every workspace that are idle or past their hard expiry at `now`. */
  listExpired(now: number): Promise<QaSessionRecord[]>;

  /** One atomic step: duplicate check, limit check, insert. */
  insertQuestion(
    question: QuestionRecord,
    max: number,
  ): Promise<{ kind: "ok" } | { kind: "duplicate"; existing: QuestionRecord } | { kind: "limit" }>;
  getQuestion(workspaceId: string, sessionId: string, id: string): Promise<QuestionRecord | null>;
  /** Oldest first. */
  listQuestions(workspaceId: string, sessionId: string): Promise<QuestionRecord[]>;
  /** `null` when the question does not exist. */
  updateQuestion(
    workspaceId: string,
    sessionId: string,
    id: string,
    patch: { status?: QuestionStatus; answeredAt?: number | null },
  ): Promise<QuestionRecord | null>;
  /** One vote per participant and question. `null` when the question does not exist. */
  addVote(
    workspaceId: string,
    sessionId: string,
    questionId: string,
    participant: string,
    at: number,
  ): Promise<VoteResult | null>;
  removeVote(
    workspaceId: string,
    sessionId: string,
    questionId: string,
    participant: string,
  ): Promise<VoteResult | null>;
  /** Ids of the questions of the page this participant voted for. */
  votedBy(workspaceId: string, sessionId: string, participant: string): Promise<string[]>;
}

export interface QaDeps {
  store: QaStore;
  clock: Clock;
  ids: IdGenerator;
  random: RandomSource;
  audit?: AuditLog;
  idleMs?: number;
}

export interface AudienceQuestion {
  id: string;
  text: string;
  name: string | null;
  votes: number;
  answered: boolean;
  mine: boolean;
  held: boolean;
  createdAt: number;
}

export interface HostQuestion {
  id: string;
  text: string;
  name: string | null;
  votes: number;
  status: QuestionStatus;
  answered: boolean;
  createdAt: number;
}

export function hostView(q: QuestionRecord): HostQuestion {
  return {
    id: q.id,
    text: q.text,
    name: q.name,
    votes: q.votes,
    status: q.status,
    answered: q.answeredAt !== null,
    createdAt: q.createdAt,
  };
}

/** What one person in the audience may see: visible questions, and their own while held. Never hidden ones. */
export function audienceView(q: QuestionRecord, participant: string): AudienceQuestion | null {
  const mine = participant !== "" && q.author === participant;
  if (q.status === "hidden" || (q.status === "held" && !mine)) return null;
  return {
    id: q.id,
    text: q.text,
    name: q.name,
    votes: q.votes,
    answered: q.answeredAt !== null,
    mine,
    held: q.status === "held",
    createdAt: q.createdAt,
  };
}

/** Answered last; then by votes or recency; the older one first on a tie. */
export function sortQuestions<T extends { votes: number; answered: boolean; createdAt: number }>(
  list: readonly T[],
  order: "top" | "new",
): T[] {
  return [...list].sort(
    (a, b) =>
      Number(a.answered) - Number(b.answered) ||
      (order === "top"
        ? b.votes - a.votes || a.createdAt - b.createdAt
        : b.createdAt - a.createdAt),
  );
}

// Controls and invisible or direction-changing characters. U+200D (zero-width joiner) stays: emoji need it.
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const INVISIBLE =
  /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;

function cleanLine(value: string): string {
  return value
    .normalize("NFC")
    .replace(CONTROLS, " ")
    .replace(INVISIBLE, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const length = (value: string) => [...value].length;

export function cleanQuestionText(value: unknown): string {
  // The raw bound keeps the cleaning itself cheap.
  const text = typeof value === "string" && value.length <= 4000 ? cleanLine(value) : "";
  if (length(text) < QA_QUESTION_MIN || length(text) > QA_QUESTION_MAX) {
    throw validationError(`A question has ${QA_QUESTION_MIN} to ${QA_QUESTION_MAX} characters`, {
      path: "text",
    });
  }
  return text;
}

/** `null` means anonymous. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = [...cleanLine(value.slice(0, 400))].slice(0, QA_NAME_MAX).join("").trim();
  return name === "" ? null : name;
}

export function cleanTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  return [...cleanLine(value.slice(0, 800))].slice(0, QA_TITLE_MAX).join("").trim();
}

export function textKeyOf(text: string): string {
  const key = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, " ")
    .trim();
  return key === "" ? text : key;
}

/** Links are the main spam vector: they wait for the presenter. */
export function looksLikeLink(text: string): boolean {
  return /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|dev|app|ly|me|co|info|xyz|gg|link)\b/i.test(
    text,
  );
}

export function newCode(random: RandomSource): string {
  let code = "";
  while (code.length < 4) {
    const b = random(1)[0] as number;
    // Rejection sampling: 248 is the largest multiple of 31 in a byte.
    if (b < 248) code += QA_CODE_ALPHABET.charAt(b % QA_CODE_ALPHABET.length);
  }
  return code;
}

export function expiresAtOf(s: QaSessionRecord): number {
  return Math.min(s.lastActivityAt + s.idleMs, s.hardExpiresAt);
}

export interface Questions {
  /** Owner. Returns the deck's open page, or creates one. */
  start(
    p: Principal,
    input: { deckId?: unknown; title?: unknown },
    call?: CallContext,
  ): Promise<{ session: QaSessionRecord; created: boolean }>;
  list(p: Principal, deckId?: string): Promise<QaSessionRecord[]>;
  get(p: Principal, id: string): Promise<QaSessionRecord>;
  questions(p: Principal, id: string): Promise<QuestionRecord[]>;
  update(
    p: Principal,
    id: string,
    patch: { accepting?: unknown; review?: unknown; title?: unknown },
  ): Promise<QaSessionRecord>;
  rotateCode(p: Principal, id: string): Promise<QaSessionRecord>;
  setScreen(
    p: Principal,
    id: string,
    input: { show: unknown; questionId?: unknown },
  ): Promise<QaSessionRecord>;
  moderate(
    p: Principal,
    id: string,
    questionId: string,
    patch: { status?: unknown; answered?: unknown },
  ): Promise<{ session: QaSessionRecord; question: QuestionRecord }>;
  end(p: Principal, id: string, call?: CallContext): Promise<void>;

  /** No principal: an open page by its code, or `null`. */
  byCode(code: unknown): Promise<QaSessionRecord | null>;
  /** No principal: an open page by id, or `null`. */
  open(id: unknown): Promise<QaSessionRecord | null>;
  ask(
    id: string,
    participant: string,
    input: { text: unknown; name?: unknown },
  ): Promise<{
    session: QaSessionRecord;
    question: QuestionRecord;
    duplicate: boolean;
    /** The text matches a question this person may not see: `question` is a stand-in, never to be published. */
    concealed?: boolean;
  }>;
  vote(
    id: string,
    participant: string,
    questionId: string,
    on: boolean,
  ): Promise<{ session: QaSessionRecord; votes: number; changed: boolean }>;
  snapshot(
    id: string,
    participant: string,
  ): Promise<{ session: QaSessionRecord; questions: AudienceQuestion[]; voted: string[] }>;

  /** Keeps a page alive while the presenter or the room screen is connected. */
  presence(id: string): Promise<void>;
  /** Destroys expired pages; returns them so the server can tell whoever is connected. */
  sweep(): Promise<QaSessionRecord[]>;
}

const notFound = () =>
  new DomainError("NOT_FOUND", "This questions page is not open anymore", {
    hint: "Open Questions again to get a new page and code.",
  });

export function createQuestions(deps: QaDeps): Questions {
  const { store, clock, ids, random } = deps;
  const idleMs = deps.idleMs ?? QA_IDLE_MS;
  /** Pages with a recent activity write, to throttle them. */
  const touched = new Map<string, number>();

  const audit = async (
    s: QaSessionRecord,
    actor: Principal["actor"],
    action: string,
    call: CallContext | undefined,
    detail: Record<string, unknown> | null,
  ): Promise<void> => {
    if (!deps.audit) return;
    try {
      // Counts only: never question text, names or the code.
      await deps.audit.append({
        workspaceId: s.workspaceId,
        id: ids.ulid(),
        at: clock.now(),
        actor,
        tokenId: null,
        action,
        target: `questions:${s.id}`,
        ip: actor === "owner" ? (call?.ip ?? null) : null,
        result: "ok",
        detail,
      });
    } catch {
      // Auditing must not break the talk.
    }
  };

  const isGone = (s: QaSessionRecord) => clock.now() >= expiresAtOf(s);

  const destroy = async (
    s: QaSessionRecord,
    actor: Principal["actor"],
    action: string,
    call?: CallContext,
  ): Promise<boolean> => {
    const counts = await store.deleteSession(s.workspaceId, s.id);
    touched.delete(s.id);
    if (counts === null) return false;
    await audit(s, actor, action, call, counts);
    return true;
  };

  const touch = async (s: QaSessionRecord): Promise<void> => {
    const now = clock.now();
    const last = Math.max(touched.get(s.id) ?? 0, s.lastActivityAt);
    if (now - last < TOUCH_EVERY_MS) return;
    touched.set(s.id, now);
    await store.touch(s.workspaceId, s.id, now);
  };

  const ownerSession = async (p: Principal, id: string): Promise<QaSessionRecord> => {
    requireOwner(p, "manage audience questions");
    const s = isUlid(id) ? await store.getSession(p.workspaceId, id) : null;
    if (s === null || isGone(s)) throw notFound();
    return s;
  };

  const openSession = async (id: unknown): Promise<QaSessionRecord | null> => {
    if (typeof id !== "string" || !isUlid(id)) return null;
    // Audience calls carry only the page id; v1 has one workspace (`default`).
    const s = await store.getSession(DEFAULT_WORKSPACE_ID, id);
    return s === null || isGone(s) ? null : s;
  };

  const required = async (id: string): Promise<QaSessionRecord> => {
    const s = await openSession(id);
    if (s === null) throw notFound();
    return s;
  };

  const patched = async (s: QaSessionRecord, patch: QaSessionPatch): Promise<QaSessionRecord> => {
    const next = await store.patchSession(s.workspaceId, s.id, patch);
    if (!next) throw notFound();
    await touch(next);
    return next;
  };

  const live = async (workspaceId: string): Promise<QaSessionRecord[]> =>
    (await store.listSessions(workspaceId)).filter((s) => !isGone(s));

  return {
    async start(p, input, call) {
      requireOwner(p, "open audience questions");
      const deckId = input.deckId === undefined || input.deckId === null ? null : input.deckId;
      if (deckId !== null && (typeof deckId !== "string" || !isUlid(deckId))) {
        throw validationError("Invalid deck id", { path: "deckId" });
      }
      const open = await live(p.workspaceId);
      const existing = deckId === null ? undefined : open.find((s) => s.deckId === deckId);
      if (existing) return { session: existing, created: false };
      if (open.length >= QA_MAX_SESSIONS) {
        throw new DomainError("LIMIT_EXCEEDED", `At most ${QA_MAX_SESSIONS} questions pages`, {
          hint: "End one of the open pages first.",
          details: { limit: QA_MAX_SESSIONS },
        });
      }
      const now = clock.now();
      const session: QaSessionRecord = {
        workspaceId: p.workspaceId,
        id: ids.ulid(),
        code: newCode(random),
        deckId,
        title: cleanTitle(input.title),
        accepting: true,
        review: false,
        screen: "none",
        screenQuestion: null,
        createdAt: now,
        lastActivityAt: now,
        idleMs,
        hardExpiresAt: now + QA_HARD_TTL_MS,
        version: 1,
      };
      let attempts = 0;
      while (!(await store.insertSession(session))) {
        if (++attempts > 20) throw new DomainError("INTERNAL", "No free code", { hint: "Retry." });
        session.code = newCode(random);
      }
      await audit(session, "owner", "qa.start", call, null);
      return { session, created: true };
    },

    async list(p, deckId) {
      requireOwner(p, "read audience questions");
      const open = await live(p.workspaceId);
      return deckId === undefined ? open : open.filter((s) => s.deckId === deckId);
    },

    get: ownerSession,

    async questions(p, id) {
      const s = await ownerSession(p, id);
      return store.listQuestions(s.workspaceId, s.id);
    },

    async update(p, id, patch) {
      const s = await ownerSession(p, id);
      const next: QaSessionPatch = {};
      if (typeof patch.accepting === "boolean") next.accepting = patch.accepting;
      if (typeof patch.review === "boolean") next.review = patch.review;
      if (typeof patch.title === "string") next.title = cleanTitle(patch.title);
      return patched(s, next);
    },

    async rotateCode(p, id) {
      const s = await ownerSession(p, id);
      for (let attempt = 0; attempt < 20; attempt++) {
        const next = await store.patchSession(s.workspaceId, s.id, { code: newCode(random) });
        if (next === null) throw notFound();
        if (next !== false) {
          await touch(next);
          return next;
        }
      }
      throw new DomainError("INTERNAL", "No free code", { hint: "Retry." });
    },

    async setScreen(p, id, input) {
      const s = await ownerSession(p, id);
      if (input.show !== "none" && input.show !== "code" && input.show !== "question") {
        throw validationError("show is none, code or question", { path: "show" });
      }
      let screenQuestion: string | null = null;
      if (input.show === "question") {
        const q =
          typeof input.questionId === "string"
            ? await store.getQuestion(s.workspaceId, s.id, input.questionId)
            : null;
        if (q === null || q.status !== "visible") {
          throw validationError("Only a visible question can be shown", { path: "questionId" });
        }
        screenQuestion = q.id;
      }
      return patched(s, { screen: input.show, screenQuestion });
    },

    async moderate(p, id, questionId, patch) {
      let s = await ownerSession(p, id);
      const change: { status?: QuestionStatus; answeredAt?: number | null } = {};
      if (patch.status === "visible" || patch.status === "hidden") change.status = patch.status;
      if (typeof patch.answered === "boolean") {
        change.answeredAt = patch.answered ? clock.now() : null;
      }
      const question = isUlid(questionId)
        ? await store.updateQuestion(s.workspaceId, s.id, questionId, change)
        : null;
      if (question === null) throw notFound();
      // A hidden question leaves the room screen at once.
      s =
        question.status === "hidden" && s.screenQuestion === question.id
          ? await patched(s, { screen: "none", screenQuestion: null })
          : ((await store.getSession(s.workspaceId, s.id)) ?? s);
      await touch(s);
      return { session: s, question };
    },

    async end(p, id, call) {
      const s = await ownerSession(p, id);
      if (!(await destroy(s, "owner", "qa.end", call))) throw notFound();
    },

    async byCode(code) {
      if (typeof code !== "string") return null;
      const normal = code.toLowerCase();
      if (!QA_CODE_PATTERN.test(normal)) return null;
      const s = await store.getSessionByCode(normal);
      return s === null || isGone(s) ? null : s;
    },

    open: openSession,

    async ask(id, participant, input) {
      const s = await required(id);
      if (!s.accepting) {
        throw new DomainError("REVISION_CONFLICT", "Questions are paused", {
          hint: "Wait until the presenter opens questions again.",
        });
      }
      const text = cleanQuestionText(input.text);
      const question: QuestionRecord = {
        workspaceId: s.workspaceId,
        id: ids.ulid(),
        sessionId: s.id,
        author: participant,
        name: cleanName(input.name),
        text,
        textKey: textKeyOf(text),
        status: s.review || looksLikeLink(text) ? "held" : "visible",
        answeredAt: null,
        votes: 0,
        createdAt: clock.now(),
      };
      const result = await store.insertQuestion(question, QA_MAX_QUESTIONS);
      if (result.kind === "limit") {
        throw new DomainError("LIMIT_EXCEEDED", "This page cannot take more questions", {
          hint: "Vote for one of the questions already asked.",
          details: { limit: QA_MAX_QUESTIONS },
        });
      }
      await touch(s);
      if (result.kind === "ok") {
        const session = (await store.getSession(s.workspaceId, s.id)) ?? s;
        return { session, question, duplicate: false };
      }
      const { existing } = result;
      if (audienceView(existing, participant) === null) {
        // A held question of someone else, or a hidden one: reveal nothing about it.
        return {
          session: s,
          question: { ...question, id: existing.id, status: "held" },
          duplicate: false,
          concealed: true,
        };
      }
      const vote = await store.addVote(s.workspaceId, s.id, existing.id, participant, clock.now());
      const session = (await store.getSession(s.workspaceId, s.id)) ?? s;
      return {
        session,
        question: { ...existing, votes: vote?.votes ?? existing.votes },
        duplicate: true,
      };
    },

    async vote(id, participant, questionId, on) {
      const s = await required(id);
      const q = isUlid(questionId)
        ? await store.getQuestion(s.workspaceId, s.id, questionId)
        : null;
      if (q === null || audienceView(q, participant) === null) throw notFound();
      const result = on
        ? await store.addVote(s.workspaceId, s.id, q.id, participant, clock.now())
        : await store.removeVote(s.workspaceId, s.id, q.id, participant);
      if (result === null) throw notFound();
      if (result.changed) await touch(s);
      return { session: s, ...result };
    },

    async snapshot(id, participant) {
      const s = await required(id);
      const all = await store.listQuestions(s.workspaceId, s.id);
      const questions = all.flatMap((q) => audienceView(q, participant) ?? []);
      const voted = await store.votedBy(s.workspaceId, s.id, participant);
      return { session: s, questions: sortQuestions(questions, "top"), voted };
    },

    async presence(id) {
      const s = await openSession(id);
      if (s !== null) await touch(s);
    },

    async sweep() {
      const gone: QaSessionRecord[] = [];
      for (const s of await store.listExpired(clock.now())) {
        if (await destroy(s, "system", "qa.expire")) gone.push(s);
      }
      return gone;
    },
  };
}
