import { describe, expect, it, vi } from "vitest";

import { avisarModelosDeVozComFim } from "@/lib/ai/aviso-de-modelo-com-fim";

const banco = (modelo: string) => {
  const query = vi.fn(async (sql: string, _v?: unknown[]) =>
    sql.includes("from phone_numbers") ? { rows: [{ organization_id: "o", locale: "pt-BR", modelo }] } : { rows: [] },
  );
  return { query, avisos: () => query.mock.calls.filter(([s]) => s.includes("insert into agent_inbox_items")) };
};

describe("voice model with an end date", () => {
  it.each([
    ["61 days before", "2026-12-27", 0],
    ["60 days before", "2026-12-28", 1],
  ])("%s", async (_nome, dia, avisos) => {
    const db = banco("whisper-1");
    await avisarModelosDeVozComFim(db as never, new Date(`${dia}T12:00:00Z`));
    expect(db.avisos()).toHaveLength(avisos);
  });

  it("a model with no announced end says nothing", async () => {
    const db = banco("gpt-realtime-2.1");
    await avisarModelosDeVozComFim(db as never, new Date("2027-06-01T00:00:00Z"));
    expect(db.avisos()).toHaveLength(0);
  });
});
