/**
 * An update stops the container with SIGTERM: the calls in progress are closed in
 * `voice_calls` before the process leaves, and the wait has a deadline.
 */
import { EventEmitter } from "node:events";
import net from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => {
  process.env.AUDIOSOCKET_PORT = "0";
  return {
    written: [] as Array<Record<string, unknown>>,
    /** Holds the write that ends a call, to play a database that does not answer. */
    holdEnd: null as null | Promise<unknown>,
    /** Holds the read of the call, to catch the signal while it is being answered. */
    holdRead: null as null | Promise<unknown>,
    ariClosed: 0,
    bridgesClosed: 0,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      let patch: Record<string, unknown> | null = null;
      const q = {
        select: () => q,
        update: (p: Record<string, unknown>) => ((patch = p), q),
        eq: () => q,
        in: () => q,
        single: async () => {
          await fakes.holdRead;
          return { data: { id: "call-1", organization_id: "org-1", contact_id: null }, error: null };
        },
        maybeSingle: async () => ({ data: { status: "active" }, error: null }),
        then: (ok: (r: unknown) => unknown) => {
          const ending = patch?.status === "ended";
          if (patch) fakes.written.push(patch);
          return Promise.resolve(ending ? fakes.holdEnd : null)
            .then(() => ({ data: patch ? [{ id: "call-1" }] : [], error: null }))
            .then(ok);
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => ({ close: () => void (fakes.ariClosed += 1) }),
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));
vi.mock("@/lib/ai/agents", () => ({
  getActiveVoiceAgent: async () => ({ id: "agent-1", systemPrompt: "", voice: "alloy", apiKey: "k" }),
}));
vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({ registrarChamadaDeIa: async () => {} }));
vi.mock("./audioSocketBridge", () => ({
  AudioSocketCallBridge: class {
    usoDaSessao() {
      return {
        modelo: "gpt-realtime",
        uso: { respostas: 0, entrada: 0, saida: 0, entradaAudio: 0, entradaTexto: 0, entradaCache: 0, saidaAudio: 0, saidaTexto: 0 },
        erro: null,
      };
    }
    close() {
      fakes.bridgesClosed += 1;
    }
  },
}));

const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

function line() {
  const socket = new EventEmitter() as EventEmitter & { end: () => void };
  socket.end = vi.fn();
  return socket as never;
}

const ended = () => fakes.written.filter((p) => p.status === "ended");

/** A fresh worker per case: a stopped one does not come back. */
async function worker() {
  vi.resetModules();
  const loaded = await import("./index");
  loaded.main();
  return loaded;
}

beforeEach(() => {
  for (const name of ["ARI_URL", "ARI_WS_URL", "ARI_USERNAME", "ARI_PASSWORD", "OPENAI_API_KEY"]) vi.stubEnv(name, "x");
  Object.assign(fakes, { written: [], holdEnd: null, holdRead: null, ariClosed: 0, bridgesClosed: 0 });
  exit.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  process.removeAllListeners("SIGTERM");
  process.removeAllListeners("SIGINT");
});

describe("voice worker × stop signal", () => {
  it.each(["SIGTERM", "SIGINT"] as const)("%s closes the calls in progress and leaves", async (signal) => {
    const { handleAudioSocketConnection } = await worker();
    await handleAudioSocketConnection(line(), "uuid-1", Buffer.alloc(0));

    process.emit(signal, signal);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 1_000 });

    expect(ended()).toEqual([expect.objectContaining({ status: "ended", end_reason: "failed", transcript: [] })]);
    expect(fakes.bridgesClosed).toBe(1);
    expect(fakes.ariClosed).toBe(1);
  });

  it("also closes a call that was still being answered when the signal came", async () => {
    const { handleAudioSocketConnection } = await worker();
    let release!: () => void;
    fakes.holdRead = new Promise<void>((resolve) => (release = resolve));
    const answering = handleAudioSocketConnection(line(), "uuid-1", Buffer.alloc(0));

    process.emit("SIGTERM", "SIGTERM");
    release();
    await answering;
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 1_000 });

    expect(ended()).toHaveLength(1);
  });

  it("drops a line that connected and had not said which call it is", async () => {
    const listen = vi.spyOn(net.Server.prototype, "listen");
    await worker();
    const server = listen.mock.instances[0] as unknown as net.Server;
    await vi.waitFor(() => expect(server.address()).not.toBeNull());
    const accepted = new Promise((resolve) => server.once("connection", resolve));
    const client = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
    client.on("error", () => undefined);
    const closed = new Promise((resolve) => client.once("close", resolve));
    await accepted;
    fakes.holdEnd = new Promise(() => {});

    process.emit("SIGTERM", "SIGTERM");
    await closed;
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 1_000 });
    expect(fakes.written.filter((p) => p.status === "connected" && "answered_at" in p)).toEqual([]);
    listen.mockRestore();
  });

  it("leaves at the deadline when the database does not answer", async () => {
    const { handleAudioSocketConnection } = await worker();
    await handleAudioSocketConnection(line(), "uuid-1", Buffer.alloc(0));
    fakes.holdEnd = new Promise(() => {});
    vi.useFakeTimers();

    process.emit("SIGTERM", "SIGTERM");
    await vi.advanceTimersByTimeAsync(5_000);

    expect(exit).toHaveBeenCalledWith(1);
  });
});
