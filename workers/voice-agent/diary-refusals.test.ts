/**
 * What the diary says on a call when the shared tools refuse.
 *
 * Their texts are written for the written conversation, where the team can be called. On a call nobody
 * can, so none of them may reach the voice. The shared tools are the real ones here, and so are their
 * texts: only the database, who runs the diary and the two writes are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const fakes = vi.hoisted(() => ({ authority: vi.fn(), book: vi.fn(), change: vi.fn() }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => undefined) }));
vi.mock("@/lib/amigo/agenda", async (original) => ({ ...(await original<object>()), agendaAuthority: fakes.authority }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  marcarAgendamentoHandler: fakes.book,
  alterarAgendamentoHandler: fakes.change,
  cancelarAgendamentoHandler: vi.fn(),
}));

import {
  crmBookAppointment,
  crmFindFreeSlots,
  crmListAppointments,
  crmListEventTypes,
} from "@/lib/mcp/tools/agendamento";
import type { McpContext } from "@/lib/mcp/types";

import { montarAgendaDaVoz } from "./agenda-da-voz";

const ORG = "0b0f5c1e-0000-4000-8000-000000000001";
const CONTACT = "0b0f5c1e-0000-4000-8000-000000000002";
const APPOINTMENT = "0b0f5c1e-0000-4000-8000-000000000003";
const START = "2030-01-07T17:00:00.000Z";
const SLUG = "consulta-inicial";
/** What only makes sense where the team can be called, or where the model has the tools of the text. */
const FOR_THE_TEXT = /equipe|algu[ée]m|avise|n[ãa]o (ofere[çc]a|diga)|crm_/i;

const DOWN = { data: null, error: { message: "down" } };
const TYPE = {
  id: "type", slug: SLUG, name: "Consulta inicial", is_active: true, external_provider: null, service_enabled: false,
  default_owner_user_id: "owner", duration_minutes: 30, booking_window_days: 60,
};
let tables: Record<string, { data: unknown; error: { message: string } | null }>;
const supabase = {
  from(table: string) {
    const answer = () => tables[table] ?? { data: [], error: null };
    const chain: unknown = new Proxy({}, {
      get: (_, name) =>
        name === "then" ? (done: (r: unknown) => unknown) => done(answer())
        : name === "maybeSingle" || name === "single" ? async () => answer()
        : () => chain,
    });
    return chain;
  },
  rpc: async () => ({ data: [], error: null }),
} as never;

const diary = () => montarAgendaDaVoz({ supabase, organizationId: ORG, callId: "call", agentId: "agent", contactId: CONTACT });
const ctx = { organizationId: ORG, role: "ai_operator", actor: { type: "ai_agent", id: "agent" }, apiTokenId: "", requestId: "call", supabase, contatoDoTurno: CONTACT } as unknown as McpContext;
const textOf = (r: unknown) => (r as { mensagem: string }).mensagem;

beforeEach(() => {
  fakes.authority.mockResolvedValue({ provider: "local" });
  tables = { calendar_event_types: { data: TYPE, error: null }, attendant_availability: { data: null, error: null } };
});
afterEach(() => void vi.restoreAllMocks());

describe("the hours cannot be known", () => {
  const with_ = (over: object) => () => void (tables.calendar_event_types = { data: { ...TYPE, ...over }, error: null });
  const situations: Array<[string, () => void, string]> = [
    ["booked in another system", with_({ external_provider: "clinic" }), "Esse atendimento é marcado em outro sistema, e por esta ligação eu não consigo ver nem marcar horário."],
    ["switched off", with_({ is_active: false }), "Esse atendimento não está sendo agendado no momento."],
    ["with nobody in charge", with_({ default_owner_user_id: null }), "Esse atendimento ainda não tem responsável definido, então não sei dizer se há vaga."],
    ["with the hours not set up", () => undefined, "A agenda desse atendimento não está configurada, então não sei dizer se há vaga."],
    ["with the database down", () => void (tables.calendar_event_types = DOWN), "Não consegui consultar a agenda agora, então não sei dizer se há vaga."],
    ["with the whole diary in another system", () => void fakes.authority.mockResolvedValue({ provider: "feegow", connectionId: "c" }), "Esse atendimento é marcado em outro sistema, e por esta ligação eu não consigo ver nem marcar horário."],
  ];

  it.each(situations)("%s: it says so, and neither promises nor offers anybody", async (_, arrange, said) => {
    arrange();
    expect(said).not.toMatch(FOR_THE_TEXT);
    expect(await diary().horariosLivres({ tipo: SLUG })).toBe(said);
    // The hour asked for is not "taken": nobody knows whether there is room.
    expect(await diary().preparar({ tipo: SLUG, hora: "14:00" })).toEqual({ recusa: said });
    vi.spyOn(crmListAppointments, "handler").mockResolvedValue({
      compromissos: [{ id: APPOINTMENT, inicio: START, quando: "segunda-feira 07/01 às 14:00", situacao: "confirmed", tipo: { slug: SLUG, nome: "Consulta inicial" } }],
    });
    expect(await diary().preparar({ tipo: SLUG, hora: "09:00", remarcar: true })).toEqual({ recusa: said });
  });

  it.each(situations.slice(0, 5))("%s: the shared text does send the model to the team", async (_, arrange) => {
    arrange();
    expect(textOf(await crmFindFreeSlots.handler({ event_type_slug: SLUG, dias_a_frente: 7 }, ctx))).toMatch(FOR_THE_TEXT);
  });
});

