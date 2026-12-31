/**
 * The writes of a connection are conditional on the row version (`updated_at`):
 * a request made from an older version of the row writes nothing.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  linha: {} as Record<string, unknown>,
  versao: 0,
  /** Runs once, between a request's read and its write. */
  antesDeEscrever: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/instalacao/porta-de-modulo", () => import("@/tests/helpers/module-door-readable"));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u-1", idioma: "pt-BR" }, org: { orgId: "org-1", role: "admin" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/external-db/guardas", () => ({ validarHostDeBanco: async () => ({ ok: true, enderecos: [] }) }));
vi.mock("@/lib/external-db/drivers", () => ({ fecharPool: async () => {} }));
// The connection is read with the session client: the same stand-in answers it.
vi.mock("@/lib/supabase/server", async () => {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  return { createClient: async () => createAdminClient() };
});
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const filtros: Array<[string, unknown]> = [];
      let patch: Record<string, unknown> | null = null;
      let colunas: string[] = [];
      const cadeia = {
        select: (lista: string) => ((colunas = lista.split(",").map((c) => c.trim())), cadeia),
        update: (p: Record<string, unknown>) => ((patch = p), cadeia),
        eq: (c: string, v: unknown) => (filtros.push([c, v]), cadeia),
        maybeSingle: async () => {
          if (patch && estado.antesDeEscrever) {
            const outro = estado.antesDeEscrever;
            estado.antesDeEscrever = null;
            await outro();
          }
          if (!filtros.every(([c, v]) => estado.linha[c] === v)) return { data: null, error: null };
          if (patch) Object.assign(estado.linha, patch, { updated_at: versaoSeguinte() });
          return { data: structuredClone(Object.fromEntries(colunas.map((c) => [c, estado.linha[c]]))), error: null };
        },
      };
      return cadeia;
    },
  }),
}));

function versaoSeguinte() {
  estado.versao += 1;
  return `2026-01-01T00:00:00.00000${estado.versao}+00:00`;
}

import { GET as lerReceitas, PUT as gravarReceitas } from "./recipes/route";
import { GET as lerLigacao, PATCH } from "./route";
import { GET as lerFontes, PUT as gravarFontes } from "./sources/route";

const ID = "22222222-2222-4222-8222-222222222222";
const ctx = { params: Promise.resolve({ id: ID }) };
const fonte = (publica: boolean) => ({ schema: "public", tabela: "produtos", colunas: ["id"], descricao: "", publica });
const receita = (publica: boolean) => ({
  id: "33333333-3333-4333-8333-333333333333",
  receita: "woocommerce-produtos",
  rotulo: "Produtos",
  descricao: "",
  fixos: { prefixo: "wp_" },
  ativa: true,
  publica,
});
const pedido = (metodo: string, corpo?: unknown) =>
  new NextRequest("http://localhost/x", { method: metodo, ...(corpo ? { body: JSON.stringify(corpo) } : {}) });
const versao = () => estado.linha.updated_at as string;
const fontesGravadas = () => estado.linha.sources as { publica?: boolean }[];

beforeEach(() => {
  estado.versao = 0;
  estado.antesDeEscrever = null;
  estado.linha = {
    id: ID,
    organization_id: "org-1",
    db_type: "mysql",
    host: "antigo.example.com",
    port: 3306,
    database_name: "loja",
    source_mode: "list",
    sources: [fonte(true)],
    receitas: [receita(true)],
    updated_at: versaoSeguinte(),
  };
});

describe("row version on the writes of a connection", () => {
  it("returns the version on read and on write, so writes in a row are accepted", async () => {
    const lida = (await (await lerFontes(pedido("GET"), ctx)).json()).data;
    expect(lida.updated_at).toBe(versao());
    expect((await (await lerReceitas(pedido("GET"), ctx)).json()).data.updated_at).toBe(versao());

    const um = await gravarFontes(pedido("PUT", { source_mode: "list", sources: [fonte(true)], updated_at: lida.updated_at }), ctx);
    expect(um.status).toBe(200);
    const dois = await gravarReceitas(
      pedido("PUT", { receitas: [receita(false)], updated_at: (await um.json()).data.updated_at }),
      ctx,
    );
    expect(dois.status).toBe(200);
    expect((await dois.json()).data.updated_at).toBe(versao());
  });

  it("returns the version of the connection on its own read and write", async () => {
    const lida = (await (await lerLigacao(pedido("GET"), ctx)).json()).data;
    expect(lida.updated_at).toBe(versao());
    const gravada = (await (await PATCH(pedido("PATCH", { host: "novo.example.com" }), ctx)).json()).data;
    expect(gravada.updated_at).toBe(versao());
  });

  it("writes nothing when the mark was removed since the screen was read", async () => {
    const velha = versao();
    await gravarFontes(pedido("PUT", { source_mode: "list", sources: [fonte(false)], updated_at: velha }), ctx);

    const res = await gravarFontes(pedido("PUT", { source_mode: "list", sources: [fonte(true)], updated_at: velha }), ctx);

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("external_db_versao_antiga");
    expect(fontesGravadas()[0]!.publica).toBe(false);
  });

  it("writes nothing when the server changed since the screen was read", async () => {
    const velha = versao();
    expect((await PATCH(pedido("PATCH", { host: "novo.example.com" }), ctx)).status).toBe(200);

    const fontes = await gravarFontes(pedido("PUT", { source_mode: "list", sources: [fonte(true)], updated_at: velha }), ctx);
    const receitas = await gravarReceitas(pedido("PUT", { receitas: [receita(true)], updated_at: velha }), ctx);

    expect([fontes.status, receitas.status]).toEqual([409, 409]);
    expect(fontesGravadas()[0]!.publica).toBe(false);
    expect((estado.linha.receitas as { publica?: boolean }[])[0]!.publica).toBe(false);
  });

  it("refuses a PATCH when another write lands between its read and its write", async () => {
    estado.linha.sources = [fonte(false)];
    estado.linha.receitas = [];
    estado.antesDeEscrever = async () => {
      await gravarFontes(pedido("PUT", { source_mode: "list", sources: [fonte(true)], updated_at: versao() }), ctx);
    };

    const res = await PATCH(pedido("PATCH", { host: "novo.example.com" }), ctx);

    expect(res.status).toBe(409);
    expect(estado.linha.host).toBe("antigo.example.com");
  });

  it("refuses a write without the version", async () => {
    const fontes = await gravarFontes(pedido("PUT", { source_mode: "list", sources: [] }), ctx);
    const receitas = await gravarReceitas(pedido("PUT", { receitas: [] }), ctx);
    expect([fontes.status, receitas.status]).toEqual([422, 422]);
    expect(fontesGravadas()).toHaveLength(1);
  });
});
