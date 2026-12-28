/** A sent proposal writes value and currency in one update, or neither. */
import { describe, expect, it } from "vitest";

import { gravarValorDaPropostaNoNegocio } from "@/lib/propostas/valor-do-negocio";

function deal(row: Record<string, unknown>) {
  const line: Record<string, unknown> = { organization_id: "o", id: "l", valor_pelas_vendas: false, recurring_value_cents: null, currency: "BRL", value_cents: 1, ...row };
  const db = {
    from: () => ({
      update: (values: Record<string, unknown>) => {
        const filters: Array<() => boolean> = [];
        const q = {
          eq: (c: string, v: unknown) => (filters.push(() => line[c] === v), q),
          or: (expr: string) => {
            const options = expr.split(",").map((part) => part.split("."));
            filters.push(() => options.some(([c, op, v]) => (op === "is" ? line[c!] === null : line[c!] === v)));
            return q;
          },
          select: async () => {
            const hit = filters.every((f) => f());
            if (hit) Object.assign(line, values);
            return { data: hit ? [{ id: "l" }] : [] };
          },
        };
        return q;
      },
    }),
  };
  const send = () => gravarValorDaPropostaNoNegocio(db as never, { organizationId: "o", leadId: "l", totalCents: 100000, currency: "EUR" });
  return { line, send };
}

describe("proposal value and currency", () => {
  it("changes both together", async () => {
    const { line, send } = deal({});
    expect(await send()).toBe(true);
    expect(line).toMatchObject({ value_cents: 100000, currency: "EUR" });
  });

  it.each([
    ["the value comes from registered sales", { valor_pelas_vendas: true }],
    ["a monthly value is held in the old currency", { recurring_value_cents: 5000 }],
  ])("changes neither when %s", async (_why, row) => {
    const { line, send } = deal(row);
    expect(await send()).toBe(false);
    expect(line).toMatchObject({ value_cents: 1, currency: "BRL" });
  });

  it("a monthly value in the same currency does not block the new value", async () => {
    const { line, send } = deal({ recurring_value_cents: 5000, currency: "EUR" });
    expect(await send()).toBe(true);
    expect(line.value_cents).toBe(100000);
  });
});
