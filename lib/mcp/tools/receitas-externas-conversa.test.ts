import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn() }));
vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));

import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { lerReceitasDoBanco } from "@/lib/external-db/receitas/instancias";
import type { McpContext } from "@/lib/mcp/types";

import { crmQueryExternalData, motivoDoVazioExterno } from "./dados-externos";
import { crmConsultarReceita } from "./receitas-externas";

const CONEXAO = "11111111-1111-4111-8111-111111111111";
const PUBLICA = "22222222-2222-4222-8222-222222222222";
const FECHADA = "33333333-3333-4333-8333-333333333333";

const instancia = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  receita: "woocommerce-produtos",
  rotulo: "Produtos",
  descricao: "",
  fixos: { prefixo: "wp_" },
  ativa: true,
  ...extra,
});

type Linha = Record<string, unknown>;

/** Applies the filters, so a read without one of them finds another row. A test may change `linha`. */
function ambiente(receitas: unknown[], outras: Linha[] = []) {
  const linha = { id: CONEXAO, organization_id: "org-1", enabled: true, label: "Loja", db_type: "mysql", receitas, max_rows: 100, updated_at: "v1" };
  const from = () => {
    const filtros: Array<[string, unknown]> = [];
    let colunas: string[] = [];
    const achadas = () =>
      [linha, ...outras]
        .filter((l: Linha) => filtros.every(([c, v]) => l[c] === v))
        .map((l: Linha) => Object.fromEntries(colunas.map((c) => [c, l[c]])));
    const chain = {
      select: (lista: string) => ((colunas = lista.split(",").map((c) => c.trim())), chain),
      eq: (c: string, v: unknown) => (filtros.push([c, v]), chain),
      order: async () => ({ data: achadas(), error: null }),
      maybeSingle: async () =>
        achadas().length > 1
          ? { data: null, error: { message: "multiple rows" } }
          : { data: achadas()[0] ?? null, error: null },
    };
    return chain;
  };
  const base = {
    organizationId: "org-1",
    role: "agent",
    actor: { type: "ai_agent", id: "agent-1" },
    requestId: "req-1",
    supabase: { from },
  };
  return {
    linha,
    fora: base as unknown as McpContext,
    turno: { ...base, turnoDoAgente: true, contatoDoTurno: "contato-1" } as unknown as McpContext,
  };
}

const executarReceita = vi.fn();
const lerTabela = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [], truncado: false });
  mocks.abrirAcesso.mockResolvedValue({ ok: true, conexao: { versao: "v1" }, dialeto: { executarReceita } });
});

const chamar = async (
  ctx: McpContext,
  acao: "listar" | "executar",
  instancia_id?: string,
  connection_id: string | undefined = CONEXAO,
) =>
  (await crmConsultarReceita.handler({ acao, connection_id, instancia_id }, ctx)) as {
    erro?: string;
    mensagem?: string;
    receitas?: Array<{ id: string }>;
  };

