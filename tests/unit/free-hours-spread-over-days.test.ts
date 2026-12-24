/**
 * The shared list of free hours is cut, and what is left is spread over the days of the period.
 *
 * The day was read from the first 20 characters of the label. "sábado 12/01 às 09:0" is one of them:
 * each half hour of a Saturday, and each hour of a Sunday, counted as a day. With the whole week open,
 * 18 of the 24 hours offered were on Saturday.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Consulta from "@/lib/agenda/consulta";
import type { McpContext } from "@/lib/mcp/types";
import type * as Agora from "@/lib/tempo/agora";

const label = vi.hoisted(() => ({ language: "pt-BR" }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({}));
vi.mock("@/lib/agenda/consulta", async (original) => ({
  ...(await original<typeof Consulta>()),
  horariosLivresDaOrg: vi.fn(),
}));
// The label is always in Portuguese today. Here it changes language, because the day must not depend on it.
vi.mock("@/lib/tempo/agora", async (original) => {
  const real = await original<typeof Agora>();
  return {
    ...real,
    rotuloLocal: (at: Date, timeZone: string) => {
      const weekday = new Intl.DateTimeFormat(label.language, { weekday: "long", timeZone }).format(at);
      return real.rotuloLocal(at, timeZone).replace(/^\S+/, weekday);
    },
  };
});

import { horariosLivresDaOrg } from "@/lib/agenda/consulta";
import { crmFindFreeSlots } from "@/lib/mcp/tools/agendamento";

type Hours = { horarios: Array<{ dia: string; inicio: string }>; total_de_horarios: number; ha_mais: boolean };
const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 60 * 60_000;

/** Seven days, from Monday 7 to Sunday 13 January 2030, each with `perDay` half hours from `first` on. */
function openWeek(first: string, perDay: number, fusoDaRegra: string) {
  const slots = Array.from({ length: 7 * perDay }, (_, i) => {
    const start = Date.parse(first) + Math.floor(i / perDay) * DAY + (i % perDay) * HALF_HOUR;
    return { inicio: new Date(start), fim: new Date(start + HALF_HOUR) };
  });
  vi.mocked(horariosLivresDaOrg).mockResolvedValue({
    ok: true, slots, fusoDaRegra, publicouHorarios: true, fusoSuposto: false, fontesDefasadas: [],
    agendaExternaNuncaLida: false, googleCoberturaParcial: false,
  });
  return slots.map((s) => s.inicio.toISOString());
}

async function ask(limite?: number) {
  const list = (await crmFindFreeSlots.handler(
    { event_type_slug: "consulta", dias_a_frente: 7, ...(limite ? { limite } : {}) },
    { organizationId: "org-1", supabase: {} } as unknown as McpContext,
  )) as Hours;
  const perDay = new Map<string, number>();
  for (const h of list.horarios) perDay.set(h.dia, (perDay.get(h.dia) ?? 0) + 1);
  return { ...list, starts: list.horarios.map((h) => h.inicio), perDay: [...perDay.values()], days: [...perDay.keys()] };
}

const WEEK = ["07", "08", "09", "10", "11", "12", "13"].map((d) => `2030-01-${d}`);
beforeEach(() => void (label.language = "pt-BR"));

describe("a week open every day, with more hours than the list takes", () => {
  it.each(["pt-BR", "pt-PT", "es", "en", "fr", "tr", "zh-CN"])("label in %s: every day has its share, in order", async (language) => {
    label.language = language;
    const all = openWeek("2030-01-07T12:00:00Z", 18, "America/Sao_Paulo");
    const list = await ask();
    expect(list).toMatchObject({ total_de_horarios: 126, ha_mais: true, days: WEEK, perDay: [4, 4, 4, 3, 3, 3, 3] });
    // The first hours of each day, in the order of the diary.
    expect(list.starts).toEqual(all.filter((_, i) => i % 18 < (i < 3 * 18 ? 4 : 3)));
  });

  it("the ceiling of 50 is shared the same way", async () => {
    openWeek("2030-01-07T12:00:00Z", 18, "America/Sao_Paulo");
    expect((await ask(50)).perDay).toEqual([8, 7, 7, 7, 7, 7, 7]);
  });

  it("the day is the one of the diary: an evening in Manaus is already the next day in UTC", async () => {
    openWeek("2030-01-07T22:00:00Z", 10, "America/Manaus"); // 18:00 to 23:00, and UTC turns the day at 20:00
    expect(await ask()).toMatchObject({ days: WEEK, perDay: [4, 4, 4, 3, 3, 3, 3] });
  });

  it("a list that is not cut comes whole and in order", async () => {
    const all = openWeek("2030-01-07T12:00:00Z", 3, "America/Sao_Paulo");
    expect(await ask()).toMatchObject({ ha_mais: false, starts: all });
  });
});
