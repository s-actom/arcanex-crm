/** The recurring template created (or revived) by a win is in the deal currency. */
import { describe, expect, it, vi } from "vitest";

import { recorrenciaDoNegocio } from "@/lib/financeiro/recorrencia-do-negocio";

vi.mock("@/lib/instalacao/modulos", async (original) => ({ ...(await original<object>()), moduloLigado: async () => true }));

function database(dealCurrency: string | null, template: Record<string, unknown> | null) {
  const written: Record<string, unknown>[] = [];
  const rows: Record<string, unknown> = {
    organizations: { currency: "BRL", settings: { financeiro: { recorrencia_no_ganho: true } } },
    crm_leads: { currency: dealCurrency },
    recurring_entries: template,
    financial_accounts: { id: "a1" },
    crm_pipelines: { name: "Sales" },
  };
  const db = {
    from(table: string) {
      let result: unknown = rows[table] ?? null;
      const q: Record<string, unknown> = {
        select: () => q, eq: () => q, order: () => q, limit: () => q,
        insert: (row: Record<string, unknown>) => ((written.push(row), (result = { id: "new" })), q),
        update: (row: Record<string, unknown>) => (written.push(row), q),
        maybeSingle: async () => ({ data: result, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: result, error: null }).then(ok),
      };
      return q;
    },
  };
  return { db: db as never, written };
}
const win = { organizationId: "o", leadId: "l", pipelineId: "p", valorCents: 50000, criadoEm: null, userId: null };

describe("recurrence currency", () => {
  it.each([["USD", "USD"], [null, "BRL"]])("deal currency %s writes %s", async (deal, expected) => {
    const { db, written } = database(deal, null);
    await recorrenciaDoNegocio(db, win);
    expect(written).toMatchObject([{ currency: expected, amount_cents: 50000 }]);
  });

  it("a revived template takes the currency together with the amount", async () => {
    const { db, written } = database("EUR", { id: "r", is_active: false, desativada_pela_perda: true });
    await recorrenciaDoNegocio(db, win);
    expect(written).toMatchObject([{ currency: "EUR", amount_cents: 50000, is_active: true }]);
  });
});
