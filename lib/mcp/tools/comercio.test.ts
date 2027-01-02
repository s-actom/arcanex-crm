import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import {
  bancoDaConversa,
  cenario,
  CONTATO,
  ctxDoTurno,
  haMinutos,
  mensagemRecebida,
  ORG,
} from "@/tests/helpers/conversa-falsa";

import { crmListContactOrders, crmSearchProducts } from "./comercio";
import type { McpContext } from "../types";
import { moduloLigadoComMemo, modulosLigados } from "@/lib/instalacao/modulos";

/**
 * #5178 — a vitrine de serviços segue a INSTALAÇÃO (`moduloLigadoComMemo`), e
 * a busca também lê as capacidades da EMPRESA (`capacidadesDaOrganizacao`, que
 * chama `modulosLigados`). O duplê declara os dois: faltando `modulosLigados`,
 * a leitura das capacidades lançava, caía no `catch` e respondia "nenhuma
 * capacidade" — o teste media uma empresa que desligou tudo.
 */
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigadoComMemo: vi.fn(async () => false),
  modulosLigados: vi.fn(async () => []),
}));

/**
 * `capacidadesDaOrganizacao` também sonda a telefonia (três leituras) para
 * decidir a capacidade `telefonia`. Este arquivo mede a busca de produtos, não
 * a telefonia: a sonda fica fora para que a asserção de leituras continue sendo
 * sobre o catálogo e o módulo, e não sobre uma tabela que não tem a ver.
 */
vi.mock("@/lib/telefonia/em-uso", () => ({ telefoniaEmUso: vi.fn(async () => false) }));
beforeEach(() => {
  vi.mocked(moduloLigadoComMemo).mockResolvedValue(false);
  vi.mocked(modulosLigados).mockResolvedValue([]);
});

/**
 * A INSTALAÇÃO TEM SERVIÇOS E A EMPRESA NUNCA O DESLIGOU (#5178).
 *
 * É o estado de todo cliente que nunca abriu Configurações › Módulos desta
 * empresa: o módulo está instalado e a chave da empresa está ausente, que para
 * os três módulos de tabela significa "segue a instalação" — a régua declarada
 * em `lib/organizacao/capacidades.ts`. A vitrine responde como sempre respondeu.
 */
function comServicosLigadosNaEmpresa() {
  vi.mocked(moduloLigadoComMemo).mockResolvedValue(true);
  vi.mocked(modulosLigados).mockResolvedValue(["catalogo_servicos"]);
}

/** Só o formato do campo que este arquivo mede — não o contrato inteiro. */
interface RespostaBusca {
  produtos: Array<{ preco: string }>;
}

/**
 * O PREÇO QUE O AGENTE COTA AO CLIENTE — NA CONVENÇÃO DA MOEDA DA LOJA.
 *
 * `precoLegivel()` era uma SEXTA cópia de formatador de dinheiro, não
 * declarada no comentário de `lib/money.ts` que lista as cinco conhecidas — e
 * a mais grave das seis: é o texto que `crm_search_products` devolve ao
 * agente, que é quem fala com o cliente por WhatsApp. A pantalla de Produtos
 * já mostrava `$249.90` para uma loja em MXN; o agente, com `precoLegivel`,
 * continuava dizendo `MXN 249,90` — o mesmo defeito que a migration 0208
 * documenta ter corrigido, sobrevivendo no único canal que fala com o
 * cliente de verdade.
 */

function ctxCom(produtos: Array<Record<string, unknown>>): McpContext {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    range: async () => ({ data: produtos, error: null, count: produtos.length }),
  };
  return {
    organizationId: "22222222-2222-4222-8222-222222222222",
    role: "agent",
    actor: { type: "ai_agent", id: "run-1", agent_id: "agent-1" },
    apiTokenId: "33333333-3333-4333-8333-333333333333",
    requestId: "44444444-4444-4444-8444-444444444444",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: { from: () => query } as any,
  } as McpContext;
}


/** O `Intl` emite NBSP (U+00A0) ou narrow NBSP (U+202F) entre símbolo e número. */
const semNbsp = (s: string) => s.replace(/[\u00A0\u202F]/g, " ");

