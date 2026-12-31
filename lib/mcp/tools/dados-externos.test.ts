import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: vi.fn() }));

import { lerFontesDoBanco } from "@/lib/external-db/fontes";
import { abrirAcesso } from "@/lib/external-db/acesso";
import type { Dialeto } from "@/lib/external-db/dialeto";
import { FonteNaoLiberadaError } from "@/lib/external-db/dialeto";
import { LeituraInvalidaError, montarConsulta } from "@/lib/external-db/leitura";
import type { ConexaoExterna, TabelaExterna } from "@/lib/external-db/types";
import type { McpContext } from "@/lib/mcp/types";
import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { criarProcedenciaDeImagens } from "@/lib/agent-engine/agent/imagem-por-url";

import { cenario, ctxDoTurno, mensagemRecebida } from "@/tests/helpers/conversa-falsa";

import { crmDescribeExternalData, crmQueryExternalData, motivoDoVazioExterno } from "./dados-externos";

/** O dialeto de mentira: as chamadas viram `vi.fn()` e cada teste decide o que respondem. */
const dialeto = {
  listarTabelas: vi.fn(),
  colunasDaTabela: vi.fn(),
  colunasReais: vi.fn(),
  lerTabela: vi.fn(),
  catalogoCompleto: vi.fn(),
  schemaDasReceitas: vi.fn(() => "public"),
  executarReceita: vi.fn(),
} satisfies { [K in keyof Dialeto]: ReturnType<typeof vi.fn> };
const listarTabelas = dialeto.listarTabelas;
const colunasDaTabela = dialeto.colunasDaTabela;
const lerTabela = dialeto.lerTabela;

const CONEXAO: ConexaoExterna = {
  id: "conn-1",
  organizationId: "org-1",
  dbType: "postgres",
  label: "Outro CRM",
  host: "db.exemplo.com",
  port: 5432,
  database: "outro_crm",
  username: "leitor",
  password: "segredo",
  sslMode: "require",
  maxRows: 200,
  maxFilters: 20,
  maxResponseBytes: 30_000,
  chaveDoCliente: null,
  sourceMode: "all",
  fontes: [],
  versao: "2026-09-11T00:00:00.000Z",
};

const TABELA: TabelaExterna = {
  schema: "public",
  nome: "assinaturas",
  tipo: "tabela",
  colunas: [
    { nome: "id", tipo: "uuid", nulavel: false, posicao: 1 },
    { nome: "status", tipo: "text", nulavel: true, posicao: 2 },
  ],
  chavePrimaria: ["id"],
  estimativaLinhas: 4200,
};

function ctxFake(
  conexoes: Array<{ id: string; label: string; db_type: string }> = [{ id: "conn-1", label: "Outro CRM", db_type: "postgres" }],
) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: async () => ({ data: conexoes, error: null }),
  };
  return {
    organizationId: "org-1",
    role: "agent",
    actor: { type: "ai_agent", id: "agent-1" },
    apiTokenId: "tok-1",
    requestId: "req-1",
    supabase: { from: () => chain },
  } as unknown as McpContext;
}

beforeEach(() => {
  vi.mocked(abrirAcesso).mockReset();
  vi.mocked(listarTabelas).mockReset();
  vi.mocked(colunasDaTabela).mockReset();
  vi.mocked(lerTabela).mockReset();
  // No column beyond the released ones, unless a test says otherwise.
  dialeto.colunasReais.mockReset().mockReturnValue([]);
  vi.mocked(abrirAcesso).mockResolvedValue({ ok: true, conexao: CONEXAO, dialeto: dialeto as unknown as Dialeto });
  vi.mocked(listarTabelas).mockResolvedValue([TABELA]);
  vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "status"]));
});

