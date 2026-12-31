/**
 * A sender known by LID: the number is the one the delivery carried, and WAHA,
 * asked through the session that received the message, can only contradict it.
 * Real reader, real WAHA client and real tools; only the network and the
 * external database are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bancoDaConversa,
  cenario,
  ctxDoTurno,
  haMinutos,
  mensagemRecebida,
  type Cenario,
} from "@/tests/helpers/conversa-falsa";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn() }));
vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));

import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { marcaDoLidComprovado, marcaDoRemetenteComprovado } from "@/lib/channels/remetente-comprovado";
import { telefoneComprovado } from "@/lib/channels/identidade-comprovada";
import type { PedidoDeLeitura } from "@/lib/external-db/types";
import { logger } from "@/lib/logger";
import type { McpContext } from "@/lib/mcp/types";

import { crmDescribeExternalData, crmQueryExternalData, motivoDoVazioExterno } from "@/lib/mcp/tools/dados-externos";

const ANA = "+351912345678";
const RUI = "+351933333333";
const LID = "100000000000001";

const PEDIDOS = [
  { id: "da-ana", telefone: "912345678" },
  { id: "do-rui", telefone: "933333333" },
];
const TABELAS: Record<string, string[]> = { pedidos: ["id", "telefone"], lojas: ["id"] };

const lerTabela = vi.fn(async (pedido: PedidoDeLeitura) => ({
  colunas: ["id"],
  linhas: (pedido.tabela === "lojas" ? [{ id: "centro" }] : PEDIDOS).filter((linha: Record<string, string>) =>
    pedido.filtros.every((f) => ([] as unknown[]).concat(f.valor).includes(linha[f.coluna])),
  ),
  limite: 20,
  offset: 0,
}));
const colunas = (nome: string) => TABELAS[nome]!.map((c, i) => ({ nome: c, tipo: "text", nulavel: true, posicao: i }));

const respostaDoWaha = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const traduz = (pn: unknown, status = 200) =>
  respostaDoWaha.mockImplementation(async () => new Response(JSON.stringify({ pn }), { status }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("WAHA_API_BASE_URL", "http://waha.test");
  vi.stubEnv("WAHA_API_KEY", "test-key");
  vi.stubGlobal("fetch", respostaDoWaha);
  traduz("351912345678@c.us");
  mocks.abrirAcesso.mockResolvedValue({
    ok: true,
    dialeto: {
      listarTabelas: async () =>
        Object.keys(TABELAS).map((nome) => ({
          schema: "public",
          nome,
          tipo: "tabela",
          colunas: colunas(nome),
          chavePrimaria: ["id"],
          estimativaLinhas: 2,
        })),
      colunasDaTabela: async (_s: string, nome: string) => (TABELAS[nome] ? new Set(TABELAS[nome]) : null),
      colunasReais: (_s: string, nome: string) => colunas(nome),
      lerTabela,
    },
    conexao: {
      id: "conn-1",
      label: "Loja",
      dbType: "postgres",
      maxRows: 100,
      maxFilters: 20,
      maxResponseBytes: 30_000,
      chaveDoCliente: { coluna: "telefone", tipo: "phone", pais: "PT" },
      sourceMode: "list",
      fontes: Object.entries(TABELAS).map(([tabela, cols]) => ({
        schema: "public",
        tabela,
        colunas: cols,
        descricao: "",
        publica: tabela === "lojas",
      })),
    },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sessao = (id: string, nome: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  organization_id: "org-1",
  provider: "waha",
  waha_session_name: nome,
  ...extra,
});

/** The marks of one delivery; a `null` part is left out. */
const marcasDe = (lid: string | null, numero: string | null = ANA): Record<string, unknown> => ({
  ...marcaDoLidComprovado(lid, true),
  ...marcaDoRemetenteComprovado(numero, true),
});

function dados({
  ficha = ANA,
  marcas = marcasDe(LID),
  sessoes = [sessao("s-outra", "outra"), sessao("s-1", "loja")],
} = {}): Cenario {
  const c = cenario(ficha, [mensagemRecebida(null, { metadata: marcas, channel_session_id: "s-1" })]);
  // Decoy: the same session id in another organization.
  c.channel_sessions = [...sessoes, sessao("s-1", "alheia", { organization_id: "org-isca" })];
  return c;
}

type Resposta = { erro?: string; mensagem?: string; linhas?: Array<{ id: string }>; tabelas?: Array<{ nome: string }> };
const consultar = (ctx: McpContext, tabela = "pedidos") =>
  crmQueryExternalData.handler({ tabela, limite: 20 }, ctx) as Promise<Resposta>;
