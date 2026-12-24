// A11: a job the reaper gives up on must reach a person in the same tick.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ reap: vi.fn(), passar: vi.fn() }));
vi.mock("@/lib/agent-engine/queue/queue", () => ({ reapExpiredJobs: mocks.reap }));
vi.mock("@/lib/agent-engine/agent/passagem-por-falha", () => ({ passarFalhasDaIaParaPessoa: mocks.passar }));

import { tiqueDoReaper } from "@/workers/agent-worker/tique-do-reaper";

const pool = {} as never;
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const nada = { revived: 0, dead: 0, concluidos: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reap.mockResolvedValue(nada);
  mocks.passar.mockResolvedValue(undefined);
});

describe("reaper tick", () => {
  it("reaps and only then sweeps the dead turns", async () => {
    const ordem: string[] = [];
    mocks.reap.mockImplementation(async () => {
      await Promise.resolve();
      ordem.push("reap");
      return { ...nada, dead: 1 };
    });
    mocks.passar.mockImplementation(async () => void ordem.push("sweep"));

    await tiqueDoReaper(pool, 5000, log);

    expect(ordem).toEqual(["reap", "sweep"]);
    expect(mocks.reap).toHaveBeenCalledWith(pool, { visibilityTimeoutMs: 5000 });
    expect(log.warn).toHaveBeenCalledWith(expect.any(String), { ...nada, dead: 1 });
  });

  it("still sweeps when the reaper fails, so an earlier failed handover is retried", async () => {
    mocks.reap.mockRejectedValue(new Error("db down"));

    await tiqueDoReaper(pool, 5000, log);

    expect(log.error).toHaveBeenCalledOnce();
    expect(mocks.passar).toHaveBeenCalledWith(pool, log);
  });

  it("every job the worker runs is closed when it ends", () => {
    const main = readFileSync("workers/agent-worker/main.ts", "utf8");
    const corrida = main.slice(main.indexOf("const runJob = async"), main.indexOf("const workerLoop"));
    expect(corrida.replace(/\s+/g, " ")).toMatch(/await executarJob\(job\);.*await fecharTurno\(pool, job\.id, log\);/);
  });

  it("is what the worker runs on the reaper interval, after sweeping once at boot", () => {
    const main = readFileSync("workers/agent-worker/main.ts", "utf8");
    const intervalo = main.slice(main.indexOf("const reaperTimer = setInterval("), main.indexOf("const holdsTimer"));
    expect(intervalo).toContain("void tiqueDoReaper(pool, env.QUEUE_VISIBILITY_TIMEOUT_MS, log);");
    // Not awaited: a backlog after an outage must not delay the start of the worker.
    expect(main.slice(0, main.indexOf("const reaperTimer"))).toContain("void passarFalhasDaIaParaPessoa(pool, log);");
  });
});