describe("crm_describe_external_data", () => {
  it("é leitura e não exige papel acima do agente", () => {
    expect(crmDescribeExternalData.category).toBe("read");
    expect(crmDescribeExternalData.requiresScope).toBe("mcp:read");
    expect(crmDescribeExternalData.requiresRole).toBe("agent");
  });

  it("resolve a única conexão ativa e descreve as tabelas", async () => {
    const r = (await crmDescribeExternalData.handler({}, ctxFake())) as Record<string, unknown>;
    expect(r.tabelas).toHaveLength(1);
    expect((r.tabelas as TabelaExterna[])[0]?.nome).toBe("assinaturas");
    expect((r.tabelas as Array<{ chave: string[] }>)[0]?.chave).toEqual(["id"]);
  });

  it("a resposta traz o motor da conexão", async () => {
    const r = (await crmDescribeExternalData.handler({}, ctxFake())) as Record<string, unknown>;
    expect((r.conexao as { motor: string }).motor).toBe("postgres");
  });

  it("filtra por nome de tabela e devolve vazio quando não acha", async () => {
    const tabelas = [
      TABELA,
      { ...TABELA, nome: "pedidos", chavePrimaria: ["id"] },
    ];
    vi.mocked(listarTabelas).mockResolvedValue(tabelas);

    const ok = (await crmDescribeExternalData.handler({ tabela: "ped" }, ctxFake())) as Record<
      string,
      unknown
    >;
    expect((ok.tabelas as TabelaExterna[]).map((t) => t.nome)).toEqual(["pedidos"]);

    const nada = (await crmDescribeExternalData.handler({ tabela: "inexistente" }, ctxFake())) as Record<
      string,
      unknown
    >;
    expect(nada.erro).toBe("tabela_nao_encontrada");
  });

  it("com mais de uma conexão e sem id, pede para escolher", async () => {
    const ctx = ctxFake([
      { id: "a", label: "A", db_type: "postgres" },
      { id: "b", label: "B", db_type: "postgres" },
    ]);
    const r = (await crmDescribeExternalData.handler({}, ctx)) as Record<string, unknown>;
    expect(r.erro).toBe("conexao_ambigua");
    expect(r.conexoes).toEqual([
      { id: "a", label: "A", motor: "postgres" },
      { id: "b", label: "B", motor: "postgres" },
    ]);
  });

  it("sem conexão ativa, explica em vez de lançar", async () => {
    const r = (await crmDescribeExternalData.handler({}, ctxFake([]))) as Record<string, unknown>;
    expect(r.erro).toBe("sem_conexao");
  });

  it("módulo desligado na hora de abrir o acesso: mensagem própria, não o 'não foi possível' genérico", async () => {
    vi.mocked(abrirAcesso).mockResolvedValue({ ok: false, motivo: "modulo_desligado" });
    const r = (await crmDescribeExternalData.handler({}, ctxFake())) as Record<string, unknown>;
    expect(r.erro).toBe("acesso_negado");
    expect(String(r.mensagem)).toContain("módulo");
    expect(String(r.mensagem)).not.toBe("não foi possível abrir a conexão.");
  });
});

