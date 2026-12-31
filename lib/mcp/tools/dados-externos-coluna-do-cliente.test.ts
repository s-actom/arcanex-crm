/**
 * From the stored message to the query sent to the external database: the real
 * writer and reader of the proven sender, the real released-sources rule and the
 * real SQL builder. Only the access and the external engine are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenario, ctxDoTurno, mensagemRecebida } from "@/tests/helpers/conversa-falsa";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn() }));
vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));

import { marcaDoRemetenteComprovado } from "@/lib/channels/remetente-comprovado";
import { criarDialetoDeLeitura } from "@/lib/external-db/dialeto";
import type { Fonte } from "@/lib/external-db/fontes";
import { montarConsultaCom, SINTAXE_MYSQL, SINTAXE_POSTGRES } from "@/lib/external-db/montagem";
import type { TabelaExterna } from "@/lib/external-db/types";
import type { McpContext } from "@/lib/mcp/types";

import { crmDescribeExternalData, crmQueryExternalData, motivoDoVazioExterno } from "./dados-externos";

const T = (nome: string, colunas: Record<string, string>): TabelaExterna => ({
  schema: "public",
  nome,
  tipo: "tabela",
  colunas: Object.entries(colunas).map(([c, tipo], posicao) => ({ nome: c, tipo, nulavel: true, posicao })),
  chavePrimaria: ["id"],
  estimativaLinhas: 4200,
});

let tabelas: TabelaExterna[];
let enviado: Array<{ text: string; values: unknown[] }>;
const liberar = (tabela: string, colunas: string[], publica = false): Fonte => ({
  schema: "public",
  tabela,
  colunas,
  descricao: "",
  publica,
});

function preparar({
  fontes,
  pais = null,
  sintaxe = SINTAXE_POSTGRES,
}: {
  fontes: Fonte[];
  pais?: string | null;
  sintaxe?: typeof SINTAXE_POSTGRES;
}) {
  const descreverTabela = vi.fn(async (_s: string, nome: string) => tabelas.find((t) => t.nome === nome) ?? null);
  mocks.abrirAcesso.mockImplementation(async () => ({
    ok: true,
    dialeto: criarDialetoDeLeitura(
      {
        listarTabelas: async () => tabelas,
        descreverTabela,
        lerTabela: async (pedido, permitidas) => {
          const { text, values, limite, offset } = montarConsultaCom(sintaxe, pedido, permitidas, {});
          enviado.push({ text, values });
          return { colunas: ["id"], linhas: [], limite, offset };
        },
        schemaDasReceitas: () => "public",
        executarReceita: vi.fn(),
      },
      { modo: "list", fontes },
    ),
    conexao: {
      id: "conn-1",
      label: "Loja",
      dbType: "postgres",
      maxRows: 100,
      maxFilters: 20,
      maxResponseBytes: 30_000,
      chaveDoCliente: { coluna: "telefone", tipo: "phone", ...(pais ? { pais } : {}) },
      sourceMode: "list",
      fontes,
    },
  }));
  return { descreverTabela };
}

const turno = (numero: string): McpContext =>
  ctxDoTurno(
    cenario(numero, [mensagemRecebida(numero, { metadata: marcaDoRemetenteComprovado(numero, true) })]),
  );

type Resposta = { erro?: string; tabelas?: Array<{ nome: string; linhas_estimadas?: number }> };
const consultar = (ctx: McpContext, tabela = "pedidos") =>
  crmQueryExternalData.handler({ tabela, limite: 20 }, ctx) as Promise<Resposta>;
const descrever = async (ctx: McpContext) => ((await crmDescribeExternalData.handler({}, ctx)) as Resposta).tabelas ?? [];
const integrador = () =>
  ctxDoTurno(cenario(null, []), { turnoDoAgente: undefined, contatoDoTurno: undefined, conversaDaIdentidade: undefined });

beforeEach(() => {
  vi.clearAllMocks();
  enviado = [];
  tabelas = [T("pedidos", { id: "text", telefone: "text" }), T("lojas", { id: "text" })];
});

describe("from the stored message to the external query", () => {
  it("filters by the forms of the proven sender", async () => {
    preparar({ fontes: [liberar("pedidos", ["id", "telefone"])], pais: "PT" });
    expect((await consultar(turno("+351912345678"))).erro).toBeUndefined();
    expect(enviado[0]?.text).toContain('"telefone" in ($1, $2, $3)');
    expect(enviado[0]?.values.slice(0, 3)).toEqual(["+351912345678", "351912345678", "912345678"]);
  });

  it.each([
    ["postgres", "bigint", SINTAXE_POSTGRES],
    ["mysql", "bigint", SINTAXE_MYSQL],
    ["oracle", "NUMBER", SINTAXE_POSTGRES],
  ])("numeric column (%s): no query when only the `+` form would remain", async (_motor, tipo, sintaxe) => {
    tabelas = [T("pedidos", { id: "text", telefone: tipo })];
    for (const pais of [null, "BR"]) {
      preparar({ fontes: [liberar("pedidos", ["id", "telefone"])], pais, sintaxe });
      expect(motivoDoVazioExterno((await consultar(turno("+34912345678"))))).toBe("cliente_sem_identificador");
    }
    expect(enviado).toEqual([]);
  });

  it("numeric column: sends the forms when the digits alone are allowed", async () => {
    tabelas = [T("pedidos", { id: "text", telefone: "bigint" })];
    preparar({ fontes: [liberar("pedidos", ["id", "telefone"])], sintaxe: SINTAXE_MYSQL });
    await consultar(turno("+351912345678"));
    expect(enviado[0]?.values.slice(0, 2)).toEqual(["+351912345678", "351912345678"]);
  });
});

describe("a table that has the customer column without releasing it", () => {
  it.each([
    ["not released", "telefone"],
    ["released only in another case", "Telefone"],
  ])("is refused in a conversation even when public: column %s", async (_nome, real) => {
    tabelas = [T("pedidos", { id: "text", [real]: "text" })];
    const colunas = real === "telefone" ? ["id"] : ["id", real];
    const { descreverTabela } = preparar({ fontes: [liberar("pedidos", colunas, true)] });

    expect(motivoDoVazioExterno((await consultar(turno("+351912345678"))))).toBe("tabela_sem_identificador_do_cliente");
    expect(descreverTabela).toHaveBeenCalledOnce();
    expect(await descrever(turno("+351912345678"))).toEqual([]);
    expect(enviado).toEqual([]);
    expect((await consultar(integrador())).erro).toBeUndefined();
  });

  it("is refused too when the model gives no schema and another case of the name", async () => {
    preparar({ fontes: [liberar("pedidos", ["id"], true)] });
    expect(motivoDoVazioExterno((await consultar(turno("+351912345678"), "PEDIDOS")))).toBe("tabela_sem_identificador_do_cliente");
  });
});

describe("estimated row totals", () => {
  const fontes = () => [liberar("pedidos", ["id", "telefone"]), liberar("lojas", ["id"], true)];

  it("are omitted in a conversation for filtered tables only", async () => {
    preparar({ fontes: fontes() });
    const [pedidos, lojas] = await descrever(turno("+351912345678"));
    expect(pedidos).not.toHaveProperty("linhas_estimadas");
    expect(lojas?.linhas_estimadas).toBe(4200);
  });

  it("stay as before outside a conversation", async () => {
    preparar({ fontes: fontes() });
    expect((await descrever(integrador())).map((t) => t.linhas_estimadas)).toEqual([4200, 4200]);
  });
});

describe("describe and query agree", () => {
  it.each([
    ["+34912345678", []],
    ["+351912345678", ["pedidos"]],
  ])("a numeric column lists the table only when %s has a form to filter by", async (numero, esperado) => {
    tabelas = [T("pedidos", { id: "text", telefone: "bigint" })];
    preparar({ fontes: [liberar("pedidos", ["id", "telefone"])] });
    expect((await descrever(turno(numero))).map((t) => t.nome)).toEqual(esperado);
  });
});
