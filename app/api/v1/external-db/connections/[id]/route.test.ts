import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  admin: vi.fn(),
  modulo: vi.fn(),
  rate: vi.fn(),
  host: vi.fn(),
  pool: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: deps.modulo }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: deps.rate }));
vi.mock("@/lib/external-db/guardas", () => ({ validarHostDeBanco: deps.host }));
vi.mock("@/lib/external-db/conexao", () => ({ fecharPool: deps.pool }));
vi.mock("@/lib/external-db/credenciais", () => ({
  cifrarSenha: () => ({ password_encrypted: "\\x01", password_iv: "\\x02", password_tag: "\\x03" }),
}));

import { PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "c-1";

const selecionadas: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  selecionadas.length = 0;
  deps.modulo.mockResolvedValue(true);
  deps.support.mockResolvedValue(null);
  deps.rate.mockResolvedValue({ allowed: true });
  deps.host.mockResolvedValue({ ok: true, enderecos: ["10.0.0.5"] });
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "u-1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
});

describe("PATCH /api/v1/external-db/connections/:id", () => {
  it("a escrita volta da TABELA BASE: o select do update não pede a coluna calculada sources_count", async () => {
    deps.admin.mockReturnValue({
      from: () => ({
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            eq: () => ({
              select: (colunas: string) => {
                selecionadas.push(colunas);
                return { maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) };
              },
            }),
          }),
        }),
      }),
    });

    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Nome novo" }),
      }),
      { params: Promise.resolve({ id: ID }) },
    );

    expect(res.status).toBe(200);
    // Sem isto, pedir sources_count na tabela base quebrava com 42703 e a rota devolvia 500.
    expect(selecionadas.join(",")).not.toContain("sources_count");
    expect(selecionadas.join(",")).toContain("id");
    expect(selecionadas.join(",")).toContain("source_mode");
    expect(selecionadas.join(",")).toContain("db_type");
  });

  function adminComMotor(dbType: string) {
    const atualizacoes: Array<Record<string, unknown>> = [];
    deps.admin.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { db_type: dbType }, error: null }) }) }),
        }),
        update: (patch: Record<string, unknown>) => {
          atualizacoes.push(patch);
          return {
            eq: () => ({
              eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) }) }),
            }),
          };
        },
      }),
    });
    return atualizacoes;
  }

  function editar(body: Record<string, unknown>) {
    return PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
  }

  it("conexão Oracle gravada: service name fora do vocabulário é 422 e nada é gravado", async () => {
    const atualizacoes = adminComMotor("oracle");
    const res = await editar({ database_name: "ORCL?x" });
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.details.fieldErrors.database_name[0]).toContain("service name");
    expect(atualizacoes).toHaveLength(0);
  });

  it("conexão PostgreSQL gravada: o mesmo nome passa (a regra é do motor gravado)", async () => {
    const atualizacoes = adminComMotor("postgres");
    const res = await editar({ database_name: "ORCL?x" });
    expect(res.status).toBe(200);
    expect(atualizacoes).toHaveLength(1);
  });
});

describe("PATCH /api/v1/external-db/connections/:id: customer key", () => {
  const enviar = (corpo: unknown) =>
    PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corpo),
      }),
      { params: Promise.resolve({ id: ID }) },
    );

  it("answers 422 to the e-mail kind and writes nothing", async () => {
    const from = vi.fn();
    deps.admin.mockReturnValue({ from });
    expect((await enviar({ customer_key_column: "email", customer_key_kind: "email" })).status).toBe(422);
    expect(from).not.toHaveBeenCalled();
  });

  it("stores the country and returns it", async () => {
    deps.admin.mockReturnValue({
      from: () => ({
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            eq: () => ({
              select: (colunas: string) => {
                selecionadas.push(colunas);
                return { maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) };
              },
            }),
          }),
        }),
      }),
    });

    const res = await enviar({ customer_key_country: "BR" });

    expect(res.status).toBe(200);
    expect(selecionadas[0]).toContain("customer_key_country");
    expect(((await res.json()) as { data: Record<string, unknown> }).data.customer_key_country).toBe("BR");
  });
});

describe("PATCH /api/v1/external-db/connections/:id: a new origin turns the public marks off", () => {
  const FONTE = { schema: "public", tabela: "lojas", colunas: ["id"], descricao: "", publica: true };
  const RECEITA = {
    id: "22222222-2222-4222-8222-222222222222",
    receita: "wordpress-conteudo",
    rotulo: "Imoveis",
    descricao: "",
    fixos: { prefixo: "wp_", post_type: "imovel", campos: [], categorias: [] },
    ativa: true,
    publica: true,
  };
  const GRAVADA = {
    host: "db.exemplo.com",
    port: 3306,
    database_name: "loja",
    db_type: "mysql",
    sources: [FONTE, { ...FONTE, tabela: "pedidos", publica: false }],
    receitas: [RECEITA],
  };

  async function enviar(corpo: Record<string, unknown>) {
    const escritas: Array<Record<string, unknown>> = [];
    const cadeia: Record<string, unknown> = {};
    cadeia.update = (patch: Record<string, unknown>) => (escritas.push(patch), cadeia);
    cadeia.select = () => cadeia;
    cadeia.eq = () => cadeia;
    cadeia.maybeSingle = async () => ({ data: { id: ID, ...GRAVADA }, error: null });
    deps.admin.mockReturnValue({ from: () => cadeia });
    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corpo),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
    const evento = deps.audit.mock.calls[0]![0] as { actorUserId: string; metadata: Record<string, unknown> };
    return { status: res.status, escritas, evento };
  }

  it.each([{ host: "outro.exemplo.com" }, { port: 3307 }, { database_name: "outra" }])(
    "turns every mark off in the same write and records it: %j",
    async (mudanca) => {
      const r = await enviar(mudanca);
      expect(r.status).toBe(200);
      expect(r.escritas).toHaveLength(1);
      expect(r.escritas[0]).toEqual({
        ...mudanca,
        sources: [{ ...FONTE, publica: false }, { ...FONTE, tabela: "pedidos", publica: false }],
        receitas: [{ ...RECEITA, publica: false }],
      });
      expect(r.evento.actorUserId).toBe("u-1");
      expect(r.evento.metadata).toMatchObject({
        marcadas: [],
        desmarcadas: ["public.lojas", { id: RECEITA.id, receita: RECEITA.receita, rotulo: "Imoveis" }],
      });
      expect(JSON.stringify(r.evento)).not.toMatch(/imovel|wp_|outro\.exemplo/);
    },
  );

  it.each([
    { label: "Nome novo" },
    { password: "nova-senha" },
    { max_rows: 50 },
    { customer_key_column: "telefone", customer_key_kind: "phone" },
    { host: "db.exemplo.com", port: 3306, database_name: "loja" },
  ])("leaves the marks alone when the origin is the same: %j", async (mudanca) => {
    const r = await enviar(mudanca);
    expect(r.status).toBe(200);
    expect(r.escritas[0]).not.toHaveProperty("sources");
    expect(r.escritas[0]).not.toHaveProperty("receitas");
    expect(r.evento.metadata).not.toHaveProperty("desmarcadas");
  });
});