describe("crm_query_external_data", () => {
  it("é leitura, usa scope de leitura e redige os valores de filtro no audit", () => {
    expect(crmQueryExternalData.category).toBe("read");
    expect(crmQueryExternalData.requiresScope).toBe("mcp:read");
    const redigido = crmQueryExternalData.redigirParaAuditoria?.({
      tabela: "assinaturas",
      filtros: [{ coluna: "email", operador: "eq", valor: "cliente@exemplo.com" }],
    }) as { filtros: Array<Record<string, unknown>> };
    expect(redigido.filtros[0]).toEqual({ coluna: "email", operador: "eq" });
    expect(JSON.stringify(redigido)).not.toContain("cliente@exemplo.com");
  });

  it("recusa tabela inexistente sem tocar no banco", async () => {
    vi.mocked(colunasDaTabela).mockResolvedValue(null);
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "nao_existe", limite: 20 },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("tabela_nao_encontrada");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("pedido inválido (coluna/operador) vira erro de ensino, não exceção", async () => {
    vi.mocked(lerTabela).mockRejectedValue(new LeituraInvalidaError("coluna_inexistente:senha"));
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [{ coluna: "senha", operador: "eq", valor: "x" }],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("pedido_invalido");
  });

  it("a célula chega inteira ao resultado: a coluna de foto vale como procedência, a descrição não", async () => {
    const foto = "https://exemplo.test/casas/1.jpg";
    vi.mocked(lerTabela).mockResolvedValue({
      colunas: ["id", "foto", "descricao"],
      linhas: [{ id: "1", foto, descricao: "Veja https://exemplo.test/casas/2.jpg" }],
      limite: 20,
      offset: 0,
    });
    const r = await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 },
      ctxFake(),
    );
    const procedencia = criarProcedenciaDeImagens();
    procedencia.registrar(r, {});
    expect(procedencia.viu(foto)).toBe(true);
    expect(procedencia.viu("https://exemplo.test/casas/2.jpg")).toBe(false);
  });

  it("devolve as linhas e marca truncagem por orçamento de bytes", async () => {
    const grandona = { id: "1", status: "x".repeat(20_000) };
    vi.mocked(lerTabela).mockResolvedValue({
      colunas: ["id", "status"],
      linhas: [grandona, grandona],
      limite: 20,
      offset: 0,
    });
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.linhas).toHaveLength(1);
    expect(r.truncado).toBe(true);
    expect(r.aviso).toBeTruthy();
  });

  it("a resposta traz o motor da conexão", async () => {
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 20, offset: 0 });
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 },
      ctxFake(),
    )) as Record<string, unknown>;
    expect((r.conexao as { motor: string }).motor).toBe("postgres");
  });

  it("descobre o schema quando ele não é informado e há só uma candidata", async () => {
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 20, offset: 0 });
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", tabela: "assinaturas", limite: 20 },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.schema).toBe("public");
    expect(r.aviso).toBeTruthy();
  });

  it("usa o teto de linhas DA CONEXÃO, não o pedido pelo modelo", async () => {
    vi.mocked(abrirAcesso).mockResolvedValue({
      ok: true,
      conexao: { ...CONEXAO, maxRows: 150 },
      dialeto: dialeto as unknown as Dialeto,
    });
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 150, offset: 0 });

    await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 5000 },
      ctxFake(),
    );

    const chamada = vi.mocked(lerTabela).mock.calls[0];
    expect((chamada?.[0] as { limite: number } | undefined)?.limite).toBe(150);
    expect(chamada?.[2]).toEqual({ limiteMax: 150 });
  });

  it("recusa quando os filtros passam do teto DA CONEXÃO", async () => {
    vi.mocked(abrirAcesso).mockResolvedValue({
      ok: true,
      conexao: { ...CONEXAO, maxFilters: 2 },
      dialeto: dialeto as unknown as Dialeto,
    });
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [
          { coluna: "id", operador: "eq", valor: 1 },
          { coluna: "status", operador: "eq", valor: "ok" },
          { coluna: "id", operador: "ne", valor: 2 },
        ],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("limite_de_filtros");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  // Achado ao vivo (2026-09-19): o modelo mandava `{ coluna:"nome", operador:"contem" }`
  // SEM `valor` para buscar "CB 250". A versão anterior descartava o filtro em
  // silêncio e devolvia o catálogo inteiro — o turno seguia `success: true` e o
  // agente escolhia a moto no olho, sem a busca que o cliente pediu.
  it("filtro de comparação SEM valor vira erro de ensino, nunca catálogo inteiro", async () => {
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [{ coluna: "status", operador: "contem" }],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("filtro_sem_valor");
    expect(String(r.mensagem)).toContain("valor");
    // não toca o banco: sem valor, não há o que buscar
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("`nulo`/`nao_nulo` continuam válidos sem valor (ausência por definição)", async () => {
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 20, offset: 0 });
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [{ coluna: "status", operador: "nao_nulo" }],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBeUndefined();
    expect(lerTabela).toHaveBeenCalled();
  });

  // A versão do #1130 reexecutava SEM filtro quando nada casava e entregava até
  // 100 linhas ao modelo. Numa tabela de clientes, o CPF que não casa mostraria
  // os registros de outras pessoas. Aqui o vazio fica vazio.
  it("filtro que não casa nada devolve vazio, nunca a tabela sem o filtro", async () => {
    // A 2ª leitura teria linha: é o registro de outra pessoa que não pode vazar.
    vi.mocked(lerTabela)
      .mockResolvedValueOnce({ colunas: ["id"], linhas: [], limite: 20, offset: 0 })
      .mockResolvedValue({ colunas: ["id"], linhas: [{ id: "de-outra-pessoa" }], limite: 20, offset: 0 });
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [{ coluna: "status", operador: "eq", valor: "nao-existe" }],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.linhas).toEqual([]);
    expect(r.filtro_sem_resultado).toBeTruthy();
    expect(lerTabela).toHaveBeenCalledTimes(1);
    expect(vi.mocked(lerTabela).mock.calls[0]![0].filtros).toHaveLength(1);
  });

  // Tabela criada por ORM com maiúscula ("Pedido"): o modelo escreve `pedido`.
  // A busca no catálogo compara em minúscula e ACHA; a conferência de colunas e a
  // consulta usavam o texto do MODELO e comparavam por igualdade exata — o agente
  // recebia "essa tabela não existe" para uma tabela que existe.
  describe("nome da tabela com maiúscula", () => {
    const PEDIDO: TabelaExterna = { ...TABELA, nome: "Pedido" };

    beforeEach(() => {
      vi.mocked(listarTabelas).mockResolvedValue([PEDIDO]);
      // Só o nome REAL existe para o catálogo: igualdade exata, como o SQL de verdade.
      vi.mocked(colunasDaTabela).mockImplementation(async (_schema, tabela) =>
        tabela === "Pedido" ? new Set(["id", "status"]) : null,
      );
      vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [{ id: "1" }], limite: 20, offset: 0 });
    });

    it("sem schema: acha `Pedido` pedido como `pedido` e consulta pelo nome real", async () => {
      const r = (await crmQueryExternalData.handler(
        { connection_id: "conn-1", tabela: "pedido", limite: 20 },
        ctxFake(),
      )) as Record<string, unknown>;
      expect(r.erro).toBeUndefined();
      expect(r.tabela).toBe("Pedido");
      expect(vi.mocked(lerTabela).mock.calls[0]![0].tabela).toBe("Pedido");
    });

    it("com schema informado e tabela em minúscula: cai no catálogo e usa o nome real", async () => {
      const r = (await crmQueryExternalData.handler(
        { connection_id: "conn-1", schema: "public", tabela: "pedido", limite: 20 },
        ctxFake(),
      )) as Record<string, unknown>;
      expect(r.erro).toBeUndefined();
      expect(r.tabela).toBe("Pedido");
      expect(vi.mocked(lerTabela).mock.calls[0]![0].tabela).toBe("Pedido");
    });

    it("duas candidatas em schemas diferentes: continua preferindo `public` e devolve o nome da escolhida", async () => {
      vi.mocked(listarTabelas).mockResolvedValue([
        { ...TABELA, schema: "outro", nome: "pedido" },
        { ...TABELA, schema: "public", nome: "Pedido" },
      ]);
      vi.mocked(colunasDaTabela).mockImplementation(async (schema, tabela) =>
        schema === "public" && tabela === "Pedido" ? new Set(["id"]) : schema === "outro" && tabela === "pedido" ? new Set(["id"]) : null,
      );
      const r = (await crmQueryExternalData.handler(
        { connection_id: "conn-1", tabela: "PEDIDO", limite: 20 },
        ctxFake(),
      )) as Record<string, unknown>;
      expect(r.schema).toBe("public");
      expect(r.tabela).toBe("Pedido");
    });

    it("`Pedido` e `pedido` no mesmo schema: quem pede `pedido` lê `pedido`, não a vizinha de outra caixa", async () => {
      vi.mocked(listarTabelas).mockResolvedValue([
        { ...TABELA, schema: "public", nome: "Pedido" },
        { ...TABELA, schema: "public", nome: "pedido" },
      ]);
      vi.mocked(colunasDaTabela).mockImplementation(async (schema, tabela) =>
        schema === "public" && (tabela === "Pedido" || tabela === "pedido") ? new Set(["id"]) : null,
      );
      await crmQueryExternalData.handler({ connection_id: "conn-1", tabela: "pedido", limite: 20 }, ctxFake());
      expect(vi.mocked(lerTabela).mock.calls[0]![0].tabela).toBe("pedido");
    });

    it("tabela que não existe em nenhuma caixa continua `tabela_nao_encontrada`", async () => {
      const r = (await crmQueryExternalData.handler(
        { connection_id: "conn-1", tabela: "fatura", limite: 20 },
        ctxFake(),
      )) as Record<string, unknown>;
      expect(r.erro).toBe("tabela_nao_encontrada");
      expect(lerTabela).not.toHaveBeenCalled();
    });
  });
});

