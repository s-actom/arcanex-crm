/** A post-sale stage continues a won sale: accounts count it as won, daily work keeps following it. */
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET as timeTriggers } from "@/app/api/v1/cron/lead-time-triggers/route";
import { GATILHO_ETAPA_PARADA, GATILHO_SILENCIO } from "@/lib/automation/gatilhos-de-tempo";
import { resolveActiveLeadForContact } from "@/lib/leads/active-lead";
import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";
import { comoTrabalho } from "@/lib/leads/working-deals";
import { recorrenciaDoNegocio } from "@/lib/financeiro/recorrencia-do-negocio";
import { negocioAbertoDoContato } from "@/lib/leads/negocio-aberto-do-contato";
import { recusaReabertura } from "@/lib/leads/reabertura";
import { calcularTaxas } from "@/lib/metrics/taxa-da-etapa";

const admin = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin.current }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/agenda/protecao-followup", () => ({ protecaoAgendaSupabase: async () => new Map() }));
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

/** A PostgREST double that applies the filters these readers use. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const events: Record<string, unknown>[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const keep = (test: (row: Record<string, unknown>) => boolean) => ((rows = rows.filter(test)), q);
    const q: Record<string, unknown> = {
      select: () => q, order: () => q, limit: () => q, gt: () => keep(() => false),
      eq: (column: string, value: unknown) => keep((r) => r[column] === value),
      in: (column: string, values: unknown[]) => keep((r) => values.includes(r[column])),
      is: (column: string, value: unknown) => keep((r) => (r[column] ?? null) === value),
      not: (column: string, op: string, value: unknown) => keep((r) => !(op === "is" && value === null) || r[column] != null),
      lte: (column: string, value: string) => keep((r) => String(r[column]) <= value),
      or: (filter: string) => {
        const ids = /stage_id\.in\.\(([^)]*)\)/.exec(filter)?.[1]?.split(",") ?? [];
        return keep((r) => r.status === "open" || (r.status === "won" && ids.includes(String(r.stage_id))));
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok),
    };
    return q;
  };
  const rpc = async (_name: string, args: Record<string, unknown>) => (events.push(args), { data: null, error: null });
  return { db: { from, rpc }, events };
}

const LONG_AGO = "2026-01-01T00:00:00.000Z";
const order = {
  id: "order", organization_id: "o", pipeline_id: "p", status: "won", stage_id: "shipped", contact_id: "c",
  title: "Order", nao_comercial_em: null, created_at: LONG_AGO, last_activity_at: LONG_AGO, stage_changed_at: LONG_AGO,
};
const postSale = { id: "shipped", organization_id: "o", keeps_won: true };

describe("deadlines and radar keep following an order (A9)", () => {
  it("the risk radar lists it", async () => {
    const { db } = fakeDb({ crm_stages: [postSale], crm_leads: [order] });
    const radar = await carregaRadarDeRisco(db as never, { organizationId: "o", now: new Date("2026-12-01T00:00:00Z") });
    expect(radar.items.map((item) => item.id)).toEqual(["order"]);
  });

  it.each([
    ["parked in the stage", GATILHO_ETAPA_PARADA, { dias: 5, pipeline_id: null, stage_id: null }],
    ["silent", GATILHO_SILENCIO, { dias: 5, direcao: "do_cliente", pipeline_id: null }],
  ])("the rule for an order %s fires", async (_name, trigger_event, trigger_config) => {
    const fake = fakeDb({
      automation_rules: [{ id: "r", organization_id: "o", trigger_event, trigger_config, is_active: true }],
      organizations: [{ id: "o", timezone: "UTC" }],
      crm_stages: [postSale],
      crm_leads: [order],
    });
    admin.current = fake.db;
    await (await timeTriggers(new NextRequest("http://localhost/api/v1/cron/lead-time-triggers"))).json();
    expect(fake.events.map((e) => e.p_entity_id)).toEqual(["order"]);
  });
});

describe("automatic actions do not move a won order (R2)", () => {
  it("a contact-triggered rule looks among open deals only", async () => {
    const { db } = fakeDb({ crm_stages: [postSale], crm_leads: [order] });
    expect(await negocioAbertoDoContato(db as never, "o", "c", "p", { somenteAbertos: true })).toBeNull();
    // The action itself is exercised in create-or-move-lead.test.ts. A capture never moves it either.
    const capture = readFileSync("app/api/v1/webhooks/in/[token]/route.ts", "utf8");
    expect(capture).toMatch(/cardAberto\.status === "won"\s*\? null\s*: await etapaAlvoDoEnvio/);
  });
});

describe("activity of an order stays on its card (R3)", () => {
  it("counts a post-sale order as working when routing, and nothing else that is won", () => {
    const rows = [order, { ...order, id: "paid", stage_id: "paid" }].map((r) => ({ ...r, status: "won" as const }));
    const route = resolveActiveLeadForContact(comoTrabalho(rows, ["shipped"]) as never);
    expect(route).toEqual({ routed: true, leadId: "order" });
  });
});
