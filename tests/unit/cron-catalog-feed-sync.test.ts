import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as PisoOcioso from "@/lib/cron/piso-ocioso";

/**
 * O CRON `catalog-feed-sync` — o portão vem ANTES de qualquer leitura.
 *
 * ─── O defeito que este arquivo existe para impedir ─────────────────────────
 *
 * Instalação sem revenda com feed é o caso NORMAL: a maioria não tem fonte
 * nenhuma. Uma batida a cada 2 h que só descobre isso DEPOIS de consultar o
 * PostgREST é exatamente o custo que o #3731 mediu (piso ocioso): requisição
 * vazia, cota do Supabase consumida, nada feito.
 *
 * A ordem é o que se cobra aqui, e não só "o portão foi chamado": um `if` que
 * rodasse depois da leitura economizaria zero. O registro de ordem é feito pelo
 * PRÓPRIO mock do portão e pelo cliente falso — quem chegar primeiro escreve
 * primeiro.
 */

const ORG_ID = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  /** Toda ida ao banco, na ordem em que aconteceu. */
  ordem: [] as string[],
  escritas: [] as { tabela: string; tipo: string; valor: unknown }[],
  fontes: [] as unknown[],
  produtos: [] as unknown[],
  portaoOcioso: true,
  /** A chave `catalogo_por_feed` da instalação. */
  moduloLigado: true,
  /** As empresas com linha `desligado` em `organization_modules` (#4871). */
  empresasDesligadas: [] as string[],
  /** A leitura da camada por empresa falhou: falha fechada, ninguém processado. */
  leituraDaEmpresaFalhou: false,
  /** How the company writes money; null means that its row cannot be read. */
  empresa: { moeda: "BRL", idioma: "pt-BR" } as { moeda: string; idioma: string } | null,
  /** The team's warnings: what is inserted stays, and an update reaches the rows its filters name. */
  avisos: [] as Record<string, unknown>[],
  avisosForaDoAr: false,
}));

function warnings() {
  const filters: [string, unknown][] = [];
  let change: Record<string, unknown> = {};
  const step = {
    insert: async (row: Record<string, unknown>) => {
      if (estado.avisosForaDoAr) return { data: null, error: { message: "connection refused" } };
      estado.escritas.push({ tabela: "agent_inbox_items", tipo: "insert", valor: row });
      estado.avisos.push({ ...row });
      return { data: null, error: null };
    },
    update: (row: Record<string, unknown>) => {
      change = row;
      return step;
    },
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return step;
    },
    select: () => step,
    then: (resolve: (v: unknown) => unknown) => {
      if (estado.avisosForaDoAr) return Promise.resolve({ data: null, error: { message: "connection refused" } }).then(resolve);
      estado.escritas.push({ tabela: "agent_inbox_items", tipo: "update", valor: change });
      const reached = estado.avisos.filter((row) => filters.every(([column, value]) => row[column] === value));
      for (const row of reached) Object.assign(row, change);
      return Promise.resolve({ data: reached.map(() => ({ id: "aviso" })), error: null }).then(resolve);
    },
  };
  return step;
}

function cadeia(tabela: string) {
  const passo: Record<string, unknown> = {};
  let depois: string | undefined;
  const registrar = (tipo: string) => (valor?: unknown) => {
    if (tipo === "insert" || tipo === "update" || tipo === "delete" || tipo === "upsert") {
      estado.escritas.push({ tabela, tipo, valor });
    }
    if (tabela === "catalog_feed_sources" && tipo === "select") estado.ordem.push("leitura:fontes");
    return passo;
  };
  for (const verbo of ["select", "insert", "update", "delete", "upsert", "order", "in", "is", "not", "neq", "limit"]) {
    passo[verbo] = registrar(verbo);
  }
  passo.eq = () => passo;
  passo.gt = (_coluna: string, valor: string) => {
    depois = valor;
    return passo;
  };
  passo.single = async () => ({ data: null, error: null });
  passo.maybeSingle = async () => ({ data: null, error: null });
  passo.then = (resolve: (v: unknown) => unknown) => {
    if (tabela === "catalog_feed_sources") return Promise.resolve({ data: estado.fontes, error: null }).then(resolve);
    // A régua da organização operante lê `organizations` numa rodada com fonte:
    // nenhuma org parada neste duplo, e a lista vazia é o que ela devolve.
    if (tabela === "organizations") return Promise.resolve({ data: [], error: null }).then(resolve);
    const produtos = estado.produtos as { id: string }[];
    const pagina = produtos.filter((p) => !depois || p.id > depois)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, 1000);
    return Promise.resolve({ data: pagina, error: null }).then(resolve);
  };
  return passo;
}

