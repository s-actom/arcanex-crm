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
const recusar = vi.fn(async () => undefined);

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => sessaoFalsa() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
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
  portaSupabase: () => ({}),
}));
vi.mock("@/lib/agenda/encaixe", () => ({ aceitarEncaixe: vi.fn(), recusarEncaixe: recusar }));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: () => null, wahaFriendlyError: () => "" }));

const utilizador = { id: VENDEDOR, idioma: "pt-BR", is_platform_admin: false, organizations: [] };
const empresa = { orgId: ORG, role: "agent", name: "Org" };
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: utilizador, org: empresa }),
  orgAtivaDaApi: async () => empresa,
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

describe("POST /agenda/lista-de-espera/[id]", () => {
  const chamar = async () =>
    (await import("@/app/api/v1/agenda/lista-de-espera/[id]/route")).POST(pedido("POST", { acao: "sair" }), comId);

  it("does not answer for a hidden entry", async () => {
    expect((await chamar()).status).toBe(404);
    expect(recusar).not.toHaveBeenCalled();
  });

  it("answers as before with the option off", async () => {
    mundo.restricted = false;
    expect((await chamar()).status).toBe(200);
    expect(recusar).toHaveBeenCalledOnce();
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
