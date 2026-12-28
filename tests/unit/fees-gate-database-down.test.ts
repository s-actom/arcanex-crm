/** With the database down the fees gate answers a service error, not "module not installed". */
import { describe, expect, it, vi } from "vitest";

import { seHonorariosIndisponiveis } from "@/lib/honorarios/porta";

const db = vi.hoisted(() => ({ broken: new Set<string>(), installed: true }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const rows: Record<string, unknown> = {
        platform_config: [],
        modulos_instalados: db.installed ? [{ modulo: "honorarios", estado: "ativo" }] : [],
        organizations: { id: "o", settings: { honorarios: { ativa: false } } },
      };
      const answer = () =>
        db.broken.has(table)
          ? { data: null, error: { code: "57P01", message: "database down" } }
          : { data: rows[table], error: null };
      const q: Record<string, unknown> = {
        select: () => q, in: () => q, eq: () => q,
        maybeSingle: async () => answer(),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok),
      };
      return q;
    },
  }),
}));

async function gate(broken: string[], installed = true) {
  db.broken = new Set(broken);
  db.installed = installed;
  const response = await seHonorariosIndisponiveis("o", "req");
  return [response?.status, (await response?.json())?.error.code];
}

describe("fees gate", () => {
  it.each([[["platform_config", "modulos_instalados", "organizations"]], [["organizations"]], [["modulos_instalados"]]])(
    "answers 503 when %s cannot be read",
    async (broken) => {
      expect(await gate(broken)).toEqual([503, "service_unavailable"]);
    },
  );

  it("keeps the two real refusals", async () => {
    expect(await gate([], false)).toEqual([409, "module_not_installed"]);
    expect(await gate([])).toEqual([404, "not_found"]);
  });
});
