/** The two lists that attach a next action find a won order still in fulfilment. */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET as proposals } from "@/app/api/v1/leads/proposals/route";
import { GET as board } from "@/app/api/v1/pipelines/[id]/board/route";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/api/auth-dual", () => ({
  tetoDeEscritaDoToken: async () => null,
  resolveAuthDual: async () => ({ ok: true, supabase: h.db, organizationId: "o", idioma: "en", actor: { type: "user", id: "u" } }),
}));
vi.mock("@/lib/instalacao/modulos", async (original) => ({ ...(await original<object>()), moduloLigado: async () => true }));

type Row = Record<string, unknown>;
const ORDER = "11111111-1111-4111-8111-111111111111";
const tables: Record<string, Row[]> = {
  crm_pipelines: [{ id: ORDER, organization_id: "o", name: "Orders", is_default: true, is_archived: false, settings: {} }],
  crm_stages: [{ id: "shipped", organization_id: "o", pipeline_id: ORDER, name: "Shipped", keeps_won: true, position: 1, is_archived: false }],
  crm_leads: [
    { id: "order", organization_id: "o", pipeline_id: ORDER, stage_id: "shipped", status: "won", contact_id: "c", title: "Order", created_at: "2026-01-01", last_activity_at: "2026-01-01", position_in_stage: 1 },
  ],
  lead_state: [{ organization_id: "o", contact_id: "c", next_action: "Send the tracking code", next_action_seq: 1, updated_at: "2026-01-02" }],
};

/** Applies `eq`, `in` and the working-deals `or`; every other builder call passes through. */
function query(table: string) {
  let rows = [...(tables[table] ?? [])];
  const keep = (test: (row: Row) => boolean) => ((rows = rows.filter(test)), proxy);
  const methods: Record<string, unknown> = {
    eq: (column: string, value: unknown) => keep((r) => !(column in r) || r[column] === value),
    in: (column: string, values: unknown[]) => keep((r) => !(column in r) || values.includes(r[column])),
    or: (filter: string) => {
      const ids = /stage_id\.in\.\(([^)]*)\)/.exec(filter)?.[1]?.split(",");
      return ids ? keep((r) => r.status === "open" || (r.status === "won" && ids.includes(String(r.stage_id)))) : proxy;
    },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(ok),
  };
  const proxy: unknown = new Proxy(methods, { get: (target, name: string) => target[name] ?? (() => proxy) });
  return proxy;
}
h.db = { from: query, rpc: async () => ({ data: null, error: null }) };

const request = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: "Bearer dsk_x" } });

describe("next action of an order in fulfilment", () => {
  it("is listed among the pending proposals", async () => {
    const body = JSON.stringify(await (await proposals(request("/api/v1/leads/proposals"))).json());
    expect(body).toContain('"order"');
    expect(body).toContain("Send the tracking code");
  });

  it("is shown on its card on the board", async () => {
    const res = await board(request(`/api/v1/pipelines/${ORDER}/board`), { params: Promise.resolve({ id: ORDER }) });
    expect(JSON.stringify(await res.json())).toContain("Send the tracking code");
  });
});