const PRODUTO_MXN = {
  id: "11111111-1111-4111-8111-111111111111",
  codigo: "IP15",
  nome: "iPhone 15",
  descricao: null,
  marca: null,
  categoria: null,
  preco_cents: 24990,
  moeda: "MXN",
  controla_estoque: false,
  quantidade: 0,
  ativo: true,
};

describe("crm_search_products — preço na convenção da moeda", () => {
  it("cota o preço em MXN como um comerciante mexicano lê, não em pt-BR", async () => {
    const resultado = (await crmSearchProducts.handler(
      { termo: "iphone", limite: 8, somente_disponiveis: true },
      ctxCom([PRODUTO_MXN]),
    )) as RespostaBusca;

    expect(resultado.produtos).toHaveLength(1);
    // Ponto decimal e cifrão — não `MXN 249,90`, que era o que precoLegivel()
    // devolvia (vírgula decimal brasileira com o código colado na frente).
    expect(resultado.produtos[0]!.preco).toBe("$249.90");
    expect(resultado.produtos[0]!.preco).not.toContain("MXN 249,90");
  });

  it("continua certo em BRL — a troca não pode mudar o que já funcionava", async () => {
    const resultado = (await crmSearchProducts.handler(
      { termo: "iphone", limite: 8, somente_disponiveis: true },
      ctxCom([{ ...PRODUTO_MXN, moeda: "BRL" }]),
    )) as RespostaBusca;

    expect(semNbsp(resultado.produtos[0]!.preco)).toBe("R$ 249,90");
  });
});

/**
 * O SERVIÇO NA BUSCA — issue #3372, fatia E, no desenho do doc 212.
 *
 * O serviço é o módulo opcional `catalogo_servicos`. Desligado, a busca é a de
 * sempre — nenhuma consulta nova, nenhum campo novo, a mesma descrição da
 * ferramenta. Ligado, os detalhes do módulo decidem quem a IA oferece e o que
 * ela responde sobre "a partir de", sinal e prazo.
 */

const SOCIAL = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  codigo: "SOCIAL",
  nome: "Social media",
  descricao: "Gestão de redes sociais",
  marca: null,
  categoria: null,
  preco_cents: 120_000,
  moeda: "BRL",
  // A tela de produtos pode marcar estoque num serviço; ele não some por isso.
  controla_estoque: true,
  quantidade: 0,
  ativo: true,
  fotos: null,
};
const SOCIAL_20 = { ...SOCIAL, id: "aaaaaaaa-2222-4222-8222-222222222222", codigo: "SOCIAL-20", nome: "Social media 20 posts e 4 reels", preco_cents: 190_000 };

const DETALHES = [
  {
    product_id: SOCIAL.id,
    pai_product_id: null,
    tipo: "recorrente",
    unidade: "mes",
    prazo_dias_uteis: null,
    sinal_tipo: "percentual",
    sinal_percentual: "30.00",
    sinal_cents: null,
    instrucoes_ia: "Nunca prometer prazo menor que 30 dias.",
    ia_oferece: true,
    revision: 2,
  },
  {
    product_id: SOCIAL_20.id,
    pai_product_id: SOCIAL.id,
    tipo: null,
    unidade: null,
    prazo_dias_uteis: null,
    sinal_tipo: null,
    sinal_percentual: null,
    sinal_cents: null,
    instrucoes_ia: null,
    ia_oferece: true,
    revision: 1,
  },
];

/** Duas tabelas: o catálogo e o detalhe do módulo. Registra cada `from` e `select`. */
function ctxComModulo(
  produtos: Array<Record<string, unknown>>,
  detalhes: { data: unknown[] | null; error: { message: string } | null },
  /** `settings` da empresa: `undefined` = nunca mexeu (segue a instalação). */
  settings?: unknown,
) {
  const chamadas: Array<{ tabela: string; select: string }> = [];
  const supabase = {
    from: (tabela: string) => {
      const q = {
        select: (cols: string) => {
          chamadas.push({ tabela, select: cols });
          return q;
        },
        eq: () => q,
        order: () => q,
        // A capacidade da organização (#3472) lê uma linha de `organizations`;
        // sem `settings`, a empresa nunca mexeu — o padrão de todo cliente.
        maybeSingle: async () => ({ data: settings === undefined ? null : { settings }, error: null }),
        limit: async () => ({ data: [], error: null }),
        in: async () => ({ data: [], error: null }),
        range: async () =>
          tabela === "catalog_products"
            ? { data: produtos, error: null, count: produtos.length }
            : detalhes,
      };
      return q;
    },
  };
  const ctx = { ...ctxCom([]), supabase } as unknown as McpContext;
  return { ctx, chamadas };
}

