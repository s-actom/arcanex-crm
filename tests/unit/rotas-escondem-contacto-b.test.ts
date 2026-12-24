/**
 * "Hide other sellers' contacts": agenda, hospitality and channel entry points that use the
 * service key. A restricted seller gets "not found" or does not see the row; with the option off
 * they behave as before.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { adminFalso, ID, mundo, ORG, sessaoFalsa, VENDEDOR } from "./helpers/contacto-escondido";

const marcar = vi.fn(async () => ({ id: "novo" }));
const inscrever = vi.fn(async () => ({ inscrito: true, esperaId: "e1", jaEstava: false }));

const ID_DA_CONVERSA = "44444444-4444-4444-8444-444444444444";
const sessaoDoSetup = vi.fn(async () => ({ pode: true }));
const inscreverNoFluxo = vi.fn(async () => ({ ok: true, enrollment: { id: "f1" } }));
const garantirConversa = vi.fn(async () => ID_DA_CONVERSA);
const criarNegocio = vi.fn(async () => ({ id: "l1" }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: criarNegocio }));
// The double has no pgcrypto: hand the document hash over as the database would compute it.
vi.mock("@/lib/contacts/cpf", async (original) => ({
  ...(await original<typeof import("@/lib/contacts/cpf")>()),
  camposCpfParaGravar: async (_db: unknown, cpf: string) => ({ cpf_hash: `hash-${cpf}` }),
}));
vi.mock("@/lib/carteira/posse", () => ({ conferirPosse: sessaoDoSetup, respostaDaPosse: () => new Response(null, { status: 403 }) }));
vi.mock("@/lib/followup/enroll", () => ({ enrollFollowupFlow: inscreverNoFluxo }));
vi.mock("@/lib/automation/start-conversation", () => ({
  escolherSessaoParaEnvio: async () => ({ id: "s1" }),
  ensureConversation: garantirConversa,
}));
vi.mock("@/lib/modulos/dados/tabela", () => ({
  tabelaDoObjeto: async () => ({ tabela: "m_x", rotulo: {}, campos: [], refDoContato: "cliente_id" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => sessaoFalsa() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined, isServiceRoleConfigured: () => true }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/hotelaria/modulo", () => ({ hotelariaLigada: async () => true }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  marcarAgendamentoHandler: marcar,
  alterarAgendamentoHandler: vi.fn(),
  cancelarAgendamentoHandler: vi.fn(),
}));
vi.mock("@/lib/agenda/encaixe-supabase", () => ({
  configDaEspera: async () => ({}),
  inscreverNaEspera: inscrever,
}));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: () => null, wahaFriendlyError: () => "" }));

const utilizador = { id: VENDEDOR, idioma: "pt-BR", is_platform_admin: false, organizations: [] };
const empresa = { orgId: ORG, role: "agent", name: "Org" };
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: utilizador, org: empresa }),
  orgAtivaDaApi: async () => ({ ok: true, org: empresa }),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => utilizador,
  resolveActiveOrg: async () => empresa,
  loadAuthUser: async () => utilizador,
  mfaEmDivida: async () => false,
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

const pedido = (metodo: string, corpo?: unknown, query = "") =>
  new NextRequest(`http://localhost/api/x${query}`, {
    method: metodo,
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
const comId = { params: Promise.resolve({ id: ID }) };

beforeEach(() => {
  mundo.reset();
  vi.clearAllMocks();
});

describe.each([
  ["contact_id", "contacts"],
  ["conversation_id", "conversations"],
])("POST /agenda/agendamentos with %s", (campo, tabela) => {
  const marcacao = { event_type_id: ID, starts_at: "2026-01-05T10:00:00Z", [campo]: ID };
  const chamar = async () => (await import("@/app/api/v1/agenda/agendamentos/route")).POST(pedido("POST", marcacao));

  it("refuses a hidden record before anything is booked", async () => {
    mundo.admin[tabela] = [{ id: ID }];
    expect((await chamar()).status).toBe(404);
    expect(marcar).not.toHaveBeenCalled();
  });

  it("books as before with the option off", async () => {
    mundo.restricted = false;
    expect((await chamar()).status).toBe(201);
    expect(marcar).toHaveBeenCalledOnce();
  });
});

describe("POST /agenda/lista-de-espera", () => {
  const chamar = async () => {
    mundo.admin.contacts = [{ id: ID }];
    mundo.admin.calendar_event_types = [{ id: ID }];
    const { POST } = await import("@/app/api/v1/agenda/lista-de-espera/route");
    return POST(pedido("POST", { contact_id: ID, event_type_id: ID, consentimento: true }));
  };

  it("does not enrol a hidden contact", async () => {
    expect((await chamar()).status).toBe(404);
    expect(inscrever).not.toHaveBeenCalled();
  });

  it("enrols as before with the option off", async () => {
    mundo.restricted = false;
    expect((await chamar()).status).toBe(201);
    expect(inscrever).toHaveBeenCalledOnce();
  });
});

const RESERVA = {
  id: ID,
  propriedade_id: "p1",
  external_id: "R-1",
  contact_id: ID,
  status: "hospedada",
  chegada: new Date().toISOString().slice(0, 10),
  saida: new Date().toISOString().slice(0, 10),
  quarto: "12",
  checkout_em: null,
};

describe("GET /hotelaria/reservas", () => {
  const listar = async () => {
    const res = await (await import("@/app/api/v1/hotelaria/reservas/route")).GET(pedido("GET"));
    expect(res.status).toBe(200);
    return (await res.json()).data as Array<{ id: string }>;
  };

  // The filter is the database's, applied before the page is cut: the list is read with the session.
  it("lists only what the session reads", async () => {
    mundo.admin.hotelaria_reservas = [RESERVA];
    await expect(listar()).resolves.toEqual([]);
    expect(mundo.adminCalls().filter((c) => c.table === "hotelaria_reservas")).toEqual([]);
  });

  it("lists the bookings the session reads, all of them with the option off", async () => {
    mundo.restricted = false;
    mundo.admin.hotelaria_reservas = [RESERVA];
    mundo.session.hotelaria_reservas = [RESERVA];
    await expect(listar()).resolves.toHaveLength(1);
  });
});

describe("the hospitality day panel", () => {
  const abrir = async () => {
    mundo.admin.hotelaria_propriedades = [{ id: "p1", nome: "Hotel", fuso: "UTC" }];
    mundo.admin.hotelaria_reservas = [RESERVA];
    mundo.admin.contacts = [{ id: ID, name: "Maria" }];
    const { default: Pagina } = await import("@/app/app/hotelaria/page");
    return JSON.stringify((await Pagina()).props.painel);
  };

  it("does not name or count the guest of a hidden booking", async () => {
    const painel = await abrir();
    expect(painel).not.toContain("Maria");
    expect(painel).not.toContain("R-1");
  });

  it("shows the booking the session reads", async () => {
    mundo.session.hotelaria_reservas = [RESERVA];
    await expect(abrir()).resolves.toContain("Maria");
  });

  it("shows everything with the option off", async () => {
    mundo.restricted = false;
    await expect(abrir()).resolves.toContain("Maria");
  });
});

describe("GET /channel-sessions/[id]?impact=1", () => {
  const ler = async () => {
    mundo.session.channel_sessions = [{ id: ID, provider: "meta_cloud", status: "WORKING" }];
    const { GET } = await import("@/app/api/v1/channel-sessions/[id]/route");
    const res = await GET(pedido("GET", undefined, "?impact=1"), comId);
    expect(res.status).toBe(200);
    return (await res.json()).data as { deletion_impact?: unknown };
  };

  it("gives no counts over hidden conversations to a restricted seller", async () => {
    expect((await ler()).deletion_impact).toBeUndefined();
    expect(mundo.adminCalls()).toEqual([]);
  });

  it("counts as before with the option off", async () => {
    mundo.restricted = false;
    expect((await ler()).deletion_impact).toBeDefined();
  });
});

describe("POST /vendas with a contact id", () => {
  const vender = async () => {
    mundo.admin.contacts = [{ id: ID }];
    const { POST } = await import("@/app/api/v1/vendas/route");
    return POST(pedido("POST", { contact_id: ID, valor_cents: 100, data: "2026-01-01" }));
  };

  it("does not record a sale on a hidden contact", async () => {
    expect((await vender()).status).toBe(404);
    expect(mundo.calls.filter((c) => c.table === "vendas_registradas" && c.op === "insert")).toEqual([]);
  });

  it("records as before with the option off", async () => {
    mundo.restricted = false;
    mundo.admin.vendas_registradas = [{ id: ID }];
    await vender();
    expect(mundo.calls.some((c) => c.table === "vendas_registradas" && c.op === "insert")).toBe(true);
  });
});

describe("POST /ai/followups/enrollments", () => {
  const inscreverContacto = async () => {
    const { POST } = await import("@/app/api/v1/ai/followups/enrollments/route");
    return POST(pedido("POST", { pointer_id: ID, contact_id: ID, agent_id: ID }));
  };

  it("does not enrol a hidden contact", async () => {
    expect((await inscreverContacto()).status).toBe(404);
    expect(inscreverNoFluxo).not.toHaveBeenCalled();
  });

  it("enrols as before with the option off", async () => {
    mundo.restricted = false;
    expect((await inscreverContacto()).status).toBe(201);
    expect(inscreverNoFluxo).toHaveBeenCalledOnce();
  });
});

describe.each([
  ["POST /conversations/open-with-contact", "@/app/api/v1/conversations/open-with-contact/route", { contact_id: ID }],
  ["POST /conversations/open-with-contact by phone", "@/app/api/v1/conversations/open-with-contact/route", { phone_number: "+351912345678" }],
  ["POST /messages by phone", "@/app/api/v1/messages/route", { phone_number: "+351912345678", body: "hi" }],
])("%s", (_nome, modulo, corpo) => {
  const abrir = async () => {
    mundo.admin.contacts = [{ id: ID, phone_number: "+351912345678" }];
    mundo.admin.channel_sessions = [{ id: "s1", provider: "meta_cloud", status: "WORKING" }];
    const { POST } = (await import(/* @vite-ignore */ modulo)) as { POST: (r: NextRequest) => Promise<Response> };
    return POST(pedido("POST", corpo));
  };
  const tocouConversas = () => garantirConversa.mock.calls.length > 0;

  it("does not open or reuse the conversation of a hidden contact", async () => {
    expect((await abrir()).status).toBe(404);
    expect(tocouConversas()).toBe(false);
  });

  it("reaches the conversation as before with the option off", async () => {
    mundo.restricted = false;
    await abrir().catch(() => undefined);
    expect(tocouConversas()).toBe(true);
  });
});

