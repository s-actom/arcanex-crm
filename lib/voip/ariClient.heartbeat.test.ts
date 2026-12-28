// @vitest-environment node
// A connection that stays open but stops answering must be dropped and reopened, and the incoming
// calls that entered the Stasis app meanwhile must still be handled.
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

const timing = { initialDelayMs: 20, maxDelayMs: 20, heartbeatMs: 40 };
const wait = { interval: 20, timeout: 3_000 };

let http: Server | undefined;
let ws: WebSocketServer | undefined;
let connection: { close(): void } | undefined;
let channels: unknown[] = [];
let beforeListing: (() => Promise<void>) | undefined;

async function start(autoPong: boolean) {
  http = createServer(async (_req, res) => {
    const listed = JSON.stringify(channels);
    try {
      await beforeListing?.();
    } catch {
      res.statusCode = 503;
    }
    res.setHeader("content-type", "application/json");
    res.end(listed);
  });
  ws = new WebSocketServer({ server: http, autoPong });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const { port } = http.address() as AddressInfo;
  vi.stubEnv("ARI_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("ARI_WS_URL", `ws://127.0.0.1:${port}/ari/events`);
}

async function connect(onEvent = vi.fn()) {
  const { connectAriEvents } = await import("./ariClient");
  connection = connectAriEvents(onEvent, timing);
  return onEvent;
}

beforeEach(() => {
  vi.resetModules();
  channels = [];
  beforeListing = undefined;
  vi.stubEnv("ARI_USERNAME", "test-user");
  vi.stubEnv("ARI_PASSWORD", "test-password");
  vi.stubEnv("ARI_APP", "test-voice-agent");
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(async () => {
  connection?.close();
  connection = undefined;
  for (const peer of ws?.clients ?? []) peer.terminate();
  ws?.close();
  await new Promise<void>((resolve) => (http ? http.close(() => resolve()) : resolve()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("ARI event connection heartbeat", () => {
  it("drops a silent connection and opens a new one", async () => {
    await start(false);
    let opened = 0;
    ws!.on("connection", () => opened++);
    await connect();
    await vi.waitFor(() => expect(opened).toBeGreaterThanOrEqual(2), wait);
  });

  it("CONTROL: a connection that answers is kept", async () => {
    await start(true);
    let opened = 0;
    ws!.on("connection", () => opened++);
    await connect();
    await new Promise((resolve) => setTimeout(resolve, timing.heartbeatMs * 8));
    expect(opened).toBe(1);
  });

  it("after reconnecting, handles the calls waiting in this app, once each", async () => {
    await start(true);
    const incoming = {
      id: "waiting-1",
      dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" },
    };
    const seen = {
      id: "seen-1",
      dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" },
    };
    ws!.once("connection", (peer) => {
      peer.send(JSON.stringify({ type: "StasisStart", channel: seen }));
      setTimeout(() => {
        channels = [seen, incoming, { id: "out-1", dialplan: { app_name: "AudioSocket", app_data: "x" } }];
        peer.terminate();
      }, 50);
    });
    const onEvent = await connect();

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "StasisStart", channel: incoming }), wait);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onEvent.mock.calls.map(([event]) => event.channel.id)).toEqual(["seen-1", "waiting-1"]);
  });

  it("handles, once, a call that was already waiting when the worker started", async () => {
    await start(true);
    const waiting = { id: "early-1", dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" } };
    channels = [waiting];
    const onEvent = await connect();
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "StasisStart", channel: waiting }), wait);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it("a call listed as waiting whose own event arrives right after is handled once", async () => {
    await start(true);
    const incoming = { id: "race-1", dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" } };
    let peers = 0;
    let late: WebSocket | undefined;
    ws!.on("connection", (peer) => {
      if (++peers === 1) {
        setTimeout(() => {
          channels = [incoming];
          peer.terminate();
        }, 50);
      } else late = peer;
    });
    const onEvent = await connect();

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1), wait);
    late!.send(JSON.stringify({ type: "StasisStart", channel: incoming }));
    late!.send(JSON.stringify({ type: "ChannelDestroyed", channel: incoming }));
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "ChannelDestroyed", channel: incoming }), wait);
    expect(onEvent.mock.calls.filter(([event]) => event.type === "StasisStart")).toHaveLength(1);
  });

  it("a call that starts and ends while the list is on its way is not handled again", async () => {
    await start(true);
    const brief = { id: "brief-1", dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" } };
    const next = { ...brief, id: "next-1" };
    let peers = 0;
    let late: WebSocket | undefined;
    ws!.on("connection", (peer) => {
      if (++peers === 1) {
        setTimeout(() => {
          channels = [brief, next];
          peer.terminate();
        }, 50);
      } else late = peer;
    });
    const onEvent = await connect();
    beforeListing = async () => {
      late!.send(JSON.stringify({ type: "StasisStart", channel: brief }));
      late!.send(JSON.stringify({ type: "ChannelDestroyed", channel: brief }));
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "ChannelDestroyed", channel: brief }), wait);
    };

    // The other call of the same list proves the list was read to the end.
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "StasisStart", channel: next }), wait);
    const starts = onEvent.mock.calls.filter(([event]) => event.type === "StasisStart");
    expect(starts.map(([event]) => event.channel.id)).toEqual(["brief-1", "next-1"]);
  });

  it("the first reading of the waiting calls fails: it is read again on the same connection", async () => {
    await start(true);
    const waiting = { id: "retry-1", dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" } };
    channels = [waiting];
    let opened = 0;
    ws!.on("connection", () => opened++);
    let readings = 0;
    beforeListing = async () => {
      if (++readings === 1) throw new Error("list unavailable");
    };
    const onEvent = await connect();

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "StasisStart", channel: waiting }), wait);
    expect(readings).toBe(2);
    expect(opened).toBe(1);
  });

  // It may have ended after the connection dropped, and nobody would have said so.
  it("a list that arrives after its connection closed hands over nothing", async () => {
    await start(true);
    const ended = { id: "ended-1", dialplan: { app_name: "Stasis", app_data: "test-voice-agent", exten: "100" } };
    channels = [ended];
    let readings = 0;
    let secondAnswered = false;
    beforeListing = async () => {
      if (++readings > 1) return void (secondAnswered = true);
      channels = [];
      for (const peer of ws!.clients) peer.terminate();
      await vi.waitFor(() => expect(secondAnswered).toBe(true), wait);
    };
    const onEvent = await connect();

    await vi.waitFor(() => expect(secondAnswered).toBe(true), wait);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onEvent).not.toHaveBeenCalled();
  });
});
