/**
 * Receitas de banco externo — rotas. O que a prova precisa mostrar:
 *   - a leitura (GET) e a gravação (PUT) filtram pela organização DO CONTEXTO;
 *   - conexão de outra organização é 404;
 *   - módulo desligado e papel abaixo do mínimo são barrados antes de qualquer leitura;
 *   - o audit grava só CONTAGENS (número de instâncias, quantas ativas), nunca os
 *     parâmetros de fixos (prefixo, rótulo, descrição — podem conter dado do cliente).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  admin: vi.fn(),
  modulo: vi.fn(),
  rate: vi.fn(),
  receitas: vi.fn(),
  receitaDe: vi.fn(),
  validarFixos: vi.fn(),
  moduloDesligado: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: deps.admin,
}));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: deps.modulo,
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: deps.rate,
}));
vi.mock("@/lib/external-db/receitas/instancias", async (importOriginal) => {
  const actual = await importOriginal() as typeof import("@/lib/external-db/receitas/instancias");
  return {
    lerReceitasDoBanco: deps.receitas,
    validarFixosDaReceita: deps.validarFixos,
    atualizarReceitasSchema: actual.atualizarReceitasSchema,
    // A classe vai DE VERDADE: a rota faz `err instanceof ErroDeFixosInvalidos`
    // para saber se os motivos são por campo. Sem ela no mock, o `instanceof`
    // estoura dentro do `catch` e a rota devolve 500 em vez de 422.
    ErroDeFixosInvalidos: actual.ErroDeFixosInvalidos,
  };
});
vi.mock("@/lib/external-db/receitas/registro", async (importOriginal) => {
  const actual = await importOriginal() as typeof import("@/lib/external-db/receitas/registro");
  return {
    ...actual,
    receitaDe: deps.receitaDe,
  };
});
vi.mock("../../../_falha", () => ({
  seModuloDesligado: deps.moduloDesligado,
}));

import { GET, PUT } from "./route";
import { ErroDeFixosInvalidos } from "@/lib/external-db/receitas/instancias";
import type { receitaDe } from "@/lib/external-db/receitas/registro";
import type * as Instancias from "@/lib/external-db/receitas/instancias";
import type * as Registro from "@/lib/external-db/receitas/registro";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

const INSTANCIA = {
  id: "33333333-3333-4333-8333-333333333333",
  receita: "woocommerce-produtos",
  rotulo: "Produtos da loja",
  descricao: "Produtos publicados do WooCommerce",
  fixos: { prefixo: "wp_" },
  ativa: true,
};

function banco(resposta: { data: unknown; error?: unknown }) {
  const visto: { payload?: Record<string, unknown>; select?: string; eq: Array<[string, unknown]> } = {
    eq: [],
  };
  const cadeia: Record<string, unknown> = {};
  cadeia.update = (payload: Record<string, unknown>) => ((visto.payload = payload), cadeia);
  cadeia.select = (cols: string) => ((visto.select = cols), cadeia);
  cadeia.eq = (c: string, v: unknown) => (visto.eq.push([c, v]), cadeia);
  cadeia.maybeSingle = async () => ({ data: resposta.data, error: resposta.error ?? null });
  return { visto, client: { from: () => cadeia } };
}

const VERSAO = "2026-01-01T00:00:00.000001+00:00";

function put(corpo: unknown) {
  return new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}/recipes`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updated_at: VERSAO, ...(corpo as object) }),
  });
}
const ctx = { params: Promise.resolve({ id: ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  deps.modulo.mockResolvedValue(true);
  deps.moduloDesligado.mockResolvedValue(null);
  deps.support.mockResolvedValue(null);
  deps.rate.mockResolvedValue({ allowed: true });
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "u-1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
  deps.receitas.mockReturnValue({ ok: true, instancias: [INSTANCIA] });
  deps.receitaDe.mockReturnValue({
    id: "woocommerce-produtos",
    motores: ["mysql"],
  } as unknown as ReturnType<typeof receitaDe>);
  deps.validarFixos.mockImplementation(() => undefined);
});

describe("GET /connections/:id/recipes", () => {
  it("lê com o organization_id da sessão e devolve as receitas", async () => {
    const { visto, client } = banco({ data: { receitas: [INSTANCIA] } });
    deps.admin.mockReturnValue(client);
    deps.role.mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt-BR" },
      org: { orgId: ORG, role: "viewer" },
    });

    const res = await GET(new NextRequest("http://localhost/x"), ctx);

    expect(res.status).toBe(200);
    expect(visto.eq[0]).toEqual(["organization_id", ORG]);
    expect(visto.eq[1]).toEqual(["id", ID]);
    const corpo = (await res.json()) as { data: { receitas: unknown[] } };
    expect(corpo.data.receitas).toEqual([INSTANCIA]);
  });

  it("conexão de OUTRA organização: 404 e sem receitas", async () => {
    const { client } = banco({ data: null });
    deps.admin.mockReturnValue(client);

    const res = await GET(new NextRequest("http://localhost/x"), ctx);

    expect(res.status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("módulo desligado: resposta do seModuloDesligado", async () => {
    deps.moduloDesligado.mockResolvedValue(new Response(null, { status: 404 }));

    const res = await GET(new NextRequest("http://localhost/x"), ctx);

    expect(res.status).toBe(404);
    expect(deps.admin).not.toHaveBeenCalled();
  });

  it("papel abaixo de viewer: 403", async () => {
    deps.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });

    const res = await GET(new NextRequest("http://localhost/x"), ctx);

    expect(res.status).toBe(403);
    expect(deps.admin).not.toHaveBeenCalled();
  });

  it("receitas inválidas no banco: receitas [] (falha fechada)", async () => {
    const { client } = banco({ data: { receitas: "lixo" } });
    deps.admin.mockReturnValue(client);
    deps.receitas.mockReturnValue({ ok: false });

    const res = await GET(new NextRequest("http://localhost/x"), ctx);

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { receitas: unknown[] } };
    expect(corpo.data.receitas).toEqual([]);
  });
});

describe("PUT /connections/:id/recipes", () => {
  it("sessão de suporte somente-leitura: recusa ANTES de qualquer leitura", async () => {
    deps.support.mockResolvedValue(new Response(null, { status: 403 }));
    const { visto, client } = banco({ data: { receitas: [] } });
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(403);
    expect(visto.select).toBeUndefined();
    expect(deps.role).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("não-admin: 403", async () => {
    deps.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(403);
    expect(deps.support).toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("corpo inválido (Zod): 422", async () => {
    const res = await PUT(put({ receitas: "lixo" }), ctx);

    expect(res.status).toBe(422);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("descrição de 301 caracteres: 422 com details.fieldErrors.descricao em português", async () => {
    const inst301 = { ...INSTANCIA, descricao: "a".repeat(301) };
    const res = await PUT(put({ receitas: [inst301] }), ctx);

    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { details: { fieldErrors: Record<string, string[]> } } };
    expect(corpo.error.details.fieldErrors.descricao?.[0]).toBe("pode ter no máximo 300 caracteres");
    expect(deps.audit).not.toHaveBeenCalled();
    expect(deps.admin.mock.calls).toHaveLength(0);
  });

  it("fixos inválidos (validarFixosDaReceita lança): 422 validation_failed", async () => {
    deps.validarFixos.mockImplementation(() => {
      throw new Error("fixos_invalidos:woocommerce-produtos: prefixo deve ser string");
    });

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(422);
    const texto = JSON.stringify(await res.json());
    expect(texto).toContain("validation_failed");
    expect(deps.audit).not.toHaveBeenCalled();
    expect(deps.admin.mock.calls).toHaveLength(0);
  });

  it("fixos inválidos: o 422 traz o CAMINHO do campo em details.fieldErrors", async () => {
    // O que `validarFixosDaReceita` lança hoje: o caminho inteiro ("esconder.
    // meta_key"), não o último pedaço. A tela usa o caminho para mostrar o
    // rótulo legível.
    deps.validarFixos.mockImplementation(() => {
      throw new ErroDeFixosInvalidos("wordpress-conteudo", {
        "esconder.meta_key": [
          "Use apenas letras, números, underscore e hífen no nome do campo.",
        ],
      });
    });

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(422);
    const corpo = (await res.json()) as {
      error: { details: { fieldErrors: Record<string, string[]> } };
    };
    expect(corpo.error.details.fieldErrors["esconder.meta_key"]?.[0]).toContain(
      "nome do campo",
    );
    expect(deps.audit).not.toHaveBeenCalled();
    expect(deps.admin.mock.calls).toHaveLength(0);
  });

  it("a organização vem da sessão (organization_id no corpo é ignorado)", async () => {
    const { visto, client } = banco({
      data: { receitas: [INSTANCIA], db_type: "mysql" },
    });
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(200);
    expect(visto.eq[0]).toEqual(["organization_id", ORG]);
    expect(visto.eq[1]).toEqual(["id", ID]);
  });

  it("conexão postgres com receita só-mysql: 422 receita_incompatível_com_o_motor", async () => {
    const { visto, client } = banco({ data: { receitas: [], db_type: "postgres" } });
    deps.admin.mockReturnValue(client);
    deps.role.mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt-BR" },
      org: { orgId: ORG, role: "admin" },
    });
    // conexão com db_type "postgres" (não mysql), receita só aceita mysql
    deps.receitaDe.mockReturnValue({
      id: "woocommerce-produtos",
      motores: ["mysql"],
    } as unknown as ReturnType<typeof receitaDe>);

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(422);
    const texto = JSON.stringify(await res.json());
    expect(texto).toContain("receita_incompativel_com_o_motor");
    expect(visto.payload).toBeUndefined();
  });

  it("sucesso: grava receitas e audita só CONTAGENS (nunca os parâmetros de fixos)", async () => {
    const { visto, client } = banco({
      data: { receitas: [INSTANCIA], db_type: "mysql" },
    });
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(200);
    expect(visto.payload).toEqual({ receitas: [INSTANCIA] });
    expect(deps.audit).toHaveBeenCalledOnce();
    const evento = deps.audit.mock.calls[0]![0] as {
      action: string;
      metadata: Record<string, unknown>;
    };
    expect(evento.action).toBe("external_db_recipes.updated");
    expect(evento.metadata).toEqual({ receitas: 1, ativas: 1, publicas: 0, marcadas: [], desmarcadas: [] } as Record<string, unknown>);
    const texto = JSON.stringify(evento);
    expect(texto).not.toContain("prefixo");
    expect(texto).not.toContain("Produtos da loja");
    expect(texto).not.toContain("Produtos publicados do WooCommerce");
  });
});

describe("PUT /connections/:id/recipes — destino do interesse (R5b)", () => {
  const PIPE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ETAPA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const COM_DESTINO = { ...INSTANCIA, destino_do_interesse: { pipeline_id: PIPE, stage_id: ETAPA } };

  /** Cliente por tabela: a conexão existe (mysql); funil e etapa respondem o que o caso mandar. */
  function clientePorTabela(funil: unknown, etapa: unknown) {
    const gravado: { payload?: { receitas?: unknown } } = {};
    const orgs: string[] = [];
    const client = {
      from: (tabela: string) => {
        let atualizou = false;
        const q: Record<string, unknown> = {};
        q.select = () => q;
        q.update = (payload: { receitas?: unknown }) => {
          gravado.payload = payload;
          atualizou = true;
          return q;
        };
        q.eq = (c: string, v: unknown) => {
          if (c === "organization_id") orgs.push(`${tabela}:${String(v)}`);
          return q;
        };
        q.maybeSingle = async () => {
          if (tabela === "crm_pipelines") return { data: funil, error: null };
          if (tabela === "crm_stages") return { data: etapa, error: null };
          return atualizou
            ? { data: { receitas: gravado.payload?.receitas }, error: null }
            : { data: { db_type: "mysql", receitas: [] }, error: null };
        };
        return q;
      },
    };
    return { client, gravado, orgs };
  }

  // Linha a reverter para o caso ficar vermelho: tirar a chamada `primeiroDestinoInvalido`
  // (ou o `if (destinoRuim !== null)`) da rota.
  it("funil ou etapa que não servem nesta organização: 422 e NADA é gravado", async () => {
    const { client, gravado } = clientePorTabela(null, null);
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [COM_DESTINO] }), ctx);

    expect(res.status).toBe(422);
    expect(gravado.payload).toBeUndefined();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("destino válido: grava a lista com o destino, conferido com a organização da SESSÃO", async () => {
    const { client, gravado, orgs } = clientePorTabela(
      { id: PIPE, name: "Imóveis" },
      { id: ETAPA, name: "Interesse" },
    );
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [COM_DESTINO] }), ctx);

    expect(res.status).toBe(200);
    expect(gravado.payload?.receitas).toEqual([COM_DESTINO]);
    expect(orgs).toEqual(expect.arrayContaining([`crm_pipelines:${ORG}`, `crm_stages:${ORG}`]));
  });

  it("instância sem destino continua gravando, sem consultar funil nem etapa", async () => {
    const { client, orgs } = clientePorTabela(null, null);
    deps.admin.mockReturnValue(client);

    const res = await PUT(put({ receitas: [INSTANCIA] }), ctx);

    expect(res.status).toBe(200);
    expect(orgs.filter((o) => o.startsWith("crm_"))).toEqual([]);
  });
});

