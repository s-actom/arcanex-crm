/** A provider that refuses `session.update` must not leave the call running without instructions. */
import { describe, expect, it, vi } from "vitest";

const enviados: Array<Record<string, unknown> & { type: string }> = [];
let ws: { emit: (e: string, ...a: unknown[]) => void };

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeWs extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      super();
      ws = this as never;
    }
    send(t: string) {
      enviados.push(JSON.parse(t));
    }
    close() {}
  }
  return { default: FakeWs, WebSocket: FakeWs };
});

import { EventEmitter } from "node:events";
import { AudioSocketCallBridge } from "./audioSocketBridge";

const recusa = (eventId: string) =>
  ws.emit("message", Buffer.from(JSON.stringify({ type: "error", error: { event_id: eventId, message: "bad" } })));

describe("refused session configuration", () => {
  it("is sent again without the transcription; refused again, the team is told and the call ends after the notice", async () => {
    const recusada = vi.fn();
    const fim = vi.fn();
    const socket = Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn(), destroy: vi.fn(), setNoDelay: vi.fn(), destroyed: false });
    new AudioSocketCallBridge(socket as never, {
      callId: "c",
      organizationId: "o",
      agentInstructions: "COMPANY RULES",
      voice: "marin",
      voiceSpeed: 1,
      onTranscriptTurn: vi.fn(),
      onCallEnded: fim,
      onVoiceFailed: recusada,
      failureAudio: async () => Buffer.alloc(320, 1), // the notice, as short as it gets
      knowledgeSourceIdsPromise: Promise.resolve([]),
      searchKnowledge: async () => ({ trechos: [] }),
    });
    ws.emit("open");
    await vi.waitFor(() => expect(enviados.map((e) => e.type)).toContain("session.update"));

    recusa(enviados.find((e) => e.type === "session.update")!.event_id as string);
    const [primeira, segunda] = enviados.filter((e) => e.type === "session.update") as unknown as Array<{
      event_id: string;
      session: { instructions: string; audio: { input: Record<string, unknown> } };
    }>;
    expect(primeira!.session.audio.input).toHaveProperty("transcription");
    expect(segunda!.session.audio.input).not.toHaveProperty("transcription");
    expect(segunda!.session.instructions).toContain("COMPANY RULES");
    expect(fim).not.toHaveBeenCalled();

    recusa(segunda!.event_id);
    expect(recusada).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(fim).toHaveBeenCalledOnce());
    expect(socket.end).toHaveBeenCalled();
  });
});