const clienteFalso = { from: (tabela: string) => (tabela === "agent_inbox_items" ? warnings() : cadeia(tabela)) };

// The doubles here have no module tables; an unreadable switch is pinned elsewhere (OUT-05).
vi.mock("@/lib/instalacao/porta-de-modulo", () => import("@/tests/helpers/module-door-readable"));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({
  escritaDaOrganizacao: vi.fn(async (_db: unknown, orgId: string) => {
    if (estado.empresa === null) throw new Error("organization_currency_unreadable");
    return orgId === ORG_ID ? estado.empresa : { moeda: "BRL", idioma: "pt-BR" };
  }),
}));
vi.mock("@/lib/catalogo/feed-remoto", () => ({ buscarFeedDaUrl: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({
  // O TERCEIRO argumento é o que este arquivo passou a cobrar (#4871): sem ele,
  // a decisão é da instalação e a empresa que desligou continua sendo atendida.
  moduloLigado: vi.fn(
    async (_db: unknown, modulo: string, organizacaoId?: string | null) =>
      modulo === "catalogo_por_feed" &&
      estado.moduloLigado &&
      !(organizacaoId && estado.leituraDaEmpresaFalhou) &&
      !(organizacaoId && estado.empresasDesligadas.includes(organizacaoId)),
  ),
}));

/**
 * O portão REAL é substituído por um que REGISTRA a ordem — é o único jeito de
 * provar "antes de qualquer leitura": o portão de verdade consulta o pool `pg`,
 * não o PostgREST, e a ordem entre os dois não apareceria no cliente falso.
 */
vi.mock("@/lib/cron/piso-ocioso", async (importOriginal) => {
  const original = await importOriginal<typeof PisoOcioso>();
  return {
    ...original,
    recursoOcioso: vi.fn(async () => {
      estado.ordem.push("portao");
      return estado.portaoOcioso;
    }),
  };
});

import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";

const pedido = () => new NextRequest("http://localhost/api/v1/cron/catalog-feed-sync", { method: "GET" });
const dadosDe = async (res: Response) => ((await res.json()) as { data: Record<string, unknown> }).data;

beforeEach(() => {
  vi.clearAllMocks();
  estado.ordem = [];
  estado.escritas = [];
  estado.fontes = [];
  estado.produtos = [];
  estado.portaoOcioso = true;
  estado.moduloLigado = true;
  estado.empresasDesligadas = [];
  estado.leituraDaEmpresaFalhou = false;
  estado.empresa = { moeda: "BRL", idioma: "pt-BR" };
  estado.avisos = [];
  estado.avisosForaDoAr = false;
  PisoOcioso.esquecerRetrato();
});

afterEach(() => PisoOcioso.esquecerRetrato());

describe("GET /api/v1/cron/catalog-feed-sync — o portão", () => {
  it("recurso ocioso: sai cedo e NÃO faz leitura nenhuma no banco", async () => {
    estado.fontes = [];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());
    const dados = await dadosDe(res);

    expect(res.status).toBe(200);
    expect(dados.pulado).toBe("recurso_ocioso");
    // Zero ida ao banco — nem para descobrir que não há fonte.
    expect(estado.ordem).toEqual(["portao"]);
    expect(estado.escritas).toEqual([]);
  });

  it("recurso em uso: a primeira coisa que acontece é o portão, e a rodada RODA", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());
    const dados = await dadosDe(res);

    expect(res.status).toBe(200);
    expect(dados.pulado).toBeUndefined();
    expect(estado.ordem[0]).toBe("portao");
    expect(estado.ordem).toContain("leitura:fontes");
  });
});

