/** Two protections that had no test that failed without them. */
import { describe, expect, it, vi } from "vitest";

import { passarFalhasDaIaParaPessoa } from "@/lib/agent-engine/agent/passagem-por-falha";
import { ehAgenteInterno } from "@/lib/leads/fecho-exige-pessoa";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

describe("sweep lock", () => {
  it("another worker is sweeping: this one reads no job", async () => {
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes("pg_try_advisory_lock") ? [{ ok: false }] : [] }));
    await passarFalhasDaIaParaPessoa({ query, connect: async () => ({ query, release: () => undefined }) } as never, log);
    expect(query.mock.calls.map(([s]) => s).filter((s) => s.includes("job_queue"))).toEqual([]);
  });
});

describe("who counts as the house agent", () => {
  it.each([
    ["no agent id and no token", { type: "ai_agent", id: "a" }, true],
    ["a token from outside marked ai_agent", { type: "ai_agent", id: "a", api_token_id: "t" }, false],
    ["a person", { type: "user", id: "u" }, false],
  ])("%s", (_nome, actor, esperado) => {
    expect(ehAgenteInterno(actor as never)).toBe(esperado);
  });
});
