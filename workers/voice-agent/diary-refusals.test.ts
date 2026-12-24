/**
 * What the diary says on a call when the shared tools refuse, or answer with only a part of the hours.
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
  crmRescheduleAppointment,
} from "@/lib/mcp/tools/agendamento";
import type { Idioma } from "@/lib/i18n/idiomas";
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
let functions: Record<string, (args: Record<string, unknown>) => unknown>;
const supabase = {
  from(table: string) {
    const answer = () => tables[table] ?? { data: [], error: null };
    const chain: unknown = new Proxy({}, {
      get: (_, name) =>
        name === "then" ? (done: (r: unknown) => unknown) => done({ ...answer(), data: answer().data && [answer().data].flat() })
        : name === "maybeSingle" || name === "single" ? async () => answer()
        : () => chain,
    });
    return chain;
  },
  rpc: async (name: string, args: Record<string, unknown>) => ({ data: functions[name]?.(args) ?? [], error: null }),
} as never;

const diary = (idioma: Idioma | null = "pt-BR") => montarAgendaDaVoz({ supabase, organizationId: ORG, callId: "call", agentId: "agent", contactId: CONTACT, idioma });
const ctx = { organizationId: ORG, role: "ai_operator", actor: { type: "ai_agent", id: "agent" }, apiTokenId: "", requestId: "call", supabase, contatoDoTurno: CONTACT } as unknown as McpContext;
const textOf = (r: unknown) => (r as { mensagem: string }).mensagem;

beforeEach(() => {
  fakes.authority.mockResolvedValue({ provider: "local" });
  functions = {};
  tables = { calendar_event_types: { data: TYPE, error: null }, attendant_availability: { data: null, error: null } };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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

  it("the service does not exist: it asks which one", async () => {
    tables.calendar_event_types = { data: null, error: null };
    const said = "Não encontrei esse atendimento na agenda. Qual atendimento você quer?";
    expect(await diary().horariosLivres({ tipo: "x" })).toBe(said);
    expect(await diary().preparar({ tipo: "x", hora: "14:00" })).toEqual({ recusa: said });
    // The booking says it too: the service may have gone since the hour was prepared.
    expect(await diary().executar("marcar", { event_type_slug: "x", starts_at: START })).toBe(said);
  });

  it.each(situations.slice(0, 5))("%s: the shared text does send the model to the team", async (_, arrange) => {
    arrange();
    expect(textOf(await crmFindFreeSlots.handler({ event_type_slug: SLUG, dias_a_frente: 7 }, ctx))).toMatch(FOR_THE_TEXT);
  });
});

describe("a free diary, of which the shared list brings only a part", () => {
  const MINUTES = (step: number) => ({ data: { ...TYPE, duration_minutes: step, slot_interval_minutes: step, minimum_notice_minutes: 0, buffer_before_minutes: 0, buffer_after_minutes: 0 }, error: null });
  /** Monday, 9 in the morning in São Paulo. Open from Monday to Friday, from 9 to 18. */
  const NOW = "2030-01-07T12:00:00.000Z";
  const TUESDAY = "2030-01-08";

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
    const windows = [1, 2, 3, 4, 5].map((dow) => ({ dow, start: "09:00", end: "18:00" }));
    tables.attendant_availability = { data: { schedule: { timezone: "America/Sao_Paulo", windows } }, error: null };
    tables.calendar_event_types = MINUTES(30);
    vi.spyOn(crmListAppointments, "handler").mockResolvedValue({
      compromissos: [{ id: APPOINTMENT, inicio: "2030-01-20T17:00:00.000Z", quando: "domingo 20/01 às 14:00", situacao: "confirmed", tipo: { slug: SLUG, nome: "Consulta inicial" } }],
    });
  });

  it("the shared list does leave the afternoon out", async () => {
    const list = (await crmFindFreeSlots.handler({ event_type_slug: SLUG, dias_a_frente: 7 }, ctx)) as { ha_mais: boolean; horarios: Array<{ quando: string }> };
    expect(list.ha_mais).toBe(true);
    expect(list.horarios.map((h) => h.quando.slice(-5)).sort().at(-1)).toBe("11:00");
  });

  it.each([
    ["11:30", 30, {}], ["14:00", 30, {}], ["16:30", 30, {}],
    ["16:30", 30, { dias_a_frente: 2 }], ["14:00", 30, { dias_a_frente: 30 }], ["16:30", 30, { dia: TUESDAY }],
    // 54 and 108 hours in the day: more than the 50 that the shared tool gives to a model.
    ["17:30", 10, { dia: TUESDAY }], ["17:50", 5, { dia: TUESDAY }],
  ])("%s, every %i minutes, %o: it is free, and it is prepared", async (hora, step, when) => {
    tables.calendar_event_types = MINUTES(step);
    const booking = await diary().preparar({ tipo: SLUG, hora, ...when });
    const moving = await diary().preparar({ tipo: SLUG, hora, ...when, remarcar: true });
    const day = "dia" in when ? TUESDAY : NOW.slice(0, 10);
    const startsAt = new Date(`${day}T${hora}:00-03:00`).toISOString();
    expect(booking).toMatchObject({ operacao: "marcar", args: { starts_at: startsAt } });
    expect(moving).toMatchObject({ operacao: "remarcar", args: { new_starts_at: startsAt } });
  });

  it("an hour that the diary does not have is still refused, with hours that it has", async () => {
    const said = { recusa: "Não tem vaga nesse horário. Tenho terça-feira, 8 de janeiro, às 9 horas e terça-feira, 8 de janeiro, às 9 e 30." };
    expect(await diary().preparar({ tipo: SLUG, hora: "19:00", dia: TUESDAY })).toEqual(said);
    expect(await diary().preparar({ tipo: SLUG, hora: "19:00", dia: TUESDAY, remarcar: true })).toEqual(said);
  });

  it.each([
    [{}, "Não consegui ver a agenda toda. Para que dia você quer esse horário?"],
    [{ dia: TUESDAY }, "Não consegui ver a agenda toda desse dia, então não sei dizer se há vaga nesse horário."],
  ])("if the list comes cut all the same, it does not say that there is no room: %o", async (when, said) => {
    vi.spyOn(crmFindFreeSlots, "handler").mockResolvedValue({
      horarios: [{ inicio: `${TUESDAY}T12:00:00.000Z`, quando: "terça-feira 08/01 às 09:00" }], publicou_horarios: true, ha_mais: true,
    });
    expect(await diary().preparar({ tipo: SLUG, hora: "14:00", ...when })).toEqual({ recusa: said });
    expect(await diary().preparar({ tipo: SLUG, hora: "14:00", ...when, remarcar: true })).toEqual({ recusa: said });
  });

  it.each(["agenda_horario_indisponivel", "service_forbidden", "space_required", "service_stale"])("%s: the hour just refused is not offered again", async (motivo) => {
    const said = "Não deu para confirmar esse horário. Tenho segunda-feira, 7 de janeiro, às 9 e 30 e segunda-feira, 7 de janeiro, às 10 horas.";
    vi.spyOn(crmBookAppointment, "handler").mockResolvedValue({ marcado: false, motivo, mensagem: "x" });
    vi.spyOn(crmRescheduleAppointment, "handler").mockResolvedValue({ remarcado: false, motivo, mensagem: "x" });
    expect(await diary().executar("marcar", { event_type_slug: SLUG, starts_at: NOW })).toBe(said);
    // The same instant, written with another offset.
    expect(await diary().executar("remarcar", { appointment_id: APPOINTMENT, new_starts_at: "2030-01-07T09:00:00-03:00" })).toBe(said);
  });
});