describe("GET /api/v1/cron/catalog-feed-sync — a rodada", () => {
  it("updates an existing feed product beyond the PostgREST row cap", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [{
      id: "fonte",
      organization_id: ORG_ID,
      url: "https://revenda.example/feed.json",
      formato: "json",
      mapeamento: {},
    }];
    const produtos = Array.from({ length: 1001 }, (_, i) => ({
      id: `p-${String(i).padStart(4, "0")}`,
      id_externo: `SKU-${i}`,
      nome: "Carregador",
      descricao: null,
      preco_cents: 1000,
      fotos: null,
      quantidade: 1,
      ativo: true,
    }));
    estado.produtos = produtos;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify(produtos.map((p, i) => ({
        id: p.id_externo,
        nome: p.nome,
        preco: i === 1000 ? 12 : 10,
      }))),
    });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());

    expect(res.status).toBe(200);
    expect(await dadosDe(res)).toMatchObject({
      fontes: [{ criados: 0, atualizados: 1, desativados: 0, inalterados: 1000 }],
    });
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([
      { tabela: "catalog_products", tipo: "update", valor: { preco_cents: 1200 } },
    ]);
  });

  it("sincroniza a fonte ativa: cria, atualiza e desativa sem apagar", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      {
        organization_id: ORG_ID,
        url: "https://revenda.example/feed.json",
        formato: "json",
        mapeamento: {},
      },
    ];
    estado.produtos = [
      {
        id: "p-1",
        id_externo: "SKU-1",
        nome: "Fone",
        descricao: null,
        preco_cents: 100_000,
        fotos: null,
        quantidade: 0,
        ativo: true,
      },
      {
        id: "p-9",
        id_externo: "SKU-9",
        nome: "Sumiu",
        descricao: null,
        preco_cents: 5_000,
        fotos: null,
        quantidade: 0,
        ativo: true,
      },
    ];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([
        { id: "SKU-1", nome: "Fone", preco: "1.200,00" },
        { id: "SKU-2", nome: "Carregador", preco: 89.9 },
      ]),
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const res = await GET(pedido());
    const dados = (await dadosDe(res)) as { fontes: { criados: number; atualizados: number; desativados: number }[] };

    expect(dados.fontes[0]).toMatchObject({ criados: 1, atualizados: 1, desativados: 1 });
    expect(estado.escritas.filter((e) => e.tipo === "delete")).toEqual([]);
    expect(estado.escritas.some((e) => e.tipo === "update" && (e.valor as { ativo?: boolean }).ativo === false)).toBe(true);
  });

  it("fonte XML (Google Merchant) é lida como XML na rodada automática, não como JSON", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      { organization_id: ORG_ID, url: "https://revenda.example/feed.xml", formato: "xml", mapeamento: {} },
    ];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: `<?xml version="1.0"?><rss xmlns:g="http://base.google.com/ns/1.0"><channel>
        <item><g:id>SKU-1</g:id><g:title>Fone</g:title><g:price>149.90 BRL</g:price></item>
        <item><g:id>SKU-2</g:id><g:title>Carregador</g:title><g:price>89,90</g:price></item>
      </channel></rss>`,
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const dados = (await dadosDe(await GET(pedido()))) as { fontes: Record<string, unknown>[] };

    expect(dados.fontes[0]).toMatchObject({ criados: 2, erros: 0 });
    expect(dados.fontes[0]).not.toHaveProperty("falhou");
  });

  it.each([
    {
      formato: "xml",
      texto: `<rss xmlns:g="http://base.google.com/ns/1.0"><channel>
        <item><g:id>SKU-1</g:id><g:title>Product 1</g:title><g:price>10.00 BRL</g:price></item>
        <item><g:id>SKU-2`,
    },
    {
      formato: "csv",
      texto: 'id;nome;preco;descricao\nSKU-1;Product 1;10.00;"Box\nSKU-2;Product 2;19.90;Cable',
    },
  ])("keeps both products active when the $formato feed is incomplete", async ({ formato, texto }) => {
    estado.portaoOcioso = false;
    estado.fontes = [{
      id: "fonte",
      organization_id: ORG_ID,
      url: `https://revenda.example/feed.${formato}`,
      formato,
      mapeamento: {},
      falhas_seguidas: 0,
    }];
    estado.produtos = [1, 2].map((i) => ({
      id: `p-${i}`,
      id_externo: `SKU-${i}`,
      nome: `Product ${i}`,
      descricao: null,
      preco_cents: 1000,
      fotos: null,
      quantidade: null,
      ativo: true,
    }));
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const dados = await dadosDe(await GET(pedido()));

    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    expect(dados).toMatchObject({ fontes: [{ desativados: 0, falhou: expect.any(String) }] });
    expect(estado.escritas).toContainEqual({
      tabela: "catalog_feed_sources",
      tipo: "update",
      valor: expect.objectContaining({ falhas_seguidas: 1, ultimo_erro: expect.any(String) }),
    });
  });

  const PRECOS = JSON.stringify([
    { id: "A", nome: "Queijo", preco: "1,300" },
    { id: "B", nome: "Azeite", preco: "1.300" },
    { id: "C", nome: "Pao", preco: 45.375 },
  ]);

  it.each([
    [{ moeda: "BRL", idioma: "pt-BR" }, { B: 130000, C: 4538 }],
    [{ moeda: "EUR", idioma: "pt-PT" }, { B: 130000, C: 4538 }],
    [{ moeda: "USD", idioma: "en" }, { A: 130000, C: 4538 }],
    [{ moeda: "USD", idioma: "es" }, { B: 130000, C: 4538 }],
    [{ moeda: "BRL", idioma: "en" }, { B: 130000, C: 4538 }],
  ])("the price is read the way the company writes it: %o (J1)", async (empresa, saved) => {
    estado.portaoOcioso = false;
    estado.empresa = empresa;
    estado.fontes = [{ organization_id: ORG_ID, url: "https://loja.example/feed.json", formato: "json", mapeamento: {} }];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: PRECOS });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const dados = await dadosDe(await GET(pedido()));

    const criados = estado.escritas.filter((e) => e.tabela === "catalog_products" && e.tipo === "insert");
    expect(Object.fromEntries(criados.map((e) => {
      const linha = e.valor as { id_externo: string; preco_cents: number };
      return [linha.id_externo, linha.preco_cents];
    }))).toEqual(saved);
    expect(dados).toMatchObject({ fontes: [{ criados: 2, erros: 1 }] });
  });

  it("without the company's row the round fails: nothing is guessed, nothing is saved (J1)", async () => {
    estado.portaoOcioso = false;
    estado.empresa = null;
    estado.fontes = [{ organization_id: ORG_ID, url: "https://loja.example/feed.json", formato: "json", mapeamento: {} }];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: PRECOS });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const dados = await dadosDe(await GET(pedido()));

    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    expect(dados).toMatchObject({ fontes: [{ falhou: expect.any(String) }] });
  });

  it("fonte com defeito não desfaz as outras", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      { organization_id: ORG_ID, url: "https://ruim.example/feed.json", formato: "json", mapeamento: {} },
      { organization_id: "33333333-3333-4333-8333-333333333333", url: "https://boa.example/feed.json", formato: "json", mapeamento: {} },
    ];
    vi.mocked(buscarFeedDaUrl).mockImplementation(async (url: string) => {
      if (url.includes("ruim")) return { ok: false, motivo: "a origem respondeu 500" };
      return { ok: true, texto: JSON.stringify([{ id: "SKU-2", nome: "Carregador", preco: 89.9 }]) };
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const res = await GET(pedido());
    const dados = (await dadosDe(res)) as { fontes: { falhou?: string; criados: number }[] };

    expect(dados.fontes).toHaveLength(2);
    expect(dados.fontes[0]!.falhou).toContain("500");
    expect(dados.fontes[1]).toMatchObject({ criados: 1 });
  });
});