describe("motivoDoVazioExterno — o audit não conta erro como sucesso (#484)", () => {
  it("erro devolvido ao modelo e consulta sem linha viram motivo; resposta com linha, não", () => {
    expect(motivoDoVazioExterno({ erro: "acesso_negado", mensagem: "x" })).toBe("acesso_negado");
    expect(motivoDoVazioExterno({ linhas: [], linhas_devolvidas: 0 })).toBe("nenhuma_linha");
    expect(motivoDoVazioExterno({ linhas: [{ id: 1 }], linhas_devolvidas: 1 })).toBeNull();
    expect(motivoDoVazioExterno({ tabelas: [] })).toBeNull();
    expect(crmQueryExternalData.motivoDoVazio).toBe(motivoDoVazioExterno);
    expect(crmDescribeExternalData.motivoDoVazio).toBe(motivoDoVazioExterno);
  });
});

describe("crm_query_external_data durante a conversa: só as linhas do cliente", () => {
  // O valor do filtro é o número que o cliente comprovou, nunca o do modelo.
  const PEDIDO = { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 };
  const COM_CHAVE: ConexaoExterna = { ...CONEXAO, chaveDoCliente: { coluna: "telefone", tipo: "phone", pais: "BR" } };
  const NUMERO = "+5511999998888";
  const FORMAS = [
    "+5511999998888", "5511999998888", "11999998888", "011999998888",
    "+551199998888", "551199998888", "1199998888", "01199998888",
  ];
  const turno = (numero: string | null = NUMERO) => ctxDoTurno(cenario(NUMERO, [mensagemRecebida(numero)]));
  const usar = (conexao: ConexaoExterna) =>
    vi.mocked(abrirAcesso).mockResolvedValue({ ok: true, conexao, dialeto: dialeto as unknown as Dialeto });

  beforeEach(() => {
    dialeto.colunasReais.mockReturnValue([{ nome: "telefone", tipo: "text", nulavel: true, posicao: 1 }]);
    vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "status", "telefone", "email"]));
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 20, offset: 0 });
  });

  it("conexão sem a coluna configurada e tabela não pública: recusa sem ler", async () => {
    const r = (await crmQueryExternalData.handler(PEDIDO, turno())) as Record<string, unknown>;
    expect(motivoDoVazioExterno(r)).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("com a coluna configurada, o filtro do cliente entra junto com o do modelo", async () => {
    usar(COM_CHAVE);
    // O modelo tenta o telefone de OUTRA pessoa: o filtro dele soma, não substitui.
    await crmQueryExternalData.handler(
      { ...PEDIDO, filtros: [{ coluna: "telefone", operador: "eq", valor: "5521988887777" }] },
      turno(),
    );
    const pedido = vi.mocked(lerTabela).mock.calls[0]![0];
    expect(pedido.filtros).toEqual([
      { coluna: "telefone", operador: "eq", valor: "5521988887777" },
      { coluna: "telefone", operador: "in", valor: FORMAS },
    ]);
    // Parametrizado: o telefone do cliente vai nos values, nunca no texto do SQL.
    const sql = montarConsulta(pedido, new Set(["id", "status", "telefone"]));
    expect(sql.text).toContain('"telefone" in ($2, $3,');
    expect(sql.text).not.toContain("5511999998888");
    expect(sql.text).toContain(" and ");
  });

  it("tabela sem a coluna do cliente: recusa em vez de ler sem o filtro", async () => {
    usar(COM_CHAVE);
    vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "status"]));
    const r = (await crmQueryExternalData.handler(PEDIDO, turno())) as Record<string, unknown>;
    expect(motivoDoVazioExterno(r)).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("sem número comprovado: recusa, sem usar a ficha", async () => {
    usar(COM_CHAVE);
    const r = (await crmQueryExternalData.handler(PEDIDO, turno(null))) as Record<string, unknown>;
    expect(motivoDoVazioExterno(r)).toBe("cliente_sem_identificador");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("CONTROLE: fora da conversa, a consulta segue sem filtro do cliente, configurada ou não", async () => {
    usar(COM_CHAVE);
    await crmQueryExternalData.handler(PEDIDO, ctxFake());
    expect(vi.mocked(lerTabela).mock.calls[0]![0].filtros).toEqual([]);
  });
});

describe("fontes liberadas", () => {
  const SO_CLIENTES = { schema: "public", tabela: "assinaturas", colunas: null, descricao: "Quem assina" };

  const LISTA_VAZIA: ConexaoExterna = { ...CONEXAO, sourceMode: "list", fontes: [] };
  const COM_FONTE: ConexaoExterna = { ...CONEXAO, sourceMode: "list", fontes: [SO_CLIENTES] };

  function com(conexao: ConexaoExterna) {
    vi.mocked(abrirAcesso).mockResolvedValue({ ok: true, conexao, dialeto: dialeto as unknown as Dialeto });
  }

  it("modo list sem nenhuma fonte: as DUAS tools respondem sem_fontes_liberadas e nem tocam o banco", async () => {
    com(LISTA_VAZIA);
    const d = (await crmDescribeExternalData.handler({}, ctxFake())) as Record<string, unknown>;
    const q = (await crmQueryExternalData.handler({ tabela: "assinaturas", limite: 20 }, ctxFake())) as Record<string, unknown>;
    expect(d.erro).toBe("sem_fontes_liberadas");
    expect(q.erro).toBe("sem_fontes_liberadas");
    expect(String(d.mensagem)).toContain("Integração de dados");
    expect(listarTabelas).not.toHaveBeenCalled();
    expect(lerTabela).not.toHaveBeenCalled();
    expect(motivoDoVazioExterno(d)).toBe("sem_fontes_liberadas");
  });

  it("describe em list devolve a descrição do administrador ao lado da tabela", async () => {
    com(COM_FONTE);
    vi.mocked(listarTabelas).mockResolvedValue([{ ...TABELA, descricao: "Quem assina" }]);
    const r = (await crmDescribeExternalData.handler({}, ctxFake())) as { tabelas: Array<{ descricao?: string }> };
    expect(r.tabelas[0]?.descricao).toBe("Quem assina");
  });

  it("describe respeita o teto de bytes da conexão e marca truncado", async () => {
    com({ ...CONEXAO, maxResponseBytes: 4_096 });
    const muitas: TabelaExterna[] = Array.from({ length: 40 }, (_, i) => ({
      ...TABELA,
      nome: `tabela_${i}`,
      colunas: Array.from({ length: 30 }, (_, j) => ({ nome: `campo_${j}`, tipo: "text", nulavel: true, posicao: j + 1 })),
    }));
    vi.mocked(listarTabelas).mockResolvedValue(muitas);
    const r = (await crmDescribeExternalData.handler({}, ctxFake())) as { tabelas: unknown[]; truncado?: boolean };
    expect(r.truncado).toBe(true);
    expect(r.tabelas.length).toBeGreaterThan(0);
    expect(r.tabelas.length).toBeLessThan(40);
    expect(JSON.stringify(r.tabelas).length).toBeLessThanOrEqual(4_096 + 4_000); // a primeira tabela sempre entra
  });

  it("query de tabela que não está na lista: fonte_nao_liberada (list) — e tabela_nao_encontrada continua em all", async () => {
    com(COM_FONTE);
    vi.mocked(colunasDaTabela).mockResolvedValue(null);
    vi.mocked(listarTabelas).mockResolvedValue([]);
    const emLista = (await crmQueryExternalData.handler({ tabela: "wp_users", limite: 20 }, ctxFake())) as Record<string, unknown>;
    expect(emLista.erro).toBe("fonte_nao_liberada");
    expect(String(emLista.mensagem)).toContain("crm_describe_external_data");
    expect(lerTabela).not.toHaveBeenCalled();

    com(CONEXAO);
    const emTudo = (await crmQueryExternalData.handler({ tabela: "wp_users", limite: 20 }, ctxFake())) as Record<string, unknown>;
    expect(emTudo.erro).toBe("tabela_nao_encontrada");
  });

  it("FonteNaoLiberadaError vinda do dialeto vira fonte_nao_liberada, não exceção", async () => {
    com(COM_FONTE);
    vi.mocked(lerTabela).mockRejectedValue(new FonteNaoLiberadaError("fonte_nao_liberada"));
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("fonte_nao_liberada");
  });

  it("a lista esconde a coluna do cliente (#2280): a consulta na conversa FECHA, nunca lê sem o filtro", async () => {
    com({ ...COM_FONTE, chaveDoCliente: { coluna: "telefone", tipo: "phone" } });
    // O dialeto só devolve as colunas liberadas: `telefone` ficou de fora da lista.
    vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "status"]));
    const r = (await crmQueryExternalData.handler(
      { connection_id: "conn-1", schema: "public", tabela: "assinaturas", limite: 20 },
      ctxDoTurno(cenario("+5511999998888", [mensagemRecebida("+5511999998888")])),
    )) as Record<string, unknown>;
    expect(motivoDoVazioExterno(r)).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("LeituraInvalidaError por coluna escondida continua virando pedido_invalido", async () => {
    com(COM_FONTE);
    vi.mocked(lerTabela).mockRejectedValue(new LeituraInvalidaError("coluna_inexistente:cpf"));
    const r = (await crmQueryExternalData.handler(
      {
        connection_id: "conn-1",
        schema: "public",
        tabela: "assinaturas",
        filtros: [{ coluna: "cpf", operador: "eq", valor: "1" }],
        limite: 20,
      },
      ctxFake(),
    )) as Record<string, unknown>;
    expect(r.erro).toBe("pedido_invalido");
  });
});