describe("GET /modulos/[modulo]/[objeto]", () => {
  const listar = async () => {
    mundo.admin.m_x = [{ id: "r1", cliente_id: ID }];
    const { GET } = await import("@/app/api/v1/modulos/[modulo]/[objeto]/route");
    const res = await GET(pedido("GET"), { params: Promise.resolve({ modulo: "mod", objeto: "obj" }) });
    expect(res.status).toBe(200);
    return (await res.json()).data.fichas as unknown[];
  };

  it("leaves out the records of hidden contacts", async () => {
    await expect(listar()).resolves.toEqual([]);
  });

  it("lists them for who sees the contact and with the option off", async () => {
    mundo.session.contacts = [{ id: ID }];
    await expect(listar()).resolves.toHaveLength(1);
    mundo.reset();
    mundo.restricted = false;
    await expect(listar()).resolves.toHaveLength(1);
  });
});

describe("the load of each attendant", () => {
  const carga = async () => {
    mundo.admin.user_organizations = [{ user_id: VENDEDOR, role: "agent" }];
    mundo.admin.conversations = [{ id: ID, assigned_to_user_id: VENDEDOR }];
    const { GET } = await import("@/app/api/v1/attendants/availability/route");
    const res = await GET(pedido("GET"));
    expect(res.status).toBe(200);
    return ((await res.json()).data as Array<{ current_load: number }>)[0]!.current_load;
  };

  it("counts only the conversations the restricted session reads", async () => {
    await expect(carga()).resolves.toBe(0);
    mundo.session.conversations = [{ id: ID, assigned_to_user_id: VENDEDOR }];
    await expect(carga()).resolves.toBe(1);
  });

  it("counts as before with the option off", async () => {
    mundo.restricted = false;
    await expect(carga()).resolves.toBe(1);
  });
});

