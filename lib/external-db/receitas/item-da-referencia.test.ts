// O ITEM DA REFERÊNCIA EXISTE? (Spec 25, R5 — prova de 10/11/2026: o agente
// inventou o código do item em 2 de 2 turnos reais e o negócio nasceu assim).
//
// O que cada caso guarda, e a linha que o deixa vermelho se for revertida:
//  1. Linha achada → ok; nenhuma linha → item_inexistente
//     → trocar o `if (resultado.linhas.length > 0)` por `return { ok: true }`.
//  2. A consulta é presa no id do item, nas três receitas, com o `?` na posição do
//     valor → tirar o `idDoItem` de qualquer `montar`.
//  3. A busca das conexões é da ORGANIZAÇÃO de quem chama e só das ativas
//     → tirar `.eq("organization_id", ...)` ou `.eq("enabled", true)`.
//  4. Instância desligada ou de outra receita não é consultada
//     → tirar o filtro `i.ativa && i.receita === receitaId`.
//  5. Banco fora (acesso negado ou consulta que lança) → indisponivel, nunca
//     "não existe" → tirar o `if (tentou && !consultou)`.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ abrirAcesso: vi.fn(), executarReceita: vi.fn() }));
vi.mock("@/lib/external-db/acesso", () => ({ abrirAcesso: mocks.abrirAcesso }));

import { completarDestinoDoNegocio } from "./destino-pela-referencia";
import { conferirItemDaReferencia } from "./item-da-referencia";
import { receitaDe } from "./registro";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONEXAO = "11111111-1111-4111-8111-111111111111";

const instancia = (extra: Record<string, unknown> = {}) => ({
  id: "22222222-2222-4222-8222-222222222222",
  receita: "wordpress-conteudo",
  rotulo: "Imóveis",
  descricao: "",
  fixos: { prefixo: "wp_", post_type: "imovel", campos: [], categorias: [] },
  ativa: true,
  ...extra,
});

/** Returns only the selected columns. */
function supabaseCom(receitas: unknown[], erro = false, outras: Record<string, unknown>[] = []) {
  const filtros: [string, unknown][] = [];
  let colunas: string[] = [];
  const pedidas = (linha: Record<string, unknown>) => Object.fromEntries(colunas.map((c) => [c, linha[c]]));
  const q: Record<string, unknown> = {
    select: (lista: string) => {
      colunas = lista.split(",").map((c) => c.trim());
      return q;
    },
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    then: (resolve: (v: unknown) => unknown) =>
      resolve(
        erro
          ? { data: null, error: { message: "boom" } }
          : {
              data: [{ id: CONEXAO, db_type: "mysql", receitas, updated_at: "v1" }, ...outras].map(pedidas),
              error: null,
            },
      ),
  };
  return { cliente: { from: () => q } as never, filtros };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.abrirAcesso.mockResolvedValue({
    ok: true,
    conexao: { versao: "v1" },
    dialeto: { executarReceita: mocks.executarReceita },
  });
});

