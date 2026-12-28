import type pg from "pg";

import { passarFalhasDaIaParaPessoa } from "@/lib/agent-engine/agent/passagem-por-falha";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { reapExpiredJobs } from "@/lib/agent-engine/queue/queue";

/** One reaper tick. Out of `main.ts` so it can be tested: importing that module starts a worker. */
export async function tiqueDoReaper(pool: pg.Pool, visibilityTimeoutMs: number, log: Logger): Promise<void> {
  try {
    const reaped = await reapExpiredJobs(pool, { visibilityTimeoutMs });
    if (reaped.revived + reaped.dead + reaped.concluidos > 0) {
      log.warn("reaper devolveu jobs órfãos", { ...reaped });
    }
  } catch (err) {
    log.error("reaper falhou", { error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
  }
  // Turns the reaper just gave up on, and any handover that failed last tick.
  await passarFalhasDaIaParaPessoa(pool, log);
}
