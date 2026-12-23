import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Exports are the person's whole file: after erasure, or past their seven days,
 * no route signs a link for them again.
 */
const ORG = "a0000000-0000-4000-8000-000000000001";
const PEDIDO = "b0000000-0000-4000-8000-000000000001";
const assinar = vi.fn(async () => ({ data: { signedUrl: "https://signed.test/x" }, error: null }));
let pedido: Record<string, unknown>;
let contato: Record<string, unknown> | null;

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({ ok: true, user: { id: "u" }, org: { orgId: ORG, role: "admin" } })),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: tabela === "contacts" ? contato : pedido, error: null });
      q.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
      return q;
    },
    storage: { from: () => ({ createSignedUrl: assinar }) },
  }),
}));

async function pedir() {
  const { GET } = await import("@/app/api/v1/lgpd/requests/[id]/route");
  const res = await GET(new Request("http://x/api") as never, { params: Promise.resolve({ id: PEDIDO }) } as never);
  return (await res.json()) as { data: { signed_pdf_url: string | null; signed_json_url: string | null } };
}

beforeEach(() => {
  assinar.mockClear();
  contato = { display_name: "x", email: null, is_anonymized: false };
  pedido = {
    id: PEDIDO, organization_id: ORG, contact_id: "c", status: "completed", request_payload: {},
    completed_at: new Date().toISOString(),
    result: { pdf_path: `${ORG}/${PEDIDO}/report.pdf`, json_path: `${ORG}/${PEDIDO}/data.json` },
  };
});

describe("LGPD export links", () => {
  it("control: signs a fresh export", async () => {
    expect((await pedir()).data.signed_json_url).toBeTruthy();
  });
  it("signs nothing for an anonymised person", async () => {
    contato = { display_name: "x", email: null, is_anonymized: true };
    expect((await pedir()).data.signed_json_url).toBeNull();
    expect(assinar).not.toHaveBeenCalled();
  });
  it("signs nothing once the files were queued for removal", async () => {
    pedido.result = { ...(pedido.result as object), ficheiros_apagados_em: "2026-12-23T00:00:00Z" };
    expect((await pedir()).data.signed_pdf_url).toBeNull();
    expect(assinar).not.toHaveBeenCalled();
  });
  it("signs nothing after seven days", async () => {
    pedido.completed_at = new Date(Date.now() - 8 * 86_400_000).toISOString();
    expect((await pedir()).data.signed_pdf_url).toBeNull();
  });
});