describe("the database is down for a list", () => {
  it("of what the company books", async () => {
    tables.calendar_event_types = DOWN;
    expect(textOf(await crmListEventTypes.handler({}, ctx))).toMatch(FOR_THE_TEXT);
    expect(await diary().listarTipos()).toBe("Não consegui consultar os atendimentos agora.");
  });

  it("of the person's appointments: not told as having none", async () => {
    tables.calendar_appointments = DOWN;
    const said = "Não consegui consultar os seus compromissos agora.";
    expect(textOf(await crmListAppointments.handler({ limite: 20 }, ctx))).toMatch(FOR_THE_TEXT);
    expect(await diary().listarCompromissos({})).toBe(said);
    expect(await diary().preparar({ tipo: SLUG, hora: "09:00", remarcar: true })).toEqual({ recusa: said });
  });
});

describe("the booking is refused", () => {
  const OTHER_DAY = "Não deu para confirmar esse horário. Quer que eu olhe outro dia?";
  const codes: Array<[string, string | null]> = [
    ["agenda_horario_indisponivel", OTHER_DAY],
    ["agenda_fora_da_jornada", OTHER_DAY],
    ["agenda_tipo_desativado", "Esse atendimento não está sendo agendado no momento."],
    ["agenda_sem_responsavel", "Esse atendimento ainda não tem responsável definido, então não sei dizer se há vaga."],
    ["agenda_disponibilidade_invalida", "A agenda desse atendimento não está configurada, então não sei dizer se há vaga."],
    ["agenda_tipo_de_sistema_externo", "Esse atendimento é marcado em outro sistema, e por esta ligação eu não consigo ver nem marcar horário."],
    ["agenda_amigo_context_required", "Esse atendimento é marcado em outro sistema, e por esta ligação eu não consigo ver nem marcar horário."],
    ["agenda_autoridade_externa", "Esse compromisso é cuidado em outro sistema, e por esta ligação eu não consigo mudar nada nele."],
    ["agenda_amigo_unconfirmed", "O outro sistema não confirmou, então não sei dizer se o horário ficou marcado. Para não marcar duas vezes, não posso tentar de novo nesta ligação."],
    ["not_found", null],
    ["forbidden", null],
    ["validation_failed", null],
    ["internal_error", null],
    ["a_code_nobody_knows", null],
  ];

  it.each(codes)("%s", async (code, said) => {
    const refusal = new ApiError(409, code as never, undefined, "call");
    fakes.book.mockRejectedValue(refusal);
    fakes.change.mockRejectedValue(refusal);
    const booked = await diary().executar("marcar", { event_type_slug: SLUG, starts_at: START });
    const moved = await diary().executar("remarcar", { appointment_id: APPOINTMENT, new_starts_at: START });
    expect(booked).toBe(said ?? "Não consegui concluir o agendamento.");
    expect(moved).toBe(said ?? "Não consegui concluir a remarcação.");
    expect(`${booked} ${moved}`).not.toMatch(FOR_THE_TEXT);
  });

  it("the shared text does send the model to the team", async () => {
    fakes.book.mockRejectedValue(new ApiError(409, "agenda_sem_responsavel" as never, undefined, "call"));
    const r = await crmBookAppointment.handler({ event_type_slug: SLUG, starts_at: START, contact_id: CONTACT }, ctx);
    expect(textOf(r)).toMatch(FOR_THE_TEXT);
  });
});