describe("conferirItemDaReferencia", () => {
  it("o item existe: ok, e a consulta é presa no id dele", async () => {
    mocks.executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [[1]], truncado: false });
    const { cliente } = supabaseCom([instancia()]);

    const r = await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1");

    expect(r).toEqual({ ok: true });
    const [consulta, opcoes] = mocks.executarReceita.mock.calls[0]!;
    expect(consulta.sql).toContain("p.ID = ?");
    expect(consulta.valores).toContain("1");
    expect(opcoes).toEqual({ limiteMax: 1 });
  });

  it("o item NÃO existe: item_inexistente, e a mensagem não traz número de exemplo", async () => {
    mocks.executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [], truncado: false });
    const { cliente } = supabaseCom([instancia()]);

    const r = await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1234");

    expect(r).toMatchObject({ ok: false, motivo: "item_inexistente" });
    const mensagem = (r as { mensagem: string }).mensagem.replace("wordpress-conteudo:1234", "");
    expect(mensagem).not.toMatch(/\d/);
  });

  it("lê só as conexões ativas da organização de quem chama", async () => {
    mocks.executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [[1]], truncado: false });
    const { cliente, filtros } = supabaseCom([instancia()]);

    await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1");

    expect(filtros).toEqual(expect.arrayContaining([["organization_id", ORG], ["enabled", true]]));
    expect(mocks.abrirAcesso).toHaveBeenCalledWith(cliente, ORG, CONEXAO);
  });

  it("instância desligada ou de outra receita não conta: inexistente sem consultar", async () => {
    const { cliente } = supabaseCom([
      instancia({ ativa: false }),
      instancia({ receita: "woocommerce-produtos", fixos: { prefixo: "wp_" } }),
    ]);

    const r = await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1");

    expect(r).toMatchObject({ ok: false, motivo: "item_inexistente" });
    expect(mocks.executarReceita).not.toHaveBeenCalled();
  });

  it("receita desconhecida ou referência fora do formato: inexistente sem ler o banco", async () => {
    const from = vi.fn();

    expect(await conferirItemDaReferencia({ from } as never, ORG, "receita-que-nao-existe:1")).toMatchObject({
      motivo: "item_inexistente",
    });
    expect(await conferirItemDaReferencia({ from } as never, ORG, "sem-dois-pontos")).toMatchObject({
      motivo: "item_inexistente",
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("banco de origem fora: indisponivel, nunca 'não existe'", async () => {
    const { cliente } = supabaseCom([instancia()]);

    mocks.abrirAcesso.mockResolvedValueOnce({ ok: false, motivo: "host_bloqueado" });
    expect(await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1")).toMatchObject({
      motivo: "indisponivel",
    });

    mocks.executarReceita.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1")).toMatchObject({
      motivo: "indisponivel",
    });
  });

  it("erro ao ler as conexões: indisponivel", async () => {
    const { cliente } = supabaseCom([], true);

    expect(await conferirItemDaReferencia(cliente, ORG, "wordpress-conteudo:1")).toMatchObject({
      motivo: "indisponivel",
    });
  });
});

describe("montar com idDoItem — as três receitas", () => {
  const FIXOS: Record<string, unknown> = {
    "wordpress-conteudo": { prefixo: "wp_", post_type: "imovel", campos: [], categorias: [] },
    "woocommerce-produtos": { prefixo: "wp_" },
    "tabela-direta": {
      tabela: "imoveis",
      coluna_id: "codigo",
      coluna_titulo: "nome",
      campos: [],
      so_mostrar_quando: { coluna: "status", valor: "ativo" },
      esconder_quando: { coluna: "situacao", valores: ["vendido"] },
    },
  };
  const PRESO: Record<string, string> = {
    "wordpress-conteudo": "p.ID = ?",
    "woocommerce-produtos": "`wp_posts`.ID = ?",
    "tabela-direta": "`codigo` = ?",
  };

  for (const id of Object.keys(FIXOS)) {
    it(`${id}: a consulta é presa no id, e o valor ocupa a posição do seu ?`, () => {
      const receita = receitaDe(id)!;
      const { sql, valores } = receita.montar(FIXOS[id], receita.parametrosDaBusca.parse({}), 1, "ID-DO-ITEM");

      const posicao = sql.indexOf(PRESO[id]!);
      expect(posicao).toBeGreaterThan(-1);
      const marcadoresAntes = (sql.slice(0, posicao).match(/\?/g) ?? []).length;
      expect(valores[marcadoresAntes]).toBe("ID-DO-ITEM");
      expect((sql.match(/\?/g) ?? []).length).toBe(valores.length);
    });

    it(`${id}: sem idDoItem, a consulta não é presa`, () => {
      const receita = receitaDe(id)!;
      const { valores } = receita.montar(FIXOS[id], receita.parametrosDaBusca.parse({}), 1);

      expect(valores).not.toContain("ID-DO-ITEM");
    });
  }
});

