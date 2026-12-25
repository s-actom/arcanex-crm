// The address of the event connection carries the password in its query, and a broken event may quote
// a telephone number. What reaches the log is the type and the code of the error, never its text.
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import type * as AriClient from "./ariClient";

const PASSWORD = randomUUID();
const NUMBER = "+351912345678";

let server: WebSocketServer;
let refuse = false;
let connectAriEvents: typeof AriClient.connectAriEvents;
const written: string[] = [];
const open: { close(): void }[] = [];

/** A connection that the test closes at its end: left alone it would go on reconnecting. */
function connect(onEvent: AriClient.AriEventHandler = vi.fn(), retryTiming?: { initialDelayMs: number; maxDelayMs: number }) {
  const handle = connectAriEvents(onEvent, retryTiming);
  open.push(handle);
  return handle;
}

beforeAll(async () => {
  vi.stubEnv("ARI_USERNAME", "voice");
  vi.stubEnv("ARI_PASSWORD", PASSWORD);
  vi.resetModules();
  ({ connectAriEvents } = await import("./ariClient"));
  server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (_info: unknown, answer: (ok: boolean, status?: number) => void) => (refuse ? answer(false, 401) : answer(true)),
  });
  await new Promise((resolve) => server.once("listening", resolve));
});

beforeEach(() => {
  refuse = false;
  written.length = 0;
  vi.stubEnv("ARI_WS_URL", `ws://127.0.0.1:${(server.address() as { port: number }).port}/ari/events`);
  for (const level of ["log", "info", "warn", "error"] as const) {
    // As the console prints it: an object goes with its text, its stack and its fields.
    vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ")));
  }
});

afterEach(async () => {
  for (const handle of open.splice(0)) handle.close();
  await new Promise((resolve) => setTimeout(resolve, 20)); // what closing writes is checked too
  vi.restoreAllMocks();
  const log = written.join("\n");
  expect(log).not.toContain(PASSWORD);
  expect(log).not.toMatch(/\d{7}/);
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

describe("the log of the event connection", () => {
  it.each([
    ["the number loose", `{"number":${NUMBER}}`],
    ["the number alone", NUMBER],
    ["a cut event", `{"channel":{"caller":{"number":"${NUMBER}`],
  ])("a broken event is written without its content: %s", async (_, event) => {
    const onEvent = vi.fn();
    server.once("connection", (client) => {
      client.send(event);
      client.send(JSON.stringify({ type: "StasisStart" }));
    });
    connect(onEvent);
    // The next event still arrives: the broken one does not take the connection down.
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "StasisStart" }));
    expect(written).toContain("[ari] evento inválido: type=SyntaxError");
  });

  it("a refused password is written with the status, which tells it from a stopped PBX", async () => {
    refuse = true;
    connect();
    await vi.waitFor(() => expect(written).toContain("[ari] erro de websocket: type=Error code=401"));
  });

  it("a stopped PBX is written with the code of the network", async () => {
    vi.stubEnv("ARI_WS_URL", "ws://127.0.0.1:1/ari/events");
    connect();
    await vi.waitFor(() => expect(written).toContain("[ari] erro de websocket: type=Error code=ECONNREFUSED"));
  });

  it("an error whose text carries the address is written without it", async () => {
    vi.stubEnv("ARI_WS_URL", "ws://127.0.0.1:1/ari/events");
    const listened = vi.spyOn(WebSocket.prototype, "on");
    connect();
    const ws = listened.mock.contexts[0] as WebSocket;
    ws.emit("error", new SyntaxError(`Invalid URL: ${ws.url}`));
    expect(ws.url).toContain(PASSWORD);
    expect(written).toContain("[ari] erro de websocket: type=SyntaxError");
    await vi.waitFor(() => expect(written).toContain("[ari] erro de websocket: type=Error code=ECONNREFUSED"));
  });

  it.each(["", "asterisk:8088/ari/events", "ws://"])("an address that does not open stops the worker without printing it: «%s»", (address) => {
    vi.stubEnv("ARI_WS_URL", address);
    // Nobody catches this one: Node prints the whole error, cause included, and the worker stops.
    let printed = "";
    try {
      connectAriEvents(vi.fn());
    } catch (err) {
      printed = inspect(err, { showHidden: true, depth: 5 });
    }
    expect(printed).toContain("ARI_WS_URL");
    expect(printed).toContain("type=SyntaxError");
    expect(printed).not.toContain(PASSWORD);
  });
});

describe("the life of the event connection", () => {
  it("reconnects after a drop, stays down after close(), and never writes the password", async () => {
    const retryTiming = { initialDelayMs: 50, maxDelayMs: 50 };
    const addresses: string[] = [];
    const listener = (_client: unknown, request: { url?: string }) => void addresses.push(request.url ?? "");
    server.on("connection", listener);
    try {
      const handle = connect(vi.fn(), retryTiming);
      await vi.waitFor(() => expect(addresses).toHaveLength(1));

      for (const client of server.clients) client.terminate();
      await vi.waitFor(() => expect(addresses).toHaveLength(2));

      handle.close();
      await vi.waitFor(() => expect(server.clients.size).toBe(0));
      await new Promise((resolve) => setTimeout(resolve, retryTiming.maxDelayMs * 6));
      expect(addresses).toHaveLength(2);

      // The password did travel, in the address: its absence from the log means something.
      expect(addresses.every((address) => address.includes(PASSWORD))).toBe(true);
      expect(written.filter((line) => line.includes("nova tentativa"))).toHaveLength(1);
      expect(written.join("\n")).not.toContain(PASSWORD);
    } finally {
      server.off("connection", listener);
    }
  });
});
