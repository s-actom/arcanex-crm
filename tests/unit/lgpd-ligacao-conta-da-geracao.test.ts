/** The age of an export is that of its files, not that of the request. */
import { describe, expect, it, vi } from "vitest";

const ORG = "org-1";
const ha = (dias: number) => new Date(Date.now() - dias * 86_400_000).toISOString();
const linha = vi.hoisted(() => ({ pedido: {} as Record<string, unknown> }));

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { idioma: "pt-BR" }, org: { orgId: "org-1" } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: tabela === "lgpd_requests" ? linha.pedido : null, error: null });
      q.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r);
      return q;
    },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://x.invalid/a" }, error: null }) }) },
  }),
}));

import { GET } from "@/app/api/v1/lgpd/requests/[id]/route";

async function assinado(geradoHaDias: number): Promise<string | null> {
  linha.pedido = {
    id: "p1",
    organization_id: ORG,
    status: "completed",
    contact_id: null,
    created_at: ha(20),
    // A completion date younger than the files must not extend their life.
    completed_at: ha(1),
    result: { pdf_path: `${ORG}/p1/report.pdf`, gerado_em: ha(geradoHaDias) },
  };
  const res = await GET({} as never, { params: Promise.resolve({ id: "p1" }) });
  return ((await res.json()) as { data: { signed_pdf_url: string | null } }).data.signed_pdf_url;
}

describe("GET /lgpd/requests/[id]", () => {
  it("files generated eight days ago are not signed", async () => {
    expect(await assinado(8)).toBeNull();
  });
  it("files generated six days ago are", async () => {
    expect(await assinado(6)).not.toBeNull();
  });
});