describe("item check in a conversation", () => {
  const REF = "wordpress-conteudo:1";
  const conversa = { emConversa: true };
  const achou = () => mocks.executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [[1]], truncado: false });

  it("answers `indisponivel` without consulting when no recipe is public", async () => {
    achou();
    const { cliente } = supabaseCom([instancia(), instancia({ publica: false })]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF, conversa)).toMatchObject({ motivo: "indisponivel" });
    expect(mocks.abrirAcesso).not.toHaveBeenCalled();
    expect(mocks.executarReceita).not.toHaveBeenCalled();
  });

  it("answers the same for a private recipe and for one that does not exist", async () => {
    const privada = await conferirItemDaReferencia(supabaseCom([instancia()]).cliente, ORG, REF, conversa);
    const inexistente = await conferirItemDaReferencia(supabaseCom([]).cliente, ORG, REF, conversa);
    expect(privada).toEqual(inexistente);
  });

  it("consults nothing when the connection changed after the mark was read", async () => {
    achou();
    mocks.abrirAcesso.mockResolvedValue({
      ok: true,
      conexao: { versao: "v2" },
      dialeto: { executarReceita: mocks.executarReceita },
    });
    const { cliente } = supabaseCom([instancia({ publica: true })]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF, conversa)).toMatchObject({ motivo: "indisponivel" });
    expect(mocks.executarReceita).not.toHaveBeenCalled();
    expect(await conferirItemDaReferencia(cliente, ORG, REF)).toEqual({ ok: true });
  });

  it("does not say the item is missing when one connection changed and the other does not have it", async () => {
    mocks.executarReceita.mockResolvedValue({ colunas: ["id"], linhas: [], truncado: false });
    const dialeto = { executarReceita: mocks.executarReceita };
    mocks.abrirAcesso.mockResolvedValueOnce({ ok: true, conexao: { versao: "v2" }, dialeto });
    const receitas = [instancia({ publica: true })];
    const outra = { id: "99999999-9999-4999-8999-999999999999", db_type: "mysql", receitas, updated_at: "v1" };
    const { cliente } = supabaseCom(receitas, false, [outra]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF, conversa)).toMatchObject({ motivo: "indisponivel" });
  });

  const com = (id: string, prefixo: string, publica: boolean) =>
    instancia({ id, publica, fixos: { prefixo, post_type: "imovel", campos: [], categorias: [] } });
  const PRIVADA = com("22222222-2222-4222-8222-222222222222", "privado_", false);
  const PUBLICA = com("33333333-3333-4333-8333-333333333333", "publico_", true);
  /** The item exists only under one table prefix. */
  const soEm = (prefixo: string) =>
    mocks.executarReceita.mockImplementation(async (consulta: { sql: string }) => ({
      colunas: ["id"],
      linhas: consulta.sql.includes(`${prefixo}posts`) ? [[1]] : [],
      truncado: false,
    }));
  const executadas = () => mocks.executarReceita.mock.calls.map((c) => (c[0] as { sql: string }).sql);

  it("consults only the public recipe: an item of the private one authorises nothing", async () => {
    soEm("privado_");
    const { cliente } = supabaseCom([PRIVADA, PUBLICA]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF, conversa)).toMatchObject({ motivo: "item_inexistente" });
    const deal = await completarDestinoDoNegocio(
      cliente,
      ORG,
      { pipeline_id: "p-1", stage_id: "s-1", referencia_externa: REF },
      { turnoComContato: true },
    );
    expect(deal).toMatchObject({ ok: false, resposta: { erro: "item_inexistente" } });
    expect(executadas()).toHaveLength(2);
    for (const sql of executadas()) {
      expect(sql).toContain("publico_posts");
      expect(sql).not.toContain("privado_");
    }
    expect(await conferirItemDaReferencia(cliente, ORG, REF)).toEqual({ ok: true });
  });

  it("an item of the public recipe is found", async () => {
    soEm("publico_");
    const { cliente } = supabaseCom([PRIVADA, PUBLICA]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF, conversa)).toEqual({ ok: true });
  });

  it("outside a conversation the mark does not matter", async () => {
    achou();
    const { cliente } = supabaseCom([instancia()]);

    expect(await conferirItemDaReferencia(cliente, ORG, REF)).toEqual({ ok: true });
  });

  it("opening a deal reads the mark on every call", async () => {
    achou();
    const linha = { ...instancia(), publica: true };
    const { cliente } = supabaseCom([linha]);
    const abrir = () =>
      completarDestinoDoNegocio(
        cliente,
        ORG,
        { pipeline_id: "p-1", stage_id: "s-1", referencia_externa: REF },
        { turnoComContato: true },
      );

    expect(await abrir()).toEqual({ ok: true });
    linha.publica = false;
    expect(await abrir()).toMatchObject({ ok: false, resposta: { erro: "indisponivel" } });
    expect(mocks.executarReceita).toHaveBeenCalledTimes(1);
  });
});