/**
 * O MÓDULO DESLIGADO, no ponto de execução (doc 322, A).
 *
 * O caso que importa não é "instalação sem fonte" (o portão já cobre): é a
 * empresa que CADASTROU o feed e depois o dono do servidor desligou o módulo. A
 * fonte continua `ativo = true` na tabela, o portão do piso ocioso diz "em uso",
 * e a única coisa entre a batida e a internet é a chave conferida dentro de
 * `sincronizarFontes`. Por isso o teste chama a FUNÇÃO, e não só a rota.
 */
describe("catalog-feed-sync — módulo `catalogo_por_feed` desligado", () => {
  const fonteCadastrada = {
    id: "f-1",
    organization_id: ORG_ID,
    url: "https://revenda.example/feed.json",
    formato: "json",
    mapeamento: {},
    falhas_seguidas: 0,
  };

  it("sincronizarFontes NÃO lê fonte, NÃO busca URL e NÃO escreve — mesmo com fonte ativa cadastrada", async () => {
    estado.moduloLigado = false;
    estado.fontes = [fonteCadastrada];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: "[]" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toBeNull();
    expect(estado.ordem).not.toContain("leitura:fontes");
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("pela rota: responde `modulo_desligado` e nada sai para a internet", async () => {
    estado.moduloLigado = false;
    estado.portaoOcioso = false;
    estado.fontes = [fonteCadastrada];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());

    expect(res.status).toBe(200);
    expect((await dadosDe(res)).pulado).toBe("modulo_desligado");
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("controle positivo: LIGADO, a mesma fonte é lida e o feed é buscado", async () => {
    estado.fontes = [fonteCadastrada];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]) });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toHaveLength(1);
    expect(estado.ordem).toContain("leitura:fontes");
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith(fonteCadastrada.url);
  });
});

