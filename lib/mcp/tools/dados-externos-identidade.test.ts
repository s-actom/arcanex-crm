import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cenario,
  ctxDoTurno,
  haMinutos,
  mensagemRecebida,
  type Cenario,
} from "@/tests/helpers/conversa-falsa";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn() }));
vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));

import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { conferirItemDaReferencia } from "@/lib/external-db/receitas/item-da-referencia";
import type { PedidoDeLeitura } from "@/lib/external-db/types";
import type { McpContext } from "@/lib/mcp/types";

import { crmDescribeExternalData, crmQueryExternalData, motivoDoVazioExterno } from "./dados-externos";
import { crmConsultarReceita } from "./receitas-externas";

const ANA = "+351912345678";
const RUI = "+351933333333";

const TABELAS: Record<string, { colunas: string[]; linhas: Record<string, unknown>[] }> = {
  pedidos: {
    colunas: ["id", "telefone", "email"],
    linhas: [
      { id: "da-ana", telefone: "912345678", email: "ana@loja.test" },
      { id: "do-rui", telefone: "933333333", email: "rui@loja.test" },
    ],
  },
  lojas: { colunas: ["id"], linhas: [{ id: "centro" }] },
  salarios: { colunas: ["id"], linhas: [{ id: "interno" }] },
};

let publica = true;
const executarReceita = vi.fn(async () => ({ colunas: ["id"], linhas: [[1]], truncado: false }));
const dialeto = {
  listarTabelas: async () =>
    Object.entries(TABELAS).map(([nome, t]) => ({
      schema: "public",
      nome,
      tipo: "tabela",
      colunas: t.colunas.map((c, i) => ({ nome: c, tipo: "text", nulavel: true, posicao: i })),
      chavePrimaria: ["id"],
      estimativaLinhas: 2,
    })),
  colunasReais: (_s: string, nome: string) => TABELAS[nome]?.colunas.map((c) => ({ nome: c, tipo: "text" })),
  colunasDaTabela: async (_s: string, nome: string) => (TABELAS[nome] ? new Set(TABELAS[nome].colunas) : null),
  lerTabela: vi.fn(async (pedido: PedidoDeLeitura) => ({
    colunas: ["id"],
    linhas: TABELAS[pedido.tabela]!.linhas.filter((linha) =>
      pedido.filtros.every((f) => ([] as unknown[]).concat(f.valor).includes(linha[f.coluna])),
    ),
    limite: 20,
    offset: 0,
  })),
  executarReceita,
};

const instancia = (id: string, marca: boolean) => ({
  id,
  receita: "wordpress-conteudo",
  rotulo: "Imóveis",
  descricao: "",
  fixos: { prefixo: "wp_", post_type: "imovel", campos: [], categorias: [] },
  ativa: true,
  publica: marca,
});
const PUBLICA = "22222222-2222-4222-8222-222222222222";

function dados(telefone: string | null = ANA, mensagens = [mensagemRecebida(ANA)]): Cenario {
  const c = cenario(telefone, mensagens);
  c.external_db_connections = [
    {
      id: "conn-1",
      organization_id: "org-1",
      enabled: true,
      db_type: "mysql",
      max_rows: 100,
      receitas: [instancia(PUBLICA, publica)],
      updated_at: "v1",
    },
  ];
  return c;
}

beforeEach(() => {
  vi.clearAllMocks();
  publica = true;
  mocks.abrirAcesso.mockImplementation(async () => ({
    ok: true,
    dialeto,
    conexao: {
      id: "conn-1",
      versao: "v1",
      label: "Loja",
      dbType: "mysql",
      maxRows: 100,
      maxFilters: 20,
      maxResponseBytes: 30_000,
      chaveDoCliente: { coluna: "telefone", tipo: "phone", pais: "PT" },
      sourceMode: "list",
      fontes: Object.entries(TABELAS).map(([tabela, t]) => ({
        schema: "public",
        tabela,
        colunas: t.colunas,
        descricao: "",
        publica: tabela === "lojas" && publica,
      })),
    },
  }));
});

type Resposta = { erro?: string; mensagem?: string; linhas?: Array<{ id: string }>; tabelas?: Array<{ nome: string }> };
const consultar = (ctx: McpContext, tabela: string, valor?: string, coluna = "telefone") =>
  crmQueryExternalData.handler(
    { tabela, limite: 20, ...(valor ? { filtros: [{ coluna, operador: "eq" as const, valor }] } : {}) },
    ctx,
  ) as Promise<Resposta>;
const ids = (r: Resposta) => r.linhas?.map((l) => l.id);
const visitante = () => ctxDoTurno(dados(ANA, [mensagemRecebida(null)]));

