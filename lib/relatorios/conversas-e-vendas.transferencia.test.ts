import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ query: vi.fn(), queryOne: vi.fn() }));

import { query, queryOne } from "@/lib/db";

import { consultarConversasEVendas } from "./conversas-e-vendas";
import { janelaDoRelatorio } from "./janela";

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "aaaaaaaa-0000-4000-8000-00000000000b";

beforeEach(() => vi.resetAllMocks());

describe("sale recorded before a pipeline transfer", () => {
  it("is counted once, not again through the won copy", async () => {
    vi.mocked(queryOne).mockResolvedValue({
      linhas: [],
      negocios: [{
        id: B, status: "won", closed_at: "2026-11-10T15:00:00Z", value_cents: 18_000, currency: "BRL",
        origem: "meta", tem_venda_registrada: false, retomado_de_lead_id: null, clonado_de: A,
      }],
      registradas: [{
        id: "r1", lead_id: A, contact_id: "c1", valor_cents: 18_000, currency: "BRL",
        data: "2026-11-05", tags: [], origem: "meta",
      }],
    });
    vi.mocked(query).mockResolvedValue([
      { id: A, status: "lost", retomado_de_lead_id: null, clonado_de: null, tem_venda_registrada: true },
    ]);

    const painel = await consultarConversasEVendas(
      "org-1", janelaDoRelatorio("2026-11-01", "2026-11-19", "UTC"), "todas", "BRL",
    );

    expect(painel.linhas.map((l) => [l.vendas, l.valor_centavos])).toEqual([[1, 18_000]]);
    expect(vi.mocked(query).mock.calls[0]![1]).toEqual(["org-1", [A]]);
  });
});
