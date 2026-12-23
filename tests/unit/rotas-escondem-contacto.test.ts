/**
 * The routes that read with the service key ask the session first. With "Hide other sellers'
 * contacts" on, a seller gets "not found" and the service key is never used on the record.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { adminFalso, ID, mundo, ORG, sessaoFalsa, VENDEDOR } from "./helpers/contacto-escondido";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => sessaoFalsa() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/tarefas/responsavel", () => ({ conferirResponsavel: async () => "aceito" }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: VENDEDOR, idioma: "pt-BR", is_platform_admin: false, organizations: [] },
    org: { orgId: ORG, role: "agent", name: "Org" },
  }),
}));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    organizationId: ORG,
    actor: { type: "user", id: VENDEDOR },
    supabase: sessaoFalsa(),
    idioma: "pt-BR",
    via: "session",
    papelDaSessao: "agent",
  }),
  tetoDeEscritaDoToken: async () => null,
}));

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** module, method, the table of the record the route depends on. */
export const ROTAS_POR_ID: Array<[string, string, string, Record<string, unknown>?]> = [
  ["@/app/api/v1/proposals/[id]/previa/route", "GET", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/documento/route", "GET", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/documento/route", "PATCH", "crm_proposals", { secaoId: "s1", texto: "x" }],
  ["@/app/api/v1/contacts/[id]/avatar/route", "POST", "contacts"],
  ["@/app/api/v1/contacts/[id]/avatar/route", "DELETE", "contacts"],
];

async function chamar(modulo: string, metodo: string, corpo?: unknown, query = ""): Promise<Response> {
  const handler = ((await import(/* @vite-ignore */ modulo)) as Record<string, Handler>)[metodo]!;
  const req = new NextRequest(`http://localhost/api/x/${ID}${query}`, {
    method: metodo,
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
  return handler(req, { params: Promise.resolve({ id: ID }) });
}

beforeEach(() => mundo.reset());

describe.each(ROTAS_POR_ID)("%s %s", (modulo, metodo, tabela, corpo) => {
  it("a seller who does not see the record gets 404 and the service key is not used", async () => {
    mundo.admin[tabela] = [{ id: ID, organization_id: ORG }];
    const res = await chamar(modulo, metodo, corpo);
    expect(res.status).toBe(404);
    expect(mundo.adminCalls()).toEqual([]);
  });

  it("with the option off the route runs as before", async () => {
    mundo.restricted = false;
    await chamar(modulo, metodo, corpo).catch(() => undefined);
    expect(mundo.adminCalls().length).toBeGreaterThan(0);
  });
});

describe("the Central", () => {
  const AVISO = "44444444-4444-4444-8444-444444444444";
  const aviso = (refKind: string | null) => ({
    id: AVISO,
    kind: "other",
    ref_kind: refKind,
    ref_id: refKind ? ID : null,
    title: "Proposal from Maria is ready",
    body: null,
    severity: "info",
    status: "open",
    negocios: null,
    created_at: "2026-01-01T00:00:00Z",
  });
  const listar = async () => {
    const res = await chamar("@/app/api/v1/ai/inbox/route", "GET", undefined, "?status=all");
    expect(res.status).toBe(200);
    return (await res.json()).data as { items: Array<{ id: string }>; open_count: number };
  };

  // The table rule shows the notice (it does not cover proposals); the proposal itself is hidden.
  it("does not list or count a notice about a hidden record", async () => {
    mundo.admin.agent_inbox_items = [aviso("proposal")];
    mundo.session.agent_inbox_items = [aviso("proposal")];
    await expect(listar()).resolves.toMatchObject({ items: [], open_count: 0 });
  });

  it("does not list a notice the table rule hides", async () => {
    mundo.admin.agent_inbox_items = [aviso("contact")];
    mundo.session.contacts = [{ id: ID }];
    await expect(listar()).resolves.toMatchObject({ items: [] });
  });

  it("lists it for who sees it, and with the option off", async () => {
    mundo.admin.agent_inbox_items = [aviso("proposal")];
    mundo.session.agent_inbox_items = [aviso("proposal")];
    mundo.session.crm_proposals = [{ id: ID }];
    expect((await listar()).items).toHaveLength(1);
    mundo.reset();
    mundo.restricted = false;
    mundo.admin.agent_inbox_items = [aviso("proposal")];
    expect((await listar()).items).toHaveLength(1);
  });

  it("does not close a hidden notice", async () => {
    mundo.admin.agent_inbox_items = [aviso("proposal")];
    mundo.session.agent_inbox_items = [aviso("proposal")];
    const res = await (
      await import("@/app/api/v1/ai/inbox/[id]/route")
    ).PATCH(new NextRequest("http://localhost/x", { method: "PATCH", body: '{"status":"resolved"}' }), {
      params: Promise.resolve({ id: AVISO }),
    });
    expect(res.status).toBe(404);
    expect(mundo.calls.filter((c) => c.op === "update")).toEqual([]);
  });

  it("closing all leaves the hidden ones open", async () => {
    mundo.admin.agent_inbox_items = [aviso("proposal")];
    mundo.session.agent_inbox_items = [aviso("proposal")];
    const { POST } = await import("@/app/api/v1/ai/inbox/resolve-all/route");
    expect((await POST()).status).toBe(200);
    const update = mundo.calls.find((c) => c.op === "update")!;
    expect(update.filters).toContainEqual(["not", "id", "in"]);
  });
});

describe("handing my task on a hidden contact to a colleague", () => {
  it("is refused with a translated 403, not a 500", async () => {
    const { editarTarefaHandler } = await import("@/app/api/v1/tasks/_handler");
    mundo.writeError = { code: "42501", message: "new row violates row-level security policy" };
    mundo.session.crm_tasks = [{ id: ID, status: "open" }];
    await expect(
      editarTarefaHandler(
        sessaoFalsa() as never,
        { organization_id: ORG, actor: { type: "user", id: VENDEDOR }, requestId: "r" } as never,
        { id: ID, assigned_to: VENDEDOR } as never,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("the proposal push to the whole team", () => {
  const titulo = "Proposal from Maria is ready";
  const push = async (esconder: boolean) => {
    const { pushDoAvisoDaCentral } = await import("@/lib/notifications/push-dos-avisos");
    mundo.admin.agent_inbox_items = [
      { id: ID, kind: "proposta_pronta_para_revisao", ref_kind: "proposal", ref_id: ID, title: titulo, body: null, para_user_id: null },
    ];
    mundo.admin.organizations = [
      {
        id: ORG,
        locale: "en",
        settings: { visibility_mode: "own", crm: { esconder_contatos_de_outros_vendedores: esconder } },
      },
    ];
    return (await pushDoAvisoDaCentral(adminFalso() as never, ORG, ID))!.payload.title;
  };

  it("does not name the customer with the option on", async () => {
    await expect(push(true)).resolves.not.toContain("Maria");
  });

  it("keeps today's title with the option off", async () => {
    await expect(push(false)).resolves.toBe(titulo);
  });
});
