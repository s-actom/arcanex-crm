// @vitest-environment node
/**
 * The sample the administrator looks at before making something public has the
 * same fields the agent returns in a customer conversation.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as lerTabelaNoEcra } from "@/app/api/v1/external-db/connections/[id]/tables/[schema]/[tabela]/route";
import { POST as preverReceita } from "@/app/api/v1/external-db/connections/[id]/recipes/preview/route";
import { crmQueryExternalData } from "@/lib/mcp/tools/dados-externos";
import { crmConsultarReceita } from "@/lib/mcp/tools/receitas-externas";
import type { McpContext } from "@/lib/mcp/types";

const CONEXAO = "11111111-1111-4111-8111-111111111111";
const INSTANCIA = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn(), linha: {} as Record<string, unknown> }));

vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/app/api/v1/external-db/_falha", () => ({
  seModuloDesligado: async () => null,
  respostaDeAcesso: () => new Response(null, { status: 500 }),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: "org-1" } }),
}));
const banco = () => {
  const cadeia = {
    select: () => cadeia,
    eq: () => cadeia,
    order: async () => ({ data: [mocks.linha], error: null }),
    maybeSingle: async () => ({ data: mocks.linha, error: null }),
  };
  return { from: () => cadeia };
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));

const turno = () =>
  ({
    organizationId: "org-1",
    role: "agent",
    actor: { type: "ai_agent", id: "a1" },
    requestId: "r1",
    turnoDoAgente: true,
    contatoDoTurno: "c1",
    supabase: banco(),
  }) as unknown as McpContext;

const RELEASED = ["id", "nome", "preco"];

beforeEach(() => {
  mocks.linha = {
    id: CONEXAO,
    db_type: "mysql",
    max_rows: 100,
    receitas: [
      {
        id: INSTANCIA,
        receita: "woocommerce-produtos",
        rotulo: "Produtos",
        descricao: "",
        fixos: { prefixo: "wp_" },
        ativa: true,
        publica: true,
      },
    ],
  };
  const dialeto = {
    colunasDaTabela: async () => new Set(RELEASED),
    colunasReais: () => RELEASED.map((nome) => ({ nome })),
    lerTabela: async (pedido: { colunas: string[]; limite: number }, permitidas: Set<string>) => ({
      colunas: pedido.colunas.length ? pedido.colunas : [...permitidas],
      linhas: [{ id: 1, nome: "Camisa", preco: 10 }],
      limite: pedido.limite,
      offset: 0,
    }),
    executarReceita: async (pedido: { colunasPorTabela: unknown }) => ({
      colunas: ["id", "titulo", JSON.stringify(pedido.colunasPorTabela)],
      linhas: [{ id: 1, titulo: "Camisa" }],
      truncado: false,
    }),
  };
  mocks.abrirAcesso.mockResolvedValue({
    ok: true,
    dialeto,
    conexao: {
      id: CONEXAO,
      label: "Loja",
      dbType: "mysql",
      sourceMode: "list",
      fontes: [{ schema: "public", tabela: "produtos", colunas: RELEASED, descricao: "", publica: true }],
      chaveDoCliente: null,
      maxRows: 100,
      maxFilters: 5,
      maxResponseBytes: 100_000,
    },
  });
});

describe("sample and agent show the same fields", () => {
  it("for a public table", async () => {
    const resposta = await lerTabelaNoEcra(new NextRequest("http://local/x?limit=5"), {
      params: Promise.resolve({ id: CONEXAO, schema: "public", tabela: "produtos" }),
    });
    const amostra = (await resposta.json()).data;
    const doAgente = (await crmQueryExternalData.handler(
      { connection_id: CONEXAO, schema: "public", tabela: "produtos", limite: 5 } as never,
      turno(),
    )) as { colunas: string[]; linhas: unknown[] };
    expect(doAgente.colunas).toEqual(amostra.colunas);
    expect(doAgente.linhas).toEqual(amostra.linhas);
    expect(amostra.colunas).toEqual(RELEASED);
  });

  it("for a public recipe", async () => {
    const resposta = await preverReceita(
      new NextRequest("http://local/x", {
        method: "POST",
        body: JSON.stringify({ instancia_id: INSTANCIA, busca: { limite: 5 } }),
      }),
      { params: Promise.resolve({ id: CONEXAO }) },
    );
    const amostra = (await resposta.json()).data;
    const doAgente = (await crmConsultarReceita.handler(
      { acao: "executar", connection_id: CONEXAO, instancia_id: INSTANCIA, busca: { limite: 5 } } as never,
      turno(),
    )) as { colunas: string[]; linhas: unknown[] };
    expect(doAgente.colunas).toEqual(amostra.colunas);
    expect(doAgente.linhas).toEqual(amostra.linhas);
  });
});