describe("crm_query_external_data in a conversation: public tables", () => {
  const fonte = (schema: string, publica?: boolean) => ({
    schema,
    tabela: "lojas",
    colunas: ["id", "nome"],
    descricao: "",
    ...(publica === undefined ? {} : { publica }),
  });
  const chave = { coluna: "telefone", tipo: "phone" as const, pais: "PT" };
  const lista = (extra: Partial<ConexaoExterna> = {}): ConexaoExterna => ({
    ...CONEXAO,
    sourceMode: "list",
    fontes: [fonte("public", true), fonte("outro")],
    ...extra,
  });
  const usar = (conexao: ConexaoExterna) =>
    vi.mocked(abrirAcesso).mockResolvedValue({ ok: true, conexao, dialeto: dialeto as unknown as Dialeto });

  const turno = (numero: string | null = null) =>
    ctxDoTurno(cenario("+351912345678", [mensagemRecebida(numero)]));
  const ler = (schema: string, ctx: McpContext) =>
    crmQueryExternalData.handler({ connection_id: "conn-1", schema, tabela: "lojas", limite: 20 }, ctx) as Promise<
      Record<string, unknown>
    >;

  beforeEach(() => {
    vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "nome"]));
    vi.mocked(lerTabela).mockResolvedValue({ colunas: ["id"], linhas: [], limite: 20, offset: 0 });
  });

  it("reads a public table without a filter", async () => {
    usar(lista());
    expect((await ler("public", turno())).erro).toBeUndefined();
    expect(vi.mocked(lerTabela).mock.calls[0]![0].filtros).toEqual([]);
  });

  it("does not require a customer identifier for a public table without the customer column", async () => {
    usar(lista({ chaveDoCliente: chave }));
    expect((await ler("public", turno())).erro).toBeUndefined();
    expect(lerTabela).toHaveBeenCalledTimes(1);
  });

  it("filters a public table that has the customer column", async () => {
    usar(lista({ chaveDoCliente: chave }));
    vi.mocked(colunasDaTabela).mockResolvedValue(new Set(["id", "telefone"]));
    await ler("public", turno("+351912345678"));
    expect(vi.mocked(lerTabela).mock.calls[0]![0].filtros).toEqual([
      { coluna: "telefone", operador: "in", valor: ["+351912345678", "351912345678", "912345678"] },
    ]);
  });

  it("the mark of a table does not reach the same name in another schema", async () => {
    usar(lista());
    const r = await ler("outro", turno());
    expect(motivoDoVazioExterno(r)).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
    expect(r.mensagem).toContain("Não invente");
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(r.mensagem).not.toMatch(/coluna|tabela|identific/i);
  });

  it("decides on the names resolved from the catalog", async () => {
    usar(lista());
    vi.mocked(listarTabelas).mockResolvedValue([{ ...TABELA, schema: "outro", nome: "lojas" }]);
    vi.mocked(colunasDaTabela).mockImplementation(async (schema) => (schema === "outro" ? new Set(["id"]) : null));
    expect(motivoDoVazioExterno((await ler("public", turno())))).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("outside a conversation any released table is read", async () => {
    usar(lista({ chaveDoCliente: chave }));
    expect((await ler("outro", ctxFake())).erro).toBeUndefined();
    expect(vi.mocked(lerTabela).mock.calls[0]![0].filtros).toEqual([]);
  });

  it("a stored mark without an explicit column list does not open the table", async () => {
    const lidas = lerFontesDoBanco([{ ...fonte("public", true), colunas: null }]);
    if (!lidas.ok) throw new Error("expected readable sources");
    usar(lista({ fontes: lidas.fontes }));
    expect(motivoDoVazioExterno(await ler("public", turno()))).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).not.toHaveBeenCalled();
  });

  it("a removed mark applies on the next call", async () => {
    usar(lista());
    expect((await ler("public", turno())).erro).toBeUndefined();
    usar(lista({ fontes: [fonte("public", false)] }));
    expect(motivoDoVazioExterno((await ler("public", turno())))).toBe("tabela_sem_identificador_do_cliente");
    expect(lerTabela).toHaveBeenCalledTimes(1);
  });
});