interface ProdutoComServico {
  codigo: string;
  disponivel: boolean;
  servico?: Record<string, unknown> & { variacoes?: Array<{ nome: string; preco: string }> };
}

describe("crm_search_products — catálogo de serviços (módulo opcional)", () => {
  it("DESLIGADO: só o catálogo é consultado, com as colunas de sempre, e a resposta não ganha campo", async () => {
    const { ctx, chamadas } = ctxComModulo([SOCIAL, SOCIAL_20], { data: DETALHES, error: null });
    const r = (await crmSearchProducts.handler({ termo: "social media", limite: 8, somente_disponiveis: false }, ctx)) as Record<string, unknown> & { produtos: ProdutoComServico[] };

    expect(chamadas).toEqual([
      {
        tabela: "catalog_products",
        select:
          "id, codigo, nome, descricao, marca, categoria, capacidade, preco_cents, moeda, controla_estoque, quantidade, ativo, fotos",
      },
      // A main pergunta a capacidade da empresa (#3472) antes de pontuar. Com o
      // módulo de serviço DESLIGADO, estas são as únicas outras leituras — e nada
      // do módulo (`catalog_service_details`) é consultado.
      { tabela: "organizations", select: "settings" },
      // A main também sonda a rede social conectada (#4075) dentro das
      // capacidades da organização: `channel_sessions` é o sinal, e a empresa
      // sem conexão devolve lista vazia.
      { tabela: "channel_sessions", select: "id" },
    ]);
    // A variação é só mais um produto, como hoje; nenhum bloco de serviço.
    expect(r.produtos.map((p) => p.codigo).sort()).toEqual(["SOCIAL", "SOCIAL-20"]);
    expect(r.produtos.every((p) => p.servico === undefined)).toBe(true);
    expect(r.instrucoes_servico).toBeUndefined();
  });

  it("a descrição da ferramenta não fala de serviço: ela é a mesma ligado ou desligado", () => {
    expect(crmSearchProducts.description).not.toContain("servico");
  });

  it("LIGADO: o principal responde com 'a partir de', variações e sinal, e o serviço não some por estoque", async () => {
    comServicosLigadosNaEmpresa();
    const { ctx } = ctxComModulo([SOCIAL, SOCIAL_20], { data: DETALHES, error: null });
    const r = (await crmSearchProducts.handler({ termo: "social media 20 posts", limite: 8, somente_disponiveis: true }, ctx)) as Record<string, unknown> & { produtos: ProdutoComServico[] };

    expect(r.produtos).toHaveLength(1);
    const p = r.produtos[0]!;
    expect(p.codigo).toBe("SOCIAL");
    expect(p.disponivel).toBe(true);
    expect(semNbsp(String(p.servico?.preco_a_partir))).toBe("a partir de R$ 1.200,00 por mês");
    expect(p.servico?.variacoes?.map((v) => v.nome)).toEqual(["Social media 20 posts e 4 reels"]);
    expect(semNbsp(String(p.servico?.sinal))).toBe("sinal de R$ 360,00 (30%)");
    expect(p.servico?.instrucoes_internas_nao_repita_ao_cliente).toBe("Nunca prometer prazo menor que 30 dias.");
    expect(String(r.instrucoes_servico)).toContain("instrucoes_internas_nao_repita_ao_cliente");
  });

  it("LIGADO: ia_oferece=false no principal tira a família — nem pelo nome da variação ela volta", async () => {
    comServicosLigadosNaEmpresa();
    const desligado = [{ ...DETALHES[0]!, ia_oferece: false }, DETALHES[1]!];
    const { ctx } = ctxComModulo([SOCIAL, SOCIAL_20], { data: desligado, error: null });
    const r = (await crmSearchProducts.handler({ termo: "social media 20 posts", limite: 8, somente_disponiveis: false }, ctx)) as { produtos: unknown[]; motivo?: string };

    expect(r.produtos).toEqual([]);
    expect(r.motivo).toBe("nao_encontrado");
  });

  it("LIGADO: erro ao ler os detalhes FALHA a busca, em vez de oferecer o que pode estar desligado", async () => {
    comServicosLigadosNaEmpresa();
    const { ctx } = ctxComModulo([SOCIAL, SOCIAL_20], { data: null, error: { message: "boom" } });
    await expect(
      crmSearchProducts.handler({ termo: "social", limite: 8, somente_disponiveis: false }, ctx),
    ).rejects.toThrow("boom");
  });

  /**
   * A OUTRA PONTA DO #5178: a EMPRESA desligou Serviços com o módulo instalado.
   *
   * O interruptor da empresa esconde menu, tela e rotas de Serviços. Ele NÃO
   * afrouxa o filtro do agente: o item que a equipe marcou "a IA não oferece"
   * (`ia_oferece = false`) continua fora da conversa, porque a vitrine segue a
   * INSTALAÇÃO (D3.1 da ADR-0002; decisão registrada no #5811).
   */
  it("EMPRESA DESLIGOU: a vitrine continua tirando da conversa o que a equipe tirou da IA", async () => {
    vi.mocked(moduloLigadoComMemo).mockResolvedValue(true); // instalação: teto ligado
    vi.mocked(modulosLigados).mockResolvedValue(["catalogo_servicos"]); // instalado
    // A empresa disse "aqui não": settings.catalogo_servicos.ativa = false.
    const settings = { catalogo_servicos: { ativa: false } };
    const semIa = [{ ...DETALHES[0]!, ia_oferece: false }, DETALHES[1]!];
    const { ctx, chamadas } = ctxComModulo([SOCIAL, SOCIAL_20], { data: semIa, error: null }, settings);
    const r = (await crmSearchProducts.handler(
      { termo: "social media 20 posts", limite: 8, somente_disponiveis: false },
      ctx,
    )) as { produtos: unknown[]; motivo?: string };

    // Nem o principal nem a variação voltam: desligar Serviços não devolve à
    // conversa o que a equipe tirou da IA.
    expect(r.produtos).toEqual([]);
    expect(r.motivo).toBe("nao_encontrado");
    // E o filtro de fato foi consultado: os detalhes do módulo foram lidos.
    expect(chamadas.some((c) => c.tabela === "catalog_service_details")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// crm_list_contact_orders — verified buyer phone in conversation (PR 1)
// ---------------------------------------------------------------------------

const TELEFONE_COMPRADOR = "+5511987654321";
const TELEFONE_SEM_NONO = "+551187654321";
const OUTRO_TELEFONE = "+5511911112222";
const DIA_MS = 24 * 60 * 60 * 1000;

function marcaSimulada(org: string, telefone: string): string {
  const canon = canonicalPhoneBR(telefone);
  return `mark:${org}:${canon}`;
}

interface PedidoFixture {
  [key: string]: unknown;
  id: string;
  organization_id: string;
  external_id: string;
  external_provider: string;
  customer_external_id: string | null;
  contact_id: string | null;
  buyer_phone_mark: string | null;
  status: string;
  total_cents: number;
  currency: string;
  payment_method: string | null;
  fulfillment_status: string | null;
  tracking_code: string | null;
  ordered_at: string;
  is_anonymized: boolean;
  payload?: Record<string, unknown>;
}

function pedidoBase(extra: Partial<PedidoFixture> = {}): PedidoFixture {
  return {
    id: "ord-1",
    organization_id: ORG,
    external_id: "5001",
    external_provider: "yampi",
    customer_external_id: "cust-1",
    contact_id: CONTATO,
    buyer_phone_mark: marcaSimulada(ORG, TELEFONE_COMPRADOR),
    status: "shipped",
    total_cents: 19_750,
    currency: "BRL",
    payment_method: "pix",
    fulfillment_status: "shipped",
    tracking_code: "BR8801SP",
    ordered_at: new Date(Date.now() - 5 * DIA_MS).toISOString(),
    is_anonymized: false,
    payload: {
      platform: "yampi",
      id: "5001",
      number: "1005001",
      customer: { name: "Segredo Nome", address: "Rua Privada 99" },
      items: [{ name: "Item Privado" }],
      note: "Nota Privada",
    },
    ...extra,
  };
}

function ctxDePedidos(opcoes: {
  telefoneFicha?: string | null;
  mensagens?: ReturnType<typeof mensagemRecebida>[];
  orders: PedidoFixture[];
  chaveAusente?: boolean;
  extraCtx?: Partial<McpContext>;
}) {
  const dados = cenario(
    opcoes.telefoneFicha === undefined ? TELEFONE_COMPRADOR : opcoes.telefoneFicha,
    opcoes.mensagens ?? [mensagemRecebida(TELEFONE_COMPRADOR)],
  );
  const base = bancoDaConversa(dados);
  const supabase = {
    from(tabela: string) {
      if (tabela !== "orders") return base.from(tabela as never);
      let linhas = [...opcoes.orders];
      const ordens: Array<[string, boolean]> = [];
      let limite = Infinity;
      let colunas: string[] | null = null;
      const executar = () => {
        const ordenadas = [...linhas].sort((a, b) => {
          for (const [col, asc] of ordens) {
            const cmp = String((a as Record<string, unknown>)[col] ?? "").localeCompare(
              String((b as Record<string, unknown>)[col] ?? ""),
            );
            if (cmp !== 0) return asc ? cmp : -cmp;
          }
          return 0;
        });
        const corte = ordenadas.slice(0, limite);
        return {
          data: colunas
            ? corte.map((row) => {
                const out: Record<string, unknown> = {};
                for (const c of colunas!) {
                  const jsonAlias = /^([a-z_][a-z0-9_]*):([a-z_][a-z0-9_]*)->>([a-z_][a-z0-9_]*)$/.exec(c);
                  if (jsonAlias) {
                    const [, alias, col, key] = jsonAlias;
                    const container = (row as Record<string, unknown>)[col!];
                    const raw =
                      container !== null && typeof container === "object" && !Array.isArray(container)
                        ? (container as Record<string, unknown>)[key!]
                        : undefined;
                    out[alias!] =
                      raw === undefined || raw === null
                        ? null
                        : typeof raw === "string"
                          ? raw
                          : JSON.stringify(raw);
                  } else {
                    out[c] = (row as Record<string, unknown>)[c];
                  }
                }
                return out;
              })
            : corte,
          error: null,
        };
      };
      const q = {
        select: (cols?: string) => {
          colunas = cols && cols !== "*" ? cols.split(",").map((c) => c.trim()) : null;
          return q;
        },
        eq: (col: string, val: unknown) => {
          linhas = linhas.filter((l) => (l as Record<string, unknown>)[col] === val);
          return q;
        },
        neq: (col: string, val: unknown) => {
          linhas = linhas.filter((l) => (l as Record<string, unknown>)[col] !== val);
          return q;
        },
        gte: (col: string, val: unknown) => {
          linhas = linhas.filter((l) => String((l as Record<string, unknown>)[col]) >= String(val));
          return q;
        },
        order: (col: string, opts?: { ascending?: boolean }) => {
          ordens.push([col, opts?.ascending !== false]);
          return q;
        },
        limit: (n: number) => {
          limite = n;
          return q;
        },
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
          Promise.resolve(executar()).then(ok, fail),
      };
      return q;
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "fn_order_buyer_phone_mark") {
        if (opcoes.chaveAusente) return { data: null, error: null };
        const tel = typeof args.p_phone === "string" ? args.p_phone : "";
        const org = typeof args.p_organization_id === "string" ? args.p_organization_id : "";
        if (!tel.startsWith("+")) return { data: null, error: null };
        return { data: marcaSimulada(org, tel), error: null };
      }
      return { data: null, error: { message: `unexpected rpc: ${nome}` } };
    },
  };
  return ctxDoTurno(dados, {
    supabase: supabase as never,
    ...opcoes.extraCtx,
  });
}

type RespostaPedidos = {
  pedidos?: Array<Record<string, unknown>>;
  mensagem?: string;
  permitido?: boolean;
  motivo?: string;
};

describe("crm_list_contact_orders — verified buyer phone in conversation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("verified buyer receives commercial order_number, date, status, amount, shipping and tracking — never technical IDs, names, items, addresses or notes", async () => {
    const ctx = ctxDePedidos({ orders: [pedidoBase()] });
    const res = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(res.pedidos).toHaveLength(1);
    expect(res.pedidos![0]).toMatchObject({
      order_number: "1005001",
      external_provider: "yampi",
      status: "shipped",
      total_cents: 19_750,
      currency: "BRL",
      fulfillment_status: "shipped",
      tracking_code: "BR8801SP",
    });
    expect(res.pedidos![0]!.ordered_at).toBeTruthy();
    expect(res.pedidos![0]).not.toHaveProperty("external_id");
    expect(res.pedidos![0]).not.toHaveProperty("id");
    expect(res.pedidos![0]).not.toHaveProperty("payload");
    const raw = JSON.stringify(res);
    expect(raw).not.toContain('"5001"');
    expect(raw).not.toContain("ord-1");
    expect(raw).not.toContain("Segredo Nome");
    expect(raw).not.toContain("Rua Privada");
    expect(raw).not.toContain("Item Privado");
    expect(raw).not.toContain("Nota Privada");
    expect(raw).not.toContain("cust-1");
    expect(raw).not.toContain("buyer_phone_mark");
  });

  it("omits order_number when absent and handles Loja Integrada prefixed external_id without leaking the prefix", async () => {
    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({
          id: "ord-no-num",
          external_id: "5001",
          external_provider: "yampi",
          payload: { platform: "yampi", id: "5001" },
          ordered_at: new Date(Date.now() - 1 * DIA_MS).toISOString(),
        }),
        pedidoBase({
          id: "ord-li-with-num",
          external_id: "loja_integrada:5001",
          external_provider: "external",
          payload: { platform: "loja_integrada", id: 5001, numero: "1005001" },
          ordered_at: new Date(Date.now() - 2 * DIA_MS).toISOString(),
        }),
        pedidoBase({
          id: "ord-li-no-num",
          external_id: "loja_integrada:5002",
          external_provider: "external",
          payload: { platform: "loja_integrada", id: 5002 },
          ordered_at: new Date(Date.now() - 3 * DIA_MS).toISOString(),
        }),
      ],
    });
    const res = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(res.pedidos).toHaveLength(3);
    expect(res.pedidos![0]).not.toHaveProperty("order_number");
    expect(res.pedidos![0]!.status).toBe("shipped");
    expect(res.pedidos![1]!.order_number).toBe("1005001");
    expect(res.pedidos![2]).not.toHaveProperty("order_number");
    for (const p of res.pedidos!) {
      expect(p).not.toHaveProperty("external_id");
      expect(p).not.toHaveProperty("id");
    }
    const raw = JSON.stringify(res);
    expect(raw).not.toContain("loja_integrada:5001");
    expect(raw).not.toContain("loja_integrada:5002");
  });

  it("Brazilian 9th-digit equivalence matches order bought with 9th digit when customer writes without it", async () => {
    const ctx = ctxDePedidos({
      telefoneFicha: TELEFONE_COMPRADOR,
      mensagens: [mensagemRecebida(TELEFONE_SEM_NONO)],
      orders: [pedidoBase({ buyer_phone_mark: marcaSimulada(ORG, TELEFONE_COMPRADOR) })],
    });
    const res = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(res.pedidos).toHaveLength(1);
    expect(res.pedidos![0]!.order_number).toBe("1005001");
    expect(res.pedidos![0]).not.toHaveProperty("external_id");
  });

  it("legitimate empty lookup returns uniform message without declaring an audit failure reason", async () => {
    const comPedidoAlheio = ctxDePedidos({
      orders: [
        pedidoBase({
          id: "ord-other-phone",
          contact_id: CONTATO,
          buyer_phone_mark: marcaSimulada(ORG, OUTRO_TELEFONE),
        }),
      ],
    });
    const semPedidos = ctxDePedidos({ orders: [] });

    const rAlheio = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      comPedidoAlheio,
    )) as RespostaPedidos;
    const rVazio = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      semPedidos,
    )) as RespostaPedidos;

    expect(rAlheio.pedidos).toEqual([]);
    expect(rAlheio.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(rAlheio).toEqual(rVazio);
    expect(crmListContactOrders.motivoDoVazio?.(rAlheio)).toBeNull();
    expect(crmListContactOrders.motivoDoVazio?.(rVazio)).toBeNull();
  });

  it("without verified channel identity, hands off to the team with identical customer response and observable operator reason", async () => {
    const ctx = ctxDePedidos({
      mensagens: [mensagemRecebida(null)],
      orders: [pedidoBase()],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos).toEqual([]);
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(crmListContactOrders.motivoDoVazio?.(r)).toBe("cliente_sem_identidade_comprovada");
  });

  it("blocks ambiguous phone shared by multiple distinct buyers in the same store", async () => {
    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({ id: "ord-a", external_id: "101", customer_external_id: "buyer-A" }),
        pedidoBase({ id: "ord-b", external_id: "102", customer_external_id: "buyer-B" }),
      ],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos).toEqual([]);
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(crmListContactOrders.motivoDoVazio?.(r)).toBe("telefone_ambiguo_na_loja");
  });

  it("orders without customer_external_id do not cause false ambiguity, and same phone in two different stores is allowed", async () => {
    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({ id: "ord-y", external_provider: "yampi", customer_external_id: "y-1", payload: { number: "1001" } }),
        pedidoBase({ id: "ord-y2", external_provider: "yampi", customer_external_id: null, payload: { number: "1002" } }),
        pedidoBase({ id: "ord-n", external_provider: "nuvemshop", customer_external_id: "n-99", payload: { number: "2001" } }),
      ],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos?.map((p) => p.order_number)).toEqual(["1001", "1002", "2001"]);
  });

  it("enforces the 180-day window: 179d and exact 180d included; 180d+1ms and 181d excluded", async () => {
    vi.useFakeTimers();
    const agora = new Date("2027-01-01T12:00:00.000Z");
    vi.setSystemTime(agora);

    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({ id: "ord-179", payload: { number: "179" }, ordered_at: new Date(agora.getTime() - 179 * DIA_MS).toISOString() }),
        pedidoBase({ id: "ord-180", payload: { number: "180" }, ordered_at: new Date(agora.getTime() - 180 * DIA_MS).toISOString() }),
        pedidoBase({ id: "ord-180-plus-1ms", payload: { number: "1801" }, ordered_at: new Date(agora.getTime() - 180 * DIA_MS - 1).toISOString() }),
        pedidoBase({ id: "ord-181", payload: { number: "181" }, ordered_at: new Date(agora.getTime() - 181 * DIA_MS).toISOString() }),
      ],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos?.map((p) => p.order_number)).toEqual(["179", "180"]);
  });

  it("never presents Shopify orders in a conversation", async () => {
    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({ id: "ord-shop", external_provider: "shopify", payload: { number: "9001" } }),
        pedidoBase({ id: "ord-yampi", external_provider: "yampi", payload: { number: "9002" } }),
      ],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos?.map((p) => p.order_number)).toEqual(["9002"]);
  });

  it("without encryption key, returns the same safe empty response with observable reason", async () => {
    const ctx = ctxDePedidos({
      orders: [pedidoBase()],
      chaveAusente: true,
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos).toEqual([]);
    expect(r.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(crmListContactOrders.motivoDoVazio?.(r)).toBe("chave_de_cifra_ausente");
  });

  it("outside a conversation (HTTP MCP / staff), preserves existing contract including pre-migration and Shopify orders", async () => {
    const ctx = ctxDePedidos({
      orders: [
        pedidoBase({
          id: "ord-legacy",
          buyer_phone_mark: null,
          external_provider: "shopify",
          ordered_at: new Date(Date.now() - 400 * DIA_MS).toISOString(),
        }),
      ],
      extraCtx: {
        turnoDoAgente: undefined,
        contatoDoTurno: undefined,
        conversaDaIdentidade: undefined,
      },
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos).toHaveLength(1);
    expect(r.pedidos![0]!.id).toBe("ord-legacy");
  });

  it("an expired channel proof (>24h) is refused the same way as an unsigned delivery", async () => {
    const ctx = ctxDePedidos({
      mensagens: [
        mensagemRecebida(TELEFONE_COMPRADOR, {
          sent_at: haMinutos(25 * 60),
          created_at: haMinutos(25 * 60),
        }),
      ],
      orders: [pedidoBase()],
    });
    const r = (await crmListContactOrders.handler(
      { contact_id: CONTATO, limite: 10 },
      ctx,
    )) as RespostaPedidos;

    expect(r.pedidos).toEqual([]);
    expect(crmListContactOrders.motivoDoVazio?.(r)).toBe("cliente_sem_identidade_comprovada");
  });
});
