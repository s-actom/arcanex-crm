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
vi.mock("@/lib/crm-b2b/route-helpers", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  seModuloB2bDesligado: async () => null,
}));
vi.mock("@/lib/atendimento/setores-modulo", () => ({ seSetoresDesligado: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/tarefas/responsavel", () => ({ conferirResponsavel: async () => "aceito" }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
vi.mock("@/lib/instalacao/porta-de-modulo", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  moduloIlegivel: async () => null,
}));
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
  ["@/app/api/v1/agenda/agendamentos/[id]/route", "GET", "calendar_appointments"],
  ["@/app/api/v1/agenda/lista-de-espera/[id]/route", "POST", "calendar_waitlist", { acao: "recusar" }],
  ["@/app/api/v1/ai/cases/[id]/chat/route", "GET", "agent_cases"],
  ["@/app/api/v1/ai/cases/[id]/chat/route", "POST", "agent_cases"],
  ["@/app/api/v1/ai/cases/[id]/reply/route", "POST", "agent_cases"],
  ["@/app/api/v1/ai/cases/[id]/route", "GET", "agent_cases"],
  ["@/app/api/v1/ai/followups/enrollments/[id]/route", "GET", "followup_enrollments"],
  ["@/app/api/v1/contacts/[id]/always-human/route", "DELETE", "contacts"],
  ["@/app/api/v1/contacts/[id]/always-human/route", "POST", "contacts"],
  ["@/app/api/v1/contacts/[id]/carteira/route", "GET", "contacts"],
  ["@/app/api/v1/contacts/[id]/carteira/route", "PATCH", "contacts"],
  ["@/app/api/v1/contacts/[id]/empresa-da-prospeccao/route", "GET", "contacts"],
  ["@/app/api/v1/contacts/[id]/empresa-da-prospeccao/route", "POST", "contacts"],
  ["@/app/api/v1/contacts/[id]/person/route", "GET", "contacts"],
  ["@/app/api/v1/contacts/[id]/person/route", "PATCH", "contacts"],
  ["@/app/api/v1/contacts/[id]/phones/route", "POST", "contacts"],
  ["@/app/api/v1/contacts/[id]/proposals/[proposal_id]/route", "POST", "contacts"],
  ["@/app/api/v1/contacts/[id]/roteiros/route", "GET", "contacts"],
  ["@/app/api/v1/contacts/[id]/route", "DELETE", "contacts"],
  ["@/app/api/v1/contacts/[id]/route", "PATCH", "contacts"],
  ["@/app/api/v1/contacts/[id]/sem-interesse/route", "POST", "contacts"],
  ["@/app/api/v1/conversations/[id]/aviso-de-mensagem/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/claim/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/close/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/draft-reply/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/draft-reply/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/export/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/group-members/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/media/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/notes/[noteId]/media/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/notes/media/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/notes/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/pagamentos/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/participants/route", "DELETE", "conversations"],
  ["@/app/api/v1/conversations/[id]/participants/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/passagens/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/pause-ai/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/reactivate-bot/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/release/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/reopen/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/ritmo-de-conversas-novas/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/route", "PATCH", "conversations"],
  ["@/app/api/v1/conversations/[id]/sector/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/sector/route", "PUT", "conversations"],
  ["@/app/api/v1/conversations/[id]/transfer/route", "GET", "conversations"],
  ["@/app/api/v1/conversations/[id]/transfer/route", "POST", "conversations"],
  ["@/app/api/v1/conversations/[id]/usable-for-rag/route", "POST", "conversations"],
  ["@/app/api/v1/demandas/[id]/route", "PATCH", "demandas"],
  ["@/app/api/v1/leads/[id]/attachments/[attachmentId]/media/route", "GET", "crm_leads"],
  ["@/app/api/v1/leads/[id]/attachments/route", "DELETE", "crm_leads"],
  ["@/app/api/v1/leads/[id]/attachments/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/checklist/aplicar/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/checklist/itens/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/classificacao-comercial/route", "DELETE", "crm_leads"],
  ["@/app/api/v1/leads/[id]/classificacao-comercial/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/clone/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/contact/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/field-proposals/[pid]/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/lose/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/move/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/reactivation/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/retomar/route", "POST", "crm_leads"],
  ["@/app/api/v1/leads/[id]/route", "PATCH", "crm_leads"],
  ["@/app/api/v1/leads/[id]/win/route", "POST", "crm_leads"],
  ["@/app/api/v1/mensagens-agendadas/[id]/route", "DELETE", "mensagens_agendadas"],
  ["@/app/api/v1/mensagens-agendadas/[id]/route", "PATCH", "mensagens_agendadas"],
  ["@/app/api/v1/messages/[id]/forward/route", "POST", "messages"],
  ["@/app/api/v1/messages/[id]/reactions/route", "POST", "messages"],
  ["@/app/api/v1/messages/[id]/retry/route", "POST", "messages"],
  ["@/app/api/v1/messages/[id]/route", "DELETE", "messages"],
  ["@/app/api/v1/messages/[id]/route", "PATCH", "messages"],
  ["@/app/api/v1/proposals/[id]/assistant/apply/route", "POST", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/assistant/disponibilidade/route", "GET", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/assistant/route", "POST", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/decide/route", "POST", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/route", "GET", "crm_proposals"],
  ["@/app/api/v1/proposals/[id]/route", "PATCH", "crm_proposals"],
  ["@/app/api/v1/tasks/[id]/route", "PATCH", "crm_tasks"],
  ["@/app/api/v1/vendas/[id]/route", "DELETE", "vendas_registradas"],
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

  it("with the option off the route does not ask about the record", async () => {
    mundo.restricted = false;
    mundo.admin[tabela] = [{ id: ID, organization_id: ORG }];
    await chamar(modulo, metodo, corpo).catch(() => undefined);
    expect(mundo.calls.filter((c) => c.client === "session" && c.table === tabela && c.filters.some(([k]) => k === "in"))).toEqual([]);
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