describe("POST /leads in the own-contacts mode", () => {
  const criar = async () => {
    mundo.admin.organizations = [{ id: ORG, settings: { visibility_mode: "own" } }];
    mundo.admin.contacts = [{ id: ID }];
    const { POST } = await import("@/app/api/v1/leads/route");
    return (await POST(pedido("POST", { contact_id: ID, pipeline_id: ID, stage_id: ID, title: "Deal" }))).status;
  };

  it("answers a hidden contact as not found, without saying it has an owner", async () => {
    await expect(criar()).resolves.toBe(404);
    expect(criarNegocio).not.toHaveBeenCalled();
  });

  it("goes on as before with the option off", async () => {
    mundo.restricted = false;
    await criar();
    expect(criarNegocio).toHaveBeenCalledOnce();
  });
});

const FRASE = "Não é possível usar este número. Fale com o gestor.";

describe("a phone number that belongs to a hidden contact", () => {
  const criar = async () => {
    mundo.writeError = { code: "23505", message: 'duplicate key value violates unique constraint "uniq_contacts_org_phone"' };
    const { createContactHandler } = await import("@/app/api/v1/contacts/_handler");
    const ctx = { organization_id: ORG, actor: { type: "user" as const, id: VENDEDOR, role: "agent" as const }, requestId: "r1" };
    return createContactHandler(sessaoFalsa() as never, ctx, { name: "Ana", phone_number: "+351912345678" } as never).then(
      () => null,
      (e: { status: number; message: string; details?: unknown }) => e,
    );
  };

  it("is refused on creation without saying whose it is", async () => {
    const erro = await criar();
    expect([erro?.status, erro?.message, erro?.details]).toEqual([409, FRASE, undefined]);
  });

  it("still names the contact the session reads", async () => {
    mundo.restricted = false;
    mundo.session.contacts = [{ id: ID, phone_number: "+351912345678" }];
    const erro = await criar();
    expect(erro?.details).toEqual({ contact_id: ID });
  });

  it.each([
    ["@/app/api/v1/conversations/open-with-contact/route", { phone_number: "+351912345678" }],
    ["@/app/api/v1/messages/route", { phone_number: "+351912345678", body: "hi" }],
  ])("says what to do in %s, with the same error code", async (modulo, corpo) => {
    mundo.admin.contacts = [{ id: ID, phone_number: "+351912345678" }];
    mundo.admin.channel_sessions = [{ id: "s1", provider: "meta_cloud", status: "WORKING" }];
    const { POST } = (await import(/* @vite-ignore */ modulo)) as { POST: (r: NextRequest) => Promise<Response> };
    const res = await POST(pedido("POST", corpo));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: "not_found", message: FRASE });
  });
});

