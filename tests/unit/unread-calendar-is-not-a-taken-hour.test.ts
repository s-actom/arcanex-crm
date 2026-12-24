/**
 * What the written conversation is told about an hour that nobody could see.
 *
 * A service answers hour by hour, and leaves out the ones whose calendar could not be read as it leaves
 * out the ones that are taken. The tools said "14:00 is not free" about both. The tools and the reading of
 * the service are the real ones here; only the database and the write are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({ book: vi.fn() }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({ marcarAgendamentoHandler: fakes.book }));
vi.mock("@/lib/amigo/agenda", async (original) => ({
  ...(await original<object>()),
  agendaAuthority: vi.fn(async () => ({ provider: "local" })),
}));

import { crmFindAndBookAppointment, crmFindFreeSlots } from "@/lib/mcp/tools/agendamento";
import type { McpContext } from "@/lib/mcp/types";

const ID = "0b0f5c1e-0000-4000-8000-000000000001";
const TUESDAY = "2030-01-08";
const HOUR = 3_600_000;
const UNREAD = ["availability_unverified", "publication_unavailable"];
/** Nothing announced and nothing promised: the tool that calls a person is what tells the customer. */
const CALL_A_PERSON = "chame a ferramenta de passar para um humano, sem anunciar: o sistema avisa o cliente.";
/** The free ones first. Whoever insists on one that nobody saw needs a person. */
const OFFER = `Ofereça ao cliente uma das opções de \`horarios\`; se ele quiser um dos que não puderam ser lidos, ${CALL_A_PERSON}`;
/** The guard of the message vetoes an hour that is not in the list, even to say that it was not confirmed. */
const UNNAMED = "diga que não conseguiu confirmar, sem escrever a hora.";
const DENIES = /não está livre|está sem vaga|indisponível/i;
const PROMISES = /equipe confirma|algu[ée]m .*confirm|vai verificar|já te retornam|avise que/i;

/** Why the hour is not free, by its local time ("2030-01-08T14"); `null`: it is free. */
let reasonOf: (hour: string) => string | null;
const functions: Record<string, (args: Record<string, unknown>) => unknown> = {
  fn_calendar_service_read: () => ({
    event_type_id: ID, name: "Consulta", slug: "consulta", is_active: true, service_enabled: true, booking_mode: "individual", service_capacity: null,
    service_timezone: "America/Sao_Paulo", duration_minutes: 60, slot_interval_minutes: null, service_revision: 1, requires_confirmation: false,
    destination_calendar_id: null, service_publication_mode: "none", professionals: [], resources: [], calendar_sources: [],
    schedule: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, timing_kind: "window", start_minute: 540, end_minute: 1080 })),
  }),
  fn_calendar_service_preview: ({ p_starts }) =>
    (p_starts as string[]).map((start) => {
      const reason = reasonOf(new Date(Date.parse(start) - 3 * HOUR).toISOString().slice(0, 13));
      return { starts_at: start, available: reason === null, reason, ...(reason ? {} : { ends_at: new Date(Date.parse(start) + HOUR).toISOString() }) };
    }),
};
const row = { data: { id: ID, name: "Consulta", slug: "consulta", is_active: true, external_provider: null, service_enabled: true }, error: null };
const supabase = {
  from: () => {
    const chain: unknown = new Proxy({}, { get: (_, name) => (name === "maybeSingle" ? async () => row : () => chain) });
    return chain;
  },
  rpc: async (name: string, args: Record<string, unknown>) => ({ data: functions[name]!(args), error: null }),
};
const ctx = { organizationId: ID, actor: { type: "ai_agent", id: ID }, supabase, requestId: "req" } as unknown as McpContext;

type Answer = { horarios: Array<{ quando: string }>; mensagem?: string; motivo?: string; marcado?: boolean };
const book = async (horario: string, dia = TUESDAY) =>
  (await crmFindAndBookAppointment.handler({ event_type_slug: "consulta", dia, horario, contact_id: ID }, ctx)) as Answer;
const find = async (when: { dia?: string; dias_a_frente?: number }) =>
  (await crmFindFreeSlots.handler({ event_type_slug: "consulta", ...when }, ctx)) as Answer;
const hours = (answer: Answer) => answer.horarios.map((h) => h.quando.slice(-5));

beforeEach(() => void vi.useFakeTimers({ now: new Date("2030-01-07T11:00:00.000Z"), toFake: ["Date"] })); // Monday, 8 in the morning
afterEach(() => {
  vi.useRealTimers();
  fakes.book.mockReset();
});