describe("crm_describe_external_data in a conversation", () => {
  const tabela = (schema: string, nome: string, cols: string[]): TabelaExterna => ({
    ...TABELA,
    schema,
    nome,
    colunas: cols.map((c, i) => ({ nome: c, tipo: "text", nulavel: true, posicao: i + 1 })),
  });
  const CATALOGO = [
    tabela("public", "lojas", ["id"]),
    tabela("outro", "lojas", ["id"]),
    tabela("public", "pedidos", ["id", "telefone"]),
    tabela("public", "salarios", ["id"]),
  ];
  const fontes = CATALOGO.map((t) => ({
    schema: t.schema,
    tabela: t.nome,
    colunas: t.colunas.map((c) => c.nome),
    descricao: "",
    publica: t.schema === "public" && t.nome === "lojas",
  }));
  const conexao = (extra: Partial<ConexaoExterna> = {}): ConexaoExterna => ({
    ...CONEXAO,
    sourceMode: "list",
    fontes,
    chaveDoCliente: { coluna: "telefone", tipo: "phone" },
    ...extra,
  });
  const usar = (c: ConexaoExterna) =>
    vi.mocked(abrirAcesso).mockResolvedValue({ ok: true, conexao: c, dialeto: dialeto as unknown as Dialeto });
  const turno = () => ctxDoTurno(cenario("+351912345678", [mensagemRecebida("+351912345678")]));
  const descrever = async (input: { tabela?: string; schema?: string }, ctx: McpContext) =>
    (await crmDescribeExternalData.handler(input, ctx)) as {
      erro?: string;
      mensagem?: string;
      truncado?: boolean;
      total_de_tabelas?: number;
      tabelas?: TabelaExterna[];
    };
  const nomes = (r: { tabelas?: TabelaExterna[] }) => r.tabelas?.map((t) => `${t.schema}.${t.nome}`);

  beforeEach(() => vi.mocked(listarTabelas).mockResolvedValue(CATALOGO));

  it("lists only the public tables and the ones filtered by customer", async () => {
    usar(conexao());
    expect(nomes(await descrever({}, turno()))).toEqual(["public.lojas", "public.pedidos"]);
  });

  it("applies to a request for one table and to a schema", async () => {
    usar(conexao());
    expect(nomes(await descrever({ tabela: "lojas" }, turno()))).toEqual(["public.lojas"]);
    expect((await descrever({ tabela: "salarios" }, turno())).erro).toBe("tabela_nao_encontrada");
    expect((await descrever({ schema: "outro" }, turno())).erro).toBe("tabela_nao_encontrada");
  });

  it("counts only the readable tables", async () => {
    usar(conexao({ maxResponseBytes: 1 }));
    const r = await descrever({}, turno());
    expect(r.truncado).toBe(true);
    expect(r.total_de_tabelas).toBe(2);
  });

  it("says so honestly when no table is readable", async () => {
    usar(conexao({ sourceMode: "all", fontes: [], chaveDoCliente: null }));
    const r = await descrever({}, turno());
    expect(r.tabelas).toBeUndefined();
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
  });

  it("lists everything outside a conversation", async () => {
    usar(conexao());
    expect((await descrever({}, ctxFake())).tabelas).toHaveLength(4);
  });
});
