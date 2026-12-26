/** Revising a sent proposal keeps delivery time and payment terms. */
import { describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "44444444-4444-4444-8444-444444444444";
const m = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));

/** Minimal in-memory database honouring eq/is/neq/in. */
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(t: string) {
      const linhas = (m.tables[t] ??= []);
      const f: ((r: Record<string, unknown>) => boolean)[] = [];
      let patch: Record<string, unknown> | null = null;
      let novas: Record<string, unknown>[] | null = null;
      const corre = async () => {
        if (novas) { linhas.push(...novas); return { data: novas, error: null }; }
        const alvo = linhas.filter((r) => f.every((g) => g(r)));
        if (patch) alvo.forEach((r) => Object.assign(r, patch));
        return { data: alvo.map((r) => ({ ...r })), error: null };
      };
      const um = async () => { const r = await corre(); return { data: r.data[0] ?? null, error: null }; };
      const q: Record<string, unknown> = {
        select: () => q, order: () => q, limit: () => q,
        eq: (c: string, v: unknown) => (f.push((r) => r[c] === v), q),
        neq: (c: string, v: unknown) => (f.push((r) => r[c] !== v), q),
        is: (c: string, v: unknown) => (f.push((r) => (r[c] ?? null) === v), q),
        in: (c: string, v: unknown[]) => (f.push((r) => v.includes(r[c])), q),
        update: (d: Record<string, unknown>) => ((patch = d), q),
        insert: (d: Record<string, unknown> | Record<string, unknown>[]) => ((novas = (Array.isArray(d) ? d : [d]).map((x) => ({ id: "nova", ...x }))), q),
        single: um, maybeSingle: um,
        then: (ok: (r: unknown) => unknown, ko: (e: unknown) => unknown) => corre().then(ok, ko),
      };
      return q;
    },
  }),
}));
// The session reads the same proposal: what it may see is the policy's business, measured in the invariants.
vi.mock("@/lib/supabase/server", async () => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  return { createClient: async () => createAdminClient() };
});
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG } }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));

describe("proposal revision", () => {
  it("carries delivery time and payment terms into the new version", async () => {
    m.tables = {
      crm_proposals: [{
        id: P, organization_id: ORG, lead_id: "l1", contact_id: "c1", conversation_id: null, titulo: "Site", condicoes: "ok",
        valid_until: "2027-01-31", total_cents: 100000, moeda: "EUR", pricing_status: "manual", versao: 1, substitui_id: null,
        status: "enviada", numero: 7, ano: 2026, prazo_dias_uteis: 30, pagamento: "50% upfront, 50% on delivery",
      }],
      crm_proposal_items: [{ id: "i1", organization_id: ORG, proposal_id: P, product_id: null, descricao: "Site", quantidade: 1, preco_unitario_cents: 100000, desconto_cents: 0, position: 1 }],
    };
    const { POST } = await import("@/app/api/v1/proposals/[id]/revise/route");
    const res = await POST(new Request("http://x", { method: "POST" }) as never, { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(201);
    expect(m.tables.crm_proposals![1]).toMatchObject({ prazo_dias_uteis: 30, pagamento: "50% upfront, 50% on delivery" });
  });
});
