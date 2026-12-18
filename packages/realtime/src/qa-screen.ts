// SPDX-License-Identifier: Apache-2.0
// The room screen's logic (ADR-027): what the projector shows on top of the slides. It only ever receives the join
// code or the one question the presenter picked. It draws nothing (qa-screen-view.ts does).

import { createSocketClient, type SocketClient, type SocketClientOptions } from "./client.js";
import { apiJson, HttpError } from "./dom.js";
import {
  decodeQaFrame,
  parseQaServerFrame,
  type QaScreenState,
  type QaServerFrame,
} from "./qa-protocol.js";

export interface ScreenOptions {
  sessionId?: string;
  deckId?: string;
  /** `null`: nothing to show. */
  render(state: QaScreenState | null): void;
  fetch?: typeof fetch;
  wsUrl?: string;
  WebSocketImpl?: SocketClientOptions<QaServerFrame>["WebSocketImpl"];
  win?: SocketClientOptions<QaServerFrame>["win"];
}

export interface ScreenController {
  /** The `Q` key: opens the page if needed, then shows or hides the join code. */
  toggle(): Promise<void>;
  stop(): void;
}

interface Found {
  id: string;
  code: string;
  joinUrl: string;
  screen: { show: QaScreenState["show"] };
}

export function startScreen(options: ScreenOptions): ScreenController {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const base = "/api/v1/questions";
  let sessionId = options.sessionId ?? null;
  let socket: SocketClient | null = null;

  const paint = (state: QaScreenState | null): void => {
    options.render(state && state.show !== "none" ? state : null);
  };

  const connect = (id: string): void => {
    sessionId = id;
    if (socket) return;
    const url =
      options.wsUrl ?? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/q`;
    socket = createSocketClient<QaServerFrame>({
      url,
      role: "screen",
      credential: async () => {
        try {
          const data = await apiJson<{ ticket: string }>(
            fetchImpl,
            "POST",
            `${base}/${id}/ticket`,
            { role: "screen" },
          );
          return data.ticket;
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return null;
          throw error;
        }
      },
      parse: parseQaServerFrame,
      decode: decodeQaFrame,
      onFrame: (frame) => {
        if (frame.type === "screen") paint(frame);
        else if (frame.type === "ended") paint(null);
      },
      terminalCodes: [4004],
      onStatus: (status) => {
        if (status !== "closed") return;
        socket = null;
        sessionId = options.sessionId ?? null;
        paint(null);
      },
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      ...(options.win ? { win: options.win } : {}),
    });
  };

  const find = async (): Promise<Found | null> => {
    if (sessionId) {
      const data = await apiJson<{ qa: Found }>(fetchImpl, "GET", `${base}/${sessionId}`);
      return data.qa;
    }
    const data = await apiJson<{ sessions: Found[] }>(
      fetchImpl,
      "GET",
      `${base}?deck=${encodeURIComponent(options.deckId ?? "")}`,
    );
    return data.sessions[0] ?? null;
  };

  // A page already open (reload, or opened from the presenter window) is picked up at once.
  void find().then(
    (found) => found && connect(found.id),
    () => undefined,
  );

  return {
    async toggle() {
      try {
        // Asks the server what is on screen: the socket may not have said yet, or may be blocked.
        const found =
          (await find()) ??
          (
            await apiJson<{ qa: Found }>(fetchImpl, "POST", base, {
              ...(options.deckId ? { deckId: options.deckId } : {}),
            })
          ).qa;
        const show = found.screen.show === "none" ? "code" : "none";
        const data = await apiJson<{ qa: Found }>(fetchImpl, "PUT", `${base}/${found.id}/screen`, {
          show,
        });
        connect(found.id);
        paint({ show, code: data.qa.code, joinUrl: data.qa.joinUrl, question: null });
      } catch {
        // Offline or signed out: the slides keep going.
      }
    },
    stop() {
      socket?.stop();
      socket = null;
    },
  };
}
