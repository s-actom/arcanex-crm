import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn().mockResolvedValue(undefined) }));

const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");
const { getToolByName } = await import("@/lib/mcp/tools");
const { MODULOS_OPCIONAIS } = await import("@/lib/instalacao/modulos");
const { CAPACIDADES_DA_ORGANIZACAO } = await import("@/lib/organizacao/capacidades");

/** What the handler receives from the runtime of the agent. */
async function contextoEntregue(contatoDoTurno?: string) {
  const def = getToolByName("crm_query_external_data")!;
  const handler = vi.spyOn(def, "handler").mockResolvedValue({} as never);
  const supabase = { from: () => ({}) };
  const actor = { type: "ai_agent", id: "ag-1", role: "ai_operator" };
  const auth = { organizationId: "org-1", role: "ai_operator", scopes: ["mcp:read"], actor, apiTokenId: "tok-1" };
  const ferramentas = pickToolsFromMcp({
    toolIds: [def.name],
    auth,
    ctx: { ...auth, requestId: "req-1", supabase },
    supabase,
    pipelineIds: [],
    modulosLigados: MODULOS_OPCIONAIS,
    capacidadesLigadas: CAPACIDADES_DA_ORGANIZACAO,
    handoffToolEnabled: false,
    proposalAiDraftEnabled: false,
    handoffSignal: { triggered: false },
    ...(contatoDoTurno ? { contatoDoTurno } : {}),
  } as never);
  await ferramentas[def.name]!.execute!({ tabela: "x" }, { toolCallId: "c1", messages: [] } as never);
  const ctx = handler.mock.calls[0]![1];
  handler.mockRestore();
  return ctx;
}

describe("the agent turn signal", () => {
  it.each(["contato-1", undefined])("is set by the runtime, with contact %s", async (contato) => {
    expect((await contextoEntregue(contato)).turnoDoAgente).toBe(true);
  });
});