/**
 * A service answers hour by hour. With a calendar that cannot be read, the hour comes as not available,
 * with the reason `availability_unverified`, and leaves the list as the ones that are taken do.
 */
describe("a service with a calendar that could not be read", () => {
  const TUESDAY = "2030-01-08";
  const hourOf = (start: string) => new Date(Date.parse(start) - 3 * 3_600_000).toISOString().slice(0, 13); // São Paulo
  /** Open from Monday to Friday, 9 to 18, one hour each. `reasonOf("2030-01-08T14")` is why it is not free. */
  const service = (reasonOf: (hour: string) => string | null) => {
    tables.calendar_event_types = { data: { ...TYPE, service_enabled: true }, error: null };
    functions.fn_calendar_service_read = () => ({
      event_type_id: APPOINTMENT, name: "Consulta inicial", slug: SLUG, is_active: true, service_enabled: true, booking_mode: "individual",
      service_capacity: null, service_timezone: "America/Sao_Paulo", duration_minutes: 60, slot_interval_minutes: null, service_revision: 1,
      requires_confirmation: false, destination_calendar_id: null, service_publication_mode: "none", professionals: [], resources: [], calendar_sources: [],
      schedule: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, timing_kind: "window", start_minute: 540, end_minute: 1080 })),
    });
    functions.fn_calendar_service_preview = ({ p_starts }) =>
      (p_starts as string[]).map((start) => {
        const reason = reasonOf(hourOf(start));
        return { starts_at: start, available: reason === null, reason, ...(reason ? {} : { ends_at: new Date(Date.parse(start) + 3_600_000).toISOString() }) };
      });
  };
  const thatDay = { dia: TUESDAY };
  const both = async (args: { hora: string; dia?: string }) => {
    const booking = await diary().preparar({ tipo: SLUG, ...args });
    expect(await diary().preparar({ tipo: SLUG, ...args, remarcar: true })).toEqual(booking);
    return booking;
  };
  const UNKNOWN = "Não consegui confirmar a agenda, então não sei dizer se há vaga";

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2030-01-07T11:00:00.000Z"), toFake: ["Date"] }); // Monday, 8 in the morning
    vi.spyOn(crmListAppointments, "handler").mockResolvedValue({
      compromissos: [{ id: APPOINTMENT, inicio: "2030-01-20T17:00:00.000Z", quando: "domingo 20/01 às 14:00", situacao: "confirmed", tipo: { slug: SLUG, nome: "Consulta inicial" } }],
    });
  });

  it.each(["availability_unverified", "publication_unavailable"])("no hour could be confirmed (%s): it says so, and denies nothing", async (reason) => {
    service(() => reason);
    // What the shared tool answers: an empty list with no `motivo`, as a full diary.
    const answer = await crmFindFreeSlots.handler({ event_type_slug: SLUG, dias_a_frente: 7 }, ctx);
    expect(answer).toMatchObject({ horarios: [], publicou_horarios: true, agenda_externa_nunca_lida: true });
    expect(answer).not.toHaveProperty("motivo");

    expect(UNKNOWN).not.toMatch(FOR_THE_TEXT);
    expect(await diary().horariosLivres({ tipo: SLUG })).toBe(`${UNKNOWN}.`);
    expect(await diary().horariosLivres({ tipo: SLUG, ...thatDay })).toBe(`${UNKNOWN}.`);
    expect(await both({ hora: "14:00" })).toEqual({ recusa: `${UNKNOWN} nesse horário.` });
    expect(await both({ hora: "14:00", ...thatDay })).toEqual({ recusa: `${UNKNOWN} nesse horário.` });
  });

  it("only the afternoon could not be confirmed: the hour is not denied, and the ones that are free are offered", async () => {
    service((hour) => (hour >= `${TUESDAY}T14` ? "availability_unverified" : hour.endsWith("T11") ? "capacity_reached" : null));
    const offer = " Tenho terça-feira, 8 de janeiro, às 9 horas e terça-feira, 8 de janeiro, às 10 horas.";
    expect(await both({ hora: "15:00", ...thatDay })).toEqual({ recusa: `${UNKNOWN} nesse horário.${offer}` });
    expect(await both({ hora: "11:00", ...thatDay })).toEqual({ recusa: `Não tem vaga nesse horário.${offer}` });
    expect(await both({ hora: "19:00", ...thatDay })).toEqual({ recusa: `Não tem vaga nesse horário.${offer}` });
    expect(await diary().preparar({ tipo: SLUG, hora: "10:00", ...thatDay })).toHaveProperty("resumo");
  });

  it("the day asked for was read and is full: it is said, whatever happened with the next day", async () => {
    service((hour) => (hour.startsWith(TUESDAY) ? "capacity_reached" : "availability_unverified"));
    expect(await both({ hora: "14:00", ...thatDay })).toEqual({ recusa: "Não tem vaga nesse horário. Quer que eu olhe outro dia?" });
    expect(await diary().horariosLivres({ tipo: SLUG, ...thatDay })).toBe("Não achei horário livre nesse período. Quer que eu olhe outro dia?");
  });

  it("nothing is free, and only a part could not be read: an hour that is taken, or that the service does not have, is not in doubt", async () => {
    service((hour) => (hour.endsWith("T14") ? "capacity_reached" : "availability_unverified"));
    const taken = { recusa: "Não tem vaga nesse horário, mas não consegui confirmar o resto da agenda." };
    for (const when of [thatDay, {}]) {
      // 14:30: between two hours of the service, and 15:00 may be free. Another day is not offered.
      for (const hora of ["14:00", "14:30", "19:00"]) expect(await both({ hora, ...when })).toEqual(taken);
      expect(await both({ hora: "15:00", ...when })).toEqual({ recusa: `${UNKNOWN} nesse horário.` });
      expect(await diary().horariosLivres({ tipo: SLUG, ...when })).toBe(`${UNKNOWN}.`);
    }
  });

  it.each([
    [null, "Não tem vaga nesse horário, mas não consegui confirmar o resto da agenda."],
    ["es", "No hay disponibilidad en ese horario, pero no pude confirmar el resto de la agenda."],
    ["en", "That time isn't available, but I couldn't confirm the rest of the calendar."],
    ["fr", "Ce créneau n'est pas disponible, mais je n'ai pas pu confirmer le reste de l'agenda."],
  ] as const)("the same, in the language of the call (%s)", async (idioma, recusa) => {
    service(() => "availability_unverified");
    expect(await diary(idioma).preparar({ tipo: SLUG, hora: "14:30", ...thatDay })).toEqual({ recusa });
  });

  it("a person's calendar that was never read only adds free hours: an empty list is certain", async () => {
    const answer = { publicou_horarios: true, agenda_externa_nunca_lida: true, fuso_da_regra: "America/Sao_Paulo" };
    const find = vi.spyOn(crmFindFreeSlots, "handler").mockResolvedValue({ ...answer, horarios: [] });
    expect(await diary().horariosLivres({ tipo: SLUG })).toBe("Não achei horário livre nesse período. Quer que eu olhe outro dia?");
    expect(await both({ hora: "14:00" })).toEqual({ recusa: "Não tem vaga nesse horário. Quer que eu olhe outro dia?" });
    find.mockResolvedValue({ ...answer, horarios: [{ inicio: `${TUESDAY}T12:00:00.000Z`, quando: "terça-feira 08/01 às 09:00" }] });
    expect(await both({ hora: "14:00" })).toEqual({ recusa: "Não tem vaga nesse horário. Tenho terça-feira, 8 de janeiro, às 9 horas." });
    // Read, and full.
    find.mockResolvedValue({ ...answer, agenda_externa_nunca_lida: false, horarios: [] });
    expect(await diary().horariosLivres({ tipo: SLUG })).toBe("Não achei horário livre nesse período. Quer que eu olhe outro dia?");
    expect(await both({ hora: "14:00" })).toEqual({ recusa: "Não tem vaga nesse horário. Quer que eu olhe outro dia?" });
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