describe("the load of the colleagues of a restricted seller", () => {
  const OUTRO = "55555555-5555-4555-8555-555555555555";
  const cargas = async () => {
    mundo.admin.user_organizations = [{ user_id: VENDEDOR, role: "agent" }, { user_id: OUTRO, role: "agent" }];
    mundo.admin.conversations = [{ id: ID, assigned_to_user_id: VENDEDOR }];
    mundo.session.conversations = [{ id: ID, assigned_to_user_id: VENDEDOR }];
    const { GET } = await import("@/app/api/v1/attendants/availability/route");
    const res = await GET(pedido("GET"));
    const linhas = ((await res.json()) as { data: Array<{ user_id: string; current_load: number | null }> }).data;
    return Object.fromEntries(linhas.map((l) => [l.user_id, l.current_load]));
  };

  it("is unknown, not zero", async () => {
    await expect(cargas()).resolves.toEqual({ [VENDEDOR]: 1, [OUTRO]: null });
  });

  it("is counted as before with the option off", async () => {
    mundo.restricted = false;
    await expect(cargas()).resolves.toEqual({ [VENDEDOR]: 1, [OUTRO]: 0 });
  });
});

describe.each([
  ["e-mail", { email: "a@example.com" }, "uniq_contacts_org_email", "Não é possível usar este e-mail. Fale com o gestor."],
  ["CPF", { cpf: "52998224725" }, "uniq_contacts_org_cpf", "Não é possível usar este documento. Fale com o gestor."],
])("a repeated %s of a hidden contact", (_nome, campo, indice, frase) => {
  it("answers neutrally, without the id of the contact", async () => {
    mundo.writeError = { code: "23505", message: `duplicate key value violates unique constraint "${indice}"` };
    mundo.admin.contacts = [{ id: ID }];
    const { createContactHandler } = await import("@/app/api/v1/contacts/_handler");
    const ctx = { organization_id: ORG, actor: { type: "user" as const, id: VENDEDOR, role: "agent" as const }, requestId: "r1" };
    const erro = await createContactHandler(sessaoFalsa() as never, ctx, { name: "Ana", ...campo } as never).then(
      () => null,
      (e: { status: number; message: string; details?: unknown }) => e,
    );
    expect([erro?.status, erro?.message, erro?.details]).toEqual([409, frase, undefined]);
  });
});

describe("a repeated CPF of a contact the caller reads", () => {
  it("still names it, as before", async () => {
    mundo.restricted = false;
    mundo.writeError = { code: "23505", message: 'violates unique constraint "uniq_contacts_org_cpf"' };
    mundo.admin.contacts = [{ id: ID }];
    mundo.session.contacts = [{ id: ID }];
    const { createContactHandler } = await import("@/app/api/v1/contacts/_handler");
    const ctx = { organization_id: ORG, actor: { type: "user" as const, id: VENDEDOR, role: "agent" as const }, requestId: "r1" };
    const erro = await createContactHandler(sessaoFalsa() as never, ctx, { name: "Ana", cpf: "52998224725" } as never).then(
      () => null,
      (e: { details?: unknown }) => e,
    );
    expect(erro?.details).toEqual({ contact_id: ID });
  });
});
