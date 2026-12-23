/**
 * M1: the source events route reads the raw archive with the service role, by path token. It must only ever
 * return bodies of generic sources, even when the token of the source equals the token of a channel.
 */
import { describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const TOKEN = "token-shared-with-a-channel";

const arquivo = [
  { id: "generico", organization_id: ORG, webhook_path_token: TOKEN, provider: "generic" },
  { id: "corpo-do-canal", organization_id: ORG, webhook_path_token: TOKEN, provider: "meta_cloud" },
];

function banco(linhas: Array<Record<string, unknown>>) {
  return {
    from() {
      let vivas = linhas;
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => ((vivas = vivas.filter((l) => l[coluna] === valor)), q),
        order: () => q,
        limit: () => Promise.resolve({ data: vivas, error: null }),
        maybeSingle: () => Promise.resolve({ data: vivas[0] ?? null, error: null }),
      };
      return q;
    },
  };
}

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { idioma: "en" }, org: { orgId: ORG } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => banco([{ id: "fonte", organization_id: ORG, path_token: TOKEN }]),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco(arquivo) }));

describe("GET /api/v1/webhook-sources/[id]/events", () => {
  it("devolve só corpos de fontes genéricas", async () => {
    const { GET } = await import("@/app/api/v1/webhook-sources/[id]/events/route");
    const resposta = await GET(new Request("http://x.test"), { params: Promise.resolve({ id: "fonte" }) });
    const corpo = (await resposta.json()) as { data: Array<{ id: string }> };
    expect(corpo.data.map((l) => l.id)).toEqual(["generico"]);
  });
});
