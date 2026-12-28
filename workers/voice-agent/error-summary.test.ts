import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { errorSummary } from "@/lib/error-summary";

describe("what is written of an error", () => {
  it.each([
    ["provider", { type: "invalid_request_error", code: "invalid_value", param: "session.audio.input", event_id: "event_1" }, "type=invalid_request_error code=invalid_value param=session.audio.input event_id=event_1"],
    ["database", { code: "23505", message: "duplicate key", details: "Key (phone)=(+351900000000)" }, "code=23505"],
    ["connection", Object.assign(new Error("connect ECONNREFUSED 10.0.0.1"), { code: "ECONNREFUSED" }), "type=Error code=ECONNREFUSED"],
    ["connection, with the code inside", new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }), "type=TypeError code=ENOTFOUND"],
    ["database that does not answer", { code: "", message: "TypeError: fetch failed" }, "code=fetch_failed"],
    ["opening that takes too long", new Error("Opening handshake has timed out"), "type=Error code=timed_out"],
    ["opening that is refused", new Error("Unexpected server response: 401"), "type=Error code=401"],
    ["HTTP status", Object.assign(new Error("no credit"), { name: "SpeechError", status: 401 }), "type=SpeechError code=401"],
    ["only a text", new Error("COMPANY RULES"), "type=Error"],
    ["nothing", null, "no code"],
    ["a thrown text", "COMPANY RULES", "no code"],
  ])("%s", (_, error, written) => {
    expect(errorSummary(error)).toBe(written);
  });

  it.each(["COMPANY RULES", "+351900000000", "351900000000", "351-900-000-000", 351900000000, "a".repeat(81), {}, ["x y"]])(
    "a value that does not look like a code is left out: %s",
    (value) => {
      expect(errorSummary({ type: value, code: value, param: value, event_id: value, status: value })).toBe("no code");
    },
  );
});

it("no line of the worker writes an error text, a whole error or a telephone number", () => {
  // The worker, and what it calls that writes to the log on its own.
  const called = ["voip/ariClient.ts", "voip/evento-de-ligacao-perdida.ts", "ai/usage/registrar-chamada.ts", "leads/nascimento-do-lead.ts"];
  const writes = [...readdirSync(__dirname), ...called.map((name) => `../../lib/${name}`)]
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "fake-realtime-provider.ts")
    .flatMap((name) => {
      const source = readFileSync(join(__dirname, name), "utf8");
      return [...source.matchAll(/(?:console|logger)\.(?:log|info|warn|error|debug)\(([\s\S]*?)\);?\n/g)].map(([, args]) => `${name}: ${args}`);
    });
  expect(writes.length).toBeGreaterThan(30);
  const text = /\.message|\.error?\b|\.details|JSON\.stringify|reason=|\bbody\}|Number\}|[pP]hone\b|pergunta|transcript\b|(?<![\w.])(?:err|error)\b(?!\s*:)/;
  expect(writes.filter((write) => text.test(write.replace(/errorSummary\([^)]*\)/g, "")))).toEqual([]);
});