describe("crm_consultar_receita in a conversation", () => {
  it("stores the mark as an optional boolean, off by default, for every recipe", () => {
    for (const receita of ["woocommerce-produtos", "wordpress-conteudo", "tabela-direta"]) {
      const lida = lerReceitasDoBanco([instancia(PUBLICA, { receita, publica: true })]);
      expect(lida.ok && lida.instancias[0]?.publica).toBe(true);
    }
    const semMarca = lerReceitasDoBanco([instancia(PUBLICA)]);
    expect(semMarca.ok && semMarca.instancias[0]?.publica).toBeUndefined();
    expect(lerReceitasDoBanco([instancia(PUBLICA, { publica: "true" })])).toEqual({ ok: false });
  });

  it("lists only the public recipes; outside a conversation, all of them", async () => {
    const a = ambiente([instancia(PUBLICA, { publica: true }), instancia(FECHADA)]);
    expect((await chamar(a.turno, "listar")).receitas?.map((r) => r.id)).toEqual([PUBLICA]);
    expect((await chamar(a.fora, "listar")).receitas?.map((r) => r.id)).toEqual([PUBLICA, FECHADA]);
  });

  it("says so honestly when no recipe is public", async () => {
    const r = await chamar(ambiente([instancia(FECHADA)]).turno, "listar");
    expect(r.erro).toBe("sem_receitas_ativas");
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
  });

  it("refuses a recipe that is not public before opening the connection", async () => {
    const a = ambiente([instancia(FECHADA)]);
    const r = await chamar(a.turno, "executar", FECHADA);
    expect(motivoDoVazioExterno(r)).toBe("receita_nao_publica");
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(mocks.abrirAcesso).not.toHaveBeenCalled();

    expect((await chamar(a.fora, "executar", FECHADA)).erro).toBeUndefined();
    expect(executarReceita).toHaveBeenCalledTimes(1);
  });

  it("answers the same for a private and a missing recipe, and audits why", async () => {
    const a = ambiente([instancia(FECHADA)]);
    const privada = await chamar(a.turno, "executar", FECHADA);
    const inexistente = await chamar(a.turno, "executar", PUBLICA);
    expect(JSON.stringify(privada)).toBe(JSON.stringify(inexistente));
    expect(privada.erro).toBe("informacao_indisponivel");
    expect(crmConsultarReceita.motivoDoVazio?.(privada)).toBe("receita_nao_publica");
    expect(crmConsultarReceita.motivoDoVazio?.(inexistente)).toBe("nao_encontrada");
    expect((await chamar(a.fora, "executar", PUBLICA)).erro).toBe("nao_encontrada");
  });

  it("runs a public recipe, and a removed mark applies on the next call", async () => {
    const a = ambiente([instancia(PUBLICA, { publica: true })]);
    expect((await chamar(a.turno, "executar", PUBLICA)).erro).toBeUndefined();
    a.linha.receitas = [instancia(PUBLICA, { publica: false })];
    expect(motivoDoVazioExterno(await chamar(a.turno, "executar", PUBLICA))).toBe("receita_nao_publica");
    expect(executarReceita).toHaveBeenCalledTimes(1);
  });

  it("runs nothing when the connection changed after the mark was read", async () => {
    const a = ambiente([instancia(PUBLICA, { publica: true })]);
    mocks.abrirAcesso.mockResolvedValue({ ok: true, conexao: { versao: "v2" }, dialeto: { executarReceita } });
    expect(motivoDoVazioExterno(await chamar(a.turno, "executar", PUBLICA))).toBe("conexao_mudou");
    expect(executarReceita).not.toHaveBeenCalled();

    expect((await chamar(a.fora, "executar", PUBLICA)).erro).toBeUndefined();
  });

  const conexao = (id: string, extra: Linha) => ({
    id,
    organization_id: "org-1",
    enabled: true,
    label: "Outra",
    db_type: "mysql",
    receitas: [instancia(PUBLICA, { publica: true })],
    max_rows: 100,
    ...extra,
  });
  const ALHEIA = "44444444-4444-4444-8444-444444444444";
  const DESLIGADA = "55555555-5555-4555-8555-555555555555";

  it.each([
    ["a connection of another organization", ALHEIA],
    ["a disabled connection", DESLIGADA],
    ["a connection that does not exist", "66666666-6666-4666-8666-666666666666"],
  ])("refuses %s and runs nothing", async (_nome, id) => {
    const a = ambiente(
      [instancia(PUBLICA, { publica: true })],
      [conexao(ALHEIA, { organization_id: "org-2" }), conexao(DESLIGADA, { enabled: false })],
    );
    for (const acao of ["listar", "executar"] as const) {
      expect((await chamar(a.turno, acao, PUBLICA, id)).erro).toBe("nao_encontrada");
    }
    expect(mocks.abrirAcesso).not.toHaveBeenCalled();
    expect(executarReceita).not.toHaveBeenCalled();
  });

  it("reads the asked connection among several of the organization", async () => {
    const a = ambiente([instancia(FECHADA)], [conexao(ALHEIA, {})]);
    expect((await chamar(a.turno, "listar")).erro).toBe("sem_receitas_ativas");
    expect((await chamar(a.turno, "listar", undefined, ALHEIA)).receitas?.map((r) => r.id)).toEqual([PUBLICA]);
  });

  it("without an id, picks only among the enabled connections of the organization", async () => {
    const a = ambiente(
      [instancia(PUBLICA, { publica: true })],
      [conexao(ALHEIA, { organization_id: "org-2" }), conexao(DESLIGADA, { enabled: false })],
    );
    const r = (await crmConsultarReceita.handler({ acao: "listar" }, a.turno)) as { receitas?: Array<{ id: string }> };
    expect(r.receitas?.map((x) => x.id)).toEqual([PUBLICA]);
  });

  it("a public recipe does not make its tables public", async () => {
    const a = ambiente([instancia(PUBLICA, { publica: true })]);
    mocks.abrirAcesso.mockResolvedValue({
      ok: true,
      conexao: {
        id: CONEXAO,
        sourceMode: "list",
        fontes: [{ schema: "loja", tabela: "wp_posts", colunas: null, descricao: "" }],
        chaveDoCliente: null,
      },
      dialeto: { colunasDaTabela: async () => new Set(["ID"]), colunasReais: () => [], lerTabela },
    });
    const r = (await crmQueryExternalData.handler(
      { connection_id: CONEXAO, schema: "loja", tabela: "wp_posts", limite: 20 },
      a.turno,
    )) as { erro?: string };
    expect(motivoDoVazioExterno(r)).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });
});