const descrever = async (ctx: McpContext) =>
  ((await crmDescribeExternalData.handler({}, ctx)) as Resposta).tabelas?.map((t) => t.nome);

/** Public only: the private table is refused with the usual words and never read. */
async function soPublico(cenarioDe: () => Cenario) {
  const r = await consultar(ctxDoTurno(cenarioDe()));
  expect(motivoDoVazioExterno(r)).toBe("cliente_sem_identificador");
  expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
  expect(r.mensagem).not.toMatch(/waha|lid|timeout|sess|telefone/i);
  expect(lerTabela).not.toHaveBeenCalled();
  expect(await descrever(ctxDoTurno(cenarioDe()))).toEqual(["lojas"]);
  expect((await consultar(ctxDoTurno(cenarioDe()), "lojas")).linhas).toEqual([{ id: "centro" }]);
}

describe("a customer known by LID", () => {
  it("number in the delivery, WAHA store off (400): reads only their own rows", async () => {
    traduz(null, 400);
    const r = await consultar(ctxDoTurno(dados()));
    expect(r.linhas?.map((l) => l.id)).toEqual(["da-ana"]);
    expect(respostaDoWaha).toHaveBeenCalledTimes(1);
  });

  it("asks with the name of the session that received the message", async () => {
    await telefoneComprovado(ctxDoTurno(dados()));
    expect(String(respostaDoWaha.mock.calls[0]![0])).toBe(`http://waha.test/api/loja/lids/${LID}`);
  });

  it("one translation for each tool call, and none for a public table", async () => {
    await descrever(ctxDoTurno(dados()));
    expect(respostaDoWaha).toHaveBeenCalledTimes(1);
    respostaDoWaha.mockClear();
    await consultar(ctxDoTurno(dados()), "lojas");
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("no number in the delivery: public only, even when WAHA would name the record's", async () => {
    await soPublico(() => dados({ marcas: marcasDe(LID, null) }));
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("WAHA names another number: public only", async () => {
    traduz("351933333333@c.us");
    await soPublico(() => dados());
  });

  const lidas = async () => (await consultar(ctxDoTurno(dados()))).linhas?.map((l) => l.id);

  it.each([
    ["no number", null, 200],
    ["a LID", `${LID}@lid`, 200],
    ["not found", "351933333333@c.us", 404],
    ["server error", "351933333333@c.us", 500],
  ])("WAHA cannot say (%s): follows the delivery", async (_nome, pn, status) => {
    traduz(pn, status as number);
    expect(await lidas()).toEqual(["da-ana"]);
  });

  it("WAHA down: follows the delivery", async () => {
    respostaDoWaha.mockRejectedValue(new TypeError("fetch failed"));
    expect(await lidas()).toEqual(["da-ana"]);
  });

  it("WAHA silent: gives up after 5 seconds", async () => {
    const teto = vi.spyOn(AbortSignal, "timeout").mockImplementation(() =>
      AbortSignal.abort(new DOMException("timeout", "TimeoutError")),
    );
    respostaDoWaha.mockImplementation(async (_url, init) => {
      init?.signal?.throwIfAborted();
      return new Promise<Response>(() => {});
    });
    expect(await telefoneComprovado(ctxDoTurno(dados()))).toBe(ANA);
    expect(teto).toHaveBeenCalledWith(5_000);
  });

  it("WAHA not configured: follows the delivery", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", "");
    expect(await lidas()).toEqual(["da-ana"]);
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("a session without a name is not asked: follows the delivery", async () => {
    expect(await telefoneComprovado(ctxDoTurno(dados({ sessoes: [sessao("s-1", null)] })))).toBe(
      ANA,
    );
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("the record holds another person's phone: public only, never that person's rows", async () => {
    await soPublico(() => dados({ ficha: RUI }));
  });

  it.each([
    ["of another organization", [sessao("s-1", "loja", { organization_id: "org-2" })]],
    ["of another channel", [sessao("s-1", "loja", { provider: "meta_cloud" })]],
    ["that no longer exists", [sessao("s-outra", "outra")]],
  ])("a session %s is never asked, and no other one replaces it", async (_nome, sessoes) => {
    await soPublico(() => dados({ sessoes }));
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });
});

describe("a number and a LID that earlier messages tie elsewhere", () => {
  const OUTRO_LID = "200000000000002";
  /** An earlier message of another conversation and record. */
  const antes = (marcas: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    mensagemRecebida(null, {
      id: "old",
      conversation_id: "conversa-2",
      contact_id: "contato-2",
      metadata: marcas,
      sent_at: haMinutos(3 * 24 * 60),
      created_at: haMinutos(3 * 24 * 60),
      ...extra,
    });
  const com = (marcas: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const c = dados();
    c.messages.push(antes(marcas, extra));
    return c;
  };
  const lidas = async (c: () => Cenario) =>
    (await consultar(ctxDoTurno(c()))).linhas?.map((l) => l.id);

  const CONFLITOS = [
    ["the number was seen with another LID", marcasDe(OUTRO_LID)],
    ["the LID was seen with another number", marcasDe(LID, RUI)],
  ] as const;

  it.each(CONFLITOS)("%s: public only", async (_nome, marcas) => {
    await soPublico(() => com(marcas));
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it.each(CONFLITOS)("%s in an outbound message: does not count", async (_nome, marcas) => {
    expect(await lidas(() => com(marcas, { direction: "outbound" }))).toEqual(["da-ana"]);
  });

  it.each(CONFLITOS)("%s in another organization: does not count", async (_nome, marcas) => {
    expect(await lidas(() => com(marcas, { organization_id: "org-isca" }))).toEqual(["da-ana"]);
  });

  it.each([
    ["the same pair", marcasDe(LID)],
    ["an earlier row with the LID and no number", marcasDe(LID, null)],
    ["an earlier row with the number and no LID", marcasDe(null)],
    ["another LID with another number", marcasDe(OUTRO_LID, RUI)],
  ])("%s is no conflict", async (_nome, marcas) => {
    expect(await lidas(() => com(marcas))).toEqual(["da-ana"]);
  });

  it.each([
    ["the number under another LID", 2],
    ["the LID under another number", 3],
  ])("has no identity, and logs it, when reading %s fails", async (_nome, leitura) => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    let leituras = 0;
    const supabase = {
      from: (tabela: Parameters<ReturnType<typeof bancoDaConversa>["from"]>[0]) => {
        const falha = tabela === "messages" && ++leituras === leitura;
        return bancoDaConversa({ ...dados(), ...(falha ? { falha: "messages" } : {}) }).from(
          tabela,
        );
      },
    };
    expect(
      await telefoneComprovado(ctxDoTurno(dados(), { supabase: supabase as never })),
    ).toBeNull();
    expect(warn.mock.calls).toEqual([
      [
        "[external-db.identidade] sem identificador do cliente",
        { motivo: "erro_de_base", organizationId: "org-1" },
      ],
    ]);
  });

  it("a record holding another person's number under another LID never reads that person's rows", async () => {
    await soPublico(() => {
      const c = dados({ marcas: marcasDe(OUTRO_LID) });
      c.contacts[0]!.wa_lid = OUTRO_LID;
      c.messages.push(antes(marcasDe(LID)));
      return c;
    });
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });
});

describe("the reply goes to the proven person", () => {
  const LID_DO_RUI = "200000000000002";
  const porNumero = marcaDoRemetenteComprovado(ANA, true) as Record<string, unknown>;
  const comLid = (waLid: string, marcas: Record<string, unknown> = porNumero, sessoes?: ReturnType<typeof sessao>[]) => {
    const c = dados({ marcas, ...(sessoes ? { sessoes } : {}) });
    c.contacts[0]!.wa_lid = waLid;
    return c;
  };

  it.each([
    ["a delivery with a LID", marcasDe(LID)],
    ["a delivery by number only", porNumero],
  ])("a record with another person's LID: public only (%s)", async (_nome, marcas) => {
    await soPublico(() => comLid(LID_DO_RUI, marcas));
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("a record with a LID and a delivery without one: public only", async () => {
    await soPublico(() => comLid(LID));
  });

  it.each([
    ["another phone", RUI],
    ["no phone", null],
  ])(
    "a record whose LID is the delivery's, holding %s: reads the delivery's number only",
    async (_nome, telefone) => {
      const c = comLid(LID, marcasDe(LID));
      for (const ficha of c.contacts) ficha.phone_number = telefone;
      const r = await consultar(ctxDoTurno(c));
      expect(r.linhas?.map((l) => l.id)).toEqual(["da-ana"]);
      expect(respostaDoWaha).toHaveBeenCalledTimes(1);
    },
  );

  it("an unknown session with a LID on the record: public only", async () => {
    await soPublico(() => comLid(LID, marcasDe(LID), []));
  });

  it("a record without LID asks WAHA nothing", async () => {
    const r = await consultar(ctxDoTurno(dados({ marcas: porNumero })));
    expect(r.linhas?.map((l) => l.id)).toEqual(["da-ana"]);
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("another channel replies to the phone, whatever LID the record holds", async () => {
    const r = await consultar(ctxDoTurno(comLid(LID_DO_RUI, porNumero, [sessao("s-1", null, { provider: "meta_cloud" })])));
    expect(r.linhas?.map((l) => l.id)).toEqual(["da-ana"]);
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });
});

describe("refusals in a conversation", () => {
  it("read the same for a missing, an unreleased and a private table, and audit why", async () => {
    mocks.abrirAcesso.mockImplementation(async () => ({
      ok: true,
      dialeto: {
        // The released table is in the catalog; the other name is in neither.
        listarTabelas: async () => [
          { schema: "public", nome: "salarios", tipo: "tabela", colunas: [], chavePrimaria: [], estimativaLinhas: 1 },
        ],
        colunasDaTabela: async (_s: string, nome: string) => (nome === "salarios" ? new Set(["id"]) : null),
        colunasReais: () => colunas("lojas"),
        lerTabela,
      },
      conexao: { id: "conn-1", sourceMode: "list", fontes: [{ schema: "public", tabela: "salarios", colunas: ["id"], descricao: "" }], chaveDoCliente: null },
    }));
    const semIdentidade = () => ctxDoTurno(dados({ marcas: {} }));
    const inexistente = await consultar(semIdentidade(), "nao_existe");
    const privada = await consultar(semIdentidade(), "salarios");
    expect(JSON.stringify(inexistente)).toBe(JSON.stringify(privada));
    expect(privada.erro).toBe("informacao_indisponivel");
    expect(motivoDoVazioExterno(privada)).toBe("tabela_sem_identificador_do_cliente");
    expect(motivoDoVazioExterno(inexistente)).toBe("fonte_nao_liberada");
  });

  it("read the same for the customer's table without identity", async () => {
    const r = await consultar(ctxDoTurno(dados({ marcas: {} })));
    expect(r.erro).toBe("informacao_indisponivel");
    expect(motivoDoVazioExterno(r)).toBe("cliente_sem_identificador");
  });

  it("name no connection when there are several", async () => {
    const duas = () => {
      const c = dados();
      c.external_db_connections_safe.push({ id: "conn-2", organization_id: "org-1", enabled: true, label: "Recursos Humanos" });
      return c;
    };
    const naConversa = await consultar(ctxDoTurno(duas()));
    expect(naConversa.erro).toBe("conexao_ambigua");
    expect(JSON.stringify(naConversa)).not.toMatch(/Loja|Recursos/);
    const fora = await consultar(ctxDoTurno(duas(), { turnoDoAgente: undefined }));
    expect(JSON.stringify(fora)).toContain("Recursos Humanos");
  });
});

describe("a record with more than one phone", () => {
  const EXTRA = "+351944444444";
  const extra = (mais: Record<string, unknown> = {}) => ({
    organization_id: "org-1",
    contact_id: "contato-1",
    phone_number: EXTRA,
    ...mais,
  });
  const porNumero = marcaDoRemetenteComprovado(ANA, true) as Record<string, unknown>;
  const com = (linhas: Record<string, unknown>[], c = dados({ marcas: porNumero })) => ({ ...c, contact_phones: linhas });

  it.each([
    ["WAHA, number mark", () => dados({ marcas: porNumero })],
    ["WAHA, LID mark", () => dados()],
    ["Meta", () => dados({ marcas: porNumero, sessoes: [sessao("s-1", null, { provider: "meta_cloud" })] })],
  ])("reads only what is public (%s)", async (_nome, base) => {
    await soPublico(() => com([extra()], base()));
    expect(respostaDoWaha).not.toHaveBeenCalled();
  });

  it("reads only what is public after a reaction from the extra phone", async () => {
    await soPublico(() => {
      const c = dados({ marcas: porNumero });
      c.messages.push(
        mensagemRecebida(EXTRA, { id: "msg-2", type: "reaction", sent_at: haMinutos(0), created_at: haMinutos(0) }),
      );
      return com([extra()], c);
    });
  });

  it.each([
    ["another organization", extra({ organization_id: "org-2" })],
    ["another record", extra({ contact_id: "contato-2" })],
  ])("an extra phone of %s does not count", async (_nome, linha) => {
    const r = await consultar(ctxDoTurno(com([linha])));
    expect(r.linhas?.map((l) => l.id)).toEqual(["da-ana"]);
  });

  it("a record with several extra phones reads only what is public", async () => {
    await soPublico(() => com([extra(), extra({ phone_number: RUI })]));
  });

  it("has no identity, and says why in the log, when the extra phones cannot be read", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(await telefoneComprovado(ctxDoTurno({ ...dados({ marcas: porNumero }), falha: "contact_phones" }))).toBeNull();
    expect(warn.mock.calls).toEqual([
      ["[external-db.identidade] sem identificador do cliente", { motivo: "erro_de_base", organizationId: "org-1" }],
    ]);
  });
});
