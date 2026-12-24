// SPDX-License-Identifier: Apache-2.0
// In-memory fan-out of the live quiz (ADR-028). It holds sockets only: the server builds every frame from storage.

import type { QuizRole } from "./quiz-protocol.js";

/** A member that stops reading is dropped rather than buffered without bound. */
export const QUIZ_MAX_BUFFERED = 256 * 1024;

export interface QuizSink {
  send(text: string): void;
  close(code: number, reason: string): void;
  buffered(): number;
}

export interface QuizMember {
  id: string;
  role: QuizRole;
  /** Participant id of an audience member; empty otherwise. */
  participant: string;
  sink: QuizSink;
}

export class QuizHub {
  private readonly rooms = new Map<string, Map<string, QuizMember>>();
  private readonly memberRoom = new Map<string, string>();

  join(quizId: string, member: QuizMember): void {
    let room = this.rooms.get(quizId);
    if (!room) {
      room = new Map();
      this.rooms.set(quizId, room);
    }
    room.set(member.id, member);
    this.memberRoom.set(member.id, quizId);
  }

  leave(memberId: string): void {
    const quizId = this.memberRoom.get(memberId);
    if (quizId === undefined) return;
    this.memberRoom.delete(memberId);
    const room = this.rooms.get(quizId);
    room?.delete(memberId);
    if (room?.size === 0) this.rooms.delete(quizId);
  }

  members(quizId: string): QuizMember[] {
    return [...(this.rooms.get(quizId)?.values() ?? [])];
  }

  send(member: QuizMember, text: string): void {
    if (member.sink.buffered() > QUIZ_MAX_BUFFERED) {
      this.leave(member.id);
      member.sink.close(4009, "slow");
      return;
    }
    member.sink.send(text);
  }

  /** The quiz was destroyed: tell everyone and drop the room. */
  end(quizId: string): void {
    for (const m of this.members(quizId)) {
      this.leave(m.id);
      m.sink.send(JSON.stringify({ v: 1, type: "ended" }));
      m.sink.close(4004, "ended");
    }
  }

  close(code: number, reason: string): void {
    for (const room of this.rooms.values()) {
      for (const m of room.values()) m.sink.close(code, reason);
    }
    this.rooms.clear();
    this.memberRoom.clear();
  }
}