describe("catalog-feed-sync — falha repetida não fica muda", () => {
  const fonte = (falhas: number) => ({
    id: "f-1",
    organization_id: ORG_ID,
    url: "https://ruim.example/feed.json",
    formato: "json",
    mapeamento: {},
    falhas_seguidas: falhas,
  });

  it("a falha fica na fonte, com a conta e o motivo — e não abre aviso antes do limite", async () => {
    estado.fontes = [fonte(0)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 1, ultimo_erro: "a origem respondeu 500" });
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
  });

  it("a 3ª falha seguida abre UM aviso na Central, da organização da fonte", async () => {
    estado.fontes = [fonte(2)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes, LIMITE_DE_FALHAS } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    expect(LIMITE_DE_FALHAS).toBe(3);

    await sincronizarFontes(clienteFalso as never);

    const avisos = estado.escritas.filter((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.valor).toMatchObject({ organization_id: ORG_ID, kind: "other", ref_kind: "catalog_feed_source", ref_id: "f-1" });
  });

  it("a 4ª falha não abre outro aviso (um por sequência, não um por batida)", async () => {
    estado.fontes = [fonte(3)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert")).toBe(false);
  });

  it("a primeira leitura que dá certo zera a conta e resolve o aviso", async () => {
    estado.fontes = [{ ...fonte(4), url: "https://boa.example/feed.json" }];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]) });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });
    const resolvido = estado.escritas.find((e) => e.tabela === "agent_inbox_items" && e.tipo === "update");
    expect(resolvido?.valor).toMatchObject({ status: "resolved" });
  });
});

