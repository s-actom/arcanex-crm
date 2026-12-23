/** A post-sale stage continues a won sale: accounts count it as won, daily work keeps following it. */
import { describe, expect, it, vi } from "vitest";

import { recorrenciaDoNegocio } from "@/lib/financeiro/recorrencia-do-negocio";
import { negocioAbertoDoContato } from "@/lib/leads/negocio-aberto-do-contato";
import { recusaReabertura } from "@/lib/leads/reabertura";
import { calcularTaxas } from "@/lib/metrics/taxa-da-etapa";

vi.mock("@/lib/instalacao/modulos", async (original) => ({ ...(await original<object>()), moduloLigado: async () => true }));

describe("post-sale daily work", () => {
  it("moving a paid sale to shipping is not a reopening (A10)", () => {
    const move = (statusAtual: string, keeps_won: boolean) =>
      recusaReabertura({ modo: "novo_negocio", statusAtual, etapaDestino: { is_won: false, is_lost: false, keeps_won }, idioma: "pt-BR" });
    expect(move("won", true)).toBeNull();
    expect(move("won", false)).not.toBeNull();
    expect(move("lost", true)).not.toBeNull();
  });

  it("a shipped order counts as won (A11)", () => {
    const stage = (id: string, o: object = {}) => ({ id, is_won: false, is_lost: false, ...o });
    const moved = (from: string, to: string, at: string) => ({ lead_id: "l", performed_at: at, payload: { from_stage_id: from, to_stage_id: to } });
    const rates = calcularTaxas(
      [moved("new", "paid", "2026-12-01T00:00:00Z"), moved("paid", "shipped", "2026-12-02T00:00:00Z")],
      [stage("new"), stage("paid", { is_won: true }), stage("shipped", { keeps_won: true })],
      { inicio: "2026-11-01T00:00:00Z", fim: "2026-12-31T00:00:00Z" },
    );
    expect(rates.find((r) => r.etapa_id === "new")).toMatchObject({ total: 1, ganhos: 1 });
  });

  it("a message from a customer with an order in fulfilment finds that deal (A18)", async () => {
    const lead = { id: "l1", contact_id: "c", status: "won", stage_id: "shipped" };
    const db = {
      from(table: string) {
        let rows: Record<string, unknown>[] = table === "crm_stages" ? [{ id: "shipped", keeps_won: true }] : [lead];
        const q: Record<string, unknown> = {
          select: () => q, order: () => q, limit: () => q,
          eq: (column: string, value: unknown) => {
            if (table === "crm_leads" && column === "status") rows = rows.filter((r) => r.status === value);
            return q;
          },
          or: (filter: string) => {
            expect(filter).toBe("status.eq.open,and(status.eq.won,stage_id.in.(shipped))");
            return q;
          },
          maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok),
        };
        return q;
      },
    };
    const found = await negocioAbertoDoContato(db as never, "o", "c", "p");
    expect(JSON.stringify(found)).toContain("l1");
  });

  it("the recurring template of a EUR company is not written in the BRL column default (A4)", async () => {
    const written: Record<string, unknown>[] = [];
    const rows: Record<string, unknown> = {
      organizations: { currency: "EUR", settings: { financeiro: { recorrencia_no_ganho: true } } },
      crm_leads: { currency: "BRL" },
      financial_accounts: { id: "a1" },
      crm_pipelines: { name: "Sales" },
    };
    const db = {
      from(table: string) {
        let result: unknown = rows[table] ?? null;
        const q: Record<string, unknown> = {
          select: () => q, eq: () => q, order: () => q, limit: () => q,
          insert: (row: Record<string, unknown>) => ((written.push(row), (result = { id: "new" })), q),
          maybeSingle: async () => ({ data: result, error: null }),
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: result, error: null }).then(ok),
        };
        return q;
      },
    };
    await recorrenciaDoNegocio(db as never, { organizationId: "o", leadId: "l", pipelineId: "p", valorCents: 50000, criadoEm: null, userId: null });
    expect(written).toMatchObject([{ currency: "EUR" }]);
  });
});
