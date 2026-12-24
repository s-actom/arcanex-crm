// A10: the internal funnel state feeds the evolution metrics ("closed" / "lost") and every agent
// prompt. It may only say won or lost when a person's card says so.
import { describe, expect, it } from "vitest";

import { applyLeadStateUpdate } from "@/lib/agent-engine/agent/lead-state";

const ids = { tenantId: "org-1", leadId: "contact-1", jobId: "job-1" };

function banco(cartaoFechado: boolean) {
  const escritas: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("from crm_leads")) return { rows: [{ fechado: cartaoFechado }] };
      if (sql.startsWith("select * from lead_state")) {
        return { rows: [{ stage: "negotiating", qualification: {}, next_action: null }] };
      }
      escritas.push({ sql, params });
      return { rows: [{ stage: params[2], qualification: {}, next_action: params[4] }] };
    },
  };
  return { db: db as never, escritas };
}

describe.each(["won", "lost"] as const)("the AI reports %s", (desfecho) => {
  it("with the card still open: the state stays, no transition is recorded, the board is still told", async () => {
    const { db, escritas } = banco(false);

    const r = await applyLeadStateUpdate(db, ids, { stage: desfecho, next_action: "enviar o contrato" });

    expect(escritas).toHaveLength(1);
    expect(escritas[0]!.sql).not.toContain("lead_state_transitions");
    expect(escritas[0]!.params[2]).toBe("negotiating");
    expect(r).toMatchObject({
      ok: true,
      state: { stage: "negotiating", next_action: "enviar o contrato" },
      // The mirror reads this and raises the notice that asks a person to close.
      transition: { from: "negotiating", to: desfecho },
    });
    expect(r.ok && r.message).toContain("só uma pessoa");
  });

  it("after a person closed the card: recorded", async () => {
    const { db, escritas } = banco(true);

    const r = await applyLeadStateUpdate(db, ids, { stage: desfecho });

    expect(escritas[0]!.sql).toContain("lead_state_transitions");
    expect(r.ok && r.state.stage).toBe(desfecho);
  });
});