describe("external data and the proven identity of the customer", () => {
  it("an unverified visitor reads no private data, even giving another person's phone or e-mail", async () => {
    for (const r of [
      await consultar(visitante(), "pedidos"),
      await consultar(visitante(), "pedidos", "933333333"),
      await consultar(visitante(), "pedidos", "rui@loja.test", "email"),
    ]) {
      expect(motivoDoVazioExterno(r)).toBe("cliente_sem_identificador");
      expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
      expect(r.mensagem).not.toMatch(/telefone|e-mail|cadastro|coluna|peça/i);
    }
    expect(dialeto.lerTabela).not.toHaveBeenCalled();
  });

  it("a verified customer reads only their own rows", async () => {
    expect(ids(await consultar(ctxDoTurno(dados()), "pedidos"))).toEqual(["da-ana"]);
    expect(ids(await consultar(ctxDoTurno(dados()), "pedidos", "933333333"))).toEqual([]);
  });

  it("the contact record never supplies the filter value on its own", async () => {
    const r = await consultar(ctxDoTurno(dados(RUI)), "pedidos");
    expect(motivoDoVazioExterno(r)).toBe("cliente_sem_identificador");
  });

  it("public data is readable without identity, and with no contact or conversation", async () => {
    expect(ids(await consultar(visitante(), "lojas"))).toEqual(["centro"]);
    const semContato = ctxDoTurno(dados(), { contatoDoTurno: undefined, conversaDaIdentidade: undefined });
    expect(ids(await consultar(semContato, "lojas"))).toEqual(["centro"]);
    expect(motivoDoVazioExterno((await consultar(semContato, "salarios")))).toBe("tabela_sem_identificador_do_cliente");
    expect(motivoDoVazioExterno((await consultar(semContato, "pedidos")))).toBe("cliente_sem_identificador");
  });

  it("a public recipe gives no access to internal tables", async () => {
    const ctx = ctxDoTurno(dados());
    expect(motivoDoVazioExterno((await consultar(ctx, "salarios")))).toBe("tabela_sem_identificador_do_cliente");
  });

  it("describe shows the customer's tables only with a proven number", async () => {
    const nomes = async (ctx: McpContext) =>
      ((await crmDescribeExternalData.handler({}, ctx)) as Resposta).tabelas?.map((t) => t.nome);
    expect(await nomes(ctxDoTurno(dados()))).toEqual(["pedidos", "lojas"]);
    expect(await nomes(visitante())).toEqual(["lojas"]);
  });

  it("the last message without the mark refuses, despite an earlier marked one", async () => {
    const ctx = ctxDoTurno(
      dados(ANA, [
        mensagemRecebida(ANA, { id: "a", sent_at: haMinutos(10), created_at: haMinutos(10) }),
        mensagemRecebida(null, { id: "b" }),
      ]),
    );
    expect(motivoDoVazioExterno((await consultar(ctx, "pedidos")))).toBe("cliente_sem_identificador");
  });

  it("a proof older than 24 hours refuses", async () => {
    const velha = { sent_at: haMinutos(25 * 60), created_at: haMinutos(25 * 60) };
    const ctx = ctxDoTurno(dados(ANA, [mensagemRecebida(ANA, velha)]));
    expect(motivoDoVazioExterno((await consultar(ctx, "pedidos")))).toBe("cliente_sem_identificador");
  });

  it("removing the mark takes effect at once, in the query and in opening a deal", async () => {
    const ctx = () => ctxDoTurno(dados());
    const item = () =>
      conferirItemDaReferencia(ctx().supabase, "org-1", "wordpress-conteudo:1", { emConversa: true });
    const receita = () =>
      crmConsultarReceita.handler({ acao: "executar", connection_id: "conn-1", instancia_id: PUBLICA }, ctx()) as Promise<Resposta>;

    expect((await consultar(ctx(), "lojas")).erro).toBeUndefined();
    expect((await receita()).erro).toBeUndefined();
    expect(await item()).toEqual({ ok: true });

    publica = false;
    expect(motivoDoVazioExterno((await consultar(ctx(), "lojas")))).toBe("tabela_sem_identificador_do_cliente");
    expect(crmConsultarReceita.motivoDoVazio?.(await receita())).toBe("receita_nao_publica");
    expect(await item()).toMatchObject({ motivo: "indisponivel" });
  });

  it("team and integrators read as before", async () => {
    const integrador = ctxDoTurno(dados(), {
      turnoDoAgente: undefined,
      contatoDoTurno: undefined,
      conversaDaIdentidade: undefined,
    });
    expect(ids(await consultar(integrador, "pedidos"))).toEqual(["da-ana", "do-rui"]);
    expect(ids(await consultar(integrador, "salarios"))).toEqual(["interno"]);
  });
});
