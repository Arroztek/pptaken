// SPDX-License-Identifier: Apache-2.0
// In-memory fan-out of audience questions (ADR-027): one room per page, one view per role, vote counts batched so a
// whole room voting at once costs at most two frames per second per socket. The database is the source of truth; a
// client that sees a gap in `seq` or a new `boot` fetches a snapshot.

import type { QaAudienceQuestion, QaHostQuestion, QaRole, QaScreenState } from "./qa-protocol.js";

export const QA_VOTES_FLUSH_MS = 500;
/** A socket with more than this queued is too slow: it reconnects and takes a snapshot instead. */
export const QA_MAX_BUFFERED = 64 * 1024;

export interface QaSink {
  send(text: string): void;
  close(code: number, reason: string): void;
  buffered(): number;
}

export interface QaMember {
  id: string;
  role: QaRole;
  /** Participant id of an audience member; empty otherwise. */
  participant: string;
  sink: QaSink;
}

interface Room {
  members: Map<string, QaMember>;
  seq: number;
  votes: Map<string, number>;
  /** The question on the room screen, so its vote count stays live. */
  featured: { id: string; state: QaScreenState } | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class QaHub {
  private readonly rooms = new Map<string, Room>();
  private readonly memberRoom = new Map<string, string>();

  constructor(private readonly flushMs = QA_VOTES_FLUSH_MS) {}

  private room(sessionId: string): Room {
    let room = this.rooms.get(sessionId);
    if (!room) {
      room = {
        members: new Map(),
        seq: 0,
        votes: new Map(),
        featured: undefined,
        timer: undefined,
      };
      this.rooms.set(sessionId, room);
    }
    return room;
  }

  join(sessionId: string, member: QaMember): void {
    const room = this.room(sessionId);
    room.members.set(member.id, member);
    this.memberRoom.set(member.id, sessionId);
  }

  leave(memberId: string): void {
    const sessionId = this.memberRoom.get(memberId);
    if (sessionId === undefined) return;
    this.memberRoom.delete(memberId);
    this.rooms.get(sessionId)?.members.delete(memberId);
  }

  seq(sessionId: string): number {
    return this.rooms.get(sessionId)?.seq ?? 0;
  }

  /** Whether the presenter or the room screen is connected (keeps the page alive). */
  attended(sessionId: string): boolean {
    const members = this.rooms.get(sessionId)?.members.values() ?? [];
    for (const m of members) if (m.role !== "audience") return true;
    return false;
  }

  sessions(): string[] {
    return [...this.rooms.keys()];
  }

  private deliver(member: QaMember, text: string): void {
    if (member.sink.buffered() > QA_MAX_BUFFERED) {
      this.leave(member.id);
      member.sink.close(4009, "slow");
      return;
    }
    member.sink.send(text);
  }

  /** A new or changed question. Members who may not see it get a removal, so nobody has a gap in `seq`. */
  question(sessionId: string, host: QaHostQuestion, author: string): void {
    const room = this.room(sessionId);
    const seq = ++room.seq;
    const audience = (mine: boolean): string => {
      const visible = host.status === "visible" || (host.status === "held" && mine);
      if (!visible) return JSON.stringify({ v: 1, type: "q-remove", seq, id: host.id });
      const { status, ...rest } = host;
      const q: QaAudienceQuestion = { ...rest, mine, held: status === "held" };
      return JSON.stringify({ v: 1, type: "q", seq, q });
    };
    const forOthers = audience(false);
    const forAuthor = audience(true);
    const forHost = JSON.stringify({ v: 1, type: "q", seq, q: host });
    for (const m of room.members.values()) {
      if (m.role === "host") this.deliver(m, forHost);
      else if (m.role === "audience") {
        this.deliver(m, m.participant === author ? forAuthor : forOthers);
      }
    }
  }

  votes(sessionId: string, questionId: string, count: number): void {
    const room = this.room(sessionId);
    room.votes.set(questionId, count);
    room.timer ??= setTimeout(() => this.flush(sessionId), this.flushMs);
  }

  private flush(sessionId: string): void {
    const room = this.rooms.get(sessionId);
    if (!room) return;
    room.timer = undefined;
    if (room.votes.size === 0) return;
    const frame = JSON.stringify({ v: 1, type: "votes", seq: ++room.seq, counts: [...room.votes] });
    const featured = room.featured;
    const count = featured && room.votes.get(featured.id);
    room.votes.clear();
    for (const m of room.members.values()) if (m.role !== "screen") this.deliver(m, frame);
    if (featured?.state.question && count !== undefined) {
      const question = { ...featured.state.question, votes: count };
      this.screen(sessionId, { ...featured.state, question }, featured.id);
    }
  }

  state(sessionId: string, accepting: boolean, review: boolean): void {
    const room = this.room(sessionId);
    const frame = JSON.stringify({ v: 1, type: "room", seq: ++room.seq, accepting, review });
    for (const m of room.members.values()) if (m.role !== "screen") this.deliver(m, frame);
  }

  /** What the room sees: the screen and the presenter. No `seq`: each frame replaces the previous one. */
  screen(sessionId: string, state: QaScreenState, questionId: string | null = null): void {
    this.remember(sessionId, state, questionId);
    const frame = JSON.stringify({ v: 1, type: "screen", ...state });
    for (const m of this.room(sessionId).members.values()) {
      if (m.role !== "audience") this.deliver(m, frame);
    }
  }

  /** Notes which question the screen shows (also after a restart, when nothing has been published yet). */
  remember(sessionId: string, state: QaScreenState, questionId: string | null): void {
    this.room(sessionId).featured =
      state.question && questionId !== null ? { id: questionId, state } : undefined;
  }

  /** The page was destroyed: tell everyone and drop the room. */
  end(sessionId: string): void {
    const room = this.rooms.get(sessionId);
    if (!room) return;
    clearTimeout(room.timer);
    this.rooms.delete(sessionId);
    for (const m of room.members.values()) {
      this.memberRoom.delete(m.id);
      m.sink.send(JSON.stringify({ v: 1, type: "ended" }));
      m.sink.close(4004, "ended");
    }
  }

  close(code: number, reason: string): void {
    for (const room of this.rooms.values()) {
      clearTimeout(room.timer);
      for (const m of room.members.values()) m.sink.close(code, reason);
    }
    this.rooms.clear();
    this.memberRoom.clear();
  }
}
