import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * A personal contact is read and written only by the person who marked it, and a token is not a person. The REST
 * API cuts it from every token; the MCP server answers the same token, so it has the same cut, in one place: a
 * read tool gets the client without personal contacts, and an id that points at one is refused before any tool runs.
 */
const PESSOAL = "00000000-0000-4000-8000-0000000000aa";
const COMUM = "00000000-0000-4000-8000-0000000000bb";
const CONVERSA_PESSOAL = "00000000-0000-4000-8000-0000000000cc";
const ORG = "00000000-0000-4000-8000-00000000000b";

const auditSpy = vi.fn();
const clientes: Array<{ semPessoal: boolean }> = [];
const correu: Array<{ nome: string; semPessoal: boolean }> = [];
let leituraFalha = false;
const organizacoes: unknown[] = [];

vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: (e: unknown) => auditSpy(e) }));
vi.mock("@/lib/mcp/rate-limit", () => ({ verificarTetoMcp: async () => {} }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: (opcoes: { semPessoal?: boolean } = {}) => {
    const cliente = {
      semPessoal: opcoes.semPessoal === true,
      from: (tabela: string) => {
        let ids: string[] = [];
        const c: Record<string, unknown> = {};
        for (const m of ["select", "maybeSingle"]) c[m] = () => c;
        c.eq = (coluna: string, valor: unknown) => {
          if (coluna === "organization_id") organizacoes.push(valor);
          return c;
        };
        c.in = (_coluna: string, valores: string[]) => {
          ids = valores;
          return c;
        };
        c.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve(
            leituraFalha
              ? { data: null, error: { message: "relation x, line 12: technical detail" } }
              : {
                  data: ids
                    .filter((id) => id === (tabela === "conversations" ? CONVERSA_PESSOAL : PESSOAL))
                    .map((id) => ({ id })),
                  error: null,
                },
          ).then(ok);
        return c;
      },
    };
    clientes.push(cliente);
    return cliente;
  },
}));
vi.mock("@/lib/ai/runtime/escopo-das-escritas", () => ({ escritaAlcancaAConversa: async () => null }));
vi.mock("@/lib/mcp/tools", () => {
  const ferramenta = (name: string, category: "read" | "write", extra: object = {}) => ({
    name,
    description: "test tool",
    category,
    requiresRole: "viewer",
    requiresScope: category === "read" ? "mcp:read" : "mcp:write",
    inputSchema: {
      contact_id: z.uuid().optional(),
      conversation_id: z.uuid().optional(),
      target_kind: z.string().optional(),
      target_id: z.uuid().optional(),
      task_id: z.uuid().optional(),
    },
    handler: async (_args: unknown, ctx: { supabase: { semPessoal: boolean } }) => {
      correu.push({ nome: name, semPessoal: ctx.supabase.semPessoal });
      return { feito: true };
    },
    ...extra,
  });
  return {
    allTools: [
      ferramenta("teste_le", "read"),
      ferramenta("teste_escreve", "write"),
      ferramenta("teste_privacidade", "read", { alcancaPessoal: true }),
    ],
  };
});

const { createMcpServer } = await import("@/lib/mcp/server");

async function chamar(name: string, args: Record<string, unknown>) {
  const server = createMcpServer(
    {
      organizationId: ORG,
      role: "admin",
      actor: { type: "api_token", id: "tok", role: "admin" },
      apiTokenId: "tok",
      scopes: ["mcp:read", "mcp:write"],
    },
    "req-1",
  );
  const [cliente, servidor] = InMemoryTransport.createLinkedPair();
  await server.connect(servidor);
  const client = new Client({ name: "teste", version: "0.0.0" });
  await client.connect(cliente);
  const r = await client.callTool({ name, arguments: args });
  await client.close();
  return { erro: r.isError === true, texto: JSON.stringify(r) };
}

beforeEach(() => {
  auditSpy.mockClear();
  correu.length = 0;
  organizacoes.length = 0;
  leituraFalha = false;
});

describe("MCP and personal contacts", () => {
  it.each([
    ["a read, by contact", "teste_le", { contact_id: PESSOAL }],
    ["a read, by conversation", "teste_le", { conversation_id: CONVERSA_PESSOAL }],
    ["a write, by contact", "teste_escreve", { contact_id: PESSOAL }],
    ["a write, by target", "teste_escreve", { target_kind: "contact", target_id: PESSOAL }],
    ["a write, by task", "teste_escreve", { task_id: PESSOAL }],
  ])("%s: refused before the tool runs, and written down as refused", async (_caso, nome, args) => {
    const r = await chamar(nome, args);

    expect(r.erro).toBe(true);
    expect(r.texto).toContain("contato_pessoal");
    expect(correu).toEqual([]);
    expect(auditSpy).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(new Set(organizacoes)).toEqual(new Set([ORG]));
  });

  it("a read gets the client that leaves personal contacts out; a write keeps the full one", async () => {
    await chamar("teste_le", {});
    await chamar("teste_escreve", { contact_id: COMUM });

    expect(correu).toEqual([
      { nome: "teste_le", semPessoal: true },
      { nome: "teste_escreve", semPessoal: false },
    ]);
  });

  it("CONTROL: an ordinary contact is read", async () => {
    const r = await chamar("teste_le", { contact_id: COMUM });
    expect(r.erro).toBe(false);
    expect(correu).toHaveLength(1);
  });

  it("a tool that declares it reaches personal contacts is not cut", async () => {
    const r = await chamar("teste_privacidade", { contact_id: PESSOAL });
    expect(r.erro).toBe(false);
    expect(correu).toEqual([{ nome: "teste_privacidade", semPessoal: false }]);
  });

  it("the mark cannot be read: nothing runs, and the technical detail stays in the log", async () => {
    leituraFalha = true;
    const r = await chamar("teste_le", { contact_id: COMUM });
    expect(r.erro).toBe(true);
    expect(correu).toEqual([]);
    expect(r.texto).not.toContain("technical detail");
    expect(r.texto).toContain("req-1");
  });

  it("only the tools that must reach them declare it", async () => {
    const { allTools } = await vi.importActual<typeof import("@/lib/mcp/tools")>("@/lib/mcp/tools");
    expect(allTools.filter((t) => t.alcancaPessoal).map((t) => t.name).sort()).toEqual([
      "crm_get_funnel_report",
      "crm_list_privacy_requests",
      "crm_propose_contact_field",
    ]);
  });
});