describe("PUT /connections/:id/recipes: public mark", () => {
  const CAMPO = { chave: "preco", rotulo: "Price", meta_key: "p", tipo: "preco", filtro: "nenhum" };
  const FIXOS = { prefixo: "wp_", post_type: "imovel", campos: [CAMPO], categorias: [] };
  const GRAVADA = { ...INSTANCIA, receita: "wordpress-conteudo", fixos: FIXOS, publica: true };

  beforeEach(async () => {
    const real = await vi.importActual<typeof Instancias>("@/lib/external-db/receitas/instancias");
    const registro = await vi.importActual<typeof Registro>("@/lib/external-db/receitas/registro");
    deps.receitas.mockImplementation(real.lerReceitasDoBanco);
    deps.validarFixos.mockImplementation(real.validarFixosDaReceita);
    deps.receitaDe.mockImplementation(registro.receitaDe);
  });

  /** A store that keeps what is written and answers the next read with it. */
  async function gravar(antes: unknown[], pedido: unknown[]) {
    const linha = { db_type: "mysql", receitas: antes };
    const cadeia: Record<string, unknown> = {};
    cadeia.update = (payload: { receitas: unknown[] }) => ((linha.receitas = JSON.parse(JSON.stringify(payload.receitas))), cadeia);
    cadeia.select = () => cadeia;
    cadeia.eq = () => cadeia;
    cadeia.maybeSingle = async () => ({ data: { ...linha }, error: null });
    deps.admin.mockReturnValue({ from: () => cadeia });

    const res = await PUT(put({ receitas: pedido }), ctx);
    const corpo = (await res.json()) as { data?: { receitas: Array<{ publica?: boolean }> } };
    return { status: res.status, gravadas: linha.receitas as Array<{ publica?: boolean }>, corpo };
  }

  it("a new recipe is public only if the request says so", async () => {
    const sim = await gravar([], [GRAVADA]);
    expect(sim.gravadas[0]?.publica).toBe(true);
    expect(sim.corpo.data?.receitas[0]?.publica).toBe(true);
    const { publica: _publica, ...semMarca } = GRAVADA;
    expect((await gravar([], [semMarca])).gravadas[0]?.publica).toBeUndefined();
  });

  it.each([
    ["the content type", { fixos: { ...FIXOS, post_type: "post" } }],
    ["the columns", { fixos: { ...FIXOS, campos: [{ ...CAMPO, meta_key: "outra" }] } }],
    ["the filter", { fixos: { ...FIXOS, esconder: { meta_key: "s", valores: ["x"] } } }],
    ["the table", { fixos: { ...FIXOS, prefixo: "loja_" } }],
    ["the recipe", { receita: "woocommerce-produtos", fixos: { prefixo: "wp_" } }],
  ])("turns the mark off when %s changes, even if the request asks for it", async (_nome, mudanca) => {
    const r = await gravar([GRAVADA], [{ ...GRAVADA, ...mudanca, publica: true }]);
    expect(r.status).toBe(200);
    expect(r.gravadas[0]?.publica).toBe(false);
    expect(r.corpo.data?.receitas[0]?.publica).toBe(false);
  });

  it("refuses another recipe with the parameters of the previous one, and stores nothing", async () => {
    const r = await gravar([GRAVADA], [{ ...GRAVADA, receita: "woocommerce-produtos" }]);
    expect(r.status).toBe(422);
    expect(r.gravadas).toEqual([GRAVADA]);
  });

  it("keeps the mark when only label, description or active change", async () => {
    const reordenados = { categorias: [], campos: FIXOS.campos, post_type: "imovel", prefixo: "wp_" };
    const { publica: _publica, ...semMarca } = GRAVADA;
    const r = await gravar([GRAVADA], [{ ...semMarca, fixos: reordenados, rotulo: "Novo", descricao: "d", ativa: false }]);
    expect(r.gravadas[0]?.publica).toBe(true);
    expect(r.corpo.data?.receitas[0]?.publica).toBe(true);
  });

  it("the admin turns the mark off and on while the origin is unchanged", async () => {
    expect((await gravar([GRAVADA], [{ ...GRAVADA, publica: false }])).gravadas[0]?.publica).toBe(false);
    expect((await gravar([{ ...GRAVADA, publica: false }], [GRAVADA])).gravadas[0]?.publica).toBe(true);
  });

  it("the audit counts the public recipes as stored", async () => {
    await gravar([GRAVADA], [{ ...GRAVADA, fixos: { ...FIXOS, prefixo: "x_" } }]);
    const evento = deps.audit.mock.calls[0]![0] as { metadata: Record<string, unknown> };
    expect(evento.metadata).toEqual({
      receitas: 1,
      ativas: 1,
      publicas: 0,
      marcadas: [],
      desmarcadas: [{ id: GRAVADA.id, receita: GRAVADA.receita, rotulo: GRAVADA.rotulo }],
    });
  });

  it("the audit names the recipes marked and unmarked, never their parameters", async () => {
    const outra = { ...GRAVADA, id: "44444444-4444-4444-8444-444444444444", rotulo: "Outra" };
    await gravar([outra], [GRAVADA]);
    const evento = deps.audit.mock.calls[0]![0] as { actorUserId: string; metadata: Record<string, unknown> };
    expect(evento.actorUserId).toBeTruthy();
    expect(evento.metadata).toMatchObject({
      marcadas: [{ id: GRAVADA.id, receita: GRAVADA.receita, rotulo: GRAVADA.rotulo }],
      desmarcadas: [{ id: outra.id, receita: outra.receita, rotulo: "Outra" }],
    });
    expect(JSON.stringify(evento)).not.toMatch(/imovel|preco|wp_/);
  });

  it("a non-admin gets 403 and nothing is stored", async () => {
    deps.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const { visto, client } = banco({ data: null });
    deps.admin.mockReturnValue(client);

    expect((await PUT(put({ receitas: [GRAVADA] }), ctx)).status).toBe(403);
    expect(visto.payload).toBeUndefined();
  });

  it("a non-boolean mark is 422 and nothing is stored", async () => {
    const r = await gravar([], [{ ...GRAVADA, publica: "true" }]);
    expect(r.status).toBe(422);
    expect(r.gravadas).toEqual([]);
  });
});
