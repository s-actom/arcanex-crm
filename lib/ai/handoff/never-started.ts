import type { TriggerHandoffResult } from "@/lib/ai/handoff/orchestrator";

/** Reads that failed before anything was written or sent: an event that asked for the handoff has to try again. */
export const handoffNeverStarted = (r: TriggerHandoffResult): boolean =>
  !r.triggered && (r.reason === "conversation_read_failed" || r.reason === "elegibilidade_indeterminada");