describe("catalog-feed-sync — a refused price reaches whoever runs the company (K1)", () => {
  const CAR = {
    id: "p-1", id_externo: "SKU-1", nome: "Carro", descricao: null, preco_cents: 9_500_000, fotos: null, quantidade: 0, ativo: true,
  };
  const source: Record<string, unknown> = {};

  /** One round over the same source: what it writes on the source is what the next one reads. */
  async function round(prices: Record<string, unknown>) {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify(Object.entries(prices).map(([id, preco]) => ({ id, nome: id === "SKU-1" ? "Carro" : id, preco }))),
    });
    estado.escritas = [];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const [result] = (await sincronizarFontes(clienteFalso as never))!;
    const written = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    Object.assign(source, written?.valor);
    return {
      result: result!,
      products: estado.escritas.filter((e) => e.tabela === "catalog_products").map((e) => (e.valor as { preco_cents?: number }).preco_cents),
    };
  }
  const open = () => estado.avisos.filter((a) => a.status === "open");

  beforeEach(() => {
    for (const key of Object.keys(source)) delete source[key];
    Object.assign(source, {
      id: "f-1", organization_id: ORG_ID, url: "https://loja.example/feed.json", formato: "json", mapeamento: {}, falhas_seguidas: 0,
    });
    estado.fontes = [source];
    estado.produtos = [CAR];
  });

  it("reais in a company left in English: the new price and the new product go in, with no warning", async () => {
    estado.empresa = { moeda: "BRL", idioma: "en" };
    const { products, result } = await round({ "SKU-1": "R$ 89.900", "SKU-2": "1.300" });
    expect(products.sort()).toEqual([130_000, 8_990_000]);
    expect(result).toMatchObject({ criados: 1, atualizados: 1, erros: 0 });
    expect(estado.avisos).toEqual([]);
  });

  it.each([
    [{ moeda: "BRL", idioma: "en" }, "1,300", "Prices in the feed that could not be read"],
    [{ moeda: "EUR", idioma: "pt-PT" }, "R$ 89.900", "Preços do feed que não deu para ler"],
    [{ moeda: "USD", idioma: "es" }, "R$ 89.900", "Precios del feed que no se pudieron leer"],
  ])("%o, %s: the old price stays, and one warning says which item and why", async (empresa, price, title) => {
    estado.empresa = empresa;
    const { products } = await round({ "SKU-1": price });
    expect(products).toEqual([]);
    await round({ "SKU-1": price });
    expect(estado.avisos).toHaveLength(1);
    expect(open()[0]).toMatchObject({
      organization_id: ORG_ID, kind: "other", severity: "warn", ref_kind: "catalog_feed_price", ref_id: "f-1", title,
      body: expect.stringContaining(`SKU-1 ("${price}")`),
    });
    // The other warning, "the feed is not syncing", is about something else.
    expect(source).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });

    await round({ "SKU-1": "95000" });
    expect(open()).toEqual([]);
  });

  it("the open warning follows the list, and names five items at most", async () => {
    await round({ "SKU-1": "1,300" });
    await round(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`N-${i}`, "1,300"])));
    expect(open()).toHaveLength(1);
    expect(open()[0]!.body).toContain("7");
    expect(String(open()[0]!.body).match(/N-\d/g)).toHaveLength(5);
  });

  it("closed by a person, it comes back only when more prices are refused", async () => {
    await round({ "SKU-1": "1,300" });
    estado.avisos[0]!.status = "resolved";
    await round({ "SKU-1": "1,300" });
    expect(open()).toEqual([]);
    await round({ "SKU-1": "1,300", "SKU-2": "2,400" });
    expect(open()).toHaveLength(1);
  });

  it("a warning that could not be written or closed is tried again in the next round, and the prices went in", async () => {
    estado.avisosForaDoAr = true;
    const { products } = await round({ "SKU-1": "1,300", "SKU-2": "1.300" });
    expect(products).toEqual([130_000]);
    expect(source).toMatchObject({ falhas_seguidas: 0 });
    estado.avisosForaDoAr = false;
    await round({ "SKU-1": "1,300" });
    expect(open()).toHaveLength(1);

    estado.avisosForaDoAr = true;
    await round({ "SKU-1": "95000" });
    estado.avisosForaDoAr = false;
    await round({ "SKU-1": "95000" });
    expect(open()).toEqual([]);
  });

  it("touches only its own warning: not another company's, not the one about the feed being down", async () => {
    const others = [
      { organization_id: "33333333-3333-4333-8333-333333333333", ref_kind: "catalog_feed_price", ref_id: "f-1", status: "open", body: "x" },
      { organization_id: ORG_ID, ref_kind: "catalog_feed_source", ref_id: "f-1", status: "open", body: "x" },
      { organization_id: ORG_ID, ref_kind: "catalog_feed_price", ref_id: "f-2", status: "open", body: "x" },
    ];
    estado.avisos = others.map((row) => ({ ...row }));
    await round({ "SKU-1": "1,300" });
    await round({ "SKU-1": "95000" });
    expect(estado.avisos.slice(0, 3)).toEqual(others);
    expect(estado.avisos).toHaveLength(4);
  });

  it("a round that fails in between does not forget what the team was told", async () => {
    await round({ "SKU-1": "1,300" });
    estado.avisos[0]!.status = "resolved";
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    estado.escritas = [];
    await sincronizarFontes(clienteFalso as never);
    Object.assign(source, estado.escritas.find((e) => e.tabela === "catalog_feed_sources")?.valor);
    expect(source).toMatchObject({ falhas_seguidas: 1 });
    await round({ "SKU-1": "1,300" });
    expect(open()).toEqual([]);
  });
});

