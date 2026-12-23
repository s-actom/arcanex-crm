import { describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

const servidor = vi.hoisted(() => ({ rpc: vi.fn(async () => ({ data: null, error: null })) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => servidor }));

const { emitirDepoisDeAutorizado } = await import("@/lib/events/emitir-depois-de-autorizado");
const { registraFalhaDeAtividade } = await import("@/lib/leads/activity-write-failure");

const sinal = {
  p_event_type: "lead.updated",
  p_entity_kind: "crm_lead",
  p_entity_id: "11111111-1111-4111-8111-111111111111",
  p_payload: {},
  p_metadata: {},
  p_organization_id: "22222222-2222-4222-8222-222222222222",
};
const sessao = (message: string | null) =>
  ({ rpc: async () => ({ data: null, error: message ? { message } : null }) }) as unknown as SupabaseClient;

describe("an event about a row the caller has just handed away", () => {
  it("goes out by the server only on entity_not_visible", async () => {
    servidor.rpc.mockClear();
    expect((await emitirDepoisDeAutorizado(sessao(null), sinal)).error).toBeNull();
    expect((await emitirDepoisDeAutorizado(sessao("forbidden"), sinal)).error?.message).toBe("forbidden");
    expect(servidor.rpc).not.toHaveBeenCalled();
    expect((await emitirDepoisDeAutorizado(sessao("entity_not_visible"), sinal)).error).toBeNull();
    expect(servidor.rpc).toHaveBeenCalledWith("emit_event", sinal);
  });

  it("the lost activity of that lead is still recorded", async () => {
    servidor.rpc.mockClear();
    await registraFalhaDeAtividade(sessao("entity_not_visible"), {
      organizationId: sinal.p_organization_id,
      leadId: sinal.p_entity_id,
      tipo: "lead_edited",
      origem: "test",
    } as Parameters<typeof registraFalhaDeAtividade>[1]);
    expect(servidor.rpc).toHaveBeenCalledTimes(1);
  });
});
