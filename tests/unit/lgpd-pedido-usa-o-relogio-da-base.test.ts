import { describe, expect, it, vi } from "vitest";

import { createLgpdRequest } from "@/lib/lgpd/repository";

/**
 * S05. The redact worker takes the orders that existed when the request arrived
 * (`orders.created_at <= received_at`), and `created_at` is stamped by the
 * database. A `received_at` stamped by the application left every order inside
 * the clock difference out, with the request closed as completed.
 */
const inserido = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@/lib/legal/perfil-do-pais", () => ({
  perfilDaOrganizacao: async () => ({ calendario: { feriados: [] } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      insert: (linha: Record<string, unknown>) => {
        inserido.push(linha);
        return { select: () => ({ single: async () => ({ data: { id: "r1", due_at: linha["due_at"] }, error: null }) }) };
      },
    }),
  }),
}));

const BASE = {
  organizationId: "o1",
  requestType: "store_redact" as const,
  source: "nuvemshop" as const,
  receivedAt: new Date("2026-03-02T12:00:00Z"),
  slaDays: 15,
};

describe("LGPD request timestamps", () => {
  it("leaves received_at to the database, the clock that stamps the orders", async () => {
    await createLgpdRequest(BASE);
    expect(inserido.at(-1)).not.toHaveProperty("received_at");
  });
});