describe("asking for one hour", () => {
  it.each(UNREAD)("it could not be read (%s): said as such, nothing booked, and the free ones offered", async (reason) => {
    reasonOf = (hour) => (hour >= `${TUESDAY}T11` ? reason : null);
    const answer = await book("14:00");
    expect(answer).toMatchObject({ marcado: false, motivo: reason });
    expect(answer.mensagem).toMatch(/14:00.*2030-01-08.*não pôde ser lido.*NADA foi marcado.*pode estar livre/s);
    expect(answer.mensagem).toContain(OFFER);
    expect(answer.mensagem).not.toMatch(DENIES);
    expect(answer.mensagem).not.toMatch(PROMISES);
    expect(answer.mensagem).toContain(UNNAMED);
    expect(hours(answer)).toEqual(["09:00", "10:00"]);
    expect(await book("14:00")).toEqual(answer);
    expect(fakes.book).not.toHaveBeenCalled();
  });

  it("nothing of that day could be read: there is nothing to offer, and it does not offer", async () => {
    reasonOf = () => "availability_unverified";
    const answer = await book("14:00");
    expect(answer.horarios).toEqual([]);
    expect(answer.mensagem).toContain(CALL_A_PERSON);
    expect(answer.mensagem).not.toMatch(/ofereça/i);
    expect(answer.mensagem).not.toMatch(DENIES);
  });

  it.each([
    ["taken, with others of the day unread", "14:00", (hour: string) => (hour.endsWith("T14") ? "capacity_reached" : hour.endsWith("T15") ? "availability_unverified" : null)],
    ["taken, on a full day, with the next one unread", "14:00", (hour: string) => (hour.startsWith(TUESDAY) ? "capacity_reached" : "availability_unverified")],
  ])("%s: answered as before", async (_, hour, reason) => {
    reasonOf = reason;
    const answer = await book(hour);
    expect(answer).toMatchObject({
      marcado: false,
      motivo: "horario_indisponivel",
      mensagem:
        `${hour} não está livre em ${TUESDAY}, e NADA foi marcado. Ofereça ao cliente uma das opções de \`horarios\` (é o que a agenda ` +
        "realmente tem nesse dia); se a lista vier vazia, ofereça consultar outro dia com `crm_find_free_slots`.",
    });
  });

  it.each([
    ["taken", "14:00"],
    ["out of the schedule", "19:00"],
  ])("%s, with nothing free and hours of that day unread: not free, and the day is not said to be full", async (_, hour) => {
    reasonOf = (h) => (h.endsWith("T14") ? "capacity_reached" : "availability_unverified");
    const answer = await book(hour);
    expect(answer).toMatchObject({ marcado: false, motivo: "horario_indisponivel", horarios: [] });
    expect(answer.mensagem).toBe(
      `${hour} não está livre em ${TUESDAY}, e NADA foi marcado. Alguns horários desse dia não puderam ser lidos: ` +
        `não diga ao cliente que está ocupado nem lotado, ${UNNAMED} Para a equipe ver a agenda, ${CALL_A_PERSON}`,
    );
  });

  it("a free hour is booked, whatever happened with the others", async () => {
    reasonOf = (hour) => (hour.endsWith("T10") ? null : "availability_unverified");
    fakes.book.mockResolvedValue({ id: ID, status: "confirmed" });
    expect(await book("10:00")).toMatchObject({ marcado: true });
  });
});

describe("the list of free hours", () => {
  it.each([{ dia: TUESDAY }, { dias_a_frente: 7 }, { dia: TUESDAY, dias_a_frente: 2 }])("empty because nothing could be read, %o: it says so", async (when) => {
    reasonOf = () => "publication_unavailable";
    const { mensagem, horarios } = await find(when);
    expect(horarios).toEqual([]);
    expect(mensagem).toMatch(/não pôde ser lido.*pode estar livre/s);
    expect(mensagem).toContain(CALL_A_PERSON);
    expect(mensagem).toContain(UNNAMED);
    expect(mensagem).not.toMatch(/ofereça/i);
    expect(mensagem).not.toMatch(DENIES);
    expect(mensagem).not.toMatch(PROMISES);
  });

  it("with only a part that could be read: it says that the others may be free, and offers these", async () => {
    reasonOf = (hour) => (hour >= `${TUESDAY}T11` ? "availability_unverified" : null);
    const answer = await find({ dia: TUESDAY });
    expect(hours(answer)).toEqual(["09:00", "10:00"]);
    expect(answer.mensagem).toMatch(/não pôde ser lido.*pode estar livre/s);
    expect(answer.mensagem).toContain(OFFER);
  });

  it("the second of the days asked for could not be read: it says so", async () => {
    reasonOf = (hour) => (hour > `${TUESDAY}T23` ? "availability_unverified" : null);
    expect((await find({ dia: TUESDAY, dias_a_frente: 2 })).mensagem).toMatch(/não pôde ser lido/);
  });

  it.each([
    ["the day was read, and the next one was not", { dia: TUESDAY }, (hour: string) => (hour.startsWith(TUESDAY) ? null : "availability_unverified")],
    ["the day was read and is full", { dia: TUESDAY }, (hour: string) => (hour.startsWith(TUESDAY) ? "capacity_reached" : "availability_unverified")],
    ["the days asked for were read, and the one before was not", { dia: TUESDAY, dias_a_frente: 2 }, (hour: string) => (hour < TUESDAY ? "availability_unverified" : null)],
    ["everything was read", { dias_a_frente: 7 }, () => null],
  ])("%s: no notice", async (_, when, reason) => {
    reasonOf = reason;
    expect(await find(when)).not.toHaveProperty("mensagem");
  });

  it("a day that has passed keeps its own notice", async () => {
    reasonOf = () => "publication_unavailable";
    expect(await find({ dia: "2030-01-04" })).toMatchObject({ motivo: "data_no_passado", mensagem: expect.stringContaining("já passou") });
    expect(await book("14:00", "2030-01-04")).toMatchObject({ motivo: "data_no_passado", marcado: false });
  });

  it("the description of the tool tells the model to read that notice", () => {
    expect(crmFindFreeSlots.description).toMatch(/calendário não pôde ser lido.*pode estar livre.*`mensagem`/s);
  });
});
