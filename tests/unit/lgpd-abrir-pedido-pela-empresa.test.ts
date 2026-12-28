// @vitest-environment node
/** PRIV-06: the company opens a data subject request itself, without Nuvemshop. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  papel: null as string | null,
  contato: null as { id: string; is_anonymized: boolean } | null,
  aberto: null as { id: string } | null,
  filtros: [] as [string, string, unknown][],
  criados: [] as Record<string, unknown>[],
  auditoria: vi.fn(async (_evento: Record<string, unknown>) => undefined),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (papel: string) => {
    h.papel = papel;
    return { ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG } };
  },
}));
vi.mock("@/lib/audit", () => ({ audit: h.auditoria }));
vi.mock("@/lib/lgpd/repository", () => ({
  createLgpdRequest: async (entrada: Record<string, unknown>) => {
    h.criados.push(entrada);
    return { id: "r1", due_at: "2026-03-10T00:00:00.000Z" };
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => (h.filtros.push([tabela, coluna, valor]), q),
        in: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: tabela === "contacts" ? h.contato : h.aberto, error: null }),
      };
      return q;
    },
  }),
}));

import { POST } from "@/app/api/v1/lgpd/requests/route";

const abrir = (corpo: unknown) =>
  POST(
    new Request("http://localhost/api/v1/lgpd/requests", {
      method: "POST",
      body: JSON.stringify(corpo),
    }) as never,
  );

beforeEach(() => {
  h.contato = { id: CONTATO, is_anonymized: false };
  h.aberto = null;
  h.filtros = [];
  h.criados = [];
  h.auditoria.mockClear();
});

describe("POST /api/v1/lgpd/requests", () => {
  it.each([
    ["access", "data_request", 7, "lgpd.data_request_received"],
    ["export", "data_request", 7, "lgpd.data_request_received"],
    ["erasure", "redact", 15, "lgpd.redact_received"],
  ])("%s opens a %s request, admin only, audited", async (tipo, gravado, dias, acao) => {
    const res = await abrir({ contact_id: CONTATO, request_type: tipo });

    expect(res.status).toBe(201);
    expect(h.papel).toBe("admin");
    expect(h.criados).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        contactId: CONTATO,
        requestType: gravado,
        source: "manual",
        slaDays: dias,
      }),
    ]);
    expect(h.auditoria).toHaveBeenCalledWith(
      expect.objectContaining({ action: acao, actorUserId: "u1", organizationId: ORG, resourceId: "r1" }),
    );
    // Every service-role read is scoped to the session's organization.
    expect(h.filtros).toContainEqual(["contacts", "organization_id", ORG]);
    expect(h.filtros).toContainEqual(["lgpd_requests", "organization_id", ORG]);
  });

  it("refuses a contact that is not from this organization", async () => {
    h.contato = null;
    expect((await abrir({ contact_id: CONTATO, request_type: "access" })).status).toBe(404);
    expect(h.criados).toEqual([]);
  });

  it("refuses a contact already anonymized", async () => {
    h.contato = { id: CONTATO, is_anonymized: true };
    expect((await abrir({ contact_id: CONTATO, request_type: "erasure" })).status).toBe(409);
    expect(h.criados).toEqual([]);
  });

  it("refuses a second open request of the same type", async () => {
    h.aberto = { id: "r0" };
    expect((await abrir({ contact_id: CONTATO, request_type: "access" })).status).toBe(409);
    expect(h.criados).toEqual([]);
  });

  it("validates the body", async () => {
    expect((await abrir({ contact_id: "x", request_type: "store_redact" })).status).toBe(422);
    expect(h.criados).toEqual([]);
  });
});