describe("catalog-feed-sync — o teto proporcional é FALHA da rodada", () => {
  it("feed que tiraria mais da metade de linha: nada é escrito no catálogo, e a falha conta para o aviso", async () => {
    estado.fontes = [
      { id: "f-1", organization_id: ORG_ID, url: "https://revenda.example/feed.json", formato: "json", mapeamento: {}, falhas_seguidas: 2 },
    ];
    estado.produtos = Array.from({ length: 12 }, (_, i) => ({
      id: `p-${i}`,
      id_externo: `SKU-${i}`,
      nome: `Item ${i}`,
      descricao: null,
      preco_cents: 100_000,
      fotos: null,
      quantidade: 0,
      ativo: true,
    }));
    // Só 2 dos 12 continuam no feed: 10 sairiam de linha.
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([
        { id: "SKU-0", nome: "Item 0", preco: "1.000,00" },
        { id: "SKU-1", nome: "Item 1", preco: "1.000,00" },
      ]),
    });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const [resultado] = (await sincronizarFontes(clienteFalso as never))!;

    expect(resultado!.falhou).toContain("10 de 12");
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 3 });
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert")).toBe(true);
  });
});

/**
 * A EMPRESA na ponta (#4871) — a rodada INTEIRA, com as duas empresas juntas.
 *
 * O defeito medido na main: `sincronizarFontes` perguntava a chave UMA vez, sem
 * `organizationId`, então a linha `desligado` de `organization_modules` era
 * ignorada — o feed da empresa que desligou continuava sendo buscado e o preço
 * dela reescrito, a cada 2 h. Aqui as duas empresas estão na MESMA batida de
 * propósito: pular a desligada não pode custar a rodada da ligada.
 */
describe("catalog-feed-sync — a empresa que desligou o módulo (#4871)", () => {
  const LIGADA = "44444444-4444-4444-8444-444444444444";
  const DESLIGADA = "55555555-5555-4555-8555-555555555555";
  const fonteDe = (id: string, organization_id: string, url: string) => ({
    id,
    organization_id,
    url,
    formato: "json" as const,
    mapeamento: {},
    falhas_seguidas: 0,
  });

  beforeEach(() => {
    estado.portaoOcioso = false;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]),
    });
  });

  it("instalação ligada + empresa desligada: a desligada NÃO tem o feed buscado, e a ligada roda na MESMA execução", async () => {
    estado.fontes = [
      fonteDe("f-desligada", DESLIGADA, "https://desligada.example/feed.json"),
      fonteDe("f-ligada", LIGADA, "https://ligada.example/feed.json"),
    ];
    estado.empresasDesligadas = [DESLIGADA];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    // A desligada: nada sai para a internet, nada é escrito, e o motivo é a chave.
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalledWith("https://desligada.example/feed.json");
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith("https://ligada.example/feed.json");
    expect(resultado[0]).toMatchObject({ organization_id: DESLIGADA, falhou: "modulo_desligado_na_empresa" });
    expect(estado.escritas.some((e) => (e.valor as { organization_id?: string }).organization_id === DESLIGADA)).toBe(false);
    // A ligada, na MESMA rodada: o produto nasce com o tenant explícito.
    expect(resultado[1]).toMatchObject({ organization_id: LIGADA, criados: 1 });
    const criado = estado.escritas.find((e) => e.tabela === "catalog_products" && e.tipo === "insert");
    expect(criado?.valor).toMatchObject({ organization_id: LIGADA, id_externo: "SKU-1" });
  });

  it("sem linha da empresa: herda a instalação e o feed dela é buscado", async () => {
    estado.fontes = [fonteDe("f-herda", LIGADA, "https://herda.example/feed.json")];
    estado.empresasDesligadas = [];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    expect(resultado[0]).toMatchObject({ organization_id: LIGADA, criados: 1 });
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith("https://herda.example/feed.json");
  });

  it("leitura da camada por empresa falhou: NINGUÉM é processado (não assume ligado)", async () => {
    estado.fontes = [
      fonteDe("f-herda", LIGADA, "https://herda.example/feed.json"),
      fonteDe("f-outra", DESLIGADA, "https://outra.example/feed.json"),
    ];
    estado.leituraDaEmpresaFalhou = true;
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
    expect(resultado.map((f) => f.falhou)).toEqual(["modulo_desligado_na_empresa", "modulo_desligado_na_empresa"]);
  });

  it("instalação desligada: nem a empresa ligada roda — a instalação é teto", async () => {
    estado.moduloLigado = false;
    estado.fontes = [fonteDe("f-ligada", LIGADA, "https://ligada.example/feed.json")];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toBeNull();
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });
});

